// OB5.2 定向测试候选：**失败不假绿**的横切不变量。
//
// 为什么单独一份：OB2/OB3 的用例是按功能写的（路径解析、命令注册、证据阶梯…），
// 但它们各自只证明"我这个函数在失败时返回失败"。真正会骗人的是**跨层的假绿**：
// 把"没跑过"写成"通过"、把"注册成功"写成"内容可读"、把"看守停了"写成"任务停了"、
// 把"无法核实"写成"没问题"。这一份专门盯这类措辞与默认值。
//
// 形态：大部分是静态断言（读源码文本与常量表），少数直接导入 `src/core/firstrun.ts`
// （该文件刻意只依赖 Node 内置模块，可被 type-stripping 直接导入；不可用时整段显式 skip）。
// 不构建、不打包、不联网、不碰宿主、不起子进程。
// 它证明的是"代码里不存在这些假绿写法与跳级路径"，**不证明**真机行为——后者属 OB5.4/OB6。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));
const readText = (rel) => readFileSync(join(PKG_ROOT, rel), 'utf8');

/** type-stripping 可用性（不可用则依赖 .ts 的用例显式 skip，不假绿） */
const typeStripping = typeof process.features?.typescript === 'string'
  && process.features.typescript !== 'false';
const needsTs = { skip: typeStripping ? false : '运行时无 type-stripping：跳过 .ts 直导入（不冒充通过）' };

async function loadFirstrun() {
  return await import(pathToFileURL(join(PKG_ROOT, 'src', 'core', 'firstrun.ts')).href);
}

/** 构造一条前置检查项（id/label/detail 只是可读占位） */
function check(state, id = state) {
  return { id, label: id, state, detail: '' };
}

// ─────────────────────────────────────────────────────────────
// 状态词不得越级
// ─────────────────────────────────────────────────────────────

test('OB5.2 "未跑过"与"已通过"是两个不同状态，代码里不许合并', needsTs, async () => {
  const firstrun = await loadFirstrun();
  const labels = firstrun.FIRST_RUN_STATE_LABELS;

  // 六态必须各自有独立标签；少一个就可能把"没跑过"折叠成"没问题"。
  assert.deepEqual(Object.keys(labels).sort(), [
    'demo-passed', 'missing-prerequisite', 'not-run', 'static-ok', 'unverifiable', 'visible',
  ], '六态齐备');

  // not-run 的文案里**不许**出现正评价词。
  const notRun = labels['not-run'];
  assert.ok(typeof notRun === 'string' && notRun.length > 0, 'not-run 必须有可读标签');
  for (const word of ['通过', '可用', '就绪', '已验证']) {
    assert.ok(!notRun.includes(word),
      `not-run 的标签不得含"${word}"（实得：${notRun}）——没跑过不能说成没问题`);
  }
});

test('OB5.2 缺前置与无法核实**都**阻塞开窗；只有 not-run 不阻塞', needsTs, async () => {
  const firstrun = await loadFirstrun();

  const blocked = firstrun.judgePreflight([check('missing-prerequisite'), check('unverifiable')]);
  assert.equal(blocked.mayOpenWindow, false, '两类都不得开窗');
  assert.equal(blocked.verdict, 'blocked', '缺前置优先判 blocked');
  assert.equal(blocked.blockers.length, 1);
  assert.equal(blocked.unknowns.length, 1);

  const unknownOnly = firstrun.judgePreflight([check('unverifiable'), check('visible')]);
  assert.equal(unknownOnly.mayOpenWindow, false, '只有无法核实也不得开窗');
  assert.equal(unknownOnly.verdict, 'unknown');
  assert.equal(unknownOnly.requiresUserOverride, true, '无法核实项需要用户显式授权');

  const notRun = firstrun.judgePreflight([check('not-run'), check('visible')]);
  assert.equal(notRun.mayOpenWindow, true,
    'not-run 只是"这个闭环还没跑过"，不是缺前置，不该拦住首次体验');

  // BLOCKING_STATES 必须与上面两条行为一致，不许只改一处。
  assert.deepEqual([...firstrun.BLOCKING_STATES].sort(), ['missing-prerequisite', 'unverifiable']);
});

test('OB5.2 证据阶梯不许跳级：缺任一环都到不了"核验通过"', needsTs, async () => {
  const firstrun = await loadFirstrun();

  const base = {
    runId: '20261025-120000-abc123',
    cwd: PKG_ROOT,
    workerSessionId: 'session-1',
    watcherJobId: 'job-1',
    frozenAfterSeq: 5,
    turnEndSeq: 10,
    turnEndKind: 'completed',
    deliveryState: 'accepted',
    artifactVerified: true,
    mainWindowReadBack: true,
  };

  const full = firstrun.buildEvidenceLadder(base);
  assert.equal(full.canClaimVerified, true, '证据齐全时才允许声称核验通过');
  assert.equal(full.claimable, 'verified-pass');
  assert.equal(full.steps.length, 4, '四级阶梯齐备');
  assert.deepEqual(full.steps.map((step) => step.id),
    ['accepted', 'completed', 'candidate-delivery', 'verified-pass']);

  // 逐项抽掉一环，都必须降级；且除下面登记的缺口外都必须点名原因。
  const breaks = [
    ['turnEndKind', { turnEndKind: 'aborted' }],
    ['mainWindowReadBack', { mainWindowReadBack: false }],
    ['turnEndSeq', { turnEndSeq: 5 }],          // 终态 seq 未超过冻结游标
    ['frozenAfterSeq', { frozenAfterSeq: null }],
    ['watcherJobId', { watcherJobId: null }],
    ['workerSessionId', { workerSessionId: null }],
  ];
  for (const [label, patch] of breaks) {
    const ladder = firstrun.buildEvidenceLadder({ ...base, ...patch });
    assert.equal(ladder.canClaimVerified, false, `缺 ${label} 时不得声称核验通过`);
    assert.notEqual(ladder.claimable, 'verified-pass', `缺 ${label} 时 claimable 不得停在顶格`);
    assert.ok(Array.isArray(ladder.warnings) && ladder.warnings.length > 0,
      `缺 ${label} 时必须点名原因，不能静默降级`);
  }

  // ── 已登记缺口 OB5-F02（本批不改实现，只钉住现状）──
  // 现状：artifactVerified=false 时阶梯**正确地**降级（canClaimVerified=false），
  // 但 `warnings` 是空数组——降级原因不出现在可读输出里。调用方只看 claimable
  // 会知道"没到顶"，却看不出"是因为产物核验没过"。
  // 这不构成假绿（结论是保守的），属**可读性/可诊断性**缺口；登记待判，本批不改实现。
  const noArtifact = firstrun.buildEvidenceLadder({ ...base, artifactVerified: false });
  assert.equal(noArtifact.canClaimVerified, false, '产物核验没过时结论必须降级（这一点是对的）');
  assert.equal(noArtifact.claimable, 'completed', 'OB5-F02 现状：降到 completed');
  assert.deepEqual(noArtifact.warnings, [],
    'OB5-F02 现状：产物核验失败**不产生任何 warning**（已登记，非"已验证正确"）');

  // unknown 与 rejected 是两种不同情况，警告文案不能合并。
  const unknown = firstrun.buildEvidenceLadder({ ...base, deliveryState: 'unknown' });
  assert.ok(unknown.warnings.some((line) => line.includes('unknown') && line.includes('禁止')),
    'unknown 必须明写禁止自动重发');
  const rejected = firstrun.buildEvidenceLadder({ ...base, deliveryState: 'rejected' });
  assert.ok(rejected.warnings.some((line) => line.includes('没有开始') || line.includes('根本没开始')),
    'rejected 必须明写"本轮没有开始"');

  // ── 已登记缺口 OB5-F01（本批不改实现，只把现状钉住，防它被悄悄"改好"或被当成已修）──
  // 现状：`deliveryState` 只影响第 ① 级 accepted 的 reached 与 warnings，
  // **不**参与 canClaimVerified 的判定。因此 deliveryState=rejected/unknown 时，
  // 只要其余四项证据齐备，阶梯仍会报 verified-pass。
  // 这是否算缺陷取决于口径：accepted 是"上游受理"，而终态 seq 对齐 + 产物核验 + 主窗回读
  // 已能独立证明"这一轮确实跑完并产出"。本批不擅自改判定，只断言"现状如此"，并登记待判。
  for (const deliveryState of ['rejected', 'unknown', null]) {
    const ladder = firstrun.buildEvidenceLadder({ ...base, deliveryState });
    assert.equal(ladder.steps[0].reached, false, `deliveryState=${deliveryState} 时第①级不应 reached`);
    assert.equal(ladder.canClaimVerified, true,
      `OB5-F01 现状：deliveryState=${deliveryState} 不参与顶格判定（已登记，非"已验证正确"）`);
  }
});

// ─────────────────────────────────────────────────────────────
// demo 重复不覆盖
// ─────────────────────────────────────────────────────────────

test('OB5.2 demo 计划只读：算落点但不建目录、不写文件', needsTs, async () => {
  const firstrun = await loadFirstrun();
  const cwd = join(PKG_ROOT, 'tmp', 'ob5-demo-readonly-probe');

  const result = firstrun.planDemoRun({ cwd, now: new Date('2026-10-25T12:00:00Z') });
  assert.equal(result.ok, true, result.ok ? '' : result.reason);
  const { plan } = result;

  assert.equal(existsSync(plan.dir), false, '计划函数不得创建 demo 目录');
  assert.equal(existsSync(plan.handoffPath), false, '计划函数不得写交接档');
  assert.equal(plan.content, 'Hello from SwarmOps', '产物内容是固定串，不含模型自报身份');

  // writeSet 必须就是全部写入点。
  assert.equal(plan.writeSet.length, 2, '两个写入点：产物文件 + 交接档');
  assert.deepEqual([...plan.writeSet].sort(), [plan.filePath, plan.handoffPath].sort(),
    'writeSet 出现计划外路径即越权');

  // 落点必须在 .agents/demo/<runId>/ 之下——不许写到项目根或既有目录。
  assert.match(plan.dir.replaceAll('\\', '/'), /\/\.agents\/demo\/[^/]+$/,
    'demo 落点在专用子目录');
  assert.equal(firstrun.demoRelativeDir(plan.runId), join('.agents', 'demo', plan.runId));
  assert.equal(firstrun.demoRelativeFile(plan.runId), join('.agents', 'demo', plan.runId, 'hello.txt'));
});

test('OB5.2 第二次运行必然换新目录，绝不覆盖旧成果', needsTs, async () => {
  const firstrun = await loadFirstrun();

  const a = firstrun.generateRunId(new Date('2026-10-25T12:00:00Z'));
  const b = firstrun.generateRunId(new Date('2026-10-25T12:00:00Z'));
  assert.notEqual(a, b, '同一秒内两次运行也必须拿到不同 runId');
  assert.match(a, firstrun.RUN_ID_PATTERN, 'runId 形态必须是 <yyyyMMdd-HHmmss>-<6位>');
  assert.notEqual(firstrun.demoRelativeDir(a), firstrun.demoRelativeDir(b), '不同 runId 落点不同');

  // 非法 runId（模型自起名）必须被拒，不能"尽力而为"地接受。
  assert.throws(() => firstrun.demoRelativeDir('hello-from-swarmops'), /runId/i,
    '不接受非系统生成的 runId');
  assert.throws(() => firstrun.demoRelativeDir('../escape'), /runId/i, '不接受路径穿越');

  // 撞名时换新 runId；连续撞名显式失败，绝不写入既有目录。
  const cwd = join(PKG_ROOT, 'tmp', 'ob5-demo-collision-probe');
  const fixed = firstrun.generateRunId(new Date('2026-10-25T12:00:00Z'));
  const stuck = firstrun.planDemoRun({
    cwd,
    now: new Date('2026-10-25T12:00:00Z'),
    random: () => fixed.slice(-6),   // 随机段恒定 ⇒ 每次都撞同一个 runId
  });
  // 目录不存在时第一次仍会成功；这里只断言"随机段被固定时不会产出两个不同 runId"，
  // 真正的撞名路径由 ob3.firstrun.test.js 用真实建目录覆盖（本文件保持零写入）。
  if (stuck.ok) {
    assert.equal(stuck.plan.runId, fixed, '随机段固定时 runId 可复算');
  } else {
    assert.match(stuck.reason, /不会覆盖或删除/, '连续撞名必须明写不覆盖、不删除');
  }
});

// ─────────────────────────────────────────────────────────────
// 错误分类不混淆
// ─────────────────────────────────────────────────────────────

test('OB5.2 恢复卡：unknown 不重投、停看守 ≠ 停业务、rejected ≠ failed', needsTs, async () => {
  const firstrun = await loadFirstrun();

  const scenarios = ['waiting-input', 'rejected', 'failed', 'delivery-unknown',
    'no-progress', 'watch-stopped', 'watch-failed', 'unmet-prerequisite'];
  assert.deepEqual(Object.keys(firstrun.RECOVERY_CARDS).sort(), [...scenarios].sort(),
    '八个场景齐备，少一个就有失败形态没有指引');

  for (const scenario of scenarios) {
    const card = firstrun.RECOVERY_CARDS[scenario];
    assert.equal(card.scenario, scenario);
    assert.ok(card.headline.length > 0, `${scenario} 必须有 headline`);
    assert.ok(card.next.length > 0, `${scenario} 必须给出下一步`);
    assert.ok(card.forbidden.length > 0, `${scenario} 必须给出明确禁止项`);
    assert.equal(card.mainWindowInteractive, true,
      `${scenario}：主窗必须保持可交互（V2 §4.6 硬要求）`);

    // 渲染出的文本必须真的带出这三段，不能只是数据躺在表里。
    const text = firstrun.renderRecovery(scenario);
    assert.ok(text.includes(card.headline), `${scenario} 渲染文本缺 headline`);
    assert.match(text, /主窗保持可交互/, `${scenario} 渲染文本缺"主窗保持可交互"`);
  }

  // 三条最容易写错的纪律，逐字盯住。
  const unknownText = firstrun.renderRecovery('delivery-unknown');
  assert.match(unknownText, /不.*自动重发|不.*重投/, 'delivery-unknown 必须明写不自动重投');

  const stoppedText = firstrun.renderRecovery('watch-stopped');
  assert.match(stoppedText, /业务可能还在跑|业务仍在跑|不代表.*停止|不是.*停止/,
    'watch-stopped 必须明写"看守停了不等于业务停了"');

  const rejectedText = firstrun.renderRecovery('rejected');
  assert.match(rejectedText, /不是失败|根本没开始|没执行/, 'rejected 必须明写"被拒绝不等于失败"');
});

test('OB5.2 权限说明不得把完全控制说成安全沙箱', needsTs, async () => {
  const firstrun = await loadFirstrun();
  const cwd = join(PKG_ROOT, 'tmp', 'ob5-briefing-probe');
  const planned = firstrun.planDemoRun({ cwd, now: new Date('2026-10-25T12:00:00Z') });
  assert.equal(planned.ok, true, planned.ok ? '' : planned.reason);

  const text = firstrun.buildAuthorizationBriefing({
    plan: planned.plan,
    modelRoute: { provider: 'p', model: 'm', reasoningEffort: 'max', source: '用户点名' },
    watcherLauncher: 'launcher --session-dir D --session-id I --cwd C --after-seq 0',
    repoExposure: { ignored: 'yes', hits: ['.agents/'], reason: '' },
    workspaceEmpty: true,
  });

  assert.match(text, /danger-full-access/, '必须点名实际权限预设');
  assert.match(text, /不是沙箱|非沙箱|不等于.*隔离|不是.*安全/, '必须说明完全控制不是安全沙箱');
  assert.ok(!/无风险|绝对安全|完全隔离/.test(text), '不得出现"无风险/绝对安全"这类断言');

  // 五件事都要在：会话数、写入点、模型路由与来源、权限、看守命令。
  assert.match(text, /1 个执行窗|worker/, '缺 worker 说明');
  assert.match(text, /1 个独立看守|watcher/, '缺 watcher 说明');
  for (const target of planned.plan.writeSet) {
    assert.ok(text.includes(target), `缺写入点 ${target}`);
  }
  assert.match(text, /provider=p/, '缺模型路由');
  assert.match(text, /来源/, '模型路由必须写清来源，不能只说 provider/model');
});

test('OB5.2 任务模板未替换的占位符必须被点名，不假装模板可用', needsTs, async () => {
  const firstrun = await loadFirstrun();
  assert.equal(firstrun.TASK_TEMPLATES.length, 3, '三个低风险模板');

  for (const template of firstrun.TASK_TEMPLATES) {
    assert.ok(template.acceptance.length >= 2, `${template.id} 的验收标准必须可判定（≥2 条）`);
    assert.ok(template.allowedPaths.length > 0, `${template.id} 必须给路径白名单`);
    const rendered = firstrun.renderTaskTemplate(template.id, {});
    assert.equal(rendered.ok, true);
    assert.ok(rendered.unresolved.length > 0,
      `${template.id} 的模板含占位符，空变量时必须被点名而不是原样投递`);
  }

  const unknown = firstrun.renderTaskTemplate('no-such-template', {});
  assert.equal(unknown.ok, false, '未知模板必须明确失败，不得回退到默认模板');

  // 二次运行合同：新 runId + 不覆盖 + 不默认并行。
  // 注意它是**已拼好的文本**（不是数组），这里直接当字符串用，避免对形态做假设。
  assert.equal(typeof firstrun.SECOND_RUN_CONTRACT, 'string', '二次运行合同是可直出文本');
  const contract = firstrun.SECOND_RUN_CONTRACT;
  assert.match(contract, /runId/, '二次运行合同必须要求新 runId');
  assert.match(contract, /不覆盖|不删除|不清空/, '二次运行合同必须写明不覆盖旧成果');
  assert.match(contract, /不默认开多窗并行|不默认并行/, '二次运行合同必须写明不默认并行');
  assert.match(contract, /并行要用户明示授权|用户明示授权/, '并行必须要求用户明示授权');
});

// ─────────────────────────────────────────────────────────────
// 静态：不许把"注册"写成"生效"
// ─────────────────────────────────────────────────────────────

test('OB5.2 host 入口不打印"已加载 N 个 skill"这类假绿常量', () => {
  const hostEntry = readText('lib/index.js');

  // 旧实现的病根就是那句常量。注意：文件头注释里**仍然引用**旧写法作为反面教材，
  // 所以这里只扫**可执行行**（去掉 `*`/`//` 注释），避免被注释里的引文误判。
  const codeLines = hostEntry.split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
    });
  const code = codeLines.join('\n');

  assert.ok(!/registered \$\{SKILLS\.length\} bundled skills/.test(code),
    '不得回到"打印常量冒充加载成功"');
  assert.match(code, /readable \$\{ok\.length\}\/\$\{SKILLS\.length\}/,
    '必须打印真实可读计数');
  assert.match(code, /shadowing:/,
    '必须写明 rank 600 会被遮蔽（看到同名 ≠ 生效的是 bundled 版）');
  assert.match(code, /describe\(\)/, 'provider 必须提供可核的 describe()');
});

test('OB5.2 诊断输出不泄露凭据：URL query 必须被剥掉', () => {
  const runtime = readText('src/core/runtime.ts');
  assert.match(runtime, /export function redactUrl/, '必须有 URL 脱敏函数');
  assert.match(runtime, /new URL\(value\)/, 'redactUrl 必须走 URL 解析');
  // 只保留 protocol + host + pathname，query/hash 一律不落地。
  assert.match(runtime, /url\.protocol\}\/\/\$\{url\.host\}\$\{url\.pathname\}/,
    'redactUrl 只能拼 protocol/host/pathname，不得带 search 或 hash');
  assert.match(runtime, /catch \{\s*return null;/, '解析失败时整条丢弃，不回显原文');
  assert.match(runtime, /webUrl: redactUrl\(/, '宿主投影里的 webUrl 必须过 redactUrl');

  // 敏感名清洗在 MCP 审计侧（runtime 不负责扫环境键，别把职责写错地方）。
  const server = readText('src/mcp/server.ts');
  assert.match(server, /SENSITIVE_KEY_RE\s*=\s*\/\(([^)]*)\)\/i/,
    '审计参数脱敏必须有一条敏感键正则');
  const sensitivePattern = /SENSITIVE_KEY_RE\s*=\s*\/([^/]+)\/i/.exec(server)[1];
  for (const key of ['token', 'cookie', 'authorization', 'secret', 'password', 'credential']) {
    assert.ok(sensitivePattern.includes(key), `敏感键正则应覆盖 ${key}`);
  }
});

test('OB5.2 投递 unknown 在 MCP 层是显式状态，不被折叠成成功或失败', () => {
  const server = readText('src/mcp/server.ts');
  assert.match(server, /deliveryState/, '必须回传投递状态');

  // 工具入参枚举必须把三态写全（缺 unknown 就等于逼调用方猜）。
  const enumMatch = /enum:\s*\[\s*'accepted'\s*,\s*'unknown'\s*,\s*'rejected'\s*\]/.test(server);
  assert.ok(enumMatch, '投递状态入参枚举必须是 accepted/unknown/rejected 三态');

  // 不得出现"unknown ⇒ 自动重发/重试"的分支。只扫可执行行，避免被注释里的纪律说明误伤。
  const codeLines = server.split('\n').filter((line) => {
    const trimmed = line.trim();
    return !trimmed.startsWith('*') && !trimmed.startsWith('//');
  });
  const offenders = codeLines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /unknown/i.test(line) && /(重发|resend|autoRetry|retry\(|retries)/i.test(line));
  assert.deepEqual(offenders.map((item) => item.line.trim()), [],
    'unknown 不得出现在任何重发/重试分支里');
});

// ─────────────────────────────────────────────────────────────
// 环境隔离：测试不得继承真实宿主
// ─────────────────────────────────────────────────────────────

test('OB5.2 测试辅助默认剔除 DSH_*：APPDATA 注入不再是隔离的充分条件', () => {
  const helpers = readText('test/helpers.mjs');
  assert.match(helpers, /export function hostEnv/, 'hostEnv 必须存在');
  assert.match(helpers, /\^\(\?:DSH_\|SWARMOPS_\)/,
    'hostEnv 必须同时剔除 DSH_* 与 SWARMOPS_*');
  assert.match(helpers, /if \(\/\^DSH_\/i\.test\(key\)\) continue;/,
    'spawnNode 基座环境默认剔除 DSH_*（谁要真实值谁显式声明）');
});

test('OB5.2 新增的 OB5 用例自身不做子进程、不继承父环境', () => {
  for (const rel of ['test/ob5.release-metadata.test.js', 'test/ob5.failure-modes.test.js']) {
    const text = readText(rel);
    assert.ok(!/\.\.\.process\.env/.test(text), `${rel} 不得直接继承父环境`);
    assert.ok(!/\bspawn\(\s*(?:process\.execPath|'node')/.test(text),
      `${rel} 不做子进程，保持纯静态`);
  }
});
