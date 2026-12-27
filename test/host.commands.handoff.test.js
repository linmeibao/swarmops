// 2026-10-31 交接入口（`/swarmops <要做的活>`）的定向测试。
//
// 覆盖点：
//   ① 解析契约：空输入仍是 check；保留词走 check/guide；其余非空文本一律 handoff。
//      —— 这一条替代了旧的"未知子命令 = error"，是本次改造的核心行为变化。
//   ② 交接说明（buildHandoffPrompt）：逐字保留原文、写清边界、不得承诺未实现的机制。
//   ③ 交接回执（renderHandoffReceipt）：必须分开说"已经做了/还没做"，
//      不允许把"交接出去"写成"已经启动"。
//   ④ handoffBatch 的五种结局：成功、拿不到 followup、缺 dsh-llm、加载器抛错、followup 抛错。
//      每一种都不许抛给宿主，且失败必须明确"没有交出去"。
//   ⑤ 命令注册后的端到端：自由文本走交接分支；check/guide 行为不回归。
//
// 诚实边界（与 test/ob3.firstrun.test.js 同款）：
//   这里执行的是**真实源文本**（复制到 tmp/ 后只把相对 import 的 `.js` 改成 `.ts`，
//   逻辑一行没改），证明的是"源码逻辑符合断言"。
//   它**不**证明"编译产物在宿主里可加载"、也不证明"模型会按规程行动"——
//   后者属于真机验收项，不在本测试范围内。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

/**
 * 本文件专用的临时目录。
 *
 * 为什么不用 `tmp/ob3-scratch/rewrite`：node --test 默认并行跑多个测试文件，
 * 两个文件同时重写同一个目录会出现"读到别人写了一半的文件"的假失败。
 */
const SCRATCH_ROOT = join(REPO_ROOT, 'tmp', 'handoff-scratch');

/** type-stripping 是否可用（不可用则整份 skip，绝不假绿） */
const typeStripping = typeof process.features?.typescript === 'string' && process.features.typescript !== 'false';

/**
 * 动态导入 `src/host/commands.ts` 的真实源文本。
 *
 * 为什么需要"说明符重写副本"：Node 的 type-stripping 不会把 `import '../core/firstrun.js'`
 * 映射到 `firstrun.ts`，而 `.js` 说明符是编译后（`dist/host/commands.js`）唯一能解析的形态。
 * 所以复制命令及两份 core 源文件，只改相对 import 的扩展名，其余字节不动。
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
      .replace(/from '\.\.\/core\/firstrun\.js'/gu, "from './firstrun.ts'")
      .replace(/from '\.\.\/core\/candidate-generation\.js'/gu, "from './candidate-generation.ts'");
    writeFileSync(to, source, 'utf8');
  }
  return await import(pathToFileURL(join(dir, 'commands.ts')).href);
}

/** 造一个最小可信上下文（字段与 readTrustedContext 的输出同形） */
function trustedContext(overrides = {}) {
  return {
    sessionId: 'session-12345678-1234-4abc-8def-000000000001',
    cwd: 'E:\\proj\\demo',
    model: { provider: 'modelreply', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' },
    modelSource: 'session.requestHeader().config',
    sources: [],
    problems: [],
    ...overrides,
  };
}

/**
 * 造一个假 agent：session 形状真实，followup 记录收到的消息。
 * @param {{ followupThrows?: boolean }} options
 */
function makeAgent(options = {}) {
  const calls = [];
  const agent = {
    session: {
      id: 'session-12345678-1234-4abc-8def-000000000001',
      header: { cwd: 'E:\\proj\\demo' },
      requestHeader: () => ({ config: { provider: 'modelreply', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' } }),
    },
    followup(message) {
      if (options.followupThrows === true) throw new Error('followup exploded');
      calls.push(message);
    },
  };
  return { agent, calls };
}

/** 假的消息构造器：只记录输入并原样返回，不依赖宿主包 */
function fakeFactory(input) {
  return { ...input, fake: true };
}

test('first value: optional try hands off a real scoped task, not a fixed demo or a launch claim', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  for (const alias of ['try', 'TRY', '体验', '试用']) {
    assert.deepEqual(host.parseCommandInput(alias), { kind: 'handoff', text: host.QUICK_TRY_REQUEST });
  }
  assert.match(host.QUICK_TRY_REQUEST, /新开一个会话/);
  assert.match(host.QUICK_TRY_REQUEST, /第一层/);
  assert.match(host.QUICK_TRY_REQUEST, /不读取文件内容、不改原文件/);
  assert.doesNotMatch(host.QUICK_TRY_REQUEST, /sessionOpen|workspaceProbeId|Hello from/);
  const guide = host.renderGuide({ trusted: trustedContext() });
  assert.ok(guide.length < 1500, 'consumer guide must not dump a protocol manual');
  assert.match(guide, /不用先学习/);
  assert.match(guide, /不是文件系统沙箱/);
  assert.match(guide, /已受理 ≠ 已执行完 ≠ 已核验/);
  assert.doesNotMatch(guide, /workspaceProbeId|watchPrefix|sessionId/);
  const { agent, calls } = makeAgent();
  const result = await host.handoffBatch({ agent }, host.QUICK_TRY_REQUEST, { loadCreateUserMessage: async () => fakeFactory, env: {} });
  assert.equal(result.kind, 'success');
  assert.equal(calls.length, 1);
  assert.ok(JSON.stringify(calls[0]).includes(host.QUICK_TRY_REQUEST));
});

/* ============ ① 解析契约 ============ */

test('解析：空输入仍是 check，保留词不变，自由文本变成交接需求', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();

  // 空输入：老用法不能变脸——`/swarmops` 直接回车仍然只做检查。
  assert.deepEqual(host.parseCommandInput(''), { kind: 'check' });
  assert.deepEqual(host.parseCommandInput('    '), { kind: 'check' });
  // 非字符串按空处理（命令层可能给 undefined/数字）。
  assert.deepEqual(host.parseCommandInput(undefined), { kind: 'check' });
  assert.deepEqual(host.parseCommandInput(123), { kind: 'check' });

  // 保留词。
  assert.deepEqual(host.parseCommandInput('check'), { kind: 'check' });
  assert.deepEqual(host.parseCommandInput(' 检查 '), { kind: 'check' });
  assert.deepEqual(host.parseCommandInput('STATUS'), { kind: 'check' });
  assert.deepEqual(host.parseCommandInput('guide'), { kind: 'guide' });
  assert.deepEqual(host.parseCommandInput('HELP'), { kind: 'guide' });
  assert.deepEqual(host.parseCommandInput('说明'), { kind: 'guide' });
  assert.deepEqual(host.parseCommandInput('帮助'), { kind: 'guide' });

  // 自由文本：去掉首尾空白，内部原样保留（含换行）。
  const single = host.parseCommandInput('  整理 docs 目录的文档  ');
  assert.equal(single.kind, 'handoff');
  assert.equal(single.text, '整理 docs 目录的文档');

  const multi = host.parseCommandInput('先跑 A\n再跑 B');
  assert.equal(multi.kind, 'handoff');
  assert.equal(multi.text, '先跑 A\n再跑 B', '内部换行与缩进不得被压缩');
});

test('解析：旧契约里的"未知子命令 = error"已不存在（本次改造的行为变化）', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  // 曾经 `whatever` 会得到 {kind:'invalid'}；现在它是一条交接需求。
  const parsed = host.parseCommandInput('whatever');
  assert.equal(parsed.kind, 'handoff');
  assert.equal(parsed.text, 'whatever');
});

/* ============ ② 交接说明 ============ */

test('交接说明：逐字保留原文、点名规程、写清五条边界', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const text = host.buildHandoffPrompt('整理 docs 目录的文档', trustedContext());

  assert.match(text, /SwarmOps 批次交接/u);
  assert.match(text, /整理 docs 目录的文档/u);
  // 必须点名现有规程，让模型知道去加载哪份 skill，而不是自创流程。
  assert.match(text, /batch-dispatch-dsh/u);
  // 五条边界逐条在位。
  assert.match(text, /先核对前置/u);
  assert.match(text, /已获授权且确需开执行窗的正式任务/u);
  assert.match(text, /同一 workspaceProbeId 程序确认/u);
  assert.match(text, /不另问探针或有效期/u);
  assert.match(text, /失败\/缺证\/过期无法重验即保留原错停报/u);
  assert.match(text, /先问用户/u);
  assert.match(text, /原样转达用户/u);
  assert.match(text, /不自动重发/u);
  assert.match(text, /已受理／已执行完／尚未验证/u);
  // 当前上下文如实写入。
  assert.match(text, /session-12345678-1234-4abc-8def-000000000001/u);
  assert.match(text, /E:\\proj\\demo/u);
  assert.match(text, /modelreply \/ deepseek-v4\.1-flash \/ max/u);
});

test('交接说明：不得承诺未实现的机制（防止模型照着编）', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const text = host.buildHandoffPrompt('样例需求', trustedContext());
  // 这一版没有批次持久化、没有自动恢复、没有批次库；提示词里一个都不许出现。
  for (const forbidden of [/批次已登记/u, /已写入批次/u, /自动恢复/u, /批次服务/u, /已落库/u]) {
    assert.ok(!forbidden.test(text), `交接说明里不得出现未实现机制：${String(forbidden)}`);
  }
});

test('交接说明：已有授权不覆盖事实门，必需看守失败不得静默免除', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const text = host.buildHandoffPrompt('用独立执行窗处理这一批', trustedContext());
  assert.match(text, /已有任务授权不重复确认/u);
  assert.match(text, /mayOpenWindow=false 时不得开窗/u);
  assert.match(text, /用户授权不能替代核验/u);
  assert.match(text, /本档必须看守时停止继续派发/u);
  assert.match(text, /只读回取.*不等于独立看守/u);
  assert.doesNotMatch(text, /不是本批的风险|改成不派看守/u);
});

test('首效边界：真实skill SHA/caller门保留，只省已核实授权的机械预演', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const text = host.buildHandoffPrompt('使用已授权执行窗', trustedContext());
  assert.match(text, /先实际加载 batch-dispatch-dsh/u);
  assert.match(text, /真实 skill 正文 SHA.*不能因 \/swarmops 自带上下文跳过加载/u);
  assert.match(text, /不认证后续 MCP caller.*swarmops_current_context/u);
  assert.match(text, /默认只预演.*dry_run=true 始终优先/u);
  assert.match(text, /已有任务授权且参数已核实的 sessionOpen\/sessionPrompt 可直接 confirm=true/u);
  assert.match(text, /首次工作区授权仍保留 dry-run\/confirm/u);
  assert.match(text, /授权 active 且原策略已核实的刷新可直接 confirm=true.*重检前置/u);
  assert.match(text, /check\/guide.*微任务均只读、不写探针/u);
  assert.match(text, /同一 workspaceProbeId 程序确认/u);
  assert.match(text, /mayOpenWindow=false 时不得开窗/u);
  assert.match(text, /unknown 时先核对现场，不自动重发/u);
  assert.match(text, /父会话不强制完全权限.*实际 sandbox/u);
  assert.match(text, /workspace-write 通过不保证所有环境都够/u);
  assert.match(text, /worker 固定 danger-full-access/u);
});

test('看守热路径：accepted后立即native委派整段，父会话不吞全文且仍独立验收', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const text = host.buildHandoffPrompt('交办任务', trustedContext());
  assert.match(text, /accepted \+ watcherTask 后，下一步立即调用 native subagent，整段传入 watcherTask/u);
  assert.match(text, /父会话不先加载 watcher 全文，由子代理自行加载 session-log-watch-dsh/u);
  assert.match(text, /主窗仍独立用 sessionTurnRange 核验冻结区间首终态及对应产物/u);
  assert.match(text, /accepted 不等于开始执行/u);
  assert.match(text, /todo 按真实阶段更新，不硬性凑两次更新/u);
});

test('guide与交接回执提供插件命令generation入口，不承诺宿主卡片UI', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const guide = host.renderGuide({ trusted: trustedContext() });
  assert.match(guide, /generation.*loaded\/live.*same\/different\/unknown/u);
  assert.match(guide, /MCP 进程.*独立/u);
  assert.match(guide, /不自动重启/u);
  const receipt = host.renderHandoffReceipt('交办任务', trustedContext());
  assert.match(receipt, /\/swarmops check 查看版本就绪/u);
  assert.ok(receipt.length < 400, 'routine receipt stays concise; technical detail belongs in check');
  for (const text of [guide, receipt]) {
    assert.match(text, /\/swarmops check/u);
    assert.match(text, /手动完全退出重开 DSH 一次/u);
    assert.doesNotMatch(text, /安装成功卡会显示|详情页会显示|自动重启宿主/u);
  }
});

test('交接说明：取不到的上下文写"拿不到"，绝不猜一个值', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const text = host.buildHandoffPrompt('x', trustedContext({ sessionId: null, cwd: null, model: null }));
  assert.match(text, /工作区 \(拿不到\)/u);
  assert.match(text, /会话   \(拿不到\)/u);
  assert.match(text, /上轮请求路由 \(拿不到\)/u);
  assert.match(text, /下一轮配置/u);
});

test('SO-08 切模型后同时报告旧请求与新配置，不把 next 当实跑', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const { agent } = makeAgent();
  agent.options = { provider: 'new-provider', model: 'new-model', reasoningEffort: 'high' };
  const context = host.readTrustedContext({ agent }, {});
  assert.equal(context.model.model, 'deepseek-v4.1-flash');
  assert.equal(context.nextModel.model, 'new-model');
  const text = host.buildHandoffPrompt('使用当前选择的模型', context);
  assert.match(text, /上轮请求路由.*deepseek-v4\.1-flash/u);
  assert.match(text, /下一轮配置.*new-model/u);
  assert.match(text, /配置意图，非实跑或可达性证明/u);
});

test('SO-07 来源查询绑定当前 agent scope，用户技能获胜时如实显示', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const { agent } = makeAgent();
  let lookup;
  const probe = await host.probeEffectiveSkills({ get: () => ({ list: async options => {
    lookup = options;
    return host.HOST_SKILL_DIRS.map(name => ({ name, provider: name === 'batch-dispatch-dsh' ? 'filesystem' : 'swarmops-bundled', rank: 500 }));
  } }) }, { agent }, 'E:\\proj\\demo');
  assert.equal(lookup.scope, agent);
  assert.equal(lookup.cwd, 'E:\\proj\\demo');
  assert.equal(probe.state, 'visible');
  assert.match(probe.details[0], /provider=filesystem/u);
  const missing = await host.probeEffectiveSkills({}, { agent }, null);
  assert.equal(missing.state, 'unverifiable');
  const noScope = await host.probeEffectiveSkills({}, undefined, null);
  assert.equal(noScope.state, 'unverifiable');
});

/* ============ ③ 交接回执 ============ */

test('交接回执：分开说"已经做了/还没做"，不把交接说成已启动', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const text = host.renderHandoffReceipt('整理 docs', trustedContext());

  assert.match(text, /SwarmOps · 这一批已交接给当前会话/u);
  assert.match(text, /需求：整理 docs/u);
  assert.match(text, /还没做：开窗、投递、派看守、改权限/u);
  assert.match(text, /已经做了：把这一批连同执行边界交给当前会话/u);
  // 最容易被写错的一句：交接不等于启动。
  assert.ok(!/已经启动/u.test(text));
  assert.ok(!/正在执行/u.test(text));
});

/* ============ ④ handoffBatch 的五种结局 ============ */

test('交接成功：消息进入 followup，正文含原文与规程，source 为用户', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const { agent, calls } = makeAgent();

  const result = await host.handoffBatch({ rawInput: '整理 docs', agent }, '整理 docs', {
    loadCreateUserMessage: async () => fakeFactory,
    env: {},
  });

  assert.equal(result.kind, 'success');
  assert.equal(calls.length, 1, '必须只交一次，不得重复投递');

  const message = calls[0];
  assert.equal(message.fake, true);
  assert.deepEqual(message.source, { kind: 'user' });
  assert.equal(message.content.length, 1);
  assert.equal(message.content[0].type, 'text');
  assert.match(message.content[0].text, /整理 docs/u);
  assert.match(message.content[0].text, /batch-dispatch-dsh/u);
});

test('交接失败：拿不到 followup 时不抛，且明确"没有交出去"', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const result = await host.handoffBatch(
    { rawInput: 'x', agent: { session: { id: 's', header: { cwd: 'E:\\p' } } } },
    'x',
    { loadCreateUserMessage: async () => fakeFactory, env: {} },
  );
  assert.equal(result.kind, 'error');
  assert.match(result.text, /没有交出去/u);
  assert.match(result.text, /agent\.followup 不可用/u);
  assert.match(result.text, /没有开窗、没有投递、没有改权限/u);
});

test('交接失败：宿主缺 dsh-llm 时只影响交接，并说明 check/guide/skill/MCP 不受影响', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const { agent, calls } = makeAgent();
  const result = await host.handoffBatch({ rawInput: 'x', agent }, 'x', {
    loadCreateUserMessage: async () => null,
    env: {},
  });
  assert.equal(result.kind, 'error');
  assert.equal(calls.length, 0, '缺构造器时绝不能"看起来发了"');
  assert.match(result.text, /没有交出去/u);
  assert.match(result.text, /dsh-llm/u);
  assert.match(result.text, /check 与 \/swarmops guide 不受影响/u);
});

test('交接失败：加载器本身抛错也被收敛成 error', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const { agent, calls } = makeAgent();
  const result = await host.handoffBatch({ rawInput: 'x', agent }, 'x', {
    loadCreateUserMessage: async () => { throw new Error('loader exploded'); },
    env: {},
  });
  assert.equal(result.kind, 'error');
  assert.equal(calls.length, 0);
  assert.match(result.text, /没有交出去/u);
  assert.match(result.text, /loader exploded/u);
});

test('交接失败：followup 抛错也被收敛，不冒泡到宿主', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const { agent } = makeAgent({ followupThrows: true });
  const result = await host.handoffBatch({ rawInput: 'x', agent }, 'x', {
    loadCreateUserMessage: async () => fakeFactory,
    env: {},
  });
  assert.equal(result.kind, 'error');
  assert.match(result.text, /交接调用失败/u);
  assert.match(result.text, /followup exploded/u);
});

test('交接失败：空白需求直接拒绝，不产生任何消息', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const { agent, calls } = makeAgent();
  const result = await host.handoffBatch({ rawInput: '   ', agent }, '   ', {
    loadCreateUserMessage: async () => fakeFactory,
    env: {},
  });
  assert.equal(result.kind, 'error');
  assert.equal(calls.length, 0);
  assert.match(result.text, /交接内容为空/u);
  assert.match(result.text, /用法：\/swarmops <要做的活>/u);
});

/* ============ ⑤ 注册后的端到端 ============ */

test('注册：自由文本走交接分支，check/guide 不回归，空输入不触发交接', { skip: !typeStripping }, async () => {
  const host = await loadHostCommand();
  const registered = [];
  const ctx = {
    get: () => ({ register: (definition) => { registered.push(definition); return () => {}; } }),
  };

  const outcome = host.registerSwarmopsCommand(ctx, {
    packageRoot: REPO_ROOT,
    log: () => {},
    env: {},
    loadCreateUserMessage: async () => fakeFactory,
  });
  assert.equal(outcome.registered, true);
  assert.equal(registered.length, 1);

  const definition = registered[0];
  // 叙述统一：命令元数据必须以 SwarmOps 为唯一主语，且写清"交接不开窗"。
  assert.match(definition.description, /SwarmOps/u);
  assert.match(definition.description, /交接本身不开窗、不投递、不改权限/u);
  assert.equal(definition.input.hint, '<要做的活>');

  const { agent, calls } = makeAgent();

  // 交活：进交接分支，只交一次。
  const handoff = await definition.handler({ rawInput: '跑一次演示批次', agent });
  assert.equal(handoff.kind, 'success');
  assert.equal(calls.length, 1);

  // guide：不交接，输出仍是说明。
  const guide = await definition.handler({ rawInput: 'guide', agent });
  assert.equal(guide.kind, 'success');
  assert.match(guide.text, /证据阶梯/u);
  assert.match(guide.text, /check\/guide 与纯检查只读/u);
  assert.match(guide.text, /不另问探针或有效期/u);
  assert.equal(calls.length, 1, 'guide 不得产生任何交接');

  // 空输入：仍然是 check（本条不依赖运行期产物是否可加载，只验证没有走交接）。
  const check = await definition.handler({ rawInput: '', agent });
  assert.equal(check.kind, 'success');
  assert.match(check.text, /只检查、不执行/u);
  assert.equal(calls.length, 1, 'check 不得产生任何交接');
});
