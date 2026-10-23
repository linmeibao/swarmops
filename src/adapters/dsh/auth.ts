/**
 * SwarmOps · DSH 适配器 · 鉴权（token 解析 + web 会话 cookie 常驻）
 *
 * 职责（阶段 1，全部行为对齐 EN04 一手实测原型 tmp/api_*.py 系列）：
 * 1. token 自愈数据源：读 harness.log，取最后一条 `dsh web: http://127.0.0.1:<port>/?token=<TOKEN>`
 *    解析出 {port, token}。DSH 重启后端口号与 token 必变，因此 parseToken() 设计为可重复调用，
 *    每次都重新读日志取"最后一条"（rpc 层 401 时靠它闭环自愈）。
 * 2. 建立会话：GET http://127.0.0.1:<port>/?token=<TOKEN>（预期 303 重定向）
 *    → 沿重定向链逐跳收集 Set-Cookie → 常驻 cookie，之后所有 RPC 请求回发 Cookie 头。
 *    （HTTP 层无"取 token"的 API，读日志是官方路径。）
 * 3. 对 rpc.ts 暴露 ensureReady()/refresh()：惰性建会话 + 401 自愈时的全量重建。
 *
 * EN04 实测要点（原型 api_swarmops_probe_20261017.py 等逐行对齐）：
 * - harness.log 路径 = dirname(DSH_HOME)/logs/harness.log；本机实测 DSH_HOME=%APPDATA%\dsh-desktop\harness，
 *   即日志落 %APPDATA%\dsh-desktop\logs\harness.log（auth.ts 占位合同同样记录）；
 * - 正则：/dsh web: http:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_\-]+)/ 取最后一条
 *   （Python re.findall(...)[-1] 等价：matchAll 的最后一个匹配）；
 * - 日志以 utf-8 + errors='replace' 读取（Node 的 'utf8' 解码对无效字节同样替换为 U+FFFD，等价）；
 * - GET /?token=<TOKEN> 预期 303；Python cookiejar+opener 会自动跟随重定向并在沿途收集 cookie，
 *   Node fetch 需 redirect:'manual' 手动跟跳才能拿到每一跳的 Set-Cookie（对齐 Python 行为）；
 * - cookie 是 dsh-auth-* 形态的 HttpOnly Cookie；未带 Cookie 发 RPC = 401 unauthorized。
 *
 * 安全约束：port/token 属敏感信息——本模块不硬编码任何本机实测值，只在运行时解析；
 * 错误信息里只含日志路径，不含解析出的凭据。
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { DshError } from '../../core/types.js';
import type { DshAdapterOptions } from '../../core/types.js';

/** auth 专属选项：dshHome/appDataDir 来自公共选项，harnessLogPath 为测试注入的最高优先级覆盖 */
export interface DshAuthOptions extends Pick<DshAdapterOptions, 'dshHome' | 'appDataDir'> {
  /** 直接指定 harness.log 路径（最高优先级；默认由 dshHome/appDataDir 推导） */
  harnessLogPath?: string;
}

/** 从 harness.log 解析出的 DSH web 凭据（敏感：不得写日志/落盘） */
export interface DshWebCredentials {
  /** DSH web 监听端口（DSH 重启必变） */
  port: number;
  /** 访问令牌（DSH 重启必变） */
  token: string;
}

/** ensureReady()/refresh() 的返回：rpc 层发请求所需的全部会话信息 */
export interface DshWebSession {
  /** 形如 http://127.0.0.1:<port> */
  baseUrl: string;
  /** 回发用的 Cookie 头（形如 "k1=v1; k2=v2"） */
  cookieHeader: string;
}

/** 鉴权失败（日志缺失/无匹配行/建会话异常）。details 只带日志路径，不带凭据 */
export class DshAuthError extends DshError {
  readonly logPath?: string;

  constructor(message: string, options?: { cause?: unknown; logPath?: string }) {
    super(message, { cause: options?.cause, details: options?.logPath ? { logPath: options.logPath } : undefined });
    this.name = 'DshAuthError';
    this.logPath = options?.logPath;
  }
}

/**
 * harness.log 中 `dsh web:` 行的正则（任务合同指定形态，加命名组便于取值）。
 * token 字符集 [A-Za-z0-9_-] 与上游一致；g 标志配合 matchAll 取最后一条。
 */
const WEB_LINE_RE = /dsh web: http:\/\/127\.0\.0\.1:(?<port>\d+)\/\?token=(?<token>[A-Za-z0-9_\-]+)/g;

/** 建会话（GET /?token=…）的连接超时：对齐原型 timeout=15 秒 */
const CONNECT_TIMEOUT_MS = 15_000;
/** 重定向手动跟跳上限（正常 1-2 跳，留余量防环） */
const MAX_REDIRECT_HOPS = 5;

/**
 * 从 Set-Cookie 响应头取首段 name=value（忽略 Path/HttpOnly/SameSite 等属性）。
 * node 无内置 cookie 库且本包零依赖（D3），故手写最小收发：这里只做"解析一行"。
 */
function splitCookiePair(setCookieValue: string): [name: string, value: string] | null {
  const semicolonIndex = setCookieValue.indexOf(';');
  const firstSegment = semicolonIndex === -1 ? setCookieValue : setCookieValue.slice(0, semicolonIndex);
  const eq = firstSegment.indexOf('=');
  if (eq <= 0) return null;
  const name = firstSegment.slice(0, eq).trim();
  const value = firstSegment.slice(eq + 1).trim();
  if (name === '') return null;
  return [name, value];
}

/** 非 Windows 下的 %APPDATA% 兜底（DSH 本为桌面应用，路径形态以 Windows 为准） */
function defaultAppDataDir(): string {
  return process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming');
}

/**
 * DSH web 鉴权器。
 * 用法：new DshAuth() → 交给 DshRpc；rpc 层通过 ensureReady() 惰性建会话，
 * 遇 401 调 refresh() 重解析 token 并重建 cookie（自愈闭环）。
 */
export class DshAuth {
  private readonly options: DshAuthOptions;
  /** 推导出的 harness.log 路径（错误信息/排障用） */
  public readonly harnessLogPath: string;
  /** 最近一次解析出的凭据（establishSession 成功后才有） */
  private credentials: DshWebCredentials | null = null;
  /** cookie 常驻罐：name → value（同名新值覆盖；单主机 127.0.0.1，无需 domain 区分） */
  private cookies: Map<string, string> = new Map();
  /** 回发用的 Cookie 头缓存（cookies 的序列化形态） */
  private cookieHeader: string | null = null;

  constructor(options: DshAuthOptions = {}) {
    this.options = options;
    this.harnessLogPath = this.resolveHarnessLogPath();
  }

  /**
   * 推导 harness.log 路径：
   * harnessLogPath 选项 > dirname(dshHome)/logs/harness.log > %APPDATA%\dsh-desktop\logs\harness.log。
   * 注意是 dirname(DSH_HOME)/logs，不是 DSH_HOME 自身下的 logs（本机实测布局）。
   */
  private resolveHarnessLogPath(): string {
    const explicit = this.options.harnessLogPath;
    if (explicit !== undefined && explicit !== '') return explicit;
    const dshHome =
      this.options.dshHome ?? join(this.options.appDataDir ?? defaultAppDataDir(), 'dsh-desktop', 'harness');
    return join(dirname(dshHome), 'logs', 'harness.log');
  }

  /**
   * 解析 harness.log 最后一条 `dsh web:` 行 → {port, token}。
   * 可重复调用（DSH 重启后凭据必变，401 自愈即靠再次调用本方法）。
   * 日志不可读或无匹配行返回 null（DSH 未启动/路径配置错），由调用方决定报错方式。
   */
  parseToken(): DshWebCredentials | null {
    let text: string;
    try {
      // 'utf8' 解码对无效字节替换 U+FFFD，等价 Python errors='replace'
      text = readFileSync(this.harnessLogPath, 'utf8');
    } catch {
      return null;
    }
    let last: DshWebCredentials | null = null;
    for (const match of text.matchAll(WEB_LINE_RE)) {
      const groups = match.groups;
      if (!groups) continue;
      last = { port: Number(groups['port']), token: groups['token'] };
    }
    return last;
  }

  /** 最近一次成功解析的凭据（未建立会话时为 null）；敏感，仅供内部/排障，勿落日志 */
  get currentCredentials(): DshWebCredentials | null {
    return this.credentials;
  }

  /** 当前回发用的 Cookie 头（未建立会话时为 null） */
  get currentCookieHeader(): string | null {
    return this.cookieHeader;
  }

  /**
   * 惰性获取可用会话：已有 cookie 直接复用；否则解析 token + 建会话。
   * rpc 层每次发请求前调用——正常路径零额外网络开销（只走缓存）。
   */
  async ensureReady(): Promise<DshWebSession> {
    if (this.cookieHeader === null) {
      await this.establishSession();
    }
    return this.snapshotOrThrow();
  }

  /**
   * 401 自愈入口：清空缓存 → 重新解析 token（DSH 重启后端口/token 已变）→ 重建 cookie。
   * 失败抛 DshAuthError（rpc 层不再重试，让错误浮出）。
   */
  async refresh(): Promise<DshWebSession> {
    this.cookieHeader = null;
    this.cookies = new Map();
    this.credentials = null;
    await this.establishSession();
    return this.snapshotOrThrow();
  }

  private snapshotOrThrow(): DshWebSession {
    const cred = this.credentials;
    const header = this.cookieHeader;
    if (cred === null || header === null) {
      throw new DshAuthError('DSH web 会话状态异常：establishSession 成功后凭据/cookie 缺失', {
        logPath: this.harnessLogPath,
      });
    }
    return { baseUrl: `http://127.0.0.1:${cred.port}`, cookieHeader: header };
  }

  /**
   * 建立会话：解析凭据 → GET /?token=<TOKEN>（预期 303）→ 手动跟随重定向，
   * 逐跳收集 Set-Cookie → 最终落在 2xx 且至少收到 1 条 cookie 才算成功
   * （对齐 Python cookiejar+opener 自动跟随并收集沿途 cookie 的实测行为）。
   */
  private async establishSession(): Promise<void> {
    const cred = this.parseToken();
    if (cred === null) {
      throw new DshAuthError(
        '无法从 harness.log 解析 dsh web 端口与 token（DSH 未启动、日志轮转或路径配置错误）',
        { logPath: this.harnessLogPath },
      );
    }
    this.credentials = cred;

    // token 字符集 [A-Za-z0-9_-] URL 安全，与原型一致直接拼接（不做额外转义）
    let url = `http://127.0.0.1:${cred.port}/?token=${cred.token}`;
    const cookies = new Map<string, string>();
    let reachedOk = false;

    // 网络层异常（DSH 正在重启/端口已变导致连接拒绝等）统一转 DshAuthError，
    // 与"解析失败"同路径暴露，rpc 层 401 自愈链路只需处理一种鉴权错误。
    try {
      const allowedOrigin = new URL(url).origin;
      for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop += 1) {
        const target = new URL(url);
        if (target.origin !== allowedOrigin || target.username !== '' || target.password !== '') {
          throw new DshAuthError(
            '建立 DSH web 会话失败：拒绝非同源或含用户信息的重定向',
            { logPath: this.harnessLogPath },
          );
        }
        const response = await fetch(url, {
          redirect: 'manual', // 手动跟跳：redirect:'follow' 时中间跳的 Set-Cookie 拿不到
          // 跟跳必须回发已收集的 cookie（EN04 诊断实锤：undici follow/裸跟跳不回发 cookie，
          // 第二跳会 401——Python cookiejar+opener 的等价行为是沿途带上）
          headers: cookies.size > 0 ? { cookie: serializeCookies(cookies) } : undefined,
          signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
        });
        // Node>=20 全局 fetch（undici）提供 headers.getSetCookie()，返回全部 Set-Cookie 行
        for (const setCookie of response.headers.getSetCookie()) {
          const pair = splitCookiePair(setCookie);
          if (pair !== null) cookies.set(pair[0], pair[1]);
        }
        // 消费 body 释放连接：redirect:'manual' 下 3xx 响应体同样必须读掉，
        // 否则 undici 连接不回收——长驻进程（MCP server）反复建会话会累积泄漏连接。
        await response.arrayBuffer().catch(() => undefined);
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          if (location === null) break; // 3xx 但无 Location：异常形态，按失败处理
          try {
            url = new URL(location, url).toString();
          } catch {
            throw new DshAuthError(
              '建立 DSH web 会话失败：重定向地址无效',
              { logPath: this.harnessLogPath },
            );
          }
          continue;
        }
        reachedOk = response.status >= 200 && response.status < 300;
        break;
      }
    } catch (err: unknown) {
      if (err instanceof DshAuthError) throw err;
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      const cause = err instanceof Error ? new Error(timedOut ? 'DSH_AUTH_TIMEOUT' : 'DSH_AUTH_CONNECTION_FAILED') : undefined;
      if (cause !== undefined && timedOut) cause.name = 'TimeoutError';
      throw new DshAuthError(
        `建立 DSH web 会话失败：GET /?token=<TOKEN> ${timedOut ? '超时（15s）' : '连接异常（DSH 未启动或端口已变）'}`,
        { cause, logPath: this.harnessLogPath },
      );
    }

    if (!reachedOk || cookies.size === 0) {
      throw new DshAuthError(
        '建立 DSH web 会话失败：未收到 2xx 响应或未收集到任何 Set-Cookie（token 可能已失效）',
        { logPath: this.harnessLogPath },
      );
    }
    this.cookies = cookies;
    this.cookieHeader = serializeCookies(cookies);
  }
}

/** cookie 罐序列化为请求头形态："k1=v1; k2=v2"（原型 urllib cookiejar 回发的等价形态） */
function serializeCookies(cookies: Map<string, string>): string {
  const parts: string[] = [];
  for (const [name, value] of cookies) {
    parts.push(`${name}=${value}`);
  }
  return parts.join('; ');
}
