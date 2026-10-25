/**
 * 3.5b 测试③：CLI 三命令冒烟 + register 全链路（node:test）。
 * - init：SWARMOPS_TEMPLATES_DIR 注入假模板 → .agents/ 骨架+占位符填充+未知键保留；二次幂等；无模板回退内置；
 * - status：--cwd 过滤（走 mock DSH web）；
 * - watch：--once 对合成多帧 zstd 真实形态日志（MONITOR_READY+RESULT 合同行）；
 * - register：默认 stdout 片段零写入；--write --yes 对伪造宿主写入（备份+无 BOM+中文锚点+幂等）。
 * 全程不依赖网络（mock 为 127.0.0.1 进程内）与真实 DSH 运行时。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { CLI_JS, MockDshServer, withCleanup, writeSyntheticV4Log, makeScratch, spawnCli, spawnNode, PKG_ROOT, hostEnv } from './helpers.mjs';

const FAKE_TEMPLATES_DIR = join(PKG_ROOT, 'test', 'fixtures', 'templates');

/** PUBA2：只检查生成内容的合同语义；不把文案断言当作运行/宿主安全验收。 */
function assertEntryContract(text, label) {
  for (const skill of ['batch-dispatch-dsh', 'session-log-watch-dsh', 'session-handoff']) {
    assert.ok(text.includes(skill), `${label} 应指向 ${skill}`);
  }
  for (const rule of [
    /PLAYBOOK.*原理参考/,
    /新空窗 afterSeq=-1/,
    /上轮正式取得的 lastSeq/,
    /同轮接力及答卡不前移/,
    /sessionTurnRange.*seqFrom=冻结值\+1.*seqTo=turn_end_seq/,
    /不用 latest 的 sessionLastReply 替代/,
    /读档待命 \/ 需决策 \/ 候选交付/,
    /读档或决策轮不伪造交接/,
    /任务单指定路径、本轮写入证据、内容一致/,
    /STALLED\/IDLE_STALL\/READ_ERROR 分层/,
    /exit 0.*WAITING_INPUT.*STALLED.*非业务成功/,
    /--stall`? 默认 180/,
    /--idle-stall`? 普通默认 240、relay 默认 0/,
    /不是流水线必经步骤|不是必经步骤/,
    /sessionId\/cwd\/permission\/modelSelection.next/,
    /lastUsed/,
    /等待开工令/,
    /读完交接材料和以上提示词后，先什么都不要操作，等我发话。/,
    /完全控制不是安全沙箱/,
    /\.agents\/.*不入库/,
    /init 不自动修改接入项目 .gitignore/,
    /不保证.*自动加载|不保证自动生效/,
    /confirm.*不证明人类授权/,
    /not-run/,
    /B 源码\/测试候选已写/,
    /未独立审查\/未运行验收\/未部署生效/,
    /完整写入且 truncate 成功.*普通后验读失败.*同身份\/元信息.*完整 pending.*可信 post.*一次条件恢复.*成功仍 exit 1/,
    /部分写\/截断异常、冲突\/不稳\/消失\/身份不明不恢复.*不补关重开/,
  ]) assert.match(text, rule, `${label} 缺少合同语义：${rule}`);
  assert.doesNotMatch(text, /建议整体入库|失败自动还原|npx 零安装试用|装包后即可跑流水线/);
}

test('CLI help：三 skill 权威、游标/分态/退出码与注册风险文案', async () => {
  const run = await spawnCli(['--help']);
  assert.equal(run.code, 0, run.stderr);
  for (const token of ['batch-dispatch-dsh', 'session-log-watch-dsh', 'session-handoff',
    '上轮正式 lastSeq', 'sessionTurnRange', 'turn_end_seq', 'sessionLastReply',
    '读档待命 / 需决策 / 候选交付', '--stall <s>', '默认 180', '普通默认 240，relay 默认 0',
    'STALLED / IDLE_STALL / READ_ERROR', 'WAITING_INPUT/STALLED',
    '完全控制不是安全沙箱', '不证明人类授权', '不自动修改接入项目 .gitignore',
    '先预览、人工核对', 'B 源码/测试候选已写', '未独立审查/未运行验收/未部署生效',
    '唯一 wx 备份关闭回读', '一次条件恢复', '成功仍 exit 1',
    '预览/skip/拒绝不要求 server 可用，真正需写必须校验 server', '不补关重开', 'not-run']) {
    assert.ok(run.stdout.includes(token), `help 应包含 ${token}`);
  }
  assert.doesNotMatch(run.stdout, /失败自动还原|60 秒|npx 零安装试用|装包后即可跑流水线/);
});

test('CLI init：假模板填充 + 未知占位符保留 + 幂等 + 无模板回退内置', async () => {
  const scratch = makeScratch('cli-init');
  const env = hostEnv({ SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR });

  const projA = join(scratch, 'proj-A');
  const first = await spawnCli(['init', projA], env);
  assert.equal(first.code, 0, `init 退出码非 0：${first.stderr}`);

  const agents = join(projA, '.agents');
  // 模板落位：根无 AGENTS.md → AGENT_GUIDE 直接成为 .agents/AGENTS.md（模板注释合同）+ PLAN/HANDOFF
  for (const name of ['PLAN.md', 'AGENTS.md', 'HANDOFF.md', 'README.md']) {
    assert.equal(existsSync(join(agents, name)), true, `${name} 应生成`);
  }
  assert.equal(existsSync(join(agents, 'sessions', '.gitkeep')), true);

  // 占位符填充：已知键替换、未知键（TEAM_LEAD）保留不猜值
  const plan = readFileSync(join(agents, 'PLAN.md'), 'utf8');
  assert.ok(plan.includes('proj-A · 多会话流水线计划'), 'PROJECT_NAME 应替换为目录名');
  assert.ok(plan.includes(projA), 'PROJECT_ROOT 应替换为绝对路径');
  assert.ok(plan.includes('{{TEAM_LEAD}}'), '未知键应原样保留（init 不猜测值）');
  assert.ok(plan.includes('{{SWARMOPS_VERSION}}') === false, 'SWARMOPS_VERSION 应被替换');
  const guide = readFileSync(join(agents, 'AGENTS.md'), 'utf8');
  assert.ok(guide.includes('执行窗工作指南（proj-A）'), '假模板 AGENT_GUIDE 应填充项目名（联测夹具标题形态）');

  // 幂等：二次 init 不覆盖
  const planBefore = readFileSync(join(agents, 'PLAN.md'), 'utf8');
  const second = await spawnCli(['init', projA], env);
  assert.equal(second.code, 0);
  assert.equal(readFileSync(join(agents, 'PLAN.md'), 'utf8'), planBefore);

  // 无模板目录回退：内置 PLAN 模板生效且提示缺模板
  const projB = join(scratch, 'proj-B');
  const fallback = await spawnCli(['init', projB], { ...env, SWARMOPS_TEMPLATES_DIR: join(scratch, 'no-such-templates') });
  assert.equal(fallback.code, 0);
  assert.ok(fallback.stdout.includes('未发现模板目录'), '应提示模板缺失并回退');
  const planB = readFileSync(join(projB, '.agents', 'PLAN.md'), 'utf8');
  assert.ok(planB.includes('多会话流水线计划'), '内置模板应生成 PLAN.md');
  assert.equal(existsSync(join(projB, '.agents', 'AGENT_GUIDE.md')), false, '无模板时不应产生额外模板文件');
  assert.equal(existsSync(join(projB, '.agents', 'AGENTS.md')), false, '回退路径不产 AGENTS.md（内置模板无该件）');
  assertEntryContract(planB, 'fallback PLAN');
  assert.ok(planB.includes('<本批次验收判据'), 'fallback 必须保留待手填的业务验收占位');
  const localReadme = readFileSync(join(projB, '.agents', 'README.md'), 'utf8');
  assert.match(localReadme, /\.agents\/ 默认本机留存、不入库/);
  assert.match(localReadme, /init 不自动修改接入项目 .gitignore/);
  assert.doesNotMatch(localReadme, /建议整体入库/);
  assert.equal(existsSync(join(projB, '.gitignore')), false, 'fallback 不得擅建接入项目 gitignore');
  assert.equal(existsSync(join(projB, 'AGENTS.md')), false, '无真实 guide 时不伪造根指引');
  const fallbackAgain = await spawnCli(['init', projB], { ...env, SWARMOPS_TEMPLATES_DIR: join(scratch, 'no-such-templates') });
  assert.equal(fallbackAgain.code, 0, fallbackAgain.stderr);
  assert.equal(readFileSync(join(projB, '.agents', 'PLAN.md'), 'utf8'), planB, 'fallback 重入不覆盖 PLAN');
  const fallbackGuide = await spawnCli(['init', projB, '--guide-to-root'], { ...env, SWARMOPS_TEMPLATES_DIR: join(scratch, 'no-such-templates') });
  assert.equal(fallbackGuide.code, 0, fallbackGuide.stderr);
  assert.match(fallbackGuide.stdout, /无 AGENT_GUIDE，不生成指引/);
  assert.equal(existsSync(join(projB, 'AGENTS.md')), false, 'fallback 即使请求根指引也不补造 guide');
  assert.equal(readFileSync(join(projB, '.agents', 'PLAN.md'), 'utf8'), planB, 'fallback guide 请求不覆盖已有 PLAN');
});

test('CLI init 幂等重入：补缺不覆盖、guide-to-root 独立兑现', async () => {
  const scratch = makeScratch('cli-init-reentry');
  const env = hostEnv({ SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR });

  // 首次 init；完整二次 init 应保持已生成内容不变。
  const complete = join(scratch, 'complete');
  const first = await spawnCli(['init', complete], env);
  assert.equal(first.code, 0, `首次 init 失败：${first.stderr}`);
  const planPath = join(complete, '.agents', 'PLAN.md');
  const planBefore = readFileSync(planPath, 'utf8');
  const second = await spawnCli(['init', complete], env);
  assert.equal(second.code, 0, `二次 init 失败：${second.stderr}`);
  assert.equal(readFileSync(planPath, 'utf8'), planBefore, '完整二次 init 不应改写已有 PLAN');
  assert.equal(readFileSync(join(complete, '.agents', 'sessions', '.gitkeep'), 'utf8'), '');

  // 路径被占：README 路径被目录阻塞，按补缺语义跳过该件（existsSync 命中即跳过，不失败），其余一次到位；移除阻塞后重入补齐 README 且不覆盖 PLAN。
  const partial = join(scratch, 'partial');
  mkdirSync(join(partial, '.agents', 'README.md'), { recursive: true });
  const partialPlan = join(partial, '.agents', 'PLAN.md');
  writeFileSync(partialPlan, 'user-owned PLAN sentinel\n', 'utf8');
  const blocked = await spawnCli(['init', partial], env);
  assert.equal(blocked.code, 0, 'README 路径被占时应跳过该件而非失败（补缺语义）');
  const partialPlanBefore = readFileSync(partialPlan, 'utf8');
  rmSync(join(partial, '.agents', 'README.md'), { recursive: true, force: true });
  const resumed = await spawnCli(['init', partial], env);
  assert.equal(resumed.code, 0, `部分失败重入失败：${resumed.stderr}`);
  assert.equal(readFileSync(partialPlan, 'utf8'), partialPlanBefore, '重入不得覆盖已存在 PLAN');
  assert.equal(existsSync(join(partial, '.agents', 'HANDOFF.md')), true, '重入应补齐缺失模板');
  assert.equal(existsSync(join(partial, '.agents', 'sessions', '.gitkeep')), true, '已有 gitkeep 不应导致重入失败');

  // 默认 init 后再启用 guide：用户根 AGENTS 内容保留，根指引追加一次且再次运行幂等。
  const guided = join(scratch, 'guided');
  mkdirSync(guided, { recursive: true });
  writeFileSync(join(guided, 'AGENTS.md'), '# User content\n', 'utf8');
  const initial = await spawnCli(['init', guided], env);
  assert.equal(initial.code, 0, `首次 guided init 失败：${initial.stderr}`);
  const guideRun = await spawnCli(['init', guided, '--guide-to-root'], env);
  assert.equal(guideRun.code, 0, `补根指引失败：${guideRun.stderr}`);
  const rootGuide = readFileSync(join(guided, 'AGENTS.md'), 'utf8');
  assert.ok(rootGuide.startsWith('# User content\n'), '不得覆盖用户根 AGENTS 内容');
  assert.equal((rootGuide.match(/## SwarmOps Agent Guide/g) ?? []).length, 1, '应追加一个根指引节');
  const guideAgain = await spawnCli(['init', guided, '--guide-to-root'], env);
  assert.equal(guideAgain.code, 0, `guide 幂等重跑失败：${guideAgain.stderr}`);
  assert.equal(readFileSync(join(guided, 'AGENTS.md'), 'utf8'), rootGuide, '同名根指引节应跳过不重复写');
});

test('CLI status：--cwd 过滤（mock DSH web；默认 cwd 零命中提示）', async () => {
  const scratch = makeScratch('cli-status');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  const cwdB = join(scratch, 'projB');
  await mock.start(cwdA, cwdB);
  await withCleanup(async () => {
    const env = {
      ...hostEnv(),
      APPDATA: join(scratch, 'appdata'),
      SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'),
      SWARMOPS_AUDIT_DIR: join(scratch, 'audit'),
    };
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);

    const hitA = await spawnCli(['status', '--cwd', cwdA], env);
    assert.equal(hitA.code, 0);
    assert.ok(hitA.stdout.includes('1 个会话'), `应命中 1 条：${hitA.stdout}`);
    assert.ok(hitA.stdout.includes('窗口A'), '标题应展示');
    assert.ok(hitA.stdout.includes('danger-full-access'), '权限投影应展示');

    const hitB = await spawnCli(['status', '--cwd', cwdB], env);
    assert.equal(hitB.code, 0);
    assert.ok(hitB.stdout.includes('1 个会话'));
    assert.ok(hitB.stdout.includes('(blank)'), 'blank 会话应打标（UI 不可见但 CLI 可见）');

    const miss = await spawnCli(['status', '--cwd', join(scratch, 'elsewhere')], env);
    assert.equal(miss.code, 0);
    assert.ok(miss.stdout.includes('未发现'), '零命中应有提示');
  }, [() => mock.stop()]);
});

test('CLI watch：--once 对合成多帧 zstd 日志输出 watching/MONITOR_READY/RESULT 合同行', async () => {
  const scratch = makeScratch('cli-watch');
  const uuid = '44444444-dddd-4eee-8fff-000000000004';
  const sessionDir = join(scratch, 'logs', `session-${uuid}`);
  await writeSyntheticV4Log(sessionDir, { uuid, cwd: scratch });

  const run = await spawnCli([
    'watch',
    '--session-dir', sessionDir,
    '--session-id', `session-${uuid}`,
    '--cwd', scratch,
    '--once',
    '--after-seq', '0',
  ]);
  assert.equal(run.code, 0, `watch 退出码非 0：${run.stderr}`);
  assert.ok(run.stdout.includes(`watching: session-${uuid}`), 'watching 合同行应在');
  assert.ok(run.stdout.includes('MONITOR_READY '), 'MONITOR_READY 行应在');
  const ready = JSON.parse(run.stdout.split('\n').find((l) => l.startsWith('MONITOR_READY ')).slice('MONITOR_READY '.length));
  assert.equal(ready.format, 4);
  assert.equal(ready.cursor_kind, 'seq');
  assert.ok(run.stdout.includes('RESULT: waited='), 'RESULT 行应在');
  assert.ok(run.stdout.includes('TURN_END kind=completed'), '--once 应返回尾边界六态');
});

test('CLI watch：deadline 分级域 CLI 侧校验（900 过 / 901 用法错误退出 2）', async () => {
  const scratch = makeScratch('cli-watch-args');
  const uuid = '55555555-eeee-4fff-8000-000000000005';
  const sessionDir = join(scratch, 'logs', `session-${uuid}`);
  await writeSyntheticV4Log(sessionDir, { uuid, cwd: scratch });

  const ok900 = await spawnCli([
    'watch', '--session-dir', sessionDir, '--session-id', `session-${uuid}`,
    '--cwd', scratch, '--once', '--deadline', '900', '--idle-stall', '870',
  ]);
  assert.equal(ok900.code, 0, `900/870 组合应放行：${ok900.stderr}`);

  const over901 = await spawnCli([
    'watch', '--session-dir', sessionDir, '--session-id', `session-${uuid}`,
    '--cwd', scratch, '--once', '--deadline', '901',
  ]);
  assert.equal(over901.code, 2, '901 应为用法错误退出 2');
  assert.ok(over901.stderr.includes('(0,900]'), '错误文案应体现分级域');

  const idleGe = await spawnCli([
    'watch', '--session-dir', sessionDir, '--session-id', `session-${uuid}`,
    '--cwd', scratch, '--once', '--deadline', '280', '--idle-stall', '280',
  ]);
  assert.equal(idleGe.code, 2, 'idle-stall=deadline 应拒');
  assert.ok(idleGe.stderr.includes('小于deadline'), '错误文案应说明 idle-stall < deadline');
});

test('CLI watch --relay：超过单棒自动接力，同轮冻结 after-seq 不前移，completed 后收口', async () => {
  const scratch = makeScratch('cli-watch-relay-slice');
  const uuid = '66666666-aaaa-4bbb-8ccc-000000000006';
  const sessionId = `session-${uuid}`;
  const sessionDir = join(scratch, 'logs', sessionId);
  mkdirSync(sessionDir, { recursive: true });
  const logPath = join(sessionDir, 'session.v4.jsonl');
  const createdAt = Date.now();
  const header = { type: 'session', version: 4, id: sessionId, createdAt, cwd: scratch };
  const turnStart = { type: 'turn/start', seq: 0, time: createdAt + 1, data: { turn: 1 } };
  writeFileSync(logPath, `${JSON.stringify(header)}\n${JSON.stringify(turnStart)}\n`, 'utf8');

  // 单棒 2 秒后仍 RUNNING；2.7 秒追加 completed，要求 CLI 自动进入第二棒并命中终态。
  const append = new Promise((resolve) => setTimeout(() => {
    const turnEnd = { type: 'turn/end', seq: 1, time: Date.now(), data: { turn: 1, reason: { kind: 'completed', reason: 'stop' } } };
    appendFileSync(logPath, `${JSON.stringify(turnEnd)}\n`, 'utf8');
    resolve();
  }, 2700));
  const runPromise = spawnCli([
    'watch', '--session-dir', sessionDir, '--session-id', sessionId, '--cwd', scratch,
    '--after-seq', '-1', '--relay', '--relay-slice', '2', '--relay-total', '6',
    '--interval', '0.1', '--idle-stall', '0',
  ], {}, { timeoutMs: 10_000 });
  const [run] = await Promise.all([runPromise, append]);

  assert.equal(run.code, 0, `relay 应正常收口：${run.stderr}`);
  assert.ok(run.stdout.includes('RELAY_BEGIN '), '应记录接力配置');
  assert.ok(run.stdout.includes('RELAY_HANDOFF '), '首棒 RUNNING 到期后应自动接力');
  assert.ok(run.stdout.includes('RELAY_END '), 'completed 后应结束接力');
  assert.ok(run.stdout.includes('TURN_END kind=completed'), '第二棒应捕获完成边界');
  const ready = run.stdout.split('\n').filter((line) => line.startsWith('MONITOR_READY ')).map((line) => JSON.parse(line.slice('MONITOR_READY '.length)));
  assert.ok(ready.length >= 2, `应至少启动两棒：${run.stdout}`);
  assert.ok(ready.every((item) => item.after_seq === -1), '同一轮接力每棒必须沿用原冻结 after_seq，不得前移');
  const handoffLine = run.stdout.split('\n').find((line) => line.startsWith('RELAY_HANDOFF '));
  const handoff = JSON.parse(handoffLine.slice('RELAY_HANDOFF '.length));
  assert.equal(handoff.after_seq, -1);
  assert.match(run.stdout, /RELAY_END \{[^\n]*"reason":"turn_end_completed"/);
});

test('CLI watch --relay：采样跨过 completed + 下一轮 start 时仍在首个 turn/end 收口', async () => {
  const scratch = makeScratch('cli-watch-relay-boundary-race');
  const uuid = '99999999-dddd-4eee-8fff-000000000009';
  const sessionId = `session-${uuid}`;
  const sessionDir = join(scratch, 'logs', sessionId);
  mkdirSync(sessionDir, { recursive: true });
  const createdAt = Date.now();
  const events = [
    { type: 'session', version: 4, id: sessionId, createdAt, cwd: scratch },
    { type: 'turn/start', seq: 0, time: createdAt + 1, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: createdAt + 2, data: { turn: 1, reason: { kind: 'completed', reason: 'stop' } } },
    { type: 'turn/start', seq: 2, time: createdAt + 3, data: { turn: 2 } },
  ];
  writeFileSync(join(sessionDir, 'session.v4.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');

  const run = await spawnCli([
    'watch', '--session-dir', sessionDir, '--session-id', sessionId, '--cwd', scratch,
    '--after-seq', '-1', '--relay', '--relay-slice', '1', '--relay-total', '3',
    '--interval', '0.1', '--idle-stall', '0',
  ], {}, { timeoutMs: 8_000 });
  assert.equal(run.code, 0, `跨边界场景应安全收口：${run.stderr}`);
  assert.ok(run.stdout.includes('RUNNING'), '六态只看到最后的 turn/start，构造出真实交错');
  assert.match(run.stdout, /RELAY_END \{[^\n]*"reason":"turn_end_completed"[^\n]*"turn_end_seq":1/);
  assert.equal(run.stdout.includes('RELAY_HANDOFF '), false, '识别到首个 completed 后不得接力进入下一轮');
});

test('CLI watch --relay：总墙钟到期明确停止并报告 frozen cursor', async () => {
  const scratch = makeScratch('cli-watch-relay-total');
  const uuid = '88888888-cccc-4ddd-8eee-000000000008';
  const sessionId = `session-${uuid}`;
  const sessionDir = join(scratch, 'logs', sessionId);
  mkdirSync(sessionDir, { recursive: true });
  const createdAt = Date.now();
  const header = { type: 'session', version: 4, id: sessionId, createdAt, cwd: scratch };
  const turnStart = { type: 'turn/start', seq: 0, time: createdAt + 1, data: { turn: 1 } };
  writeFileSync(join(sessionDir, 'session.v4.jsonl'), `${JSON.stringify(header)}\n${JSON.stringify(turnStart)}\n`, 'utf8');

  const run = await spawnCli([
    'watch', '--session-dir', sessionDir, '--session-id', sessionId, '--cwd', scratch,
    '--after-seq', '-1', '--relay', '--relay-slice', '2', '--relay-total', '4',
    '--interval', '0.1', '--idle-stall', '0',
  ], {}, { timeoutMs: 8_000 });
  assert.equal(run.code, 3, `总墙钟未收口应返回 relay 非终态退出码3：${run.stderr}`);
  assert.match(run.stdout, /RELAY_STOP \{[^\n]*"reason":"wall_clock_limit"[^\n]*"after_seq":-1/);
  assert.ok(run.stdout.includes('RELAY_HANDOFF '), '总时限前至少发生一次自动接力');
});

test('CLI watch --relay：aborted/error/IDLE_STALL/READ_ERROR 均明确停止', async () => {
  for (const kind of ['aborted', 'error']) {
    const scratch = makeScratch(`cli-watch-relay-${kind}`);
    const uuid = kind === 'aborted' ? 'aaaaaaaa-1111-4bbb-8ccc-00000000000a' : 'bbbbbbbb-2222-4ccc-8ddd-00000000000b';
    const sessionId = `session-${uuid}`;
    const sessionDir = join(scratch, 'logs', sessionId);
    mkdirSync(sessionDir, { recursive: true });
    const now = Date.now();
    const events = [
      { type: 'session', version: 4, id: sessionId, createdAt: now, cwd: scratch },
      { type: 'turn/start', seq: 0, time: now + 1, data: { turn: 1 } },
      { type: 'turn/end', seq: 1, time: now + 2, data: { turn: 1, reason: { kind, reason: 'stop' } } },
    ];
    writeFileSync(join(sessionDir, 'session.v4.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    const run = await spawnCli([
      'watch', '--session-dir', sessionDir, '--session-id', sessionId, '--cwd', scratch,
      '--after-seq', '-1', '--relay', '--relay-slice', '2', '--relay-total', '4',
    ], {}, { timeoutMs: 8_000 });
    assert.equal(run.code, kind === 'error' ? 1 : 0, `${kind} 的退出码应保留失败语义`);
    assert.ok(run.stdout.includes(`RELAY_STOP {"reason":"turn_end_${kind}"`), `${kind} 必须明确停止`);
  }

  const idleScratch = makeScratch('cli-watch-relay-idle');
  const idleUuid = 'cccccccc-3333-4ddd-8eee-00000000000c';
  const idleSession = `session-${idleUuid}`;
  const idleDir = join(idleScratch, 'logs', idleSession);
  mkdirSync(idleDir, { recursive: true });
  const oldTime = Date.now() - 5000;
  const idleEvents = [
    { type: 'session', version: 4, id: idleSession, createdAt: oldTime, cwd: idleScratch },
    { type: 'command/done', seq: 0, time: oldTime + 1, data: { kind: 'success', text: 'quiet' } },
  ];
  writeFileSync(join(idleDir, 'session.v4.jsonl'), idleEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const idle = await spawnCli([
    'watch', '--session-dir', idleDir, '--session-id', idleSession, '--cwd', idleScratch,
    '--after-seq', '-1', '--relay', '--relay-slice', '2', '--relay-total', '4', '--idle-stall', '1',
  ], {}, { timeoutMs: 8_000 });
  assert.equal(idle.code, 3, 'relay idle-stall 未收口应返回非终态退出码3');
  assert.ok(idle.stdout.includes('RELAY_STOP {"reason":"idle_stall"'), '显式 idle-stall 应停止接力');

  const missingScratch = makeScratch('cli-watch-relay-read-error');
  const missing = await spawnCli([
    'watch', '--session-dir', join(missingScratch, 'missing'), '--session-id', 'session-dddddddd-4444-4eee-8fff-00000000000d',
    '--cwd', missingScratch, '--after-seq', '-1', '--relay', '--relay-slice', '2', '--relay-total', '4',
  ], {}, { timeoutMs: 8_000 });
  assert.equal(missing.code, 1, 'READ_ERROR 应返回非零');
  assert.ok(missing.stdout.includes('RELAY_STOP {"reason":"read_error"'), 'READ_ERROR 必须明确停止接力');
});

test('CLI watch --relay：STALLED 停滞收敛（2026-10-20 QA-R5 实证修复）', async () => {
  // R5 实证形态：轮次中收到 harness 消息注入（agent/inbox/spliced）后 agent 不再生成——
  // 语义分类只看得见 RUNNING/WAITING_START，9 棒 40 分钟零信号。停滞底盘不认事件类型：
  // 无未闭环 tool/call（无合法静默理由）+ 停滞超 --stall 即收敛。
  const scratch = makeScratch('cli-watch-relay-stalled');
  const uuid = 'dddddddd-5555-4fff-8aaa-00000000000d';
  const sessionId = `session-${uuid}`;
  const sessionDir = join(scratch, 'logs', sessionId);
  mkdirSync(sessionDir, { recursive: true });
  const oldTime = Date.now() - 200_000; // 末事件在 200 秒前，超过 --stall 180
  const events = [
    { type: 'session', version: 4, id: sessionId, createdAt: oldTime, cwd: scratch },
    { type: 'turn/start', seq: 0, time: oldTime + 1, data: { turn: 1 } },
    { type: 'agent/inbox/spliced', seq: 1, time: oldTime + 2, data: {} },
  ];
  writeFileSync(join(sessionDir, 'session.v4.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const stalled = await spawnCli([
    'watch', '--session-dir', sessionDir, '--session-id', sessionId, '--cwd', scratch,
    '--after-seq', '-1', '--relay', '--relay-slice', '2', '--relay-total', '4', '--stall', '180',
  ], {}, { timeoutMs: 8_000 });
  assert.equal(stalled.code, 0, 'STALLED 收敛同 WAITING_INPUT 语义：exit 0 交接主窗口');
  assert.ok(stalled.stdout.includes('RELAY_STALLED '), '唤醒后悬挂必须输出 RELAY_STALLED，不得干等总墙钟');

  // 豁免：有未闭环 tool/call（白名单外长命令执行中，B4 实证 5 分钟零事件）= 合法静默，停滞底盘不得误报
  const exemptScratch = makeScratch('cli-watch-relay-stall-exempt');
  const exemptUuid = 'eeeeeeee-6666-4aaa-8bbb-00000000000e';
  const exemptSession = `session-${exemptUuid}`;
  const exemptDir = join(exemptScratch, 'logs', exemptSession);
  mkdirSync(exemptDir, { recursive: true });
  const exemptEvents = [
    { type: 'session', version: 4, id: exemptSession, createdAt: oldTime, cwd: exemptScratch },
    { type: 'turn/start', seq: 0, time: oldTime + 1, data: { turn: 1 } },
    { type: 'tool/call', seq: 1, time: oldTime + 2, data: { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: '{}' } },
  ];
  writeFileSync(join(exemptDir, 'session.v4.jsonl'), exemptEvents.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const exempt = await spawnCli([
    'watch', '--session-dir', exemptDir, '--session-id', exemptSession, '--cwd', exemptScratch,
    '--after-seq', '-1', '--once', '--stall', '180',
  ], {}, { timeoutMs: 8_000 });
  assert.ok(exempt.stdout.includes('RUNNING'), '未闭环 tool/call 应判 RUNNING');
  assert.ok(!exempt.stdout.includes('STALLED'), '有合法静默理由（长命令执行中）不得误报 STALLED');
});

test('CLI register：默认只输出片段零写入；--write --yes 写伪造宿主（备份/无 BOM/中文完好/幂等）', async () => {
  const scratch = makeScratch('cli-register');
  const appData = join(scratch, 'appdata');
  const profilesDir = join(appData, 'dsh-desktop', 'harness', 'profiles', 'web');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(profilesDir, { recursive: true });
  const patchFile = join(profilesDir, 'cordis.patch.yml');
  // 伪造宿主配置：中文注释锚点 + 既有 insert 列表 + 顶层条目（形态对照本机实测）
  const original = [
    '# 你的 patch 层（伪造宿主样本）：ZCode MCP 迁移（中文锚点 2026-09-18）',
    '- insert:',
    '    - id: mcp-memory',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        transport: stdio',
    '        serverName: memory',
    "        command: 'C:\\\\fake\\\\mcp-server-memory.cmd'",
    '        args: []',
    '- id: connection',
    '  config:',
    '    trustedHosts:',
    '      - 203.0.113.10', // 合成样本：TEST-NET-3 文档保留地址（RFC 5737），非真实主机
    '',
  ].join('\n');
  writeFileSync(patchFile, original, 'utf8');
  const env = hostEnv({ APPDATA: appData });

  // 默认输出：片段+五步指引，零写入
  const dry = await spawnCli(['register'], env);
  assert.equal(dry.code, 0);
  assert.ok(dry.stdout.includes('- id: mcp-swarmops'), '片段应输出条目');
  assert.ok(dry.stdout.includes('cordis.patch.yml'), '应给出宿主路径');
  assert.ok(dry.stdout.includes('源码接入指引'), '应输出源码接入，不承诺未发布安装');
  for (const token of ['git clone', 'npm install', 'npm run build', 'npm link',
    '尚未发布 npm/npx 分发', '手工部署并按角色加载', 'DSH 识别真实项目根 cwd 工作区',
    '先预览、人工核对', 'B 源码/测试候选已写', '未独立审查/未运行验收/未部署生效',
    '唯一 wx 备份关闭回读', '完整写入且 truncate 成功、普通后验读失败', '同身份/元信息与完整 pending',
    '有可信 post 还比 post', '一次条件恢复', '成功仍 exit 1', '部分写/截断异常',
    '预览/skip/拒绝不要求 server 可用，真正需写必须校验 server', '不补关重开', '不保证可靠回滚', '不保证自动加载',
    'init 不自动修改接入项目 .gitignore', '不证明人类授权']) {
    assert.ok(dry.stdout.includes(token), `register 预览应包含 ${token}`);
  }
  assert.doesNotMatch(dry.stdout, /npm i -g swarmops|npx swarmops 零安装试用|装包后即可跑流水线|失败自动还原/);
  // OB2.3：启动形态说明改为"解释器绝对路径 + 运行时"，不再是裸 node
  assert.ok(dry.stdout.includes('server 入口'), '应说明 server 入口路径');
  assert.ok(dry.stdout.includes('解释器'), '应说明用哪个解释器启动');
  assert.ok(dry.stdout.includes('不再写 `command: node`'), '应解释为何不再用裸 node');
  assert.equal(readFileSync(patchFile, 'utf8'), original, '默认模式不得改写宿主文件');

  // --write --yes：写入 + 备份 + 无 BOM + 中文锚点 + 顶层条目完好
  const written = await spawnCli(['register', '--write', '--yes'], env);
  assert.equal(written.code, 0, `写入应成功：${written.stderr}`);
  const afterBuf = readFileSync(patchFile);
  assert.equal(afterBuf[0] === 0xef && afterBuf[1] === 0xbb && afterBuf[2] === 0xbf, false, '必须无 BOM');
  const afterText = afterBuf.toString('utf8');
  assert.ok(afterText.includes('- id: mcp-swarmops'), '新条目应在');
  assert.ok(afterText.includes('中文锚点 2026-09-18'), '中文注释必须完好');
  assert.ok(afterText.includes('- id: connection'), '顶层条目应完好');
  // 插入位置：mcp-swarmops 必须位于 insert 列表内（其后才是顶层 - id: connection）
  const swarmIdx = afterText.indexOf('- id: mcp-swarmops');
  const connIdx = afterText.indexOf('- id: connection');
  assert.ok(swarmIdx < connIdx, '条目应插入 insert 列表（顶层条目之前）');
  assert.ok(/^- insert:/m.test(afterText), 'insert 键保持');
  // 备份文件存在且内容=原文件
  const backups = readdirSync(profilesDir).filter((n) => n.includes('swarmops-register'));
  assert.equal(backups.length, 1, '应恰好生成一个备份');
  assert.equal(readFileSync(join(profilesDir, backups[0]), 'utf8'), original, '备份应与原文件逐字节一致');

  // 幂等：再次 --write --yes 不重复插入
  const again = await spawnCli(['register', '--write', '--yes'], env);
  assert.equal(again.code, 0);
  assert.ok(again.stdout.includes('已注册'), '幂等提示应出现');
  assert.equal(readFileSync(patchFile, 'utf8'), afterText, '幂等模式下文件不变');
});

test('CLI init（真实模板联测）：3.5a 交付模板填充 + PLAYBOOK 随落 + 路径键替换', async () => {
  const scratch = makeScratch('cli-init-real');
  // 直接使用包内 templates/（真实模板，只读）+ 包根 docs/PLAYBOOK.md（联测真实交付物）
  const proj = join(scratch, 'proj-real');
  const run = await spawnCli(['init', proj], hostEnv({ SWARMOPS_TEMPLATES_DIR: join(PKG_ROOT, 'templates') }));
  assert.equal(run.code, 0, `init 退出码非 0：${run.stderr}`);
  const agents = join(proj, '.agents');

  // 方法论随落（PLAYBOOK L5 合同：模板与方法论落入 .agents/）
  const playbook = join(agents, 'PLAYBOOK.md');
  assert.equal(existsSync(playbook), true, '.agents/PLAYBOOK.md 应随 init 落盘');
  const pkgPlaybook = readFileSync(join(PKG_ROOT, 'docs', 'PLAYBOOK.md'), 'utf8');
  assert.equal(readFileSync(playbook, 'utf8'), pkgPlaybook, '落盘副本应与包内原文逐字一致');

  // 三份真实模板填充：已知键（含路径键）替换、业务占位符保留
  // 根无 AGENTS.md → AGENT_GUIDE 直接成为 .agents/AGENTS.md（模板注释合同）
  const guide = readFileSync(join(agents, 'AGENTS.md'), 'utf8');
  assert.ok(guide.includes('proj-real 多会话流水线'), 'AGENT_GUIDE 标题应填充项目名');
  assert.ok(guide.includes(playbook), `PLAYBOOK_PATH 应替换为 .agents/PLAYBOOK.md 绝对路径（找 ${playbook.slice(-30)}）`);
  assert.ok(guide.includes('(swarmops)') || guide.includes('swarmops'), 'CLI_NAME 应替换为 swarmops');
  assert.ok(guide.includes('{{PLAYBOOK_PATH}}') === false, 'AGENT_GUIDE 的 PLAYBOOK_PATH 不应残留');
  const plan = readFileSync(join(agents, 'PLAN.md'), 'utf8');
  assert.ok(plan.includes(playbook), 'PLAN 的 {{PLAYBOOK_PATH}} 应替换');
  assert.ok(plan.includes('{{B1_SCOPE}}'), 'PLAN 业务占位符应保留待手填');
  assert.ok(plan.includes('{{REQUIREMENT_AUTHORITY}}'), '不为真实 PLAN 猜需求权威');
  assert.ok(guide.includes('{{FORBIDDEN_PATHS}}'), '真实 guide 禁改白名单保留待手填');
  assertEntryContract(guide, '真实 AGENT_GUIDE');
  assertEntryContract(plan, '真实 PLAN');
  for (const tool of ['sessionOpen', 'sessionCreate', 'sessionSelectModel', 'sessionRename',
    'sessionSetPermission', 'sessionPrompt', 'sessionAnswerQuestion', 'sessionList', 'sessionLastReply', 'sessionTurnRange']) {
    assert.ok(guide.includes(tool), `真实 guide 应列默认工具 ${tool}`);
  }
  assert.match(guide, /init \/ status \/ watch \/ register/);
  assert.match(run.stdout, /子目录指引不保证自动加载/);
  assert.doesNotMatch(run.stdout, /直接生效|第一小时体验路径|自动开窗\/待命\/开工\/看守/);
  assert.equal(existsSync(join(proj, 'AGENTS.md')), false, '默认真实模板 init 不创建根指引');
  assert.equal(existsSync(join(proj, '.gitignore')), false, '不擅建 gitignore');
  const generatedBefore = ['PLAN.md', 'AGENTS.md', 'HANDOFF.md', 'PLAYBOOK.md', 'README.md']
    .map((name) => [name, readFileSync(join(agents, name))]);
  const again = await spawnCli(['init', proj], hostEnv({ SWARMOPS_TEMPLATES_DIR: join(PKG_ROOT, 'templates') }));
  assert.equal(again.code, 0, again.stderr);
  for (const [name, bytes] of generatedBefore) {
    assert.deepEqual(readFileSync(join(agents, name)), bytes, `真实模板重入不覆盖 ${name}`);
    assert.equal(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false, `${name} 无 BOM`);
  }
  const handoff = readFileSync(join(agents, 'HANDOFF.md'), 'utf8');
  assert.ok(handoff.includes('{{BATCH_ID}}'), 'HANDOFF 批次占位符应保留（逐批手填）');
  assert.ok(handoff.includes(proj.split('\\').pop()) || handoff.includes('proj-real'), 'HANDOFF 项目名应填充');

  // 根已有 AGENTS.md 的项目 → AGENT_GUIDE 落独立片段（init 不改用户根文件）
  const proj2 = join(scratch, 'proj-with-agents');
  mkdirSync(proj2, { recursive: true });
  writeFileSync(join(proj2, 'AGENTS.md'), '# 项目根既有 AGENTS.md（用户资产，init 不得改动）\n', 'utf8');
  const ignoreSentinel = '# user-owned ignore\nprivate-data/\n';
  writeFileSync(join(proj2, '.gitignore'), ignoreSentinel, 'utf8');
  const run2 = await spawnCli(['init', proj2], hostEnv({ SWARMOPS_TEMPLATES_DIR: join(PKG_ROOT, 'templates') }));
  assert.equal(run2.code, 0);
  assert.equal(existsSync(join(proj2, '.agents', 'AGENT_GUIDE.md')), true, '根有 AGENTS.md 时应落独立片段');
  assert.equal(existsSync(join(proj2, '.agents', 'AGENTS.md')), false, '根已有 AGENTS.md 时不得另建覆盖形态');
  assert.equal(readFileSync(join(proj2, 'AGENTS.md'), 'utf8'), '# 项目根既有 AGENTS.md（用户资产，init 不得改动）\n', '用户根 AGENTS.md 不得被改动');
  assert.equal(readFileSync(join(proj2, '.gitignore'), 'utf8'), ignoreSentinel, '真实模板 init 不修改用户 gitignore');
  assertEntryContract(readFileSync(join(proj2, '.agents', 'AGENT_GUIDE.md'), 'utf8'), '真实独立 guide 片段');
  const rootRun = await spawnCli(['init', proj2, '--guide-to-root'], hostEnv({ SWARMOPS_TEMPLATES_DIR: join(PKG_ROOT, 'templates') }));
  assert.equal(rootRun.code, 0, rootRun.stderr);
  const rootText = readFileSync(join(proj2, 'AGENTS.md'), 'utf8');
  assert.ok(rootText.startsWith('# 项目根既有 AGENTS.md（用户资产，init 不得改动）\n'), '真实根指引合并保留用户内容');
  assertEntryContract(rootText, '真实根指引');
  assert.equal((rootText.match(/## SwarmOps Agent Guide/g) ?? []).length, 1);
  const rootAgain = await spawnCli(['init', proj2, '--guide-to-root'], hostEnv({ SWARMOPS_TEMPLATES_DIR: join(PKG_ROOT, 'templates') }));
  assert.equal(rootAgain.code, 0, rootAgain.stderr);
  assert.equal(readFileSync(join(proj2, 'AGENTS.md'), 'utf8'), rootText, '真实模板根指引同名节幂等');
  assert.equal(readFileSync(join(proj2, '.gitignore'), 'utf8'), ignoreSentinel, '根指引选项也不改 gitignore');
});

test('CLI register --write：非交互且未确认时拒绝（退出 2，不写宿主）', async () => {
  const scratch = makeScratch('cli-register-gate');
  const appData = join(scratch, 'appdata');
  const profilesDir = join(appData, 'dsh-desktop', 'harness', 'profiles', 'web');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(profilesDir, { recursive: true });
  const patchFile = join(profilesDir, 'cordis.patch.yml');
  writeFileSync(patchFile, '# 伪造宿主（空 patch 层）\n', 'utf8');
  // PUBF R01：helper 会删除 undefined 键，noTTY 不得继承父环境的模拟 TTY 输入。
  const env = hostEnv({ APPDATA: appData, SWARMOPS_TTY_INPUT: undefined });

  const refused = await spawnCli(['register', '--write'], env, { timeoutMs: 15_000 });
  assert.equal(refused.code, 2, '非交互未确认必须拒绝');
  assert.ok(refused.stderr.includes('--yes'), '应提示确认路径');
  assert.doesNotMatch(refused.stdout, /写入 SwarmOps 条目？\(y\/n\)/, 'noTTY 不得进入模拟问答');
  assert.equal(readFileSync(patchFile, 'utf8'), '# 伪造宿主（空 patch 层）\n', '未确认不得写入');
  assert.equal(readdirSync(profilesDir).filter((name) => name.includes('swarmops-register')).length, 0, '拒绝前不得创建备份');
});

// PUBF R01 回归候选：只污染隔离父进程，不赋值/删除主测试进程的 process.env。
for (const inheritedTTY of ['y', 'yes', 'n', 'q']) {
  test(`PUBF R01: 污染父环境 ${inheritedTTY}，noTTY 子进程仍拒绝且零写`, async () => {
    const { env, patchFile, original } = await makeRegisterHost(`cli-register-noTTY-parent-${inheritedTTY}`);
    const parentSource = [
      "import assert from 'node:assert/strict';",
      `import { spawnCli } from ${JSON.stringify(pathToFileURL(join(PKG_ROOT, 'test', 'helpers.mjs')).href)};`,
      `assert.equal(process.env.SWARMOPS_TTY_INPUT, ${JSON.stringify(inheritedTTY)}, '隔离父进程必须确有污染');`,
      "const child = await spawnCli(['register', '--write'], { SWARMOPS_TTY_INPUT: undefined }, { timeoutMs: 15_000 });",
      `assert.equal(process.env.SWARMOPS_TTY_INPUT, ${JSON.stringify(inheritedTTY)}, '子进程覆盖不得修改父进程环境');`,
      "console.log('PUBF_R01_RESULT ' + JSON.stringify({ inheritedTTY: process.env.SWARMOPS_TTY_INPUT, child }));",
    ].join('\n');
    const parent = await spawnNode('--input-type=module', ['--eval', parentSource],
      { ...env, SWARMOPS_TTY_INPUT: inheritedTTY }, { timeoutMs: 20_000 });
    assert.equal(parent.timedOut, false, '隔离父进程不得超时');
    assert.equal(parent.code, 0, parent.stderr);
    const resultLine = parent.stdout.split('\n').find((line) => line.startsWith('PUBF_R01_RESULT '));
    assert.ok(resultLine, '必须取得隔离父进程真实返回，不能填预期结果');
    const result = JSON.parse(resultLine.slice('PUBF_R01_RESULT '.length));
    assert.equal(result.inheritedTTY, inheritedTTY);
    assert.equal(result.child.timedOut, false, 'noTTY 子进程不得超时');
    assert.equal(result.child.code, 2, result.child.stderr);
    assert.ok(result.child.stderr.includes('--yes'), '必须命中 noTTY 诊断而非 n/q 拒绝');
    assert.doesNotMatch(result.child.stdout, /写入 SwarmOps 条目？\(y\/n\)/);
    assert.deepEqual(readFileSync(patchFile), Buffer.from(original, 'utf8'), '污染父环境下原始字节必须不变');
    assert.equal(readdirSync(dirname(patchFile)).filter((name) => name.includes('swarmops-register')).length, 0, '不得产生备份');
  });
}

test('CLI init --guide-to-root：三态幂等（无根创建/有追加/同名节跳过）+ 默认行为不变 + 无 BOM', async () => {
  const scratch = makeScratch('cli-init-guide-root');
  const env = hostEnv({ SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR });
  const { writeFileSync } = await import('node:fs');

  // 态 1：根无 AGENTS.md → 创建并写入
  const projA = join(scratch, 'proj-create');
  const runA = await spawnCli(['init', projA, '--guide-to-root'], env);
  assert.equal(runA.code, 0, `态 1 init 退出码非 0：${runA.stderr}`);
  assert.ok(runA.stdout.includes('根 AGENTS.md 已创建'), '态 1 应提示创建');
  const rootA = join(projA, 'AGENTS.md');
  assert.equal(existsSync(rootA), true, '态 1 根 AGENTS.md 应创建');
  const bufA = readFileSync(rootA);
  assert.equal(bufA[0] === 0xef && bufA[1] === 0xbb && bufA[2] === 0xbf, false, '态 1 必须无 BOM');
  const textA = bufA.toString('utf8');
  assert.ok(textA.includes('执行窗工作指南（proj-create）'), '态 1 根文件应含 AGENT_GUIDE 填充内容');
  assert.ok(textA.includes('窗口纪律'), '态 1 中文内容应完好（UTF-8 回读）');
  assert.ok(textA.includes('## SwarmOps Agent Guide'), '态 1 创建态应带节标记（重跑判定依据）');
  // 创建态重跑幂等：删掉 .agents 骨架后重跑（模拟骨架被重建），根文件不得重复追加
  const createdBefore = readFileSync(rootA, 'utf8');
  rmSync(join(projA, '.agents'), { recursive: true, force: true });
  const rerunCreate = await spawnCli(['init', projA, '--guide-to-root'], env);
  assert.equal(rerunCreate.code, 0);
  assert.ok(rerunCreate.stdout.includes('跳过'), '创建态重跑应跳过不重复写');
  assert.equal(readFileSync(rootA, 'utf8'), createdBefore, '创建态重跑后根文件字节不变');
  assert.equal((readFileSync(rootA, 'utf8').match(/## SwarmOps Agent Guide/g) ?? []).length, 1, '节标记只允许出现一次');

  // 态 2：根已有 AGENTS.md（用户资产）→ 追加独立二级节，不覆盖既有内容
  const projB = join(scratch, 'proj-append');
  mkdirSync(projB, { recursive: true });
  writeFileSync(join(projB, 'AGENTS.md'), '# 项目既有根 AGENTS.md（用户资产）\n', 'utf8');
  const runB = await spawnCli(['init', projB, '--guide-to-root'], env);
  assert.equal(runB.code, 0, `态 2 init 退出码非 0：${runB.stderr}`);
  assert.ok(runB.stdout.includes('已追加独立二级节'), '态 2 应提示追加');
  const rootB = join(projB, 'AGENTS.md');
  const bufB = readFileSync(rootB);
  assert.equal(bufB[0] === 0xef && bufB[1] === 0xbb && bufB[2] === 0xbf, false, '态 2 必须无 BOM');
  const textB = bufB.toString('utf8');
  assert.ok(textB.startsWith('# 项目既有根 AGENTS.md（用户资产）'), '态 2 既有内容必须在最前（不覆盖）');
  assert.ok(textB.includes('## SwarmOps Agent Guide'), '态 2 应追加同名二级节');
  assert.ok(textB.includes('执行窗工作指南（proj-append）'), '态 2 AGENT_GUIDE 内容应追加在节内');
  // 二级节独立：节标题之后才是 guide 正文
  const sectionIdx = textB.indexOf('## SwarmOps Agent Guide');
  assert.ok(sectionIdx > textB.indexOf('# 项目既有根'), '态 2 追加节应在既有内容之后');

  // 态 3：首次 init 但根文件已含同名节 → 跳过不重复写（幂等）
  // （注：C05 起二次 init 不再全局早退，逐项补缺；同名节跳过语义用「根文件预置同名节 + 首次 init」验证）
  const projC = join(scratch, 'proj-skip');
  mkdirSync(projC, { recursive: true });
  const rootC = join(projC, 'AGENTS.md');
  const presetC = '# 项目根 AGENTS.md（已含 SwarmOps 节）\n\n## SwarmOps Agent Guide\n\n既有节内容（不得重复追加）\n';
  writeFileSync(rootC, presetC, 'utf8');
  const runC = await spawnCli(['init', projC, '--guide-to-root'], env);
  assert.equal(runC.code, 0, '态 3 init 应成功');
  assert.ok(runC.stdout.includes('跳过'), '态 3 应提示跳过');
  assert.equal(readFileSync(rootC, 'utf8'), presetC, '态 3 根文件不得被改动（不重复写）');

  // 附加：已 init 过的项目再跑 --guide-to-root → C05 起不全局早退，逐项补缺 + 根指引同名节跳过，根文件不变
  const before = readFileSync(rootA, 'utf8');
  const rerun = await spawnCli(['init', projA, '--guide-to-root'], env);
  assert.equal(rerun.code, 0);
  assert.equal(readFileSync(rootA, 'utf8'), before, '重复 guide-to-root 不得改动根文件（同名节跳过）');

  // 默认行为不变：不带 --guide-to-root 时不触碰根文件（D7 参数只增不改名）
  const projD = join(scratch, 'proj-default');
  const runD = await spawnCli(['init', projD], env);
  assert.equal(runD.code, 0);
  assert.ok(runD.stdout.includes('--guide-to-root') === false, '默认模式不应输出 guide-to-root 提示');
  assert.equal(existsSync(join(projD, 'AGENTS.md')), false, '默认模式不得创建根 AGENTS.md');
});

/** register TTY 交互路径的伪造宿主环境（y/n mock 用） */
async function makeRegisterHost(label) {
  const scratch = makeScratch(label);
  const appData = join(scratch, 'appdata');
  const profilesDir = join(appData, 'dsh-desktop', 'harness', 'profiles', 'web');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(profilesDir, { recursive: true });
  const patchFile = join(profilesDir, 'cordis.patch.yml');
  // 中文锚点 + 既有 insert 列表（形态对照真实宿主）
  const original = [
    '# 你的 patch 层（伪造宿主样本）：中文锚点（3.5c TTY 问答）',
    '- insert:',
    '    - id: mcp-memory',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        transport: stdio',
    '        serverName: memory',
    "        command: 'C:\\\\fake\\\\mcp-server-memory.cmd'",
    '        args: []',
    '',
  ].join('\n');
  writeFileSync(patchFile, original, 'utf8');
  return { env: hostEnv({ APPDATA: appData }), patchFile, original };
}

test('CLI register TTY 问答（mock 注入）：y → 走六要素写入链（备份/无 BOM/中文锚点/幂等）', async () => {
  const { env, patchFile } = await makeRegisterHost('cli-register-tty-y');
  // 模拟交互 TTY 回答 y（SWARMOPS_TTY_INPUT 注入；不带 --yes，走 TTY 问答路径）
  const run = await spawnCli(['register', '--write'], { ...env, SWARMOPS_TTY_INPUT: 'y' }, { timeoutMs: 15_000 });
  assert.equal(run.code, 0, `y 回答应写入成功：${run.stderr}`);
  assert.ok(run.stdout.includes('写入 SwarmOps 条目？(y/n)'), '应输出问答提示');
  const buf = readFileSync(patchFile);
  assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, '必须无 BOM');
  const text = buf.toString('utf8');
  assert.ok(text.includes('- id: mcp-swarmops'), 'y 回答应写入条目（走既有写入链）');
  assert.ok(text.includes('中文锚点（3.5c TTY 问答）'), '中文锚点必须完好（回读验证）');
  // 既有写入链的备份动作应发生
  const { readdirSync } = await import('node:fs');
  const backups = readdirSync(join(patchFile, '..')).filter((n) => n.includes('swarmops-register'));
  assert.equal(backups.length, 1, 'y 路径应生成写前备份');
  // 幂等：再次 y 不重复插入
  const again = await spawnCli(['register', '--write'], { ...env, SWARMOPS_TTY_INPUT: 'y' }, { timeoutMs: 15_000 });
  assert.equal(again.code, 0);
  assert.ok(again.stdout.includes('已注册'), '幂等提示应出现');
});

test('CLI register TTY 问答（mock 注入）：n → 拒绝写入（退出 2，宿主文件不变）', async () => {
  const { env, patchFile, original } = await makeRegisterHost('cli-register-tty-n');
  const run = await spawnCli(['register', '--write'], { ...env, SWARMOPS_TTY_INPUT: 'n' }, { timeoutMs: 15_000 });
  assert.equal(run.code, 2, 'n 回答应拒绝（退出 2）');
  assert.ok(run.stdout.includes('写入 SwarmOps 条目？(y/n)'), '应输出问答提示');
  assert.ok(run.stdout.includes('已放弃写入'), '应提示放弃');
  assert.equal(readFileSync(patchFile, 'utf8'), original, 'n 回答不得改写宿主文件');
  // 非 y/yes 任意输入同样拒绝（如 q）
  const runQ = await spawnCli(['register', '--write'], { ...env, SWARMOPS_TTY_INPUT: 'q' }, { timeoutMs: 15_000 });
  assert.equal(runQ.code, 2, '非 y/yes 输入应拒绝');
  assert.equal(readFileSync(patchFile, 'utf8'), original, '任意非 y 输入不得改写宿主文件');
});

test('CLI register --force（S2 热升级）：旧版条目原地替换（版本注释/备份/中文锚点/幂等回归）', async () => {
  const { env, patchFile } = await makeRegisterHost('cli-register-force');
  // 手工写入【旧版 0.1.0 部署态】条目（无版本注释）——复刻真实升级路径：
  // 真实宿主当前就是 0.1.0 首装条目，--force 要替换的正是这种无注释形态
  const { writeFileSync } = await import('node:fs');
  const legacyEntry = [
    '# 你的 patch 层（伪造宿主样本）：中文锚点（3.5c TTY 问答）',
    '- insert:',
    '    - id: mcp-memory',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        transport: stdio',
    '        serverName: memory',
    "        command: 'C:\\\\fake\\\\mcp-server-memory.cmd'",
    '        args: []',
    '    - id: mcp-swarmops',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        transport: stdio',
    '        serverName: swarmops',
    '        command: node',
    "        args: [ 'E:\\\\legacy\\\\dist\\\\mcp\\\\server.js' ]",
    '',
  ].join('\n');
  writeFileSync(patchFile, legacyEntry, 'utf8');

  // --force：原地替换（旧版无注释 → 新版带版本注释，内容真实变化）
  const forced = await spawnCli(['register', '--write', '--yes', '--force'], env);
  assert.equal(forced.code, 0, `--force 替换应成功：${forced.stderr}`);
  assert.ok(forced.stdout.includes('需重启 DSH'), '--yes 路径应如实提示升级后需重启宿主加载新 server');
  const afterForce = readFileSync(patchFile, 'utf8');
  assert.ok(/# swarmops v\d+\.\d+\.\d+/.test(afterForce), '替换后条目应带版本注释行');
  assert.ok(!afterForce.includes('E:\\\\legacy'), '旧条目 args 路径应被替换掉');
  assert.ok(afterForce.includes('dist',), '新条目应指向当前 dist 路径');
  assert.ok((afterForce.match(/- id: mcp-swarmops/g) ?? []).length === 1, '替换后条目应恰好一份（不得双份）');
  assert.ok(afterForce.includes('中文锚点（3.5c TTY 问答）'), '替换后中文锚点完好');
  assert.ok(afterForce.includes('- id: mcp-memory'), '既有 memory 条目不得被误伤');
  // 条目仍应在 insert 列表内（memory 之后）
  const swarmIdx2 = afterForce.indexOf('- id: mcp-swarmops');
  const memIdx2 = afterForce.indexOf('- id: mcp-memory');
  assert.ok(swarmIdx2 > memIdx2, '替换后条目位置应保持在 insert 列表尾部');
  // 备份应恰好 1 份且内容=旧版部署态
  const { readdirSync } = await import('node:fs');
  const backups = readdirSync(join(patchFile, '..')).filter((n) => n.includes('swarmops-register'));
  assert.equal(backups.length, 1, '替换应生成一份写前备份');
  assert.equal(readFileSync(join(patchFile, '..', backups[0]), 'utf8'), legacyEntry, '备份应=替换前旧版文件');

  // 幂等回归：不带 --force 再次 --write --yes 不写（3.5b 行为不变）
  const again = await spawnCli(['register', '--write', '--yes'], env);
  assert.equal(again.code, 0);
  assert.ok(again.stdout.includes('已注册'), '幂等提示应出现');
  assert.equal(readFileSync(patchFile, 'utf8'), afterForce, '幂等模式下文件不变');
});

const GUIDE_FAILURE_PRELOAD = pathToFileURL(join(PKG_ROOT, 'test', 'fixtures', 'init-guide-failure.mjs')).href;
function guideFault(root, mode, env) {
  return spawnNode('--import', [GUIDE_FAILURE_PRELOAD, CLI_JS, 'init', dirname(root), '--guide-to-root'], { ...env, SWARMOPS_GUIDE_FIXTURE_TARGET: root, SWARMOPS_GUIDE_FIXTURE_MODE: mode, SWARMOPS_GUIDE_FIXTURE_TRACE: `${root}.trace.json` }, { timeoutMs: 10_000 });
}

test('W3: 已有BOM根文件写前拒绝，原始字节不变', async () => {
  const scratch = makeScratch('guide-bom-refusal');
  const project = join(scratch, 'project');
  const root = join(project, 'AGENTS.md');
  mkdirSync(project, { recursive: true });
  const before = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# 用户原文\n', 'utf8')]);
  writeFileSync(root, before);
  const run = await spawnCli(['init', project, '--guide-to-root'], { SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR });
  assert.equal(run.code, 1, run.stderr);
  assert.match(run.stderr, /BOM/);
  assert.deepEqual(readFileSync(root), before);
});

test('W3: 非法或不完整UTF-8在写前拒绝且原字节保持', async () => {
  for (const [label, bytes] of [['invalid', [0xc3, 0x28]], ['incomplete', [0xe4, 0xb8]]]) {
    const scratch = makeScratch(`guide-utf8-${label}`);
    const root = join(scratch, 'project', 'AGENTS.md');
    mkdirSync(dirname(root), { recursive: true });
    const before = Buffer.concat([Buffer.from('# 用户原文\n', 'utf8'), Buffer.from(bytes)]);
    writeFileSync(root, before);
    const run = await guideFault(root, 'observe-only', { SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR });
    assert.equal(run.code, 1, run.stderr);
    assert.match(run.stderr, /不是完整 UTF-8/);
    assert.deepEqual(readFileSync(root), before);
    const trace = JSON.parse(readFileSync(`${root}.trace.json`, 'utf8'));
    assert.equal(trace.rootOpenAttempts, 0);
    assert.equal(trace.rootWrites, 0);
    assert.equal(trace.truncateCalls, 0);
    assert.equal(trace.fired, false, 'observe-only不替产品拒写');
    assert.equal(trace.liveDescriptors, 0);
  }
});

test('W3: r+打开前实际内容/身份变化会拒绝追加并保留外部现场', async () => {
  for (const mode of ['before-rplus-content', 'before-rplus-identity']) {
    const scratch = makeScratch(`guide-prewrite-${mode}`);
    const root = join(scratch, 'project', 'AGENTS.md');
    mkdirSync(dirname(root), { recursive: true });
    const before = Buffer.from('# 用户原文\n', 'utf8');
    writeFileSync(root, before);
    const run = await guideFault(root, mode, { SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR });
    assert.equal(run.code, 1, run.stderr);
    assert.match(run.stderr, /取得写入句柄后根文件已变化，未追加/);
    assert.equal(readFileSync(root, 'utf8'), 'EXTERNAL_BEFORE_RPLUS\n');
    if (mode === 'before-rplus-identity') assert.deepEqual(readFileSync(`${root}.owned-evidence`), before);
    const trace = JSON.parse(readFileSync(`${root}.trace.json`, 'utf8'));
    assert.equal(trace.fired, true, '必须命中实际文件变化注入');
    assert.equal(trace.rootOpenAttempts, 1);
    assert.equal(trace.rootWrites, 0, '真实产品write入口计数不得伪造');
    assert.equal(trace.truncateCalls, 0);
    assert.equal(trace.liveDescriptors, 0);
    assert.ok(trace.closeAttempts >= 1);
  }
});

test('W3: 已含节只读根文件零r+跳过，无节不可写仍失败且零改动', async () => {
  const env = { SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR };
  for (const hasGuide of [true, false]) {
    const scratch = makeScratch(`guide-readonly-${hasGuide}`);
    const project = join(scratch, 'project');
    const root = join(project, 'AGENTS.md');
    mkdirSync(project, { recursive: true });
    const before = hasGuide ? '# 用户原文\n\n## SwarmOps Agent Guide\n既有内容不改。\n' : '# 用户原文\n';
    writeFileSync(root, before, 'utf8');
    const run = await guideFault(root, 'deny-rplus', env);
    assert.equal(run.code, hasGuide ? 0 : 1, run.stderr);
    assert.match(hasGuide ? run.stdout : run.stderr, hasGuide ? /跳过/ : /EACCES/);
    assert.equal(readFileSync(root, 'utf8'), before);
    const trace = JSON.parse(readFileSync(`${root}.trace.json`, 'utf8'));
    assert.equal(trace.rootOpenAttempts, hasGuide ? 0 : 1);
    assert.equal(trace.liveDescriptors, 0);
    assert.equal(trace.fired, !hasGuide);
  }
});

test('W3: 部分追加及回读失败只撤回本次suffix，随后正常重入', async () => {
  const env = { SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR };
  for (const mode of ['write-partial', 'verify-read', 'verify-content']) {
    const scratch = makeScratch(`guide-restore-${mode}`);
    const project = join(scratch, 'project');
    const root = join(project, 'AGENTS.md');
    mkdirSync(project, { recursive: true });
    const before = Buffer.from('# 用户原始内容\n中文保持完整\n', 'utf8');
    writeFileSync(root, before);
    const run = await guideFault(root, mode, env);
    assert.equal(run.code, 1, run.stderr);
    assert.match(run.stderr, mode === 'verify-content' ? /回读验证失败/ : /GUIDE_PRIMARY/);
    assert.deepEqual(readFileSync(root), before, mode);
    const trace = JSON.parse(readFileSync(`${root}.trace.json`, 'utf8'));
    assert.equal(trace.fired, true);
    assert.equal(trace.truncateCalls, 1);
    assert.equal(trace.liveDescriptors, 0);
    assert.ok(trace.closeAttempts >= 1);
    const retry = await spawnCli(['init', project, '--guide-to-root'], env);
    assert.equal(retry.code, 0, retry.stderr);
    const text = readFileSync(root, 'utf8');
    assert.ok(text.startsWith(before.toString('utf8')));
    assert.equal((text.match(/## SwarmOps Agent Guide/g) ?? []).length, 1);
  }
});

test('W3: 恢复失败或检测到其他写入/身份替换时保留现场与首错', async () => {
  const env = { SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR };
  for (const mode of ['restore-fail', 'concurrent-append', 'path-replaced']) {
    const scratch = makeScratch(`guide-conflict-${mode}`);
    const project = join(scratch, 'project');
    const root = join(project, 'AGENTS.md');
    mkdirSync(project, { recursive: true });
    const before = '# 用户原文\n';
    writeFileSync(root, before, 'utf8');
    const run = await guideFault(root, mode, env);
    assert.equal(run.code, 1, run.stderr);
    assert.match(run.stderr, /GUIDE_PRIMARY/);
    assert.match(run.stderr, /恢复未完成/);
    const trace = JSON.parse(readFileSync(`${root}.trace.json`, 'utf8'));
    assert.equal(trace.fired, true);
    if (mode === 'restore-fail') {
      assert.equal(trace.truncateCalls, 1);
      assert.ok(readFileSync(root, 'utf8').startsWith(before));
      assert.ok(readFileSync(root, 'utf8').includes('## SwarmOps Agent Guide'));
    } else {
      assert.equal(trace.truncateCalls, 0);
      if (mode === 'path-replaced') { assert.equal(readFileSync(root, 'utf8'), 'EXTERNAL_ROOT\n'); assert.ok(readFileSync(`${root}.owned-evidence`, 'utf8').startsWith(before)); } else { assert.ok(readFileSync(root, 'utf8').startsWith(before)); assert.ok(readFileSync(root, 'utf8').endsWith('EXTERNAL_APPEND\n')); }
    }
  }
});

test('W3: 新根创建竞争不覆盖他人，新建后验证失败不自动删除', async () => {
  const env = { SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR };
  for (const mode of ['create-race', 'create-verify']) {
    const scratch = makeScratch(`guide-create-${mode}`);
    const project = join(scratch, 'project');
    const root = join(project, 'AGENTS.md');
    mkdirSync(project, { recursive: true });
    const run = await guideFault(root, mode, env);
    assert.equal(run.code, 1, run.stderr);
    const trace = JSON.parse(readFileSync(`${root}.trace.json`, 'utf8'));
    assert.equal(trace.fired, true);
    if (mode === 'create-race') assert.equal(readFileSync(root, 'utf8'), 'EXTERNAL_ROOT\n');
    else { assert.equal(existsSync(root), true); assert.ok(readFileSync(root, 'utf8').includes('## SwarmOps Agent Guide')); assert.match(run.stderr, /保留现场/); }
  }
});

test('W4: 路径单引号转义/换行拒绝，force保留任意同级序列项及其注释', async () => {
  const path = "E:\\父目录\\O'Brien\\dist\\mcp\\server.js";
  const base = ['- insert:', '    - id: mcp-swarmops', '      config:', '        args: []', '    # sibling comment retained', '    - name: retained-without-id', '      config: {}', '- id: connection', ''].join('\n');
  const code = [
    "import assert from 'node:assert/strict';",
    "const exit = process.exit; process.exit = () => {}; process.argv = ['node', 'register-helpers', '--help'];",
    'try {',
    `const { buildMcpEntryText: build, insertMcpEntryIntoText: insert, replaceMcpEntryInText: replace } = await import(${JSON.stringify(pathToFileURL(CLI_JS).href)});`,
    `const path = ${JSON.stringify(path)};`,
    "const entry = build(path, '0.1.5'); const quoted = path.replace(/'/g, \"''\");",
    "assert.ok(entry.includes(\"args: [ '\" + quoted + \"' ]\"));",
    "for (const nl of ['\\n', '\\r']) assert.throws(() => build(path + nl, '0.1.5'), /换行/);",
    `const sample = ${JSON.stringify(base)};`,
    "const replaced = replace(sample, entry); assert.ok(replaced.text.includes('    - name: retained-without-id')); assert.ok(replaced.text.includes('    # sibling comment retained')); assert.ok(replaced.text.includes('- id: connection'));",
    "assert.equal((replaced.text.match(/- id: mcp-swarmops/g) ?? []).length, 1);",
    "assert.equal(insert('- insert:\\n', entry).mode, 'insert-list');",
    "console.log('REGISTER_HELPERS_OK');",
    '} finally { process.exit = exit; }',
  ].join('\n');
  const run = await spawnNode('--input-type=module', ['-e', code], {}, { timeoutMs: 10_000 });
  assert.equal(run.code, 0, run.stderr);
  assert.ok(run.stdout.includes('REGISTER_HELPERS_OK'));
});

test('W4: 非列表/多insert/多target/目标层次不明均在备份前拒写', async () => {
  const duplicate = '- insert:\n    - id: mcp-swarmops\n      config: {}\n    - id: mcp-swarmops\n      config: {}\n';
  const samples = [
    '- insert: {}\n',
    '- insert:\n    mapping: value\n',
    '- insert:\n    - id: one\n- insert:\n    - id: two\n',
    duplicate,
    '- id: mcp-swarmops\n  config: {}\n',
    '- insert:\n    - id: "mcp-swarmops"\n      config: {}\n',
    '- insert:\n    - id: owner\n      config:\n        - id: mcp-swarmops\n',
    '- { insert: [] }\n',
    '- insert:\n    - "id": mcp-swarmops\n      config: {}\n',
    "- insert:\n    - 'id': 'mcp-swarmops'\n      config: {}\n",
    "- insert:\n    - id: 'mcp-swarmops'\n      config: {}\n",
    '- insert:\n    - name: existing\n      id: mcp-swarmops\n      config: {}\n',
    "- insert:\n    - name: existing\n      id: 'mcp-swarmops'\n      config: {}\n",
    '- insert:\n    - { id: mcp-swarmops, config: {} }\n',
    '- insert:\n    - id: owner\n      config:\n        - "id": mcp-swarmops\n',
    '- insert:\n    - id: owner\n      config:\n        - name: nested\n          id: mcp-swarmops\n',
    '- insert:\n    - id: owner\n      config:\n        - { name: nested, id: mcp-swarmops }\n',
  ];
  for (const [index, text] of samples.entries()) {
    const { env, patchFile } = await makeRegisterHost(`register-reject-${index}`);
    writeFileSync(patchFile, text, 'utf8');
    const before = readFileSync(patchFile);
    for (const force of [false, true]) {
      const run = await spawnCli(['register', '--write', '--yes', ...(force ? ['--force'] : [])], env);
      assert.equal(run.code, 1, run.stderr);
      assert.match(run.stderr, /无法安全定位配置编辑区域/);
      assert.deepEqual(readFileSync(patchFile), before);
      assert.equal(readdirSync(dirname(patchFile)).filter((name) => name.includes('swarmops-register')).length, 0);
    }
  }
});
