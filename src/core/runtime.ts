/**
 * SwarmOps · 运行根解析与宿主启动合同（OB2.1 / OB2.2 / OB2.3 / OB2.4）
 *
 * 为什么需要这一层（OB1 合同 §零 的源码级反证）：
 *   宿主通过 cordis.patch.yml 把 `DSH_HOME` 显式传给 MCP 子进程，但 OB1 实测
 *   `src/` 与 `dist/` 里 **不存在任何对 DSH_HOME 的读取**——四处路径全部由
 *   `%APPDATA%\dsh-desktop\harness` 推导。在作者机上两者恰好相同，所以看不出问题；
 *   换一台机器 / 换一个 DSH_HOME / 换一个 profile，就会读到**别的宿主**或读不到。
 *   本文件把「读谁的数据」收敛成唯一入口：MCP、CLI、诊断共用同一套来源优先级。
 *
 * 来源优先级（OB1 §2.2，逐条实现，顺序即优先级）：
 *   1 显式选项（构造函数/命令行参数）
 *   2 `SWARMOPS_*` 环境变量（保留兼容，不删除）
 *   3 宿主注入的 `DSH_*` 环境变量（本批新增消费）
 *   4 `DSH_HOME` 推导（`<DSH_HOME>` 及其子路径）
 *   5 已声明支持的默认布局（仅在以上全空时使用）
 *
 * 唯一有意的例外（必须写进注释，防止后人"顺手统一"）：
 *   **审计根不跟随宿主**。审计是 SwarmOps 自己的产物，不是宿主数据；若跟着 DSH_HOME 走，
 *   换宿主就会丢审计历史，还会把 SwarmOps 的写入混进宿主数据目录。故审计根只受
 *   `SWARMOPS_AUDIT_DIR` 与 `%APPDATA%\swarmops\audit` 控制。
 *
 * 冲突策略（OB2.2，对 OB1 §1.3 的实现口径）：
 *   - 任何来源冲突都**记录**进 `conflicts`，诊断里**并列两个值**，不静默选边；
 *   - 默认模式下"显式覆盖 > 推导"仍然生效——否则作者机上并存的 `SWARMOPS_*` 会直接
 *     把工具打死，而宿主 `failOnStartupError` 默认 false 会让失败变成"工具静默消失"；
 *   - 设 `SWARMOPS_RUNTIME_STRICT=1` 时，冲突升级为**启动拒绝**（fail closed），
 *     这是 OB1 §1.3「冲突应显性拒绝」的严格形态，冷宿主验证与 OB6 应启用。
 *
 * 安全约束：本文件只读路径与环境变量，**不解析、不打印任何凭据**；`DSH_WEB_URL` 一律剥掉
 * query（宿主当前形态不带 token，仍按"可能带"处理），错误信息只含路径。
 *
 * 本文件刻意只依赖 Node 内置模块：这样它可以在未构建的源码态被 type-stripping 直接导入，
 * 也便于 `swarmops doctor` 在 MCP 之外独立复用。
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, resolve, win32 } from 'node:path';

/** ============ 类型 ============ */

/** 单条路径的来源标签（诊断输出直接展示；人能读懂比枚举编号重要） */
export type PathSource =
  | 'option'
  | 'env:SWARMOPS_HARNESS_HOME'
  | 'env:SWARMOPS_PROFILE_DIR'
  | 'env:SWARMOPS_SESSIONS_ROOT'
  | 'env:SWARMOPS_HARNESS_LOG'
  | 'env:SWARMOPS_AUDIT_DIR'
  | 'env:DSH_HOME'
  | 'env:DSH_PROFILE_DIR'
  | 'env:DSH_PROFILE'
  | 'derived:harness'
  | 'derived:platform-log'
  | 'derived:profile'
  | 'default-layout';

/** 解析结果：路径 + 来源 + 是否已存在（exists 只用于诊断，不参与优先级判定） */
export interface ResolvedPath {
  path: string;
  source: PathSource;
  exists: boolean;
}

/** 诊断严重级：info=可核的正常来源；warning=可用但有疑点；error=不可用/无法核实 */
export type DiagnosticSeverity = 'info' | 'warning' | 'error';

/** 冲突条目的输入形态：severity 由调用方按严格模式统一注入 */
type ConflictInput = Omit<RuntimeDiagnostic, 'severity'>;

/** 一条可解释诊断（code 供程序判定，message/hint 给人看；不含任何凭据） */
export interface RuntimeDiagnostic {
  code: string;
  severity: DiagnosticSeverity;
  message: string;
  hint?: string;
}

/** 宿主身份投影：只记录"宿主告诉了我们什么"，不据此推断调用方身份 */
export interface HostIdentity {
  /** 宿主注入的 DSH_HOME（原值，未归一） */
  dshHome: string | null;
  /** 宿主注入的 DSH_PROFILE（如 web） */
  profile: string | null;
  /** 宿主注入的 DSH_PROFILE_DIR（profile 目录绝对路径） */
  profileDir: string | null;
  /** 宿主注入的 DSH_SESSION_ID（启动该 MCP 进程的会话；**不是**每次调用的调用方） */
  sessionId: string | null;
  /** 宿主注入的 DSH_WEB_URL（已剥离 query，绝不带 token） */
  webUrl: string | null;
}

/** 启动事实的来源；显式测试/调用方覆盖不能冒充本进程实测。 */
export interface HostLaunchSource {
  executable: 'process.execPath' | 'option:launch.executable' | 'runtimeContext.launch';
  runtime: 'process.versions.electron' | 'option:launch.electron' | 'runtimeContext.launch';
}

/**
 * 宿主启动合同（OB2.3 方案 A）：用 `process.execPath` + `ELECTRON_RUN_AS_NODE=1`
 * 拉起子进程。依据（OB1b 实测）：
 *   - Electron 桌面宿主的 `process.execPath` 是 `DSH Desktop.exe`，不是普通 node；
 *   - 该二进制带 `ELECTRON_RUN_AS_NODE=1` 即完整 Node（实测 v24.17.0 / ABI 148），
 *     与宿主同生命周期、同 ABI，且不依赖系统 PATH 上的 `node`；
 *   - 缺 `ELECTRON_RUN_AS_NODE` 时它会走 Electron 应用启动逻辑、**静默 exit 0**
 *     （cross-spawn 的 verifyENOENT 只判 status===1，因此被当成正常退出）——
 *     这是唯一会让插件误判成功的失败形态，故本字段必须显式落地到 patch/注册条目里。
 */
export interface HostLaunchContract {
  /** 'electron-node' = 需要 ELECTRON_RUN_AS_NODE=1 的 Electron 二进制；'node' = 普通 Node */
  runtime: 'electron-node' | 'node';
  /** 可执行文件绝对路径 */
  executable: string;
  /** 必须显式传给子进程的环境（只含非敏感定位值） */
  env: Record<string, string>;
  /** 可选以兼容既有手工构造合同；缺省时消费者只能报 runtimeContext.launch。 */
  source?: HostLaunchSource;
  /** 为什么这样选（诊断原文） */
  reason: string;
  /** 需要用户/维护者知道的风险（如"注册条目已把解释器钉死为当前路径"） */
  warnings: string[];
}

/** 运行上下文：MCP、CLI、诊断共用的一份事实 */
export interface RuntimeContext {
  harnessHome: ResolvedPath;
  profileDir: ResolvedPath;
  sessionsRoot: ResolvedPath;
  harnessLog: ResolvedPath;
  auditRoot: ResolvedPath;
  /** 宿主 profile 的 patch 层文件（`<profileDir>/cordis.patch.yml`） */
  patchFile: ResolvedPath;
  host: HostIdentity;
  /** 全部诊断（info/warning/error 混排，按产生顺序） */
  diagnostics: RuntimeDiagnostic[];
  /** 冲突子集（默认 warning、严格模式 error；并列两个值） */
  conflicts: RuntimeDiagnostic[];
  /** 是否启用严格模式（SWARMOPS_RUNTIME_STRICT=1） */
  strict: boolean;
  /** 宿主启动合同（拉起 CLI / MCP 子进程用） */
  launch: HostLaunchContract;
}

/** 解析选项：显式选项优先于一切环境变量（优先级 1） */
export interface RuntimeOptions {
  harnessHome?: string;
  profileDir?: string;
  sessionsRoot?: string;
  harnessLogPath?: string;
  auditDir?: string;
  /** 环境变量快照（测试注入；默认 process.env） */
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  /** 启动合同覆盖（测试注入；默认按当前进程推断） */
  launch?: { executable?: string; electron?: boolean };
}

/** 严格模式开关：冲突从"显性记录"升级为"启动拒绝" */
export const RUNTIME_STRICT_ENV = 'SWARMOPS_RUNTIME_STRICT';

/** 审计根默认位置（SwarmOps 自有产物，刻意不跟随宿主） */
const DEFAULT_AUDIT_TAIL = ['swarmops', 'audit'] as const;

/** 默认布局（优先级 5；Windows 桌面 DSH 实测布局，跨平台仅作兜底） */
const DEFAULT_HARNESS_TAIL = ['dsh-desktop', 'harness'] as const;

/** 默认 profile 名（DSH_PROFILE 缺失时的兜底，OB1 实测本机为 web） */
const DEFAULT_PROFILE_NAME = 'web';

/** ============ 小工具 ============ */

/** 取非空环境变量（空串等价于未设置——空串传下去只会造出诡异相对路径） */
function envValue(env: RuntimeOptions['env'], key: string): string | undefined {
  const value = env?.[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/**
 * 比较/缓存键专用归一，绝不替换调用方的真实路径，也不访问文件系统。
 * Windows 保留既有口径；非 Windows 大小写敏感，反斜杠是合法文件名字符。
 * POSIX 根的尾分隔符不能裁成空串；不擅自 realpath 或合并 ./..（可能涉及符号链接）。
 */
export function normalizeRuntimePath(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return value.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
  return value.replace(/\/+$/, '') || (value.startsWith('/') ? '/' : '');
}

export function sameRuntimePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return normalizeRuntimePath(a, platform) === normalizeRuntimePath(b, platform);
}

/** 判断 child 是否等于 parent 或位于 parent 之下；要求目录分隔边界，不能误认同名前缀。 */
export function isUnderRuntimePath(child: string, parent: string, platform: NodeJS.Platform = process.platform): boolean {
  const c = normalizeRuntimePath(child, platform);
  const p = normalizeRuntimePath(parent, platform);
  if (p === '') return false;
  const separator = platform === 'win32' ? '\\' : '/';
  return c === p || c.startsWith(p.endsWith(separator) ? p : `${p}${separator}`);
}

/** 显式 APPDATA 优先；否则按本平台常规 appData 目录兜底（不代表宿主布局已经实测）。 */
export function defaultAppDataDir(
  env: RuntimeOptions['env'] = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const explicit = envValue(env, 'APPDATA');
  if (explicit !== undefined) return explicit;
  if (platform === 'win32') return win32.join(home, 'AppData', 'Roaming');
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support');
  return envValue(env, 'XDG_CONFIG_HOME') ?? posix.join(home, '.config');
}

/** Desktop startup log location; never read or expose its credentials here. */
export function defaultHarnessLogPath(
  harnessHome: string,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  // Verified on macOS Desktop 0.12.1: electron-log uses Library/Logs/DSH Desktop.
  if (platform === 'darwin') return posix.join(home, 'Library', 'Logs', 'DSH Desktop', 'harness.log');
  const paths = platform === 'win32' ? win32 : posix;
  return paths.join(paths.dirname(harnessHome), 'logs', 'harness.log');
}

/**
 * 剥离 URL 里的 query/hash（`DSH_WEB_URL` 当前形态不带 token，但凭据纪律要求按"可能带"处理）。
 * 解析失败时整条丢弃，绝不回显原文——宁可少一个诊断字段，不可泄一次凭据。
 */
export function redactUrl(value: string | undefined): string | null {
  if (value === undefined || value.trim() === '') return null;
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}

/** 解析一条路径并标注来源与是否存在 */
function resolved(path: string, source: PathSource): ResolvedPath {
  const absolute = resolve(path);
  let exists = false;
  try {
    exists = existsSync(absolute);
  } catch {
    exists = false;
  }
  return { path: absolute, source, exists };
}

/** ============ 启动合同 ============ */

/** 子进程必须收到的非敏感定位值（宿主会 scrub 掉所有 DSH_*，见 OB1 §3.4） */
export const PROPAGATED_HOST_ENV_KEYS = ['DSH_HOME', 'DSH_PROFILE', 'DSH_PROFILE_DIR'] as const;

/**
 * 额外传入的宿主锚点（OB3.2）：`DSH_SESSION_ID` 是**启动本 MCP 进程的那个会话**。
 *
 * 它**只**用于"主会话锚点"，且必须与 `session/list` 交叉校验（id 存在 + cwd 一致）后才可信；
 * 明确**不**当作"每次工具调用的调用方身份"——一个 MCP 进程服务所有工作区（OB1 §4.2 前提 2）。
 *
 * 与 {@link PROPAGATED_HOST_ENV_KEYS} 分开的原因：注册条目（`swarmops register --write`）写的是
 * 一个**长期配置**，而会话 id 每个会话都不同；把它写进注册条目会让下个会话锚到上一次的 id。
 * 故它只出现在 bundle patch（宿主每次启动时求值），不进 register 生成的条目。
 */
export const HOST_ANCHOR_ENV_KEYS = ['DSH_SESSION_ID'] as const;

/**
 * 推断宿主启动合同（OB2.3 方案 A）。
 *
 * 判定规则（依据 OB1b §Q1.2/Q1.3，不是猜）：
 *   - `process.versions.electron !== undefined` ⇒ 当前进程就是 Electron 二进制以 Node 模式运行，
 *     其 `process.execPath` 即 `DSH Desktop.exe`（Windows/Linux）——**必须**带
 *     `ELECTRON_RUN_AS_NODE=1` 才能再拉起 Node 语义的子进程；
 *   - 否则是普通 Node：`process.execPath` 就是 node 可执行文件，不需要该变量
 *     （带了也无害，但会把"这是宿主运行时"这个事实说错，故不写）。
 *
 * 不采用裸 `command: node`：OB1/OB1b 实测它走的是**系统 PATH**，干净机器上没有 node，
 * 而 `failOnStartupError` 默认 false ⇒ 宿主照常启动、工具静默缺失。
 */
export function resolveHostLaunchContract(options: RuntimeOptions = {}): HostLaunchContract {
  const env = options.env ?? process.env;
  const executable = options.launch?.executable ?? process.execPath;
  const electron = options.launch?.electron
    ?? (process.versions as { electron?: string }).electron !== undefined;
  const source: HostLaunchSource = {
    executable: options.launch?.executable === undefined ? 'process.execPath' : 'option:launch.executable',
    runtime: options.launch?.electron === undefined ? 'process.versions.electron' : 'option:launch.electron',
  };
  const extra: Record<string, string> = {};
  for (const key of PROPAGATED_HOST_ENV_KEYS) {
    const value = envValue(env, key);
    if (value !== undefined) extra[key] = value;
  }

  if (electron) {
    return {
      runtime: 'electron-node',
      executable,
      env: { ELECTRON_RUN_AS_NODE: '1', ...extra },
      source,
      reason:
        '当前进程运行在 Electron 二进制上（process.versions.electron 有值），'
        + 'process.execPath 即宿主可执行文件；带 ELECTRON_RUN_AS_NODE=1 才是 Node 模式',
      warnings: [],
    };
  }

  return {
    runtime: 'node',
    executable,
    env: { ...extra },
    source,
    reason: '当前进程是普通 Node（process.versions.electron 无值），process.execPath 即可执行文件',
    warnings: [
      '当前不是 Electron 运行时：注册条目会把解释器钉死为 process.execPath 的绝对路径；'
      + '换机器或重装 Node 后该路径可能失效，届时重新执行 swarmops register 即可。'
      + '插件安装形态（bundle patch）不受此影响——它在宿主进程内取 process.execPath。',
    ],
  };
}

/** ============ 主解析 ============ */

/**
 * 解析运行上下文。纯函数（除 `existsSync` 探测）：同一份 env/options 必得同一结果。
 *
 * 逐路径优先级见文件头；冲突检测见 §8。
 */
export function resolveRuntimeContext(options: RuntimeOptions = {}): RuntimeContext {
  const env = options.env ?? process.env;
  const strict = envValue(env, RUNTIME_STRICT_ENV) === '1';
  const diagnostics: RuntimeDiagnostic[] = [];
  const conflicts: RuntimeDiagnostic[] = [];
  const addConflict = (diagnostic: ConflictInput): void => {
    // 冲突默认 warning（显性记录、不静默），严格模式升级为 error（启动拒绝）。
    const severity: DiagnosticSeverity = strict ? 'error' : 'warning';
    conflicts.push({ ...diagnostic, severity });
    diagnostics.push({ ...diagnostic, severity });
  };

  const dshHomeEnv = envValue(env, 'DSH_HOME');
  const dshProfile = envValue(env, 'DSH_PROFILE');
  const dshProfileDir = envValue(env, 'DSH_PROFILE_DIR');
  const appData = defaultAppDataDir(env);
  const defaultHarness = join(appData, ...DEFAULT_HARNESS_TAIL);

  // ---- 1) harness 根：option > SWARMOPS_HARNESS_HOME > DSH_HOME > 默认布局 ----
  let harnessHome: ResolvedPath;
  if (options.harnessHome !== undefined && options.harnessHome !== '') {
    harnessHome = resolved(options.harnessHome, 'option');
  } else {
    const override = envValue(env, 'SWARMOPS_HARNESS_HOME');
    if (override !== undefined) harnessHome = resolved(override, 'env:SWARMOPS_HARNESS_HOME');
    else if (dshHomeEnv !== undefined) harnessHome = resolved(dshHomeEnv, 'env:DSH_HOME');
    else harnessHome = resolved(defaultHarness, 'default-layout');
  }

  if (harnessHome.source === 'default-layout') {
    diagnostics.push({
      code: 'HOST_ROOT_FROM_DEFAULT_LAYOUT',
      severity: 'warning',
      message:
        `未收到宿主注入的 DSH_HOME，按默认布局推导 harness 根：${harnessHome.path}`
        + `${harnessHome.exists ? '' : '（该目录不存在）'}`,
      hint:
        '默认布局只在"无明确上下文"时使用。若宿主已提供 DSH_HOME 却走到这里，'
        + '说明 patch 的 env 没有把它传进来（宿主会 scrub 所有 DSH_* 变量）。',
    });
  } else {
    diagnostics.push({
      code: 'HOST_ROOT_RESOLVED',
      severity: 'info',
      message: `harness 根来自 ${harnessHome.source}：${harnessHome.path}`,
    });
  }

  // ---- 2) profile 目录：option > SWARMOPS_PROFILE_DIR > DSH_PROFILE_DIR
  //        > <harness>/profiles/<DSH_PROFILE ?? web> ----
  let profileDir: ResolvedPath;
  if (options.profileDir !== undefined && options.profileDir !== '') {
    profileDir = resolved(options.profileDir, 'option');
  } else {
    const override = envValue(env, 'SWARMOPS_PROFILE_DIR');
    if (override !== undefined) profileDir = resolved(override, 'env:SWARMOPS_PROFILE_DIR');
    else if (dshProfileDir !== undefined) profileDir = resolved(dshProfileDir, 'env:DSH_PROFILE_DIR');
    else if (dshProfile !== undefined) profileDir = resolved(join(harnessHome.path, 'profiles', dshProfile), 'env:DSH_PROFILE');
    else profileDir = resolved(join(harnessHome.path, 'profiles', DEFAULT_PROFILE_NAME), 'default-layout');
  }

  // ---- 3) sessions 根：option > SWARMOPS_SESSIONS_ROOT > <harness>/sessions ----
  let sessionsRoot: ResolvedPath;
  if (options.sessionsRoot !== undefined && options.sessionsRoot !== '') {
    sessionsRoot = resolved(options.sessionsRoot, 'option');
  } else {
    const override = envValue(env, 'SWARMOPS_SESSIONS_ROOT');
    sessionsRoot = override !== undefined
      ? resolved(override, 'env:SWARMOPS_SESSIONS_ROOT')
      : resolved(join(harnessHome.path, 'sessions'), 'derived:harness');
  }

  // ---- 4) harness.log：option > SWARMOPS_HARNESS_LOG > Desktop platform log location ----
  // Windows uses sibling logs; macOS Desktop uses ~/Library/Logs/DSH Desktop (real-host observed).
  let harnessLog: ResolvedPath;
  if (options.harnessLogPath !== undefined && options.harnessLogPath !== '') {
    harnessLog = resolved(options.harnessLogPath, 'option');
  } else {
    const override = envValue(env, 'SWARMOPS_HARNESS_LOG');
    harnessLog = override !== undefined
      ? resolved(override, 'env:SWARMOPS_HARNESS_LOG')
      : resolved(defaultHarnessLogPath(harnessHome.path), process.platform === 'darwin' ? 'derived:platform-log' : 'derived:harness');
  }

  // ---- 5) 审计根：option > SWARMOPS_AUDIT_DIR > %APPDATA%/swarmops/audit（**不跟随宿主**）----
  let auditRoot: ResolvedPath;
  if (options.auditDir !== undefined && options.auditDir !== '') {
    auditRoot = resolved(options.auditDir, 'option');
  } else {
    const override = envValue(env, 'SWARMOPS_AUDIT_DIR');
    auditRoot = override !== undefined
      ? resolved(override, 'env:SWARMOPS_AUDIT_DIR')
      : resolved(join(appData, ...DEFAULT_AUDIT_TAIL), 'default-layout');
  }

  // ---- 6) 宿主 profile 的 patch 层（register 的写入目标；不再硬编码 profiles/web）----
  const patchFile = resolved(join(profileDir.path, 'cordis.patch.yml'), 'derived:profile');

  // ---- 7) 宿主身份（只记录宿主明确给了什么；不做启发式推断）----
  const host: HostIdentity = {
    dshHome: dshHomeEnv ?? null,
    profile: dshProfile ?? null,
    profileDir: dshProfileDir ?? null,
    sessionId: envValue(env, 'DSH_SESSION_ID') ?? null,
    webUrl: redactUrl(envValue(env, 'DSH_WEB_URL')),
  };

  // ---- 8) 冲突检测（并列两个值，不静默选边）----
  const harnessOverride = envValue(env, 'SWARMOPS_HARNESS_HOME');
  if (harnessOverride !== undefined && dshHomeEnv !== undefined && !sameRuntimePath(harnessOverride, dshHomeEnv)) {
    addConflict({
      code: 'HARNESS_ROOT_CONFLICT',
      message:
        `harness 根存在两个来源且不一致：SWARMOPS_HARNESS_HOME=${harnessOverride}；DSH_HOME=${dshHomeEnv}。`
        + `当前生效：${harnessOverride}（显式覆盖优先）。`,
      hint:
        '两个值指向不同宿主时，日志/sessions/workspace store 会串宿主。'
        + `确认只用其中一个，或设 ${RUNTIME_STRICT_ENV}=1 让冲突直接拒绝启动。`,
    });
  }

  const profileOverride = envValue(env, 'SWARMOPS_PROFILE_DIR');
  if (profileOverride !== undefined && dshProfileDir !== undefined && !sameRuntimePath(profileOverride, dshProfileDir)) {
    addConflict({
      code: 'PROFILE_DIR_CONFLICT',
      message:
        `profile 目录存在两个来源且不一致：SWARMOPS_PROFILE_DIR=${profileOverride}；DSH_PROFILE_DIR=${dshProfileDir}。`
        + `当前生效：${profileOverride}（显式覆盖优先）。`,
    });
  }

  const sessionsOverride = envValue(env, 'SWARMOPS_SESSIONS_ROOT');
  if (sessionsOverride !== undefined && dshHomeEnv !== undefined) {
    const derived = join(dshHomeEnv, 'sessions');
    if (!sameRuntimePath(sessionsOverride, derived)) {
      addConflict({
        code: 'SESSIONS_ROOT_CONFLICT',
        message:
          `sessions 根与宿主不一致：SWARMOPS_SESSIONS_ROOT=${sessionsOverride}；`
          + `DSH_HOME 推导值=${derived}。当前生效：${sessionsOverride}。`,
        hint: '看守与正文回取会读另一个宿主的会话日志；确认这是有意覆盖（测试/迁移）。',
      });
    }
  }

  const logOverride = envValue(env, 'SWARMOPS_HARNESS_LOG');
  if (logOverride !== undefined && dshHomeEnv !== undefined) {
    const derived = defaultHarnessLogPath(dshHomeEnv);
    if (!sameRuntimePath(logOverride, derived)) {
      addConflict({
        code: 'HARNESS_LOG_CONFLICT',
        message:
          `harness.log 与宿主不一致：SWARMOPS_HARNESS_LOG=${logOverride}；`
          + `宿主平台默认日志=${derived}。当前生效：${logOverride}。`,
        hint: '日志是端口/token 的唯一来源；指向别的宿主会连到错误的 HTTP 端点。',
      });
    }
  }

  // profile 目录名与 DSH_PROFILE 不一致：不是错误，但会让"读的是哪个 profile"变得不可核。
  if (dshProfileDir !== undefined && dshProfile !== undefined && !sameRuntimePath(basename(dshProfileDir), dshProfile)) {
    addConflict({
      code: 'PROFILE_NAME_MISMATCH',
      message:
        `DSH_PROFILE=${dshProfile} 与 DSH_PROFILE_DIR 的末级目录名（${basename(dshProfileDir)}）不一致。`,
      hint: '两者由宿主同时注入时本应一致；不一致说明环境被手工改动过，按实际路径诊断。',
    });
  }

  // profile 不在 harness 之下：同样只记录，不擅自改路径。
  if (!isUnderRuntimePath(profileDir.path, harnessHome.path)) {
    addConflict({
      code: 'PROFILE_OUTSIDE_HARNESS',
      message: `profile 目录不在 harness 根之下：profile=${profileDir.path}；harness=${harnessHome.path}。`,
      hint: '若两者属于同一宿主可忽略；否则 profile 桥接（desktop-storage.json）会读错实例。',
    });
  }

  // 关键输入缺失：属于"无法核实"，不是"没有"。
  if (!harnessHome.exists) {
    diagnostics.push({
      code: 'HARNESS_ROOT_MISSING',
      severity: 'error',
      message: `harness 根不存在：${harnessHome.path}（来源 ${harnessHome.source}）。`,
      hint: '确认 DSH 已安装并至少启动过一次；本工具不会创建宿主数据目录。',
    });
  }
  if (!harnessLog.exists) {
    diagnostics.push({
      code: 'HARNESS_LOG_MISSING',
      severity: 'error',
      message: `宿主日志不存在：${harnessLog.path}（来源 ${harnessLog.source}）。`,
      hint:
        '端口与 token 只能从该日志的 `dsh web:` 行解析；缺失时 RPC 类工具不可用。'
        + '不要用 %APPDATA% 下的另一个日志兜底——那可能是另一个宿主。',
    });
  }
  if (!sessionsRoot.exists) {
    diagnostics.push({
      code: 'SESSIONS_ROOT_MISSING',
      severity: 'warning',
      message: `sessions 根不存在：${sessionsRoot.path}。`,
      hint: '看守/正文回取需要它；宿主首次运行后才会生成。',
    });
  }
  if (!profileDir.exists) {
    diagnostics.push({
      code: 'PROFILE_DIR_MISSING',
      severity: 'warning',
      message: `profile 目录不存在：${profileDir.path}。`,
      hint: 'GUI 排序表桥接（desktop-storage.json）与 register 写入都依赖它。',
    });
  }

  const launch = resolveHostLaunchContract({ ...options, env });

  return {
    harnessHome,
    profileDir,
    sessionsRoot,
    harnessLog,
    auditRoot,
    patchFile,
    host,
    diagnostics,
    conflicts,
    strict,
    launch,
  };
}

/** ============ 对外投影（诊断 / doctor / launcher 共用） ============ */

/** 凭据安全的上下文投影：可直接打印或作为工具结果返回 */
export function describeRuntimeContext(ctx: RuntimeContext): Record<string, unknown> {
  const path = (value: ResolvedPath): Record<string, unknown> => ({
    path: value.path,
    source: value.source,
    exists: value.exists,
  });
  return {
    schema: 'swarmops.runtime/1',
    strict: ctx.strict,
    paths: {
      harnessHome: path(ctx.harnessHome),
      profileDir: path(ctx.profileDir),
      sessionsRoot: path(ctx.sessionsRoot),
      harnessLog: path(ctx.harnessLog),
      auditRoot: path(ctx.auditRoot),
      patchFile: path(ctx.patchFile),
    },
    host: {
      // 只报"宿主有没有告诉我们"，不据此推断调用方身份（OB1 §4.2 前提 2）。
      dshHome: ctx.host.dshHome,
      profile: ctx.host.profile,
      profileDir: ctx.host.profileDir,
      sessionId: ctx.host.sessionId,
      webUrl: ctx.host.webUrl,
    },
    launch: {
      runtime: ctx.launch.runtime,
      executable: ctx.launch.executable,
      envKeys: Object.keys(ctx.launch.env).sort(),
      reason: ctx.launch.reason,
      warnings: ctx.launch.warnings,
    },
    conflicts: ctx.conflicts,
    diagnostics: ctx.diagnostics,
  };
}

/** 严格模式下的启动闸门错误 */
export class RuntimeContractError extends Error {
  readonly codes: string[];
  constructor(message: string, codes: string[]) {
    super(message);
    this.name = 'RuntimeContractError';
    this.codes = codes;
  }
}

/**
 * 启动闸门：仅在严格模式且存在 error 级诊断时抛错。
 * 默认模式**不抛**——宿主 `failOnStartupError` 默认 false，抛错只会让工具静默消失；
 * 显性记录 + doctor 可查比"静默死掉"更有用（这是对 OB1 §1.3 的有意取舍，见文件头）。
 */
export function assertRuntimeUsable(ctx: RuntimeContext): void {
  if (!ctx.strict) return;
  const fatal = ctx.diagnostics.filter((item) => item.severity === 'error');
  if (fatal.length === 0) return;
  throw new RuntimeContractError(
    `运行环境冲突（${RUNTIME_STRICT_ENV}=1 严格模式）：${fatal.map((item) => `[${item.code}] ${item.message}`).join('；')}`,
    fatal.map((item) => item.code),
  );
}

/** 诊断的紧凑单行形态（写 stderr 用；一行一条，便于日志桥 grep） */
export function formatDiagnosticLine(diagnostic: RuntimeDiagnostic): string {
  return `[swarmops] runtime ${diagnostic.severity} ${diagnostic.code} ${diagnostic.message}`;
}

/** ============ 启动器合同（OB2.3 / OB2.4） ============ */

/**
 * 启动器载荷：把"怎么跑本包自己的 CLI"写成可传递的事实，供总调度交给独立 watcher。
 *
 * 依据 V2 §4.2：可执行文件、CLI 文件、必要非敏感环境、参数边界四样，由**插件**给出，
 * 不让模型猜安装路径。字段全部来自本进程实测值（`process.execPath` / `import.meta.url`），
 * 不接受外部输入。
 */
export interface LauncherPayload {
  schema: 'swarmops.launcher/1';
  runtime: 'electron-node' | 'node';
  /** 可执行文件绝对路径 */
  executable: string;
  /** 必须带的环境（ELECTRON_RUN_AS_NODE + 宿主定位值） */
  env: Record<string, string>;
  /** 包内 CLI 入口绝对路径 */
  cliJs: string;
  /** 包版本 */
  version: string;
  /** 命令文本的目标 shell；不能把 Windows 文本交给 cmd 或 POSIX shell */
  shell: 'powershell' | 'posix-sh';
  shellRequirement: string;
  /** 结构化 argv（不含 executable，供无 shell 的消费者直接使用） */
  argv: string[];
  /** watch 命令前缀；PowerShell 通过管道等待 native 进程，参数追加在前缀之后。 */
  watchPrefix: string;
  /** 正式后台命令结尾；PowerShell 保留 native 退出码并退出该专用作业 shell。 */
  watchSuffix: string;
  /** 为什么这样选 */
  reason: string;
  warnings: string[];
}

/** 始终使用字面量引用；不把反斜杠当成 PowerShell 转义，不展开 $ / 子表达式。 */
export function quoteArgForShell(
  value: string,
  shell: LauncherPayload['shell'] = process.platform === 'win32' ? 'powershell' : 'posix-sh',
): string {
  if (value.includes('\0')) throw new TypeError('launcher 参数不能含 NUL');
  return shell === 'powershell'
    ? `'${value.replace(/'/g, "''")}'`
    : `'${value.replace(/'/g, "'\"'\"'")}'`;
}

/**
 * 构造启动器载荷。
 * @param cliJs 包内 CLI 绝对路径（默认按当前模块位置推导：`<pkg>/dist/core/runtime.js` → `<pkg>/dist/cli.js`）
 */
export function buildLauncherPayload(
  ctx: RuntimeContext,
  cliJs: string,
  version: string,
  shell: LauncherPayload['shell'] = process.platform === 'win32' ? 'powershell' : 'posix-sh',
): LauncherPayload {
  const quote = (value: string) => quoteArgForShell(value, shell);
  const envEntries = Object.entries(ctx.launch.env);
  for (const [key] of envEntries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new TypeError('launcher 环境键非法');
  }
  const argv = [cliJs, 'watch'];
  // PowerShell 7.3+ Standard 保留传给 native executable 的空串和内嵌双引号。
  // 旧 PowerShell 的 legacy native argv 会吞引号；必须显式拒绝，不承诺 cmd 兼容。
  const prefix = shell === 'powershell'
    ? [
      `if ($PSVersionTable.PSVersion -lt [version]'7.3') { throw 'launcher requires PowerShell 7.3+' };`,
      `$PSNativeCommandArgumentPassing = 'Standard';`,
      ...envEntries.map(([key, value]) => `$env:${key} = ${quote(value)};`),
    ].join(' ')
    : ['env', ...envEntries.map(([key, value]) => quote(`${key}=${value}`))].join(' ');
  const parts = [ctx.launch.executable, ...argv].map(quote);
  // GUI-subsystem Electron binaries may outlive a bare PowerShell native call.
  // A pipeline waits for process/output completion. Keep the prefix non-exiting
  // for inspection/interactive callers; the full background command adds suffix.
  const watchPrefix = shell === 'powershell'
    ? `${prefix} & { $PSNativeCommandUseErrorActionPreference = $false; $global:LASTEXITCODE = 1; & ${quote(ctx.launch.executable)} @args | Out-Host } ${argv.map(quote).join(' ')}`
    : `${prefix} ${parts.join(' ')}`;
  const watchSuffix = shell === 'powershell' ? '; exit $LASTEXITCODE' : '';
  return {
    schema: 'swarmops.launcher/1',
    runtime: ctx.launch.runtime,
    executable: ctx.launch.executable,
    env: ctx.launch.env,
    cliJs,
    version,
    shell,
    shellRequirement: shell === 'powershell' ? 'PowerShell >= 7.3（Standard native argv；非 cmd/Windows PowerShell 5.1）' : 'POSIX sh（非 PowerShell）',
    argv,
    watchPrefix,
    watchSuffix,
    reason: ctx.launch.reason,
    warnings: ctx.launch.warnings,
  };
}

/** ============ worker Node 执行合同（不绑定 watcher CLI） ============ */

/**
 * 可复用的 Node 调用 spec；只描述运行方式，不证明未来 worker 权限或第三方依赖可达。
 * env 是需显式设置的安全定位值增量，不是整个进程环境，也不是凭据隔离沙箱。
 */
export interface WorkerRuntimePayload {
  schema: 'swarmops.worker-runtime/1';
  runtime: HostLaunchContract['runtime'];
  executable: string;
  env: Record<string, string>;
  /** 不含 executable；可追加脚本路径或 --eval 等 Node 参数，不含 CLI/watch。 */
  argvPrefix: string[];
  commandPrefix: string;
  /** PowerShell 专用作业 shell 的退出码结尾；交互 shell 不应直接粘贴此结尾。 */
  commandSuffix: string;
  shell: LauncherPayload['shell'];
  shellRequirement: string;
  source: HostLaunchSource;
  /** 完整、只读的标准库示例，可直接复制到指定 shell 执行。 */
  example: { argv: string[]; command: string };
  reason: string;
  warnings: string[];
}

/**
 * 在 prefix 与 suffix 之间放入逐项字面量引用的 Node argv；不要把源码当 shell 文本拼接。
 * 无 shell 的消费者直接 spawn(payload.executable, [...payload.argvPrefix, ...argv], { env })。
 */
export function buildWorkerRuntimeCommand(payload: WorkerRuntimePayload, argv: readonly string[]): string {
  return [payload.commandPrefix, ...argv.map(value => quoteArgForShell(value, payload.shell))].join(' ')
    + payload.commandSuffix;
}

/**
 * 在 launcher 的同一宿主合同上给普通 worker 提供完整 Node 入口：不用 PATH node/python3，
 * 不安装包、不编译，也不把 watcher 的 CLI/watch argv 混进通用脚本执行。
 * 默认 ctx.launch 来自本 MCP 进程的 process.execPath；不是对另一 DSH 进程的独立核验。
 * options.launch 覆盖及手工 ctx 均明确标来源，不能借此声称实际宿主/依赖已验证。
 */
export function buildWorkerRuntimePayload(
  ctx: RuntimeContext,
  shell: LauncherPayload['shell'] = process.platform === 'win32' ? 'powershell' : 'posix-sh',
): WorkerRuntimePayload {
  const launch = ctx.launch;
  // 拒绝相对命令，避免无意间重新借用 PATH。允许另一平台路径用于纯合同测试。
  if (!win32.isAbsolute(launch.executable) && !posix.isAbsolute(launch.executable)) {
    throw new TypeError('worker runtime 可执行文件必须是绝对路径，不能借用 PATH');
  }
  const quote = (value: string) => quoteArgForShell(value, shell);
  const env: Record<string, string> = {};
  // 不信任可变的 ctx.launch.env 全量内容；白名单之外即使来自调用方也不序列化。
  // 特别不转发 DSH_SESSION_ID：MCP 启动会话 ID 不等于稍后真正 worker 的会话 ID。
  if (launch.runtime === 'electron-node') env.ELECTRON_RUN_AS_NODE = '1';
  for (const key of PROPAGATED_HOST_ENV_KEYS) {
    const value = envValue(launch.env, key);
    if (value !== undefined) env[key] = value;
  }
  const envEntries = Object.entries(env);
  const prefix = shell === 'powershell'
    ? [
      `if ($PSVersionTable.PSVersion -lt [version]'7.3') { throw 'worker runtime requires PowerShell 7.3+' };`,
      `$PSNativeCommandArgumentPassing = 'Standard';`,
      ...envEntries.map(([key, value]) => `$env:${key} = ${quote(value)};`),
    ].join(' ')
    : ['env', ...envEntries.map(([key, value]) => quote(`${key}=${value}`))].join(' ');
  // 沿用正式 watcher 已有的 GUI-subsystem 等待、Standard argv 与精确退出码修复。
  const commandPrefix = shell === 'powershell'
    ? `${prefix} & { $PSNativeCommandUseErrorActionPreference = $false; $global:LASTEXITCODE = 1; & ${quote(launch.executable)} @args | Out-Host }`
    : `${prefix} ${quote(launch.executable)}`;
  const exampleArgv = [
    '--input-type=commonjs', '--eval',
    "const fs = require('node:fs'); const path = require('node:path'); console.log(JSON.stringify({ cwd: path.resolve('.'), entries: fs.readdirSync('.').length, at: new Date().toISOString() }));",
  ];
  const payload: WorkerRuntimePayload = {
    schema: 'swarmops.worker-runtime/1',
    runtime: launch.runtime,
    executable: launch.executable,
    env,
    argvPrefix: [],
    commandPrefix,
    commandSuffix: shell === 'powershell' ? '; exit $LASTEXITCODE' : '',
    shell,
    shellRequirement: shell === 'powershell'
      ? 'PowerShell >= 7.3（Standard native argv；非 cmd/Windows PowerShell 5.1；使用专用作业 shell）'
      : 'POSIX sh（非 PowerShell）',
    source: launch.source === undefined
      ? { executable: 'runtimeContext.launch', runtime: 'runtimeContext.launch' }
      : { ...launch.source },
    example: { argv: exampleArgv, command: '' },
    reason: '复用 runtimeContext.launch 的绝对解释器与 Node 模式，供简单任务直接执行 Node 标准库；不走 watcher CLI 或 PATH 解释器。',
    warnings: [
      ...launch.warnings,
      '本 spec 未执行探测：不证明另一 DSH 进程身份、worker 文件/沙箱权限或第三方包可达；标准库示例也须由实际 worker 执行后核验。',
      'env 只列安全定位值增量，不转发 token/凭据；消费者仍须遵循宿主环境 scrub 策略，不能把它当作全环境净化或程序执行限制。',
      '这是推荐运行入口，不是机械禁止 worker 使用其他任意程序的沙箱。',
    ],
  };
  payload.example.command = buildWorkerRuntimeCommand(payload, exampleArgv);
  return payload;
}

/** ============ MCP 注册条目文本（OB2.3） ============ */

/** YAML 单引号字符串转义（单引号内 '' 表示一个单引号） */
function yamlSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * 生成宿主 `cordis.patch.yml` 的 MCP 注册条目（`swarmops register` 与文档共用同一实现）。
 *
 * 与旧版的差别（OB2.3 方案 A）：
 *   - `command` 不再写裸 `node`（依赖系统 PATH，干净机器必然失败），
 *     改写 `launch.executable` 的绝对路径；
 *   - Electron 宿主额外写 `env.ELECTRON_RUN_AS_NODE: '1'`——缺它会静默 exit 0；
 *   - 非敏感定位值（DSH_HOME / DSH_PROFILE / DSH_PROFILE_DIR）按合同传回，
 *     因为宿主会 scrub 掉所有 DSH_*。
 *
 * 安全：不写 token/cookie；`env` 只含上述键；路径含换行直接拒绝（防 YAML 注入）。
 *
 * 确定性约束：宿主定位值**只从 `launch.env` 取**（`resolveHostLaunchContract()` 已经按合同
 * 收集好了），额外传 `host` 只用于覆盖。默认值刻意**不读 `process.env`**——
 * 否则同一组参数会因进程环境不同产出不同条目，测试无法复算，也会绕过调用方显式给定的合同。
 */
export function buildMcpEntryText(
  serverJsPath: string,
  version: string,
  launch: HostLaunchContract = resolveHostLaunchContract(),
  host: Partial<Pick<HostIdentity, 'dshHome' | 'profile' | 'profileDir'>> = {},
): string {
  for (const [label, value] of [
    ['server 路径', serverJsPath],
    ['可执行文件路径', launch.executable],
  ] as const) {
    if (/[\r\n]/.test(value)) throw new Error(`register：${label}不能含换行。`);
  }
  const envEntries: Array<[string, string]> = [];
  const electron = launch.env['ELECTRON_RUN_AS_NODE'];
  if (electron !== undefined) envEntries.push(['ELECTRON_RUN_AS_NODE', electron]);
  const hostValues: Record<(typeof PROPAGATED_HOST_ENV_KEYS)[number], string | null | undefined> = {
    DSH_HOME: host.dshHome ?? launch.env['DSH_HOME'],
    DSH_PROFILE: host.profile ?? launch.env['DSH_PROFILE'],
    DSH_PROFILE_DIR: host.profileDir ?? launch.env['DSH_PROFILE_DIR'],
  };
  for (const key of PROPAGATED_HOST_ENV_KEYS) {
    const value = hostValues[key];
    if (typeof value === 'string' && value.trim() !== '') envEntries.push([key, value]);
  }

  const lines = [
    `# swarmops v${version}（此条由 swarmops register 维护；升级后重启 DSH 以加载新 MCP server）`,
    `- id: mcp-swarmops`,
    `  name: '@deepseek-ai/dsh-mcp-client'`,
    `  config:`,
    `    transport: stdio`,
    `    serverName: swarmops`,
    `    command: ${yamlSingleQuoted(launch.executable)}`,
    `    args: [ ${yamlSingleQuoted(serverJsPath)} ]`,
  ];
  if (envEntries.length > 0) {
    lines.push('    env:');
    for (const [key, value] of envEntries) lines.push(`      ${key}: ${yamlSingleQuoted(value)}`);
  }
  return lines.join('\n');
}

/** ============ 重复注册检测（OB2.8） ============ */

/** 宿主 patch 文件里既有手写 `mcp-swarmops` 条目 = 与插件 bundle 条目重复注册 */
export interface LegacyRegistrationFinding {
  /** 是否在文件里出现 */
  present: boolean;
  /** 出现的行号（1 起） */
  lines: number[];
  /** 文件是否可读（不可读时 present=false，须由调用方区分"没有"与"无法核实"） */
  readable: boolean;
  /** 不可读原因（只含错误码/路径，不含文件内容） */
  unreadableReason: string | null;
}

/**
 * 只读扫描宿主 profile patch 文件，判断是否存在手写 `mcp-swarmops` 注册。
 *
 * 为什么这是"重复注册"的可靠判据：bundle patch 的行是**运行时插入**的，不会写回该文件；
 * 因此该文件里出现 `- id: mcp-swarmops` 只可能来自 `swarmops register --write` 或手工粘贴。
 *
 * 纪律（OB2.8）：**只读、只报告，绝不删除或改写**旧条目；由用户决定保留哪一种安装形态。
 */
export function detectLegacyRegistration(patchFilePath: string): LegacyRegistrationFinding {
  let text: string;
  try {
    text = readFileSync(patchFilePath, 'utf8');
  } catch (error: unknown) {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : 'UNKNOWN';
    return { present: false, lines: [], readable: false, unreadableReason: `${code}：${patchFilePath}` };
  }
  const lines: number[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (/^\s*-\s+id:\s*['"]?mcp-swarmops['"]?\s*(?:#.*)?$/.test(line)) lines.push(index + 1);
  });
  return { present: lines.length > 0, lines, readable: true, unreadableReason: null };
}
