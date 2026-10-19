/**
 * SwarmOps · 库入口（barrel）
 *
 * 导出分层（D5 core+adapters）：
 * - core/types：RPC 信封 / 会话与投影 / 选项 / 错误基类（平台无关）；
 * - adapters/dsh：DshAuth（token 自愈+cookie 会话）、DshRpc（统一信封+401 重试）、
 *   DshSessions（六工具：list/create/selectModel/rename/permission/prompt + 本会话识别）。
 *
 * 阶段 2 范畴（watch.ts 的 sessionWatch/七态）与阶段 3 范畴（MCP server / CLI）暂不导出，
 * 待实现后按 D7"只加不删"在此追加。
 *
 * 用法（嵌入方）：
 *   import { DshAuth, DshRpc, DshSessions } from 'swarmops';
 *   const sessions = new DshSessions(new DshRpc(new DshAuth()));
 *   const items = await sessions.sessionList();
 */

// core：平台无关类型与错误基类
export {
  DshError,
  type DshAdapterOptions,
  type PermissionCheckResult,
  type PermissionPreset,
  type PromptMode,
  type RpcEnvelope,
  type RpcError,
  type RpcResult,
  type SelfSessionMatchers,
  type ServerRpcResponse,
  type SessionInfo,
  type SessionPermissionsProjection,
  type SessionProjection,
  type SessionProjectionBag,
} from './core/types.js';

// adapters/dsh：鉴权
export { DshAuth, DshAuthError } from './adapters/dsh/auth.js';
export type { DshAuthOptions, DshWebCredentials, DshWebSession } from './adapters/dsh/auth.js';

// adapters/dsh：RPC 信封
export { DEFAULT_REQUEST_TIMEOUT_MS, DshRpc, DshRpcError } from './adapters/dsh/rpc.js';
export type { DshRpcOptions } from './adapters/dsh/rpc.js';

// adapters/dsh：会话编排六工具
export { DEFAULT_CLIENT_TIME_ZONE, DshSessions } from './adapters/dsh/sessions.js';
export type { DshSessionsOptions } from './adapters/dsh/sessions.js';

// adapters/dsh：日志看守（阶段 2；D7 只加不删追加）
export {
  WatchReadError,
  classify,
  eventCursors,
  fingerprint,
  formatOnceResultLine,
  parseWatchArgs,
  readBodies,
  readEvents,
  readState,
  readTurnEnds,
  samePath,
  selectLog,
  validateMetadata,
  watchSession,
} from './adapters/dsh/watch.js';
export type {
  LogBody,
  ParsedWatchArgs,
  WatchArgs,
  WatchBoundaryMeta,
  WatchCursorKind,
  WatchFingerprint,
  WatchState,
  WatchStatus,
  WatchTurnEnd,
} from './adapters/dsh/watch.js';
