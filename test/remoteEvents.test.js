/**
 * D40 测试：remote 事件流客户端 + 挂起卡片程序化应答。
 * 覆盖（全部合成/本地 mock，零真实 DSH 依赖）：
 * 1. 帧编解码：客户端发帧掩码/服务端帧解析、合包、半帧分片、126 扩展长度、ping→pong；
 * 2. ready 帧 → clientId；waterfall user-questions/request → 挂起缓存；
 * 3. answer()：信封构造（$events/result args 逐字段）+ 缓存未命中显性报错；
 * 4. 集成：mock remote.mux 完整链路（upgrade→open→ready→waterfall→HTTP 回传→ok）；
 * 5. IT05/O03（连接代与端口恢复）：401 一次刷新 / 连续 401 有界失败 / baseUrl 端口切换 /
 *    WS 断线换连接代（旧 eventId 行为明确、pending 不被清）/ 网络失败不自动重发写请求。
 * 实测基线：2026-10-19 B8/B9/B10 三连实证（UI×2 + 零 UI 程序化×1，worker 均唤醒至 completed）。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DshRemoteEvents } from '../dist/adapters/dsh/remoteEvents.js';
import { DshAuth } from '../dist/adapters/dsh/auth.js';
import { DshRpc, DshRpcError } from '../dist/adapters/dsh/rpc.js';
import { makeScratch } from './helpers.mjs';

/** 构造服务端→客户端帧（无掩码；测试发帧用） */
function serverFrame(opcode, payload, { fin = true } = {}) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([(fin ? 0x80 : 0) | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = (fin ? 0x80 : 0) | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = (fin ? 0x80 : 0) | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** 解析客户端→服务端帧（验证掩码与载荷） */
function decodeClientFrame(buf) {
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    len = buf.readUInt16BE(offset);
    offset += 2;
  } else if (len === 127) {
    len = Number(buf.readBigUInt64BE(offset));
    offset += 8;
  }
  const mask = masked ? buf.subarray(offset, offset + 4) : null;
  offset += masked ? 4 : 0;
  let payload = buf.subarray(offset, offset + len);
  if (mask !== null) {
    payload = Buffer.from(payload);
    for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
  }
  return { opcode, masked, payload: payload.toString('utf8') };
}

/** 假 rpc：记录 callOrThrow 调用，不真发网络 */
function makeFakeRpc() {
  const calls = [];
  return {
    calls,
    rpc: {
      async callOrThrow(method, args) {
        calls.push({ method, args });
        return {};
      },
    },
  };
}

/** 假 auth：ensureReady 直接回固定会话（不走网络） */
function makeFakeAuth() {
  return {
    async ensureReady() {
      return { baseUrl: 'http://127.0.0.1:1', cookieHeader: 'k=v' };
    },
    currentCookieHeader: 'k=v',
    currentCredentials: { port: 1, token: 't' },
    async refresh() {
      return { baseUrl: 'http://127.0.0.1:1', cookieHeader: 'k=v' };
    },
  };
}

/** 安全解析客户端帧（缓冲不足返回 null；mock 服务端用，防不完整帧抛错崩进程） */
function tryDecodeClientFrame(buf) {
  try {
    if (buf.length < 2) return null;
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
    offset += masked ? 4 : 0;
    if (buf.length < offset + len) return null;
    const mask = masked ? buf.subarray(offset - 4, offset) : null;
    let payload = buf.subarray(offset, offset + len);
    if (mask !== null) {
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    }
    return { opcode, masked, payload: payload.toString('utf8'), total: offset + len };
  } catch {
    return null;
  }
}

test('remoteEvents: 帧解析——单帧/合包/半帧分片/126 扩展长度（经 onData 驱动）', () => {
  const { rpc } = makeFakeRpc();
  const client = new DshRemoteEvents(rpc, makeFakeAuth());
  const captured = [];
  client.handleFrame = (frame) => captured.push(frame);

  // 单帧
  client.onData(serverFrame(1, Buffer.from('{"a":1}')));
  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0], { opcode: 1, payload: Buffer.from('{"a":1}') });
  assert.equal(client.buffer.length, 0, '帧被完整消费后缓冲必须清空');

  // 合包：两帧一个 chunk → 两次 handleFrame
  captured.length = 0;
  client.onData(Buffer.concat([serverFrame(1, Buffer.from('first')), serverFrame(1, Buffer.from('second'))]));
  assert.equal(captured.length, 2);
  assert.equal(captured[0].payload.toString(), 'first');
  assert.equal(captured[1].payload.toString(), 'second');

  // 半帧：首 chunk 只有头 3 字节（不足一帧），第二 chunk 补齐
  captured.length = 0;
  const full = serverFrame(1, Buffer.from('split-payload'));
  client.onData(full.subarray(0, 3));
  assert.equal(captured.length, 0, '不足一帧不得触发 handleFrame');
  assert.ok(client.buffer.length > 0, '半帧必须留在实例缓冲');
  client.onData(full.subarray(3));
  assert.equal(captured.length, 1);
  assert.equal(captured[0].payload.toString(), 'split-payload');

  // 126 扩展长度（payload 200 字节）
  captured.length = 0;
  client.onData(serverFrame(1, Buffer.alloc(200, 0x61)));
  assert.equal(captured.length, 1);
  assert.equal(captured[0].payload.length, 200);

  // ping 帧（opcode 9）→ handleFrame 应回 pong（socket mock 收 0xA 帧）
  const pinger = new DshRemoteEvents(rpc, makeFakeAuth());
  const writes = [];
  pinger.socket = { write: (b) => writes.push(b), end: () => {}, destroy: () => {} };
  pinger.handleFrame({ opcode: 9, payload: Buffer.from('hb') });
  assert.equal(writes.length, 1, 'ping 必须回一帧 pong');
  const pong = decodeClientFrame(writes[0]);
  assert.equal(pong.opcode, 0xa, '回帧 opcode 必须是 pong(10)');
  assert.equal(pong.payload, 'hb', 'pong 载荷同 ping');
  assert.equal(pong.masked, true, '客户端帧必须掩码（RFC6455）');

  // 客户端发帧构造：小载荷 2 字节头 + 4 字节掩码
  const sent = [];
  client.socket = { write: (b) => sent.push(b), end: () => {}, destroy: () => {} };
  client.sendFrame(1, Buffer.from('hi'));
  const out = decodeClientFrame(sent[0]);
  assert.equal(out.payload, 'hi');
  assert.equal(sent[0][0], 0x81, 'FIN+text opcode');
  assert.equal(sent[0][1], 0x82, 'mask 位 + len=2');
});

test('remoteEvents: ready 帧 → clientId；waterfall 帧 → 挂起缓存；噪声帧安全', () => {
  const { rpc } = makeFakeRpc();
  const client = new DshRemoteEvents(rpc, makeFakeAuth());

  // ready
  client.onText(JSON.stringify({ type: 'item', streamId: 's1', value: { type: 'ready', clientId: 'cid-ready', host: { home: 'C:\\x' } } }));
  assert.equal(client.currentClientId, 'cid-ready');

  // waterfall（B10 实战形态）
  const waterfall = {
    type: 'item',
    streamId: 's1',
    value: {
      type: 'waterfall',
      event: 'user-questions/request',
      eventId: 'evt-abc',
      agentId: 'session-xyz',
      request: {
        questions: [
          { id: 'q1', question: '选哪个？', header: 'h', options: [{ label: 'A：做' }, { label: 'B：不做' }], multiSelect: false },
        ],
      },
    },
  };
  client.onText(JSON.stringify(waterfall));
  const pending = client.getPending('session-xyz');
  assert.ok(pending !== undefined, 'waterfall 帧必须进挂起缓存');
  assert.equal(pending.eventId, 'evt-abc');
  assert.equal(pending.agentId, 'session-xyz');
  assert.equal(pending.questions.length, 1);
  assert.equal(pending.questions[0].id, 'q1');

  // 非 JSON / 非 object / 缺 value 的帧不得崩
  client.onText('not-json');
  client.onText(JSON.stringify([1, 2, 3]));
  client.onText(JSON.stringify({ type: 'item' }));
  client.onText(JSON.stringify({ type: 'item', value: { type: 'unknown-kind' } }));
  assert.equal(client.currentClientId, 'cid-ready', '噪声帧不得破坏已有状态');
});

test('remoteEvents: answer() 信封构造 + 缓存未命中显性报错', async () => {
  const fake = makeFakeRpc();
  const client = new DshRemoteEvents(fake.rpc, makeFakeAuth());
  client.clientId = 'cid-x';

  // 缓存未命中 → 抛错（未问即投的第一道防线之外的结构性失败）
  await assert.rejects(
    () => client.answer('session-none', [{ id: 'q1', selected: ['A'] }]),
    /没有挂起中的 ask_user_question/,
  );

  // 塞挂起（经 waterfall 帧）
  client.onText(JSON.stringify({
    type: 'item',
    value: {
      type: 'waterfall',
      event: 'user-questions/request',
      eventId: 'evt-777',
      agentId: 'session-target',
      request: { questions: [{ id: 'q1', question: 'x', options: [{ label: 'A' }, { label: 'B' }] }] },
    },
  }));

  await client.answer('session-target', [{ id: 'q1', selected: ['A'] }]);
  assert.equal(fake.calls.length, 1, 'answer 必须走一次 $events/result');
  const call = fake.calls[0];
  assert.equal(call.method, '$events/result');
  assert.deepEqual(call.args, {
    clientId: 'cid-x',
    eventId: 'evt-777',
    outcome: { kind: 'result', value: { answers: [{ id: 'q1', selected: ['A'] }] } },
  });
  assert.equal(client.getPending('session-target'), undefined, '回传成功后缓存即清（eventId 一次性）');
});

// IT04/O01：旧 RPC 的完成与下一张卡到达交错；经真实 onText 缓存入口，不直接塞 Map。
for (const succeeds of [true, false]) {
  for (const replacement of ['none', 'new-event', 'same-event']) {
    const replaced = replacement === 'new-event';
    test(`IT04/O01: deferred RPC ${succeeds ? '成功' : '失败'} / ${replacement}`, async () => {
      const calls = [];
      let resolveRpc;
      let rejectRpc;
      const deferred = new Promise((resolve, reject) => { resolveRpc = resolve; rejectRpc = reject; });
      const failure = new Error('controlled RPC failure');
      const client = new DshRemoteEvents({
        callOrThrow(method, args) {
          calls.push({ method, args });
          return calls.length === 1 ? deferred : Promise.resolve({});
        },
      }, makeFakeAuth());
      const receive = (value) => client.onText(JSON.stringify({ type: 'item', value }));
      const card = (eventId, agentId = 'session-race') => receive({
        type: 'waterfall', event: 'user-questions/request', eventId, agentId,
        request: { questions: [{ id: 'q1', question: '选？', options: [{ label: 'A' }] }] },
      });
      receive({ type: 'ready', clientId: 'cid-race' });
      card('evt-old');
      card('evt-unrelated', 'session-unrelated');
      const old = client.getPending('session-race');
      const unrelated = client.getPending('session-unrelated');
      const answers = [{ id: 'q1', selected: ['A'] }];
      const inFlight = client.answer('session-race', answers);
      // 先登记拒绝观察，避免受控 reject 成为未处理拒绝。
      const observed = succeeds ? inFlight : assert.rejects(inFlight, (error) => error === failure);
      assert.equal(calls.length, 1, '旧 RPC 已发出但尚未返回');
      assert.equal(client.getPending('session-race'), old);
      if (replacement !== 'none') card(replaced ? 'evt-new' : 'evt-old');
      const current = client.getPending('session-race');
      if (replacement !== 'none') assert.notEqual(current, old, 'onText同eventId重发也须生成新快照对象');
      assert.equal(current.eventId, replaced ? 'evt-new' : 'evt-old');
      if (succeeds) resolveRpc({});
      else rejectRpc(failure);
      await observed;
      assert.deepEqual(calls[0], { method: '$events/result', args: {
        clientId: 'cid-race', eventId: 'evt-old', outcome: { kind: 'result', value: { answers } },
      } });
      assert.equal(client.getPending('session-unrelated'), unrelated, '不得清其他会话');
      if (succeeds && !replaced) {
        assert.equal(client.getPending('session-race'), undefined, '同 event 成功才消费');
      } else {
        assert.equal(client.getPending('session-race'), current, '失败或新卡均保留有效快照');
        await client.answer('session-race', answers);
        assert.equal(calls[1].args.eventId, replaced ? 'evt-new' : 'evt-old', '保留卡仍可答');
        assert.equal(client.getPending('session-race'), undefined);
      }
      assert.equal(calls.length, succeeds && !replaced ? 1 : 2, '不得偷偷重试旧 RPC');
      client.stop();
    });
  }
}

/* ================================================================== *
 * IT05 / O03：连接代与端口恢复（纯合成用例，只加测试、不改产品代码）
 * 方案原文（.agents/session/SwarmOps-整体审查与持续QA改造方案-2026-10-19.md，O03 行与 IT05 行）：
 *   rpc 网络失败不 refresh；auth 已有 cookie 复用 baseUrl；remote 重连复用 ensureReady，
 *   onClose 清 clientId 但留 pending；不能擅自清空所有 pending，也不能网络失败自动重发写请求。
 *
 * 【位置约束（2026-10-22 返修）】本区块**必须**排在文件末尾「remoteEvents 集成」用例之前。
 *   那条既有用例在 finally 里 destroy 了 undici 全局 dispatcher
 *   （globalThis[Symbol.for('undici.globalDispatcher.1')]）。诊断探针实测
 *   （tmp/probe-20261022-undici-dispatcher.cjs、tmp/probe-20261022-undici-reset-symbol.cjs）：
 *   销毁后同进程内再 fetch 一律 `TypeError: fetch failed`，连删除该符号键也无法恢复
 *   （undici 模块内部仍持有已销毁实例）。因此凡走 DshAuth/DshRpc（=fetch）的用例只要排在它
 *   之后就必然失败或挂起——这是首版 IT05 用例不收敛的根因之一。
 *
 * 【收敛纪律（2026-10-22 返修）】
 *   1. 每条用例都带显式 `{ timeout }`：超时即"超时失败"，永远不会永久挂起；
 *   2. 一切等待都是**事件驱动 + 有界超时**（`within` = Promise.race + 必清定时器）：
 *      无固定 sleep、无长窗口轮询；断线由服务端 `socket.end()` 触发、由客户端 onClose 事件确认；
 *   3. 所有 server / upgrade socket / client 句柄在该用例 finally 中按序回收（`makeReaper`）；
 *   4. 本区块**不** destroy 全局 dispatcher（交给文件末尾既有用例统一回收），只关自己开的
 *      server（`closeAllConnections()` + `close()`，2s 有界）；
 *   5. 文件级安全带：所有回收动作同时登记进 `it05Residual`，由 `after()` 兜底再收一遍——
 *      即使某条用例被 runner 超时中断（finally 未执行），句柄也不会残留到进程退出之后。
 * ================================================================== */

/** 文件级兜底回收池：after() 会再收一遍（各回收动作均幂等） */
const it05Residual = new Set();
after(async () => {
  for (const reap of [...it05Residual]) {
    try {
      await reap();
    } catch {
      /* 兜底回收异常一律静默：不得影响用例结论 */
    }
  }
  it05Residual.clear();
});

/** 有界 deferred：由事件回调 resolve，等待侧一律经 within() 加超时 */
function it05Deferred() {
  const box = { settled: false };
  box.promise = new Promise((resolve) => {
    box.resolve = () => {
      box.settled = true;
      resolve();
    };
  });
  return box;
}

/** 事件驱动等待 + 有界超时（定时器在 finally 必清，不留句柄）；超时抛明确错误 */
async function within(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`等待超时（${timeoutMs}ms）：${label}`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** 用例级资源回收器：按登记顺序回收，单项失败不掩盖用例结论；同时登记进文件级兜底池 */
function makeReaper() {
  const tasks = [];
  return {
    add(task) {
      tasks.push(task);
      it05Residual.add(task);
    },
    async reap() {
      for (const task of tasks) {
        try {
          await task();
        } catch {
          /* 回收异常不得掩盖用例结论 */
        }
      }
    },
  };
}

/** 关 server（含已 upgrade 的连接）：closeAllConnections + close，2s 有界，绝不无限等 */
async function closeServer(server) {
  try {
    server.closeAllConnections?.();
    await within(new Promise((resolve) => server.close(() => resolve())), 2000, 'mock server close');
  } catch {
    /* 未监听/已关闭：不影响结论 */
  }
}

/** 起监听并返回端口（listen 失败直接冒泡，避免用例静默挂起） */
async function listenLocal(server) {
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return server.address().port;
}

/** 成功信封（DSH server-response 形态） */
function replyOk(res, value = {}) {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ type: 'server-response', result: { ok: true, value } }));
}

/** 应用层失败信封（ok=false → rpc.callOrThrow 抛 DshRpcError） */
function replyRpcError(res, code) {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ type: 'server-response', result: { ok: false, error: { code, message: 'synthetic' } } }));
}

/** 401（未授权，rpc 层自愈入口） */
function replyUnauthorized(res) {
  res.writeHead(401);
  res.end('unauthorized');
}

/**
 * 最小 DSH web mock（IT05 专用，复用既有 auth 链路：GET /?token= → 303 + Set-Cookie）。
 * - cookieFor(tokenGets) 决定本次建会话下发的 cookie 值（模拟 DSH 重启后 token/cookie 变更）；
 * - onRpc({method, body, cookie, attempt, res}) 决定每个 POST /api/<method> 的响应；
 * - state.rpcCounts / rpcCalls 记录上游真实收到的写请求次数与现场（"不自动重发"的硬证据）；
 * - 返回的 close() 由用例的 reaper 回收。
 */
async function startMockDsh({ cookieFor = () => 'dsh-auth-1', onRpc }) {
  const state = { tokenGets: 0, rpcCounts: {}, rpcCalls: [], port: 0 };
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && url.startsWith('/?token=')) {
      state.tokenGets += 1;
      res.writeHead(303, {
        'set-cookie': [`dsh-auth-test=${cookieFor(state.tokenGets)}; Path=/; HttpOnly`],
        location: '/',
      });
      res.end();
      return;
    }
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('ok');
      return;
    }
    if (req.method === 'POST' && url.startsWith('/api/')) {
      const method = url.slice('/api/'.length);
      state.rpcCounts[method] = (state.rpcCounts[method] ?? 0) + 1;
      const attempt = state.rpcCounts[method];
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
        const cookie = req.headers['cookie'] ?? '';
        state.rpcCalls.push({ method, body, cookie, attempt });
        onRpc({ method, body, cookie, attempt, res, req });
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  state.port = server.address().port;
  return { server, state, port: state.port, close: () => closeServer(server) };
}

/** 写单行假 harness.log（auth 解析源，形态对齐 MockDshServer.writeHarnessLog） */
function writeWebLine(logPath, port, token = 'mock-token-0123456789abcdef') {
  writeFileSync(logPath, `2026-10-22T00:00:00.000Z [info] dsh web: http://127.0.0.1:${port}/?token=${token}\n`, 'utf8');
}

test('IT05/O03-a: 401 一次刷新后成功——只刷新一次，写请求恰好重发一次（POST 计数=2）', { timeout: 10_000 }, async () => {
  const scratch = makeScratch('it05-401-once');
  const reaper = makeReaper();
  const mock = await startMockDsh({
    // 首次建会话发旧 cookie；刷新（重新解析 token + 重建会话）后发新 cookie
    cookieFor: (n) => (n === 1 ? 'stale-cookie' : 'fresh-cookie'),
    onRpc: ({ res, cookie }) => {
      if (!cookie.includes('dsh-auth-test=fresh-cookie')) {
        replyUnauthorized(res); // 旧凭据过期：401
        return;
      }
      replyOk(res, { renamed: true });
    },
  });
  reaper.add(mock.close);
  const logPath = join(scratch, 'harness.log');
  writeWebLine(logPath, mock.port);

  const auth = new DshAuth({ harnessLogPath: logPath });
  let refreshCount = 0;
  const realRefresh = auth.refresh.bind(auth);
  auth.refresh = async () => {
    refreshCount += 1;
    return await realRefresh();
  };
  const rpc = new DshRpc(auth);
  try {
    const result = await rpc.call('session/rename', { request: { title: '中文标题-401' } });

    assert.equal(result.ok, true, '刷新后重发必须拿到成功信封');
    assert.deepEqual(result.value, { renamed: true });
    assert.equal(refreshCount, 1, '401 只能触发一次 refresh（不得反复刷新）');
    assert.equal(mock.state.tokenGets, 2, '建会话次数=2（首次 ensureReady + 刷新重建各一次），不重复建会话');
    assert.equal(
      mock.state.rpcCounts['session/rename'],
      2,
      '写请求上游 POST 计数=2（首次 401 + 一次原样重发），不得自动重发第二次',
    );

    const [first, retry] = mock.state.rpcCalls;
    assert.ok(!first.cookie.includes('fresh-cookie'), '首个请求带的是刷新前旧 cookie');
    assert.ok(retry.cookie.includes('fresh-cookie'), '重发必须带刷新后的新 cookie（证明 refresh 真的重建了会话）');
    assert.equal(retry.body.type, 'client-request');
    assert.equal(retry.body.method, 'session/rename');
    assert.deepEqual(retry.body.payload.args, first.body.payload.args, '"原样重发"：args 逐字段一致');
  } finally {
    await reaper.reap();
  }
});

test('IT05/O03-b: 连续 401（刷新后仍 401）——有界失败，错误可解释，不无限重试', { timeout: 10_000 }, async () => {
  const scratch = makeScratch('it05-401-loop');
  const reaper = makeReaper();
  const mock = await startMockDsh({ onRpc: ({ res }) => replyUnauthorized(res) });
  reaper.add(mock.close);
  const logPath = join(scratch, 'harness.log');
  writeWebLine(logPath, mock.port);

  const auth = new DshAuth({ harnessLogPath: logPath });
  let refreshCount = 0;
  const realRefresh = auth.refresh.bind(auth);
  auth.refresh = async () => {
    refreshCount += 1;
    return await realRefresh();
  };
  const rpc = new DshRpc(auth);
  try {
    let error;
    try {
      await rpc.call('session/rename', { request: { title: '仍 401' } });
      assert.fail('刷新后仍 401 必须抛错（不得静默成功）');
    } catch (err) {
      error = err;
    }

    assert.ok(error instanceof DshRpcError, '必须是可被判别的 DshRpcError');
    assert.equal(error.httpStatus, 401, '错误里带得住 httpStatus=401（调用方可分支）');
    assert.equal(error.method, 'session/rename');
    assert.match(error.message, /401/, '错误文案须点明 401');
    assert.match(error.message, /session\/rename/, '错误文案须点明失败的方法');
    assert.equal(refreshCount, 1, '有界：刷新只做一次');
    assert.equal(mock.state.rpcCounts['session/rename'], 2, '有界：写请求最多两次（首次 + 自愈重发一次），不无限重试');
    assert.equal(mock.state.tokenGets, 2, '有界：建会话最多两次');
  } finally {
    await reaper.reap();
  }
});

test('IT05/O03-c: 端口变化——网络失败不 refresh 不重发；refresh 重定位端口后继续成功且不重复写', { timeout: 15_000 }, async () => {
  const scratch = makeScratch('it05-port-change');
  const reaper = makeReaper();
  const mockA = await startMockDsh({ onRpc: ({ res }) => replyOk(res, { served: 'A' }) });
  reaper.add(mockA.close);
  const mockB = await startMockDsh({ onRpc: ({ res }) => replyOk(res, { served: 'B' }) });
  reaper.add(mockB.close);
  const logPath = join(scratch, 'harness.log');
  const line = (port) => `2026-10-22T00:00:00.000Z [info] dsh web: http://127.0.0.1:${port}/?token=mock-token-0123456789abcdef\n`;
  writeFileSync(logPath, line(mockA.port), 'utf8');

  const auth = new DshAuth({ harnessLogPath: logPath });
  let refreshCount = 0;
  const realRefresh = auth.refresh.bind(auth);
  auth.refresh = async () => {
    refreshCount += 1;
    return await realRefresh();
  };
  const rpc = new DshRpc(auth);
  try {
    // ① 旧端口上先跑通一次写（逻辑一次 = 上游一次）
    assert.deepEqual(await rpc.callOrThrow('session/rename', { request: { title: 'A' } }), { served: 'A' });
    assert.equal(mockA.state.rpcCounts['session/rename'], 1);

    // ② DSH 重启：旧端口关闭 + harness.log 追加新端口行（auth 永远取"最后一条"）
    await mockA.close();
    writeFileSync(logPath, line(mockA.port) + line(mockB.port), 'utf8');

    // ③ 现状（与方案期望的差异点①）：已有 cookie 时 ensureReady 直接复用，**不会**重读日志重定位端口
    const stale = await auth.ensureReady();
    assert.equal(
      stale.baseUrl,
      `http://127.0.0.1:${mockA.port}`,
      '现状：cookie 复用优先——ensureReady 不重新定位端口，baseUrl 仍指向旧端口',
    );

    // ④ 撞死端口的写请求：网络层失败，可解释；且不 refresh、不自动重发/改道（M7-O03 期望）
    let netError;
    try {
      await rpc.call('session/rename', { request: { title: 'A' } });
      assert.fail('旧端口已关，写请求必须失败（不得静默成功）');
    } catch (err) {
      netError = err;
    }
    assert.ok(netError instanceof DshRpcError);
    assert.match(netError.message, /网络\/连接错误/, '网络失败文案须与 401/HTTP 错误可分');
    assert.equal(netError.httpStatus, undefined, '网络失败不属于 HTTP 状态失败');
    assert.equal(refreshCount, 0, '网络失败不得触发 token 刷新（rpc 网络失败不 refresh）');
    assert.equal(mockA.state.rpcCounts['session/rename'], 1, '失败那次没落到旧端口（连接被拒），计数不变');
    assert.equal(
      mockB.state.rpcCounts['session/rename'] ?? 0,
      0,
      '网络失败不得自动改道/重发到新端口（写请求绝不自动重放）',
    );

    // ⑤ 刷新后端口重新定位成功（refresh 是端口恢复的唯一路径）
    const fresh = await auth.refresh();
    assert.equal(fresh.baseUrl, `http://127.0.0.1:${mockB.port}`, 'refresh 必须重解析最后一条 dsh web 行');
    assert.equal(auth.currentCredentials.port, mockB.port);
    assert.equal((await auth.ensureReady()).baseUrl, `http://127.0.0.1:${mockB.port}`, '刷新后 ensureReady 复用新 baseUrl');

    // ⑥ 继续写：新端口恰好一次，不重复写
    assert.deepEqual(await rpc.callOrThrow('session/rename', { request: { title: 'B' } }), { served: 'B' });
    assert.equal(mockB.state.rpcCounts['session/rename'], 1, '一轮逻辑写 = 新端口一次 POST');
    assert.equal(mockA.state.rpcCounts['session/rename'], 1, '旧端口不得被二次触达');
  } finally {
    await reaper.reap();
  }
});

test('IT05/O03-d2: onClose 清 clientId/streamId 但留 pending；缺连接代时 answer 拒绝且零写请求', { timeout: 5000 }, async () => {
  const calls = [];
  const client = new DshRemoteEvents(
    {
      async callOrThrow(method, args) {
        calls.push({ method, args });
        return {};
      },
    },
    makeFakeAuth(),
  );

  client.onText(JSON.stringify({ type: 'item', value: { type: 'ready', clientId: 'gen-x' } }));
  client.onText(JSON.stringify({
    type: 'item',
    value: {
      type: 'waterfall',
      event: 'user-questions/request',
      eventId: 'evt-keep',
      agentId: 'session-k',
      request: { questions: [{ id: 'q1', question: '选？', options: [{ label: 'A' }] }] },
    },
  }));
  assert.equal(client.currentClientId, 'gen-x');
  assert.equal(client.getPending('session-k').eventId, 'evt-keep');
  const receivedAt = client.getPending('session-k').receivedAt;

  // 断线：started=false → onClose 不触发重连，只做状态清理（可直接观测，无网络、无定时器）
  client.onClose(() => {});

  assert.equal(client.currentClientId, null, 'onClose 必须清 clientId（连接代作废，旧代不得继续用）');
  assert.equal(client.streamId, null, 'onClose 必须清 streamId');
  const kept = client.getPending('session-k');
  assert.ok(kept !== undefined, 'onClose 不得清空 pending（挂起请求的 eventId 只能从长连接缓存里取）');
  assert.equal(kept.eventId, 'evt-keep');
  assert.equal(kept.receivedAt, receivedAt, '保留的是原始挂起快照，不得被连接事件改写');

  // 连接代缺失期间的 answer：立即拒绝、零写请求、pending 仍在（断线不吞挂起，也不乱发写）
  await assert.rejects(
    () => client.answer('session-k', [{ id: 'q1', selected: ['A'] }]),
    /未就绪/,
  );
  assert.equal(calls.length, 0, 'clientId 缺失时不得发任何 $events/result（网络失败不自动重发的前提）');
  assert.ok(client.getPending('session-k') !== undefined, '拒绝后 pending 必须保留，允许重连后再答');
});

test('IT05/O03-d: WS 断线换连接代——clientId 换新、旧 pending 保留、旧 eventId 在新代下明确报错且不清缓存', { timeout: 15_000 }, async () => {
  const scratch = makeScratch('it05-reconnect');
  const reaper = makeReaper();
  const upgradeSockets = [];
  /** 每代签发的 clientId（按连接顺序） */
  const generations = [];
  /** 服务端按"代"签发 eventId：旧代 eventId 在新代请求下必然不被认可 */
  const issued = { 'gen-1': 'evt-old', 'gen-2': 'evt-new' };
  const resultPosts = [];
  /** 客户端侧事件（全部由 onText/onClose 钩子兑现：事件驱动，不轮询、不 sleep） */
  const firstGeneration = it05Deferred();
  const disconnected = it05Deferred();
  const secondGeneration = it05Deferred();

  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && url.startsWith('/?token=')) {
      res.writeHead(303, { 'set-cookie': ['dsh-auth-test=abcdef123456; Path=/; HttpOnly'], location: '/' });
      res.end();
      return;
    }
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200);
      res.end('ok');
      return;
    }
    if (req.method === 'POST' && url === '/api/$events/result') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        const args = JSON.parse(raw).payload.args;
        resultPosts.push(args);
        // 代校验：clientId 与 eventId 必须同代，否则上游拒收（真实 harness 的一次性 eventId 语义）
        if (issued[args.clientId] !== args.eventId) {
          replyRpcError(res, 'EVENT_NOT_FOUND');
          return;
        }
        replyOk(res);
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  server.on('upgrade', (req, socket) => {
    upgradeSockets.push(socket);
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('error', () => {});
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const frame = tryDecodeClientFrame(buffer);
        if (frame === null) break;
        buffer = buffer.subarray(frame.total);
        if (frame.opcode !== 1) continue;
        let msg;
        try {
          msg = JSON.parse(frame.payload);
        } catch {
          continue;
        }
        if (msg.type !== 'open') continue;
        const clientId = `gen-${generations.length + 1}`;
        generations.push(clientId);
        socket.write(serverFrame(1, Buffer.from(JSON.stringify({
          type: 'item', streamId: msg.streamId, value: { type: 'ready', clientId },
        }))));
        const agentId = clientId === 'gen-1' ? 'session-glue' : 'session-other';
        socket.write(serverFrame(1, Buffer.from(JSON.stringify({
          type: 'item',
          streamId: msg.streamId,
          value: {
            type: 'waterfall',
            event: 'user-questions/request',
            eventId: issued[clientId],
            agentId,
            request: { questions: [{ id: 'q1', question: '选？', options: [{ label: 'A' }, { label: 'B' }] }] },
          },
        }))));
        if (clientId === 'gen-1') {
          // 第 1 代由服务端主动断流：end() 保证已写帧先送达再 FIN（无 sleep、无 destroy 抢跑）
          socket.end();
        }
      }
    });
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  const logPath = join(scratch, 'harness.log');
  writeWebLine(logPath, port);

  const auth = new DshAuth({ harnessLogPath: logPath });
  const rpc = new DshRpc(auth);
  const client = new DshRemoteEvents(rpc, auth);

  // 回收顺序：先停客户端（清重连定时器/socket）→ 再断 upgrade socket → 最后关 server
  reaper.add(() => client.stop());
  reaper.add(async () => {
    for (const socket of upgradeSockets) {
      try {
        socket.destroy();
      } catch { /* 已断则静默 */ }
    }
  });
  reaper.add(() => closeServer(server));

  // 事件钩子：沿用本文件既有手法（既有用例已直接改写实例方法/字段：client.handleFrame / client.clientId）
  const realOnText = client.onText.bind(client);
  client.onText = (text) => {
    realOnText(text);
    if (client.currentClientId === 'gen-1' && client.getPending('session-glue') !== undefined) firstGeneration.resolve();
    if (client.currentClientId === 'gen-2' && client.getPending('session-other') !== undefined) secondGeneration.resolve();
  };
  const realOnClose = client.onClose.bind(client);
  client.onClose = (resolveConnectOnce) => {
    realOnClose(resolveConnectOnce);
    disconnected.resolve();
  };

  try {
    client.start();

    // ① 第 1 代就绪 + 挂起进缓存（等事件，不轮询）
    await within(firstGeneration.promise, 5000, '第 1 代 ready + waterfall 抵达客户端');
    const oldPending = client.getPending('session-glue');
    assert.equal(oldPending.eventId, 'evt-old');
    assert.equal(resultPosts.length, 0, '断线前后都不得有"猜答案"式的写请求');

    // ② 断线事件（服务端 end 触发客户端 close → onClose 清连接代）
    await within(disconnected.promise, 3000, '第 1 代断线（客户端 onClose）');

    // ③ 第 2 代 clientId 生效（等 ready+waterfall 事件，不轮询）
    //    三段等待合计 5+3+6=14s < 本用例 timeout 15s：任何等待失败都先由 within 抛出可读错误，
    //    而不是被 runner 超时截断（保证"失败即超时失败"，且错误可定位到具体阶段）
    await within(secondGeneration.promise, 6000, '第 2 代 ready + waterfall 抵达客户端');
    assert.deepEqual(generations, ['gen-1', 'gen-2'], '客户端恰好换代一次（不风暴重连）');
    assert.equal(client.currentClientId, 'gen-2', '新 clientId 必须被采用');

    // ④ 断线不清空 pending：旧代挂起仍在，且快照未被改写
    const survived = client.getPending('session-glue');
    assert.ok(survived !== undefined, 'onClose 只清 clientId/streamId，不得清 pending');
    assert.equal(survived.eventId, 'evt-old');
    assert.equal(survived.receivedAt, oldPending.receivedAt, '旧挂起快照保持原样（不重收、不伪造）');

    // ⑤ 旧 eventId 在新连接代下：行为必须可判定——现状=上游明确拒收，抛可解释错误
    let answerError;
    try {
      await client.answer('session-glue', [{ id: 'q1', selected: ['A'] }]);
      assert.fail('旧代 eventId 在新 clientId 下必须失败（若真能成功，应改断言为"仍有效"）');
    } catch (err) {
      answerError = err;
    }
    assert.ok(answerError instanceof DshRpcError, '失败必须浮出 DshRpcError（可解释、可审计）');
    assert.match(answerError.message, /EVENT_NOT_FOUND/, '错误码须可判定（本次为上游 EVENT_NOT_FOUND）');
    assert.equal(answerError.method, '$events/result');
    assert.equal(resultPosts.length, 1, '失败的那次写只发一次，不自动重发');
    assert.deepEqual(resultPosts[0], {
      clientId: 'gen-2',
      eventId: 'evt-old',
      outcome: { kind: 'result', value: { answers: [{ id: 'q1', selected: ['A'] }] } },
    }, '现状：answer 用"当前代 clientId + 旧代 eventId"组合回传（实现不做代配对校验，交给上游裁决）');
    assert.ok(client.getPending('session-glue') !== undefined, '写失败不得清 pending（缓存只在成功兑现后清）');

    // ⑥ 新代自己签发的 eventId 正常可用（连接代恢复的完整闭环）
    await client.answer('session-other', [{ id: 'q1', selected: ['B'] }]);
    assert.equal(client.getPending('session-other'), undefined, '成功后缓存即清');
    assert.equal(resultPosts.length, 2, '总共两条写请求（失败一次 + 成功一次），无自动补发');
    assert.deepEqual(resultPosts[1], {
      clientId: 'gen-2',
      eventId: 'evt-new',
      outcome: { kind: 'result', value: { answers: [{ id: 'q1', selected: ['B'] }] } },
    });
  } finally {
    await reaper.reap();
  }
});

test('IT05/O03-e: 网络失败不自动重发写请求——写 RPC 恰好发一次，且不触发 refresh', { timeout: 10_000 }, async () => {
  const scratch = makeScratch('it05-net-fail');
  const reaper = makeReaper();
  const mock = await startMockDsh({
    onRpc: ({ method, res }) => {
      if (method !== 'session/rename') {
        replyOk(res);
        return;
      }
      // 读完请求体后直接掐断连接：这是网络层失败（不是 HTTP 错误、不是 401）
      res.socket.destroy();
    },
  });
  reaper.add(mock.close);
  const logPath = join(scratch, 'harness.log');
  writeWebLine(logPath, mock.port);

  const auth = new DshAuth({ harnessLogPath: logPath });
  let refreshCount = 0;
  const realRefresh = auth.refresh.bind(auth);
  auth.refresh = async () => {
    refreshCount += 1;
    return await realRefresh();
  };
  const rpc = new DshRpc(auth);
  try {
    let error;
    try {
      await rpc.call('session/rename', { request: { title: '断连写' } });
      assert.fail('连接被掐断后写请求必须失败（不得静默成功）');
    } catch (err) {
      error = err;
    }

    assert.ok(error instanceof DshRpcError);
    assert.match(error.message, /网络\/连接错误/, '错误文案须区分"网络/连接错误"');
    assert.equal(error.httpStatus, undefined, '网络中断不是 HTTP 状态码失败');
    assert.equal(mock.state.rpcCounts['session/rename'], 1, '上游只收到一次写请求（失败后绝不自动重发）');
    assert.equal(mock.state.rpcCalls.length, 1, '整轮只有一次上游写触达');
    assert.equal(mock.state.rpcCalls[0].body.type, 'client-request');
    assert.equal(refreshCount, 0, '网络失败不得触发 token 刷新（401 才刷新）');
    assert.equal(mock.state.tokenGets, 1, '网络失败不得重建会话（不额外 GET /?token=）');
  } finally {
    await reaper.reap();
  }
});

test('IT05/O03-f: 连续失败达阈值只刷一次 refresh——端口恢复后连上拿到 clientId、全程零写 RPC（含刷新失败有界）', { timeout: 35_000 }, async () => {
  const scratch = makeScratch('it05-refresh-recover');
  const reaper = makeReaper();
  const logPath = join(scratch, 'harness.log');

  /* 阶段 A 的"旧端口"：能建会话，但拒绝 mux upgrade → connectOnce 连续失败（连接层错误，拿不到 401） */
  const refusingPosts = [];
  const refusing = createServer((req, res) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && url.startsWith('/?token=')) {
      res.writeHead(303, { 'set-cookie': ['dsh-auth-test=refusing-cookie; Path=/; HttpOnly'], location: '/' });
      res.end();
      return;
    }
    if (req.method === 'POST') refusingPosts.push(`${req.method} ${url}`);
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200);
      res.end('ok');
      return;
    }
    res.writeHead(404);
    res.end('no remote.mux here');
  });
  refusing.on('upgrade', (req, socket) => {
    refusingPosts.push(`UPGRADE ${req.url}`);
    socket.destroy(); // 握手即断：connectOnce 立即失败（不依赖 10s 超时兜底）
  });
  const refusingPort = await listenLocal(refusing);

  /* 阶段 A 的"新端口"：可升级的 mux，只下发 ready（拿到 clientId 即达标） */
  const liveSockets = [];
  const livePosts = [];
  const liveMux = [];
  const live = createServer((req, res) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && url.startsWith('/?token=')) {
      res.writeHead(303, { 'set-cookie': ['dsh-auth-test=live-cookie; Path=/; HttpOnly'], location: '/' });
      res.end();
      return;
    }
    if (req.method === 'POST') livePosts.push(`${req.method} ${url}`);
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200);
      res.end('ok');
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  live.on('upgrade', (req, socket) => {
    liveSockets.push(socket);
    socket.on('error', () => {});
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const frame = tryDecodeClientFrame(buffer);
        if (frame === null) break;
        buffer = buffer.subarray(frame.total);
        if (frame.opcode !== 1) continue;
        let msg;
        try {
          msg = JSON.parse(frame.payload);
        } catch {
          continue;
        }
        if (msg.type !== 'open') continue;
        liveMux.push('gen-live');
        socket.write(serverFrame(1, Buffer.from(JSON.stringify({
          type: 'item', streamId: msg.streamId, value: { type: 'ready', clientId: 'gen-live' },
        }))));
      }
    });
  });
  const livePort = await listenLocal(live);

  /* 阶段 B 的"死端口"：绑定后立刻释放 → 后续连接一律 ECONNREFUSED（refresh 也必失败） */
  const deadProbe = createServer(() => {});
  const deadPort = await listenLocal(deadProbe);
  await closeServer(deadProbe);

  writeWebLine(logPath, refusingPort); // 阶段 A 起点：日志指向"旧端口"

  /* 阶段 A 客户端：refresh 时把日志切到新端口，模拟"重连退避期间 DSH 已重启到新端口" */
  const authA = new DshAuth({ harnessLogPath: logPath });
  let refreshCountA = 0;
  let ensureReadyA = 0;
  const refreshA = it05Deferred();
  const clientIdA = it05Deferred();
  const realRefreshA = authA.refresh.bind(authA);
  const realEnsureReadyA = authA.ensureReady.bind(authA);
  authA.ensureReady = async () => {
    ensureReadyA += 1;
    return await realEnsureReadyA();
  };
  authA.refresh = async () => {
    refreshCountA += 1;
    writeWebLine(logPath, livePort); // 刷新读到的日志此刻已指向可用端口
    try {
      return await realRefreshA();
    } finally {
      refreshA.resolve();
    }
  };
  const clientA = new DshRemoteEvents(new DshRpc(authA), authA);
  const realOnTextA = clientA.onText.bind(clientA);
  clientA.onText = (text) => {
    realOnTextA(text);
    if (clientA.currentClientId === 'gen-live') clientIdA.resolve();
  };

  /* 阶段 B 客户端：日志恒定指向死端口（refresh 必失败），用于验证"有界 + 不抛" */
  const authB = new DshAuth({ harnessLogPath: logPath });
  let refreshCountB = 0;
  let attemptsB = 0;
  const refreshBFailed = it05Deferred();
  const attemptB4 = it05Deferred();
  const realRefreshB = authB.refresh.bind(authB);
  const realEnsureReadyB = authB.ensureReady.bind(authB);
  authB.ensureReady = async () => {
    attemptsB += 1;
    if (attemptsB >= 4) attemptB4.resolve();
    return await realEnsureReadyB();
  };
  authB.refresh = async () => {
    refreshCountB += 1;
    try {
      return await realRefreshB();
    } catch (err) {
      refreshBFailed.resolve(err);
      throw err; // 交回产品：产品必须自己吞掉，否则重连循环会死、第 4 次尝试不会发生
    }
  };
  const clientB = new DshRemoteEvents(new DshRpc(authB), authB);

  // 回收顺序：先停两个客户端（清重连定时器/socket）→ 再断 upgrade socket → 最后关 server
  reaper.add(async () => {
    clientA.stop();
    clientB.stop();
    for (const socket of liveSockets) {
      try {
        socket.destroy();
      } catch { /* 已断则静默 */ }
    }
    await closeServer(refusing);
    await closeServer(live);
  });

  try {
    clientA.start();

    // ① 达到阈值后恰好刷新一次；② 刷新重定位端口后必须真的连上
    await within(refreshA.promise, 6000, '阶段 A：连续 3 次连接失败后触发 refresh');
    assert.equal(refreshCountA, 1, '达到阈值只刷新一次（不是每轮都刷）');
    assert.equal(ensureReadyA, 3, '刷新发生在第 3 次连续失败处（前两次失败不得触发刷新）');

    await within(clientIdA.promise, 6000, '阶段 A：端口恢复后拿到 clientId');
    assert.equal(clientA.currentClientId, 'gen-live', 'refresh 重定位端口后必须真的连上（clientId 恢复）');
    assert.equal(liveMux.length, 1, '新端口只建立一代连接（不风暴重连）');
    assert.equal(refreshCountA, 1, '恢复过程中不得重复刷新');

    // ③ 全程零写 RPC：两个 mock 都没收到任何 POST
    assert.deepEqual(refusingPosts.filter((entry) => entry.startsWith('POST ')), [], '旧端口不得收到写 RPC');
    assert.deepEqual(livePosts.filter((entry) => entry.startsWith('POST ')), [], '新端口不得收到写 RPC');

    // ④ 刷新失败有界：日志恒指死端口 → refresh 必抛，产品须吞掉并按原退避继续
    writeWebLine(logPath, deadPort);
    clientB.start();
    await within(refreshBFailed.promise, 6000, '阶段 B：连续 3 次失败触发 refresh（预期失败）');
    assert.equal(refreshCountB, 1, '刷新失败后不得在同一轮失败处理里连刷第二次');
    assert.equal(clientB.currentClientId, null, '连不上时 clientId 必须仍为 null（不得伪造连接代）');

    await within(attemptB4.promise, 10_000, '阶段 B：刷新失败后按原退避继续下一轮尝试');
    assert.equal(attemptsB, 4, '刷新失败后循环仍在推进（未死、未抛未捕获异常）');
    assert.equal(refreshCountB, 1, '再失败 1 次也不得立即二次刷新（需重新累计 3 次）');
    assert.deepEqual(refusingPosts.filter((entry) => entry.startsWith('POST ')), [], '重连全程不得触发任何写 RPC');
  } finally {
    await reaper.reap();
  }
});

test('remoteEvents 集成：mock remote.mux 完整链路 upgrade→open→ready→waterfall→回传 ok', async () => {
  const scratch = makeScratch('remote-events');
  const answerRequests = [];
  const upgradeSockets = [];
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && url.startsWith('/?token=')) {
      res.writeHead(303, { 'set-cookie': ['dsh-auth-test=abcdef123456; Path=/; HttpOnly'], location: '/' });
      res.end();
      return;
    }
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200);
      res.end('ok');
      return;
    }
    if (req.method === 'POST' && url === '/api/$events/result') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        answerRequests.push(JSON.parse(raw));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'server-response', result: { ok: true } }));
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  server.on('upgrade', (req, socket) => {
    upgradeSockets.push(socket);
    const key = req.headers['sec-websocket-key'];
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    // 帧累积缓冲（TCP 分片/合包）+ 安全解析（不完整帧等下一个 chunk，绝不抛错崩进程）
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      try {
        pending = Buffer.concat([pending, chunk]);
        for (;;) {
          const frame = tryDecodeClientFrame(pending);
          if (frame === null) break;
          pending = pending.subarray(frame.total);
          if (frame.opcode !== 1) continue;
          const msg = JSON.parse(frame.payload);
          if (msg.type !== 'open') continue;
          socket.write(serverFrame(1, Buffer.from(JSON.stringify({
            type: 'item', streamId: msg.streamId, value: { type: 'ready', clientId: 'mock-client-9', host: { home: 'C:\\Users\\test' } },
          }))));
          setTimeout(() => {
            try {
              socket.write(serverFrame(1, Buffer.from(JSON.stringify({
                type: 'item',
                streamId: msg.streamId,
                value: {
                  type: 'waterfall',
                  event: 'user-questions/request',
                  eventId: 'evt-integration',
                  agentId: 'session-mock-1',
                  request: { questions: [{ id: 'q1', question: '集成选哪个？', options: [{ label: 'A：集成' }, { label: 'B：放弃' }] }] },
                },
              }))));
            } catch { /* socket 已断则静默 */ }
          }, 30);
        }
      } catch { /* 防御：任何解析异常不得冒泡崩测试进程 */ }
    });
    socket.on('error', () => {});
    socket.on('close', () => {});
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const port = server.address().port;
  const logPath = join(scratch, 'harness.log');
  writeFileSync(logPath, `2026-10-19T00:00:00.000Z [info] dsh web: http://127.0.0.1:${port}/?token=mock-token-0123456789abcdef\n`, 'utf8');

  const auth = new DshAuth({ harnessLogPath: logPath });
  const rpc = new DshRpc(auth);
  const client = new DshRemoteEvents(rpc, auth);
  client.start();
  try {
    // 等 waterfall 帧进缓存（连接+open+ready+推送全链路）
    const deadline = Date.now() + 8000;
    while (client.getPending('session-mock-1') === undefined && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(client.getPending('session-mock-1') !== undefined, 'mock mux 必须在 8s 内推来 waterfall 帧');
    assert.equal(client.currentClientId, 'mock-client-9', 'ready 帧的 clientId 必须被采用');

    await client.answer('session-mock-1', [{ id: 'q1', selected: ['A：集成'] }]);

    assert.equal(answerRequests.length, 1, 'mock 必须收到一次 $events/result');
    const envelope = answerRequests[0];
    assert.equal(envelope.type, 'client-request');
    assert.equal(envelope.method, '$events/result');
    assert.equal(envelope.payload.args.clientId, 'mock-client-9');
    assert.equal(envelope.payload.args.eventId, 'evt-integration');
    assert.deepEqual(envelope.payload.args.outcome, {
      kind: 'result',
      value: { answers: [{ id: 'q1', selected: ['A：集成'] }] },
    });
    assert.equal(client.getPending('session-mock-1'), undefined, '答复后缓存即清');
  } finally {
    client.stop();
    // 服务端 upgrade socket 不会随客户端 destroy 自动同步关闭——显式销毁，
    // 否则 TCPSocketWrap 拖住 server.close()，node:test 无法自然退出。
    for (const s of upgradeSockets) s.destroy();
    server.closeAllConnections?.();
    server.close();
    await Promise.race([
      once(server, 'close'),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
    // 主进程 fetch（auth 建会话 + $events/result 回传）经 undici 全局 dispatcher 建连接，
    // keep-alive socket 会保持事件循环使 node:test 无法退出——显式销毁（Node 内置符号键）。
    const dispatcher = globalThis[Symbol.for('undici.globalDispatcher.1')];
    if (dispatcher !== undefined && typeof dispatcher.destroy === 'function') {
      await dispatcher.destroy();
    }
  }
});
