import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { McpProbe } from './mcp-probe.mjs';

// 全受控的进程与时钟：不 spawn、不依赖 dist、不等待墙钟，也不会留下真实 handle。
function fixture(t, options = {}, beforeConstruct = () => {}) {
  const timers = new Map();
  let nextTimer = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    const id = ++nextTimer;
    timers.set(id, { callback, ms });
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
  const tick = async () => {
    const entry = timers.entries().next().value;
    assert.ok(entry, '应有待触发的 timer');
    timers.delete(entry[0]);
    entry[1].callback();
    // 推进 Promise.race / waitClosed / finishClose 的微任务，不靠 sleep。
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  return { child, probe, timers, tick };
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
