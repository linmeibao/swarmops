// OB3.1–OB3.7 定向测试候选（本批不跑全量，只做单文件定向自测）。
//
// 为什么直接 import `src/core/firstrun.ts` 而不是 `dist/`：
//   本批纪律禁止 `npm run build`，而 `dist/` 是上一次构建的产物（且不含本批新增文件）。
//   若测 `dist/`，测到的是旧代码或干脆 import 失败。`core/firstrun.ts` 刻意只依赖 Node
//   内置模块，因此可被 Node 的 type-stripping 直接导入（与 `test/ob2.runtime.test.js` 同款）。
//   运行时没有 type-stripping 时整份 skip 并打印原因——不静默假绿。
//
// 覆盖点（逐条对应批次任务）：
//   OB3.1 `/swarmops` 注册：有 commands 服务即注册；没有则走 inject 补注册；两者都没有时
//         明确报告（不静默消失）；注册/执行抛错都不拖垮宿主；不注册到 `exports["."]` 的库 API。
//   OB3.2 自然语言触发：中英文常见说法进同一流程；可信上下文取自调用对象而非列表首条。
//   OB3.3 前置检查 + 一次授权说明：四态并列；缺前置/无法核实都不许开窗；说明含五件事。
//   OB3.4 唯一 runId 与落点：格式固定、不用模型起名、撞名换新、绝不覆盖既有目录。
//   OB3.5 证据阶梯：accepted/completed/候选交付/核验通过四级不跳级；缺证据不许写"已验证"。
//   OB3.6 失败场景提示：V2 §4.6 每个场景都有卡；unknown 不重投；停看守≠停业务。
//   OB3.7 任务模板与二次运行：三个低风险模板、白名单与验收可改、不默认并行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SCRATCH_ROOT = join(REPO_ROOT, 'tmp', 'ob3-scratch');

/** type-stripping 是否可用（不可用则整份 skip，绝不假绿） */
const typeStripping = typeof process.features?.typescript === 'string' && process.features.typescript !== 'false';

/** 动态导入 src 下的 .ts（Node 缓存同一份模块实例） */
async function loadFirstRun() {
  return await import(pathToFileURL(join(REPO_ROOT, 'src', 'core', 'firstrun.ts')).href);
}

/**
 * 动态导入 host 侧命令实现（`src/host/commands.ts`）。
 *
 * 为什么需要"说明符重写副本"：Node 的 type-stripping **不会**把 `import '../core/firstrun.js'`
 * 映射到 `firstrun.ts`（实测 v24.17.0：ERR_MODULE_NOT_FOUND）。而该 `.js` 说明符是**必须**的——
 * 编译后（`dist/host/commands.js`）只有 `.js` 能解析。本批禁止 `npm run build`，所以：
 *   ① 把两个真实源文件复制到 `tmp/` 下；
 *   ② **只改相对 import 的扩展名**（`.js` → `.ts`），其余字节不动；
 *   ③ 导入那份副本，从而执行**真实源文本**（类型被剥离，逻辑一行没变）。
 *
 * 诚实边界：这证明的是"源文本逻辑可执行且行为符合断言"，**不**证明"编译产物在宿主里可加载"。
 * 后者需要构建 + 真机，属 OB5/OB6（已记进实施日志的"未跑"清单）。
 */
async function loadHostCommand() {
  const dir = join(SCRATCH_ROOT, 'rewrite');
  mkdirSync(dir, { recursive: true });
  const pairs = [
    [join(REPO_ROOT, 'src', 'core', 'firstrun.ts'), join(dir, 'firstrun.ts')],
    [join(REPO_ROOT, 'src', 'core', 'candidate-generation.ts'), join(dir, 'candidate-generation.ts')],
    [join(REPO_ROOT, 'src', 'host', 'commands.ts'), join(dir, 'commands.ts')],
  ];
  for (const [from, to] of pairs) {
    const source = readFileSync(from, 'utf8')
      // 只重写相对说明符的扩展名：'../core/firstrun.js' → './firstrun.ts'
      .replace(/from '\.\.\/core\/firstrun\.js'/gu, "from './firstrun.ts'")
      .replace(/from '\.\.\/core\/candidate-generation\.js'/gu, "from './candidate-generation.ts'");
    writeFileSync(to, source, 'utf8');
  }
  return await import(pathToFileURL(join(dir, 'commands.ts')).href);
}

/** 动态导入 host 入口的接线层（纯 JS，无构建依赖；缺 dist 产物时应降级而不是消失） */
async function loadWiring() {
  return await import(pathToFileURL(join(REPO_ROOT, 'lib', 'index.js')).href);
}

/** 造一个只属于本用例的临时目录（全部落在仓库 tmp/ 下，不碰系统 Temp） */
function scratch(label) {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  return mkdtempSync(join(SCRATCH_ROOT, `${label}-`));
}

/** 固定时钟：避免用例依赖真实时间（runId 的随机段另由 random 注入固定） */
const FIXED_NOW = new Date(2026, 9, 25, 17, 3, 9); // 2026-10-25 17:03:09 本地时间

/* ============ OB3.4：runId 与落点 ============ */

test('OB3.4 runId 形态固定为 <yyyyMMdd-HHmmss>-<6位>，且只由代码产出（不接受模型起名）', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const runId = fr.generateRunId(FIXED_NOW, () => 'a1b2c3');
  assert.equal(runId, '20261025-170309-a1b2c3');
  assert.equal(fr.RUN_ID_PATTERN.test(runId), true);

  // 随机段非法（大写/长度不对）直接拒绝——不给"看起来像 runId"的东西开口子。
  assert.throws(() => fr.generateRunId(FIXED_NOW, () => 'ABC123'), /6 位小写字母或数字/u);
  assert.throws(() => fr.generateRunId(FIXED_NOW, () => 'abc12'), /6 位小写字母或数字/u);

  // 路径构造函数同样校验形态：模型自造的名字进不来。
  assert.throws(() => fr.demoRelativeDir('my-demo'), /runId 形态非法/u);
  assert.throws(() => fr.demoRelativeFile('../../etc/passwd'), /runId 形态非法/u);

  // 默认（不注入随机）也必须合规且两次不同（36^6 空间；同一秒内撞名概率极低）。
  const a = fr.generateRunId(FIXED_NOW);
  const b = fr.generateRunId(FIXED_NOW);
  assert.match(a, fr.RUN_ID_PATTERN);
  assert.match(b, fr.RUN_ID_PATTERN);
  assert.notEqual(a, b);
});

test('OB3.4 落点：专用子目录 + 固定文件名 + 交接档；writeSet 就是全部写入点', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const dir = scratch('plan');
  const result = fr.planDemoRun({ cwd: dir, now: FIXED_NOW, random: () => 'q1w2e3' });
  assert.equal(result.ok, true);
  const plan = result.plan;

  assert.equal(plan.runId, '20261025-170309-q1w2e3');
  assert.equal(plan.dir, join(dir, '.agents', 'demo', plan.runId));
  assert.equal(plan.filePath, join(plan.dir, 'hello.txt'));
  assert.equal(plan.content, 'Hello from SwarmOps');
  // 交接档放在 .agents/session（不是 demo 目录），文件名含 runId ⇒ 天然不覆盖。
  assert.equal(plan.handoffPath, join(dir, '.agents', 'session', 'handoff-2026-10-25-SwarmOps-demo-20261025-170309-q1w2e3.md'));
  assert.deepEqual(plan.writeSet, [plan.filePath, plan.handoffPath]);
  // 只读：计划过程不得创建任何目录/文件。
  assert.equal(fr.detectRepoExposure(dir, { gitRoot: null }).isRepo, false);
  assert.throws(() => readFileSync(plan.filePath, 'utf8'));
  rmSync(dir, { recursive: true, force: true });
});

test('OB3.4 不覆盖：目标目录已存在就换新 runId；连续撞名显式失败而不是写入既有目录', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const dir = scratch('no-overwrite');
  const first = fr.planDemoRun({ cwd: dir, now: FIXED_NOW, random: () => 'aaaaaa' });
  assert.equal(first.ok, true);
  mkdirSync(first.plan.dir, { recursive: true });
  writeFileSync(join(first.plan.dir, 'hello.txt'), '旧内容不得被改', 'utf8');

  // 同一随机段再算一次 ⇒ 必须换一个 runId，且不指向既有目录。
  const second = fr.planDemoRun({ cwd: dir, now: FIXED_NOW, random: () => 'bbbbbb' });
  assert.equal(second.ok, true);
  assert.notEqual(second.plan.runId, first.plan.runId);
  assert.notEqual(second.plan.dir, first.plan.dir);

  // 随机段永远撞名 ⇒ 32 次后显式失败，且说明"不覆盖、不删除"。
  const stuck = fr.planDemoRun({ cwd: dir, now: FIXED_NOW, random: () => 'aaaaaa' });
  assert.equal(stuck.ok, false);
  assert.match(stuck.reason, /不会覆盖或删除任何既有目录/u);
  // 既有内容一字未动。
  assert.equal(readFileSync(join(first.plan.dir, 'hello.txt'), 'utf8'), '旧内容不得被改');
  rmSync(dir, { recursive: true, force: true });
});

test('OB3.4 产物核验四项：路径/内容/时间/哈希，任一不满足即不通过', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const dir = scratch('verify');
  const planned = fr.planDemoRun({ cwd: dir, now: FIXED_NOW, random: () => 'vvvvvv' });
  assert.equal(planned.ok, true);
  const plan = planned.plan;
  mkdirSync(plan.dir, { recursive: true });
  writeFileSync(plan.filePath, plan.content, 'utf8');
  const turnStart = Date.now() - 1000;

  const good = fr.verifyDemoArtifact({
    plan,
    actualPath: plan.filePath,
    content: plan.content,
    workerTurnStartMs: turnStart,
  });
  assert.equal(good.ok, true, JSON.stringify(good.checks));
  assert.equal(good.sha256, fr.sha256OfText(fr.DEMO_CONTENT));

  // ① 路径被自报带偏（读到别处）⇒ 不通过，并点名路径。
  const wrongPath = fr.verifyDemoArtifact({
    plan,
    actualPath: join(dir, 'hello.txt'),
    content: plan.content,
    workerTurnStartMs: turnStart,
  });
  assert.equal(wrongPath.ok, false);
  assert.equal(wrongPath.checks.find((c) => c.id === 'path').ok, false);
  assert.match(wrongPath.checks.find((c) => c.id === 'path').detail, /禁被自报路径带偏/u);

  // ② 内容不是固定串 ⇒ 不通过（旧 demo「内容是你的名字」就是这么被挡下的）。
  const wrongContent = fr.verifyDemoArtifact({
    plan,
    actualPath: plan.filePath,
    content: 'Hello from 张三',
    workerTurnStartMs: turnStart,
  });
  assert.equal(wrongContent.ok, false);
  assert.equal(wrongContent.checks.find((c) => c.id === 'content').ok, false);

  // ③ 拿不到 worker 轮次起点 ⇒ 记为"无法判定本轮产物"，不判通过（保守）。
  const noTurn = fr.verifyDemoArtifact({
    plan,
    actualPath: plan.filePath,
    content: plan.content,
    workerTurnStartMs: null,
  });
  assert.equal(noTurn.ok, false);
  assert.match(noTurn.checks.find((c) => c.id === 'mtime').detail, /无法判定是本轮产物/u);

  // ④ 旧残留（mtime 早于轮次起点）⇒ 不通过。
  const stale = fr.verifyDemoArtifact({
    plan,
    actualPath: plan.filePath,
    content: plan.content,
    workerTurnStartMs: Date.now() + 60_000,
  });
  assert.equal(stale.ok, false);
  assert.match(stale.checks.find((c) => c.id === 'mtime').detail, /疑似旧残留/u);
  rmSync(dir, { recursive: true, force: true });
});

/* ============ A03.3 P1-W：仅编辑的静态测试候选，未运行 ============ */

test('P1-W 规划成功不证明目录存在/可写/宿主已添加或 skill 消费来源', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const missing = join(REPO_ROOT, 'tmp', `ob3-not-created-p1w-${process.pid}-${Date.now()}`);
  assert.equal(existsSync(missing), false);
  const planned = fr.planDemoRun({ cwd: missing, now: FIXED_NOW, random: () => 'p1wabc' });
  assert.equal(planned.ok, true, '不存在的 cwd 仍可规划，这不是可用性证明');
  const checks = fr.buildWorkspacePreflightChecks(missing, planned);
  const byId = new Map(checks.map((item) => [item.id, item]));
  assert.equal(byId.get('workspace-plan').state, 'static-ok');
  assert.equal(byId.get('workspace-directory').state, 'missing-prerequisite');
  for (const id of ['workspace', 'workspace-registration', 'bundled-skill-consumption']) {
    assert.equal(byId.get(id).state, 'unverifiable', `${id} 缺证不得变绿`);
  }
  assert.equal(fr.judgePreflight(checks).mayOpenWindow, false);
  assert.equal(existsSync(missing), false, '计划和 stat 均不得建目录或写探针');
  const existing = fr.buildWorkspacePreflightChecks(REPO_ROOT, fr.planDemoRun({ cwd: REPO_ROOT }));
  assert.equal(existing.find((item) => item.id === 'workspace-directory').state, 'static-ok');
  assert.equal(existing.find((item) => item.id === 'workspace').state, 'unverifiable');
  assert.equal(fr.judgePreflight(existing).mayOpenWindow, false, '目录存在也不能顶替未证项');
  const file = join(REPO_ROOT, 'src', 'cli.ts');
  const nonDirectory = fr.buildWorkspacePreflightChecks(file, fr.planDemoRun({ cwd: file }));
  assert.equal(nonDirectory.find((item) => item.id === 'workspace-directory').state, 'missing-prerequisite');
});

test('P1-W 当前身份逐项匹配，next 不回退成实跑，缺 effort 保留未证', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const route = { provider: 'fixture-provider', model: 'fixture-model', reasoningEffort: 'high' };
  const sessions = [
    { sessionId: 'other', cwd: REPO_ROOT, modelSelection: { lastUsed: route } },
    { sessionId: 'current', cwd: REPO_ROOT, modelSelection: { next: route } },
  ];
  const context = (patch = {}) => fr.resolveTrustedSessionContext({ sessions, cwd: REPO_ROOT, sessionId: 'current', ...patch });
  assert.equal(context({ sessionId: null }).code, 'NO_IDENTITY');
  assert.equal(context({ sessionId: 'missing' }).code, 'SESSION_NOT_FOUND');
  assert.equal(context({ cwd: join(REPO_ROOT, 'wrong-root') }).code, 'CWD_MISMATCH');
  const nextOnly = context();
  assert.equal(nextOnly.ok, true);
  assert.equal(nextOnly.model, null, '不拿列表首条，也不把 next 当实跑');
  assert.match(nextOnly.modelGap, /next.*配置意图/);
  const lastUsed = context({ sessions: [{ sessionId: 'current', cwd: REPO_ROOT, modelSelection: { lastUsed: route } }] });
  assert.deepEqual(lastUsed.model, { ...route, source: 'session/list modelSelection.lastUsed（上一轮真实路由，非当前可达性证明）' });
  const noEffort = context({ sessions: [{ sessionId: 'current', cwd: REPO_ROOT, modelSelection: { lastUsed: { provider: 'p', model: 'm' }, next: route } }] });
  assert.equal(noEffort.model, null, '缺 effort 不用 next 补齐');
});

test('P1-W CLI/MCP 消费同一保守工作区检查，显式模型不绕过身份项', () => {
  const cli = readFileSync(join(REPO_ROOT, 'src', 'cli.ts'), 'utf8');
  const server = readFileSync(join(REPO_ROOT, 'src', 'mcp', 'server.ts'), 'utf8');
  assert.ok(cli.includes('buildWorkspacePreflightChecks(cwd, planned)'));
  assert.ok(server.includes('buildWorkspacePreflightChecks(cwd, planned)'));
  // CLI 也从 session/list 定向核身份：可核才 static-ok，核不到才 unverifiable；显式模型不得绕过这一项。
  assert.ok(cli.includes("id: 'current-identity', label: '当前调用会话身份与 cwd', state: trusted?.ok === true ? 'static-ok' : 'unverifiable'"));
  const block = server.slice(server.indexOf('async function toolSessionFirstRunCheck('), server.indexOf('async function toolSessionDemoVerify('));
  assert.ok(block.includes("id: 'current-identity'"));
  assert.ok(block.indexOf('await ctx.sessions.sessionList()') < block.indexOf('let route:'));
  assert.ok(!block.includes("id: 'workspace',\n    label: '工作区可写且落点唯一"));
  assert.ok(block.includes("state: trusted?.ok === true ? 'static-ok' : 'unverifiable'"));
});

/* ============ OB3.3：前置检查与授权说明 ============ */

test('OB3.3 前置四态：缺前置与无法核实都不开窗；not-run 只是"没跑过"，不阻塞', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const ok = (id) => ({ id, label: id, state: 'static-ok', detail: 'ok' });
  const never = { id: 'demo', label: '最近一次真实演示', state: 'not-run', detail: '没跑过' };

  const ready = fr.judgePreflight([ok('workspace'), ok('model'), never]);
  assert.equal(ready.verdict, 'ready');
  assert.equal(ready.mayOpenWindow, true, 'not-run 不该阻塞首次运行');

  const blocked = fr.judgePreflight([
    ok('workspace'),
    { id: 'model', label: '模型路由', state: 'missing-prerequisite', detail: '没有路由' },
    never,
  ]);
  assert.equal(blocked.verdict, 'blocked');
  assert.equal(blocked.mayOpenWindow, false);
  assert.match(blocked.summary, /缺前置 1 项：模型路由——本次不开窗/u);

  const unknown = fr.judgePreflight([
    ok('workspace'),
    { id: 'launcher', label: '看守启动命令', state: 'unverifiable', detail: '没取到' },
    never,
  ]);
  assert.equal(unknown.verdict, 'unknown');
  assert.equal(unknown.mayOpenWindow, false, '无法核实不等于可用，也不自动开窗');
  assert.equal(unknown.requiresUserOverride, false, '授权不能替代核验');
  assert.equal(unknown.requiresEvidence, true);
  assert.match(unknown.summary, /补齐证据后重新检查/u);
  assert.doesNotMatch(unknown.summary, /显式授权/u);

  // 四态词汇必须齐（可见/静态检查通过/缺前置/无法核实/未跑过/演示通过）。
  assert.deepEqual(
    Object.keys(fr.FIRST_RUN_STATE_LABELS).sort(),
    ['demo-passed', 'missing-prerequisite', 'not-run', 'static-ok', 'unverifiable', 'visible'].sort(),
  );
  // "未跑过"与"演示通过"必须是两个不同状态，且默认态不是通过。
  assert.notEqual(fr.FIRST_RUN_STATE_LABELS['not-run'], fr.FIRST_RUN_STATE_LABELS['demo-passed']);
  assert.equal(fr.FIRST_RUN_STATE_LABELS['not-run'], '未跑过');
});

test('OB3.3 一次性授权说明必须写清五件事 + 不做清单（不是每步一问）', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const dir = scratch('brief');
  const planned = fr.planDemoRun({ cwd: dir, now: FIXED_NOW, random: () => 'bbbbbb' });
  const text = fr.buildAuthorizationBriefing({
    plan: planned.plan,
    modelRoute: {
      provider: 'modelreply',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'max',
      source: '用户点名',
    },
    watcherLauncher: '"C:\\Program Files\\DSH\\DSH.exe" "C:\\pkg\\dist\\cli.js" watch',
    repoExposure: { isRepo: false, gitRoot: null, agentsIgnored: 'unknown', reason: '不在 Git 仓库内。' },
    workspaceEmpty: true,
  });

  assert.match(text, /1 个执行窗/u);
  assert.match(text, /1 个独立看守/u);
  assert.match(text, /会写哪些本地文件/u);
  for (const target of planned.plan.writeSet) assert.ok(text.includes(target), `说明里必须列出写入点 ${target}`);
  assert.match(text, /provider=modelreply \/ model=deepseek-v4\.1-flash \/ reasoningEffort=max/u);
  assert.match(text, /来源：用户点名/u);
  assert.match(text, /不预估金额/u, '不编造费用数字');
  assert.match(text, /danger-full-access/u);
  assert.match(text, /它不是文件系统沙箱/u);
  assert.match(text, /不执行 init/u);
  assert.match(text, /不修改既有 AGENTS\.md/u);
  assert.match(text, /不 stage Git/u);
  assert.match(text, /之后不再逐步追问/u);

  // 看守命令拿不到时，必须显式说"无法核实"，而不是省略这一段。
  const noLauncher = fr.buildAuthorizationBriefing({
    plan: planned.plan,
    modelRoute: { provider: 'p', model: 'm', reasoningEffort: 'e', source: 's' },
    watcherLauncher: null,
    repoExposure: { isRepo: false, gitRoot: null, agentsIgnored: 'unknown', reason: '不在 Git 仓库内。' },
    workspaceEmpty: null,
  });
  assert.match(noLauncher, /无法核实/u);
  rmSync(dir, { recursive: true, force: true });
});

test('OB3.4 Git/隐私暴露面：忽略=yes、未忽略=no、negate/通配=unknown（不猜）', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const root = scratch('exposure');
  mkdirSync(join(root, '.git'), { recursive: true });
  const proj = join(root, 'proj');
  mkdirSync(proj, { recursive: true });
  // 显式传 gitRoot：本测试目录本身在仓库 tmp/ 下，向上探测会命中仓库根（那是另一回事）。
  const at = (dir) => fr.detectRepoExposure(dir, { gitRoot: root });

  writeFileSync(join(root, '.gitignore'), '# comment\n/.agents/\n', 'utf8');
  assert.equal(at(proj).agentsIgnored, 'yes');

  writeFileSync(join(root, '.gitignore'), 'node_modules\n', 'utf8');
  assert.equal(at(proj).agentsIgnored, 'no');

  writeFileSync(join(root, '.gitignore'), '/.agents/\n!/.agents/demo/\n', 'utf8');
  assert.equal(at(proj).agentsIgnored, 'unknown', 'negate 规则不静态判定');

  // 不在仓库内：明确说明"不会进版本控制"，而不是当成 unknown 错误。
  const outside = scratch('no-repo');
  const exposure = fr.detectRepoExposure(outside, { gitRoot: null });
  assert.equal(exposure.isRepo, false);
  assert.match(exposure.reason, /不在 Git 仓库内/u);
  // 默认（生产路径）向上探测：tmp/ 在仓库内，所以这里应为 true——顺带证明探测真的走了文件系统。
  assert.equal(fr.detectRepoExposure(outside).isRepo, true);
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

/* ============ OB3.5：证据阶梯 ============ */

test('OB3.5 证据阶梯不跳级：只 accepted / 只 completed / 缺看守 / 缺主窗回读 都不许写"已验证通过"', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const base = {
    runId: '20261025-170309-cccccc',
    cwd: 'E:\\proj',
    workerSessionId: 'session-11111111-aaaa-4bbb-8ccc-000000000001',
    watcherJobId: 'job-1',
    frozenAfterSeq: 10,
    turnEndSeq: 18,
    turnEndKind: 'completed',
    deliveryState: 'accepted',
    artifactVerified: true,
    mainWindowReadBack: true,
  };

  // 可信回取层的合成夹具；不是对当前 MCP 独立关联能力的证明。
  base.independentCorrelation = {
    source: 'independent-readback', runId: base.runId, cwd: base.cwd,
    workerSessionId: base.workerSessionId, watcherJobId: base.watcherJobId,
    frozenAfterSeq: base.frozenAfterSeq, turnEndSeq: base.turnEndSeq, turnEndKind: base.turnEndKind,
    firstTurnEndAfterFreeze: true,
  };
  const full = fr.buildEvidenceLadder(base);
  assert.equal(full.claimable, 'verified-pass');
  assert.equal(full.canClaimVerified, true);
  assert.equal(full.steps.length, 4);
  assert.ok(full.steps.every((step) => step.reached));

  // 只 accepted（投递受理，还没有终态）
  const acceptedOnly = fr.buildEvidenceLadder({ ...base, turnEndSeq: null, turnEndKind: null, artifactVerified: false, mainWindowReadBack: false });
  assert.equal(acceptedOnly.claimable, 'accepted');
  assert.equal(acceptedOnly.canClaimVerified, false);
  assert.match(acceptedOnly.steps[1].note, /没有 completed 终态/u);

  // 只 completed（最容易被冒充的一级）：其 note 必须显式写明"轮次结束 ≠ 交付通过"。
  const completedOnly = fr.buildEvidenceLadder({ ...base, artifactVerified: false, mainWindowReadBack: false });
  assert.equal(completedOnly.claimable, 'completed');
  assert.equal(completedOnly.canClaimVerified, false);
  assert.match(completedOnly.steps[1].note, /轮次结束 ≠ 交付通过/u);

  // 产物核验过了，但主窗没回读
  const noReadBack = fr.buildEvidenceLadder({ ...base, mainWindowReadBack: false });
  assert.equal(noReadBack.claimable, 'candidate-delivery');
  assert.equal(noReadBack.canClaimVerified, false);
  assert.ok(noReadBack.warnings.some((w) => w.includes('不许把"worker 自报"当验收')));

  // 缺看守作业证据
  const noWatcher = fr.buildEvidenceLadder({ ...base, watcherJobId: null });
  assert.equal(noWatcher.canClaimVerified, false);
  assert.ok(noWatcher.warnings.some((w) => w.includes('没有看守作业 id')));

  // 终态没有落在冻结游标之后（核到了上一轮）
  const stale = fr.buildEvidenceLadder({ ...base, frozenAfterSeq: 18 });
  assert.equal(stale.claimable, 'accepted', '原冻结区间错位时第二级即阻断，不能停在候选交付');
  assert.ok(stale.warnings.some((w) => w.includes('没有落在冻结游标之后')));

  // aborted / error 都不是交付通过，也不自动恢复
  const aborted = fr.buildEvidenceLadder({ ...base, turnEndKind: 'aborted', artifactVerified: false });
  assert.equal(aborted.canClaimVerified, false);
  assert.ok(aborted.warnings.some((w) => w.includes('aborted')));
  const errored = fr.buildEvidenceLadder({ ...base, turnEndKind: 'error', artifactVerified: false });
  assert.ok(errored.warnings.some((w) => w.includes('error')));

  // unknown 明确"禁止据此自动重发"
  const unknown = fr.buildEvidenceLadder({ ...base, deliveryState: 'unknown' });
  assert.ok(unknown.warnings.some((w) => w.includes('禁止据此自动重发')));

  // 渲染文本不得把"只能声称到 completed"写成通过。
  const rendered = fr.renderEvidenceLadder(completedOnly);
  assert.match(rendered, /不得/u);
  assert.match(rendered, /只能声称到「completed」/u);
  assert.match(fr.renderEvidenceLadder(full), /本次演示通过/u);
});

/* ============ OB3.6：失败场景提示 ============ */

test('OB3.6 每个失败场景都有提示卡；unknown 不重投；停看守 ≠ 停业务', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const required = [
    'waiting-input',
    'rejected',
    'failed',
    'delivery-unknown',
    'no-progress',
    'watch-stopped',
    'watch-failed',
    'unmet-prerequisite',
  ];
  assert.deepEqual(Object.keys(fr.RECOVERY_CARDS).sort(), required.sort());
  for (const scenario of required) {
    const card = fr.RECOVERY_CARDS[scenario];
    assert.equal(card.scenario, scenario);
    assert.ok(card.headline.length > 0, `${scenario} 缺状态行`);
    assert.ok(card.next.length > 0, `${scenario} 缺"现在能做什么"`);
    assert.ok(card.forbidden.length > 0, `${scenario} 缺"明确不要做"`);
    assert.equal(card.mainWindowInteractive, true, `${scenario} 主窗必须保持可交互`);
    const text = fr.renderRecovery(scenario);
    assert.ok(text.includes(card.headline));
    assert.match(text, /主窗保持可交互/u);
  }

  // 三条最容易被写错的纪律，逐字断言。
  const unknownCard = fr.RECOVERY_CARDS['delivery-unknown'];
  assert.ok(unknownCard.forbidden.some((line) => line.includes('不据 unknown 自动重投')));
  const stopCard = fr.RECOVERY_CARDS['watch-stopped'];
  assert.match(stopCard.headline, /业务可能还在跑/u);
  assert.ok(stopCard.forbidden.some((line) => line.includes('声称任务已停止或已完成')));
  const waitingCard = fr.RECOVERY_CARDS['waiting-input'];
  assert.ok(waitingCard.forbidden.some((line) => line.includes('不替用户选')));
  assert.ok(waitingCard.forbidden.some((line) => line.includes('不用 sessionPrompt 投文本来代替答卡')));
  const watchFailed = fr.RECOVERY_CARDS['watch-failed'];
  assert.ok(watchFailed.forbidden.some((line) => line.includes('不据此判 worker 完成或失败')));
});

/* ============ OB3.2 / OB3.7：自然语言与任务模板 ============ */

test('OB3.2 中英文常见说法进同一流程；没命中时给可复制的说法', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  const cases = [
    ['用 SwarmOps 跑一个演示批次', 'demo'],
    ['跑个演示看看', 'demo'],
    ['帮我跑一下 demo', 'demo'],
    ['show me a demo', 'demo'],
    ['跑一批任务', 'batch'],
    ['run a batch please', 'batch'],
    ['帮我看守这个批次', 'watch'],
    ['watch it for me', 'watch'],
  ];
  for (const [text, kind] of cases) {
    const intent = fr.matchDemoIntent(text);
    assert.equal(intent.matched, true, `未命中：${text}`);
    assert.equal(intent.kind, kind, `${text} 应归为 ${kind}`);
    assert.ok(intent.phrases.length > 0);
    assert.ok(intent.acknowledgement.length > 0);
  }

  const miss = fr.matchDemoIntent('今天天气不错');
  assert.equal(miss.matched, false);
  assert.equal(miss.kind, null);
  assert.match(miss.acknowledgement, /没有识别到/u);
  // 非字符串输入不炸（handler 里可能拿到 undefined）。
  assert.equal(fr.matchDemoIntent(undefined).matched, false);
});

test('OB3.7 三个低风险模板：白名单与验收可改、占位符未替换要点名、二次运行有新目录', { skip: !typeStripping }, async () => {
  const fr = await loadFirstRun();
  assert.equal(fr.TASK_TEMPLATES.length, 3);
  assert.deepEqual(fr.TASK_TEMPLATES.map((t) => t.id), ['doc-tidy', 'read-only-review', 'ordered-small-tasks']);
  for (const template of fr.TASK_TEMPLATES) {
    assert.ok(template.acceptance.length >= 2, `${template.id} 验收标准太少`);
    assert.ok(template.allowedPaths.length >= 1);
    assert.match(template.risk, /低/u);
  }

  // 占位符未替换 ⇒ 明确列出，不假装模板已可用。
  const raw = fr.renderTaskTemplate('doc-tidy');
  assert.equal(raw.ok, true);
  assert.deepEqual(raw.unresolved, ['目录']);

  const filled = fr.renderTaskTemplate('doc-tidy', { 目录: 'docs/guide' });
  assert.equal(filled.ok, true);
  assert.deepEqual(filled.unresolved, []);
  assert.ok(filled.text.includes('docs/guide'));

  assert.equal(fr.renderTaskTemplate('nope').ok, false);

  // 二次运行合同：新目录 + 不跳过检查 + 不默认并行。
  assert.match(fr.SECOND_RUN_CONTRACT, /新 runId \+ 新目录/u);
  assert.match(fr.SECOND_RUN_CONTRACT, /旧成果不覆盖、不删除、不清空/u);
  assert.match(fr.SECOND_RUN_CONTRACT, /不默认开多窗并行/u);
  assert.match(fr.SECOND_RUN_CONTRACT, /路径白名单与验收标准可以改/u);
});

/* ============ OB3.1：host 侧 `/swarmops` 命令 ============ */

/** 最小 mock：cordis 上下文 + commands 服务（与 ob2.skill-provider.test.js 同风格） */
function mockHost({ withCommands = true, withInject = true, registerThrows = false } = {}) {
  const registered = [];
  const logs = [];
  const injected = [];
  const ctx = {
    logger: { info: () => {}, warn: (message) => logs.push(message) },
    get: (name) => {
      if (name !== 'commands') return undefined;
      return withCommands
        ? {
          register: (definition) => {
            if (registerThrows) throw new Error('commands exploded');
            registered.push(definition);
            return () => {};
          },
        }
        : undefined;
    },
  };
  if (withInject) {
    ctx.inject = (deps, callback) => {
      injected.push(deps);
      // 模拟"服务随后就绪"：立刻调用一次，让补注册路径可测。
      if (withCommands) callback({ commands: ctx.get('commands') });
      return { then: () => {} };
    };
  }
  return { ctx, registered, logs, injected };
}

test('OB3.1 有 commands 服务时直接注册 /swarmops（不新增 exports 子路径、不动库 API）', async () => {
  const host = await loadHostCommand();
  const { ctx, registered, logs } = mockHost();
  const outcome = host.registerSwarmopsCommand(ctx, {
    packageRoot: REPO_ROOT,
    log: (message) => logs.push(message),
    env: {},
  });

  assert.equal(outcome.registered, true);
  assert.equal(outcome.via, 'direct');
  assert.equal(registered.length, 1);
  const definition = registered[0];
  assert.equal(definition.name, 'swarmops');
  // 2026-10-31 改造后：命令元数据以 SwarmOps 为唯一主语，并把"交接不开窗"写清。
  assert.match(definition.description, /SwarmOps/u);
  assert.match(definition.description, /交接本身不开窗、不投递、不改权限/u);
  assert.deepEqual(definition.input, { hint: '<要做的活>' });
  assert.equal(typeof definition.handler, 'function');
  // 命名必须满足宿主 parseCommand 的 ^[a-z][a-z0-9_-]*$
  assert.match(definition.name, /^[a-z][a-z0-9_-]*$/u);
  assert.ok(logs.some((line) => line.includes('command registered /swarmops')));
});

test('OB3.1 缺 commands 服务：不静默消失（挂 inject 补注册），且不崩宿主', async () => {
  const host = await loadHostCommand();
  const { ctx, registered, logs, injected } = mockHost({ withCommands: false });
  const outcome = host.registerSwarmopsCommand(ctx, { packageRoot: REPO_ROOT, log: (m) => logs.push(m), env: {} });
  assert.equal(outcome.registered, false);
  assert.equal(outcome.via, 'inject');
  assert.deepEqual(injected, [['commands']]);
  assert.ok(logs.some((line) => line.includes('不会静默消失')));
  assert.equal(registered.length, 0);
});

test('OB3.1 连 inject 都没有：明确报告不可用，不假装注册成功', async () => {
  const host = await loadHostCommand();
  const { ctx, logs } = mockHost({ withCommands: false, withInject: false });
  const outcome = host.registerSwarmopsCommand(ctx, { packageRoot: REPO_ROOT, log: (m) => logs.push(m), env: {} });
  assert.equal(outcome.registered, false);
  assert.equal(outcome.via, 'none');
  assert.match(outcome.reason, /\/swarmops 命令在本宿主上不可用/u);
  assert.match(outcome.reason, /其余功能不受影响/u);
});

test('OB3.1 注册抛错被接住：宿主照常启动，stderr 有可读原因', async () => {
  const host = await loadHostCommand();
  const { ctx, logs } = mockHost({ registerThrows: true });
  const outcome = host.registerSwarmopsCommand(ctx, { packageRoot: REPO_ROOT, log: (m) => logs.push(m), env: {} });
  assert.equal(outcome.registered, false);
  assert.match(outcome.reason, /注册 \/swarmops 失败/u);
  assert.ok(logs.some((line) => line.includes('commands exploded')));
});

test('OB3.1 /swarmops check 的输出：报真实上下文与 skill 真实可读性，且绝不说"演示通过"', async () => {
  const host = await loadHostCommand();
  const { ctx, registered } = mockHost();
  host.registerSwarmopsCommand(ctx, { packageRoot: REPO_ROOT, log: () => {}, env: {} });
  const handler = registered[0].handler;

  // 模拟宿主 invocation：agent.session 是真实对象（id/header.cwd/requestHeader()）。
  const invocation = {
    rawInput: '',
    agent: {
      session: {
        id: 'session-12345678-1234-4abc-8def-000000000001',
        header: { cwd: 'E:\\proj\\demo' },
        requestHeader: () => ({ config: { provider: 'modelreply', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' } }),
      },
    },
    attachments: [],
    signal: new AbortController().signal,
  };
  const result = await handler(invocation);
  assert.equal(result.kind, 'success');
  const text = result.text;
  assert.match(text, /只检查、不执行/u);
  assert.match(text, /session-12345678-1234-4abc-8def-000000000001/u);
  assert.match(text, /E:\\proj\\demo/u);
  assert.match(text, /modelreply \/ deepseek-v4\.1-flash \/ max/u);
  assert.match(text, /取自可信调用上下文/u);
  // 三份 skill 真实可读（本仓库里它们确实存在）。
  assert.match(text, /合计：3\/3 份可读/u);
  assert.match(text, /rank 500/u);
  assert.match(text, /未跑过/u);
  // 关键：没有真实演示证据时，绝不能出现"演示通过"这类结论。
  assert.ok(!/最近一次真实演示通过/u.test(text), '没有证据就不许显示已验证成功');
  assert.match(text, /绝不把"检查通过"写成"演示通过"/u);

  // guide 子命令：只解释，仍然执行零动作。
  const guide = await handler({ ...invocation, rawInput: 'guide' });
  assert.equal(guide.kind, 'success');
  assert.match(guide.text, /证据阶梯/u);
  assert.match(guide.text, /不是文件系统沙箱/u);
  assert.match(guide.text, /不执行 init/u);

  // 2026-10-31 契约变更：自由文本不再是"未知子命令"，而是交接需求。
  // 这条 fixture 的 agent 没有 followup，所以交接必然失败——但结果必须是
  // 可读的 error、明确"没有交出去"，绝不把异常抛给宿主。
  const bad = await handler({ ...invocation, rawInput: 'whatever' });
  assert.equal(bad.kind, 'error');
  assert.match(bad.text, /没有交出去/u);

  // 上下文缺失（宿主没给 agent.session）：仍然成功返回，但把"拿不到"说清楚。
  const bare = await handler({ rawInput: '', agent: undefined, attachments: [], signal: new AbortController().signal });
  assert.equal(bare.kind, 'success');
  assert.match(bare.text, /命令上下文里没有 agent\.session/u);
  assert.match(bare.text, /\(拿不到\)/u);
});

test('OB3.1 命令 handler 内部抛错也被收敛成 error 结果，绝不上抛宿主', async () => {
  const host = await loadHostCommand();
  const { ctx, registered } = mockHost();
  host.registerSwarmopsCommand(ctx, { packageRoot: REPO_ROOT, log: () => {}, env: {} });
  const handler = registered[0].handler;
  // 构造一个 session.id 取值就抛的会话对象（模拟上游结构漂移）。
  const hostile = {
    rawInput: '',
    agent: {
      session: {
        get id() { throw new Error('session exploded'); },
        header: { cwd: 'E:\\proj' },
        requestHeader: () => { throw new Error('header exploded'); },
      },
    },
    attachments: [],
    signal: new AbortController().signal,
  };
  const result = await handler(hostile);
  // 读字段失败被逐项接住 ⇒ 仍然 success，并把两处失败记为"无法核实"。
  assert.equal(result.kind, 'success');
  assert.match(result.text, /无法核实/u);
});

test('OB3.1 skill 探测是真实读取：缺一份就报缺，空文件算不可用', async () => {
  const host = await loadHostCommand();
  const dir = scratch('skills-probe');
  mkdirSync(join(dir, 'skills', 'batch-dispatch-dsh'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'batch-dispatch-dsh', 'SKILL.md'), '---\nname: x\n---\n\n# x\n', 'utf8');
  mkdirSync(join(dir, 'skills', 'session-log-watch-dsh'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'session-log-watch-dsh', 'SKILL.md'), '   \n', 'utf8');
  // session-handoff 缺失

  const probe = host.probeBundledSkills(dir);
  assert.equal(probe.length, 3);
  const byName = new Map(probe.map((item) => [item.name, item]));
  assert.equal(byName.get('batch-dispatch-dsh').ok, true);
  assert.equal(byName.get('batch-dispatch-dsh').empty, false);
  assert.ok(byName.get('batch-dispatch-dsh').bytes > 0);
  assert.equal(byName.get('session-log-watch-dsh').ok, true);
  assert.equal(byName.get('session-log-watch-dsh').empty, true, '空文件必须算不可用');
  assert.equal(byName.get('session-handoff').ok, false);
  assert.match(byName.get('session-handoff').error, /ENOENT/u);
  // locator 全部落在传入的包根下（不指向用户级目录）。
  for (const item of probe) assert.ok(item.locator.startsWith(dir));
  rmSync(dir, { recursive: true, force: true });
});

test('OB3.1 两侧词汇不漂移：命令实现与 core/firstrun 的 runId 规则与状态标签逐字一致', async () => {
  const host = await loadHostCommand();
  const fr = await loadFirstRun();
  // 命令实现直接 import core/firstrun（单一事实源）：这里断言它复用的就是同一份**源文本**
  // 的导出值——而不是"另抄一份常量"。OB2 的教训是同一事实两处实现，迟早对不上。
  // 注意：本测试为绕开构建而导入的是"说明符重写副本"，因此模块实例不同、引用不相等；
  // 断言口径取**内容相等**（正则 source/flags、标签对象逐键、常量字符串）。
  assert.equal(host.RUN_ID_PATTERN.source, fr.RUN_ID_PATTERN.source);
  assert.equal(host.RUN_ID_PATTERN.flags, fr.RUN_ID_PATTERN.flags);
  assert.deepEqual(host.FIRST_RUN_STATE_LABELS, fr.FIRST_RUN_STATE_LABELS);
  assert.equal(host.DEMO_CONTENT, fr.DEMO_CONTENT);
  assert.equal(host.DEMO_FILE_NAME, fr.DEMO_FILE_NAME);
  assert.equal(host.DEMO_DIR, join(...fr.DEMO_DIR_SEGMENTS));
  // runId 由 core 产出，命令实现只校验形态。
  const runId = fr.generateRunId(FIXED_NOW, () => 'zzzzzz');
  assert.equal(host.RUN_ID_PATTERN.test(runId), true);
});

test('OB3.1 dist 产物缺失时**不静默消失**：host 入口仍注册命令，用户能查到原因与下一步', async () => {
  // 关键：本用例**不能依赖真实 dist/ 的有无**，也**不能改动真实 dist/**。
  // 历史教训（本用例两版都踩过）：
  //   ① 最初假设"本批禁止构建 ⇒ dist 必然缺失"——OB5 构建后该假设失效，断言失败；
  //   ② 第二版改成"临时移走真实 dist/host/commands.js 再恢复"——与并行跑的
  //      ob5.release-metadata.test.js 新鲜度检查竞态，全量时随机失败（实测 1/405）。
  // 正确做法：把 lib/ 复制到一个**没有 dist/ 的临时包根**，在那里 import。
  // 真实 dist/ 全程不被触碰，因此与任何并行用例都不冲突。
  const sandbox = scratch('degraded-wiring');
  cpSync(join(REPO_ROOT, 'lib'), join(sandbox, 'lib'), { recursive: true });
  // 刻意不创建 dist/：这正是要模拟的"未构建"状态。
  assert.equal(existsSync(join(sandbox, 'dist')), false, '临时包根必须没有 dist/');

  try {
    const wiring = await import(pathToFileURL(join(sandbox, 'lib', 'index.js')).href);
    const registered = [];
    const logs = [];
    const ctx = {
      logger: { info: () => {}, warn: (message) => logs.push(message) },
      skills: { registerProvider: () => {} },
      get: (name) => (name === 'commands' ? { register: (definition) => registered.push(definition) } : undefined),
    };
    wiring.apply(ctx, {});
    // apply 内的命令注册是 `void` 起的异步链路：等它落地。
    await new Promise((resolve) => setTimeout(resolve, 300));

    // 降级也要真的注册，否则用户看到的是"命令不存在"这种无从查起的静默。
    assert.equal(registered.length, 1, '降级也要真的注册，否则用户看到的是"命令不存在"');
    assert.equal(registered[0].name, 'swarmops');

    const result = await registered[0].handler({ rawInput: '', agent: undefined, attachments: [], signal: new AbortController().signal });
    assert.equal(result.kind, 'error');
    assert.match(result.text, /dist[\\/]host[\\/]commands\.js/u);
    assert.match(result.text, /MCP 工具与三份 skill 不受影响/u);
    assert.match(result.text, /swarmops doctor/u);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
