import test from 'node:test';
import assert from 'node:assert/strict';
import { DshSessions } from '../dist/adapters/dsh/sessions.js';
import { DshRpc } from '../dist/adapters/dsh/rpc.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sentinel = 'https://private.invalid/?token=PRIVATE_SENTINEL; cookie=SECRET';

// 独立文件内串行替换 fetch；不改产品超时配置或真实宿主凭据。
for (const scenario of ['success', 'network', 'timeout', 'bad-json', 'body-read', 'missing-ok', 'explicit-error', '401-success', '401-bounded']) {
  test(`sessionPrompt 本地事实 / ${scenario}`, { timeout: 2_000 }, async () => {
    const originalFetch = globalThis.fetch;
    const requests = [];
    const facts = [];
    let refreshes = 0;
    let timeoutObserved = false;
    const auth = {
      async ensureReady() { return { baseUrl: 'http://synthetic.invalid', cookieHeader: 'synthetic-cookie' }; },
      async refresh() { refreshes++; },
    };
    const rpc = new DshRpc(auth, { requestTimeoutMs: 20 });
    const sessions = new DshSessions(rpc);
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      if (scenario.startsWith('401-') && (requests.length === 1 || scenario === '401-bounded')) {
        return new Response(sentinel, { status: 401 });
      }
      if (scenario === 'network') throw new Error(sentinel);
      if (scenario === 'timeout') {
        return await new Promise((_resolve, reject) => {
          // 保持一个有界 ref timer，避免只有 unref 的 AbortSignal 导致测试提前退场。
          const guard = setTimeout(() => reject(new Error('timeout guard')), 500);
          init.signal.addEventListener('abort', () => { timeoutObserved = true; clearTimeout(guard); reject(init.signal.reason); }, { once: true });
        });
      }
      if (scenario === 'body-read') return { ok: true, status: 200, async text() { throw new Error(sentinel); } };
      if (scenario === 'bad-json') return new Response(sentinel);
      const result = scenario === 'explicit-error'
        ? { ok: false, error: { code: 'SESSION_NOT_FOUND', message: sentinel, details: { token: sentinel } } }
        : scenario === 'missing-ok' ? { value: {} } : { ok: true, value: { preserved: true } };
      return new Response(JSON.stringify({ type: 'server-response', result }));
    };
    try {
      const call = sessions.sessionPrompt('synthetic-session', 'private content', 'queue', (fact) => facts.push(fact));
      const accepted = scenario === 'success' || scenario === '401-success';
      if (accepted) assert.deepEqual(await call, { preserved: true }, '适配器原成功值不改变');
      else await assert.rejects(call);
      assert.equal(requests.length, scenario.startsWith('401-') ? 2 : 1, '仅既有401允许一次重发');
      assert.equal(refreshes, scenario.startsWith('401-') ? 1 : 0);
      assert.equal(timeoutObserved, scenario === 'timeout', '超时分支必须由 RPC AbortSignal 触发，不靠测试 guard 放行');
      const requestId = requests[0].payload.args.request.requestId;
      assert.match(requestId, UUID);
      assert.ok(requests.every((request) => request.payload.args.request.requestId === requestId));
      if (requests.length === 2) assert.notEqual(requests[0].rpcId, requests[1].rpcId);
      assert.deepEqual(facts, [
        { requestId, deliveryState: 'unknown' },
        ...(accepted ? [{ requestId, deliveryState: 'accepted' }] : []),
      ]);
      assert.ok(!JSON.stringify(facts).includes('PRIVATE_SENTINEL'));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}
