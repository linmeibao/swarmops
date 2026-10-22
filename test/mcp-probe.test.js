import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { McpProbe } from './mcp-probe.mjs';

// 全受控的进程与时钟：不 spawn、不依赖 dist、不等待墙钟，也不会留下真实 handle。
function fixture(t, options = {}) {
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
