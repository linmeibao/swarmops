/**
 * D40 测试：remote 事件流客户端 + 挂起卡片程序化应答。
 * 覆盖（全部合成/本地 mock，零真实 DSH 依赖）：
 * 1. 帧编解码：客户端发帧掩码/服务端帧解析、合包、半帧分片、126 扩展长度、ping→pong；
 * 2. ready 帧 → clientId；waterfall user-questions/request → 挂起缓存；
 * 3. answer()：信封构造（$events/result args 逐字段）+ 缓存未命中显性报错；
 * 4. 集成：mock remote.mux 完整链路（upgrade→open→ready→waterfall→HTTP 回传→ok）。
 * 实测基线：2026-10-19 B8/B9/B10 三连实证（UI×2 + 零 UI 程序化×1，worker 均唤醒至 completed）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DshRemoteEvents } from '../dist/adapters/dsh/remoteEvents.js';
import { DshAuth } from '../dist/adapters/dsh/auth.js';
import { DshRpc } from '../dist/adapters/dsh/rpc.js';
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
