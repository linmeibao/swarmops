/**
 * SwarmOps · 官方 @mongodb-js/zstd 7.0.0 N-API 9 包内资产的惰性加载。
 *
 * 仅发行 win32-x64 / darwin-x64；不依赖安装脚本、祖先 node_modules、系统库，
 * 不在运行时下载/编译，也不替换成只能解首帧的 Node 内置 zstd。
 * 官方 lib/index.js 原样复制为 index.cjs，仍由它加载 ../build/Release/zstd.node。
 * src 与 dist 的目录深度一致：从本模块向上三级定位项目根下的 vendor/zstd。
 * 缺失/损坏只影响看守与正文回取，不让 MCP server 在顶层 import 阶段崩溃。
 */

import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** 本包自己的最小公开接口：生成声明不要求使用者另装上游类型包。 */
export interface ZstdModule {
  compress(data: Buffer, compressionLevel?: number): Promise<Buffer>;
  decompress(data: Buffer): Promise<Buffer>;
}

/** 原生依赖的安全诊断结论；不把原始加载堆栈/任意错误正文放进工具结果。 */
export interface NativeDependencyStatus {
  packageName: string;
  /** 完成真实压缩往返及拼接多帧解压后才为 true。 */
  available: boolean;
  /** 已加载二进制的绝对路径（尚未成功加载二进制时为 null；自检失败仍保留路径）。 */
  binaryPath: string | null;
  binaryMtime: string | null;
  code: 'UNSUPPORTED_PLATFORM' | 'MODULE_NOT_FOUND' | 'ERR_DLOPEN_FAILED' | 'NODE_MODULE_VERSION_MISMATCH' | 'PROBE_FAILED' | null;
  message: string | null;
  nextSteps: string[];
}

let cachedStatus: NativeDependencyStatus | null = null;
let loadedModule: ZstdModule | null = null;
/** 保留原始异常作 cause 供内部排障；对外投影只包含有限分类，不回显任意错误正文。 */
let failureCause: unknown;

export class NativeDependencyError extends Error {
  readonly status: NativeDependencyStatus;
  constructor(message: string, status: NativeDependencyStatus, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'NativeDependencyError';
    this.status = status;
  }
}

const PACKAGE_NAME = '@mongodb-js/zstd';

/** 只从固定相对 URL 推导，不经过包解析/环境变量/工作目录或祖先依赖树。 */
function bundledPaths(): { wrapperPath: string; binaryPath: string } | null {
  if (process.arch !== 'x64' || (process.platform !== 'win32' && process.platform !== 'darwin')) return null;
  const root = new URL(`../../../vendor/zstd/${process.platform}-x64/`, import.meta.url);
  return {
    wrapperPath: fileURLToPath(new URL('lib/index.cjs', root)),
    binaryPath: fileURLToPath(new URL('build/Release/zstd.node', root)),
  };
}

function classify(error: unknown): NativeDependencyStatus['code'] {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : undefined;
  // 一般 dlopen 错误不等于 ABI 版本冲突：架构/损坏/权限必须保留独立分类。
  if (/NODE_MODULE_VERSION|was compiled against a different Node\.js version/i.test(text)) {
    return 'NODE_MODULE_VERSION_MISMATCH';
  }
  if (code === 'ERR_DLOPEN_FAILED' || /ERR_DLOPEN_FAILED/i.test(text)) return 'ERR_DLOPEN_FAILED';
  if (code === 'MODULE_NOT_FOUND' || code === 'ENOENT' || /Cannot find module|MODULE_NOT_FOUND/i.test(text)) {
    return 'MODULE_NOT_FOUND';
  }
  return 'PROBE_FAILED';
}

function nextStepsFor(code: NativeDependencyStatus['code']): string[] {
  switch (code) {
    case 'UNSUPPORTED_PLATFORM':
      return [`本插件的 ${PACKAGE_NAME} 包内资产仅支持 Windows x64 与 Intel Mac x64；请使用受支持的平台或等待对应发行版。`];
    case 'MODULE_NOT_FOUND':
      return [`${PACKAGE_NAME} 包内资产缺失或不完整；请在 DSH 中重装/修复该插件，保留完整的 vendor/zstd 平台目录。`];
    case 'NODE_MODULE_VERSION_MISMATCH':
      return [`${PACKAGE_NAME} 包内二进制与当前运行时不兼容；请更新 DSH 并重装/修复对应平台的插件发行版。`];
    case 'ERR_DLOPEN_FAILED':
      return [`${PACKAGE_NAME} 包内二进制无法加载（损坏、架构或访问权限）；请重装/修复对应平台的插件发行版。`];
    default:
      return [`${PACKAGE_NAME} 包内模块自检失败（接口、压缩往返或多帧解压）；请重装/修复插件，重复出现时反馈插件版本与错误码，不附日志正文或凭据。`];
  }
}

/**
 * 同运行时执行真实压缩往返，并验证两个独立帧拼接后完整解压。
 * 仅加载成功不算可用；缓存同一进程的结论，修复后需重启插件再探测。
 */
export async function probeZstd(): Promise<NativeDependencyStatus> {
  if (cachedStatus !== null) return cachedStatus;
  const paths = bundledPaths();
  if (paths === null) {
    cachedStatus = {
      packageName: PACKAGE_NAME, available: false, binaryPath: null, binaryMtime: null,
      code: 'UNSUPPORTED_PLATFORM',
      message: `${PACKAGE_NAME} 包内资产不支持当前平台（${process.platform}-${process.arch}）；仅支持 win32-x64 / darwin-x64。`,
      nextSteps: nextStepsFor('UNSUPPORTED_PLATFORM'),
    };
    return cachedStatus;
  }

  let binaryPath: string | null = null;
  let binaryMtime: string | null = null;
  let stage: 'load' | 'probe' = 'load';
  try {
    // 两个固定文件都必须存在；不接受目录，也不从别处寻找替代品。
    for (const path of [paths.wrapperPath, paths.binaryPath]) {
      if (!statSync(path).isFile()) {
        throw Object.assign(new Error('Bundled asset is not a regular file'), { code: 'MODULE_NOT_FOUND' });
      }
    }
    const requireFromHere = createRequire(import.meta.url);
    // 官方 wrapper 会吞 Release 加载错误再试 Debug；先加载唯一允许的 Release，
    // 保留真实 dlopen/ABI 原因并禁止 Debug 替代。wrapper 随后复用 Node 同一模块缓存。
    const addon: unknown = requireFromHere(paths.binaryPath);
    binaryPath = paths.binaryPath;
    binaryMtime = statSync(binaryPath).mtime.toISOString();
    stage = 'probe';
    if (addon === null || typeof addon !== 'object'
      || !('getDefinedNapiVersion' in addon) || typeof addon.getDefinedNapiVersion !== 'function'
      || addon.getDefinedNapiVersion() !== '9') {
      throw new Error('Bundled zstd N-API version mismatch');
    }
    stage = 'load';
    const candidate: unknown = requireFromHere(paths.wrapperPath);
    stage = 'probe';
    if (candidate === null || typeof candidate !== 'object'
      || !('compress' in candidate) || typeof candidate.compress !== 'function'
      || !('decompress' in candidate) || typeof candidate.decompress !== 'function') {
      throw new Error('Bundled zstd interface mismatch');
    }
    const module = candidate as ZstdModule;
    const first = Buffer.from('swarmops-native-probe', 'utf8');
    const second = Buffer.from('swarmops-native-second-frame', 'utf8');
    const compressed = await module.compress(first);
    const restored = await module.decompress(compressed);
    if (!Buffer.isBuffer(compressed) || !Buffer.isBuffer(restored) || !restored.equals(first)) {
      throw new Error('Bundled zstd roundtrip mismatch');
    }
    const secondFrame = await module.compress(second);
    if (!Buffer.isBuffer(secondFrame)) throw new Error('Bundled zstd compression result mismatch');
    const multiFrame = await module.decompress(Buffer.concat([compressed, secondFrame]));
    if (!Buffer.isBuffer(multiFrame) || !multiFrame.equals(Buffer.concat([first, second]))) {
      throw new Error('Bundled zstd concatenated-frame mismatch');
    }
    loadedModule = module;
    cachedStatus = {
      packageName: PACKAGE_NAME, available: true, binaryPath, binaryMtime,
      code: null, message: null, nextSteps: [],
    };
  } catch (error: unknown) {
    failureCause = error;
    const code = stage === 'probe' ? 'PROBE_FAILED' : classify(error);
    cachedStatus = {
      packageName: PACKAGE_NAME, available: false, binaryPath, binaryMtime, code,
      message: `${PACKAGE_NAME} 包内资产${stage === 'load' ? '加载' : '自检'}失败（${code}）`,
      nextSteps: nextStepsFor(code),
    };
  }
  return cachedStatus;
}

/** 原生不可用时抛带安全分类和原始 cause 的工具级错误，绝不降级为首帧解压。 */
export async function requireZstd(): Promise<ZstdModule> {
  if (loadedModule !== null) return loadedModule;
  const status = await probeZstd();
  if (!status.available || loadedModule === null) {
    throw new NativeDependencyError(
      `${status.message ?? `${PACKAGE_NAME} 不可用`}；看守与正文回取需要它，其余工具不受影响。`,
      status, failureCause,
    );
  }
  return loadedModule;
}

/** 诊断用投影（凭据安全；doctor 与启动 stderr 共用）。 */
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
