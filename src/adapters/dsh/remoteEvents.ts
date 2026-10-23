/**
 * SwarmOps · DSH 适配器 · Remote 事件流客户端（remote.mux + $events 逻辑流）
 *
 * 背景（2026-10-19 攻坚实锤，详见 DESIGN-DECISIONS D40）：
 * DSH web UI 对挂起卡片的提交走的是 Typert Remote 事件协议——
 *   WS  ws://127.0.0.1:<port>/api/remote.mux（浏览器同源连接，Node 侧手写 upgrade 实测 101）
 *     → 发 {type:"open", streamId:<uuid>, endpoint:"$events", payload:{args:{}}}
 *     → 收 {type:"item", value:{type:"ready", clientId}}（每代事件流一个 clientId）
 *     → 挂起时收 {type:"item", value:{type:"waterfall", event:"user-questions/request",
 *        eventId, agentId, request:{questions:[{id,question,header,options:[{label,description}],multiSelect}]}}}
 *   回传 POST /api/$events/result（复用 DshRpc 信封）：
 *     args = {clientId, eventId, outcome:{kind:"result", value:{answers:[{id, selected:[label...]}]}}}
 * 该协议是 harness 公开 API（无 UI 私有通道），MCP 侧可完整复现——B10 实测零 UI 唤醒 worker。
 *
 * 本模块职责：
 * 1. 常驻 WS 连接 + $events 逻辑流（server 启动时开启，断线指数退避重连）；
 * 2. 缓存挂起请求：agentId(sessionId) → {eventId, questions, receivedAt}（eventId 只随实时帧下发，
 *    不落会话日志，故必须长连接缓存——这是与 watcher 日志体系的根本差异）；
 * 3. answer()：从缓存取 eventId，经 DshRpc 回传 $events/result（复用既有鉴权与 401 自愈）。
 *
 * 协议要点（asar 源码 + 抓包双实锤）：
 * - 客户端发帧必须掩码（RFC6455）；服务端 Ping 约 2s 一跳，须回 Pong 否则被断；
 * - $events 流打开后其 uplink item 帧被 Gateway 丢弃（只收不发）；
 * - 回传 ok=true 后 harness 兑现 tool/result（callId 匹配），worker turn 恢复。
 */

import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { connect } from 'node:net';

import type { DshRpc } from './rpc.js';
import type { DshAuth } from './auth.js';

/** 挂起中的 ask_user_question 请求（从 waterfall 帧解析） */
export interface PendingQuestionRequest {
  /** 事件 id（回传 $events/result 用；一次性） */
  eventId: string;
  /** 发起会话（agentId 即 session-<uuid>） */
  agentId: string;
  /** 问题数组（ask_user_questions 工具入参原形） */
  questions: unknown[];
  /** 收到时间戳（ms；排障/老化清理） */
  receivedAt: number;
}

/** answer() 的 answers 项：问题 id + 选中的选项 label 列表 */
export interface QuestionAnswer {
  id: string;
  selected: string[];
}

/** 事件流客户端错误（连接失败/协议异常/缓存未命中） */
export class DshRemoteEventsError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'DshRemoteEventsError';
  }
}

/** 重连退避序列（ms）：1s 起倍增至 30s 封顶 */
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const;
/** 单次连接尝试超时（ms）：upgrade 无响应/被静默丢弃时不得永久 pending——否则拖住重连循环与宿主退出 */
const CONNECT_TIMEOUT_MS = 10_000;
/**
 * 连续连接失败达到该次数后，尝试一次 auth.refresh() 重新解析 harness.log 的端口/token。
 *
 * 为什么需要（M7-O03 缺口，IT05 用例覆盖）：rpc 层只在 HTTP 401 时 refresh（rpc.ts:143），
 * 而"DSH 重启后旧端口已死"的失败是**连接层错误**、永远拿不到 401 —— 于是旧端口会被无限重试、
 * clientId 永为 null（程序化应答彻底失效）。本阈值是本模块唯一的端口恢复出口。
 * 有界性：每累计 N 次连续失败最多刷新一次；刷新动作本身失败也不重试、不抛出。
 */
const REFRESH_AFTER_FAILURES = 3;

/**
 * remote.mux 常驻客户端。
 * 用法：new DshRemoteEvents(rpc, auth) → start()（幂等；失败仅告警不抛，
 * 后续 answer() 调用前会确保已连接）。
 */
export class DshRemoteEvents {
  private readonly rpc: DshRpc;
  private readonly auth: DshAuth;
  /** 挂起缓存：agentId → 最新一条未回传的 waterfall 请求 */
  private readonly pending = new Map<string, PendingQuestionRequest>();
  /** 当前 WS socket（未连接为 null） */
  private socket: ReturnType<typeof connect> | null = null;
  /** 当前 $events 逻辑流 id（每次重连换新） */
  private streamId: string | null = null;
  /** ready 帧下发的 clientId（每次重连换新） */
  private clientId: string | null = null;
  /** 是否已启动（stop 后不再重连） */
  private started = false;
  /** 重连定时器（stop 时清理） */
  private reconnectTimer: NodeJS.Timeout | null = null;
  /** 退避索引 */
  private backoffIndex = 0;
  /** 帧累积缓冲（TCP 分片：一 chunk 可能含多帧/半帧） */
  private buffer: Buffer = Buffer.alloc(0);
  /** 分片文本累积（opcode=1 且 fin=0 的后续片） */
  private fragment: Buffer[] = [];

  constructor(rpc: DshRpc, auth: DshAuth) {
    this.rpc = rpc;
    this.auth = auth;
  }

  /** 启动（幂等）。连接失败不抛——由重连机制兜底，工具调用时再确保 */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.connectWithRetry();
  }

  /** 停止（测试/关停用）：清定时器、断 socket、不再重连 */
  stop(): void {
    this.started = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket !== null) {
      this.socket.destroy();
      this.socket = null;
    }
    this.pending.clear();
  }

  /** 当前挂起请求快照（无则 undefined） */
  getPending(agentId: string): PendingQuestionRequest | undefined {
    return this.pending.get(agentId);
  }

  /** 全部挂起快照（排障/测试用） */
  listPending(): PendingQuestionRequest[] {
    return [...this.pending.values()];
  }

  /** 当前 clientId（未连接为 null） */
  get currentClientId(): string | null {
    return this.clientId;
  }

  /**
   * 回传答案：从挂起缓存取 eventId → POST /api/$events/result。
   * - 缓存未命中抛 DshRemoteEventsError（未连上/已答复/非 ask_user_question 挂起）；
   * - RPC 层 ok=true 后仅移除仍与本次 eventId 相同的挂起，不误删后到的新卡；
   * - answers 的 id 必须命中 pending.questions 的 id（防呆在调用方做，这里只透传）。
   */
  async answer(agentId: string, answers: QuestionAnswer[]): Promise<void> {
    const hit = this.pending.get(agentId);
    if (hit === undefined) {
      throw new DshRemoteEventsError(
        `会话 ${agentId} 没有挂起中的 ask_user_question 请求（事件流未连接、已答复或非问答类挂起）`,
      );
    }
    if (this.clientId === null) {
      throw new DshRemoteEventsError('remote 事件流未就绪（clientId 缺失，连接可能中断）');
    }
    await this.rpc.callOrThrow('$events/result', {
      clientId: this.clientId,
      eventId: hit.eventId,
      outcome: { kind: 'result', value: { answers } },
    });
    // 等待旧 RPC 时同一会话可能已收到新卡；只消费本次成功答复的 eventId。
    if (this.pending.get(agentId)?.eventId === hit.eventId) {
      this.pending.delete(agentId);
    }
  }

  /** 连接 + 失败退避重连（内部循环由 started 标志终止；连续失败到阈值时做一次有界 auth.refresh） */
  private async connectWithRetry(): Promise<void> {
    /** 连续失败计数：连上、或完成一次刷新尝试后归零（保证"刷新"不会在同一次失败里连刷） */
    let consecutiveFailures = 0;
    while (this.started) {
      try {
        // 先确保 web 会话已建立（token→cookie）；DSH 未启动时这里失败并走退避
        const session = await this.auth.ensureReady();
        await this.connectOnce(session);
        this.backoffIndex = 0; // 连上过即重置退避
        return;
      } catch {
        if (!this.started) return;
        consecutiveFailures += 1;
        if (consecutiveFailures >= REFRESH_AFTER_FAILURES) {
          // 端口长期连不上（DSH 重启后旧端口已死）→ 重新解析 harness.log 的端口/token。
          // 计数先归零：一次刷新最多对应 N 次连续失败，绝不在失败分支里连刷；
          // 刷新失败按原退避继续（吞掉异常，不污染重连循环、不二次刷新）。
          consecutiveFailures = 0;
          try {
            await this.auth.refresh();
            this.backoffIndex = 0; // 刷新成功：回到最短退避，尽快连上新端口
          } catch {
            /* 刷新失败：保持原退避继续重试（有界：必须再累计 N 次失败才会再刷） */
          }
        }
        const wait = BACKOFF_MS[Math.min(this.backoffIndex, BACKOFF_MS.length - 1)];
        this.backoffIndex += 1;
        await new Promise((resolve) => {
          this.reconnectTimer = setTimeout(resolve, wait);
        });
        this.reconnectTimer = null;
      }
    }
  }

  /** 单次连接生命周期：upgrade → open $events → 收帧直到 close/error */
  private connectOnce(session: { baseUrl: string; cookieHeader: string }): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const key = randomUUID().replace(/-/g, '').slice(0, 22) + '==';
      const url = new URL(session.baseUrl);
      const req = http.request({
        host: url.hostname,
        port: Number(url.port),
        path: '/api/remote.mux',
        method: 'GET',
        headers: {
          Upgrade: 'websocket',
          Connection: 'Upgrade',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Version': '13',
          Origin: session.baseUrl,
          cookie: session.cookieHeader,
          'User-Agent': 'swarmops-mcp-remote-events/1.0',
        },
      });
      req.on('upgrade', (res, socket) => {
        this.socket = socket;
        this.streamId = randomUUID();
        this.buffer = Buffer.alloc(0);
        this.fragment = [];
        // 打开 $events 逻辑流（Gateway 自有端点，只接受空 args）
        this.sendFrame(1, Buffer.from(JSON.stringify({
          type: 'open',
          streamId: this.streamId,
          endpoint: '$events',
          payload: { args: {} },
        })));
        socket.on('data', (chunk: Buffer) => this.onData(chunk));
        socket.on('close', () => this.onClose(resolve));
        socket.on('error', (err: Error) => {
          this.socket = null;
          reject(err);
        });
        // 连接成功即 resolve（帧处理在后台继续）；由 onClose 触发重连
        resolve();
      });
      req.on('response', (res) => {
        res.resume();
        reject(new DshRemoteEventsError(`remote.mux upgrade 被拒（HTTP ${res.statusCode}）`));
      });
      req.on('error', (err: Error) => reject(err));
      // 无响应超时保护：对无 upgrade handler 的服务端（mock/异常形态），Node 客户端可能
      // 既不触发 upgrade/response 也不触发 error（upgrade 语义下等 101）——必须主动掐断。
      req.setTimeout(CONNECT_TIMEOUT_MS, () => {
        req.destroy(new DshRemoteEventsError(`remote.mux 连接超时（${CONNECT_TIMEOUT_MS}ms 无响应）`));
      });
      req.end();
    });
  }

  /** socket 断开：清状态 → 若仍在运行则重连 */
  private onClose(resolveConnectOnce: () => void): void {
    this.socket = null;
    this.streamId = null;
    this.clientId = null;
    this.buffer = Buffer.alloc(0);
    this.fragment = [];
    resolveConnectOnce();
    if (this.started) {
      void this.connectWithRetry();
    }
  }

  /** 收数据 → 帧解析（含 TCP 分片/多帧合包/分片消息） */
  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const frame = this.parseFrame();
      if (frame === null) break;
      this.handleFrame(frame);
    }
  }

  /** 解析一帧；不足一帧返回 null（留在 buffer）。服务端帧无掩码 */
  private parseFrame(): { opcode: number; payload: Buffer } | null {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (buf.length < offset + 2) return null;
      len = buf.readUInt16BE(offset);
      offset += 2;
    } else if (len === 127) {
      if (buf.length < offset + 8) return null;
      len = Number(buf.readBigUInt64BE(offset));
      offset += 8;
    }
    let mask: Buffer | null = null;
    if (masked) {
      if (buf.length < offset + 4) return null;
      mask = buf.subarray(offset, offset + 4);
      offset += 4;
    }
    if (buf.length < offset + len) return null;
    let payload = buf.subarray(offset, offset + len);
    if (mask !== null) {
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    }
    this.buffer = buf.subarray(offset + len);
    if (opcode === 0) {
      // 延续分片：与累积 buffer 拼接
      this.fragment.push(payload);
      if (fin) {
        const full = Buffer.concat(this.fragment);
        this.fragment = [];
        return { opcode: 1, payload: full };
      }
      return this.parseFrame();
    }
    if (!fin && opcode === 1) {
      this.fragment = [payload];
      return this.parseFrame();
    }
    return { opcode, payload };
  }

  /** 帧分发：1=文本 8=close 9=ping 10=pong */
  private handleFrame(frame: { opcode: number; payload: Buffer }): void {
    switch (frame.opcode) {
      case 1:
        this.onText(frame.payload.toString('utf8'));
        return;
      case 8:
        this.socket?.end();
        return;
      case 9:
        // 服务端心跳：回 Pong（同 payload）
        this.sendFrame(0xa, frame.payload);
        return;
      case 10:
        return;
      default:
        return;
    }
  }

  /** 文本帧 → JSON → ready/clientId 或 waterfall 缓存 */
  private onText(text: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(text) as unknown;
    } catch {
      return; // 非 JSON 帧（协议外噪声）忽略
    }
    if (typeof msg !== 'object' || msg === null) return;
    const value = (msg as Record<string, unknown>)['value'];
    if (typeof value !== 'object' || value === null) return;
    const v = value as Record<string, unknown>;
    const type = v['type'];
    if (type === 'ready') {
      const clientId = v['clientId'];
      if (typeof clientId === 'string') this.clientId = clientId;
      return;
    }
    if (type === 'waterfall' && v['event'] === 'user-questions/request') {
      const eventId = v['eventId'];
      const agentId = v['agentId'];
      const request = v['request'];
      const questions = typeof request === 'object' && request !== null
        ? (request as Record<string, unknown>)['questions']
        : undefined;
      if (typeof eventId === 'string' && typeof agentId === 'string' && Array.isArray(questions)) {
        this.pending.set(agentId, {
          eventId,
          agentId,
          questions: questions as unknown[],
          receivedAt: Date.now(),
        });
      }
    }
  }

  /** 发客户端帧（FIN=1 + 掩码，RFC6455 要求浏览器外客户端也必须掩码） */
  private sendFrame(opcode: number, payload: Buffer): void {
    const socket = this.socket;
    if (socket === null) return;
    const mask = Buffer.from([0, 0, 0, 0].map(() => Math.floor(Math.random() * 256)));
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i += 1) masked[i] ^= mask[i % 4];
    let header: Buffer;
    if (payload.length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    socket.write(Buffer.concat([header, mask, masked]));
  }
}
