import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { McpProbe } from './mcp-probe.mjs';
import { FirstStdioBudget, FIRST_HANDSHAKE_MS, FIRST_CASE_TOTAL_MS, FIRST_CASE_CLEANUP_MS, spawnWithDiagnostic } from './stdio-handshake.mjs';
import { withMockProbe } from './helpers.mjs';

// 全受控的进程与时钟：不 spawn、不依赖 dist、不等待墙钟，也不会留下真实 handle。
function fixture(t, options = {}, beforeConstruct = () => {}) {
  const timers = new Map();
  let clock = 0;
  let nextTimer = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    const id = ++nextTimer;
    timers.set(id, { callback, ms, due: clock + ms });
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', (id) => timers.delete(id));
  const stream = () => Object.assign(new EventEmitter(), {
    setEncoding() {},
    destroyed: false,
    destroy() { this.destroyed = true; },
  });
  const child = Object.assign(new EventEmitter(), {
    stdin: stream(), stdout: stream(), stderr: stream(), exitCode: null, signalCode: null,
    writes: [], kills: [], ends: 0, unrefs: 0,
    kill(signal) { this.kills.push(signal); return true; },
    unref() { this.unrefs++; },
  });
  child.stdin.write = (payload, callback) => { child.writes.push(payload); callback(); return true; };
  child.stdin.end = () => { child.ends++; child.emit('exit', 0, null); child.emit('close', 0, null); };
  beforeConstruct(child);
  const probe = new McpProbe(child, options);
  const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
  const tick = async () => {
    const entry = [...timers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
    assert.ok(entry, '应有待触发的 timer');
    clock = entry[1].due;
    timers.delete(entry[0]);
    entry[1].callback();
    await flush(); // 仅微任务，不靠 sleep。
  };
  const elapse = (ms) => {
    assert.ok(ms >= 0 && [...timers.values()].every((entry) => entry.due > clock + ms), '不能跳过已到期 timer');
    clock += ms;
  };
  return { child, probe, timers, tick, flush, elapse, now: () => clock };
}

function firstScope(f, body, mock = { async stop() {} }, options = {}) {
  const budget = new FirstStdioBudget({ now: f.now });
  const result = withMockProbe(mock, (useProbe) => budget.run(() => body(budget, useProbe), options));
  return { budget, result };
}

function assertClean(probe, timers) {
  assert.equal(probe.pending.size, 0, '不得残留 pending');
  assert.equal(timers.size, 0, '不得残留 timer');
}

for (const name of ['maxStdoutLineChars', 'maxStderrChars']) {
  for (const value of [NaN, -1, 0, Infinity, -Infinity, 1.5, '16', null, Number.MAX_SAFE_INTEGER + 1]) {
    test(`McpProbe: ${name} 拒绝非法上限 ${String(value)}`, (t) => {
      assert.throws(() => fixture(t, { [name]: value }), {
        name: 'TypeError', message: `${name} must be a finite positive safe integer`,
      });
    });
  }
}

test('McpProbe: 默认字符上限为 4Mi chars，正常 JSON 结果保持不变', async (t) => {
  const { child, probe, timers } = fixture(t);
  assert.equal(probe.maxStdoutLineChars, 4 * 1024 * 1024);
  assert.equal(probe.maxStderrChars, 4 * 1024 * 1024);
  const result = '正常消息'.repeat(1024);
  const response = probe.request('normal', {});
  child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: 1, result })}\n`);
  assert.deepEqual(await response, { jsonrpc: '2.0', id: 1, result });
  assertClean(probe, timers);
  await probe.close();
  assertClean(probe, timers);
});

test('McpProbe: 正常分包及多行合包按每行字符上限解析，不限制合包总长', async (t) => {
  const messages = [1, 2, 3].map((id) => ({ jsonrpc: '2.0', id, result: '中😀' }));
  const lines = messages.map((message) => JSON.stringify(message));
  const limit = lines[0].length;
  const { child, probe, timers } = fixture(t, { maxStdoutLineChars: limit });
  const responses = messages.map(() => probe.request('chunked', {}));
  child.stdout.emit('data', lines[0].slice(0, 7));
  child.stdout.emit('data', lines[0].slice(7));
  assert.equal(probe.buffer, lines[0], '无换行即使为合法 JSON 也须等待');
  assert.equal(probe.pending.size, 3);
  assert.equal(timers.size, 3);
  const combined = `\n\n${lines[1]}\n${lines[2]}\n`;
  assert.ok(combined.length > limit);
  child.stdout.emit('data', combined);
  assert.deepEqual(await Promise.all(responses), messages);
  assert.equal(probe.failure, null);
  assert.equal(probe.buffer, '');
  assertClean(probe, timers);
  await probe.close();
  assertClean(probe, timers);
});

test('McpProbe: CRLF 跨 chunk 时 CR 计入上限而 LF 不计入', async (t) => {
  const message = { jsonrpc: '2.0', id: 1, result: 'ok' };
  const line = JSON.stringify(message);
  const { child, probe, timers } = fixture(t, { maxStdoutLineChars: line.length + 1 });
  const response = probe.request('crlf', {});
  child.stdout.emit('data', line);
  child.stdout.emit('data', '\r');
  assert.equal(probe.buffer.length, line.length + 1);
  assert.equal(probe.pending.size, 1);
  child.stdout.emit('data', '\n');
  assert.deepEqual(await response, message);
  assert.equal(probe.failure, null);
  assertClean(probe, timers);
  await probe.close();
});

test('McpProbe: CR 本身超限时在 LF 到来前即失败', async (t) => {
  const line = JSON.stringify({ id: 1, result: 'ok' });
  const { child, probe, timers } = fixture(t, { maxStdoutLineChars: line.length });
  const rejected = assert.rejects(probe.request('cr-overflow', {}), /stdout exceeded/);
  child.stdout.emit('data', line);
  assert.equal(probe.failure, null);
  child.stdout.emit('data', '\r');
  const failure = probe.failure;
  assert.ok(failure);
  child.stdout.emit('data', '\n');
  await rejected;
  assert.equal(probe.failure, failure);
  assert.equal(probe.buffer, '');
  assertClean(probe, timers);
  await probe.close();
  assert.equal(probe.failure, failure, 'exit/close 不得覆盖首个超限错误');
});

for (const source of ['stdout', 'stderr']) {
  test(`McpProbe: ${source} 将跨 chunk emoji 按两个 UTF-16 code units 计数`, async (t) => {
    const { child, probe, timers } = fixture(t, { maxStdoutLineChars: 1, maxStderrChars: 1 });
    const rejected = assert.rejects(probe.request('emoji-overflow', {}), new RegExp(`${source} exceeded`));
    child[source].emit('data', '😀'.slice(0, 1));
    assert.equal(probe.failure, null);
    child[source].emit('data', '😀'.slice(1));
    await rejected;
    assert.ok(probe.failure, '一个 code point 仍占两个 UTF-16 code units，必须超限');
    assert.equal(probe.buffer, '');
    assert.equal(probe.childStderr, '');
    assertClean(probe, timers);
    const failure = probe.failure;
    await probe.close();
    assert.equal(probe.failure, failure);
  });
}

for (const source of ['stdout', 'stderr']) {
  test(`McpProbe: ${source} 同一 chunk 的 emoji 在一个 UTF-16 code unit 上限下立即超限`, async (t) => {
    const { child, probe, timers } = fixture(t, { maxStdoutLineChars: 1, maxStderrChars: 1 });
    const rejected = assert.rejects(probe.request('whole-emoji-overflow', {}), new RegExp(`${source} exceeded`));
    assert.equal('😀'.length, 2);
    assert.equal([...'😀'].length, 1, '本用例须能区分 UTF-16 code units 与 code points');
    child[source].emit('data', '😀');
    await rejected;
    assertClean(probe, timers);
    assert.equal(probe.buffer, '');
    assert.equal(probe.childStderr, '');
    const failure = probe.failure;
    await probe.close();
    assert.equal(probe.failure, failure);
  });
}

test('McpProbe: 正常 JSON 的 emoji 代理对跨 chunk 仍能按原文解析', async (t) => {
  const message = { jsonrpc: '2.0', id: 1, result: '😀' };
  const line = JSON.stringify(message);
  const split = line.indexOf('😀') + 1;
  const { child, probe, timers } = fixture(t, { maxStdoutLineChars: line.length });
  const response = probe.request('emoji-split', {});
  child.stdout.emit('data', line.slice(0, split));
  child.stdout.emit('data', line.slice(split) + '\n');
  assert.deepEqual(await response, message);
  assert.equal(probe.failure, null);
  assertClean(probe, timers);
  await probe.close();
});

test('McpProbe: 非法 JSON 同时拒绝两个 pending，错误不含原始数据', async (t) => {
  const { child, probe, timers } = fixture(t);
  const expected = { message: 'server stdout 出现非 JSON 行' };
  const rejected = [
    assert.rejects(probe.request('one', {}), expected),
    assert.rejects(probe.request('two', {}), expected),
  ];
  child.stderr.emit('data', 'sensitive-stderr');
  child.stdout.emit('data', 'sensitive-invalid-json\n{"id":1,"result":"late"}\n');
  assertClean(probe, timers);
  assert.equal(probe.buffer, '');
  assert.equal(probe.childStderr, '');
  assert.deepEqual(child.kills, []);
  await Promise.all(rejected);
  await probe.close();
  assertClean(probe, timers);
});

for (const source of ['stdout', 'stderr']) {
  test(`McpProbe: ${source} 拼接前超限拒绝全部 pending，释放缓冲且晚到 data 不再累积`, async (t) => {
    const { child, probe, timers } = fixture(t, { maxStdoutLineChars: 16, maxStderrChars: 16 });
    const message = source === 'stdout'
      ? 'MCP stdout exceeded maxStdoutLineChars'
      : 'MCP stderr exceeded maxStderrChars';
    const rejected = [
      assert.rejects(probe.request('one', {}), { message }),
      assert.rejects(probe.request('two', {}), { message }),
    ];
    // 两个缓冲均先有数据；stdout 故意一直没有换行。
    child.stdout.emit('data', 'sensitive');
    child.stderr.emit('data', 'sensitive');
    child[source].emit('data', '1234567');
    assert.equal(source === 'stdout' ? probe.buffer.length : probe.childStderr.length, 16);
    assert.equal(probe.failure, null, '恰好上限仍可保留');
    assert.equal(probe.pending.size, 2);
    assert.equal(timers.size, 2);
    child[source].emit('data', '!');
    assert.equal(probe.failure.message, message, '固定错误不附带原始 stdout/stderr');
    assertClean(probe, timers);
    const failure = probe.failure;
    for (let i = 0; i < 8; i++) {
      child.stdout.emit('data', 'late-sensitive'.repeat(128));
      child.stderr.emit('data', 'late-sensitive'.repeat(128));
      assert.equal(probe.buffer, '');
      assert.equal(probe.childStderr, '');
      assert.equal(probe.failure, failure);
      assertClean(probe, timers);
    }
    await Promise.all(rejected);
    await assert.rejects(probe.request('late', {}), { message });
    assert.throws(() => probe.notify('late', {}), { message });
    assert.equal(child.writes.length, 2, '失败后的请求与通知不再写入');
    assert.equal(child.ends, 0, '超限不接管 close 生命周期');
    assert.deepEqual(child.kills, [], '超限不主动 kill child');
    for (const name of ['stdin', 'stdout', 'stderr']) assert.equal(child[name].destroyed, false);
    assertClean(probe, timers);
    await probe.close();
    assert.equal(child.ends, 1);
    assert.deepEqual(child.kills, []);
    assertClean(probe, timers);
  });
}

test('McpProbe: 正常响应立即清 timer，重复 close 不再等待事件', async (t) => {
  const { child, probe, timers } = fixture(t);
  const response = probe.request('ping', {});
  assert.equal(timers.size, 1);
  child.stdout.emit('data', '{"jsonrpc":"2.0","id":1,"result":"ok"}\n');
  assert.equal((await response).result, 'ok');
  assertClean(probe, timers);
  const closing = probe.close();
  assert.equal(probe.close(), closing);
  await closing;
  assert.equal(child.ends, 1);
  assertClean(probe, timers);
});

for (const event of ['error', 'exit']) {
  test(`McpProbe: child ${event} 立即拒绝全部 pending 并清 timer`, async (t) => {
    const { child, probe, timers } = fixture(t);
    const first = assert.rejects(probe.request('one', {}), /broken|exit/);
    const second = assert.rejects(probe.request('two', {}), /broken|exit/);
    if (event === 'error') child.emit('error', new Error('broken'));
    else child.emit('exit', 7, null);
    assertClean(probe, timers);
    await Promise.all([first, second]);
    await assert.rejects(probe.request('late', {}), /broken|exit/);
    child.emit('close', 7, null);
    await probe.close(); // close 早已发生，不能再等下一次事件。
    assert.equal(child.ends, 0);
    assertClean(probe, timers);
  });
}

for (const mode of ['throw', 'callback', 'event']) {
  test(`McpProbe: stdin 写失败 ${mode} 不遗留 pending / 未处理 error`, async (t) => {
    const { child, probe, timers } = fixture(t);
    let writeCallback;
    child.stdin.write = (_, callback) => {
      if (mode === 'throw') throw new Error('write broken');
      writeCallback = callback;
      return true;
    };
    const rejected = assert.rejects(probe.request('write', {}), /write broken/);
    if (mode === 'callback') writeCallback(new Error('write broken'));
    if (mode === 'event') child.stdin.emit('error', new Error('write broken'));
    // 真实 Writable 可能在回调之后再次发 error；必须保持监听且不抛未处理事件。
    assert.doesNotThrow(() => child.stdin.emit('error', new Error('write broken')));
    assertClean(probe, timers);
    await rejected;
    await probe.close();
    assertClean(probe, timers);
  });
}

test('McpProbe: notify 异步写失败同样拒绝在途请求', async (t) => {
  const { child, probe, timers } = fixture(t);
  const rejected = assert.rejects(probe.request('waiting', {}), /notify broken/);
  let callback;
  child.stdin.write = (_, cb) => { callback = cb; return true; };
  probe.notify('notification', {});
  callback(new Error('notify broken'));
  child.stdin.emit('error', new Error('notify broken'));
  await rejected;
  assertClean(probe, timers);
  await probe.close();
});

test('McpProbe: 默认 request 预算为 2000ms，不真实等待', async (t) => {
  const { probe, timers, tick } = fixture(t);
  const rejected = assert.rejects(probe.request('silent', {}), /silent.*2000ms/);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 2_000);
  await tick();
  await rejected;
  assertClean(probe, timers);
  await probe.close();
  assertClean(probe, timers);
});

test('McpProbe: 无响应按参数化预算超时且清 timer', async (t) => {
  const { probe, timers, tick } = fixture(t, { requestTimeoutMs: 37 });
  const rejected = assert.rejects(probe.request('silent', {}), /silent.*37ms/);
  assert.equal([...timers.values()][0].ms, 37);
  await tick();
  await rejected;
  assertClean(probe, timers);
  await probe.close();
});

test('McpProbe: close 拒绝在途请求，优雅关闭并清理 timer', async (t) => {
  const { child, probe, timers } = fixture(t);
  const rejected = assert.rejects(probe.request('waiting', {}), /closing/);
  await probe.close();
  await rejected;
  assert.equal(child.ends, 1);
  assert.deepEqual(child.kills, []);
  assertClean(probe, timers);
});

test('McpProbe: 构造前已观察 close，通过显式合同立即识别且不再 end/kill', async (t) => {
  const options = {};
  const { child, probe, timers } = fixture(t, options, (child) => {
    // 调用方必须先监听并观察 close；不是从 exitCode 猜测。
    child.once('close', () => { options.closeObserved = true; });
    child.exitCode = 0;
    child.emit('exit', 0, null);
    child.emit('close', 0, null);
  });
  assert.equal(probe.closed, true);
  const failure = probe.failure;
  assert.match(failure.message, /already closed/);
  await assert.rejects(probe.request('too-late', {}), (error) => error === failure);
  const closing = probe.close();
  assert.equal(probe.close(), closing);
  await closing;
  assert.equal(probe.failure, failure, '收尾不覆盖首错');
  assert.equal(child.ends, 0);
  assert.deepEqual(child.kills, []);
  for (const name of ['stdin', 'stdout', 'stderr']) assert.equal(child[name].destroyed, false);
  assertClean(probe, timers);
});

test('McpProbe: 构造前只有 exitCode，绝不假定 close；等待晚到 close 并保持首错', async (t) => {
  const { child, probe, timers } = fixture(t, {}, (child) => {
    child.exitCode = 0;
    child.emit('exit', 0, null);
  });
  assert.equal(probe.exited, true);
  assert.equal(probe.closed, false, 'exitCode 存在不代表 stdio 已 close');
  const failure = probe.failure;
  assert.match(failure.message, /already exited/);
  const closing = probe.close();
  assert.equal(child.ends, 0);
  assert.equal(timers.size, 1, '必须真正等待 close，不能直接伪报成功');
  child.emit('close', 0, null);
  await closing;
  assert.equal(probe.closed, true);
  assert.equal(probe.failure, failure);
  assert.deepEqual(child.kills, []);
  assertClean(probe, timers);
});

test('McpProbe: 正常 EOF 后 exit 先到、close 晚到，收到 close 才收尾', async (t) => {
  const { child, probe, timers } = fixture(t);
  child.stdin.end = () => { child.ends++; child.emit('exit', 0, null); };
  const closing = probe.close();
  const failure = probe.failure;
  assert.match(failure.message, /closing/);
  assert.equal(probe.closed, false);
  assert.equal(child.ends, 1);
  assert.equal(timers.size, 1);
  child.emit('close', 0, null);
  await closing;
  assert.equal(probe.failure, failure);
  assert.deepEqual(child.kills, []);
  assertClean(probe, timers);
});

test('McpProbe: 已 exit 但 stdio 未 close，仍有界收尾', async (t) => {
  const { child, probe, timers, tick } = fixture(t);
  child.emit('exit', 0, null);
  child.kill = (signal) => { child.kills.push(signal); child.emit('close', 0, signal); return true; };
  const closing = probe.close();
  assert.equal(child.ends, 0);
  await tick();
  await closing;
  assert.deepEqual(child.kills, ['SIGKILL']);
  assertClean(probe, timers);
});

test('McpProbe: 不配合 EOF 时 kill，kill 后 close 则成功', async (t) => {
  const { child, probe, timers, tick } = fixture(t);
  child.stdin.end = () => { child.ends++; };
  child.kill = (signal) => { child.kills.push(signal); child.emit('exit', null, signal); child.emit('close', null, signal); return true; };
  const closing = probe.close();
  assert.equal([...timers.values()][0].ms, 500);
  await tick();
  await closing;
  assert.equal(child.ends, 1);
  assert.deepEqual(child.kills, ['SIGKILL']);
  assertClean(probe, timers);
});

test('McpProbe: 默认 close 两段预算各 500ms，超时后无残留 timer', async (t) => {
  const { child, probe, timers, tick } = fixture(t);
  child.stdin.end = () => { child.ends++; };
  const closing = probe.close();
  const rejected = assert.rejects(closing, /close 超时（1000ms）/);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 500);
  assert.deepEqual(child.kills, []);
  await tick();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 500);
  assert.deepEqual(child.kills, ['SIGKILL']);
  await tick();
  await rejected;
  assert.equal(child.ends, 1);
  for (const name of ['stdin', 'stdout', 'stderr']) assert.equal(child[name].destroyed, true);
  assert.equal(child.unrefs, 1);
  assert.equal(probe.close(), closing);
  assertClean(probe, timers);
});

for (const value of [0, -1, 4_001, Infinity, NaN, 1.5, '4000', null]) {
  test(`McpProbe: 首握手专用上限拒绝 ${String(value)}`, (t) => {
    assert.throws(() => fixture(t, { firstHandshakeTimeoutMs: value }), /positive safe integer <= 4000/);
  });
}

for (const value of [0, -1, Infinity, NaN, 1.5]) {
  test(`McpProbe: 非法剩余预算 ${String(value)} 在登记/写入前拒绝`, async (t) => {
    const f = fixture(t);
    await assert.rejects(f.probe.request('initialize', {}, { remainingMs: value }), /remainingMs/);
    assert.equal(f.child.writes.length, 0);
    assertClean(f.probe, f.timers);
    await f.probe.close();
  });
}

test('首握手预算: 合法3000ms晚到成功；后续initialize/普通请求仍2s且不重发', async (t) => {
  const events = [];
  const f = fixture(t, { firstHandshakeTimeoutMs: FIRST_HANDSHAKE_MS, diagnostic: (event, detail) => events.push({ event, ...detail }) });
  let stops = 0;
  const { result } = firstScope(f, async (budget, useProbe) => {
    useProbe(() => f.probe);
    await budget.request(f.probe, 'initialize', { secret: 'do-not-record' });
    await budget.request(f.probe, 'initialize', {});
    return await budget.request(f.probe, 'tools/list', {});
  }, { async stop() { stops++; } });
  await f.flush();
  assert.equal(f.probe.requestTimeoutMs, 2_000);
  assert.ok([...f.timers.values()].some((entry) => entry.ms === 4_000));
  f.elapse(3_000);
  f.child.stdout.emit('data', '{"id":1,"result":{}}\n');
  await f.flush();
  assert.ok([...f.timers.values()].some((entry) => entry.ms === 2_000));
  f.child.stdout.emit('data', '{"id":2,"result":{}}\n');
  await f.flush();
  assert.ok([...f.timers.values()].some((entry) => entry.ms === 2_000));
  f.child.stdout.emit('data', '{"id":3,"result":"ok"}\n');
  assert.equal((await result).result, 'ok');
  assert.equal(f.child.writes.length, 3);
  assert.equal(stops, 1);
  assert.equal(events.filter((e) => e.event === 'first-parsed-response').length, 1);
  assert.ok(!JSON.stringify(events).includes('do-not-record'));
  assertClean(f.probe, f.timers);
});

test('首握手预算: 首请求不是initialize就不放宽，剩余总预算不能扩大普通2s', async (t) => {
  const f = fixture(t, { firstHandshakeTimeoutMs: FIRST_HANDSHAKE_MS });
  const first = f.probe.request('tools/list', {}, { remainingMs: 7_500 });
  assert.equal([...f.timers.values()][0].ms, 2_000);
  f.child.stdout.emit('data', '{"id":1,"result":{}}\n');
  await first;
  const second = f.probe.request('initialize', {});
  assert.equal([...f.timers.values()][0].ms, 2_000);
  f.child.stdout.emit('data', '{"id":2,"result":{}}\n');
  await second;
  await f.probe.close();
  assertClean(f.probe, f.timers);
});

test('首握手预算: 剩余deadline裁剪请求，预留触底及deadline之后拒绝且零写入', async (t) => {
  const f = fixture(t, { firstHandshakeTimeoutMs: FIRST_HANDSHAKE_MS });
  const budget = new FirstStdioBudget({ now: f.now });
  assert.equal(budget.deadline, FIRST_CASE_TOTAL_MS);
  assert.equal(budget.workDeadline, FIRST_CASE_TOTAL_MS - FIRST_CASE_CLEANUP_MS);
  f.elapse(7_490);
  const response = budget.request(f.probe, 'initialize', {});
  assert.equal([...f.timers.values()][0].ms, 10);
  f.child.stdout.emit('data', '{"id":1,"result":{}}\n');
  await response;
  f.elapse(10);
  assert.throws(() => budget.remainingMs(), /cleanup reserve/);
  const failure = budget.failure;
  await assert.rejects(budget.request(f.probe, 'tools/list', {}), (error) => error === failure);
  f.elapse(2_500);
  assert.throws(() => budget.remainingMs(), (error) => error === failure);
  assert.equal(f.child.writes.length, 1);
  await f.probe.close();
  assert.equal(f.probe.failure, failure);
  assertClean(f.probe, f.timers);
});

for (const mode of ['silent', 'exit', 'error', 'write', 'invalid-json']) {
  test(`首握手预算: ${mode} 保首错，close/stop均尝试、晚到不重发`, async (t) => {
    const f = fixture(t, { firstHandshakeTimeoutMs: FIRST_HANDSHAKE_MS });
    let stops = 0;
    if (mode === 'write') f.child.stdin.write = () => { throw new Error('first write failure'); };
    const { budget, result } = firstScope(f, async (budget, useProbe) => {
      useProbe(() => f.probe);
      return await budget.request(f.probe, 'initialize', {});
    }, { async stop() { stops++; throw new Error('secondary mock stop'); } });
    let primary;
    const rejected = assert.rejects(result, (error) => {
      primary = error;
      assert.match(error.message, /4000ms|exit|first .*failure|非 JSON/);
      return true;
    });
    await f.flush();
    if (mode === 'silent') await f.tick();
    if (mode === 'exit') {
      f.child.emit('exit', 7, null);
      await f.flush();
      f.child.emit('close', 7, null);
    }
    if (mode === 'error') f.child.emit('error', new Error('first child failure'));
    if (mode === 'invalid-json') f.child.stdout.emit('data', 'not-json\n');
    await rejected;
    assert.equal(budget.failure, primary);
    assert.equal(f.probe.failure, primary);
    assert.equal(stops, 1);
    assert.equal(f.child.ends, mode === 'exit' ? 0 : 1);
    const writes = f.child.writes.length;
    f.child.stdout.emit('data', '{"id":1,"result":"late"}\n');
    await assert.rejects(budget.request(f.probe, 'initialize', {}), (error) => error === primary);
    assert.equal(f.child.writes.length, writes);
    assert.ok(writes <= 1);
    assertClean(f.probe, f.timers);
  });
}

for (const phase of ['setup', 'construct']) {
  test(`首例作用域: ${phase}抛冻结首错仍stop，不以次错替换`, async (t) => {
    const f = fixture(t);
    let stops = 0;
    const primary = Object.freeze(new Error('setup/construct primary'));
    const { result } = firstScope(f, async (_budget, useProbe) => {
      if (phase === 'setup') throw primary;
      useProbe(() => { throw primary; });
    }, { async stop() { stops++; throw new Error('secondary stop'); } });
    await assert.rejects(result, (error) => error === primary);
    assert.equal(stops, 1);
    assert.equal(f.child.ends, 0);
    assertClean(f.probe, f.timers);
    await f.probe.close();
  });
}

test('首例绝对deadline: start悬挂也进入stop，晚到setup不能再构造probe', async (t) => {
  const f = fixture(t);
  let releaseStart;
  let stops = 0;
  let constructs = 0;
  const starting = new Promise((resolve) => { releaseStart = resolve; });
  const { budget, result } = firstScope(f, async (budget, useProbe) => {
    await starting;
    budget.remainingMs();
    useProbe(() => { constructs++; return f.probe; });
  }, { async stop() { stops++; } });
  const rejected = assert.rejects(result, /work deadline exceeded/);
  await f.flush();
  assert.equal([...f.timers.values()][0].ms, 7_500);
  await f.tick();
  await rejected;
  assert.equal(stops, 1);
  releaseStart();
  await f.flush();
  assert.equal(constructs, 0);
  assert.equal(f.now(), budget.workDeadline);
  assertClean(f.probe, f.timers);
  await f.probe.close();
});

test('首例绝对deadline: body卡住仍预留500+500+1000收尾，保原错并清timer', async (t) => {
  const f = fixture(t, { firstHandshakeTimeoutMs: FIRST_HANDSHAKE_MS });
  f.child.stdin.end = () => { f.child.ends++; };
  let stops = 0;
  const { budget, result } = firstScope(f, async (budget, useProbe) => {
    useProbe(() => f.probe);
    await budget.request(f.probe, 'initialize', {});
    await new Promise(() => {}); // 受控悬挂；无真实handle，工作deadline必须接管。
  }, { stop() {
    stops++;
    return new Promise((_, reject) => setTimeout(() => reject(new Error('secondary stop timeout')), 1_000));
  } });
  const rejected = assert.rejects(result, /work deadline exceeded/);
  await f.flush();
  f.child.stdout.emit('data', '{"id":1,"result":{}}\n');
  await f.flush();
  await f.tick(); // 7500: 工作deadline，而不是 node:test 取消。
  const primary = budget.failure;
  assert.equal(f.child.ends, 1);
  assert.equal([...f.timers.values()][0].ms, 500);
  await f.tick();
  assert.deepEqual(f.child.kills, ['SIGKILL']);
  assert.equal([...f.timers.values()][0].ms, 500);
  await f.tick();
  assert.equal(stops, 1);
  assert.equal([...f.timers.values()][0].ms, 1_000);
  await f.tick();
  await rejected;
  assert.equal(budget.failure, primary);
  assert.equal(f.probe.failure, primary);
  assert.equal(f.now(), 9_500);
  assert.ok(f.now() < budget.deadline);
  for (const stream of ['stdin', 'stdout', 'stderr']) assert.equal(f.child[stream].destroyed, true);
  assert.equal(f.child.unrefs, 1);
  assert.equal(f.child.writes.length, 1);
  assertClean(f.probe, f.timers);
});

test('首例绝对deadline: 取消也驱动清理，不只取消node:test；诊断观察者抛错不干扰', async (t) => {
  const f = fixture(t, { firstHandshakeTimeoutMs: FIRST_HANDSHAKE_MS, diagnostic() { throw new Error('observer failure'); } });
  const controller = new AbortController();
  let stops = 0;
  const { result } = firstScope(f, async (budget, useProbe) => {
    useProbe(() => f.probe);
    await budget.request(f.probe, 'initialize', {});
  }, { async stop() { stops++; } }, { signal: controller.signal });
  const rejected = assert.rejects(result, /cancelled/);
  await f.flush();
  controller.abort();
  await rejected;
  assert.equal(stops, 1);
  assert.equal(f.child.ends, 1);
  assertClean(f.probe, f.timers);
});

for (const mode of ['ignored', 'throws']) {
  test(`McpProbe: EOF 和 kill 均不完成（${mode}）时有界失败并释放流`, async (t) => {
    const { child, probe, timers, tick } = fixture(t, { closeGraceMs: 11, killWaitMs: 13 });
    child.stdin.end = () => {};
    if (mode === 'throws') child.kill = () => { throw new Error('kill denied'); };
    const closing = probe.close();
    const rejected = assert.rejects(closing, /close 超时（24ms）/);
    assert.equal([...timers.values()][0].ms, 11);
    await tick();
    assert.equal([...timers.values()][0].ms, 13);
    await tick();
    await rejected;
    assert.equal(probe.close(), closing, '重复 close 返回同一终态');
    for (const name of ['stdin', 'stdout', 'stderr']) assert.equal(child[name].destroyed, true);
    assert.equal(child.unrefs, 1, '强杀失败也不能留下阻塞测试退出的 child handle');
    assertClean(probe, timers);
  });
}

// 与真实 stdio 构造器共用窄函数；不导入会注册整组集成测试的模块。
for (const mode of ['absent', 'normal', 'throws']) {
  test(`stdio spawn 诊断隔离: ${mode} 仍恰好 spawn 一次并返回原 child`, () => {
    const child = {};
    const events = [];
    const diagnostic = mode === 'absent' ? undefined : (event) => {
      events.push(event);
      if (mode === 'throws') throw new Error('observer failure');
    };
    let spawns = 0;
    const result = spawnWithDiagnostic(() => { spawns++; events.push('spawn'); return child; }, diagnostic);
    assert.equal(result, child);
    assert.equal(spawns, 1);
    assert.deepEqual(events, mode === 'absent' ? ['spawn'] : ['spawn-call', 'spawn']);
  });

  test(`stdio spawn 诊断隔离: ${mode} 不替换或吞掉 spawn 原始错误`, () => {
    const spawnError = new Error('spawn failure');
    const observerError = new Error('observer failure');
    const events = [];
    const diagnostic = mode === 'absent' ? undefined : (event) => {
      events.push(event);
      if (mode === 'throws') throw observerError;
    };
    let spawns = 0;
    assert.throws(() => spawnWithDiagnostic(() => { spawns++; events.push('spawn'); throw spawnError; }, diagnostic), (error) => error === spawnError);
    assert.equal(spawns, 1);
    assert.deepEqual(events, mode === 'absent' ? ['spawn'] : ['spawn-call', 'spawn']);
  });
}
