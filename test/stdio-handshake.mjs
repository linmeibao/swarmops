/** 仅供 stdio 首例测试：绝对工作 deadline + 收尾预留，不是应用 ready / 生产 API。 */
import { performance } from 'node:perf_hooks';

export const FIRST_HANDSHAKE_MS = 4_000;
export const FIRST_CASE_TOTAL_MS = 10_000;
// probe 500+500，mock.stop 1000，另留 500ms 调度余量；均不重开预算。
export const FIRST_CASE_CLEANUP_MS = 2_500;

export class FirstStdioBudget {
  constructor({ now = () => performance.now() } = {}) {
    this.now = now;
    this.deadline = now() + FIRST_CASE_TOTAL_MS;
    this.workDeadline = this.deadline - FIRST_CASE_CLEANUP_MS;
    this.failed = false;
    this.failure = undefined;
    this.probe = null;
    this.started = false;
  }

  fail(error) {
    if (!this.failed) { this.failed = true; this.failure = error; }
    this.probe?.fail(this.failure);
    return this.failure;
  }

  remainingMs() {
    if (this.failed) throw this.failure;
    const remaining = Math.floor(this.workDeadline - this.now());
    if (remaining <= 0) throw this.fail(new Error('stdio first case work deadline exhausted; cleanup reserve retained'));
    return remaining;
  }

  // setup / 构造也须在 run 内；晚到 continuation 必须再经 remainingMs 门，不能重开资源。
  async run(body, { signal } = {}) {
    if (this.started) throw new Error('FirstStdioBudget.run only permits one body');
    this.started = true;
    let timer;
    let onAbort;
    try {
      const remaining = this.remainingMs();
      const expired = new Promise((_, reject) => {
        const expire = (error) => reject(this.fail(error));
        timer = setTimeout(() => expire(new Error('stdio first case work deadline exceeded; cleanup reserve retained')), remaining);
        onAbort = () => expire(new Error('stdio first case cancelled; cleanup required'));
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
      });
      return await Promise.race([
        expired,
        Promise.resolve().then(() => { this.remainingMs(); return body(); }).then((value) => {
          this.remainingMs();
          return value;
        }),
      ]);
    } catch (error) {
      throw this.fail(error);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }

  async request(probe, method, params) {
    if (this.failed) throw this.failure;
    this.probe = probe;
    try {
      // 只可缩短请求自身上限，不能由剩余总时长反向扩大普通请求。
      const response = await probe.request(method, params, { remainingMs: this.remainingMs() });
      this.remainingMs();
      return response;
    } catch (error) {
      throw this.fail(error);
    }
  }
}

/** 仅隔离 spawn 前的诊断旁路；真实 spawn 的结果/异常原样交给调用方。 */
export function spawnWithDiagnostic(spawnFactory, diagnostic) {
  try { diagnostic?.('spawn-call'); } catch { /* 观察者不得阻断 spawn。 */ }
  return spawnFactory();
}
