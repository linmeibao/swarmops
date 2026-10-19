/**
 * SwarmOps · DSH 适配器 · RPC 信封（统一收发 + 401 自愈重试）
 *
 * 统一信封（EN04 实测，tmp/api_swarmops_probe_20261017.py rpc() 逐字段对齐）：
 *   POST http://127.0.0.1:<port>/api/<method>
 *   body = {"type":"client-request","rpcId":"<uuid4>","method":"<method>","payload":{"args":{...}}}
 *   headers = { 'content-type': 'application/json; charset=utf-8', cookie: <常驻会话 Cookie> }
 *   响应   = {"type":"server-response","rpcId":"…","result":{"ok":boolean,"value":…,"error":…}}
 * 中文与中文标题走 UTF-8 直传：JSON.stringify 输出即 UTF-8 字节（等价 Python ensure_ascii=False），
 * Content-Type 显式带 charset=utf-8（改名「流水线调度总舵主-SwarmOps」实测可写中文标题）。
 *
 * args 形态差异（关键防呆，rpc 层不猜、由调用方传入正确形态；各工具封装在 sessions.ts 防呆）：
 * - session/list            → args = {"_request":{}}（传 "request" 会报 missing "_request"，EN04 实测）
 * - session/create / session/selectModel / session/rename / session/prompt
 *                           → args = {"request":{…}}
 * - commands/execute        → args = {"agentId":<sessionId>,"line":"/permission <preset>","submittedAttachments":[]}
 *                             （平铺 agentId，不套 request/_request）
 *
 * 401 自愈闭环：未带 Cookie/凭据过期 = HTTP 401 unauthorized（EN04 实测）。
 * 本层遇 401 → DshAuth.refresh()（重新解析 harness.log 最后一条 dsh web: 行 + 重建 cookie）→
 * 原样重发一次；仍 401 则抛 DshRpcError 浮出（只重试一次，避免死循环）。
 * 超时默认 30s（与原型 timeout=30 一致），可用 requestTimeoutMs 配置。
 */

import { randomUUID } from 'node:crypto';

import { DshError } from '../../core/types.js';
import type {
  DshAdapterOptions,
  RpcEnvelope,
  RpcError,
  RpcResult,
} from '../../core/types.js';
import { DshAuth } from './auth.js';
import type { DshWebSession } from './auth.js';

export interface DshRpcOptions extends Pick<DshAdapterOptions, 'requestTimeoutMs'> {
  /** 单次 RPC 请求超时毫秒数；默认 30000 */
  requestTimeoutMs?: number;
}

/** 默认请求超时：对齐原型 timeout=30 秒 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/** RPC 层错误：携带 method/httpStatus/应用层 error 现场，供护栏审计与调用方分支 */
export class DshRpcError extends DshError {
  readonly method?: string;
  readonly rpcId?: string;
  readonly httpStatus?: number;
  /** 响应信封里的应用层 error 对象（ok=false 时） */
  readonly rpcError?: RpcError;

  constructor(
    message: string,
    fields: { method?: string; rpcId?: string; httpStatus?: number; rpcError?: RpcError; cause?: unknown } = {},
  ) {
    super(message, { cause: fields.cause, details: { method: fields.method, httpStatus: fields.httpStatus } });
    this.name = 'DshRpcError';
    this.method = fields.method;
    this.rpcId = fields.rpcId;
    this.httpStatus = fields.httpStatus;
    this.rpcError = fields.rpcError;
  }
}

/**
 * DSH web RPC 客户端。
 * 用法：new DshRpc(new DshAuth(options)) → call()/callOrThrow()。
 * call() 返回解包后的 result（RpcResult<T>），由调用方按 ok 分支；
 * callOrThrow() 是便捷封装：ok=false 直接抛 DshRpcError（错误里带应用层 code/message）。
 */
function safeRpcCode(code: string | undefined): string {
  return code !== undefined && /^[A-Z0-9_-]{1,64}$/i.test(code) ? code : 'UNKNOWN';
}

export class DshRpc {
  public readonly requestTimeoutMs: number;
  private readonly auth: DshAuth;

  constructor(auth: DshAuth, options: DshRpcOptions = {}) {
    this.auth = auth;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  /**
   * 发一次 RPC 并返回解包后的 result 信封。
   * - method 形如 'session/list'（含斜杠），直接拼路径，不做 encodeURIComponent
   *   （转义会把 '/' 变 %2F 破坏路径，原型即 f'/api/{method}' 直拼）；
   * - args 原样作为 payload.args 发出（形态差异防呆由调用方负责，见文件头注释）；
   * - HTTP 401 → refresh 自愈后原样重发一次（allowAuthRetry=false 收口）。
   */
  async call<T = unknown>(method: string, args: unknown): Promise<RpcResult<T>> {
    return await this.invoke<T>(method, args, true);
  }

  /** call() 的抛错版：ok=false 时抛 DshRpcError（含应用层 error），ok=true 时返回 value */
  async callOrThrow<T = unknown>(method: string, args: unknown): Promise<T> {
    const result = await this.call<T>(method, args);
    if (result.ok) {
      return result.value;
    }
    // 上游 message/details 可能含凭据或用户数据；只公开 RPC 方法与错误码（受控字段）。
    throw new DshRpcError(
      `RPC 调用失败：${method}（错误码：${safeRpcCode(result.error.code)}；上游详情已脱敏）`,
      { method, rpcError: result.error },
    );
  }

  private async invoke<T>(method: string, args: unknown, allowAuthRetry: boolean): Promise<RpcResult<T>> {
    const session: DshWebSession = await this.auth.ensureReady();
    const rpcId = randomUUID();
    const envelope: RpcEnvelope = {
      type: 'client-request',
      rpcId,
      method,
      payload: { args },
    };

    let response: Response;
    try {
      response = await fetch(`${session.baseUrl}/api/${method}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          cookie: session.cookieHeader,
        },
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (err: unknown) {
      const cause = err instanceof Error ? err : undefined;
      const timedOut = cause !== undefined && cause.name === 'TimeoutError';
      throw new DshRpcError(
        `RPC 请求未完成：${method}（${timedOut ? `超时 ${this.requestTimeoutMs}ms` : '网络/连接错误'}）`,
        { method, rpcId, cause },
      );
    }

    if (response.status === 401) {
      if (allowAuthRetry) {
        // 自愈闭环：重解析 harness.log 最后一条 dsh web: 行 + 重建 cookie（DSH 重启必变的凭据），
        // 然后原样重发一次。仍 401 则在下一轮 allowAuthRetry=false 抛出。
        await this.auth.refresh();
        return await this.invoke<T>(method, args, false);
      }
      throw new DshRpcError(`RPC 请求 401 未授权（token 自愈重试后仍失败）：${method}`, {
        method,
        rpcId,
        httpStatus: response.status,
      });
    }

    if (!response.ok) {
      throw new DshRpcError(`RPC 请求返回 HTTP ${response.status}：${method}`, {
        method,
        rpcId,
        httpStatus: response.status,
      });
    }

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (err: unknown) {
      throw new DshRpcError(`RPC 响应不是合法 JSON：${method}`, { method, rpcId, cause: err });
    }
    return parseServerResponse<T>(parsed, method, rpcId);
  }
}

/**
 * 把 server-response 原始 JSON 收窄为 RpcResult<T>：
 * - 缺 result/result 非 object → 视为协议形态漂移，抛错暴露（不静默吞）；
 * - ok=true  → { ok:true, value }；
 * - ok 非 true → { ok:false, error }（上游缺 error 时合成占位 RpcError，保证判别分支完整）。
 */
function parseServerResponse<T>(parsed: unknown, method: string, rpcId: string): RpcResult<T> {
  if (typeof parsed !== 'object' || parsed === null) {
    throw new DshRpcError(`RPC 响应信封形态异常（非 object）：${method}`, { method, rpcId });
  }
  const envelope = parsed as Record<string, unknown>;
  const rawResult = envelope['result'];
  if (typeof rawResult !== 'object' || rawResult === null) {
    throw new DshRpcError(`RPC 响应缺少 result 对象：${method}（上游协议形态漂移，需回查实测）`, { method, rpcId });
  }
  const result = rawResult as Record<string, unknown>;
  if (result['ok'] === true) {
    return { ok: true, value: result['value'] as T };
  }
  return { ok: false, error: toRpcError(result['error']) };
}

/** 应用层 error 收窄：{code,message,details} 逐字段取字符串；形态不符时整体塞进 details 兜底 */
function toRpcError(raw: unknown): RpcError {
  if (typeof raw === 'object' && raw !== null) {
    const record = raw as Record<string, unknown>;
    return {
      code: typeof record['code'] === 'string' ? record['code'] : undefined,
      message: typeof record['message'] === 'string' ? record['message'] : undefined,
      details: record['details'],
    };
  }
  return { details: raw, message: typeof raw === 'string' ? raw : undefined };
}
