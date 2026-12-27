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

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  Server,
  StdioServerTransport,
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from './sdk.js';

import {
  assertRuntimeUsable,
  buildLauncherPayload,
  buildWorkerRuntimePayload,
  describeRuntimeContext,
  detectLegacyRegistration,
  formatDiagnosticLine,
  resolveRuntimeContext,
  sameRuntimePath,
  quoteArgForShell,
} from '../core/runtime.js';
import type { RuntimeContext } from '../core/runtime.js';
import { compactFirstRunPayload } from '../core/first-value.js';
import { buildWatcherTask } from '../core/watcher-task.js';
import { DshAuth } from '../adapters/dsh/auth.js';
import { DEFAULT_PERMISSION_PRESET } from '../adapters/dsh/constants.js';
import { DshRemoteEvents } from '../adapters/dsh/remoteEvents.js';
import type { QuestionAnswer } from '../adapters/dsh/remoteEvents.js';
import {
  FIRST_RUN_STATE_LABELS,
  buildEvidenceLadder,
  buildWorkspacePreflightChecks,
  demoRelativeFile,
  detectRepoExposure,
  judgePreflight,
  planDemoRun,
  renderEvidenceLadder,
  renderPreflightChecks,
  resolveTrustedSessionContext,
  verifyDemoArtifact,
} from '../core/firstrun.js';
import type { FirstRunCheck } from '../core/firstrun.js';
import { DemoRunRegistry, WorkspaceProbeRegistry, findPromptMessageEvent, inspectPromptTurn, planWorkspaceProbe } from '../core/preflight-evidence.js';
import { collectWorkspaceEvidence, freezeSessionCursor, mergeWorkspaceChecks, readSessionEvidence } from '../adapters/dsh/preflight.js';
import { inspectWatcherEvidence } from '../core/watcher-evidence.js';
import type { WorkspaceProbePlan, WorkspaceProbeReceipt } from '../core/preflight-evidence.js';
import { WorkspaceConsentRegistry, applyWorkspaceConsentChecks, parseWorkspaceAcknowledgement } from '../core/workspace-consent.js';
import { candidateGenerationReadyCheck, inspectCandidateGeneration } from '../core/candidate-generation.js';
import { DshRpc } from '../adapters/dsh/rpc.js';
import { DshSessions } from '../adapters/dsh/sessions.js';
import type { PromptDelivery } from '../adapters/dsh/sessions.js';
import {
  diagnoseBackendWorkspaceStore,
  diagnoseStorageBridge,
  diagnoseWorkspaceCache,
  lookupBackendWorkspace,
  lookupBridgedWorkspace,
  lookupCachedWorkspace,
  rememberWorkspace,
} from '../adapters/dsh/workspace.js';
import type { WorkspaceSourceDiagnosis } from '../adapters/dsh/workspace.js';
import { formatOnceResultLine, locateSessionDir, probeNativeZstd, readBodies, readLastTurn, readState, readTurnRange } from '../adapters/dsh/watch.js';
import type { LogBody, WatchState } from '../adapters/dsh/watch.js';
import type { PermissionCheckResult, PermissionPreset, SessionInfo } from '../core/types.js';

/** 包版本（单一来源=package.json，createRequire 读取，避免双维护漂移） */
const require = createRequire(import.meta.url);
const SERVER_VERSION: string = (require('../../package.json') as { version: string }).version;
const SERVER_MODULE_SNAPSHOT = (() => {
  try {
    const file = fileURLToPath(import.meta.url);
    return { file, sha256: createHash('sha256').update(readFileSync(file)).digest('hex'), startedAt: new Date().toISOString(), pid: process.pid };
  } catch { return null; }
})();
function serverCandidateIdentity(harnessHome: string) {
  let matchesStartupDisk: boolean | null = null;
  try {
    if (SERVER_MODULE_SNAPSHOT !== null) matchesStartupDisk = createHash('sha256').update(readFileSync(SERVER_MODULE_SNAPSHOT.file)).digest('hex') === SERVER_MODULE_SNAPSHOT.sha256;
  } catch { /* unreadable is unknown, not unchanged */ }
  return { ...SERVER_MODULE_SNAPSHOT, matchesStartupDisk, dependencyGraphVerified: false,
    generation: inspectCandidateGeneration(SERVER_MODULE_SNAPSHOT?.file ?? null, harnessHome),
    scope: 'MCP entry load-time disk snapshot and independently read live generation only; not full ESM dependency-graph proof' };
}

/**
 * 包内 CLI 入口绝对路径（OB2.3/OB2.4：由插件给出，不让模型猜安装路径）。
 * 与 patch 的 `createRequire(baseUrl).resolve('swarmops/package.json')` 反查同源思路，
 * 这里因为 server 本身就在包内，直接按相对路径解析即可。
 */
const PACKAGE_ROOT = dirname(require.resolve('../../package.json'));
const CLI_JS_PATH = join(PACKAGE_ROOT, 'dist', 'cli.js');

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
  'sessionWorkspaceConsent',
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
  /** sessions 根目录（sessionLastReply 自动定位用；来源见 ctx.runtime.sessionsRoot.source） */
  sessionsRoot: string;
  /** harness 根目录（workspace 映射缓存所在；来源见 ctx.runtime.harnessHome.source） */
  harnessHome: string;
  /** DSH GUI profile 目录（desktop-storage.json 桥接源；来源见 ctx.runtime.profileDir.source） */
  profileDir: string;
  /** remote 事件流客户端（remote.mux + $events；挂起卡片程序化应答的基础设施，D40） */
  remoteEvents: DshRemoteEvents;
  /** 运行上下文（OB2.1/OB2.2：路径来源、冲突、宿主身份、启动合同的单一事实源） */
  runtime: RuntimeContext;
  /** Only actual confirmed probes in this MCP process can mint writable receipts. */
  workspaceProbes: WorkspaceProbeRegistry;
  /** Consent never mints evidence; this registry only reuses actual same-process probes. */
  workspaceConsents: WorkspaceConsentRegistry;
  /** In-memory run plans, successful session opens and accepted requests; lost on MCP restart. */
  demoRuns: DemoRunRegistry;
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
  for (const key of ['sessionId', 'content', 'mode', 'confirm', 'dry_run', 'runId']) {
    if (!Object.hasOwn(args, key)) continue;
    const value = args[key];
    const valid = key === 'sessionId' || key === 'content' || key === 'runId'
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

/** ============ 运行根解析（OB2.1：统一走 core/runtime，不再各自推导） ============ */

/**
 * 本进程的运行上下文（main() 构造一次；工具层只读）。
 *
 * 为什么不在每个解析函数里各读一次环境：OB1 §2.1 实测四个解析函数各自 `%APPDATA%` 推导、
 * 互不知道对方读了什么，导致「日志、sessions、profile、store 可能来自不同宿主」无法被发现。
 * 现在统一由 `resolveRuntimeContext()` 给出，冲突在 `ctx.runtime.conflicts` 里显性列出。
 *
 * 惰性构造：模块级 `resolveRuntimeContext()` 会读文件系统（existsSync），
 * 放在 main() 里构造可以保证测试注入的 env 先就位。
 */
let runtimeContext: RuntimeContext | null = null;

/** 取运行上下文（首次调用时构造；同一进程只构造一次，保持与 main() 一致的事实） */
function runtime(): RuntimeContext {
  runtimeContext ??= resolveRuntimeContext();
  return runtimeContext;
}

/** ============ workspaceId 动态解析（护栏①） ============ */

/** 工作区解析结果：命中带来源，未命中带三路分类诊断（OB2.6：报错必须能指路） */
type WorkspaceResolution =
  | { ok: true; workspaceId: string; source: 'cache' | 'store' | 'bridge' }
  | { ok: false; diagnoses: WorkspaceSourceDiagnosis[] };

/**
 * 按 cwd 解析 workspaceId（sessionCreate/sessionOpen 建窗前调用）。
 * 顺序：缓存 → 后端权威存储 → GUI 排序表桥接（与 workspace.ts resolveWorkspaceIdByCwd 同序）；
 * 返回解析来源供预演摘要展示。三路都未命中返回分类诊断——由调用方走显式报错（带修复指引）。
 *
 * 分来源逐路查（而非调一次 resolveWorkspaceIdByCwd 再猜来源）：来源必须是**实际命中那一层**，
 * 猜会把"后端存储命中"误标成 bridge，进而触发不该有的桥接晋升写缓存。
 * 后端存储是同步文件读，放在拉 session/list 之前——它命中时省掉一次全量会话清单拉取。
 *
 * OB2.6 闭环：三路皆空时**再同步重试一次后端存储**（GUI 正常添加工作区后，store 立即有条目，
 * 但缓存/GUI 排序表可能都还没更新）。重试仍在同一个函数里、用同一份文件读，不引入新状态。
 */
async function resolveWorkspaceForCwd(ctx: ToolContext, cwd: string): Promise<WorkspaceResolution> {
  const cached = lookupCachedWorkspace(ctx.harnessHome, cwd);
  if (cached !== undefined) return { ok: true, workspaceId: cached, source: 'cache' };
  // 后端权威存储（D48）：harness/storages/workspace.json 的 tables.workspaces[].path，
  // path → workspaceId 直接映射，不依赖前端 flush，也不需 sessionId 中转。
  const stored = lookupBackendWorkspace(ctx.harnessHome, cwd);
  if (stored !== undefined) return { ok: true, workspaceId: stored, source: 'store' };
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
  if (bridged !== undefined) return { ok: true, workspaceId: bridged, source: 'bridge' };
  // OB2.6：GUI 正常添加后仍失败的闭环——重读一次 store（拉 session/list 期间可能刚落盘）。
  // 只在"前两路都空"时才走，避免无谓的第二次文件读；仍只接受唯一候选。
  const retried = lookupBackendWorkspace(ctx.harnessHome, cwd);
  if (retried !== undefined) return { ok: true, workspaceId: retried, source: 'store' };
  return { ok: false, diagnoses: diagnoseWorkspaceSources(ctx, cwd, sessionCwds) };
}

/** 三路诊断的集合（OB2.6：分类报错，供 workspaceResolveError 组装可执行指引） */
function diagnoseWorkspaceSources(
  ctx: ToolContext,
  cwd: string,
  sessionCwds: Map<string, string>,
): WorkspaceSourceDiagnosis[] {
  return [
    diagnoseWorkspaceCache(ctx.harnessHome, cwd),
    diagnoseBackendWorkspaceStore(ctx.harnessHome, cwd),
    diagnoseStorageBridge(ctx.profileDir, cwd, sessionCwds),
  ];
}

/**
 * 解析失败的报错（OB2.6 重写）：**先分类，再指路**。
 *
 * 原实现（OB1 §4.4 实测 `server.ts:320-332`）把「缺失 / 结构无效 / 候选有歧义」
 * 混成一句，并让用户去 `workspace-map.json` 里手写 UUID——而 UUID 存在一个 37KB 的
 * `storages/workspace.json` 里，普通用户不可读。这是"指引不可执行"。
 *
 * 现在的行为：
 *   1. 逐来源给出状态（missing / invalid / ambiguous / no-match / hit）；
 *   2. 若 store 里有**近似条目**（同末级目录名或仅大小写差异），直接把候选列出来；
 *   3. 按"缺前置"与"前置已满足仍失败"两种情形给**不同的**下一步——
 *      前者指向 GUI 添加步骤，后者明说这是实现/版本适配问题，不要用户手改映射；
 *   4. 仍保留手写缓存的说明，但降级为最后手段，并明确它不解决问题本身。
 */
function workspaceResolveError(cwd: string, ctx: ToolContext, diagnoses: WorkspaceSourceDiagnosis[]): ToolOutcome {
  const bySource = new Map(diagnoses.map((item) => [item.source, item]));
  const store = bySource.get('store');
  const bridge = bySource.get('bridge');
  const cache = bySource.get('cache');
  const normalized = cwd.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();

  // 前置是否已满足：store 里有有效条目，或 bridge 里有条目 ⇒ 工作区确实在 GUI 里添加过。
  const prerequisitesPresent =
    (store !== undefined && store.state !== 'missing' && store.state !== 'invalid' && store.state !== 'unit-mismatch')
    || (bridge !== undefined && bridge.state !== 'missing');

  const lines: string[] = [
    `无法解析 workspaceId：cwd = ${cwd}。`,
    'server 不猜测、不取默认工作区（错开到别的项目比报错更坏）。',
    '',
    '逐来源状态（按解析优先级）：',
  ];
  const label: Record<WorkspaceSourceDiagnosis['source'], string> = {
    cache: '① 缓存',
    store: '② DSH 后端工作区存储',
    bridge: '③ GUI 排序表桥接',
  };
  for (const item of diagnoses) {
    const entries = item.entryCount > 0 ? `，共 ${item.entryCount} 条` : '';
    lines.push(`  ${label[item.source]} [${item.state}] ${item.file}`);
    lines.push(`    ${item.detail}${entries}`);
    if (item.state === 'ambiguous' && item.candidates !== undefined) {
      lines.push(`    候选（不猜，请确认后重试）：${item.candidates.join(', ')}`);
    }
    if (item.nearMatches.length > 0) {
      const shown = item.nearMatches.slice(0, 3).map((m) => `${m.path} → ${m.workspaceId}`);
      lines.push(`    近似条目：${shown.join('；')}${item.nearMatches.length > 3 ? `（另 ${item.nearMatches.length - 3} 条）` : ''}`);
    }
  }

  lines.push('');
  if (!prerequisitesPresent) {
    lines.push('判定：**前置缺失**——宿主侧没有该 cwd 的工作区记录，这不是本工具的问题。');
    lines.push('下一步（按序，任一步完成后重试本工具即可）：');
    lines.push('  1. 在 DSH GUI 里用"添加工作区"打开该目录（必须是真的项目根，不是子目录）；');
    lines.push('  2. 在 GUI 里至少打开一次该工作区的会话（让前端把会话顺序落进 desktop-storage.json）；');
    lines.push('  3. 重试；若仍失败，把上面三段状态原文反馈给维护者——说明是版本适配问题，不要手改 JSON。');
  } else {
    lines.push('判定：**前置已满足但仍未解析成功**——这是实现或版本适配问题，不是缺少前置步骤。');
    lines.push('下一步：');
    lines.push('  1. 不要手改 workspace-map.json 或 storages/workspace.json（手改会把错误变成持久状态）；');
    lines.push('  2. 把上面三段状态原文（含 state 与近似条目）反馈给维护者，这属于本批要修的实现缺陷；');
    lines.push('  3. 临时绕过：在同一 cwd 下先用 GUI 打开一个会话，再重试（桥接路径可能因此命中）。');
  }
  lines.push('');
  lines.push(
    '说明：workspace-map.json 只是缓存，写入它不会让缺失的工作区出现；'
    + `它的键形如 { "${normalized}": "<workspaceId>" }，仅在确认 UUID 后作为最后手段使用。`,
  );
  return invalidOutcome(lines.join('\n'));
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
      + '写类工具：默认 dry_run=true 返回待确认摘要（列出将执行的 4 个上游动作），confirm=true 才真做；已获本次任务授权且前置安全门通过时，可直接单次 confirm=true，无需先调用本工具预演或再次询问。'
      + '这不绕过 sessionFirstRunCheck 的前置安全门、工作区授权或固定权限门；显式 dry_run=true 始终优先，confirm/dry_run 必须为 boolean。'
      + '任一步失败即停，返回 completedSteps / failedStep / failure；已建的窗**不自动回收**，由调用方决定续用或弃用。'
      + '返回 sessionId / cwd / permission（回读值）等事实，不做"能不能开跑"的判定。'
      + '窗口权限不接受调用方传入：固定设为 DSH 完全控制（danger-full-access；D36 历史观察为受限权限下 grantWrite/Win32 5，根因与其他权限组合仍未确证，不自动改 ACL 或扩大权限）。',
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
        runId: { type: 'string', description: '可选：由当前 MCP 进程 sessionFirstRunCheck 生成的演示 runId；绑定后续 worker，不接受自造/旧进程 runId' },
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
      + '已获本次任务投递授权且前置安全门通过时，可直接单次 confirm=true，无需先调用本工具预演或再次询问；不绕过前置安全门/工作区授权/权限门。'
      + '本工具显式 dry_run=true 优先，即便同时 confirm=true 也零投递；两字段须为 boolean。'
      + '真实尝试返回本地 requestId 与 deliveryState：accepted 仅指上游确认受理，不代表执行完成；unknown 不证明已发出或未投递。'
      + 'accepted 且服务端冻结游标/shell/原样命令完整时返回 watcherTask:{description,prompt}，可原样转发 native subagent；task 不是已启动证据。'
      + 'unknown/rejected/预演/冻结或命令不完整返回 watcherTask:null 与 watcherTaskStatus，不得启动看守或以文件/终态补 accepted。父窗仍须按首终态精确区间独立 sessionTurnRange 核验。'
      + '未知态先核现场，禁止据此自动重发；仅既有401认证刷新保持同业务键有界重试。'
      + '演示关联可选 runId：只有本 MCP 进程签发且由 sessionOpen 绑定的 runId，才在投递前冻结当前 worker 日志游标并记录 accepted requestId；调用方字段不能自行生成证明。',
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
        runId: { type: 'string', description: '可选演示关联：仅接受同一 MCP 进程签发、由 sessionOpen 绑定的 runId；投递前冻结游标。' },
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
  {
    name: 'sessionWorkspaceConsent',
    description: '一次性工作区授权（默认只读预演，dry_run=true优先，confirm=true才写）：用户须同时确认.agents写入、Git暴露面选择、模型成本、执行窗完全控制。只写cwd下.agents/及可选追加.gitignore，不覆盖已有有效授权，不删除文件。复用同进程正式独占写读探针；授权本身不是身份、可写性、执行或演示证据。已有授权可程序刷新过期探针，无需再次询问用户；revoke=true只标记revokedAt，不删文件或忽略规则。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        cwd: { type: 'string', description: '绝对且已存在的真实工作区目录' },
        acknowledge: {
          type: 'object', additionalProperties: false,
          properties: {
            agentsWrite: { type: 'boolean', enum: [true] },
            gitExposure: { type: 'string', enum: ['ignore', 'accept'] },
            modelCost: { type: 'boolean', enum: [true] },
            fullAccess: { type: 'boolean', enum: [true] },
          }, required: ['agentsWrite', 'gitExposure', 'modelCost', 'fullAccess'],
        },
        sessionId: { type: 'string', description: '可选，仅审计与探针一致性绑定，不证明调用方身份' },
        revoke: { type: 'boolean', description: '仅标记撤销，不删除；仍须acknowledge及dry_run/confirm确认门' },
        dry_run: { type: 'boolean', description: 'true优先：只返回精确计划，零业务文件写入' },
        confirm: { type: 'boolean', description: '明确true才执行已授权的受限写入或程序刷新探针' },
      }, required: ['cwd', 'acknowledge'],
    },
  },
  {
    name: 'sessionFirstRunCheck',
    description:
      '任务前置检查（默认只读；省略 taskProfile 按 batch，不套 demo）：核对工作区、宿主、模型路由、原生依赖与实际技能加载来源。'
      + '**只要创建执行窗（含 medium）就必须配独立看守**；子代理不算开窗、不需看守。企图标配看守却不是正式 launcher，不能开窗。'
      + '**缺前置或无法核实都不许开窗**：mayOpenWindow=false 时禁止继续开窗；用户授权不替代事实核验。'
      + '工作区归属独立读取后端存储；技能来源独立读取指定 sessionId/cwd 的真实 skill 调用结果并比对当前包正文，不以调用方自报或同名可见代替。'
      + '可写性默认不猜、probeWorkspace 默认 false；check/guide、未获正式执行授权的纯检查和微任务保持只读。对已获授权且确需开执行窗的正式任务，调度默认先 probeWorkspace=true,dry_run=true 预演，再携同一 workspaceProbeId、probeWorkspace=true、confirm=true 程序确认并独占写入/回读、随后重检；confirm 是工具写动作门，不要求再向用户询问探针或回执期限。'
      + 'dry_run=true 始终优先；其它前置未通过不写探针。仅真实回执及其它前置齐全才可放行，mayOpenWindow=false/unknown 不得改判；失败保留原错停报，不重复刷探针、不换通道、不提权/修 ACL。探针专用路径按 UUID 计划，不覆盖、不删除；回执仅证当前 MCP 进程可写，不证明父会话沙箱或未来 worker 的能力，10 分钟或进程重启后须重新取得实际证据。任务授权不外推为任意写入、提权、付费、测试、构建、部署、发布或删除授权。'
      + '模型可用显式完整来源；否则优先本会话完整 next 作为选窗配置意图，next 确实为空才沿用完整 lastUsed。next 不完整不回退旧模型，实跑仍另核 lastUsed。不试模型、不自动添加工作区、不复制用户技能。',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: '本次工作区绝对路径（必传；用于落点计划与 Git 暴露面判断）' },
        sessionId: {
          type: 'string',
          description: '调用方声明的当前会话 id；缺失或与 session/list/cwd 不符则身份 unverifiable，即使显式模型完整也不开窗',
        },
        provider: { type: 'string', description: '用户点名的 provider（可选；与 model/reasoningEffort 同时给才生效）' },
        model: { type: 'string', description: '用户点名的 model（可选）' },
        reasoningEffort: { type: 'string', description: '用户点名的 reasoningEffort（可选，上游原生字段）' },
        modelSource: { type: 'string', description: '显式路由必需的非空来源说明（如用户点名）；仅证输入完整，不独立证明实跑或当前可达；next 仅为意图' },
        watcherLauncher: {
          type: 'string',
          description: '兼容旧调用方的启动命令说明；实际启动前缀由插件按当前运行时独立生成，不用自报字符串补证',
        },
        taskProfile: { type: 'string', enum: ['demo', 'medium', 'batch'], description: '建议显式选择：demo 固定产物演示；medium 单窗但开窗后同样必须配独立看守；batch 需要独立看守。兼容旧调用省略时按 batch，绝不默认为 demo' },
        detail: { type: 'string', enum: ['summary', 'full'], description: '正常调度建议 summary：保留所有检查、阻断与证据，去掉重复说明表并紧凑编码；full（兼容默认）用于详细诊断。两者执行/授权门相同' },
        probeWorkspace: { type: 'boolean', description: '请求小型工作区写入探针；默认 false。check/guide、纯检查及微任务保持只读；已获授权且确需开执行窗的正式任务由调度先预演后程序确认' },
        workspaceProbeId: { type: 'string', description: '预演返回的专用探针 UUID；确认执行必须原样携带，不能传自定义路径或覆盖/删除既有文件' },
        dry_run: { type: 'boolean', description: 'true 优先：绝不创建目录或探针文件' },
        confirm: { type: 'boolean', description: '仅明确 true 才执行同 UUID 已计划探针；这是程序写动作门，不表示还需询问用户；不覆盖任何缺证硬门' },
      },
      required: ['cwd'],
    },
  },
  {
    name: 'sessionDemoVerify',
    description:
      '演示产物的**主窗独立核验**（OB3.5，只读，无确认门）：从磁盘读固定路径，逐项核 ①路径=计划值 '
      + '②内容=固定串 "Hello from SwarmOps" ③mtime ≥ worker 轮次起点（禁把旧残留当本轮产物）④哈希一致。'
      + '只接受当前 MCP 进程 sessionFirstRunCheck 签发的 runId，并由 sessionOpen/sessionPrompt 内部记录 worker、requestId、accepted 状态和投递前冻结游标。'
      + '再从锁定 worker 的真实日志独立匹配精确 prompt 正文、first turn/start 与冻结区间首个 turn/end；caller 同名字段只列为 reported，不参与升级。'
      + 'watcherSessionId 仅作定位；须独立核 dispatcher 原生 subagent 结果、watcher 原生匹配 shell 的后台 pwsh/bash 与 job_output 结果、正式命令及匹配的 RELAY 终态。'
      + 'unknown/null/rejected 不得由后续文件或终态补 accepted，禁止自动重投；缺 watcher 独立记录或自报冲突时全链仍 unverifiable、最高 accepted、canClaimVerified=false。'
      + 'MCP 进程重启会丢失计划/受理关联，旧 runId 拒绝恢复。纪律：本工具只读文件，不写、不改、不删；主窗不得自己写产物来"补完"闭环。',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: '本次演示的 runId（由 sessionFirstRunCheck 的 demoPlan 给出，不接受自造名字）' },
        cwd: { type: 'string', description: '演示所在工作区绝对路径（必传）' },
        workerSessionId: { type: 'string', description: '仅作审计对照的调用方自报值；核验只采用本进程 sessionOpen 记录的 worker id' },
        watcherJobId: { type: 'string', description: '兼容旧报告的作业 id；若提供，必须与独立回读的原生 pwsh/bash job id 一致，不把子代理 UUID 当作业 id' },
        watcherSessionId: { type: 'string', description: '可选 watcher 子代理会话 UUID，仅作查找线索；服务端还须核 dispatcher 的原生 subagent 结果、watcher 原生 pwsh/job_output 结果和首个终态，不能凭此自报升级' },
        frozenAfterSeq: { type: 'number', description: '仅作 reported 输出；证据采用 sessionPrompt 之前本进程记录的原冻结游标' },
        turnEndSeq: { type: 'number', description: '仅作 reported 输出；终态 seq 必须由服务端读取冻结区间后的首个真实 turn/end' },
        turnEndKind: {
          type: 'string',
          description: '仅作 reported 输出；终态 kind 从真实日志读取；此字段不参与升级（可选）',
          enum: ['completed', 'aborted', 'error'],
        },
        deliveryState: {
          type: 'string',
          description: '仅作 reported 输出；证据采用本进程记录的 deliveryState，不得以文件/终态补 accepted；rejected 冲突待核，禁止自动重投',
          enum: ['accepted', 'unknown', 'rejected'],
        },
        workerTurnStartMs: {
          type: 'number',
          description: '仅作 reported 输出；产物 mtime 以锁定日志中 worker turn/start 时间为准（可选）',
        },
      },
      required: ['runId', 'cwd'],
    },
  },
  {
    name: 'sessionDoctor',
    description:
      '只读运行环境诊断（OB2.2）：报告当前进程解析出的 harness 根 / profile 目录 / sessions 根 / 宿主日志 / 审计根'
      + '各自的**来源与是否存在**、宿主注入了哪些 DSH_* 定位值、原生依赖（@mongodb-js/zstd）能否加载并完成压缩往返、'
      + '以及宿主 profile patch 里是否存在与本插件重复的旧 mcp-swarmops 注册。'
      + '所有来源冲突并列展示，不静默选边；输出不含 token/cookie 等凭据（DSH_WEB_URL 已剥 query）。'
      + '**默认不暴露**：仅在 SWARMOPS_MCP_EXTRA_TOOLS=sessionDoctor 时可见——调度流水线不需要它，'
      + '避免模型在不该诊断时误调；日常排查优先用 CLI `swarmops doctor`。',
    inputSchema: {
      type: 'object',
      properties: {},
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
  // OB3.2/OB3.3/OB3.5：首次体验的只读两件（检查 + 核验）。它们不写任何东西，
  // 所以进流水线默认集不会诱使模型误发写动作；反而少了它们，模型只能"凭感觉"开窗。
  'sessionFirstRunCheck',
  'sessionWorkspaceConsent',
  'sessionDemoVerify',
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
  if (!resolved.ok) return workspaceResolveError(cwd, ctx, resolved.diagnoses);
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
  for (const key of ['confirm', 'dry_run']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') return invalidOutcome(`sessionOpen 的 ${key} 必须为 boolean`);
  }
  const cwd = reqString(args, 'cwd');
  const title = reqString(args, 'title');
  const provider = reqString(args, 'provider');
  const model = reqString(args, 'model');
  const reasoningEffort = reqString(args, 'reasoningEffort');
  const runId = reqString(args, 'runId');
  if (args['runId'] !== undefined && runId === undefined) return invalidOutcome('sessionOpen runId 必须为非空字符串');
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
  if (runId !== undefined) {
    const registered = ctx.demoRuns.get(runId, cwd);
    if (registered === null) return invalidOutcome('sessionOpen runId 未由本 MCP 进程当前 preflight 计划签发，或 cwd 不匹配/已过期；重新检查并使用返回的 runId。');
    if (registered.workerOpenReserved || registered.workerSessionId !== null) return invalidOutcome('该 runId 已有一次建窗尝试；先核已有会话，不重复建窗掩盖未知结果。');
  }
  const resolved = await resolveWorkspaceForCwd(ctx, cwd);
  if (!resolved.ok) return workspaceResolveError(cwd, ctx, resolved.diagnoses);
  const workspaceId = resolved.workspaceId;
  return await guardedWrite(
    {
      toolName: 'sessionOpen',
      args: args['dry_run'] === true ? { ...args, confirm: false } : args,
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
        if (runId !== undefined && !ctx.demoRuns.reserveWorkerOpen(runId, cwd)) throw new Error('demo worker opening already reserved');
        const sessionId = await ctx.sessions.sessionCreate(workspaceId);
        // Capture identity immediately, even if rename/model/permission/readback later fails.
        if (runId !== undefined && !ctx.demoRuns.bindWorker(runId, cwd, sessionId)) throw new Error('created worker could not be bound to demo plan');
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
        const allStepsCompleted = v['failedStep'] === null;
        const workerSessionId = typeof v['sessionId'] === 'string' ? v['sessionId'] : null;
        const runBound = runId === undefined ? null : workerSessionId !== null && ctx.demoRuns.get(runId, cwd)?.workerSessionId === workerSessionId;
        return { executed: true, allStepsCompleted, ...(runId === undefined ? {} : { runId, runBindingVerified: runBound === true }), ...v };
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

/**
 * demo 产物的相对路径（OB3.4/OB3.5）：**只接受合法 runId 形态**。
 * 用 `demoRelativeFile` 做同一份校验，避免 `..`/绝对路径把读取带出 demo 目录。
 */
function demoRelativeFileSafe(runId: string): string {
  return demoRelativeFile(runId);
}

/** The same complete command returned by CLI launcher; never accept a caller-provided command as proof. */
function frozenWatcherCommand(ctx: ToolContext, sessionDir: string, sessionId: string, cwd: string, afterSeq: number): string {
  const launcher = buildLauncherPayload(ctx.runtime, CLI_JS_PATH, SERVER_VERSION);
  const values = ['--session-dir', sessionDir, '--session-id', sessionId, '--cwd', cwd, '--after-seq', String(afterSeq), '--relay'];
  return [launcher.watchPrefix, ...values.map(value => quoteArgForShell(value, launcher.shell))].join(' ') + launcher.watchSuffix;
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
  const runId = reqString(args, 'runId');
  if (args['runId'] !== undefined && runId === undefined) return invalidOutcome('sessionPrompt runId 必须为非空字符串');
  const runRecord = runId === undefined ? null : ctx.demoRuns.getById(runId);
  if (runId !== undefined && (runRecord === null || runRecord.workerSessionId !== sessionId)) {
    return invalidOutcome(`sessionPrompt runId ${runId} 未在本进程计划中绑定到目标 worker；不投递。`);
  }
  if (runId !== undefined && runRecord !== null && (runRecord.promptReserved || runRecord.promptRequestId !== null)) {
    return invalidOutcome(`sessionPrompt runId ${runId} 已有一次投递尝试（${String(runRecord?.deliveryState)}）；先核现场，不得用同一 runId 自动重投。`);
  }
  let frozenCursor: Awaited<ReturnType<typeof freezeSessionCursor>> | null = null;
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
        exec: async () => {
          if (runId !== undefined && runRecord !== null) {
            const rows = await ctx.sessions.sessionList();
            frozenCursor = await freezeSessionCursor(ctx.sessionsRoot, rows, sessionId);
            if (!sameRuntimePath(frozenCursor.cwd, runRecord.cwd)) throw new Error('worker cwd differs from registered demo plan');
            if (!ctx.demoRuns.reservePrompt(runId, runRecord.cwd, sessionId)) throw new Error('demo prompt attempt already reserved');
          } else if (frozenCursor === null) {
            // 普通任务也要在看守前冻结同一数字游标：由服务端从真实日志取，
            // 不让调度模型自己拼或猜；取不到就保持 null，仍如实返回 null。
            try {
              const rows = await ctx.sessions.sessionList();
              frozenCursor = await freezeSessionCursor(ctx.sessionsRoot, rows, sessionId);
            } catch { /* Watcher fields stay null; delivery itself is unaffected. */ }
          }
          return await ctx.sessions.sessionPrompt(sessionId, content, effectiveMode, (fact) => {
            delivery = fact;
            if (runId !== undefined && runRecord !== null && frozenCursor !== null) {
              ctx.demoRuns.bindPrompt(runId, frozenCursor.cwd, sessionId, fact.requestId, frozenCursor.afterSeq, content, fact.deliveryState);
            }
          });
        },
        formatResult: (value) => {
          const sessionDir = safeLocateSessionDir(ctx.sessionsRoot, sessionId);
          const launcher = buildLauncherPayload(ctx.runtime, CLI_JS_PATH, SERVER_VERSION);
          const frozenAfterSeq = frozenCursor?.afterSeq ?? null;
          const watcherCommand = sessionDir !== null && frozenCursor !== null
            ? frozenWatcherCommand(ctx, sessionDir, sessionId, frozenCursor.cwd, frozenCursor.afterSeq) : null;
          const taskReceipt = buildWatcherTask({
            executed: true, deliveryState: delivery?.deliveryState,
            workerSessionId: sessionId, cwd: frozenCursor?.cwd ?? null, sessionDir,
            frozenAfterSeq, watcherShell: launcher.shell, watcherCommand,
          });
          return {
            executed: true, mode: effectiveMode, value: value ?? null, sessionDir,
            frozenAfterSeq, watcherShell: launcher.shell, watcherCommand, ...taskReceipt,
            ...(runId === undefined ? {} : { runId }),
            ...(delivery ?? {}),
          };
        },
      },
      ctx,
    );
    if (outcome.outcome === 'dry_run') {
      return { ...outcome, delivery, text: JSON.stringify({ ...JSON.parse(outcome.text), watcherTask: null, watcherTaskStatus: 'dry-run' }, null, 2) };
    }
    return { ...outcome, delivery };
  } catch {
    // 只复用统一脱敏出口的固定文案；绝不传播异常正文、错误码或上游附加字段。
    // accepted 之后的本地后处理失败也不得被误标为 rejected/unknown。
    const outcome = await dispatchErrorOutcome('sessionPrompt', args, ctx);
    return {
      ...outcome,
      delivery,
      text: JSON.stringify({ error: outcome.errorMessage, ...(delivery ?? {}), watcherTask: null,
        watcherTaskStatus: delivery?.deliveryState === 'accepted' ? 'receipt-error' : 'not-accepted' }, null, 2),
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

/**
 * sessionDoctor：只读环境诊断（OB2.2）。
 *
 * 设计取舍（三条）：
 *   ① **不把「某个 sessionList 有数据」当正确实例**：那只能证明"连上了某个 DSH"，
 *      证明不了连的是**这个**宿主。所以本工具报的是每个路径的**来源**（option / SWARMOPS_* /
 *      DSH_* / 默认布局）与冲突，而不是"能取到数据"。
 *   ② **错误与未知分开**：`state: 'error'` 是"确定不可用"（文件不存在/原生加载失败）；
 *      `state: 'unknown'` 是"无法核实"（没收到宿主注入值、无从判断是否同一宿主）。
 *   ③ **不泄凭据**：只报路径与来源；`DSH_WEB_URL` 已剥 query；原生诊断只含包名与错误码。
 */
/**
 * sessionFirstRunCheck（OB3.2 / OB3.3）：首次运行前置检查，**只读**。
 *
 * 与 `swarmops firstrun check` 共用同一批判定函数（`core/firstrun.ts`），差别只在事实来源：
 *   - CLI 版从运行上下文与命令行取；
 *   - 本版从**工具调用参数 + session/list 投影**取（因为 MCP 进程看不到调用方的会话对象）。
 *
 * 三条不可越的边界：
 *   ① 缺前置 / 无法核实 ⇒ `mayOpenWindow=false`，调用方**不得**接着调 sessionOpen；
 *   ② 模型路由绝不猜：不给就记"无法核实"，给了就要能核（provider/model/effort 三者齐）；
 *   ③ 真实演示证据恒为 `not-run`：本工具没有执行任何演示，不允许出现"演示通过"。
 */
/** Local writes only: no session/list lookup, no caller identity inferred from an optional id. */
async function toolSessionWorkspaceConsent(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const acknowledge = parseWorkspaceAcknowledgement(args['acknowledge']);
  if (acknowledge === undefined) return invalidOutcome('用户未完成一次性授权：acknowledge须完整包含agentsWrite:true、gitExposure:ignore|accept、modelCost:true、fullAccess:true；缺项或false均不执行。');
  const cwd = reqString(args, 'cwd'), sessionId = reqString(args, 'sessionId');
  if (cwd === undefined) return invalidOutcome('sessionWorkspaceConsent需要cwd：绝对且已存在的工作区目录');
  if (args['sessionId'] !== undefined && (sessionId === undefined || !sessionId.trim())) return invalidOutcome('sessionId仅作审计与一致性，提供时必须为非空字符串');
  for (const key of ['dry_run', 'confirm', 'revoke']) if (args[key] !== undefined && typeof args[key] !== 'boolean') return invalidOutcome(`${key}必须为boolean`);
  if (Object.keys(args).some(key => !['cwd', 'acknowledge', 'sessionId', 'dry_run', 'confirm', 'revoke'].includes(key))) return invalidOutcome('sessionWorkspaceConsent不接受额外路径或证据字段');
  let plan: ReturnType<WorkspaceConsentRegistry['plan']>;
  try { plan = ctx.workspaceConsents.plan(cwd, acknowledge, sessionId, args['revoke'] === true); }
  catch { return invalidOutcome('cwd必须是绝对且已存在的非重定向目录；.agents/swarmops祖先必须可安全核实。'); }
  const base = { consentPath: plan.consentPath, scope: '只证该 cwd 写权限，不证明调用方身份；授权不代替其它硬门。' };
  if (args['confirm'] !== true || args['dry_run'] === true) {
    return { ok: true, isError: false, outcome: 'dry_run', groupKey: sanitizeGroupKey(cwd), targetCwd: cwd,
      text: JSON.stringify({ dryRun: true, executed: false, tool: 'sessionWorkspaceConsent', ...base, plan,
        directoriesToCreate: plan.directories.filter(path => !existsSync(path)),
        confirmHint: '仅计划，未写业务文件；确认一次性授权后confirm=true。已有授权刷新探针不要求再次询问用户。' }, null, 2) };
  }
  const result = ctx.workspaceConsents.execute(plan, true);
  return { ok: result.errors.length === 0, isError: result.errors.length !== 0,
    outcome: result.errors.length === 0 ? 'executed' : 'error', groupKey: sanitizeGroupKey(cwd), targetCwd: cwd,
    text: JSON.stringify({ tool: 'sessionWorkspaceConsent', ...result }, null, 2),
    ...(result.errors.length === 0 ? {} : { errorMessage: '工作区授权存在分项错误；未伪造探针或覆盖已有授权。' }) };
}

async function toolSessionFirstRunCheck(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const cwd = reqString(args, 'cwd');
  if (cwd === undefined) {
    return invalidOutcome('sessionFirstRunCheck 需要必传参数 cwd（string，本次工作区绝对路径）');
  }
  const sessionId = reqString(args, 'sessionId');
  const provider = reqString(args, 'provider');
  const model = reqString(args, 'model');
  const reasoningEffort = reqString(args, 'reasoningEffort');
  const modelSource = reqString(args, 'modelSource');
  const watcherLauncher = reqString(args, 'watcherLauncher');
  // Additive compatibility: older callers get the conservative real-batch gate, never a fabricated demo.
  const taskProfile = reqString(args, 'taskProfile') ?? 'batch';
  const detail = args['detail'] ?? 'full';
  if (detail !== 'summary' && detail !== 'full') return invalidOutcome('detail 必须为 summary|full');
  if ((args['taskProfile'] !== undefined && reqString(args, 'taskProfile') === undefined)
    || !['demo', 'medium', 'batch'].includes(taskProfile)) return invalidOutcome('taskProfile 必须为 demo|medium|batch；省略按 batch，普通中任务须显式 medium。');
  for (const key of ['probeWorkspace', 'dry_run', 'confirm']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') return invalidOutcome(`${key} 必须为 boolean`);
  }
  const probeRequested = args['probeWorkspace'] === true;
  const probeConfirmed = args['confirm'] === true && args['dry_run'] !== true;
  const probeId = reqString(args, 'workspaceProbeId');
  if (args['workspaceProbeId'] !== undefined && probeId === undefined) return invalidOutcome('workspaceProbeId 必须为非空 UUID 字符串');
  if (probeRequested && probeConfirmed && probeId === undefined) return invalidOutcome('确认探针必须携带预演返回的 workspaceProbeId；先 probeWorkspace=true,dry_run=true 看精确写入计划');
  let probePlan: WorkspaceProbePlan | null = null;
  let probeReceipt: WorkspaceProbeReceipt | null = null;
  let probeExecuted = false;

  const checks: FirstRunCheck[] = [];
  const notes: string[] = [];
  const candidateIdentity = serverCandidateIdentity(ctx.harnessHome);
  const readiness = candidateGenerationReadyCheck(candidateIdentity.generation);
  if (readiness !== null) checks.push(readiness);
  const consentView = ctx.workspaceConsents.observe(cwd, sessionId);

  // ① 规划仅证撞名检查；存在性、可写性、宿主添加与技能消费分列。
  const planned = planDemoRun({ cwd });
  checks.push(...buildWorkspacePreflightChecks(cwd, planned).filter(check => taskProfile === 'demo' || check.id !== 'workspace-plan'));

  // ② 宿主身份（来源可核，不只看"能不能取到数据"）
  const hostIdentified = ctx.runtime.host.dshHome !== null || ctx.runtime.host.profileDir !== null;
  checks.push({
    id: 'host-identity',
    label: '宿主定位值（DSH_HOME / profile）',
    state: hostIdentified ? 'static-ok' : 'unverifiable',
    detail: hostIdentified
      ? `harness 根来源 ${ctx.runtime.harnessHome.source}；profile 来源 ${ctx.runtime.profileDir.source}`
      : '未收到任何 DSH_* 定位值：路径来自覆盖或默认布局，无法证明连的是启动本进程的宿主。',
    hint: hostIdentified ? undefined : '由宿主 bundle 正常启动时应收到；缺它说明 patch 的 env 没传回。',
  });

  // ③ 宿主日志（端口/token 唯一来源）
  checks.push({
    id: 'harness-log',
    label: '宿主日志（RPC 端口/token 的唯一来源）',
    state: ctx.runtime.harnessLog.exists ? 'static-ok' : 'missing-prerequisite',
    detail: `${ctx.runtime.harnessLog.exists ? '存在' : '不存在'}：${ctx.runtime.harnessLog.path}`,
    hint: ctx.runtime.harnessLog.exists ? undefined : '确认 DSH 至少启动过一次；本工具不会创建宿主数据目录。',
  });

  // ④ 原生依赖
  const native = await probeNativeZstd();
  checks.push({
    id: 'native-zstd',
    label: '原生依赖 @mongodb-js/zstd（看守与正文回取需要）',
    state: native.available ? 'static-ok' : 'missing-prerequisite',
    detail: native.available ? `可用：${native.binaryPath ?? '(未解析到路径)'}` : `${native.code}：${native.message ?? ''}`,
    hint: native.available ? undefined : '当前包应自带本平台官方 N-API 载荷；请通过插件页核对受支持的候选包，不让用户另装编译器、批准依赖脚本或借项目依赖绕过。',
  });

  // ⑤ 即便显式点名模型，当前会话身份也必须单独核；一次定向匹配，不猜首条。
  let trusted: ReturnType<typeof resolveTrustedSessionContext> | null = null;
  let identityGap = '未传 sessionId；显式模型不补证当前身份。';
  if (sessionId !== undefined) {
    try {
      const sessions = await ctx.sessions.sessionList();
      trusted = resolveTrustedSessionContext({
        sessions: sessions.map((item) => ({
          sessionId: item.sessionId,
          cwd: sessionCwd(item),
          modelSelection: item.projections?.values?.modelSelection ?? null,
        })),
        sessionId, cwd, routePreference: 'next-config',
      });
      if (trusted.ok) notes.push(...trusted.notes);
      else identityGap = `${trusted.message} ${trusted.hint}`;
    } catch {
      identityGap = '拉取 session/list 失败：当前会话身份与 cwd 无法核实。';
    }
  }
  checks.push({
    id: 'current-identity', label: '调用方声明身份与 cwd 的会话投影核对',
    state: trusted?.ok === true ? 'static-ok' : 'unverifiable',
    detail: trusted?.ok === true
      ? `显式 id=${trusted.sessionId} 与投影 cwd 一致；不证明工具调用者身份认证或宿主已添加根工作区。`
      : identityGap,
  });
  let route: { provider: string; model: string; reasoningEffort: string; source: string } | null = null;
  let routeGap: string | null = null;
  if (provider !== undefined && model !== undefined && reasoningEffort !== undefined && modelSource !== undefined
    && [provider, model, reasoningEffort, modelSource].every((value) => value.trim() !== '')) {
    route = { provider, model, reasoningEffort, source: `调用方显式来源：${modelSource}（未试调，非实跑证明）` };
  } else if (provider !== undefined || model !== undefined || reasoningEffort !== undefined || modelSource !== undefined) {
    routeGap = '显式路由必须同时给非空 provider/model/reasoningEffort 与来源；不以 next 补齐。';
  } else if (trusted?.ok === true) {
    route = trusted.model;
    routeGap = trusted.modelGap;
  } else {
    routeGap = `${identityGap} 不猜模型，不用列表首条或作者默认值。`;
  }
  checks.push({
    id: 'model-route',
    label: '模型路由（provider / model / reasoningEffort）',
    state: route === null ? 'unverifiable' : 'static-ok',
    detail: route === null
      ? (routeGap ?? '未提供模型路由')
      : `${route.provider} / ${route.model} / ${route.reasoningEffort}（来源：${route.source}）`,
    hint: route === null ? '让用户明确模型；或定向核本会话完整 next（配置意图），不可用列表首条或旧 lastUsed 补齐不完整 next。' : undefined,
  });

  // ⑥ 由当前运行时生成启动前缀；worker id/冻结游标只有建窗后才能填，不设循环前置。
  const launcher = buildLauncherPayload(ctx.runtime, CLI_JS_PATH, SERVER_VERSION);
  const launcherAvailable = existsSync(launcher.executable) && existsSync(launcher.cliJs);
  checks.push({
    id: 'watcher-launcher',
    label: '看守启动命令（launcher）',
    state: launcherAvailable ? 'static-ok' : 'missing-prerequisite',
    detail: launcherAvailable
      ? `当前运行时生成且入口存在：${launcher.watchPrefix}；这是所有开窗任务（含 medium）的看守前置，仅静态证据，不代表实际启动已通过。`
      : '当前运行时可执行文件或包内 CLI 不存在，不能启动看守；只要开窗就必须有看守，故此时任何档位都不得开窗。',
    hint: watcherLauncher === undefined ? undefined : '调用方传入的旧 watcherLauncher 仅作说明，不以自报字符串代替独立生成。',
  });

  // ⑦ 版本控制暴露面
  const exposure = detectRepoExposure(cwd);
  checks.push({
    id: 'repo-exposure',
    label: '版本控制暴露面（.agents/ 是否被忽略）',
    state: exposure.isRepo === false || exposure.agentsIgnored === 'yes' ? 'static-ok' : 'unverifiable',
    detail: exposure.reason,
    hint: exposure.agentsIgnored === 'no'
      ? '本工具不会偷偷改忽略规则；若不愿这些文件进版本控制，请用户单独授权后自行添加规则。'
      : undefined,
  });

  // ⑧ 重复注册（只报告）
  const legacy = detectLegacyRegistration(ctx.runtime.patchFile.path);
  checks.push({
    id: 'duplicate-registration',
    label: '重复注册（手写 mcp-swarmops 条目）',
    state: !legacy.readable || legacy.present ? 'unverifiable' : 'static-ok',
    detail: !legacy.readable
      ? `无法读取宿主 patch：${legacy.unreadableReason}`
      : legacy.present
        ? `宿主 patch 第 ${legacy.lines.join(', ')} 行有手写条目：可能出现两套同名工具（只报告，不删不改）`
        : '未发现手写条目',
  });

  // ⑨ 真实演示证据：恒为未跑过（本工具不执行演示）
  checks.push({
    id: 'demo-evidence',
    label: '最近一次真实演示',
    state: 'not-run',
    detail: '本工具没有执行任何演示，因此没有任何闭环证据。',
    hint: '要拿到"演示通过"必须走完四级证据阶梯（用 sessionDemoVerify 逐级核）。',
  });

  // Only these two gates consume persisted authorization; identity/skill/model facts remain independent.
  checks.splice(0, checks.length, ...applyWorkspaceConsentChecks(checks, consentView, cwd));
  // MCP 与 CLI 共用同一证据观察路径；不从调用方 args 接收事实证明。
  const observed = await collectWorkspaceEvidence({
    cwd, sessionId, identityVerified: trusted?.ok === true, harnessHome: ctx.harnessHome,
    sessionsRoot: ctx.sessionsRoot, packageRoot: PACKAGE_ROOT, otherChecks: checks,
    probes: ctx.workspaceProbes, probeRequested, probeConfirmed, probeId,
  });
  if (observed.invalidArgs !== undefined) return invalidOutcome(observed.invalidArgs);
  checks.splice(0, checks.length, ...applyWorkspaceConsentChecks(mergeWorkspaceChecks(checks, observed), consentView, cwd));
  probeReceipt = observed.probeReceipt ?? consentView.receipt;
  probePlan = observed.probePlan ?? (probeReceipt === null ? null : planWorkspaceProbe(probeReceipt.cwd, probeReceipt.sessionId, probeReceipt.id));
  probeExecuted = observed.probeExecuted;
  notes.push(...observed.notes);

  const verdict = judgePreflight(checks);
  // Create an in-memory run capability only when all hard prerequisites are independently observed.
  // Rechecking after MCP restart produces a new plan; caller-supplied runId cannot recreate this record.
  if (taskProfile === 'demo' && verdict.mayOpenWindow && planned.ok && trusted?.ok === true) {
    ctx.demoRuns.registerPlan({ runId: planned.plan.runId, cwd: planned.plan.cwd, filePath: planned.plan.filePath, content: planned.plan.content, dispatcherSessionId: trusted.sessionId });
  }
  const stateCounts: Partial<Record<string, number>> = {};
  for (const check of checks) stateCounts[check.state] = (stateCounts[check.state] ?? 0) + 1;

  const payload = {
      schema: 'swarmops.firstrun-check/1',
      version: SERVER_VERSION,
      candidateIdentity,
      workspaceConsent: { status: consentView.observation.status, path: consentView.observation.path,
        acknowledge: consentView.observation.status === 'active' && consentView.observation.consent !== null ? {
          agentsWrite: true, gitExposure: consentView.observation.consent.gitExposure, modelCost: true, fullAccess: true,
        } : null,
        probeReceiptStatus: consentView.receipt === null ? 'not-current-process-valid' : 'current-process-valid',
        scope: '授权记录不证明身份、执行、演示；只用真实同进程探针回执判定cwd写权限。' },
      cwd,
      sessionId: sessionId ?? null,
      taskProfile,
      modelRoute: route,
      workerRuntime: buildWorkerRuntimePayload(ctx.runtime),
      workspaceProbe: probePlan === null ? null : {
        id: probePlan.id, path: probePlan.path, bytes: probePlan.bytes,
        writeSet: [probePlan.path], executed: probeExecuted, receipt: probeReceipt,
        confirmationRequired: probeReceipt === null,
        retention: '保留专用探针，不自动删除；清理另授权',
      },
      checks,
      stateCounts,
      verdict,
      demoPlan: taskProfile === 'demo' && planned.ok
        ? {
          runId: planned.plan.runId,
          dir: planned.plan.dir,
          filePath: planned.plan.filePath,
          handoffPath: planned.plan.handoffPath,
          content: planned.plan.content,
          writeSet: planned.plan.writeSet,
        }
        : null,
      launcher: {
        runtime: launcher.runtime,
        shell: launcher.shell,
        shellRequirement: launcher.shellRequirement,
        env: launcher.env,
        argv: launcher.argv,
        executable: launcher.executable,
        cliJs: launcher.cliJs,
        watchPrefix: launcher.watchPrefix,
        watchSuffix: launcher.watchSuffix,
        envKeys: Object.keys(launcher.env).sort(),
      },
      notes: [
        ...notes,
        probeExecuted ? '本次已按确认计划创建并回读专用探针；不覆盖、不删除，不开窗、不改宿主。'
          : '本次检查未写探针：不建目录、不写文件、不开窗、不改宿主。',
        'verdict.mayOpenWindow=false 时禁止继续开窗（缺前置/无法核实都不开）。',
      ],
      rendered: renderPreflightChecks(checks),
  };
  const text = JSON.stringify(detail === 'summary' ? compactFirstRunPayload(payload) : payload, null, detail === 'summary' ? undefined : 2);
  return {
    ok: true, isError: false,
    outcome: args['dry_run'] === true || (probeRequested && !probeConfirmed) ? 'dry_run' : 'executed',
    text, groupKey: sanitizeGroupKey(cwd), targetCwd: cwd,
  };
}

/**
 * sessionDemoVerify（OB3.5）：产物核验 + 证据阶梯，**只读**。
 *
 * 为什么必须由主窗调、而不是让 worker 自报：worker 自报路径/内容曾经错得和结论一起
 * 错（2026-10-19 QA-R3-P2 实证）。这里由 MCP server（主窗侧）**从磁盘真读**固定路径，
 * 再把证据映射成四级阶梯——只 completed 或只 accepted 一律 `canClaimVerified=false`。
 */
async function toolSessionDemoVerify(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const runId = reqString(args, 'runId');
  const cwd = reqString(args, 'cwd');
  if (runId === undefined || cwd === undefined) {
    return invalidOutcome('sessionDemoVerify 需要必传参数 runId 与 cwd（均 string）');
  }
  const planned = planDemoRun({ cwd });
  if (!planned.ok) {
    return invalidOutcome(`sessionDemoVerify：${planned.reason}`);
  }
  const registeredRun = ctx.demoRuns.get(runId, cwd);
  if (registeredRun === null) {
    return invalidOutcome('sessionDemoVerify：runId/cwd 没有当前 MCP 进程签发的有效计划；重启后的旧计划不可继续验证。');
  }
  if (registeredRun.workerSessionId === null || registeredRun.promptRequestId === null) {
    return invalidOutcome('sessionDemoVerify：当前计划尚未绑定 worker 与 sessionPrompt 尝试；不得从调用方自报补受理。');
  }
  // runId 必须与"按同一规则重算的形态"一致；不要求等于新生成的 plan.runId（那会每次不同），
  // 但必须是合法形态，且路径必须落在 demo 子目录下——防止用 `..` 之类读到别处。
  let filePath: string;
  try {
    filePath = join(planned.plan.cwd, demoRelativeFileSafe(runId));
  } catch {
    return invalidOutcome(
      `sessionDemoVerify：runId "${runId}" 形态非法（应为 <yyyyMMdd-HHmmss>-<6 位小写字母或数字>）；`
      + '不接受自造名字或路径片段。',
    );
  }

  if (registeredRun.filePath !== filePath) {
    return invalidOutcome('sessionDemoVerify：注册计划落点与固定 runId 路径不一致；拒绝回读非计划路径。');
  }
  let content: string;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch {
    return invalidOutcome(
      `sessionDemoVerify：读不到产物 ${filePath}。`
      + '这通常意味着 worker 还没写、或写到了别处——**不要**让主窗自己补写一个文件来"完成"闭环。',
    );
  }

  // worker/request/冻结游标/终态均从本进程记录与该会话原始日志回取；忽略同名调用方自报参数。
  const frozenAfterSeq = registeredRun.frozenAfterSeq;
  const deliveryState = registeredRun.deliveryState;
  const workerSessionId = registeredRun.workerSessionId;
  const reportedWatcherJobId = reqString(args, 'watcherJobId');
  let workerTurnStartMs: number | null = null;
  let turnEndSeq: number | null = null;
  let turnEndKind: 'completed' | 'aborted' | 'error' | null = null;
  let independentCorrelation: import('../core/firstrun.js').DemoEvidenceRecord['independentCorrelation'] = null;
  let promptMatch: ReturnType<typeof findPromptMessageEvent> | null = null;
  let turnEvidence: ReturnType<typeof inspectPromptTurn> | null = null;
  try {
    if (frozenAfterSeq !== null && registeredRun.promptContentSha256 !== null) {
      const events = await readSessionEvidence(ctx.sessionsRoot, workerSessionId, planned.plan.cwd);
      promptMatch = findPromptMessageEvent(events, frozenAfterSeq, registeredRun.promptContentSha256);
      if (promptMatch.ok && promptMatch.seq !== null) {
        turnEvidence = inspectPromptTurn(events, frozenAfterSeq, promptMatch.seq);
        if (turnEvidence.ok && turnEvidence.turnStartMs !== null && turnEvidence.turnEndSeq !== null && turnEvidence.turnEndKind !== null) {
          workerTurnStartMs = turnEvidence.turnStartMs;
          turnEndSeq = turnEvidence.turnEndSeq;
          turnEndKind = turnEvidence.turnEndKind;
          independentCorrelation = {
            source: 'independent-readback', runId, cwd: planned.plan.cwd, workerSessionId,
            frozenAfterSeq, turnEndSeq, turnEndKind, firstTurnEndAfterFreeze: turnEvidence.firstTurnEndAfterFreeze,
          };
        }
      }
    }
  } catch {
    // A torn/missing log or native dependency failure yields no independent correlation, never a caller-report fallback.
  }

  const watcherSessionId = reqString(args, 'watcherSessionId');
  let watcherProof: ReturnType<typeof inspectWatcherEvidence> = { ok: false, reason: 'watcherSessionId 未提供；作业 id 自报不能补关联。' };
  let independentWatcherCorrelation: import('../core/firstrun.js').DemoEvidenceRecord['independentWatcherCorrelation'] = null;
  if (watcherSessionId !== undefined && independentCorrelation !== null && registeredRun.acceptedAt !== null
    && turnEndSeq !== null && turnEndKind !== null && frozenAfterSeq !== null && turnEvidence?.turnEndMs != null) {
    try {
      const dispatcherEvents = await readSessionEvidence(ctx.sessionsRoot, registeredRun.dispatcherSessionId, planned.plan.cwd);
      const watcherEvents = await readSessionEvidence(ctx.sessionsRoot, watcherSessionId, planned.plan.cwd);
      const sessionDir = locateSessionDir(ctx.sessionsRoot, workerSessionId);
      watcherProof = inspectWatcherEvidence({
        dispatcherEvents, watcherEvents, watcherSessionId, workerSessionId,
        command: frozenWatcherCommand(ctx, sessionDir, workerSessionId, registeredRun.cwd, frozenAfterSeq),
        shell: buildLauncherPayload(ctx.runtime, CLI_JS_PATH, SERVER_VERSION).shell,
        frozenAfterSeq, turnEndSeq, turnEndKind, acceptedAt: registeredRun.acceptedAt, turnEndMs: turnEvidence.turnEndMs,
      });
      if (watcherProof.ok && (reportedWatcherJobId === undefined || reportedWatcherJobId === watcherProof.jobId)) {
        independentWatcherCorrelation = { ...independentCorrelation, watcherJobId: watcherProof.jobId };
      } else if (watcherProof.ok) {
        watcherProof = { ok: false, reason: 'reported watcherJobId 与原生作业结果冲突，不升级。' };
      }
    } catch {
      watcherProof = { ok: false, reason: '无法独立读取 dispatcher/watcher 绑定日志；不从自报补证。' };
    }
  }
  const observedFields: Record<string, unknown> = { workerSessionId, frozenAfterSeq, turnEndSeq, turnEndKind, deliveryState, workerTurnStartMs };
  const reportedConflicts = Object.keys(observedFields).filter(key => args[key] !== undefined && args[key] !== observedFields[key]);
  if (reportedConflicts.length > 0) {
    independentCorrelation = null;
    independentWatcherCorrelation = null;
  }
  const plan = { ...planned.plan, runId, filePath, content: registeredRun.content };
  const artifact = verifyDemoArtifact({ plan, actualPath: filePath, content, workerTurnStartMs });
  const ladder = buildEvidenceLadder({
    runId,
    cwd: planned.plan.cwd,
    workerSessionId,
    watcherJobId: watcherProof.ok ? watcherProof.jobId : reportedWatcherJobId ?? null,
    frozenAfterSeq,
    turnEndSeq,
    turnEndKind,
    deliveryState,
    artifactVerified: artifact.ok,
    mainWindowReadBack: true,
    independentCorrelation,
    independentWatcherCorrelation,
  });

  const text = JSON.stringify(
    {
      schema: 'swarmops.demo-verify/1',
      version: SERVER_VERSION,
      runId,
      cwd: planned.plan.cwd,
      artifact: {
        ok: artifact.ok,
        path: artifact.path,
        bytes: artifact.bytes,
        mtimeMs: artifact.mtimeMs,
        sha256: artifact.sha256,
        checks: artifact.checks,
      },
      evidence: {
        claimable: ladder.claimable,
        canClaimVerified: ladder.canClaimVerified,
        correlationState: ladder.correlationState,
        workerCorrelationState: ladder.workerCorrelationState,
        watcherCorrelationState: ladder.watcherCorrelationState,
        observed: {
          workerSessionId, requestId: registeredRun.promptRequestId, promptContentSha256: registeredRun.promptContentSha256,
          frozenAfterSeq, deliveryState, acceptedAt: registeredRun.acceptedAt,
          promptMessage: promptMatch === null ? { ok: false, reason: 'log not read' } : promptMatch,
          firstTurnAfterFreeze: turnEvidence === null ? null : turnEvidence,
          turnEndSeq, turnEndKind, workerTurnStartMs, watcherSessionId: watcherSessionId ?? null,
          watcherProof, reportedConflicts,
        },
        reported: {
          watcherJobId: reportedWatcherJobId ?? null,
          fields: Object.fromEntries(Object.keys(observedFields).map(key => [key,
            typeof args[key] === 'string' || typeof args[key] === 'number' ? args[key] : null])),
        },
        trustBoundary: '受理/requestId/原冻结值来自本进程真实投递记录；worker 的精确 prompt 与首个终态从原始日志读取。watcherSessionId 只是查找线索，必须另核 dispatcher 的原生 subagent 结果、watcher 的精确后台命令、原生 job_output 完成记录与匹配的 RELAY 终态。任一缺证或自报冲突均不升级；MCP 重启不恢复旧运行，不补受理、不自动重投。此边界不是防本机管理员篡改日志的安全隔离。',
        steps: ladder.steps,
        warnings: ladder.warnings,
      },
      rendered: renderEvidenceLadder(ladder),
    },
    null,
    2,
  );
  return { ok: true, isError: false, outcome: 'executed', text, groupKey: sanitizeGroupKey(cwd), targetCwd: cwd };
}

/** sessionDoctor：只读运行环境诊断（OB2.2），默认不暴露 */
async function toolSessionDoctor(_args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const runtimeProjection = describeRuntimeContext(ctx.runtime);
  const native = await probeNativeZstd();
  const legacy = detectLegacyRegistration(ctx.runtime.patchFile.path);
  const launcher = buildLauncherPayload(ctx.runtime, CLI_JS_PATH, SERVER_VERSION);

  // 判定口径：host 是否提供了定位值（用于区分"错误"与"未知"）
  const hostSignals = ctx.runtime.host;
  const hostIdentified = hostSignals.dshHome !== null || hostSignals.profileDir !== null;
  const errors = ctx.runtime.diagnostics.filter((item) => item.severity === 'error');
  const unknown: string[] = [];
  if (!hostIdentified) {
    unknown.push(
      '未收到任何宿主注入的 DSH_* 定位值（DSH_HOME / DSH_PROFILE / DSH_PROFILE_DIR 全空）：'
      + '当前路径全部来自 SWARMOPS_* 覆盖或默认布局，无法证明连的是启动本进程的那个宿主。'
      + '若 patch 的 env 未显式传回这些变量，子进程就看不到它们（宿主会 scrub 所有 DSH_*）。',
    );
  }
  if (ctx.runtime.harnessLog.exists && !ctx.runtime.harnessLog.source.startsWith('env:DSH') && ctx.runtime.harnessLog.source !== 'option') {
    unknown.push('宿主日志路径不是由 DSH_HOME 推导，也不是显式传入：无法确认它属于当前宿主。');
  }

  const text = JSON.stringify(
    {
      schema: 'swarmops.doctor/1',
      version: SERVER_VERSION,
      runtime: runtimeProjection,
      native: {
        packageName: native.packageName,
        available: native.available,
        binaryPath: native.binaryPath,
        binaryMtime: native.binaryMtime,
        code: native.code,
        message: native.message,
        nextSteps: native.nextSteps,
      },
      launcher: {
        // 供调度方交给独立 watcher（OB2.4）：不靠模型猜安装路径
        schema: launcher.schema,
        runtime: launcher.runtime,
        shell: launcher.shell,
        shellRequirement: launcher.shellRequirement,
        env: launcher.env,
        argv: launcher.argv,
        executable: launcher.executable,
        cliJs: launcher.cliJs,
        envKeys: Object.keys(launcher.env).sort(),
        watchPrefix: launcher.watchPrefix,
        watchSuffix: launcher.watchSuffix,
        reason: launcher.reason,
      },
      registration: {
        // OB2.8：只报告，绝不自动删除旧注册
        patchFile: ctx.runtime.patchFile.path,
        legacyEntry: legacy,
        note: legacy.present
          ? '宿主 profile 里存在手写的 mcp-swarmops 条目（与插件 bundle 的条目可能重复）。'
            + '本工具只报告，不删除也不改写；保留哪一种安装形态由用户决定。'
          : '宿主 profile 里没有手写的 mcp-swarmops 条目（插件 bundle 条目在运行时插入，不写回该文件）。',
      },
      verdict: {
        // 明确区分"错误"与"未知"：未知不等于错误，也不等于可用
        errors: errors.map((item) => ({ code: item.code, message: item.message })),
        unknown,
        usable: errors.length === 0,
      },
    },
    null,
    2,
  );
  return { ok: true, isError: false, outcome: 'executed', text, groupKey: 'global', targetCwd: null };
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
  // Match the host platform's path identity rules; do not fold case on POSIX.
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
    kept = kept.filter((s) => typeof s.cwd === 'string' && sameRuntimePath(s.cwd, cwdFilter));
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
    } else if (toolName === 'sessionWorkspaceConsent') {
      outcome = await toolSessionWorkspaceConsent(args, ctx);
    } else if (toolName === 'sessionFirstRunCheck') {
      outcome = await toolSessionFirstRunCheck(args, ctx);
    } else if (toolName === 'sessionDemoVerify') {
      outcome = await toolSessionDemoVerify(args, ctx);
    } else if (toolName === 'sessionDoctor') {
      outcome = await toolSessionDoctor(args, ctx);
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
      : toolName === 'sessionWorkspaceConsent' ? {
        cwd: reqString(args, 'cwd') ?? null, sessionId: reqString(args, 'sessionId') ?? null,
        acknowledge: parseWorkspaceAcknowledgement(args['acknowledge']) ?? '[INVALID_ACKNOWLEDGEMENT]',
        dry_run: optBool(args, 'dry_run') ?? null, confirm: optBool(args, 'confirm') ?? null, revoke: optBool(args, 'revoke') ?? null,
      } : args),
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

/**
 * 启动诊断（OB2.2 / OB2.7）：把"读的是哪个宿主、缺什么、原生依赖能不能用"写进 stderr。
 *
 * 为什么必须走 stderr：DSH 桌面的日志桥**只桥 warn/error，不桥 info**（OB1 实测），
 * 而宿主 `failOnStartupError` 默认 false ⇒ 启动失败时宿主照常启动、工具静默消失。
 * 因此"插件是否就绪"的唯一可观察证据必须落在 stderr 上。
 *
 * 纪律：只写路径、来源、错误码与包名——**绝不写 token/cookie/任何凭据**。
 */
async function reportStartupDiagnostics(ctx: RuntimeContext): Promise<void> {
  for (const diagnostic of ctx.diagnostics) {
    if (diagnostic.severity === 'info') continue; // info 只在 doctor 里展示，不污染宿主日志
    process.stderr.write(`${formatDiagnosticLine(diagnostic)}\n`);
  }
  if (ctx.launch.warnings.length > 0) {
    for (const warning of ctx.launch.warnings) process.stderr.write(`[swarmops] launch ${warning}\n`);
  }
  // OB2.8：旧手写注册与插件 bundle 条目可能重复。只报告，**绝不删除或改写**——
  // 保留哪一种安装形态是用户的决定（本批禁止自动删旧注册/用户配置）。
  const legacy = detectLegacyRegistration(ctx.patchFile.path);
  if (!legacy.readable) {
    process.stderr.write(
      `[swarmops] registration unverified ${legacy.unreadableReason}（无法判断是否存在重复注册；不影响本进程）\n`,
    );
  } else if (legacy.present) {
    process.stderr.write(
      `[swarmops] registration duplicate 宿主 profile 第 ${legacy.lines.join(', ')} 行有手写的 mcp-swarmops 条目；`
      + '插件 bundle 也会插一条同 id 条目，可能出现两套同名工具。本工具只报告，不删除、不改写。'
      + `位置：${ctx.patchFile.path}\n`,
    );
  }
  // OB2.7：原生依赖探针（惰性加载 + 真实压缩往返）。失败只报，不阻塞 server 启动——
  // 不依赖解压的工具（建窗/投递/列表）仍然可用，这比"整个 server 起不来"更有用。
  const native = await probeNativeZstd();
  if (native.available) {
    process.stderr.write(
      `[swarmops] native ok ${native.packageName} binary=${native.binaryPath ?? '(未解析到路径)'} mtime=${native.binaryMtime ?? '(未知)'}\n`,
    );
  } else {
    process.stderr.write(
      `[swarmops] native unavailable ${native.packageName} code=${native.code} ${native.message ?? ''}\n`,
    );
    for (const step of native.nextSteps) process.stderr.write(`[swarmops] native next ${step}\n`);
  }
}

/** 组装并启动 stdio MCP server（dist 下由 node 直接运行本文件） */
export async function main(): Promise<void> {
  // OB2.1：所有路径来自同一个运行上下文（消费宿主注入的 DSH_HOME/DSH_PROFILE_DIR 等），
  // 不再各自按 %APPDATA% 推导。严格模式（SWARMOPS_RUNTIME_STRICT=1）下冲突即拒绝启动。
  const runtimeCtx = runtime();
  assertRuntimeUsable(runtimeCtx);

  // SWARMOPS_HARNESS_LOG：测试注入口（指向假日志，让探针不依赖真实 DSH 运行时）；
  // 未设置时走统一解析（含 DSH_HOME 推导），生产行为与旧版一致但来源可核。
  const harnessLogOverride = process.env['SWARMOPS_HARNESS_LOG'];
  const auth = new DshAuth({
    harnessLogPath: harnessLogOverride !== undefined && harnessLogOverride !== ''
      ? harnessLogOverride
      : runtimeCtx.harnessLog.path,
  });
  const rpc = new DshRpc(auth);
  const sessions = new DshSessions(rpc);
  const audit = new AuditLogger(runtimeCtx.auditRoot.path);
  const sessionsRoot = runtimeCtx.sessionsRoot.path;
  // D40：remote 事件流常驻客户端（remote.mux + $events）。连接失败仅告警不阻塞 server 启动
  // （DSH 未启动时退避重连；工具调用时缓存未命中会显性报错）。
  const remoteEvents = new DshRemoteEvents(rpc, auth);
  if (process.env['SWARMOPS_DISABLE_REMOTE_EVENTS'] !== '1') remoteEvents.start();

  const server = new Server(
    { name: 'swarmops', version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );
  const workspaceProbes = new WorkspaceProbeRegistry();
  const ctx: ToolContext = {
    sessions,
    server,
    sessionsRoot,
    harnessHome: runtimeCtx.harnessHome.path,
    profileDir: runtimeCtx.profileDir.path,
    remoteEvents,
    runtime: runtimeCtx,
    workspaceProbes,
    workspaceConsents: new WorkspaceConsentRegistry(workspaceProbes),
    demoRuns: new DemoRunRegistry(),
  };

  await reportStartupDiagnostics(runtimeCtx);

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
