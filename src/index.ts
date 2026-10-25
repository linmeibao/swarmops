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

// core/runtime：运行根解析与宿主启动合同（OB2.1–OB2.4 单一事实源）
export {
  PROPAGATED_HOST_ENV_KEYS,
  RUNTIME_STRICT_ENV,
  RuntimeContractError,
  assertRuntimeUsable,
  buildLauncherPayload,
  buildMcpEntryText,
  defaultAppDataDir,
  describeRuntimeContext,
  detectLegacyRegistration,
  formatDiagnosticLine,
  isUnderRuntimePath,
  quoteArgForShell,
  redactUrl,
  resolveHostLaunchContract,
  resolveRuntimeContext,
  sameRuntimePath,
} from './core/runtime.js';
export type {
  DiagnosticSeverity,
  HostIdentity,
  HostLaunchContract,
  LauncherPayload,
  LegacyRegistrationFinding,
  PathSource,
  ResolvedPath,
  RuntimeContext,
  RuntimeDiagnostic,
  RuntimeOptions,
} from './core/runtime.js';

// core/firstrun：首次体验合同（OB3：runId/落点、前置四态、授权说明、证据阶梯、任务模板）
export {
  BLOCKING_STATES,
  DEMO_CONTENT,
  DEMO_DIR_SEGMENTS,
  DEMO_FILE_NAME,
  FIRST_RUN_STATE_LABELS,
  HANDOFF_DIR_SEGMENTS,
  RECOVERY_CARDS,
  RUN_ID_PATTERN,
  SECOND_RUN_CONTRACT,
  TASK_TEMPLATES,
  buildAuthorizationBriefing,
  buildEvidenceLadder,
  demoRelativeDir,
  demoRelativeFile,
  detectRepoExposure,
  formatRunIdStamp,
  generateRunId,
  handoffRelativePath,
  judgePreflight,
  matchDemoIntent,
  planDemoRun,
  randomRunIdSuffix,
  renderEvidenceLadder,
  renderPreflightChecks,
  renderRecovery,
  renderTaskTemplate,
  sha256OfText,
  verifyDemoArtifact,
} from './core/firstrun.js';
export type {
  ArtifactCheck,
  ArtifactVerdict,
  AuthorizationBriefingInput,
  DemoEvidenceRecord,
  DemoIntent,
  DemoIntentKind,
  DemoRunPlan,
  DemoRunPlanResult,
  EvidenceLadder,
  EvidenceStep,
  FirstRunCheck,
  FirstRunState,
  PreflightVerdict,
  RecoveryCard,
  RecoveryScenario,
  RepoExposure,
  TaskTemplate,
} from './core/firstrun.js';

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
  NativeDependencyError,
  WatchReadError,
  classify,
  eventCursors,
  fingerprint,
  formatOnceResultLine,
  parseWatchArgs,
  probeNativeZstd,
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

// adapters/dsh：原生依赖（OB2.7）
export { describeNativeStatus, probeZstd, requireZstd } from './adapters/dsh/native.js';
export type { NativeDependencyStatus } from './adapters/dsh/native.js';

// adapters/dsh：工作区解析与逐路诊断（OB2.6）
export {
  diagnoseBackendWorkspaceStore,
  diagnoseStorageBridge,
  diagnoseWorkspaceCache,
  readBackendWorkspaceStore,
  resolveWorkspaceIdByCwd,
} from './adapters/dsh/workspace.js';
export type {
  BackendWorkspaceStoreResult,
  StorageBridgeResult,
  WorkspaceMap,
  WorkspaceSourceDiagnosis,
  WorkspaceSourceState,
} from './adapters/dsh/workspace.js';
