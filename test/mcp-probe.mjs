/** 仅供测试使用的行式 MCP 客户端；不依赖 dist，可注入可控 child。 */
export class McpProbe {
  constructor(child, {
    requestTimeoutMs = 2_000, closeGraceMs = 500, killWaitMs = 500,
    maxStdoutLineChars = 4 * 1024 * 1024, maxStderrChars = 4 * 1024 * 1024,
    // Node ChildProcess 没有公开的 closed 布尔值；exitCode/signalCode/killed 不代表 stdio close。
    // 仅当调用方在交接 child 前已亲自观察到 close 事件，才可传 true；默认须先构造再等 close。
    closeObserved = false,
    // 测试侧元事件，不传 payload / stderr / 凭据；观察者不得改变协议或失败结论。
    diagnostic = () => {},
    // 显式首握手预算：仅第一个 request 且 method=initialize 可用；硬上限 4s，不重发。
    firstHandshakeTimeoutMs,
  } = {}) {
    if (firstHandshakeTimeoutMs !== undefined && (!Number.isSafeInteger(firstHandshakeTimeoutMs)
      || firstHandshakeTimeoutMs <= 0 || firstHandshakeTimeoutMs > 4_000)) {
      throw new TypeError('firstHandshakeTimeoutMs must be a positive safe integer <= 4000');
    }
    this.firstHandshakeTimeoutMs = firstHandshakeTimeoutMs;
    // 上限按 JS 字符串 length（UTF-16 code units）计，不是字节；先校验再登记监听。
    for (const [name, value] of Object.entries({ maxStdoutLineChars, maxStderrChars })) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new TypeError(`${name} must be a finite positive safe integer`);
      }
    }
    this.diagnostic = diagnostic;
    this.firstParsed = false;
    this.maxStdoutLineChars = maxStdoutLineChars;
    this.maxStderrChars = maxStderrChars;
    this.child = child;
    this.requestTimeoutMs = requestTimeoutMs;
    this.closeGraceMs = closeGraceMs;
    this.killWaitMs = killWaitMs;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.childStderr = '';
    this.failure = null;
    this.exited = child.exitCode != null || child.signalCode != null;
    if (typeof closeObserved !== 'boolean') throw new TypeError('closeObserved must be boolean');
    this.closed = closeObserved;
    this.closedPromise = new Promise((resolve) => { this.resolveClosed = resolve; });
    if (this.closed) this.resolveClosed();
    child.on('spawn', () => this.trace('spawn-event'));
    child.on('error', (error) => { this.trace('child-error'); this.fail(error); });
    child.on('exit', (code, signal) => {
      this.exited = true;
      this.trace('exit', { code, signal });
      this.fail(new Error(`MCP child exit: code=${code}, signal=${signal}; stderr=${this.childStderr.slice(0, 300)}`));
    });
    child.on('close', () => {
      this.closed = true;
      this.trace('close');
      this.fail(new Error('MCP child closed'));
      this.resolveClosed();
    });
    // write 回调和流 error 都必须处理；任一路失败都拒绝全部未决请求。
    child.stdin.on('error', (error) => this.fail(error));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.onData(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      if (this.failure) return;
      if (chunk.length > this.maxStderrChars - this.childStderr.length) {
        this.fail(new Error('MCP stderr exceeded maxStderrChars'));
        return;
      }
      this.childStderr += chunk;
    });
    if (this.closed) this.fail(new Error('MCP child already closed'));
    else if (this.exited) this.fail(new Error('MCP child already exited'));
  }

  trace(event, detail = {}) {
    try { this.diagnostic(event, detail); } catch { /* 诊断不得改写协议首错。 */ }
  }

  settle(id, error, value) {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (error) entry.reject(error);
    else entry.resolve(value);
  }

  fail(error) {
    this.failure ??= error;
    this.buffer = '';
    this.childStderr = '';
    for (const id of this.pending.keys()) this.settle(id, this.failure);
  }

  onData(chunk) {
    if (this.failure) return;
    // 逐行检查后再拼接：合包总量可超过上限，但任一行（不含 LF）不可超过。
    let start = 0;
    while (start < chunk.length) {
      const idx = chunk.indexOf('\n', start);
      const end = idx < 0 ? chunk.length : idx;
      if (end - start > this.maxStdoutLineChars - this.buffer.length) {
        this.fail(new Error('MCP stdout exceeded maxStdoutLineChars'));
        return;
      }
      this.buffer += chunk.slice(start, end);
      if (idx < 0) return;
      const line = this.buffer.trim();
      this.buffer = '';
      start = idx + 1;
      if (line === '') continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this.fail(new Error('server stdout 出现非 JSON 行'));
        return;
      }
      if (!this.firstParsed) { this.firstParsed = true; this.trace('first-parsed-response'); }
      const entry = this.pending.get(msg?.id);
      if (entry?.initialize) this.trace('initialize-match', { id: msg.id });
      if (msg?.id !== undefined) this.settle(msg.id, null, msg);
    }
  }

  write(payload, detail = {}) {
    try {
      this.child.stdin.write(payload, (error) => {
        this.trace('stdin-callback', { ...detail, error: Boolean(error) });
        if (error) this.fail(error);
      });
    } catch (error) {
      this.fail(error);
    }
  }

  request(method, params, { remainingMs } = {}) {
    if (this.failure) return Promise.reject(this.failure);
    // 调用方仅可按剩余 deadline 缩短；0/小数/无穷不交给 Node timer 隐式钳成 1ms。
    if (remainingMs !== undefined && (!Number.isSafeInteger(remainingMs) || remainingMs <= 0)) {
      return Promise.reject(new TypeError('remainingMs must be a finite positive safe integer'));
    }
    const firstHandshake = this.nextId === 1 && method === 'initialize' && this.firstHandshakeTimeoutMs !== undefined;
    const ceiling = firstHandshake ? this.firstHandshakeTimeoutMs : this.requestTimeoutMs;
    const timeoutMs = Math.min(ceiling, remainingMs ?? ceiling);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      // 序列化失败在登记 pending 之前拒绝，不留下 timer。
      const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
      const timer = setTimeout(() => {
        this.trace('request-timeout', { id, initialize: method === 'initialize', timeoutMs });
        this.settle(id, new Error(`等待 ${method} 响应超时（${timeoutMs}ms）；stderr=${this.childStderr.slice(0, 300)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, initialize: method === 'initialize' });
      this.trace('request-registered', { id, initialize: method === 'initialize', timeoutMs });
      this.write(payload, { id });
    });
  }

  notify(method, params) {
    if (this.failure) throw this.failure;
    this.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    if (this.failure) throw this.failure;
  }

  async waitClosed(timeoutMs) {
    if (this.closed) return true;
    let timer;
    try {
      return await Promise.race([
        this.closedPromise.then(() => true),
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  close() {
    // 并发/重复 close 共用结果；构造后的 close 由常驻监听捕获，构造前的由 closeObserved 合同提供。
    this.closePromise ??= this.finishClose();
    return this.closePromise;
  }

  async finishClose() {
    this.fail(new Error('MCP probe closing'));
    if (this.closed) return;
    try {
      if (!this.exited) {
        try { this.child.stdin.end(); } catch (error) { this.fail(error); }
      }
      if (await this.waitClosed(this.closeGraceMs)) return;
      // exit 已发生但 close 未到，可能仍有继承的 stdio；仍按同一有界流程处理。
      let killError;
      try { this.child.kill('SIGKILL'); } catch (error) { killError = error; }
      if (await this.waitClosed(this.killWaitMs)) return;
      throw new Error(`MCP probe close 超时（${this.closeGraceMs + this.killWaitMs}ms）${killError ? `；kill=${killError.message}` : ''}`);
    } finally {
      if (!this.closed) {
        this.child.stdin.destroy();
        this.child.stdout.destroy();
        this.child.stderr.destroy();
        // kill 失败不能把测试进程也挂住；仍向调用者显式报告 close 失败。
        this.child.unref();
      }
    }
  }
}
