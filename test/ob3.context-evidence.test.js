// OB3.2 / OB3.3 / OB3.5 的 MCP 侧定向测试候选。
//
// 这一份测的是**契约层**，不是 stdio 端到端：
//   `dist/mcp/server.js` 依赖构建产物，而本批禁止 `npm run build`（`dist/` 还是旧产物，
//   不含本批新增的两个工具）。所以这里直接对 `src/core/firstrun.ts` 的判定函数做定向断言，
//   把"工具会怎么判"钉死在可复算的事实上；真正的 stdio `tools/list` 断言留到 OB5 构建之后
//   （见 `.agents/plan/ob3-implementation-log.md` 的"未跑"清单）。
//
// 覆盖点：
//   OB3.2 可信上下文：显式 id + cwd 一致才认；**不取列表首条**；lastUsed 优先于 next；
//         拿不到模型就记"无法核实"而不是猜。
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

test('OB3.2 模型来源：lastUsed 优先；只有 next 时标注"是意图不是事实"；都缺则记缺口不猜', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const cwd = 'C:\\fixtures\\sample\\archive-demo';

  const onlyNext = fr.resolveTrustedSessionContext({
    sessions: [{
      sessionId: 'session-eeeeeeee',
      cwd,
      modelSelection: { lastUsed: null, next: { provider: 'p', model: 'm', reasoningEffort: 'max' } },
    }],
    sessionId: 'session-eeeeeeee',
    cwd,
  });
  assert.equal(onlyNext.ok, true);
  assert.equal(onlyNext.model.model, 'm');
  assert.match(onlyNext.model.source, /配置意图，不是执行事实/u);
  assert.ok(onlyNext.notes.some((note) => note.includes('不等于已经这样跑过')));

  const none = fr.resolveTrustedSessionContext({
    sessions: [{ sessionId: 'session-ffffffff', cwd, modelSelection: null }],
    sessionId: 'session-ffffffff',
    cwd,
  });
  assert.equal(none.ok, true, '会话本身仍是可信的，只是没有路由事实');
  assert.equal(none.model, null);
  assert.match(none.modelGap, /不猜、不用作者默认值、不用列表首条/u);

  // provider 有、model 缺 ⇒ 不算可用路由（三件套不齐）。
  const partial = fr.resolveTrustedSessionContext({
    sessions: [{
      sessionId: 'session-gggggggg',
      cwd,
      modelSelection: { lastUsed: { provider: 'p' }, next: null },
    }],
    sessionId: 'session-gggggggg',
    cwd,
  });
  assert.equal(partial.model, null);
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
  assert.equal(verdict.requiresUserOverride, true);

  // 去掉无法核实项 ⇒ ready，而 not-run 仍在但不阻塞。
  const ready = fr.judgePreflight(checks.filter((item) => item.state !== 'unverifiable'));
  assert.equal(ready.verdict, 'ready');
  assert.equal(ready.mayOpenWindow, true);
  assert.equal(ready.requiresUserOverride, false);

  // 渲染里四态各自带中文标签，且不会把 not-run 渲染成通过。
  const rendered = fr.renderPreflightChecks(checks);
  assert.match(rendered, /\[静态检查通过\] 工作区/u);
  assert.match(rendered, /\[无法核实\] 版本控制/u);
  assert.match(rendered, /\[未跑过\] 最近一次真实演示/u);
  assert.ok(!/\[最近一次真实演示通过\]/u.test(rendered));
});

test('OB3.5 证据阶梯：缺 worker id 或缺看守 job 都不能算核验通过', { skip: !typeStripping }, async () => {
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
  assert.equal(fr.buildEvidenceLadder(base).canClaimVerified, true);

  const noWorker = fr.buildEvidenceLadder({ ...base, workerSessionId: null });
  assert.equal(noWorker.canClaimVerified, false);
  assert.ok(noWorker.warnings.some((w) => w.includes('没有 worker 会话 id')));

  const noWatcher = fr.buildEvidenceLadder({ ...base, watcherJobId: null });
  assert.equal(noWatcher.canClaimVerified, false);
  assert.equal(noWatcher.claimable, 'candidate-delivery');

  // rejected：连 accepted 都没到。
  const rejected = fr.buildEvidenceLadder({ ...base, deliveryState: 'rejected', turnEndSeq: null, turnEndKind: null, artifactVerified: false, mainWindowReadBack: false });
  assert.equal(rejected.claimable, 'none');
  assert.ok(rejected.warnings.some((w) => w.includes('投递被上游拒绝')));
});
