// OB3.2 / OB3.3 / OB3.5 的 MCP 侧定向测试候选。
//
// 这一份测的是**契约层**，不是 stdio 端到端：
//   `dist/mcp/server.js` 依赖构建产物，而本批禁止 `npm run build`（`dist/` 还是旧产物，
//   不含本批新增的两个工具）。所以这里直接对 `src/core/firstrun.ts` 的判定函数做定向断言，
//   把"工具会怎么判"钉死在可复算的事实上；真正的 stdio `tools/list` 断言留到 OB5 构建之后
//   （见 `.agents/plan/ob3-implementation-log.md` 的"未跑"清单）。
//
// 覆盖点：
//   OB3.2 可信上下文：显式 id + cwd 一致才认；**不取列表首条**；只认完整 lastUsed；
//         next 不回退、不补齐；拿不到模型就记"无法核实"而不是猜。
//   OB3.3 前置判定：缺前置/无法核实都不许开窗；not-run 不阻塞；状态计数不合并。
//   OB3.5 证据阶梯：四级不跳级；缺 worker/看守/回读/游标任一都不许 canClaimVerified。
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const typeStripping = typeof process.features?.typescript === 'string' && process.features.typescript !== 'false';

async function loadFirstRun() {
  return await import(pathToFileURL(join(REPO_ROOT, 'src', 'core', 'firstrun.ts')).href);
}

/** 造两条会话：一条是本会话（cwd 匹配），一条是"最近更新的别的窗口"（列表首条） */
function sessions(cwd) {
  return [
    {
      sessionId: 'session-aaaaaaaa-1111-4bbb-8ccc-000000000001',
      cwd: 'E:\\other\\project',
      modelSelection: {
        lastUsed: { provider: 'modelreply', model: 'step-5-preview', reasoningEffort: 'max' },
        next: { provider: 'modelreply', model: 'step-5-preview', reasoningEffort: 'max' },
      },
    },
    {
      sessionId: 'session-bbbbbbbb-2222-4bbb-8ccc-000000000002',
      cwd,
      modelSelection: {
        lastUsed: { provider: 'modelreply', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' },
        next: { provider: 'modelreply', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' },
      },
    },
  ];
}

test('OB3.2 不取列表首条：首条是别的窗口时，显式 id 必须命中本会话那条', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const cwd = 'C:\\fixtures\\sample\\archive-demo';
  const result = fr.resolveTrustedSessionContext({
    sessions: sessions(cwd),
    sessionId: 'session-bbbbbbbb-2222-4bbb-8ccc-000000000002',
    cwd,
  });
  assert.equal(result.ok, true);
  // 模型必须来自**本会话**（deepseek），不是首条那条（step-5-preview）——这正是 QA-R3-P1 的坑。
  assert.equal(result.model.model, 'deepseek-v4.1-flash');
  assert.match(result.model.source, /lastUsed/u);
  assert.ok(result.notes.some((note) => note.includes('不是列表首条')));
});

test('OB3.2 不传 id 就明确失败，绝不回退到首条', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const cwd = 'C:\\fixtures\\sample\\archive-demo';
  const result = fr.resolveTrustedSessionContext({ sessions: sessions(cwd), cwd });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NO_IDENTITY');
  assert.match(result.message, /不会从 session\/list 首条/u);
});

test('OB3.2 id 不存在 / cwd 不一致 / 双形态歧义：三种失败各自可读，不猜', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const cwd = 'C:\\fixtures\\sample\\archive-demo';

  const notFound = fr.resolveTrustedSessionContext({ sessions: sessions(cwd), sessionId: 'session-deadbeef', cwd });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.code, 'SESSION_NOT_FOUND');

  const wrongCwd = fr.resolveTrustedSessionContext({
    sessions: sessions(cwd),
    sessionId: 'session-aaaaaaaa-1111-4bbb-8ccc-000000000001',
    cwd,
  });
  assert.equal(wrongCwd.ok, false);
  assert.equal(wrongCwd.code, 'CWD_MISMATCH');
  assert.match(wrongCwd.message, /不一致/u);
  assert.match(wrongCwd.hint, /不要继续开窗/u);

  // 同一会话的两种 id 形态同时出现 ⇒ 歧义，不选边。
  const dup = fr.resolveTrustedSessionContext({
    sessions: [
      { sessionId: 'session-cccccccc', cwd },
      { sessionId: 'cccccccc', cwd },
    ],
    sessionId: 'session-cccccccc',
    cwd,
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'AMBIGUOUS');

  // 投影里没有 cwd ⇒ 无法证明是同一个，按不一致处理。
  const noCwd = fr.resolveTrustedSessionContext({
    sessions: [{ sessionId: 'session-dddddddd', modelSelection: null }],
    sessionId: 'session-dddddddd',
    cwd,
  });
  assert.equal(noCwd.ok, false);
  assert.equal(noCwd.code, 'CWD_MISMATCH');
});

test('OB3.2 模型来源：只认完整 lastUsed；next 不回退、不补齐；缺口不猜', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const cwd = 'C:\\fixtures\\sample\\archive-demo';
  const lastUsed = { provider: 'p', model: 'm', reasoningEffort: 'max' };
  const next = { provider: 'next-p', model: 'next-m', reasoningEffort: 'high' };
  const context = (modelSelection) => fr.resolveTrustedSessionContext({
    sessions: [{ sessionId: 'session-eeeeeeee', cwd, modelSelection }],
    sessionId: 'session-eeeeeeee',
    cwd,
  });

  const complete = context({ lastUsed, next });
  assert.equal(complete.ok, true);
  assert.deepEqual(complete.model, {
    ...lastUsed,
    source: 'session/list modelSelection.lastUsed（上一轮真实路由，非当前可达性证明）',
  });
  assert.equal(complete.modelGap, null);

  const onlyNext = context({ lastUsed: null, next });
  assert.equal(onlyNext.ok, true);
  assert.equal(onlyNext.model, null, 'next 完整也不代表上一轮实跑');
  assert.match(onlyNext.modelGap, /缺完整 lastUsed.*next 仅是配置意图，不能当实跑路由/u);
  assert.ok(onlyNext.notes.some((note) => note.includes('只作配置意图') && note.includes('执行事实仍须核 lastUsed')));

  const none = context(null);
  assert.equal(none.ok, true, '会话本身仍是可信的，只是没有路由事实');
  assert.equal(none.model, null);
  assert.match(none.modelGap, /请由用户点名，不猜默认值/u);

  // provider/model/effort 任一缺失或空白，都不能用完整 next 补齐。
  for (const field of ['provider', 'model', 'reasoningEffort']) {
    for (const value of [undefined, '', ' ']) {
      const partial = context({ lastUsed: { ...lastUsed, [field]: value }, next });
      assert.equal(partial.ok, true);
      assert.equal(partial.model, null, `${field}=${String(value)} 不构成完整实跑路由`);
      assert.match(partial.modelGap, /缺完整 lastUsed（provider\/model\/reasoningEffort）/u);
    }
  }
});

test('SO-08 next-config 只用于配置选择，不修改 lastUsed 执行事实或回退到已切走模型', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const cwd = 'C:\\fixtures\\sample\\archive-demo';
  const rows = sessions(cwd);
  rows[1].modelSelection.next = { provider: 'new-provider', model: 'new-model', reasoningEffort: 'high' };
  const input = { sessions: rows, sessionId: rows[1].sessionId, cwd };
  assert.equal(fr.resolveTrustedSessionContext(input).model.model, 'deepseek-v4.1-flash');
  const selected = fr.resolveTrustedSessionContext({ ...input, routePreference: 'next-config' });
  assert.equal(selected.model.model, 'new-model');
  assert.match(selected.model.source, /next.*配置意图/u);
  rows[1].modelSelection.next.reasoningEffort = '';
  const incomplete = fr.resolveTrustedSessionContext({ ...input, routePreference: 'next-config' });
  assert.equal(incomplete.model, null, 'incomplete next does not silently choose the old model');
  assert.match(incomplete.modelGap, /不回退/u);
});

test('OB3.3 前置判定：四态计数分开，not-run 不阻塞，缺前置/无法核实都拦', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const checks = [
    { id: 'workspace', label: '工作区', state: 'static-ok', detail: 'ok' },
    { id: 'model', label: '模型路由', state: 'static-ok', detail: 'ok' },
    { id: 'repo', label: '版本控制', state: 'unverifiable', detail: '无法判定' },
    { id: 'demo', label: '最近一次真实演示', state: 'not-run', detail: '没跑过' },
  ];
  const verdict = fr.judgePreflight(checks);
  assert.equal(verdict.verdict, 'unknown');
  assert.equal(verdict.mayOpenWindow, false);
  assert.equal(verdict.blockers.length, 0);
  assert.equal(verdict.unknowns.length, 1);
  assert.equal(verdict.unknowns[0].id, 'repo');
  assert.equal(verdict.requiresUserOverride, false, '用户授权不能覆盖缺失的事实证据');
  assert.equal(verdict.requiresEvidence, true);

  // 去掉无法核实项 ⇒ ready，而 not-run 仍在但不阻塞。
  const ready = fr.judgePreflight(checks.filter((item) => item.state !== 'unverifiable'));
  assert.equal(ready.verdict, 'ready');
  assert.equal(ready.mayOpenWindow, true);
  assert.equal(ready.requiresUserOverride, false);
  assert.equal(ready.requiresEvidence, false);

  // 渲染里四态各自带中文标签，且不会把 not-run 渲染成通过。
  const rendered = fr.renderPreflightChecks(checks);
  assert.match(rendered, /\[静态检查通过\] 工作区/u);
  assert.match(rendered, /\[无法核实\] 版本控制/u);
  assert.match(rendered, /\[未跑过\] 最近一次真实演示/u);
  assert.ok(!/\[最近一次真实演示通过\]/u.test(rendered));
});

test('OB3.5 证据阶梯：受理、可信独立关联、产物、回读必须构成连续前缀', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const base = {
    runId: '20261025-170309-hhhhhh',
    cwd: 'C:\\fixtures\\sample\\archive-demo',
    workerSessionId: 'session-11111111',
    watcherJobId: 'job-9',
    frozenAfterSeq: 5,
    turnEndSeq: 12,
    turnEndKind: 'completed',
    deliveryState: 'accepted',
    artifactVerified: true,
    mainWindowReadBack: true,
  };
  // 合成可信层夹具，仅验证纯函数合同，不是真实 MCP 独立回取或端到端实证。
  // source 字符串不能自证可信；生产 MCP 仅从原生调用/结果独立回取，不接受调用方透传布尔关联。
  const correlation = {
    source: 'independent-readback',
    runId: base.runId,
    cwd: base.cwd,
    workerSessionId: base.workerSessionId,
    frozenAfterSeq: base.frozenAfterSeq,
    turnEndSeq: base.turnEndSeq,
    turnEndKind: base.turnEndKind,
    firstTurnEndAfterFreeze: true,
  };
  const watcherCorrelation = { ...correlation, watcherJobId: base.watcherJobId };
  base.independentCorrelation = correlation;
  base.independentWatcherCorrelation = watcherCorrelation;
  const expectPrefix = (record, claimable) => {
    const ladder = fr.buildEvidenceLadder(record);
    const levels = ['none', 'accepted', 'completed', 'candidate-delivery', 'verified-pass'];
    const count = levels.indexOf(claimable);
    assert.notEqual(count, -1);
    assert.deepEqual(ladder.steps.map((step) => step.id), levels.slice(1));
    assert.deepEqual(ladder.steps.map((step) => step.reached), [0, 1, 2, 3].map((index) => index < count));
    assert.equal(ladder.claimable, claimable);
    assert.equal(ladder.canClaimVerified, claimable === 'verified-pass');
    return ladder;
  };
  const full = expectPrefix(base, 'verified-pass');
  assert.equal(full.correlationState, 'verified');
  assert.deepEqual(full.warnings, []);
  expectPrefix({ ...base, artifactVerified: false }, 'completed');
  expectPrefix({ ...base, mainWindowReadBack: false }, 'candidate-delivery');

  const noWorker = expectPrefix({ ...base, workerSessionId: null }, 'accepted');
  assert.equal(noWorker.correlationState, 'unverifiable');
  assert.ok(noWorker.warnings.some((w) => w.includes('没有 worker 会话 id')));

  const noWatcher = expectPrefix({ ...base, watcherJobId: null, independentWatcherCorrelation: null }, 'accepted');
  assert.equal(noWatcher.correlationState, 'unverifiable');
  assert.equal(noWatcher.workerCorrelationState, 'verified');
  assert.equal(noWatcher.watcherCorrelationState, 'unverifiable');
  assert.ok(noWatcher.warnings.some((w) => w.includes('没有看守作业 id')));

  // 文件/回读、caller supplied watcher id 都不能补 worker/watcher 关联。
  for (const independentCorrelation of [null, undefined]) {
    const unlinked = expectPrefix({ ...base, independentCorrelation }, 'accepted');
    assert.equal(unlinked.correlationState, 'unverifiable');
  }
  const selfReportedWatcher = expectPrefix({ ...base, independentWatcherCorrelation: null }, 'accepted');
  assert.equal(selfReportedWatcher.watcherCorrelationState, 'unverifiable');
  assert.ok(selfReportedWatcher.warnings.some((w) => w.includes('没有独立关联的 watcher 终态')));
  expectPrefix({ ...base, turnEndSeq: null, turnEndKind: null }, 'accepted');
  expectPrefix({ ...base, frozenAfterSeq: base.turnEndSeq }, 'accepted');
  for (const patch of [
    { source: 'caller-report' }, { workerSessionId: 'other-worker' },
    { frozenAfterSeq: 4 }, { firstTurnEndAfterFreeze: false },
  ]) {
    const mismatched = expectPrefix({ ...base, independentCorrelation: { ...correlation, ...patch } }, 'accepted');
    assert.equal(mismatched.correlationState, 'unverifiable');
  }

  // 即使关联、终态和文件齐全，也不补 unknown/null 的受理，不据此重发。
  for (const deliveryState of ['unknown', null]) {
    const pending = expectPrefix({ ...base, deliveryState }, 'none');
    assert.equal(pending.correlationState, 'verified', '关联不能代替 accepted');
    assert.equal(pending.watcherCorrelationState, 'verified', '看守关联不能代替 accepted');
    assert.ok(pending.warnings.some((w) => w.includes(deliveryState === null ? 'null' : 'unknown')
      && w.includes('受理待核') && w.includes('禁止据此自动重发')));
  }

  // rejected 无终态也不能断言现场必未执行；有终态按冲突待核，均禁自动重投。
  const rejected = expectPrefix({ ...base, deliveryState: 'rejected', turnEndSeq: null, turnEndKind: null, artifactVerified: false, mainWindowReadBack: false }, 'none');
  assert.ok(rejected.warnings.some((w) => w.includes('投递 rejected')
    && w.includes('不能推断现场必未执行') && w.includes('禁止自动重投')));
  const conflict = expectPrefix({ ...base, deliveryState: 'rejected' }, 'none');
  assert.ok(conflict.warnings.some((w) => w.includes('冲突') && w.includes('待核')
    && w.includes('禁止自动重投') && w.includes('不自动补 accepted')));

  for (const turnEndKind of ['aborted', 'error']) {
    const stopped = expectPrefix({ ...base, turnEndKind, independentCorrelation: { ...correlation, turnEndKind }, independentWatcherCorrelation: { ...watcherCorrelation, turnEndKind } }, 'accepted');
    assert.equal(stopped.correlationState, 'verified');
    assert.ok(stopped.warnings.some((w) => w.includes(turnEndKind) && w.includes('不自动')));
  }
});
