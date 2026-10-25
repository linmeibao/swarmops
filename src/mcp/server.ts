/**
 * SwarmOps · MCP server（阶段 3 实现）
 *
 * 形态：stdio transport（官方 SDK @modelcontextprotocol/sdk 1.32.x，低层 Server API），
 * 由 DSH 宿主 spawn 本进程；审计落盘、业务 RPC 全部经阶段 1/2 适配器（DshAuth/DshRpc/DshSessions/watch）。
 *
 * 工具集（签名=阶段 1/2 公共 API 的一层薄封装；D10 参数贴上游原生字段，不发明自有词汇表）：
 *   默认暴露（流水线用得到的九个）：
 *     sessionOpen(cwd, title, provider, model, reasoningEffort, dry_run?, confirm?)
 *       —— 一次把窗开到可用：create → 核窗回读 → rename → selectModel → setPermission（三条边界见函数注释）
 *     sessionCreate(cwd, dry_run?, confirm?)
 *     sessionSelectModel(sessionId, provider, model, reasoningEffort, dry_run?, confirm?)
 *     sessionRename(sessionId, title, dry_run?, confirm?)
 *     sessionSetPermission(sessionId, preset, dry_run?, confirm?)
 *     sessionPrompt(sessionId, content, mode?, dry_run?, confirm?) —— 返回里带 sessionDir，省一次取目录调用
 *     sessionList(cwd?, sessionId?, running?, limit?) —— 只读；全量数百条，调度请带过滤
 *     sessionLastReply(sessionId, cwd, sessionDir?) —— 只取「最后一轮」，只读
 *     sessionTurnRange(sessionId, cwd, seqFrom, seqTo, sessionDir?) —— 只取「指定 seq 区间」，只读
 *   默认不暴露（流水线用不到；设 SWARMOPS_MCP_EXTRA_TOOLS=sessionWatch 放出）：
 *     sessionWatch(sessionId, cwd, sessionDir?, afterSeq?, seqFrom?, seqTo?) —— 只做 --once 巡检形态
 *
 * 护栏三层（D6，用户拍板"护栏必须配"）：
 *   ① 工作区动态定位：所有建窗工具 cwd 必传（JSON Schema required），workspaceId 由 server 按
 *      cwd 本地解析（缓存 harness/workspace-map.json → DSH 后端存储 harness/storages/workspace.json
 *      → GUI 排序表桥接 profiles/web/desktop-storage.json，D48 补第三来源），
 *      server 内不写死任何项目/workspace；解析失败显式报错并带修复指引，不猜、不取默认
 *      （错开到别的项目比报错更坏；上游无反查通道：session/list 无该字段、workspace/list 全 404）。
 *   ② 危险动作确认门：写类六工具（Open/Create/SelectModel/Rename/SetPermission/Prompt）默认
 *      dry_run=true 返回待确认摘要（含目标会话反查信息），只有 confirm=true 才真发；
 *      dry_run/confirm 为新增可选参数（D7：定型期只增不改名）。破坏类操作进 BLOCKED_TOOLS
 *      名单即被直接拒绝并回传说明（当前工具均为创建/修改/查询类，名单机制在位）。
 *   ③ 审计日志：每次工具调用（含 dry_run/拒绝/参数错误）一条 JSONL：
 *      时间 / 调用方(clientVersion) / 工具 / 参数摘要(脱敏) / 目标 cwd / 返回 ok / 耗时 / 版本号，
 *      按 workspace 分组落盘——分组键：建窗类（sessionCreate/sessionOpen）=调用方 cwd、
 *      会话级工具=目标会话 cwd、sessionWatch/sessionLastReply=参数 cwd、sessionList=global。位置：环境变量 SWARMOPS_AUDIT_DIR 覆盖 >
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
import { DEFAULT_PERMISSION_PRESET } from '../adapters/dsh/constants.js';
import { DshRemoteEvents } from '../adapters/dsh/remoteEvents.js';
import type { QuestionAnswer } from '../adapters/dsh/remoteEvents.js';
import { DshRpc } from '../adapters/dsh/rpc.js';
import { DshSessions } from '../adapters/dsh/sessions.js';
import type { PromptDelivery } from '../adapters/dsh/sessions.js';
import {
  lookupBackendWorkspace,
  lookupBridgedWorkspace,
  lookupCachedWorkspace,
  rememberWorkspace,
} from '../adapters/dsh/workspace.js';
import { formatOnceResultLine, locateSessionDir, readBodies, readLastTurn, readState, readTurnRange } from '../adapters/dsh/watch.js';
import type { LogBody, WatchState } from '../adapters/dsh/watch.js';
import type { PermissionCheckResult, PermissionPreset, SessionInfo } from '../core/types.js';

/** 包版本（单一来源=package.json，createRequire 读取，避免双维护漂移） */
const require = createRequire(import.meta.url);
const SERVER_VERSION: string = (require('../../package.json') as { version: string }).version;

/** 审计条目结构版本（结构变更时递增，D7 版本号入审计） */
const AUDIT_SCHEMA_VERSION = 2;

/**
 * 破坏类操作拦截名单（护栏②第三道门）：命中即拒绝并回传说明，不进入确认门。
 * 当前工具均为创建/修改/查询类，名单为空集；未来若引入删除/清空类工具，先进此名单，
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
  /** 仅 sessionPrompt 执行闭包产生，不从用户 args 或上游自由字段复制。 */
  delivery?: PromptDelivery;
}

/** 工具调用上下文（main() 构造一次，分发层透传） */
interface ToolContext {
  sessions: DshSessions;
  server: Server;
  /** sessions 根目录（sessionLastReply 自动定位用；SWARMOPS_SESSIONS_ROOT 覆盖 > APPDATA 推导） */
  sessionsRoot: string;
  /** harness 根目录（workspace 映射缓存所在；SWARMOPS_HARNESS_HOME 覆盖 > APPDATA 推导） */
  harnessHome: string;
  /** DSH GUI profile 目录（desktop-storage.json 桥接源；SWARMOPS_PROFILE_DIR 覆盖 > harnessHome/profiles/web） */
  profileDir: string;
  /** remote 事件流客户端（remote.mux + $events；挂起卡片程序化应答的基础设施，D40） */
  remoteEvents: DshRemoteEvents;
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

/** sessionPrompt 审计仅投影已知类型；非法值不遍历、不序列化，避免嵌套敏感数据泄露。 */
function projectPromptAuditParams(args: Record<string, unknown>): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const key of ['sessionId', 'content', 'mode', 'confirm', 'dry_run']) {
    if (!Object.hasOwn(args, key)) continue;
    const value = args[key];
    const valid = key === 'sessionId' || key === 'content'
      ? typeof value === 'string' && value.length > 0
      : key === 'mode' ? value === 'queue' : typeof value === 'boolean';
    projected[key] = valid ? value : '[INVALID]';
  }
  return projected;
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

/** harness 根目录解析（workspace-map.json 缓存所在；SWARMOPS_HARNESS_HOME 覆盖 > %APPDATA%\dsh-desktop\harness） */
function resolveHarnessHome(): string {
  const override = process.env['SWARMOPS_HARNESS_HOME'];
  if (override !== undefined && override !== '') return override;
  const appData = process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'dsh-desktop', 'harness');
}

/** GUI profile 目录解析（desktop-storage.json 桥接源；SWARMOPS_PROFILE_DIR 覆盖 > <harness>\profiles\web，2026-10-18 实测路径） */
function resolveProfileDir(): string {
  const override = process.env['SWARMOPS_PROFILE_DIR'];
  if (override !== undefined && override !== '') return override;
  return join(resolveHarnessHome(), 'profiles', 'web');
}

/** ============ workspaceId 动态解析（护栏①） ============ */

/**
 * 按 cwd 解析 workspaceId（sessionCreate/sessionOpen 建窗前调用）。
 * 顺序：缓存 → 后端权威存储 → GUI 排序表桥接（与 workspace.ts resolveWorkspaceIdByCwd 同序）；
 * 返回解析来源供预演摘要展示。三路都未命中返回 null——由调用方走显式报错（带修复指引）。
 *
 * 分来源逐路查（而非调一次 resolveWorkspaceIdByCwd 再猜来源）：来源必须是**实际命中那一层**，
 * 猜会把"后端存储命中"误标成 bridge，进而触发不该有的桥接晋升写缓存。
 * 后端存储是同步文件读，放在拉 session/list 之前——它命中时省掉一次全量会话清单拉取。
 */
async function resolveWorkspaceForCwd(
  ctx: ToolContext,
  cwd: string,
): Promise<{ workspaceId: string; source: 'cache' | 'store' | 'bridge' } | null> {
  const cached = lookupCachedWorkspace(ctx.harnessHome, cwd);
  if (cached !== undefined) return { workspaceId: cached, source: 'cache' };
  // 后端权威存储（D48）：harness/storages/workspace.json 的 tables.workspaces[].path，
  // path → workspaceId 直接映射，不依赖前端 flush，也不需 sessionId 中转。
  const stored = lookupBackendWorkspace(ctx.harnessHome, cwd);
  if (stored !== undefined) return { workspaceId: stored, source: 'store' };
  // 桥接数据源：sessionId → cwd 全量映射（内部直拉，不过 MCP 返回通道，无 895 条 spill 问题）。
  // 拉取失败不抛——按"未命中"继续走，让上层报错信息如实反映三路皆空。
  const sessionCwds = new Map<string, string>();
  try {
    for (const session of await ctx.sessions.sessionList()) {
      const cwdOf = sessionCwd(session);
      if (typeof cwdOf === 'string' && cwdOf.length > 0) sessionCwds.set(session.sessionId, cwdOf);
    }
  } catch {
    // 桥接数据源不可用：交由 lookupBridgedWorkspace 以空映射返回 undefined
  }
  const bridged = lookupBridgedWorkspace(ctx.profileDir, cwd, sessionCwds);
  return bridged !== undefined ? { workspaceId: bridged, source: 'bridge' } : null;
}

/** 解析失败的统一报错文案（自包含修复指引：调用方没有显式传 UUID 的退路，报错必须能指路） */
function workspaceResolveError(cwd: string, ctx: ToolContext): ToolOutcome {
  const message =
    `无法解析 workspaceId：cwd = ${cwd}。`
    + `未找到唯一有效映射（缺失、结构无效或候选有歧义）：① 缓存 ${join(ctx.harnessHome, 'workspace-map.json')}；`
    + `② DSH 后端工作区存储 ${join(ctx.harnessHome, 'storages', 'workspace.json')}（tables.workspaces[].path）；`
    + `③ GUI 排序表桥接 ${join(ctx.profileDir, 'desktop-storage.json')}（纯 API 建的会话不进 GUI 排序表）。`
    + `修复：先在 ② 里核对该 cwd 是否已有条目（新工作区应有）；若 ② 缺失或指向别的 UUID，`
    + `则确认该工作区对应的 workspace UUID 后，将其写入 workspace-map.json 的 byCwd：`
    + `{ "${cwd.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase()}": "<完整UUID>" }，然后重试。`
    + `server 不猜测、不取默认工作区（错开到别的项目比报错更坏）。`;
  return invalidOutcome(message);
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

/** 仅以实际回读 cwd 晋升桥接映射；不据请求值补造事实。 */
function rememberVerifiedWorkspace(ctx: ToolContext, cwd: string, workspaceId: string, info: SessionInfo | undefined): void {
  const actualCwd = sessionCwd(info);
  const norm = (value: string): string => value.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
  if (actualCwd !== null && norm(actualCwd) !== '' && norm(actualCwd) === norm(cwd)) {
    rememberWorkspace(ctx.harnessHome, cwd, workspaceId);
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
        confirmHint: '预演模式：未执行任何写操作。确认执行请移除 dry_run 并传 confirm=true，业务参数不变。',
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

/** ============ 工具 schema（D10 贴上游字段名；dry_run/confirm 为新增可选参数） ============ */

const TOOLS: readonly Tool[] = [
  {
    name: 'sessionCreate',
    description:
      '在指定工作区新建会话，返回新 sessionId。写类工具：默认 dry_run=true 仅返回待确认摘要，confirm=true 才真正创建。'
      + '工作区由 cwd 指定：server 按 cwd 本地解析 workspaceId（缓存 → DSH 后端工作区存储 → GUI 排序表桥接），不接受调用方传 UUID；解析失败显式报错并带修复指引。',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: {
          type: 'string',
          description: '调用方所在工作区路径（必传；server 据此解析 workspaceId：缓存 harness/workspace-map.json → DSH 后端存储 harness/storages/workspace.json → GUI 排序表桥接 profiles/web/desktop-storage.json）',
        },
        dry_run: { type: 'boolean', description: '显式声明预演；默认即预演（true 语义）' },
        confirm: { type: 'boolean', description: '确认执行（true 才真正调用 session/create）' },
      },
      required: ['cwd'],
    },
  },
  {
    name: 'sessionOpen',
    description:
      '一次把新会话开到可用状态：**开窗 → 核窗回读 → 改名 → 设模型 → 设权限**，按序执行。'
      + '写类工具：默认 dry_run=true 返回待确认摘要（列出将执行的 4 个上游动作），confirm=true 才真做。'
      + '任一步失败即停，返回 completedSteps / failedStep / failure；已建的窗**不自动回收**，由调用方决定续用或弃用。'
      + '返回 sessionId / cwd / permission（回读值）等事实，不做"能不能开跑"的判定。'
      + '窗口权限不接受调用方传入：固定设为 DSH 完全控制（danger-full-access，D36 实测根因——workspace-write 在本机使沙箱 grantWrite 被拒、pwsh 通道全瘫）。',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: {
          type: 'string',
          description: '调用方所在工作区路径（必传；server 据此解析 workspaceId：缓存 → DSH 后端工作区存储 → GUI 排序表桥接，不接受调用方传 UUID）',
        },
        title: { type: 'string', description: '会话标题（语义标题合同：<项目>-<批次>-<主题>）' },
        provider: { type: 'string', description: '模型提供方（如 modelreply）' },
        model: { type: 'string', description: '模型 id' },
        reasoningEffort: { type: 'string', description: '推理力度（上游原生字段，如 max）' },
        dry_run: { type: 'boolean', description: '显式声明预演；默认即预演' },
        confirm: { type: 'boolean', description: '确认执行（true 才真正开窗）' },
      },
      required: ['cwd', 'title', 'provider', 'model', 'reasoningEffort'],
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
    name: 'sessionAnswerQuestion',
    description:
      '程序化应答子会话挂起的 ask_user_question 卡片（D40）：经 remote.mux 事件流取挂起 eventId，'
      + 'POST /api/$events/result 回传答案，harness 随即兑现 tool/result 并唤醒挂起的 worker turn。'
      + '只对**挂起中**的问答生效（eventId 一次性，答复后缓存即清）。'
      + 'answers 每项：{id=问题 id（从挂起快照取）, selected=[选中的选项 label 原文]}；'
      + 'label 必须与 pending.questions 的 options label 逐字一致（防呆，不支持自由文本——UI 自定义输入通道未实测）。'
      + '**纪律铁律（用户暴怒纠偏立）**：调用前主对话必须已在主窗口向用户问过并拿到选择——严禁未问即投、严禁替用户选。'
      + '本工具无确认门（问用户即确认门），但每次调用都进审计。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '目标会话 UUID（挂起卡片的发起会话）' },
        answers: {
          type: 'array',
          description: '答案数组（与挂起请求的 questions 一一对应）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '问题 id（挂起快照 questions[].id）' },
              selected: {
                type: 'array',
                description: '选中的选项 label 列表（multiSelect=true 可多项且不重复；缺省单选；空数组表示用户明确跳过）',
                items: { type: 'string' },
              },
            },
            required: ['id', 'selected'],
          },
        },
      },
      required: ['sessionId', 'answers'],
    },
  },
  {
    name: 'sessionPrompt',
    description:
      '向会话投递消息（对会话注入任务，属高危动作）。未确认默认预演；仅 confirm=true 且未显式 dry_run=true 才真发。'
      + '本工具显式 dry_run=true 优先，即便同时 confirm=true 也零投递；两字段须为 boolean。'
      + '真实尝试返回本地 requestId 与 deliveryState：accepted 仅指上游确认受理，不代表执行完成；unknown 不证明已发出或未投递。'
      + '未知态先核现场，禁止据此自动重发；仅既有401认证刷新保持同业务键有界重试。',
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
      '列出 DSH 会话（含 API 建窗未发消息的 blank 会话）。只读，无确认门。条目含 sessionId/title/cwd/running/权限投影/'
      + 'modelSelection（模型选择：lastUsed=上轮实跑路由，next=下轮将用路由，sessionSelectModel 写入处）/'
      + 'tokenUsage（token 用量，uncachedInputTokens 为换窗观察口径）/contextPressure（上下文水位）。'
      + '全量可达数百条（实战 895 条 / 700KB+）——调度时务必带过滤：本项目的窗用 cwd，单个窗用 sessionId，'
      + '只看在跑的用 running，只要最近几条用 limit；返回里的 total = 过滤前总数。',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: '按工作区路径过滤（Windows 口径：忽略大小写与尾部斜杠）' },
        sessionId: { type: 'string', description: '只回这一个会话' },
        running: { type: 'boolean', description: 'true = 只回运行中的会话' },
        limit: { type: 'integer', description: '只回前 N 条（上游按更新时间倒序）' },
      },
    },
  },
  {
    name: 'sessionLastReply',
    description:
      '回取会话**最后一轮**的 assistant 正文与终态详情（S5）：自动定位日志目录，免手工拼 sessionDir。'
      + '返回 lastTurn 区间、bodies（正文，readBodies 同口径）、lastTurnEnd（turn/end 的 kind 与完整 reason——'
      + 'kind=error 时含上游错误详情如 PI_AI_ERROR 的 code/message）。只读，无确认门。'
      + 'sessionDir 可省略（按 sessionsRoot 自动定位）；cwd 必传（日志头一致性校验）。'
      + '要按指定 seq 区间回取（核验 relay 锁定的那个终态轮），用 sessionTurnRange。',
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
    name: 'sessionTurnRange',
    description:
      '回取**指定 seq 闭区间**内的 assistant 正文，以及区间内最后一个 turn/end（只读，无确认门）。'
      + '用途单一：核验看守报出的那个终态轮——relay 锁的是冻结游标后的**第一个** turn/end，'
      + '而 sessionLastReply 取的是**最新**轮，长任务里两者会分叉，核验必须按 seq 定位。'
      + '典型调用：seqFrom = 冻结游标 + 1，seqTo = relay 报的 turn_end_seq。'
      + '返回 lastTurn 区间、targeted、lastTurnEnd、bodies；sessionDir 可省略（自动定位），cwd 必传。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '会话 UUID（主会话 session-<uuid> 或子代理裸 uuid 均可）' },
        cwd: { type: 'string', description: '工作区 cwd（与日志头一致性校验）' },
        seqFrom: { type: 'number', description: '闭区间起点（非负整数；通常 = 冻结游标 + 1）' },
        seqTo: { type: 'number', description: '闭区间终点（非负整数且 ≥ seqFrom；通常 = relay 报的 turn_end_seq）' },
        sessionDir: {
          type: 'string',
          description: '显式指定日志目录（…\\sessions\\--<cwd化名>--\\session-<id>\\）；省略时按 sessionsRoot 自动定位',
        },
      },
      required: ['sessionId', 'cwd', 'seqFrom', 'seqTo'],
    },
  },
  {
    name: 'sessionWatch',
    description:
      '对会话日志做 --once 立时巡检（读一次日志返回当前七态：RUNNING/WAITING_START/WAITING_INPUT/TURN_END kind=completed|aborted|error）。'
      + 'WAITING_INPUT（D37）= 轮次进行中但停在等待类工具（ask_user_question）的未闭环 tool/call 上——worker 弹卡片/等审批，子会话已停下来等外部输入；此态不是终态，但看守必须立即回报主对话。'
      + '仅巡检形态；持续看守走独立子代理（D8），不进 MCP。'
      + '持续看守不由本工具承担（D8）：改派独立子代理跑 CLI `swarmops watch --relay`（默认单棒 300 秒、总墙钟 2400 秒）。'
      + 'CLI 普通看守形态的参数域：deadline (0,900] 秒（默认 280）、idle-stall 为 0（关闭）或 (0,870] 且须小于 deadline；'
      + 'relay 形态改用 --relay-slice/--relay-total，且与 --deadline 互斥。'
      + 'S1 反哺：可选 seqFrom/seqTo（成对，闭区间）触发轮次正文回查——返回区间内 assistant 轮次正文（bodies 字段），'
      + '供调度者按 seq 核验执行窗复述；区间过大时输出体积大，建议按单轮次区间调用。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionDir: {
          type: 'string',
          description: '会话日志目录（…\\sessions\\--<cwd化名>--\\session-<id>\\）；可省略，省略时按 sessionsRoot 自动定位（与 sessionLastReply 同款）',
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
      required: ['sessionId', 'cwd'],
    },
  },
];

/** 调度流水线必需的工具（默认只暴露这七个）。
 * 用户主张「方法尽量少，用不到的不要摆出来」：sessionWatch 不在流水线里——持续看守走 CLI（D8），
 * 收口核验走 sessionLastReply；它留在工具列表里只会诱使模型在不该巡检的场景误调。
 * 故默认不暴露：代码保留（D7 只加不删不被破坏），需要时用环境变量放出来。 */
const PIPELINE_TOOLS: ReadonlySet<string> = new Set([
  'sessionOpen',
  'sessionCreate',
  'sessionSelectModel',
  'sessionRename',
  'sessionSetPermission',
  'sessionPrompt',
  'sessionAnswerQuestion',
  'sessionList',
  'sessionLastReply',
  'sessionTurnRange',
]);

/** 额外放出的工具（逗号分隔），例：SWARMOPS_MCP_EXTRA_TOOLS=sessionWatch */
const EXTRA_TOOLS: ReadonlySet<string> = new Set(
  (process.env['SWARMOPS_MCP_EXTRA_TOOLS'] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== ''),
);

/** 实际暴露的工具：tools/list 与调用校验共用同一份，避免"列表里看不见却调得动"的口径漂移 */
const EXPOSED_TOOLS: readonly Tool[] = TOOLS.filter(
  (tool) => PIPELINE_TOOLS.has(tool.name) || EXTRA_TOOLS.has(tool.name),
);
const EXPOSED_TOOL_NAMES: ReadonlySet<string> = new Set(EXPOSED_TOOLS.map((tool) => tool.name));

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
  const sessionDir = sessionDirArg ?? locateSessionDir(ctx.sessionsRoot, sessionId);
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

/** sessionTurnRange：按显式 seq 闭区间回取（与 sessionLastReply 分列两个工具——
 * 「取最新轮」和「取指定区间」各自只有一个行为，模型看名字就知道该调哪个，
 * 不必靠"传不传 seq 参数"来切换语义）。 */
async function toolSessionTurnRange(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const sessionId = reqString(args, 'sessionId');
  const cwd = reqString(args, 'cwd');
  const sessionDirArg = reqString(args, 'sessionDir');
  if (sessionId === undefined || cwd === undefined) {
    return invalidOutcome('sessionTurnRange 需要必传参数 sessionId 与 cwd（均 string）');
  }
  const seqFromRaw = args['seqFrom'];
  const seqToRaw = args['seqTo'];
  const fromOk = typeof seqFromRaw === 'number' && Number.isInteger(seqFromRaw) && seqFromRaw >= 0;
  const toOk = typeof seqToRaw === 'number' && Number.isInteger(seqToRaw) && seqToRaw >= 0;
  if (!fromOk || !toOk) {
    return invalidOutcome('sessionTurnRange 需要必传参数 seqFrom 与 seqTo（均非负整数，闭区间）');
  }
  const seqFrom = seqFromRaw as number;
  const seqTo = seqToRaw as number;
  if (seqTo < seqFrom) {
    return invalidOutcome('sessionTurnRange 的 seqTo 必须大于等于 seqFrom');
  }
  const sessionDir = sessionDirArg ?? locateSessionDir(ctx.sessionsRoot, sessionId);
  const range = await readTurnRange(sessionDir, sessionId, cwd, seqFrom, seqTo);
  const text = JSON.stringify(
    {
      sessionId,
      sessionDir,
      cwd: range.cwd,
      lastSeq: range.lastSeq,
      lastTurn: { seqFrom: range.seqFrom, seqTo: range.seqTo },
      lastTurnEnd: range.turnEnd,
      targeted: { seqFrom: range.seqFrom, seqTo: range.seqTo },
      bodies: { count: range.bodies.length, items: range.bodies },
    },
    null,
    2,
  );
  return { ok: true, isError: false, outcome: 'executed', text, groupKey: sanitizeGroupKey(cwd), targetCwd: cwd };
}
/** sessionWatch（--once 巡检形态）：readState 一次（不进长挂循环，D8）。
 * 默认不在 tools/list 暴露（流水线用不到；需要时设 SWARMOPS_MCP_EXTRA_TOOLS=sessionWatch）。
 * S1 反哺：可选 seqFrom/seqTo（闭区间）触发轮次正文回查（readBodies），
 * 结果 JSON 追加 bodies 字段；不传时输出与旧版逐字段一致（D7 只增不改名）。
 * 正文回查属调度者核验职能（D9），看守证词流仍以七态+边界为准（watch.ts 文件头注）。 */
async function toolSessionWatch(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolOutcome> {
  const sessionDirArg = reqString(args, 'sessionDir');
  const sessionId = reqString(args, 'sessionId');
  const cwd = reqString(args, 'cwd');
  if (sessionId === undefined || cwd === undefined) {
    return invalidOutcome('sessionWatch 需要必传参数 sessionId 与 cwd（均 string）');
  }
  // 对称化：sessionDir 可省略，走与 sessionLastReply 同一条自动定位（原先必传，调用方得先绕一圈去取目录）
  const sessionDir = sessionDirArg ?? locateSessionDir(ctx.sessionsRoot, sessionId);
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

/** 只公开内建/本项目异常类别，避免 Error.name 被上游任意填充后泄露。 */
function safeErrorType(err: unknown): string {
  if (!(err instanceof Error)) return '未知异常';
  const known = new Set(['Error', 'TypeError', 'RangeError', 'DshError', 'DshRpcError']);
  return known.has(err.name) ? err.name : '上游异常';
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

/** 分发异常的统一安全出口：异常正文不回传、不入审计，只记录固定脱敏说明。 */
async function dispatchErrorOutcome(
  toolName: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolOutcome> {
  const safeMessage = 'MCP 工具执行失败；异常详情已脱敏。';
  let targetCwd: string | null = null;
  let groupKey = 'global';

  if (toolName === 'sessionCreate' || toolName === 'sessionOpen') {
    // 建窗类：workspaceId 已内部化，审计分组键按调用方 cwd（与 workspace 一对一）
    const cwd = reqString(args, 'cwd');
    if (cwd !== undefined) groupKey = sanitizeGroupKey(cwd);
  } else if (toolName === 'sessionLastReply' || toolName === 'sessionWatch') {
    targetCwd = reqString(args, 'cwd') ?? null;
    if (targetCwd !== null) groupKey = sanitizeGroupKey(targetCwd);
  } else if (WRITE_TOOLS.has(toolName)) {
    const sessionId = reqString(args, 'sessionId');
    if (sessionId !== undefined) {
      // 会话级写工具不信任额外 cwd 参数；尽力从目标会话取得审计分组。
      targetCwd = sessionCwd(await tryLookupSession(ctx, sessionId));
      if (targetCwd !== null) groupKey = sanitizeGroupKey(targetCwd);
    }
  }

  return {
    ok: false,
    isError: true,
    outcome: 'error',
    text: JSON.stringify({ error: safeMessage }, null, 2),
    groupKey,
    targetCwd,
    errorMessage: safeMessage,
  };
}

/** sessionCreate：cwd 必传（护栏①工作区动态定位），workspaceId 由 server 按 cwd 解析，确认门包装 */
async function toolSessionCreate(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const cwd = reqString(args, 'cwd');
  if (cwd === undefined) {
    return invalidOutcome('sessionCreate 需要必传参数 cwd（string，调用方工作区路径；workspaceId 由 server 按 cwd 解析）');
  }
  const resolved = await resolveWorkspaceForCwd(ctx, cwd);
  if (resolved === null) return workspaceResolveError(cwd, ctx);
  const workspaceId = resolved.workspaceId;
  return await guardedWrite(
    {
      toolName: 'sessionCreate',
      args,
      sessionId: null,
      rpcMethod: 'session/create',
      wouldExecute: {
        method: 'session/create',
        args: { workspaceId },
        workspaceResolution: { cwd, workspaceId, source: resolved.source },
      },
      workspaceGroup: sanitizeGroupKey(workspaceId),
      exec: async () => {
        const value = await ctx.sessions.sessionCreate(workspaceId);
        if (resolved.source === 'bridge') {
          const info = await tryLookupSession(ctx, value);
          rememberVerifiedWorkspace(ctx, cwd, workspaceId, info);
        }
        return value;
      },
      formatResult: (value) => ({ executed: true, sessionId: typeof value === 'string' ? value : value }),
    },
    ctx,
  );
}

/** sessionOpen：把「开窗 → 核窗 → 改名 → 设模型 → 设权限」压成一次调用。
 *
 * 动因（用户主张：流程里连着做、且每步都在等上一步结果的调用就该封装成一次，
 * 别让模型分 5 次调、记 5 个中间值、每步后再自己判断"过没过"）：这五步本质是同一件事
 * ——把一扇新窗配置到可用状态。
 *
 * 三条边界（不可越）：
 * ① 确认门保留：本工具自身遵守 dry_run/confirm，内部步骤不再各弹一次门（否则封装没有意义）；
 * ② 不下判定：只回报各步事实（含 permission 回读值），"这批能不能开跑"归调度者（D9）；
 * ③ 不假装原子：某步失败即停并**如实列出已完成步骤**，已建的窗不静默回收——
 *    回滚会抹掉"已经发生过的事实"，比部分成功更坏。
 * ④ 工作区定位：workspaceId 不来自调用方——server 按 cwd 解析（缓存 → DSH 后端工作区存储 → GUI 桥接），
 *    解析失败直接报错（带修复指引），不带病进确认门。
 * ⑤ 权限固定：preset 不从调用方收取，一律 DEFAULT_PERMISSION_PRESET（DSH 完全控制）——
 *    workspace-write 本机实测瘫 pwsh 通道（D36），且权限属环境相关决策，
 *    不该由每次调用方临场决定；确需其他权限由用户点名后走 sessionSetPermission 零件。
 */
async function toolSessionOpen(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const cwd = reqString(args, 'cwd');
  const title = reqString(args, 'title');
  const provider = reqString(args, 'provider');
  const model = reqString(args, 'model');
  const reasoningEffort = reqString(args, 'reasoningEffort');
  if (cwd === undefined) {
    return invalidOutcome('sessionOpen 需要必传参数 cwd（string，调用方工作区路径；workspaceId 由 server 按 cwd 解析）');
  }
  if (
    title === undefined ||
    provider === undefined ||
    model === undefined ||
    reasoningEffort === undefined
  ) {
    return invalidOutcome(
      'sessionOpen 需要必传参数 title/provider/model/reasoningEffort（均 string）；窗口权限固定为完全控制，不接受传入',
    );
  }
  const resolved = await resolveWorkspaceForCwd(ctx, cwd);
  if (resolved === null) return workspaceResolveError(cwd, ctx);
  const workspaceId = resolved.workspaceId;
  return await guardedWrite(
    {
      toolName: 'sessionOpen',
      args,
      sessionId: null,
      rpcMethod: 'session/create（+ rename / selectModel / commands:execute）',
      wouldExecute: {
        steps: [
          { method: 'session/create', args: { workspaceId } },
          { method: 'session/rename', args: { title } },
          { method: 'session/selectModel', args: { provider, model, reasoningEffort } },
          { method: 'commands/execute', args: { line: `/permission ${DEFAULT_PERMISSION_PRESET}` } },
        ],
        note: '按序执行；任一步失败即停并回报已完成步骤（不自动回收已建的窗）',
        workspaceResolution: { cwd, workspaceId, source: resolved.source },
      },
      workspaceGroup: sanitizeGroupKey(workspaceId),
      exec: async () => {
        const state: { completed: string[]; failedAt: string | null; failure: string | null } = {
          completed: [],
          failedAt: null,
          failure: null,
        };
        const sessionId = await ctx.sessions.sessionCreate(workspaceId);
        state.completed.push('create');
        const runStep = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
          if (state.failedAt !== null) return;
          try {
            await fn();
            state.completed.push(name);
          } catch (err: unknown) {
            state.failedAt = name;
            // 仅保留恢复所需事实；异常 message/cause 可能含上游凭据或用户数据。
            const errorType = safeErrorType(err);
            state.failure = `${name} 步骤未完成（${errorType}；上游详情已脱敏），可保留已建会话并核对状态后重试该步骤。`;
          }
        };
        await runStep('rename', () => ctx.sessions.sessionRename(sessionId, title));
        await runStep('selectModel', () =>
          ctx.sessions.sessionSelectModel(sessionId, provider, model, reasoningEffort),
        );
        let permissionCheck: PermissionCheckResult | null = null;
        await runStep('setPermission', async () => {
          permissionCheck = await ctx.sessions.sessionSetPermission(sessionId, DEFAULT_PERMISSION_PRESET);
        });
        // 保留 setPermission 自身的回读；末次 best-effort 快照独立返回，不用 requested 补事实。
        // allStepsCompleted 仍只表示步骤调用未抛错，不代表权限/模型/cwd 已符合请求。
        const info = await tryLookupSession(ctx, sessionId);
        if (resolved.source === 'bridge') {
          rememberVerifiedWorkspace(ctx, cwd, workspaceId, info);
        }
        const values = info?.projections?.values;
        const permission = values?.permissions?.currentValue;
        return {
          sessionId,
          completedSteps: state.completed,
          failedStep: state.failedAt,
          failure: state.failure,
          cwd: sessionCwd(info),
          title: typeof values?.title === 'string' ? values.title : null,
          permission: typeof permission === 'string' ? permission : null,
          permissionCheck,
          modelSelection: values?.modelSelection ?? null,
          requested: { cwd, title, provider, model, reasoningEffort },
        };
      },
      formatResult: (value) => {
        const v = value as Record<string, unknown>;
        return { executed: true, allStepsCompleted: v['failedStep'] === null, ...v };
      },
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

/** 定位日志目录（best-effort）：失败返回 null——"顺手带出目录"这类辅助信息不该拖垮主操作 */
function safeLocateSessionDir(root: string, sessionId: string): string | null {
  try {
    return locateSessionDir(root, sessionId);
  } catch {
    return null;
  }
}

/** sessionPrompt：sessionId/content 必传（mode 枚举校验），确认门包装。
 * 返回里带上 sessionDir（合并优化）：投递完就把日志目录一并交出，调度者不必为"取目录"再调一次 sessionLastReply。 */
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
  for (const key of ['confirm', 'dry_run']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') {
      return invalidOutcome(`sessionPrompt 的 ${key} 必须为 boolean`);
    }
  }
  const effectiveMode = mode ?? 'queue';
  let delivery: PromptDelivery | undefined;
  try {
    const outcome = await guardedWrite(
      {
        toolName: 'sessionPrompt',
        // 显式预演优先于 confirm，且不为预演生成投递尝试事实。
        args: args['dry_run'] === true ? { ...args, confirm: false } : args,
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
        exec: () => ctx.sessions.sessionPrompt(sessionId, content, effectiveMode, (fact) => { delivery = fact; }),
        formatResult: (value) => ({
          executed: true,
          mode: effectiveMode,
          value: value ?? null,
          sessionDir: safeLocateSessionDir(ctx.sessionsRoot, sessionId),
          ...(delivery ?? {}),
        }),
      },
      ctx,
    );
    return { ...outcome, delivery };
  } catch {
    // 只复用统一脱敏出口的固定文案；绝不传播异常正文、错误码或上游附加字段。
    // accepted 之后的本地后处理失败也不得被误标为 rejected/unknown。
    const outcome = await dispatchErrorOutcome('sessionPrompt', args, ctx);
    return {
      ...outcome,
      delivery,
      text: JSON.stringify({ error: outcome.errorMessage, ...(delivery ?? {}) }, null, 2),
    };
  }
}

/**
 * sessionAnswerQuestion（D40）：程序化应答挂起的 ask_user_question 卡片。
 * 链路：remoteEvents 挂起缓存（waterfall 帧实时缓存）→ $events/result 回传
 * → harness 兑现 tool/result（callId 匹配）→ worker turn 恢复。
 * 防呆：answers.id 须命中挂起快照的 question id；selected 须是该问题 options 的 label 原文。
 * 纪律铁律：调用前主对话必须已在主窗口向用户问过并拿到选择（严禁未问即投、严禁替用户选）。
 */
async function toolSessionAnswerQuestion(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const sessionId = reqString(args, 'sessionId');
  if (sessionId === undefined) {
    return invalidOutcome('sessionAnswerQuestion 需要必传参数 sessionId（string）');
  }
  const rawAnswers = args['answers'];
  if (!Array.isArray(rawAnswers) || rawAnswers.length === 0) {
    return invalidOutcome('sessionAnswerQuestion 需要必传参数 answers（非空数组，每项 {id, selected[]}）');
  }
  const answers: QuestionAnswer[] = [];
  for (const item of rawAnswers) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return invalidOutcome('answers 每项必须是对象 {id: string, selected: string[]}');
    }
    const record = item as Record<string, unknown>;
    if (Object.keys(record).some((key) => key !== 'id' && key !== 'selected')) {
      return invalidOutcome('answers 每项只支持 id/selected，不支持 custom 等额外字段（不得静默丢弃答案）');
    }
    const id = record['id'];
    const selected = record['selected'];
    if (typeof id !== 'string' || id === '') {
      return invalidOutcome('answers 每项的 id 必须是非空字符串（挂起快照 questions[].id）');
    }
    // DSH 以空 selected 表示明确跳过；它仍须作为一个答案项出现，不等于漏答。
    if (!Array.isArray(selected) || selected.some((s) => typeof s !== 'string' || s === '')) {
      return invalidOutcome(`answers[${id}].selected 必须是字符串数组（选项 label 原文；空数组表示明确跳过）`);
    }
    if (new Set(selected).size !== selected.length) {
      return invalidOutcome(`answers[${id}].selected 不得包含重复 label`);
    }
    answers.push({ id, selected: selected as string[] });
  }

  const pending = ctx.remoteEvents.getPending(sessionId);
  if (pending === undefined) {
    const others = ctx.remoteEvents.listPending().map((p) => p.agentId);
    return {
      ok: false,
      isError: true,
      outcome: 'error',
      text: JSON.stringify(
        {
          error: `会话 ${sessionId} 没有挂起中的 ask_user_question 请求`,
          pendingAgentIds: others,
          hint: '事件流未连接/已答复/非问答类挂起；watcher 检出 WAITING_INPUT 后调用本工具',
        },
        null,
        2,
      ),
      groupKey: 'global',
      targetCwd: null,
      errorMessage: `no pending question for ${sessionId}`,
    };
  }

  // waterfall 是服务词汇 multiSelect（不是模型入参 multi_select）；只用完整快照核对，不回投探值。
  const questions = new Map<string, { labels: string[]; multiSelect: boolean }>();
  for (const item of pending.questions) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return invalidOutcome('挂起快照 questions 每项必须是问题对象；未提交答案');
    }
    const question = item as Record<string, unknown>;
    const id = question['id'];
    if (typeof id !== 'string' || id === '' || questions.has(id)) {
      return invalidOutcome('挂起快照 questions 的 id 必须是唯一非空字符串；未提交答案');
    }
    if (question['multiSelect'] !== undefined && typeof question['multiSelect'] !== 'boolean') {
      return invalidOutcome('挂起快照 multiSelect 必须是 boolean 或缺省；未提交答案');
    }
    const options = question['options'] === undefined ? [] : question['options'];
    if (!Array.isArray(options)) {
      return invalidOutcome('挂起快照 options 必须是数组或缺省；未提交答案');
    }
    const labels: string[] = [];
    for (const option of options) {
      if (typeof option !== 'object' || option === null || Array.isArray(option)
        || typeof (option as Record<string, unknown>)['label'] !== 'string') {
        return invalidOutcome('挂起快照 options 每项必须含字符串 label；未提交答案');
      }
      labels.push((option as Record<string, unknown>)['label'] as string);
    }
    questions.set(id, { labels, multiSelect: question['multiSelect'] === true });
  }
  const problems: string[] = [];
  const answered = new Set<string>();
  for (const answer of answers) {
    if (answered.has(answer.id)) problems.push(`问题 id "${answer.id}" 重复作答`);
    answered.add(answer.id);
    const question = questions.get(answer.id);
    if (question === undefined) {
      problems.push(`问题 id "${answer.id}" 不在挂起快照中`);
      continue;
    }
    if (!question.multiSelect && answer.selected.length > 1) {
      problems.push(`问题 "${answer.id}" 是单选，不得选择多个 label`);
    }
    for (const selectedLabel of answer.selected) {
      if (!question.labels.includes(selectedLabel)) {
        problems.push(`问题 "${answer.id}" 的选中项 "${selectedLabel}" 不是选项 label 原文（可选: ${question.labels.join(' | ')}）`);
      }
    }
  }
  for (const id of questions.keys()) {
    if (!answered.has(id)) problems.push(`问题 id "${id}" 漏答`);
  }
  if (problems.length > 0) {
    return invalidOutcome(`answers 与挂起快照不匹配：${problems.join('；')}`);
  }

  try {
    await ctx.remoteEvents.answer(sessionId, answers);
  } catch (err: unknown) {
    const errorType = safeErrorType(err);
    // 同一摘要同时用于工具结果与审计，避免局部 catch 绕过统一脱敏出口。
    const safeMessage = `回传答案失败（${errorType}；异常详情已脱敏）。请核对挂起请求状态后重试。`;
    return {
      ok: false,
      isError: true,
      outcome: 'error',
      text: JSON.stringify({ error: safeMessage, sessionId, eventId: pending.eventId }, null, 2),
      groupKey: 'global',
      targetCwd: null,
      errorMessage: safeMessage,
    };
  }
  return {
    ok: true,
    isError: false,
    outcome: 'executed',
    text: JSON.stringify(
      {
        answered: true,
        sessionId,
        eventId: pending.eventId,
        answers,
        receivedAt: pending.receivedAt,
        note: 'harness 将兑现 tool/result 并唤醒挂起的 worker turn；用 sessionWatch/sessionLastReply 跟踪后续',
      },
      null,
      2,
    ),
    groupKey: 'global',
    targetCwd: null,
  };
}

/** sessionList：只读直通；可选过滤（D7 只增——一个过滤都不传时，返回与旧版逐字段一致）。
 * 动因：全量返回实测 895 条 / 700KB+，弱模型上下文会被打爆，好模型也白烧；
 * 而调度者绝大多数时候只关心「本项目 + 运行中」的那几扇窗。 */
async function toolSessionList(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const cwdFilter = reqString(args, 'cwd');
  const idFilter = reqString(args, 'sessionId');
  const runningRaw = args['running'];
  const limitRaw = args['limit'];
  if (runningRaw !== undefined && typeof runningRaw !== 'boolean') {
    return invalidOutcome('sessionList 的 running 必须为 boolean（true=只回运行中的会话）');
  }
  let limit: number | undefined;
  if (limitRaw !== undefined) {
    if (typeof limitRaw !== 'number' || !Number.isInteger(limitRaw) || limitRaw < 1) {
      return invalidOutcome('sessionList 的 limit 必须为大于 0 的整数');
    }
    limit = limitRaw;
  }
  // cwd 比较沿用 D5 samePath 同款 Windows 口径：去尾部分隔符 + 统一反斜杠 + 大小写不敏感
  const normCwd = (value: string): string => value.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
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
  let kept = brief;
  if (cwdFilter !== undefined) {
    kept = kept.filter((s) => typeof s.cwd === 'string' && normCwd(s.cwd) === normCwd(cwdFilter));
  }
  if (idFilter !== undefined) kept = kept.filter((s) => s.sessionId === idFilter);
  if (runningRaw !== undefined) kept = kept.filter((s) => s.running === runningRaw);
  if (limit !== undefined) kept = kept.slice(0, limit);
  return {
    ok: true,
    isError: false,
    outcome: 'executed',
    text: JSON.stringify(
      {
        count: kept.length,
        total: brief.length,
        filtered: {
          cwd: cwdFilter ?? null,
          sessionId: idFilter ?? null,
          running: typeof runningRaw === 'boolean' ? runningRaw : null,
          limit: limit ?? null,
        },
        sessions: kept,
      },
      null,
      2,
    ),
    groupKey: 'global',
    targetCwd: cwdFilter ?? null,
  };
}

/**
 * 单工具调用分发（含审计与统一出口）。所有出口都记审计（executed/dry_run/rejected/
 * error/invalid_args），审计失败追加独立警示块，第一块完整 JSON 保持不变。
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
  try {
    if (!EXPOSED_TOOL_NAMES.has(toolName)) {
      // 未启用的工具（如默认关闭的 sessionWatch）：客户端本不该看见它，硬调一律拒
      const message = `工具未启用：${toolName}（当前启用：${EXPOSED_TOOLS.map((t) => t.name).join(', ')}；如需启用请设环境变量 SWARMOPS_MCP_EXTRA_TOOLS）`;
      outcome = { ok: false, isError: true, outcome: 'rejected', text: JSON.stringify({ error: message }, null, 2), groupKey: 'global', targetCwd: null, errorMessage: message };
    } else if (toolName === 'sessionList') {
      outcome = await toolSessionList(args, ctx);
    } else if (toolName === 'sessionLastReply') {
      outcome = await toolSessionLastReply(args, ctx);
    } else if (toolName === 'sessionWatch') {
      outcome = await toolSessionWatch(args, ctx);
    } else if (toolName === 'sessionCreate') {
      outcome = await toolSessionCreate(args, ctx);
    } else if (toolName === 'sessionOpen') {
      outcome = await toolSessionOpen(args, ctx);
    } else if (toolName === 'sessionTurnRange') {
      outcome = await toolSessionTurnRange(args, ctx);
    } else if (toolName === 'sessionSelectModel') {
      outcome = await toolSessionSelectModel(args, ctx);
    } else if (toolName === 'sessionRename') {
      outcome = await toolSessionRename(args, ctx);
    } else if (toolName === 'sessionSetPermission') {
      outcome = await toolSessionSetPermission(args, ctx);
    } else if (toolName === 'sessionPrompt') {
      outcome = await toolSessionPrompt(args, ctx);
    } else if (toolName === 'sessionAnswerQuestion') {
      outcome = await toolSessionAnswerQuestion(args, ctx);
    } else {
      const message = `未知工具：${toolName}（当前启用：${EXPOSED_TOOLS.map((t) => t.name).join(', ')}）`;
      outcome = { ok: false, isError: true, outcome: 'error', text: JSON.stringify({ error: message }, null, 2), groupKey: 'global', targetCwd: null, errorMessage: message };
    }
  } catch {
    // 适配器/文件系统/RPC 异常均由统一出口接住；不把上游异常正文带到工具结果或审计。
    outcome = await dispatchErrorOutcome(toolName, args, ctx);
  }

  const durationMs = performance.now() - started;
  const client = ctx.server.getClientVersion();
  const entry = buildAuditEntry({
    tool: toolName,
    client: client !== undefined ? { name: client.name, version: client.version } : undefined,
    // sessionPrompt 的执行证据只来自 outcome；额外实参不得伪造 requestId/状态或注入审计。
    digest: redactParams(toolName === 'sessionPrompt'
      ? projectPromptAuditParams(args)
      : args),
    targetCwd: outcome.targetCwd,
    groupKey: outcome.groupKey,
    ok: outcome.ok,
    outcome: outcome.outcome,
    durationMs,
    errorMessage: outcome.errorMessage,
  });
  if (outcome.delivery !== undefined) {
    entry['requestId'] = outcome.delivery.requestId;
    entry['deliveryState'] = outcome.delivery.deliveryState;
  }
  const auditFailure = audit.write(entry, outcome.groupKey);
  const content: Array<{ type: 'text'; text: string }> = [{ type: 'text', text: outcome.text }];
  if (auditFailure !== null) {
    content.push({
      type: 'text',
      text: JSON.stringify({ code: 'AUDIT_WRITE_FAILED', message: '审计写入失败；异常详情已脱敏。' }),
    });
  }

  return { content, isError: outcome.isError };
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
  // D40：remote 事件流常驻客户端（remote.mux + $events）。连接失败仅告警不阻塞 server 启动
  // （DSH 未启动时退避重连；工具调用时缓存未命中会显性报错）。
  const remoteEvents = new DshRemoteEvents(rpc, auth);
  if (process.env['SWARMOPS_DISABLE_REMOTE_EVENTS'] !== '1') remoteEvents.start();

  const server = new Server(
    { name: 'swarmops', version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );
  const ctx: ToolContext = {
    sessions,
    server,
    sessionsRoot,
    harnessHome: resolveHarnessHome(),
    profileDir: resolveProfileDir(),
    remoteEvents,
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...EXPOSED_TOOLS] }));
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    handleToolCall(request, ctx, audit),
  );

  const transport = new StdioServerTransport();
  transport.onclose = () => process.exit(0);
  // MCP SDK 的 StdioServerTransport 不监听 stdin EOF（stdio.js 实锤：onclose 仅由显式 close() 触发），
  // 历史 child 靠"事件循环清空自然退出"——remoteEvents 的常驻连接/重连循环会打破该路径。
  // 故显式接管：stdin EOF（客户端断开）= 停事件流 → 给在途请求收尾窗口 → 强制退出。
  const onStdinEof = () => {
    remoteEvents.stop();
    setTimeout(() => process.exit(0), 150).unref();
  };
  process.stdin.on('end', onStdinEof);
  process.stdin.on('close', onStdinEof);
  await server.connect(transport);
}

main().catch((err: unknown) => {
  // stdout 已交给 MCP 协议；启动失败写 stderr 后非零退出
  console.error('[swarmops-mcp] 启动失败:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
