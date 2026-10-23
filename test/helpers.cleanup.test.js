import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { MockDshServer, withCleanup, withMockProbe } from './helpers.mjs';

// 只操作本实例测试 server；close/时钟全部受控，无长 sleep、无真实网络。
function fixture(t) {
  const timers = new Map();
  let next = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    const id = ++next;
    timers.set(id, { callback, ms });
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', (id) => timers.delete(id));
  const mock = new MockDshServer({ stopTimeoutMs: 17 });
  const state = {
    closes: 0, forced: 0, destroyed: 0, released: [], socketUnrefs: [],
    closeListeners: mock.server.listenerCount('close'),
  };
  t.mock.method(mock.server, 'closeAllConnections', () => { state.forced++; });
  const close = (callback) => {
    state.closes++;
    mock.server.emit('close');
    callback?.();
  };
  t.mock.method(mock.server, 'close', close);
  return { mock, timers, state, close };
}

// 只调用本 mock 的 connection 观察者，不让最小 socket 替身进入 Node HTTP parser。
function trackedSocket(mock, state, label, { throws = false, onDestroy = () => {} } = {}) {
  const socket = Object.assign(new EventEmitter(), {
    destroy() {
      state.released.push(label);
      if (throws) throw new Error(`destroy ${label} failed`);
      this.emit('close');
      onDestroy();
    },
    unref() { state.socketUnrefs.push(label); },
  });
  mock.server.listeners('connection').at(-1)(socket);
  return socket;
}

test('MockDshServer.stop: 先登记监听，优雅同步 close 不漏事件；并发/重复幂等', async (t) => {
  const { mock, timers, state } = fixture(t);
  const closing = mock.stop();
  assert.equal(mock.stop(), closing);
  await closing;
  assert.equal(mock.stop(), closing);
  assert.equal(state.closes, 1);
  assert.equal(state.forced, 0);
  assert.equal(timers.size, 0);
  assert.equal(mock.server.listenerCount('close'), state.closeListeners, '只保留构造时的生命周期观察者');
});

test('MockDshServer.stop: stop 前已 close，不再次等待或调用 close', async (t) => {
  const { mock, timers, state } = fixture(t);
  mock.server.emit('close');
  await mock.stop();
  assert.equal(state.closes, 0);
  assert.equal(state.forced, 0);
  assert.equal(timers.size, 0);
});

test('MockDshServer.stop: 晚到 close 优雅成功，取消预算 timer', async (t) => {
  const { mock, timers, state } = fixture(t);
  t.mock.method(mock.server, 'close', () => { state.closes++; });
  const closing = mock.stop();
  await Promise.resolve();
  assert.equal(timers.size, 1);
  mock.server.emit('close');
  await closing;
  assert.equal(state.forced, 0);
  assert.equal(timers.size, 0);
});

test('MockDshServer.stop: 超时仅销毁本实例连接（含 upgrade），明确拒绝且失败幂等', async (t) => {
  const { mock, timers, state } = fixture(t);
  t.mock.method(mock.server, 'close', () => { state.closes++; });
  const socket = Object.assign(new EventEmitter(), {
    destroy() { state.destroyed++; this.emit('close'); mock.server.emit('close'); },
  });
  // 调用构造时登记的 connection 观察者，不把最小 socket 替身交给 Node 内部 HTTP parser。
  // 这是本实例的真实登记入口；upgrade 不会从集合中移除。
  mock.server.listeners('connection').at(-1)(socket);
  const other = new MockDshServer();
  const unrelated = { destroyed: false, destroy() { this.destroyed = true; } };
  other.sockets.add(unrelated);
  t.mock.method(other.server, 'close', () => assert.fail('不得关闭其他实例'));
  t.mock.method(other.server, 'closeAllConnections', () => assert.fail('不得强制清理其他实例'));
  const closing = mock.stop();
  const rejected = assert.rejects(closing, /MockDshServer.stop timeout \(17ms\)/);
  await Promise.resolve();
  assert.equal(state.destroyed, 0, '预算内不得强制断连接');
  assert.equal(state.forced, 0);
  const [id, timer] = [...timers][0];
  assert.equal(timer.ms, 17);
  timers.delete(id);
  timer.callback();
  await rejected;
  assert.equal(state.closes, 1);
  assert.equal(state.destroyed, 1);
  assert.equal(state.forced, 1);
  assert.equal(unrelated.destroyed, false);
  assert.equal(mock.sockets.size, 0);
  assert.equal(timers.size, 0);
  assert.equal(mock.server.listenerCount('close'), state.closeListeners);
  assert.equal(mock.stop(), closing);
  await assert.rejects(mock.stop(), /timeout/);
});

for (const mode of ['callback', 'throw']) {
  for (const stubbornListener of [false, true]) {
    test(`MockDshServer.stop: ${mode} 活动连接失败 / 监听兜底${stubbornListener ? 'unref' : 'close'}`, async (t) => {
      const { mock, timers, state } = fixture(t);
      const failure = Object.freeze(new Error('first close failed'));
      let listening = true;
      let serverUnrefs = 0;
      let firstCallback;
      t.mock.getter(mock.server, 'listening', () => listening);
      t.mock.method(mock.server, 'unref', () => { serverUnrefs++; });
      const initialTimers = [];
      t.mock.method(mock.server, 'close', (callback) => {
        state.closes++;
        if (state.closes === 1) {
          initialTimers.push(...timers.keys());
          firstCallback = callback;
          if (mode === 'throw') throw failure;
          callback(failure);
          return;
        }
        // 补偿 close 只准一次；回调次错/同步 close 不得改判或重跑释放。
        assert.equal(state.closes, 2);
        if (!stubbornListener) listening = false;
        mock.server.emit('close');
        if (mode === 'throw') throw new Error('second close failed');
        callback(new Error('second callback failed'));
      });
      const firstSocket = trackedSocket(mock, state, 'ordinary-throws', { throws: true });
      trackedSocket(mock, state, 'upgrade', { onDestroy: () => mock.server.emit('close') });
      trackedSocket(mock, state, 'ordinary-last');
      t.mock.method(mock.server, 'closeAllConnections', () => {
        state.forced++;
        mock.server.emit('close');
        throw new Error('secondary force failure');
      });
      const other = new MockDshServer();
      const otherState = { released: [], socketUnrefs: [] };
      trackedSocket(other, otherState, 'unrelated');
      let otherTouched = 0;
      t.mock.method(other.server, 'close', () => { otherTouched++; });
      t.mock.method(other.server, 'closeAllConnections', () => { otherTouched++; });
      t.mock.method(other.server, 'unref', () => { otherTouched++; });

      const closing = mock.stop();
      assert.equal(mock.stop(), closing);
      await assert.rejects(closing, (error) => error === failure);
      assert.equal(initialTimers.length, 1, '失败发生时必须处于唯一原预算内');
      assert.deepEqual(state.released, ['ordinary-throws', 'upgrade', 'ordinary-last']);
      assert.deepEqual(state.socketUnrefs, ['ordinary-throws', 'upgrade', 'ordinary-last']);
      assert.equal(mock.sockets.size, 1, 'destroy 抛错的记录保留，不伪造已销毁');
      assert.equal(mock.sockets.has(firstSocket), true);
      assert.equal(state.forced, 1, '强制释放即使次错也只尝试一次');
      assert.equal(state.closes, 2, '仍监听时仅补一次 close，不启动循环');
      assert.equal(listening, stubbornListener);
      assert.equal(serverUnrefs, stubbornListener ? 1 : 0);
      assert.equal(timers.size, 0);
      assert.equal(mock.server.listenerCount('close'), state.closeListeners);
      assert.equal(otherTouched, 0);
      assert.deepEqual(otherState.released, []);
      assert.deepEqual(otherState.socketUnrefs, []);

      // 失败后迟到的成功 close、回调错误和重复 stop 都保持原 Promise/原错误。
      mock.server.emit('close');
      firstCallback();
      firstCallback(new Error('late callback failed'));
      assert.equal(mock.stop(), closing);
      await assert.rejects(mock.stop(), (error) => error === failure);
      assert.equal(state.released.length, 3);
      assert.equal(state.forced, 1);
      assert.equal(state.closes, 2);
      assert.equal(serverUnrefs, stubbornListener ? 1 : 0);
      assert.equal(timers.size, 0);
      assert.equal(mock.server.listenerCount('close'), state.closeListeners);
    });
  }
}

test('MockDshServer.stop: 超时仍监听，沿用同一次释放与 close/unref 兜底，不另开预算', async (t) => {
  const { mock, timers, state } = fixture(t);
  let serverUnrefs = 0;
  t.mock.getter(mock.server, 'listening', () => true);
  t.mock.method(mock.server, 'unref', () => { serverUnrefs++; });
  t.mock.method(mock.server, 'close', (callback) => {
    state.closes++;
    if (state.closes === 1) return; // 等待原 timer，不兑现 callback/close。
    assert.equal(state.closes, 2);
    mock.server.emit('close');
    callback(new Error('timeout fallback callback failed'));
  });
  trackedSocket(mock, state, 'first-throws', { throws: true });
  trackedSocket(mock, state, 'upgrade', { onDestroy: () => mock.server.emit('close') });
  let firstError;
  const closing = mock.stop();
  const rejected = assert.rejects(closing, (error) => {
    firstError = error;
    assert.match(error.message, /MockDshServer.stop timeout \(17ms\)/);
    return true;
  });
  await Promise.resolve();
  assert.equal(timers.size, 1);
  assert.equal(state.released.length, 0, '原预算内保持优雅等待');
  const [id, timer] = [...timers][0];
  assert.equal(timer.ms, 17);
  timers.delete(id);
  timer.callback();
  await rejected;
  assert.deepEqual(state.released, ['first-throws', 'upgrade']);
  assert.deepEqual(state.socketUnrefs, ['first-throws', 'upgrade']);
  assert.equal(state.forced, 1);
  assert.equal(state.closes, 2);
  assert.equal(serverUnrefs, 1);
  assert.equal(timers.size, 0, '补偿 close 不另开等待预算');
  assert.equal(mock.server.listenerCount('close'), state.closeListeners);
  mock.server.emit('close');
  assert.equal(mock.stop(), closing);
  await assert.rejects(mock.stop(), (error) => error === firstError);
  assert.equal(state.released.length, 2);
  assert.equal(state.forced, 1);
  assert.equal(state.closes, 2);
  assert.equal(serverUnrefs, 1);
});

test('MockDshServer.stop: 已见 server close 但仍登记活动连接，NOT_RUNNING 不能伪报释放成功', async (t) => {
  const { mock, timers, state } = fixture(t);
  trackedSocket(mock, state, 'residual-upgrade');
  mock.server.emit('close');
  const failure = Object.assign(new Error('not running with residual socket'), { code: 'ERR_SERVER_NOT_RUNNING' });
  t.mock.method(mock.server, 'close', (callback) => { state.closes++; callback(failure); });
  await assert.rejects(mock.stop(), (error) => error === failure);
  assert.deepEqual(state.released, ['residual-upgrade']);
  assert.deepEqual(state.socketUnrefs, ['residual-upgrade']);
  assert.equal(state.closes, 1);
  assert.equal(state.forced, 1);
  assert.equal(mock.sockets.size, 0);
  assert.equal(timers.size, 0);
  assert.equal(mock.server.listenerCount('close'), state.closeListeners);
});

test('MockDshServer.stop: 未监听的 server 回 ERR_SERVER_NOT_RUNNING 视为已释放', async (t) => {
  const { mock, timers, state } = fixture(t);
  t.mock.method(mock.server, 'close', (callback) => callback(Object.assign(new Error('not running'), { code: 'ERR_SERVER_NOT_RUNNING' })));
  await mock.stop();
  assert.equal(timers.size, 0);
});

test('withCleanup: 正常返回值保持、逐项按序回收', async () => {
  const calls = [];
  const value = {};
  assert.equal(await withCleanup(async () => value, [() => calls.push(1), async () => calls.push(2)]), value);
  assert.deepEqual(calls, [1, 2]);
});

test('withCleanup: 无业务错误时显性报告清理首错/多错且不跳过后续回收', async () => {
  const a = new Error('probe cleanup');
  const b = new Error('mock cleanup');
  let ran = false;
  await assert.rejects(withCleanup(async () => {}, [() => { throw a; }, () => { ran = true; }]), (error) => error === a);
  assert.equal(ran, true);
  await assert.rejects(withCleanup(async () => {}, [() => { throw a; }, async () => { throw b; }]), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [a, b]);
    return true;
  });
});

test('withCleanup: 业务错误与 probe/mock 清理错误同时存在，保留业务原对象', async () => {
  const business = Object.freeze(new Error('business first'));
  const calls = [];
  await assert.rejects(withCleanup(async () => { throw business; }, [
    () => { calls.push('probe'); throw new Error('probe cleanup'); },
    async () => { calls.push('mock'); throw new Error('mock cleanup'); },
  ]), (error) => error === business);
  assert.deepEqual(calls, ['probe', 'mock']);
});

// 受控fake只证明作用域与调用顺序，不冒充真实OS监听/stdio句柄回收。
for (const phase of ['setup', 'construct']) {
  for (const failure of [Object.freeze(new Error('scope first failure')), undefined]) {
    test(`withMockProbe: start成功后${phase}抛错仍stop且保持${failure === undefined ? 'undefined' : '冻结首错'}`, async () => {
      const calls = [];
      const mock = {
        async start() { calls.push('start'); },
        async stop() { calls.push('stop'); throw new Error('secondary stop'); },
      };
      let rejected = false;
      try {
        await withMockProbe(mock, async (useProbe) => {
          await mock.start();
          calls.push(phase);
          if (phase === 'setup') throw failure;
          useProbe(() => { throw failure; });
          assert.fail('构造失败后不能继续body');
        });
      } catch (error) {
        rejected = true;
        assert.equal(error, failure);
      }
      assert.equal(rejected, true);
      assert.deepEqual(calls, ['start', phase, 'stop']);
    });
  }
}

test('withMockProbe: probe close失败不跳过stop，业务冻结首错不附写', async () => {
  const calls = [];
  const business = Object.freeze(new Error('scope body first'));
  await assert.rejects(withMockProbe({
    async start() { calls.push('start'); },
    async stop() { calls.push('stop'); throw new Error('secondary stop'); },
  }, async (useProbe) => {
    calls.push('body');
    useProbe(() => ({ async close() { calls.push('close'); throw new Error('secondary close'); } }));
    throw business;
  }), (error) => error === business);
  assert.deepEqual(calls, ['body', 'close', 'stop']);
  assert.deepEqual(Object.keys(business), []);
});

for (const failures of ['close', 'stop', 'both', 'none']) {
  test(`withMockProbe: 无业务错时清理结果 ${failures}`, async () => {
    const calls = [];
    const closeError = new Error('close first');
    const stopError = new Error('stop second');
    const result = withMockProbe({ async stop() {
      calls.push('stop');
      if (failures === 'stop' || failures === 'both') throw stopError;
    } }, async (useProbe) => {
      useProbe(() => ({ async close() {
        calls.push('close');
        if (failures === 'close' || failures === 'both') throw closeError;
      } }));
      return 'kept-value';
    });
    if (failures === 'none') assert.equal(await result, 'kept-value');
    else await assert.rejects(result, (error) => {
      if (failures === 'both') {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors, [closeError, stopError]);
      } else assert.equal(error, failures === 'close' ? closeError : stopError);
      return true;
    });
    assert.deepEqual(calls, ['close', 'stop']);
  });
}

test('withCleanup: throw undefined 仍是业务失败，不以 cleanup 替换', async () => {
  let rejected = false;
  try {
    await withCleanup(() => { throw undefined; }, [() => { throw new Error('cleanup'); }]);
  } catch (error) {
    rejected = true;
    assert.equal(error, undefined);
  }
  assert.equal(rejected, true);
});
