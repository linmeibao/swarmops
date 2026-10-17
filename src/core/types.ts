/**
 * SwarmOps · core 类型定义（阶段 1：RPC 信封 + 会话编排所需）
 *
 * 设计约束（DESIGN-DECISIONS.md）：
 * - D3：全 TypeScript，零第三方依赖，只用 Node>=20 内置能力；
 * - D5：core 平台无关——本文件不得 import 任何 adapter 模块（依赖方向：adapter → core）；
 * - D7：签名只加不删（阶段 2 的 watch/六态类型后续追加，不改动既有定义）；
 * - D10：参数命名贴 DSH 上游 API 原生字段（sessionId/title/mode/content/reasoningEffort），
 *   不发明自有词汇表，把"上游变不变"收缩为唯一漂移风险。
 *
 * 值形态权威：EN04 批次一手实测原型（RpaPhaseTwo tmp/api_*.py，2026-10-17）。
 * 本文件只建模被原型/占位合同确认过的字段；未被实测确认的字段一律走
 * `[key: string]: unknown` 索引签名透传，等主对话实测 items[0] 完整结构后再收紧。
 */

/** ============ 错误基类 ============ */

/**
 * SwarmOps 统一错误基类。
 * details 携带结构化现场（如日志路径、候选 sessionId 列表），供上层护栏/审计记录。
 */
export class DshError extends Error {
  /** 结构化现场信息（非敏感：不得放入 token/port 等凭据） */
  readonly details?: unknown;

  constructor(message: string, options?: { cause?: unknown; details?: unknown }) {
    // Error cause 是 ES2022 标准能力（tsconfig target=ES2022）
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'DshError';
    this.details = options?.details;
  }
}

/** ============ RPC 信封（DSH web server 协议） ============ */

/**
 * 发往 DSH web 的请求信封（type=client-request）。
 * 实测形态（tmp/api_swarmops_probe_20261017.py rpc()）：
 *   POST http://127.0.0.1:<port>/api/<method>
 *   body = {"type":"client-request","rpcId":"<uuid4>","method":"<method>","payload":{"args":{...}}}
 * 注意：args 的内部形态因方法而异（_request / request / 平铺），由调用方传入正确形态，
 * rpc 层不做猜测包装——见 rpc.ts 各工具防呆注释。
 */
export interface RpcEnvelope {
  type: 'client-request';
  /** 每次请求新生成的 uuid（crypto.randomUUID） */
  rpcId: string;
  /** RPC 方法名，形如 'session/list'（含斜杠，直接拼 URL 路径，不做 encodeURIComponent） */
  method: string;
  payload: { args: unknown };
}

/**
 * DSH web 返回的应用层错误对象。
 * 占位合同记录的形态为 {code,message,details}；字段可缺，逐个收窄。
 */
export interface RpcError {
  code?: string;
  message?: string;
  details?: unknown;
}

/**
 * DSH web 响应信封（type=server-response）的应用层结果。
 * 实测形态（tmp/api_swarmops_rename_20261017.py）：out['result'] = {"ok":bool,"value":…,"error":…}
 * 建模为可判别联合：ok=true 时取 value，ok=false 时必有 error。
 * 运行时由 rpc.ts 的 parseServerResponse 收窄兜底（上游缺 error 时合成占位 RpcError）。
 */
export type RpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; value?: undefined; error: RpcError };

/**
 * DSH web 原始响应信封（type=server-response）。
 * result 内部结构在运行时收窄，故此类型只保留信封外壳，result 用 unknown 承接。
 */
export interface ServerRpcResponse {
  type: 'server-response';
  /** 回显请求时的 rpcId（未实测是否回显，可缺省） */
  rpcId?: string;
  result?: unknown;
}

/** ============ 会话与投影（session/list 实测结构） ============ */

/**
 * 权限预设（三条取值来自占位合同 sessions.ts 与 EN04 实测 /permission 命令）：
 * read-only / workspace-write / danger-full-access。
 */
export type PermissionPreset = 'read-only' | 'workspace-write' | 'danger-full-access';

/**
 * session/prompt 的 mode 取值。
 * EN04 实测仅验证过 'queue'（读档待命制：窗口收到消息排队待开工令）；
 * 其余 mode 未实测，不发明——待上游形态确认后按 D7 只加不删扩展联合。
 */
export type PromptMode = 'queue';

/**
 * session/list 条目里 permissions 投影的已知字段。
 * 权限回读核验的取值链（api_create_en04_20261017.py permission_current）：
 *   projections.values.permissions.currentValue
 */
export interface SessionPermissionsProjection {
  /** 当前生效的权限预设字符串（如 'danger-full-access'） */
  currentValue?: string;
  /** 其余未实测字段透传 */
  [key: string]: unknown;
}

/**
 * 会话模型选择投影（projections.values.modelSelection）。
 * 字段依据（2026-10-18 一手实测，809 条 session/list 全量核验）：
 *   values.modelSelection = { lastUsed: {provider, model, reasoningEffort}, next: {同构} }
 * - lastUsed：上一轮实际使用的模型路由；
 * - next：下一轮将使用的模型路由（session/selectModel 写入后即出现在 next）；
 * - 实测样例：{"lastUsed":{"provider":"modelreply","model":"glm-5.3-flash",
 *   "reasoningEffort":"max"},"next":{同值}}；个别条目可能缺字段，全部可选。
 */
export interface SessionModelRoute {
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  [key: string]: unknown;
}

export interface SessionModelSelection {
  lastUsed?: SessionModelRoute | null;
  next?: SessionModelRoute | null;
  [key: string]: unknown;
}

/**
 * 会话 token 用量投影（projections.values.tokenUsage）。
 * 字段依据（2026-10-18 一手实测，812 条 session/list 全量核验，0 缺失）：
 *   { uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
 * 调度语义：uncachedInputTokens 是"5 万收口、10 万必切"协议的观察口径。
 */
export interface SessionTokenUsage {
  uncachedInputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  [key: string]: unknown;
}

/**
 * 会话上下文压力投影（projections.values.contextPressure）。
 * 字段依据（同上实测）：{ pressureTokens, projectedTokens, contextWindow }。
 * 调度语义：pressureTokens/contextWindow 即当前上下文水位，projectedTokens 为投影水位。
 */
export interface SessionContextPressure {
  pressureTokens?: number;
  projectedTokens?: number;
  contextWindow?: number;
  [key: string]: unknown;
}

/**
 * session/list 条目的 projections.values 投影对象。
 * 字段依据（EN04 一手实测）：
 * - title/cwd/turnOutline/todos：tmp/api_swarmops_probe_20261017.py 逐字段读取；
 * - permissions.currentValue：tmp/api_create_en04_20261017.py 权限回读；
 * - modelSelection：模型选择投影（2026-10-18 实测，S4/D30——补"查会话当前模型"能力缺口）；
 * - turnOutline 在原型中按字符串截取（str），todos 为 JSON 对象（json.dumps 后做关键词匹配）。
 * API 新建、尚未发过消息的会话（blank）投影字段可能缺失，全部可选。
 */
export interface SessionProjection {
  /** 会话标题（session/rename 后回读即新名，tmp/api_swarmops_rename_20261017.py 实测） */
  title?: string;
  /** 会话工作目录（如 'E:\\share\\jrx\\RpaPhaseTwo'） */
  cwd?: string;
  /** 对话轮次大纲（含历史 prompt 摘要，字符串）——本会话识别的特征源之一 */
  turnOutline?: string;
  /** todo 面板内容（JSON 对象，结构未逐字段确认，按 unknown 透传；关键词匹配时 stringify） */
  todos?: unknown;
  permissions?: SessionPermissionsProjection;
  /** 模型选择投影（lastUsed=上轮实跑路由；next=下轮将用路由，selectModel 写入处） */
  modelSelection?: SessionModelSelection;
  /** token 用量投影（D31：uncachedInputTokens 为"5 万收口"协议观察口径） */
  tokenUsage?: SessionTokenUsage;
  /** 上下文压力投影（D31：pressureTokens/contextWindow 水位、projectedTokens 投影水位） */
  contextPressure?: SessionContextPressure;
  /** 其余未实测投影字段透传（阶段 2 watch / 阶段 3 护栏按需收紧） */
  [key: string]: unknown;
}

/**
 * session/list 条目的 projections 容器。
 * 实测取值链：s['projections']['values']（api_swarmops_probe 的 (s.get('projections') or {}).get('values')）。
 */
export interface SessionProjectionBag {
  values?: SessionProjection;
  [key: string]: unknown;
}

/**
 * session/list 单条会话条目。
 * - sessionId：顶层字段（原型直接 s.get('sessionId')）；
 * - updatedAt/running/blank：字段名来自占位合同 sessions.ts 与 DEVPLAN 第 6/7 点
 *   （blank=API 建窗发首条消息前不出现在 UI 侧边栏，但 session/list 有）；值形态未逐字段
 *   核对，先按 string/boolean 假设，主对话实测 items[0] 完整结构后可校正；
 * - cwd 等业务字段在 projections.values 投影里，不在顶层（原型如此，不发明顶层 cwd）。
 */
export interface SessionInfo {
  sessionId: string;
  updatedAt?: string;
  running?: boolean;
  blank?: boolean;
  /**
   * 会话工作目录。
   * 上游漂移实录（2026-10-17 阶段 3 实测，DSH 升级后）：cwd 已从 projections.values.cwd
   * 上移到条目顶层（744 条实测 values.cwd 全无值、顶层 cwd 有值）；D7 只加不删，
   * 投影字段保留兼容旧版 DSH，读取方按「顶层优先、投影兜底」取值。
   */
  cwd?: string;
  projections?: SessionProjectionBag;
  /** 其余顶层字段（workspaceId 等）透传——D6 挂账：session/list 条目只见 cwd 不见 workspaceId */
  [key: string]: unknown;
}

/**
 * 本会话识别（EN04 实测三重吻合法）的匹配条件：
 * ① turnOutline 的历史 prompt 含特征串；② todos 面板含关键词；③ cwd 匹配。
 * 三个条件可只给部分（给几个就核几个，AND 语义）；生产使用建议三重全给防误判。
 */
export interface SelfSessionMatchers {
  /** turnOutline 必须包含的特征串列表（如本会话冷启动提示词里的独特字样） */
  promptIncludes?: string[];
  /** JSON.stringify(todos) 必须包含的关键词列表 */
  todoKeywords?: string[];
  /** 必须匹配的 cwd（Windows 路径按大小写不敏感比较） */
  cwd?: string;
}

/**
 * sessionSetPermission 的回读核验结果：
 * verified=currentValue 与 preset 一致。不一致不抛错——可能只是投影延迟，
 * 由调用方决定重试或改用 sandbox/mode 日志事件（阶段 2 zstd 解析）复核。
 */
export interface PermissionCheckResult {
  sessionId: string;
  preset: PermissionPreset;
  /** 回读到的 permissions.currentValue（投影缺失时为 undefined） */
  currentValue: string | undefined;
  verified: boolean;
}

/** ============ 适配器公共选项 ============ */

/**
 * DSH 适配器公共选项（三个构造器共享的子集各自取用）。
 * token/port 属敏感信息：任何选项与日志都不得携带本机实测值，全部运行时解析。
 */
export interface DshAdapterOptions {
  /**
   * DSH_HOME 目录（harness 数据根）。
   * 本机实测为 %APPDATA%\dsh-desktop\harness；harness.log 在其上一级的 logs/ 下。
   */
  dshHome?: string;
  /** %APPDATA% 覆盖（测试注入用）；默认取环境变量 APPDATA，非 Windows 退回 ~/AppData/Roaming */
  appDataDir?: string;
  /** 单次 RPC 请求超时毫秒数；默认 30000（与原型 timeout=30 一致） */
  requestTimeoutMs?: number;
}
