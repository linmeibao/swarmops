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
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { MockDshServer, writeSyntheticV4Log, makeScratch, spawnCli, PKG_ROOT } from './helpers.mjs';

const FAKE_TEMPLATES_DIR = join(PKG_ROOT, 'test', 'fixtures', 'templates');

test('CLI init：假模板填充 + 未知占位符保留 + 幂等 + 无模板回退内置', async () => {
  const scratch = makeScratch('cli-init');
  const env = { ...process.env, SWARMOPS_TEMPLATES_DIR: FAKE_TEMPLATES_DIR };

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
  assert.ok(second.stdout.includes('不覆盖'), '幂等提示应出现');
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
});

test('CLI status：--cwd 过滤（mock DSH web；默认 cwd 零命中提示）', async () => {
  const scratch = makeScratch('cli-status');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  const cwdB = join(scratch, 'projB');
  await mock.start(cwdA, cwdB);
  try {
    const env = {
      ...process.env,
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
  } finally {
    await mock.stop();
  }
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
    '      - 100.105.146.72',
    '',
  ].join('\n');
  writeFileSync(patchFile, original, 'utf8');
  const env = { ...process.env, APPDATA: appData };

  // 默认输出：片段+五步指引，零写入
  const dry = await spawnCli(['register'], env);
  assert.equal(dry.code, 0);
  assert.ok(dry.stdout.includes('- id: mcp-swarmops'), '片段应输出条目');
  assert.ok(dry.stdout.includes('cordis.patch.yml'), '应给出宿主路径');
  assert.ok(dry.stdout.includes('新机器五步'), '五步指引应输出');
  assert.ok(dry.stdout.includes('node '), '启动形态应说明 node <dist>/mcp/server.js');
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
  const run = await spawnCli(['init', proj], { ...process.env, SWARMOPS_TEMPLATES_DIR: join(PKG_ROOT, 'templates') });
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
  const handoff = readFileSync(join(agents, 'HANDOFF.md'), 'utf8');
  assert.ok(handoff.includes('{{BATCH_ID}}'), 'HANDOFF 批次占位符应保留（逐批手填）');
  assert.ok(handoff.includes(proj.split('\\').pop()) || handoff.includes('proj-real'), 'HANDOFF 项目名应填充');

  // 根已有 AGENTS.md 的项目 → AGENT_GUIDE 落独立片段（init 不改用户根文件）
  const proj2 = join(scratch, 'proj-with-agents');
  mkdirSync(proj2, { recursive: true });
  writeFileSync(join(proj2, 'AGENTS.md'), '# 项目根既有 AGENTS.md（用户资产，init 不得改动）\n', 'utf8');
  const run2 = await spawnCli(['init', proj2], { ...process.env, SWARMOPS_TEMPLATES_DIR: join(PKG_ROOT, 'templates') });
  assert.equal(run2.code, 0);
  assert.equal(existsSync(join(proj2, '.agents', 'AGENT_GUIDE.md')), true, '根有 AGENTS.md 时应落独立片段');
  assert.equal(existsSync(join(proj2, '.agents', 'AGENTS.md')), false, '根已有 AGENTS.md 时不得另建覆盖形态');
  assert.equal(readFileSync(join(proj2, 'AGENTS.md'), 'utf8'), '# 项目根既有 AGENTS.md（用户资产，init 不得改动）\n', '用户根 AGENTS.md 不得被改动');
});

test('CLI register --write：非交互且未确认时拒绝（退出 2，不写宿主）', async () => {
  const scratch = makeScratch('cli-register-gate');
  const appData = join(scratch, 'appdata');
  const profilesDir = join(appData, 'dsh-desktop', 'harness', 'profiles', 'web');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(profilesDir, { recursive: true });
  const patchFile = join(profilesDir, 'cordis.patch.yml');
  writeFileSync(patchFile, '# 伪造宿主（空 patch 层）\n', 'utf8');
  const env = { ...process.env, APPDATA: appData };

  const refused = await spawnCli(['register', '--write'], env, { timeoutMs: 15_000 });
  assert.equal(refused.code, 2, '非交互未确认必须拒绝');
  assert.ok(refused.stderr.includes('--yes'), '应提示确认路径');
  assert.equal(readFileSync(patchFile, 'utf8'), '# 伪造宿主（空 patch 层）\n', '未确认不得写入');
});
