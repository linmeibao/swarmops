/**
 * SwarmOps · DSH 适配器 · 会话编排六工具（阶段 1）
 *
 * 全部行为逐一对齐 EN04 批次一手实测原型（参数形态唯一权威，RpaPhaseTwo tmp/api_*.py，2026-10-17）。
 * 阶段 2 的 sessionWatch（v4 日志解析）不在此文件，见 watch.ts。
 *
 * 工具清单与原型对照（args 形态差异是最大的坑，逐个防呆）：
 *
 * 1. sessionList()
 *    ← api_swarmops_probe_20261017.py / api_successor_probe4_20261017.py
 *    args = {"_request":{}}    ← 注意：用 "request" 会报 missing "_request"（EN04 实测）
 *    响应取 result.value.items[]；条目顶层有 sessionId，业务字段在 projections.values.* 投影。
 *
 * 2. sessionCreate(workspaceId)
 *    ← api_create_en04_20261017.py
 *    args = {"request":{"workspaceId":"<workspace UUID>"}}
 *    ← workspaceId 是 workspace 的 UUID（原型 UI 抓包实锤，非 cwd 字符串）；
 *      session/list 条目只见 cwd 不见 workspaceId（D6 挂账：发现方式待探明），阶段 1 由调用方传入。
 *    成功取 result.value.sessionId。
 *
 * 3. sessionSelectModel(sessionId, provider, model, reasoningEffort)
 *    ← api_create_en04_20261017.py
 *    args = {"request":{"sessionId","provider","model","reasoningEffort"}}
 *    ← 上游原生字段名是 reasoningEffort（不是 effort），实测值形如
 *      provider='modelreply', model='glm-5.3-flash', reasoningEffort='max'（D10 贴上游命名）。
 *
 * 4. sessionRename(sessionId, title)
 *    ← api_swarmops_rename_20261017.py（中文标题实测可写）
 *    args = {"request":{"sessionId","title"}}
 *    回读校验：session/list 里该会话 projections.values.title 应为新名。
 *
 * 5. sessionSetPermission(sessionId, preset) / readPermission(sessionId)
 *    ← api_create_en04_20261017.py / api_permission_probe_20261017.py
 *    经斜杠命令通道：args = {"agentId":<sessionId>,"line":"/permission <preset>","submittedAttachments":[]}
 *    ← 平铺 agentId（不套 request/_request）；实测 preset ∈ read-only|workspace-write|danger-full-access
 *    权限回读核验（api_create_en04 permission_current 的取值链）：
 *      session/list → 该会话 → projections.values.permissions.currentValue
 *    次选判据：会话日志 sandbox/mode 事件（需 zstd 解析，阶段 2 watch 范畴）。
 *
 * 6. sessionPrompt(sessionId, text, mode='queue')
 *    ← api_en04_coldstart_20261017.py
 *    args = {"request":{
 *      "requestId":"<每次新生成的 uuid4>",
 *      "sessionId":"…","mode":"queue",
 *      "content":[{"type":"text","text":<正文>}],
 *      "clientTimeZone":"Asia/Shanghai"     ← 可配置（DshSessionsOptions.clientTimeZone）
 *    }}
 *
 * 7. findSelfSession(matchers) —— 本会话识别辅助（EN04 实测三重吻合法，
 *    api_swarmops_probe_20261017.py + api_swarmops_rename_20261017.py 的接班定位实践）：
 *    session/list 全量 → 筛选 turnOutline 历史prompt 含特征串 + todos 关键词 + cwd 匹配
 *    三重吻合的唯一会话；零命中/多命中抛错（多命中说明 matcher 不够精确，防误判）。
 *
 * 其他实测背景：
 * - blank 会话：API 建窗、发第一条消息前不出现在 UI 侧边栏，但 session/list 有（DEVPLAN 第 6 点）；
 * - 未带 Cookie 发请求 = 401（自愈在 rpc/auth 层闭环，本文件不感知）。
 */

import { randomUUID } from 'node:crypto';

import { DshError } from '../../core/types.js';
import type {
  PermissionCheckResult,
  PermissionPreset,
  PromptMode,
  SelfSessionMatchers,
  SessionInfo,
  SessionProjection,
} from '../../core/types.js';
import { DshRpc } from './rpc.js';

/** 本地投递尝试事实；unknown 不证明请求已发出，也不证明未产生副作用。
 * 首版仅产出 accepted/unknown；rejected 须待上游可信拒绝语义合同再启用。 */
export interface PromptDelivery {
  requestId: string;
  deliveryState: 'accepted' | 'unknown';
}

export interface DshSessionsOptions {
  /**
   * session/prompt 携带的客户端时区；默认 'Asia/Shanghai'（EN04 冷启动词实测值）。
   * 上游以该值做消息展示时区，与运行机器无关。
   */
  clientTimeZone?: string;
}

/** clientTimeZone 默认值：对齐原型 'Asia/Shanghai' */
export const DEFAULT_CLIENT_TIME_ZONE = 'Asia/Shanghai';

/**
 * 会话编排六工具封装（阶段 1）。
 * 用法：new DshSessions(new DshRpc(new DshAuth(options)))；
 * 每个方法对应一个 MCP 工具（阶段 3 挂接），参数命名贴 DSH 上游（D10）。
 */
export class DshSessions {
  public readonly clientTimeZone: string;
  private readonly rpc: DshRpc;

  constructor(rpc: DshRpc, options: DshSessionsOptions = {}) {
    this.rpc = rpc;
    this.clientTimeZone = options.clientTimeZone ?? DEFAULT_CLIENT_TIME_ZONE;
  }

  /**
   * 工具 1：列出全部会话（含 blank 会话——API 建窗未发消息不在 UI 侧边栏，但在此可见）。
   * args 形态防呆：必须是 {"_request":{}}，传 {"request":{}} 会报 missing "_request"（EN04 实测）。
   */
  async sessionList(): Promise<SessionInfo[]> {
    const value = await this.rpc.callOrThrow<unknown>('session/list', { _request: {} });
    const items = extractItems(value);
    const sessions: SessionInfo[] = [];
    for (const item of items) {
      const session = toSessionInfo(item);
      if (session !== null) sessions.push(session);
    }
    return sessions;
  }

  /**
   * 工具 2：在指定 workspace 新建会话，返回新会话 sessionId。
   * workspaceId 是 workspace 的 UUID（原型 UI 抓包实锤，EN03/EN04 先例）；
   * 传 cwd 字符串会失败——session/list 只见 cwd 不见 workspaceId（D6 挂账），
   * 阶段 1 由调用方（MCP/CLI 层）持配置传入。
   */
  async sessionCreate(workspaceId: string): Promise<string> {
    const value = await this.rpc.callOrThrow<unknown>('session/create', { request: { workspaceId } });
    const sessionId = objectField(value, 'sessionId');
    if (typeof sessionId !== 'string' || sessionId === '') {
      throw new DshError('session/create 响应缺少 value.sessionId（上游形态漂移，需回查实测）', {
        details: { method: 'session/create' },
      });
    }
    return sessionId;
  }

  /**
   * 工具 3：为会话选择模型。
   * 上游原生字段是 reasoningEffort（不是 effort，D10）；实测参考值：
   * provider='modelreply', model='glm-5.3-flash', reasoningEffort='max'。
   * provider/model 为开放集合，不做枚举收窄（上游会加新模型，收窄反而挡路）。
   */
  async sessionSelectModel(
    sessionId: string,
    provider: string,
    model: string,
    reasoningEffort: string,
  ): Promise<unknown> {
    return await this.rpc.callOrThrow<unknown>('session/selectModel', {
      request: { sessionId, provider, model, reasoningEffort },
    });
  }

  /**
   * 工具 4：重命名会话（中文标题实测可写；Content-Type 带 charset=utf-8 走 UTF-8）。
   * 回读校验可用：session/list 里该会话 projections.values.title 应为新名
   * （原型 api_swarmops_rename_20261017.py 即如此验收）。
   */
  async sessionRename(sessionId: string, title: string): Promise<unknown> {
    return await this.rpc.callOrThrow<unknown>('session/rename', {
      request: { sessionId, title },
    });
  }

  /**
   * 工具 5a：读会话当前权限（回读核验的数据源）。
   * 取值链：session/list → 该会话 → projections.values.permissions.currentValue
   * （api_create_en04_20261017.py permission_current 实测链路；投影缺失返回 undefined）。
   */
  async readPermission(sessionId: string): Promise<string | undefined> {
    const sessions = await this.sessionList();
    const hit = sessions.find((s) => sessionIdsEqual(s.sessionId, sessionId));
    if (hit === undefined) return undefined;
    const current = projectionValues(hit)?.permissions?.currentValue;
    return typeof current === 'string' ? current : undefined;
  }

  /**
   * 工具 5b：设置会话权限预设并回读核验。
   * 发送通道是斜杠命令 commands/execute（不是独立的 session/permission RPC）：
   * args 平铺 {"agentId","line","submittedAttachments"}，实测形态原样对齐。
   * 返回 verified=currentValue===preset；不一致不抛错——可能只是投影延迟，
   * 由调用方决定重试或用 sandbox/mode 日志事件复核（阶段 2 zstd，DEVPLAN 第 5 点）。
   */
  async sessionSetPermission(sessionId: string, preset: PermissionPreset): Promise<PermissionCheckResult> {
    await this.rpc.callOrThrow<unknown>('commands/execute', {
      agentId: sessionId,
      line: `/permission ${preset}`,
      submittedAttachments: [],
    });
    const currentValue = await this.readPermission(sessionId);
    return { sessionId, preset, currentValue, verified: currentValue === preset };
  }

  /**
   * 工具 6：向会话投递消息（EN04 冷启动词实测形态）。
   * - requestId 每次新生成 uuid4（上游幂等键）；
   * - content 固定 [{type:'text', text}] 文本块；
   * - mode 默认 'queue'（读档待命制；其余 mode 未实测，不发明）；
   * - clientTimeZone 默认 'Asia/Shanghai'，可经 DshSessionsOptions 配置。
   */
  async sessionPrompt(
    sessionId: string,
    text: string,
    mode: PromptMode = 'queue',
    onDelivery?: (delivery: PromptDelivery) => void,
  ): Promise<unknown> {
    // 内部观察口，不接受调用方指定幂等键；401 自愈仍由 RPC 用原 args 重发一次。
    const requestId = randomUUID();
    onDelivery?.({ requestId, deliveryState: 'unknown' });
    const value = await this.rpc.callOrThrow<unknown>('session/prompt', {
      request: {
        requestId,
        sessionId,
        mode,
        content: [{ type: 'text', text }],
        clientTimeZone: this.clientTimeZone,
      },
    });
    onDelivery?.({ requestId, deliveryState: 'accepted' });
    return value;
  }

  /**
   * 辅助：本会话识别（EN04 接班定位的代码化）。
   * 按 turnOutline 历史prompt 特征串 + todos 关键词 + cwd 三重吻合从 session/list 筛选：
   * - promptIncludes：每个特征串都必须出现在该会话 turnOutline 中（如冷启动词里的独特字样）；
   * - todoKeywords：每个关键词都必须出现在 JSON.stringify(todos) 中；
   * - cwd：与投影 cwd 按大小写不敏感严格相等（Windows 路径大小写不敏感）。
   * 给几个条件核几个（AND 语义）；生产使用建议三重全给防误判。
   * 唯一命中返回该会话；零命中/多命中抛 DshError（多命中时错误信息列出候选 sessionId，
   * 提示加特征串细化——总调度接班定位的实践经验：特征串要选本会话独有字样）。
   */
  async findSelfSession(matchers: SelfSessionMatchers): Promise<SessionInfo> {
    const sessions = await this.sessionList();
    const hits = sessions.filter((s) => matchesSelf(s, matchers));
    if (hits.length === 1) return hits[0];
    if (hits.length === 0) {
      throw new DshError('本会话识别失败：三重吻合零命中（cwd/turnOutline/todos 条件过严或会话已关闭）', {
        details: { matchers: describeMatchers(matchers) },
      });
    }
    throw new DshError(
      `本会话识别失败：三重吻合命中 ${hits.length} 个会话，matcher 不够精确（候选：` +
        `${hits.map((h) => h.sessionId).join(', ')}）。请在 promptIncludes/todoKeywords 补充本会话独有特征串`,
      { details: { matchers: describeMatchers(matchers), candidateIds: hits.map((h) => h.sessionId) } },
    );
  }
}

/** ============ 内部收窄与匹配辅助（strict 模式，unknown 逐层收窄，无 any） ============ */

/** 会话 ID 严格匹配：仅接受完整相等或裸 UUID 与单个 session- 前缀的等价形态。 */
function sessionIdsEqual(listed: string, asked: string): boolean {
  return listed === asked || listed === `session-${asked}` || `session-${listed}` === asked;
}

/** session/list 响应 value 收窄出 items 数组（原型：(value or {}).get('items') or []） */
function extractItems(value: unknown): unknown[] {
  const items = objectField(value, 'items');
  if (Array.isArray(items)) return items;
  throw new DshError('session/list 响应缺少 value.items 数组（上游形态漂移，需回查实测）', {
    details: { method: 'session/list' },
  });
}

/** session/list 条目收窄为 SessionInfo（sessionId 必为字符串；其余字段经索引签名透传） */
function toSessionInfo(item: unknown): SessionInfo | null {
  if (typeof item !== 'object' || item === null) return null;
  const record = item as Record<string, unknown>;
  if (typeof record['sessionId'] !== 'string') return null;
  return item as SessionInfo;
}

/** 取对象字段的安全辅助（非对象返回 undefined） */
function objectField(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  return (value as Record<string, unknown>)[key];
}

/** 取会话条目的 projections.values 投影（缺失返回 undefined） */
function projectionValues(session: SessionInfo): SessionProjection | undefined {
  const bag = objectField(session, 'projections');
  const values = objectField(bag, 'values');
  if (typeof values !== 'object' || values === null) return undefined;
  return values as SessionProjection;
}

/** 三重吻合格判（AND 语义；未提供的维度跳过） */
function matchesSelf(session: SessionInfo, matchers: SelfSessionMatchers): boolean {
  const values = projectionValues(session);

  if (matchers.cwd !== undefined) {
    // cwd 读取：顶层优先（2026-10-17 上游漂移后 cwd 在条目顶层）、投影兜底（旧版 DSH）
    const cwd = typeof session.cwd === 'string' ? session.cwd : values?.cwd;
    if (typeof cwd !== 'string') return false;
    if (cwd.toLowerCase() !== matchers.cwd.toLowerCase()) return false;
  }

  if (matchers.promptIncludes !== undefined && matchers.promptIncludes.length > 0) {
    const outline = values?.turnOutline ?? '';
    for (const pattern of matchers.promptIncludes) {
      if (!outline.includes(pattern)) return false;
    }
  }

  if (matchers.todoKeywords !== undefined && matchers.todoKeywords.length > 0) {
    // todos 是 JSON 对象，整体序列化后做关键词包含（原型 json.dumps 后找字样的等价做法）
    const todosJson = JSON.stringify(values?.todos ?? null);
    for (const keyword of matchers.todoKeywords) {
      if (!todosJson.includes(keyword)) return false;
    }
  }

  return true;
}

/** 错误现场里对 matcher 的脱敏描述（只报各维度数量，不回显特征串全文，避免噪音） */
function describeMatchers(matchers: SelfSessionMatchers): Record<string, number> {
  return {
    promptIncludes: matchers.promptIncludes?.length ?? 0,
    todoKeywords: matchers.todoKeywords?.length ?? 0,
    cwd: matchers.cwd !== undefined ? 1 : 0,
  };
}
