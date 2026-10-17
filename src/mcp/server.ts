/**
 * SwarmOps · MCP server（阶段 3 实现）
 *
 * 形态：stdio transport（官方 SDK @modelcontextprotocol/sdk 1.32.x，低层 Server API），
 * 由 DSH 宿主 spawn 本进程；审计落盘、业务 RPC 全部经阶段 1/2 适配器（DshAuth/DshRpc/DshSessions/watch）。
 *
 * 七工具（签名=阶段 1/2 公共 API 的一层薄封装；D10 参数贴上游原生字段，不发明自有词汇表）：
 *   sessionCreate(workspaceId, dry_run?, confirm?)
 *   sessionSelectModel(sessionId, provider, model, reasoningEffort, dry_run?, confirm?)
 *   sessionRename(sessionId, title, dry_run?, confirm?)
 *   sessionSetPermission(sessionId, preset, dry_run?, confirm?)
 *   sessionPrompt(sessionId, content, mode?, dry_run?, confirm?)
 *   sessionList()                              —— 只读，无确认门
 *   sessionWatch(sessionDir, sessionId, cwd, afterSeq?) —— 只做 --once 巡检形态
 *
 * 护栏三层（D6，用户拍板"护栏必须配"）：
 *   ① workspace 动态传参：所有需要 workspaceId 的工具该参数必传（JSON Schema required），
 *      server 内不写死任何项目/workspace；接入控制=宿主 MCP 注册配置层。
 *   ② 危险动作确认门：写类五工具（Create/SelectModel/Rename/SetPermission/Prompt）默认
 *      dry_run=true 返回待确认摘要（含目标会话反查信息），只有 confirm=true 才真发；
 *      dry_run/confirm 为新增可选参数（D7：定型期只增不改名）。破坏类操作进 BLOCKED_TOOLS
 *      名单即被直接拒绝并回传说明（当前七工具均为创建/修改/查询类，名单机制在位）。
 *   ③ 审计日志：每次工具调用（含 dry_run/拒绝/参数错误）一条 JSONL：
 *      时间 / 调用方(clientVersion) / 工具 / 参数摘要(脱敏) / 目标 cwd / 返回 ok / 耗时 / 版本号，
 *      按 workspace 分组落盘——分组键：sessionCreate=workspaceId、会话级工具=目标会话 cwd、
 *      sessionWatch=参数 cwd、sessionList=global。位置：环境变量 SWARMOPS_AUDIT_DIR 覆盖 >
 *      默认 %APPDATA%\swarmops\audit\<分组>\audit-YYYYMMDD.log（按天轮转，不做自动清理）。
 *
 * D8 边界：sessionWatch 只做 --once 立时巡检（内部 readState 一次，不进 280s 长挂循环）；
 * 持续看守保持独立子代理模式（自监自证禁令），其底层可复用本包 watchSession/readState 代码路径。
 *
 * D7 纪律：工具只加不删、参数只增不改名；版本号入审计（swarmopsVersion + auditSchema）。
 * 安全约束：审计与错误信息不含 token/cookie（redactParams 打码；适配器层合同兜底）；
 * stdout 只走 MCP 协议帧——绝不向 stdout 打日志（watchSession 的合同行输出不复用，见下）。
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';

import { DshAuth } from '../adapters/dsh/auth.js';
import { DshRpc } from '../adapters/dsh/rpc.js';
import { DshSessions } from '../adapters/dsh/sessions.js';
import { formatOnceResultLine, locateSessionDir, readBodies, readLastTurn, readState } from '../adapters/dsh/watch.js';
import type { LogBody, WatchState } from '../adapters/dsh/watch.js';
import type { PermissionPreset, SessionInfo } from '../core/types.js';

/** 包版本（单一来源=package.json，createRequire 读取，避免双维护漂移） */
const require = createRequire(import.meta.url);
const SERVER_VERSION: string = (require('../../package.json') as { version: string }).version;

/** 审计条目结构版本（结构变更时递增，D7 版本号入审计） */
const AUDIT_SCHEMA_VERSION = 1;

/**
 * 破坏类操作拦截名单（护栏②第三道门）：命中即拒绝并回传说明，不进入确认门。
 * 当前七工具均为创建/修改/查询类，名单为空集；未来若引入删除/清空类工具，先进此名单，
 * 再配合用户确认卡片（D9：人是最终授权点）。
 */
const BLOCKED_TOOLS: ReadonlySet<string> = new Set<string>();

/** 需要走确认门（dry_run/confirm）的写类工具 */
const WRITE_TOOLS: ReadonlySet<string> = new Set<string>([
  'sessionCreate',
  'sessionSelectModel',
  'sessionRename',
  'sessionSetPermission',
  'sessionPrompt',
]);

/** 权限预设合法值（与阶段 1 上游实测一致） */
const PERMISSION_PRESETS: readonly PermissionPreset[] = [
  'read-only',
  'workspace-write',
  'danger-full-access',
];

/** 参数摘要里字符串值的截断上限（content 正文等只留预览，防审计膨胀） */
const VALUE_PREVIEW_MAX = 120;

/** dry_run 摘要里 content 正文预览长度（比审计摘要更短，够辨认即可） */
const CONTENT_PREVIEW_MAX = 80;

/** 敏感键名打码正则（审计参数摘要脱敏；适配器层另有不落凭据合同兜底） */
const SENSITIVE_KEY_RE = /(token|cookie|authorization|secret|password|credential)/i;

/** ============ 工具输出合同 ============ */

/** 单次工具调用的统一出口（分发层产出 → 审计 → 组装 CallToolResult） */
interface ToolOutcome {
  /** 业务是否成功（dry_run 摘要成功也算 ok=true；拒绝/异常/参数错为 false） */
  ok: boolean;
  /** MCP isError 标记 */
  isError: boolean;
  /** 返回给调用方的文本（JSON 序列化） */
  text: string;
  /** 审计分组键（workspace 维度，消毒后） */
  groupKey: string;
  /** 目标 cwd（审计用；拿不到为 null） */
  targetCwd: string | null;
  /** 出口形态（审计 outcome 字段） */
  outcome: 'executed' | 'dry_run' | 'rejected' | 'error' | 'invalid_args';
  /** 失败原因（error/invalid_args 时写入审计） */
  errorMessage?: string;
}

/** 工具调用上下文（main() 构造一次，分发层透传） */
interface ToolContext {
  sessions: DshSessions;
  server: Server;
  /** sessions 根目录（sessionLastReply 自动定位用；SWARMOPS_SESSIONS_ROOT 覆盖 > APPDATA 推导） */
  sessionsRoot: string;
}

/** ============ 参数收窄与脱敏 ============ */

/** 取必传 string 参数；缺失/类型不对返回 undefined（由校验层统一报错） */
function reqString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** 取可选 bool 参数（undefined=未传；非 boolean 一律 undefined 由校验层报错） */
function optBool(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  return typeof value === 'boolean' ? value : undefined;
}

/** 取可选枚举值（PromptMode 当前唯一实测值 'queue'，D10 不发明） */
function optPromptMode(args: Record<string, unknown>): 'queue' | undefined | 'invalid' {
  const value = args['mode'];
  if (value === undefined) return undefined;
  return value === 'queue' ? 'queue' : 'invalid';
}

/** 缺参错误的统一文案（列出期望形态，D7 参数错误信息友好） */
function invalidArgsError(expected: string): string {
  return `参数校验失败：${expected}`;
}

/** 审计参数摘要脱敏：敏感键打码；字符串超长截断留长度标注 */
function redactParams(args: Record<string, unknown>): Record<string, unknown> {
  const digest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      digest[key] = '[REDACTED]';
      continue;
    }
    if (typeof value === 'string') {
      digest[key] =
        value.length > VALUE_PREVIEW_MAX
          ? `${value.slice(0, VALUE_PREVIEW_MAX)}…(len=${value.length})`
          : value;
      continue;
    }
    digest[key] = value;
  }
  return digest;
}

/** 审计分组键消毒：小写化 + 非 [a-z0-9._-] 替换 '-'，防路径注入与大小写分叉 */
function sanitizeGroupKey(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return cleaned === '' ? 'unknown' : cleaned;
}

/** ============ 审计器（护栏③） ============ */

/**
 * 审计落盘：JSONL 每调用一行，按 workspace 分组目录、按天轮转文件。
 * - 根目录：SWARMOPS_AUDIT_DIR 环境变量 > %APPDATA%\swarmops\audit；
 * - 目录：<分组键>/audit-YYYYMMDD.log（本地日期；按天天然轮转，不做自动清理）；
 * - 写失败不吞：返回失败原因，由工具出口在结果里追加警示（护栏失效必须可见）。
 */
class AuditLogger {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = rootDir;
  }

  /** 追加一条审计；返回 null=成功，否则返回失败原因 */
  write(entry: Record<string, unknown>, groupKey: string): string | null {
    try {
      const now = new Date();
      const dir = join(this.rootDir, groupKey);
      mkdirSync(dir, { recursive: true });
      const dateStamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      const file = join(dir, `audit-${dateStamp}.log`);
      appendFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: 'utf8' });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }
}

/** 审计根目录解析（SWARMOPS_AUDIT_DIR 覆盖 > %APPDATA%\swarmops\audit，对齐 auth.ts 的 appData 布局） */
function resolveAuditRoot(): string {
  const override = process.env['SWARMOPS_AUDIT_DIR'];
  if (override !== undefined && override !== '') return override;
  const appData = process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'swarmops', 'audit');
}

/** sessions 根目录解析（S5：SWARMOPS_SESSIONS_ROOT 覆盖 > %APPDATA%\dsh-desktop\harness\sessions） */
function resolveSessionsRoot(): string {
  const override = process.env['SWARMOPS_SESSIONS_ROOT'];
  if (override !== undefined && override !== '') return override;
  const appData = process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'dsh-desktop', 'harness', 'sessions');
}

/** 组装一条审计条目（字段合同见文件头护栏③） */
function buildAuditEntry(fields: {
  tool: string;
  client: { name?: string; version?: string } | undefined;
  digest: Record<string, unknown>;
  targetCwd: string | null;
  groupKey: string;
  ok: boolean;
  outcome: ToolOutcome['outcome'];
  durationMs: number;
  errorMessage?: string;
}): Record<string, unknown> {
  return {
    auditSchema: AUDIT_SCHEMA_VERSION,
    swarmopsVersion: SERVER_VERSION,
    ts: new Date().toISOString(),
    tsEpochMs: Date.now(),
    tool: fields.tool,
    caller: {
      clientName: fields.client?.name ?? null,
      clientVersion: fields.client?.version ?? null,
    },
    paramsDigest: fields.digest,
    targetCwd: fields.targetCwd,
    workspaceGroup: fields.groupKey,
    ok: fields.ok,
    outcome: fields.outcome,
    durationMs: Math.round(fields.durationMs * 1000) / 1000,
    error: fields.errorMessage ?? null,
  };
}

/** ============ 会话反查（dry_run 摘要与审计 targetCwd 的数据源，best-effort） ============ */

/**
 * 从 SessionInfo 取 cwd：顶层优先（2026-10-17 上游漂移后 cwd 在条目顶层，见 core/types.ts
 * SessionInfo 注释）、投影兜底（旧版 DSH）。拿不到为 null。
 */
function sessionCwd(info: SessionInfo | undefined): string | null {
  if (info === undefined) return null;
  if (typeof info.cwd === 'string') return info.cwd;
  const cwd = info.projections?.values?.cwd;
  return typeof cwd === 'string' ? cwd : null;
}

/**
 * 目标会话反查（按 sessionId 匹配）。
 * 上游实测 sessionId 两种形态并存：主会话=session-<uuid>（全形态），子代理=<uuid>（裸形态）。
 * 调用方传任一形态都命中：裸 uuid 自动补前缀比对。
 */
function sessionIdsEqual(listed: string, asked: string): boolean {
  return listed === asked || listed === `session-${asked}` || `session-${listed}` === asked;
}

/** dry_run/真发前后的目标会话反查（失败不阻塞主流程，返回 undefined） */
async function tryLookupSession(
  ctx: ToolContext,
  sessionId: string,
): Promise<SessionInfo | undefined> {
  try {
    const list = await ctx.sessions.sessionList();
    return list.find((session) => sessionIdsEqual(session.sessionId, sessionId));
  } catch {
    return undefined;
  }
}

/** 反查结果 → 目标摘要块（dry_run 摘要的 target 字段） */
function describeTarget(info: SessionInfo | undefined): Record<string, unknown> {
  if (info === undefined) {
    return {
      found: false,
      note: '目标会话未在 session/list 命中（可能已关闭、sessionId 有误或反查失败）；请核对后重试',
    };
  }
  const values = info.projections?.values;
  const permission = values?.permissions?.currentValue;
  return {
    found: true,
    sessionId: info.sessionId,
    title: typeof values?.title === 'string' ? values.title : null,
    cwd: sessionCwd(info),
    running: info.running === true,
    blank: info.blank === true,
    permission: typeof permission === 'string' ? permission : null,
    /** 模型选择现状（S4/D30）：selectModel 前拍板看这里，缺失为 null */
    modelSelection: values?.modelSelection ?? null,
    /** token 用量与上下文水位（D31）：dry_run 拍板时一并可见 */
    tokenUsage: values?.tokenUsage ?? null,
    contextPressure: values?.contextPressure ?? null,
  };
}

/** ============ 确认门（护栏②） ============ */

/** 写类工具规格：真发闭包 + 预演展示内容 */
interface WriteGuardSpec {
  toolName: string;
  args: Record<string, unknown>;
  /** 会话级目标（sessionCreate 为 null） */
  sessionId: string | null;
  /** 上游 RPC 方法名（预演摘要展示用） */
  rpcMethod: string;
  /** 预演摘要的 wouldExecute 块 */
  wouldExecute: Record<string, unknown>;
  /** 审计分组键覆盖（sessionCreate 用 workspaceId 作组；会话级工具不传，按目标 cwd 归组） */
  workspaceGroup?: string;
  /** 真发闭包（confirm=true 时调用） */
  exec: () => Promise<unknown>;
  /** 真发成功后的结果格式化 */
  formatResult: (value: unknown) => Record<string, unknown>;
}

/**
 * 写类工具统一确认门流程：
 * - BLOCKED_TOOLS 命中 → 直接拒绝（第三道门）；
 * - confirm !== true → dry_run：反查目标会话（best-effort）→ 返回待确认摘要，不触上游写 RPC；
 * - confirm === true → 真发；成功后 best-effort 反查目标 cwd 供审计。
 * dry_run 与真发共享同一 exec 闭包（真发链路=摘要去掉确认包装后直接执行）。
 */
async function guardedWrite(spec: WriteGuardSpec, ctx: ToolContext): Promise<ToolOutcome> {
  if (BLOCKED_TOOLS.has(spec.toolName)) {
    return {
      ok: false,
      isError: true,
      outcome: 'rejected',
      text: JSON.stringify(
        {
          rejected: true,
          tool: spec.toolName,
          reason: `${spec.toolName} 属破坏类操作，已按护栏（D6）直接拒绝；如确需执行请由用户走确认卡片授权`,
        },
        null,
        2,
      ),
      groupKey: 'global',
      targetCwd: null,
    };
  }

  const confirm = optBool(spec.args, 'confirm') === true;
  if (!confirm) {
    // 预演：反查目标会话让摘要可用（总调度拍板要看目标现状），失败不阻塞
    const info = spec.sessionId !== null ? await tryLookupSession(ctx, spec.sessionId) : undefined;
    const cwd = sessionCwd(info);
    const text = JSON.stringify(
      {
        dryRun: true,
        tool: spec.toolName,
        confirmHint: '预演模式：未执行任何写操作。确认执行请传 confirm=true 重新调用（其余参数不变）',
        target: spec.sessionId !== null ? describeTarget(info) : null,
        wouldExecute: spec.wouldExecute,
      },
      null,
      2,
    );
    return {
      ok: true,
      isError: false,
      outcome: 'dry_run',
      text,
      groupKey: spec.workspaceGroup ?? (cwd !== null ? sanitizeGroupKey(cwd) : 'unknown'),
      targetCwd: cwd,
    };
  }

  const value = await spec.exec();
  // 真发成功后 best-effort 反查目标 cwd（审计维度；sessionCreate 反查无意义）
  const info = spec.sessionId !== null ? await tryLookupSession(ctx, spec.sessionId) : undefined;
  const cwd = sessionCwd(info);
  return {
    ok: true,
    isError: false,
    outcome: 'executed',
    text: JSON.stringify(spec.formatResult(value), null, 2),
    groupKey: spec.workspaceGroup ?? (cwd !== null ? sanitizeGroupKey(cwd) : 'unknown'),
    targetCwd: cwd,
  };
}

/** ============ 七工具 schema（D10 贴上游字段名；dry_run/confirm 为新增可选参数） ============ */

const TOOLS: readonly Tool[] = [
  {
    name: 'sessionCreate',
    description:
      '在指定 DSH workspace 新建会话，返回新 sessionId。写类工具：默认 dry_run=true 仅返回待确认摘要，confirm=true 才真正创建。',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: {
          type: 'string',
          description: 'DSH workspace 的 UUID（必传；server 不内置任何项目，动态传参护栏）',
        },
        dry_run: { type: 'boolean', description: '显式声明预演；默认即预演（true 语义）' },
        confirm: { type: 'boolean', description: '确认执行（true 才真正调用 session/create）' },
      },
      required: ['workspaceId'],
    },
  },
  {
    name: 'sessionSelectModel',
    description:
      '为会话选择模型（上游原生字段 reasoningEffort）。写类工具：默认 dry_run=true 仅返回待确认摘要，confirm=true 才真发。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '目标会话 UUID' },
        provider: { type: 'string', description: '模型提供方（如 modelreply）' },
        model: { type: 'string', description: '模型 id（如 glm-5.3-flash）' },
        reasoningEffort: { type: 'string', description: '推理力度（上游原生字段，如 max）' },
        dry_run: { type: 'boolean', description: '显式声明预演；默认即预演' },
        confirm: { type: 'boolean', description: '确认执行（true 才真正调用 session/selectModel）' },
      },
      required: ['sessionId', 'provider', 'model', 'reasoningEffort'],
    },
  },
  {
    name: 'sessionRename',
    description:
      '重命名会话（中文标题实测可写）。写类工具：默认 dry_run=true 仅返回待确认摘要，confirm=true 才真发。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '目标会话 UUID' },
        title: { type: 'string', description: '新标题（语义标题合同：<项目>-<批次>-<主题>）' },
        dry_run: { type: 'boolean', description: '显式声明预演；默认即预演' },
        confirm: { type: 'boolean', description: '确认执行（true 才真正调用 session/rename）' },
      },
      required: ['sessionId', 'title'],
    },
  },
  {
    name: 'sessionSetPermission',
    description:
      '设置会话权限预设并回读核验（经斜杠命令通道 /permission <preset>）。写类工具：默认 dry_run=true 仅返回待确认摘要，confirm=true 才真发。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '目标会话 UUID' },
        preset: {
          type: 'string',
          description: '权限预设',
          enum: [...PERMISSION_PRESETS],
        },
        dry_run: { type: 'boolean', description: '显式声明预演；默认即预演' },
        confirm: { type: 'boolean', description: '确认执行（true 才真正执行 /permission 命令）' },
      },
      required: ['sessionId', 'preset'],
    },
  },
  {
    name: 'sessionPrompt',
    description:
      '向会话投递消息（对会话注入任务，属高危动作）。默认 dry_run=true 返回待确认摘要（含目标会话现状），confirm=true 才真发。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '目标会话 UUID' },
        content: { type: 'string', description: '消息正文（文本块；服务端包装为上游 content 数组）' },
        mode: {
          type: 'string',
          description: "投递模式；默认 'queue'（读档待命制；当前唯一实测值）",
          enum: ['queue'],
        },
        dry_run: { type: 'boolean', description: '显式声明预演；默认即预演' },
        confirm: { type: 'boolean', description: '确认执行（true 才真正调用 session/prompt）' },
      },
      required: ['sessionId', 'content'],
    },
  },
  {
    name: 'sessionList',
    description:
      '列出全部 DSH 会话（含 API 建窗未发消息的 blank 会话）。只读，无确认门。条目含 sessionId/title/cwd/running/权限投影/'
      + 'modelSelection（模型选择：lastUsed=上轮实跑路由，next=下轮将用路由，sessionSelectModel 写入处）/'
      + 'tokenUsage（token 用量，uncachedInputTokens 为换窗观察口径）/contextPressure（上下文水位）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'sessionLastReply',
    description:
      '一键回取会话最后一轮 assistant 正文与终态详情（S5）：自动定位日志目录，免手工拼 sessionDir/猜 seq 区间。'
      + '返回 lastTurn 区间、bodies（正文，readBodies 同口径）、lastTurnEnd（turn/end 的 kind 与完整 reason——'
      + 'kind=error 时含上游错误详情如 PI_AI_ERROR 的 code/message）。只读，无确认门。'
      + 'sessionDir 可省略（按 sessionsRoot 自动定位）；cwd 必传（日志头一致性校验）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '会话 UUID（主会话 session-<uuid> 或子代理裸 uuid 均可）' },
        cwd: { type: 'string', description: '工作区 cwd（与日志头一致性校验）' },
        sessionDir: {
          type: 'string',
          description: '显式指定日志目录（…\\sessions\\--<cwd化名>--\\session-<id>\\）；省略时按 sessionsRoot 自动定位',
        },
      },
      required: ['sessionId', 'cwd'],
    },
  },
  {
    name: 'sessionWatch',
    description:
      '对会话日志做 --once 立时巡检（读一次日志返回当前六态：RUNNING/WAITING_START/TURN_END kind=completed|aborted|error）。'
      + '仅巡检形态；持续看守走独立子代理（D8），不进 MCP。'
      + '持续看守 deadline 分级口径（3.5b）：≤280 短查 / ≤600 常规批次 / ≤900 长任务（秒），idle-stall 须 < deadline。'
      + 'S1 反哺：可选 seqFrom/seqTo（成对，闭区间）触发轮次正文回查——返回区间内 assistant 轮次正文（bodies 字段），'
      + '供调度者按 seq 核验执行窗复述；区间过大时输出体积大，建议按单轮次区间调用。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionDir: {
          type: 'string',
          description: '会话日志目录（…\\sessions\\--<cwd化名>--\\session-<id>\\）',
        },
        sessionId: { type: 'string', description: '会话 UUID（与日志头 id 比对）' },
        cwd: { type: 'string', description: '锁定工作区 cwd（与日志头 cwd 比对）' },
        afterSeq: {
          type: 'number',
          description: '轮次起点游标（--once 巡检默认 -1，即全量日志取最新边界）',
        },
        seqFrom: {
          type: 'number',
          description: '正文回查闭区间起点（非负整数；与 seqTo 成对提供才生效）',
        },
        seqTo: {
          type: 'number',
          description: '正文回查闭区间终点（非负整数且 ≥ seqFrom；与 seqFrom 成对提供才生效）',
        },
      },
      required: ['sessionDir', 'sessionId', 'cwd'],
    },
  },
];

/** ============ 工具分发 ============ */

/** 与 CLI `swarmops watch --once` 的 RESULT 行逐字同构（waited 为本次 readState 实际耗时）；
 * 实现上收至 watch.ts 的 formatOnceResultLine（S1 消重，CLI 与 MCP 共用同一出口） */
function buildOnceResultLine(waitedMs: number, state: WatchState): string {
  return formatOnceResultLine(waitedMs, state);
}

/** sessionLastReply（S5）：sessionId/cwd 必传，sessionDir 可选（省略时自动定位）。
 * 正文与终态详情一次返回；定位失败/日志异常按 error 出口原样浮出（不静默降级）。 */
async function toolSessionLastReply(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const sessionId = reqString(args, 'sessionId');
  const cwd = reqString(args, 'cwd');
  const sessionDirArg = reqString(args, 'sessionDir');
  if (sessionId === undefined || cwd === undefined) {
    return invalidOutcome('sessionLastReply 需要必传参数 sessionId 与 cwd（均 string）');
  }
  let sessionDir: string;
  try {
    sessionDir = sessionDirArg ?? locateSessionDir(ctx.sessionsRoot, sessionId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, isError: true, outcome: 'error', text: JSON.stringify({ error: message }, null, 2), groupKey: sanitizeGroupKey(cwd), targetCwd: cwd, errorMessage: message };
  }
  const result = await readLastTurn(sessionDir, sessionId, cwd);
  const text = JSON.stringify(
    {
      sessionId,
      sessionDir,
      cwd: result.cwd,
      lastSeq: result.lastSeq,
      lastTurn: { seqFrom: result.seqFrom, seqTo: result.seqTo },
      lastTurnEnd: result.lastTurnEnd,
      bodies: { count: result.bodies.length, items: result.bodies },
    },
    null,
    2,
  );
  return { ok: true, isError: false, outcome: 'executed', text, groupKey: sanitizeGroupKey(cwd), targetCwd: cwd };
}

/** sessionWatch（--once 巡检形态）：readState 一次（不进长挂循环，D8）。
 * S1 反哺：可选 seqFrom/seqTo（闭区间）触发轮次正文回查（readBodies），
 * 结果 JSON 追加 bodies 字段；不传时输出与旧版逐字段一致（D7 只增不改名）。
 * 正文回查属调度者核验职能（D9），看守证词流仍以六态+边界为准（watch.ts 文件头注）。 */
async function toolSessionWatch(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolOutcome> {
  void ctx; // watch 为纯本地日志读取，无 RPC；ctx 预留给未来扩展（保持七工具签名统一）
  const sessionDir = reqString(args, 'sessionDir');
  const sessionId = reqString(args, 'sessionId');
  const cwd = reqString(args, 'cwd');
  if (sessionDir === undefined || sessionId === undefined || cwd === undefined) {
    return invalidOutcome('sessionWatch 需要 sessionDir/sessionId/cwd 三个必传 string 参数');
  }
  const afterSeqRaw = args['afterSeq'];
  let afterSeq = -1;
  if (afterSeqRaw !== undefined) {
    if (typeof afterSeqRaw !== 'number' || !Number.isInteger(afterSeqRaw) || afterSeqRaw < -1) {
      return invalidOutcome('sessionWatch 的 afterSeq 必须为大于等于 -1 的整数');
    }
    afterSeq = afterSeqRaw;
  }
  // S1：可选 seqFrom/seqTo（均非负整数且 to>=from；提供任一端则须成对）
  const seqFromRaw = args['seqFrom'];
  const seqToRaw = args['seqTo'];
  let seqFrom: number | undefined;
  let seqTo: number | undefined;
  if (seqFromRaw !== undefined || seqToRaw !== undefined) {
    const badRange = invalidOutcome('sessionWatch 的 seqFrom/seqTo 必须成对提供（非负整数，seqTo>=seqFrom；闭区间正文回查）');
    const fromOk = typeof seqFromRaw === 'number' && Number.isInteger(seqFromRaw) && seqFromRaw >= 0;
    const toOk = typeof seqToRaw === 'number' && Number.isInteger(seqToRaw) && seqToRaw >= 0;
    if (!fromOk || !toOk) return badRange;
    seqFrom = seqFromRaw as number;
    seqTo = seqToRaw as number;
    if (seqTo < seqFrom) return badRange;
  }

  const started = performance.now();
  const state = await readState(sessionDir, sessionId, cwd, afterSeq, null);
  const waitedMs = performance.now() - started;
  // 正文回查与状态巡检是两次独立读取（竞态注记见 readBodies docstring）；
  // 回查失败不吞——显式索要正文拿不到必须浮出，不能静默降级成纯巡检
  let bodies: LogBody[] | null = null;
  if (seqFrom !== undefined && seqTo !== undefined) {
    bodies = await readBodies(sessionDir, sessionId, cwd, seqFrom, seqTo);
  }
  const text = JSON.stringify(
    {
      once: true,
      sessionId: state.sessionId,
      cwd: state.cwd,
      logPath: state.path,
      format: state.format,
      cursorKind: state.cursorKind,
      status: state.status,
      boundary: state.boundary,
      lastSeq: state.lastSeq,
      lastType: state.lastType,
      lastTime: state.lastTime ?? null,
      waitedMs: Math.round(waitedMs * 1000) / 1000,
      resultLine: buildOnceResultLine(waitedMs, state),
      ...(bodies !== null ? { bodies: { seqFrom, seqTo, count: bodies.length, items: bodies } } : {}),
    },
    null,
    2,
  );
  return {
    ok: true,
    isError: false,
    outcome: 'executed',
    text,
    groupKey: sanitizeGroupKey(cwd),
    targetCwd: cwd,
  };
}

/** 参数校验失败的统一出口 */
function invalidOutcome(message: string): ToolOutcome {
  return {
    ok: false,
    isError: true,
    outcome: 'invalid_args',
    text: JSON.stringify({ error: message }, null, 2),
    groupKey: 'global',
    targetCwd: null,
    errorMessage: message,
  };
}

/** sessionCreate：workspaceId 必传（护栏①动态传参），确认门包装 */
async function toolSessionCreate(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const workspaceId = reqString(args, 'workspaceId');
  if (workspaceId === undefined) {
    return invalidOutcome('sessionCreate 需要必传参数 workspaceId（string，workspace UUID）；server 不内置任何项目');
  }
  return await guardedWrite(
    {
      toolName: 'sessionCreate',
      args,
      sessionId: null,
      rpcMethod: 'session/create',
      wouldExecute: { method: 'session/create', args: { workspaceId } },
      workspaceGroup: sanitizeGroupKey(workspaceId),
      exec: () => ctx.sessions.sessionCreate(workspaceId),
      formatResult: (value) => ({ executed: true, sessionId: typeof value === 'string' ? value : value }),
    },
    ctx,
  );
}

/** sessionSelectModel：四参必传，确认门包装 */
async function toolSessionSelectModel(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const sessionId = reqString(args, 'sessionId');
  const provider = reqString(args, 'provider');
  const model = reqString(args, 'model');
  const reasoningEffort = reqString(args, 'reasoningEffort');
  if (sessionId === undefined || provider === undefined || model === undefined || reasoningEffort === undefined) {
    return invalidOutcome('sessionSelectModel 需要必传参数 sessionId/provider/model/reasoningEffort（均 string）');
  }
  return await guardedWrite(
    {
      toolName: 'sessionSelectModel',
      args,
      sessionId,
      rpcMethod: 'session/selectModel',
      wouldExecute: { method: 'session/selectModel', args: { sessionId, provider, model, reasoningEffort } },
      exec: () => ctx.sessions.sessionSelectModel(sessionId, provider, model, reasoningEffort),
      formatResult: (value) => ({ executed: true, value: value ?? null }),
    },
    ctx,
  );
}

/** sessionRename：sessionId/title 必传，确认门包装 */
async function toolSessionRename(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const sessionId = reqString(args, 'sessionId');
  const title = reqString(args, 'title');
  if (sessionId === undefined || title === undefined) {
    return invalidOutcome('sessionRename 需要必传参数 sessionId 与 title（均 string）');
  }
  return await guardedWrite(
    {
      toolName: 'sessionRename',
      args,
      sessionId,
      rpcMethod: 'session/rename',
      wouldExecute: { method: 'session/rename', args: { sessionId, title } },
      exec: () => ctx.sessions.sessionRename(sessionId, title),
      formatResult: (value) => ({ executed: true, value: value ?? null }),
    },
    ctx,
  );
}

/** sessionSetPermission：sessionId/preset 必传（preset 枚举校验），确认门包装 */
async function toolSessionSetPermission(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const sessionId = reqString(args, 'sessionId');
  const presetRaw = args['preset'];
  const preset = PERMISSION_PRESETS.find((p) => p === presetRaw);
  if (sessionId === undefined || preset === undefined) {
    return invalidOutcome(
      `sessionSetPermission 需要必传参数 sessionId（string）与 preset（枚举：${PERMISSION_PRESETS.join(' | ')}）`,
    );
  }
  return await guardedWrite(
    {
      toolName: 'sessionSetPermission',
      args,
      sessionId,
      rpcMethod: 'commands/execute',
      wouldExecute: { method: 'commands/execute', args: { agentId: sessionId, line: `/permission ${preset}` } },
      exec: () => ctx.sessions.sessionSetPermission(sessionId, preset),
      formatResult: (value) => ({ executed: true, ...(value as Record<string, unknown>) }),
    },
    ctx,
  );
}

/** sessionPrompt：sessionId/content 必传（mode 枚举校验），确认门包装 */
async function toolSessionPrompt(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const sessionId = reqString(args, 'sessionId');
  const content = reqString(args, 'content');
  const mode = optPromptMode(args);
  if (sessionId === undefined || content === undefined) {
    return invalidOutcome('sessionPrompt 需要必传参数 sessionId（string）与 content（string 正文）');
  }
  if (mode === 'invalid') {
    return invalidOutcome("sessionPrompt 的 mode 当前仅支持 'queue'（D10 不发明未实测取值）");
  }
  const effectiveMode = mode ?? 'queue';
  return await guardedWrite(
    {
      toolName: 'sessionPrompt',
      args,
      sessionId,
      rpcMethod: 'session/prompt',
      wouldExecute: {
        method: 'session/prompt',
        args: {
          sessionId,
          mode: effectiveMode,
          contentChars: content.length,
          contentPreview: content.slice(0, CONTENT_PREVIEW_MAX),
        },
      },
      exec: () => ctx.sessions.sessionPrompt(sessionId, content, effectiveMode),
      formatResult: (value) => ({ executed: true, mode: effectiveMode, value: value ?? null }),
    },
    ctx,
  );
}

/** sessionList：只读直通 */
async function toolSessionList(ctx: ToolContext): Promise<ToolOutcome> {
  const sessions = await ctx.sessions.sessionList();
  const brief = sessions.map((session) => {
    const values = session.projections?.values;
    const permission = values?.permissions?.currentValue;
    return {
      sessionId: session.sessionId,
      title: typeof values?.title === 'string' ? values.title : null,
      cwd: sessionCwd(session),
      running: session.running === true,
      blank: session.blank === true,
      permission: typeof permission === 'string' ? permission : null,
      /** 模型选择投影（S4/D30：lastUsed=上轮实跑；next=下轮将用；缺失为 null） */
      modelSelection: values?.modelSelection ?? null,
      /** token 用量与上下文水位（D31：812 条实测 0 缺失；调度换窗决策的实时指标） */
      tokenUsage: values?.tokenUsage ?? null,
      contextPressure: values?.contextPressure ?? null,
      updatedAt: session.updatedAt ?? null,
    };
  });
  return {
    ok: true,
    isError: false,
    outcome: 'executed',
    text: JSON.stringify({ count: brief.length, sessions: brief }, null, 2),
    groupKey: 'global',
    targetCwd: null,
  };
}

/**
 * 单工具调用分发（含审计与统一出口）。所有出口都记审计（executed/dry_run/rejected/
 * error/invalid_args），审计失败在结果文本追加警示行（护栏失效必须可见）。
 */
async function handleToolCall(
  request: { params: { name: string; arguments?: Record<string, unknown> } },
  ctx: ToolContext,
  audit: AuditLogger,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const started = performance.now();
  const toolName = request.params.name;
  const args = (request.params.arguments ?? {}) as Record<string, unknown>;

  let outcome: ToolOutcome;
  if (toolName === 'sessionList') {
    outcome = await toolSessionList(ctx);
  } else if (toolName === 'sessionLastReply') {
    outcome = await toolSessionLastReply(args, ctx);
  } else if (toolName === 'sessionWatch') {
    outcome = await toolSessionWatch(args, ctx);
  } else if (toolName === 'sessionCreate') {
    outcome = await toolSessionCreate(args, ctx);
  } else if (toolName === 'sessionSelectModel') {
    outcome = await toolSessionSelectModel(args, ctx);
  } else if (toolName === 'sessionRename') {
    outcome = await toolSessionRename(args, ctx);
  } else if (toolName === 'sessionSetPermission') {
    outcome = await toolSessionSetPermission(args, ctx);
  } else if (toolName === 'sessionPrompt') {
    outcome = await toolSessionPrompt(args, ctx);
  } else {
    const message = `未知工具：${toolName}（当前注册：${TOOLS.map((t) => t.name).join(', ')}）`;
    outcome = { ok: false, isError: true, outcome: 'error', text: JSON.stringify({ error: message }, null, 2), groupKey: 'global', targetCwd: null, errorMessage: message };
  }

  const durationMs = performance.now() - started;
  const client = ctx.server.getClientVersion();
  const entry = buildAuditEntry({
    tool: toolName,
    client: client !== undefined ? { name: client.name, version: client.version } : undefined,
    digest: redactParams(args),
    targetCwd: outcome.targetCwd,
    groupKey: outcome.groupKey,
    ok: outcome.ok,
    outcome: outcome.outcome,
    durationMs,
    errorMessage: outcome.errorMessage,
  });
  const auditFailure = audit.write(entry, outcome.groupKey);
  const text = auditFailure === null ? outcome.text : `${outcome.text}\n[AUDIT_WRITE_FAILED: ${auditFailure}]`;

  return { content: [{ type: 'text', text }], isError: outcome.isError };
}

/** ============ server 组装与入口 ============ */

/** 组装并启动 stdio MCP server（dist 下由 node 直接运行本文件） */
export async function main(): Promise<void> {
  // SWARMOPS_HARNESS_LOG：测试注入口（指向假日志，让探针不依赖真实 DSH 运行时）；
  // 未设置时走默认推导，生产行为零变化（与 auth.ts harnessLogPath 最高优先级选项衔接）。
  const harnessLogOverride = process.env['SWARMOPS_HARNESS_LOG'];
  const auth = new DshAuth({ harnessLogPath: harnessLogOverride !== undefined && harnessLogOverride !== '' ? harnessLogOverride : undefined });
  const rpc = new DshRpc(auth);
  const sessions = new DshSessions(rpc);
  const audit = new AuditLogger(resolveAuditRoot());
  const sessionsRoot = resolveSessionsRoot();

  const server = new Server(
    { name: 'swarmops', version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );
  const ctx: ToolContext = { sessions, server, sessionsRoot };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...TOOLS] }));
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    handleToolCall(request, ctx, audit),
  );

  const transport = new StdioServerTransport();
  transport.onclose = () => process.exit(0);
  await server.connect(transport);
}

main().catch((err: unknown) => {
  // stdout 已交给 MCP 协议；启动失败写 stderr 后非零退出
  console.error('[swarmops-mcp] 启动失败:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
