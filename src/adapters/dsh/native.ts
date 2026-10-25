/**
 * SwarmOps · 原生依赖（`@mongodb-js/zstd`）的加载与诊断（OB2.7）
 *
 * 为什么单独一层：
 *   `@mongodb-js/zstd` 是 N-API 原生模块，`lib/index.js` 在**模块顶层**调用 `load()`
 *   （OB1.5 §5.3 实测：`node_modules/@mongodb-js/zstd/lib/index.js:5-20`），
 *   而本包的 `watch.ts` 原本在**顶层静态 import** 它。二者叠加的后果是：
 *   二进制缺失 / ABI 不匹配 / 构建未获批准时，**MCP server 在 import 阶段就崩**，
 *   而宿主 `failOnStartupError` 默认 false ⇒ 宿主照常启动、**十个工具静默消失**，
 *   日志里只有一条难以归因的 warn。这正是 OB1 §3.3 描述的失败形态。
 *
 * 本层的做法：
 *   1. **惰性加载**（动态 import）：让「能不能用原生解压」与「server 能不能起来」解耦。
 *      缺二进制时，`sessionList`/`sessionOpen`/`sessionPrompt` 等不依赖 zstd 的工具照常可用，
 *      只有看守/正文回取类工具报出**可读、可执行**的错误。
 *   2. **启动探针** `probeZstd()`：在 main() 里跑一次，把结论写 stderr（日志桥只桥 warn/error），
 *      并让 `swarmops doctor` 能离线复述同一条结论。
 *   3. **诊断口径**（OB2.7 的硬要求）：只说**逐包批准**这一条路，给出确切包名；
 *      绝不建议"全局允许脚本"，也不把"默认禁止构建"讲成"已通过"。
 *
 * 首发支持面（OB1.5 §5.3）：正常路径是 `prebuild-install --runtime napi` 命中预编译产物，
 * 用户**不需要**任何 C++ 工具链。只有回退到 `node-gyp rebuild` 时才需要，且那属于
 * "宿主逐包批准 + 用户自备工具链"的显式路径，本层只负责如实报出来。
 */

import { createRequire } from 'node:module';

/** 原生依赖的诊断结论 */
export interface NativeDependencyStatus {
  /** 包名（诊断与批准指引里逐字使用） */
  packageName: string;
  /** 能否加载并完成一次压缩往返（true 才代表可用） */
  available: boolean;
  /** 已加载二进制的绝对路径（不可用时为 null） */
  binaryPath: string | null;
  /** 二进制文件的修改时间（ISO 串；不可用时为 null）——用于识别"陈旧产物" */
  binaryMtime: string | null;
  /** 失败分类码（available=true 时为 null） */
  code: 'MODULE_NOT_FOUND' | 'ERR_DLOPEN_FAILED' | 'NODE_MODULE_VERSION_MISMATCH' | 'PROBE_FAILED' | null;
  /** 给人看的失败说明（不含凭据；只含包名/路径/错误码） */
  message: string | null;
  /** 可执行的下一步（逐包批准 / 重新安装），不含"关闭全部保护"这类建议 */
  nextSteps: string[];
}

/** 探测结果缓存：同一进程只跑一次（探针有真实 IO 与原生调用开销） */
let cachedStatus: NativeDependencyStatus | null = null;
/** 惰性加载的模块句柄（成功后才缓存；失败不缓存，允许重试） */
let loadedModule: typeof import('@mongodb-js/zstd') | null = null;

/** 原生依赖不可用时的错误类型（调用方可据此给出工具级可读错误，而不是笼统异常） */
export class NativeDependencyError extends Error {
  readonly status: NativeDependencyStatus;
  constructor(message: string, status: NativeDependencyStatus) {
    super(message);
    this.name = 'NativeDependencyError';
    this.status = status;
  }
}

const PACKAGE_NAME = '@mongodb-js/zstd';

/** 把任意加载/调用异常归类成有限几种码（不把上游堆栈带进工具结果） */
function classify(error: unknown): NativeDependencyStatus['code'] {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (/NODE_MODULE_VERSION|was compiled against a different Node\.js version|ERR_DLOPEN_FAILED/i.test(text)) {
    return 'NODE_MODULE_VERSION_MISMATCH';
  }
  if (/ERR_DLOPEN_FAILED/i.test(text)) return 'ERR_DLOPEN_FAILED';
  if (/Cannot find module|MODULE_NOT_FOUND/i.test(text)) return 'MODULE_NOT_FOUND';
  return 'PROBE_FAILED';
}

/** 失败码 → 可执行的下一步（措辞按 OB1.5 §6.3 的披露边界） */
function nextStepsFor(code: NativeDependencyStatus['code']): string[] {
  const common = [
    `在宿主的依赖批准界面里**只批准这一个包**：${PACKAGE_NAME}（宿主写入 profile 的 pnpm-workspace.yaml 的 allowBuilds 段）。`,
    '不要关闭全局安装脚本保护，也不要批量放开所有包——那会同时放开你不认识的包。',
  ];
  switch (code) {
    case 'MODULE_NOT_FOUND':
      return [
        `原生依赖 ${PACKAGE_NAME} 未安装（node_modules 里找不到它）。`,
        '在宿主里重装/修复该插件，或按 README 的源码安装步骤重装依赖；本包不会在运行期下载任何二进制。',
        ...common,
      ];
    case 'NODE_MODULE_VERSION_MISMATCH':
      return [
        `已安装的 ${PACKAGE_NAME} 二进制与当前 Node ABI 不匹配（宿主内置 Node 与系统 Node 的 ABI 不同，例如 ABI 148 与 127）。`,
        '按**运行本 server 的那个运行时**重装依赖；不要在同一份 node_modules 里混用两个运行时。',
        ...common,
      ];
    case 'ERR_DLOPEN_FAILED':
      return [
        `${PACKAGE_NAME} 的二进制存在但加载失败（架构/损坏/权限）。`,
        '确认是同一平台与架构（win32-x64 等）后重装该依赖。',
        ...common,
      ];
    default:
      return [
        `${PACKAGE_NAME} 能加载但自检失败（压缩往返未通过）。`,
        '记录该现象并重装依赖；若重复出现，按 SUPPORT.md 反馈，附版本与错误码（不要附凭据）。',
        ...common,
      ];
  }
}

/**
 * 探测原生依赖是否可用（含一次真实压缩往返）。
 *
 * 为什么做**压缩**往返而不是只看 require 成功：OB1.5 §5.3 的失败形态里，
 * 二进制能加载但符号不全是可能的；压缩是 watch 真正用到的那一半能力，
 * 解压能力由 `decompress` 提供，两者同源同二进制，压缩通过即可证明二进制与 ABI 就绪。
 */
export async function probeZstd(): Promise<NativeDependencyStatus> {
  if (cachedStatus !== null) return cachedStatus;

  let module: typeof import('@mongodb-js/zstd');
  try {
    module = await import('@mongodb-js/zstd');
  } catch (error: unknown) {
    const code = classify(error);
    cachedStatus = {
      packageName: PACKAGE_NAME,
      available: false,
      binaryPath: null,
      binaryMtime: null,
      code,
      message: `无法加载 ${PACKAGE_NAME}（${code}）`,
      nextSteps: nextStepsFor(code),
    };
    return cachedStatus;
  }

  const binaryPath = resolveBinaryPath();
  let binaryMtime: string | null = null;
  if (binaryPath !== null) {
    try {
      const { statSync } = await import('node:fs');
      binaryMtime = statSync(binaryPath).mtime.toISOString();
    } catch {
      binaryMtime = null;
    }
  }

  try {
    const probe = Buffer.from('swarmops-native-probe', 'utf8');
    const compressed = await module.compress(probe);
    const restored = await module.decompress(compressed);
    if (!Buffer.from(restored).equals(probe)) throw new Error('roundtrip mismatch');
  } catch (error: unknown) {
    const code = classify(error);
    cachedStatus = {
      packageName: PACKAGE_NAME,
      available: false,
      binaryPath,
      binaryMtime,
      code,
      message: `${PACKAGE_NAME} 已加载但压缩往返失败（${code}）`,
      nextSteps: nextStepsFor(code),
    };
    return cachedStatus;
  }

  loadedModule = module;
  cachedStatus = {
    packageName: PACKAGE_NAME,
    available: true,
    binaryPath,
    binaryMtime,
    code: null,
    message: null,
    nextSteps: [],
  };
  return cachedStatus;
}

/** 解析原生二进制路径（`build/Release/zstd.node`；找不到返回 null，不影响可用性判定） */
function resolveBinaryPath(): string | null {
  try {
    // createRequire 在 ESM 下可用；解析失败说明依赖根本没装。
    // 这里只做路径推导，不触发任何原生加载。
    const requireFromHere = createRequire(import.meta.url);
    const pkg = requireFromHere.resolve(`${PACKAGE_NAME}/package.json`);
    return pkg.replace(/package\.json$/, '') + 'build/Release/zstd.node';
  } catch {
    return null;
  }
}

/**
 * 取已就绪的 zstd 模块；未就绪时抛 `NativeDependencyError`（带可执行下一步）。
 * 调用点：`watch.ts` 的 `readEvents`（唯一需要解压的地方）。
 */
export async function requireZstd(): Promise<typeof import('@mongodb-js/zstd')> {
  if (loadedModule !== null) return loadedModule;
  const status = await probeZstd();
  if (!status.available) {
    throw new NativeDependencyError(
      `${status.message ?? `${PACKAGE_NAME} 不可用`}；看守与正文回取需要它，其余工具不受影响。`,
      status,
    );
  }
  // probeZstd 成功时已写 loadedModule；走到这里说明状态被外部重置，重新取一次。
  loadedModule = await import('@mongodb-js/zstd');
  return loadedModule;
}

/** 诊断用投影（凭据安全；`doctor` 与启动 stderr 共用） */
export function describeNativeStatus(status: NativeDependencyStatus): Record<string, unknown> {
  return {
    packageName: status.packageName,
    available: status.available,
    binaryPath: status.binaryPath,
    binaryMtime: status.binaryMtime,
    code: status.code,
    message: status.message,
    nextSteps: status.nextSteps,
  };
}
