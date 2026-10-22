/** 仅供测试使用的行式 MCP 客户端；不依赖 dist，可注入可控 child。 */
export class McpProbe {
  constructor(child, { requestTimeoutMs = 2_000, closeGraceMs = 500, killWaitMs = 500 } = {}) {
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
    this.closed = false;
    this.closedPromise = new Promise((resolve) => { this.resolveClosed = resolve; });
    child.on('error', (error) => this.fail(error));
    child.on('exit', (code, signal) => {
      this.exited = true;
      this.fail(new Error(`MCP child exit: code=${code}, signal=${signal}; stderr=${this.childStderr.slice(0, 300)}`));
    });
    child.on('close', () => {
      this.closed = true;
      this.fail(new Error('MCP child closed'));
      this.resolveClosed();
    });
    // write 回调和流 error 都必须处理；任一路失败都拒绝全部未决请求。
    child.stdin.on('error', (error) => this.fail(error));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.onData(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { this.childStderr += chunk; });
    if (this.exited) this.fail(new Error('MCP child already exited'));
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
    for (const id of this.pending.keys()) this.settle(id, this.failure);
  }

  onData(chunk) {
    this.buffer += chunk;
    for (;;) {
      const idx = this.buffer.indexOf('\n');
      if (idx < 0) break;
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line === '') continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this.fail(new Error(`server stdout 出现非 JSON 行：${line.slice(0, 120)}`));
        return;
      }
      if (msg?.id !== undefined) this.settle(msg.id, null, msg);
    }
  }

  write(payload) {
    try {
      this.child.stdin.write(payload, (error) => { if (error) this.fail(error); });
    } catch (error) {
      this.fail(error);
    }
  }

  request(method, params) {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      // 序列化失败在登记 pending 之前拒绝，不留下 timer。
      const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
      const timer = setTimeout(() => {
        this.settle(id, new Error(`等待 ${method} 响应超时（${this.requestTimeoutMs}ms）；stderr=${this.childStderr.slice(0, 300)}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write(payload);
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
    // 并发/重复 close 共用结果；close 监听从构造时已登记，不会错过先发生的事件。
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
