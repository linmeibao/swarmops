// OB2.1 / OB2.2 / OB2.3 / OB2.4 / OB2.8 定向测试候选（本批不跑全量，只做单文件定向自测）。
//
// 为什么直接 import `src/core/runtime.ts` 而不是 `dist/`：
//   本批纪律禁止 `npm run build`，而 `dist/` 是上一次构建的产物。若测 `dist/`，
//   测到的是旧代码；若先构建，就违反批次约束。`core/runtime.ts` 刻意只依赖 Node
//   内置模块，因此可以被 Node 的 type-stripping 直接导入（Node ≥ 22.6 的
//   `--experimental-strip-types`，本机 v24.17.0 默认开启）。
//   若运行时没有 type-stripping，本文件整体 skip，并打印原因——不静默假绿。
//
// 覆盖点（逐条对应批次任务）：
//   OB2.1 五级优先级逐级可测；DSH_HOME 改变时 harness/sessions/log/profile 同步改变；
//         审计根**不**跟随宿主（唯一有意例外）。
//   OB2.2 来源可核、冲突并列两个值、错误与未知分开、不泄凭据（DSH_WEB_URL 剥 query）。
//   OB2.3 启动合同：Electron ⇒ execPath + ELECTRON_RUN_AS_NODE=1；普通 Node ⇒ 不带该变量；
//         注册条目不再写裸 node；路径含换行被拒。
//   OB2.4 launcher 载荷含四样（可执行/CLI/环境/命令前缀），空格与中文路径可正确引用。
//   OB2.8 重复注册只读检测；文件不可读与"没有条目"必须分开。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SCRATCH_ROOT = join(REPO_ROOT, 'tmp', 'ob2-scratch');

/** type-stripping 是否可用（不可用则整份 skip，绝不假绿） */
const typeStripping = typeof process.features?.typescript === 'string' && process.features.typescript !== 'false';

/** 动态导入 src 下的 .ts（每次调用都拿同一份模块实例，Node 有缓存） */
async function loadRuntime() {
  const url = pathToFileURL(join(REPO_ROOT, 'src', 'core', 'runtime.ts')).href;
  return await import(url);
}

/** 造一个只属于本用例的临时目录（全部落在仓库 tmp/ 下，不碰系统 Temp） */
function scratch(label) {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  return mkdtempSync(join(SCRATCH_ROOT, `${label}-`));
}

/** 构造一份"干净"的环境快照：只给 APPDATA，屏蔽本机真实 DSH_ 与 SWARMOPS_ 变量 */
function cleanEnv(overrides = {}) {
  return {
    APPDATA: join(SCRATCH_ROOT, 'fake-appdata'),
    ...overrides,
  };
}

test('OB2.1 路径优先级：DSH_HOME 一旦改变，harness/sessions/log/profile 四处同步改变', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext } = await loadRuntime();
  const hostA = join(SCRATCH_ROOT, 'host-a', 'harness');
  const hostB = join(SCRATCH_ROOT, 'host-b', 'harness');

  const a = resolveRuntimeContext({ env: cleanEnv({ DSH_HOME: hostA, DSH_PROFILE: 'web' }) });
  const b = resolveRuntimeContext({ env: cleanEnv({ DSH_HOME: hostB, DSH_PROFILE: 'web' }) });

  // 四处路径都必须跟着 DSH_HOME 走——这正是 OB1 §零 反证的"传了但没用"。
  assert.equal(a.harnessHome.path, hostA);
  assert.equal(a.harnessHome.source, 'env:DSH_HOME');
  assert.equal(a.sessionsRoot.path, join(hostA, 'sessions'));
  assert.equal(a.profileDir.path, join(hostA, 'profiles', 'web'));
  assert.equal(a.harnessLog.path, join(join(SCRATCH_ROOT, 'host-a'), 'logs', 'harness.log'));

  assert.equal(b.harnessHome.path, hostB);
  assert.equal(b.sessionsRoot.path, join(hostB, 'sessions'));
  assert.equal(b.profileDir.path, join(hostB, 'profiles', 'web'));

  // 换宿主后四处**全部**不同，不允许有一处仍指向旧宿主。
  assert.notEqual(a.sessionsRoot.path, b.sessionsRoot.path);
  assert.notEqual(a.profileDir.path, b.profileDir.path);
  assert.notEqual(a.harnessLog.path, b.harnessLog.path);
});

test('OB2.1 优先级 1–5 逐级可测：option > SWARMOPS_* > DSH_* > 推导 > 默认布局', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext } = await loadRuntime();
  const hostHome = join(SCRATCH_ROOT, 'prio', 'harness');

  // 5（最低）：全空 → 默认布局
  const level5 = resolveRuntimeContext({ env: cleanEnv() });
  assert.equal(level5.harnessHome.source, 'default-layout');
  assert.match(level5.harnessHome.path, /dsh-desktop[\\/]harness$/);

  // 4/3：DSH_HOME 优先于默认布局
  const level3 = resolveRuntimeContext({ env: cleanEnv({ DSH_HOME: hostHome }) });
  assert.equal(level3.harnessHome.source, 'env:DSH_HOME');
  assert.equal(level3.harnessHome.path, hostHome);

  // 2：SWARMOPS_* 覆盖优先于 DSH_HOME
  const override = join(SCRATCH_ROOT, 'prio', 'override-harness');
  const level2 = resolveRuntimeContext({ env: cleanEnv({ DSH_HOME: hostHome, SWARMOPS_HARNESS_HOME: override }) });
  assert.equal(level2.harnessHome.source, 'env:SWARMOPS_HARNESS_HOME');
  assert.equal(level2.harnessHome.path, override);

  // 1（最高）：显式选项优先于一切
  const explicit = join(SCRATCH_ROOT, 'prio', 'explicit-harness');
  const level1 = resolveRuntimeContext({
    harnessHome: explicit,
    env: cleanEnv({ DSH_HOME: hostHome, SWARMOPS_HARNESS_HOME: override }),
  });
  assert.equal(level1.harnessHome.source, 'option');
  assert.equal(level1.harnessHome.path, explicit);
});

test('OB2.1 profile 目录解析：DSH_PROFILE_DIR > DSH_PROFILE 推导 > 默认 web', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext } = await loadRuntime();
  const hostHome = join(SCRATCH_ROOT, 'profile', 'harness');

  const byDir = resolveRuntimeContext({
    env: cleanEnv({ DSH_HOME: hostHome, DSH_PROFILE: 'web', DSH_PROFILE_DIR: join(hostHome, 'profiles', 'web') }),
  });
  assert.equal(byDir.profileDir.source, 'env:DSH_PROFILE_DIR');

  const byName = resolveRuntimeContext({ env: cleanEnv({ DSH_HOME: hostHome, DSH_PROFILE: 'staging' }) });
  assert.equal(byName.profileDir.source, 'env:DSH_PROFILE');
  assert.equal(byName.profileDir.path, join(hostHome, 'profiles', 'staging'));

  const byDefault = resolveRuntimeContext({ env: cleanEnv({ DSH_HOME: hostHome }) });
  assert.equal(byDefault.profileDir.path, join(hostHome, 'profiles', 'web'));

  // register 的写入目标必须跟着 profile 走（旧实现硬编码 profiles\web）。
  assert.equal(byName.patchFile.path, join(hostHome, 'profiles', 'staging', 'cordis.patch.yml'));
});

test('OB2.1 审计根不跟随宿主（唯一有意例外，防止后人"顺手统一"）', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext } = await loadRuntime();
  const appData = join(SCRATCH_ROOT, 'audit-appdata');
  const hostHome = join(SCRATCH_ROOT, 'audit-host', 'harness');

  const ctx = resolveRuntimeContext({ env: { APPDATA: appData, DSH_HOME: hostHome } });
  // 审计是 SwarmOps 自己的产物：跟着 %APPDATA% 走，不跟着 DSH_HOME。
  assert.equal(ctx.auditRoot.path, join(appData, 'swarmops', 'audit'));
  assert.equal(ctx.auditRoot.source, 'default-layout');
  assert.notEqual(ctx.auditRoot.path, join(hostHome, 'swarmops', 'audit'));

  // 显式覆盖仍然有效。
  const overridden = resolveRuntimeContext({
    env: { APPDATA: appData, DSH_HOME: hostHome, SWARMOPS_AUDIT_DIR: join(SCRATCH_ROOT, 'audit-override') },
  });
  assert.equal(overridden.auditRoot.source, 'env:SWARMOPS_AUDIT_DIR');
});

test('OB2.2 冲突并列两个值、不静默选边；严格模式升级为 error', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, RUNTIME_STRICT_ENV } = await loadRuntime();
  const dshHome = join(SCRATCH_ROOT, 'conflict', 'harness-a');
  const override = join(SCRATCH_ROOT, 'conflict', 'harness-b');

  const relaxed = resolveRuntimeContext({
    env: cleanEnv({ DSH_HOME: dshHome, SWARMOPS_HARNESS_HOME: override }),
  });
  const conflict = relaxed.conflicts.find((item) => item.code === 'HARNESS_ROOT_CONFLICT');
  assert.ok(conflict, '两个来源不一致时必须产生冲突条目');
  // 两个值都要出现在诊断里（不静默选边）。
  assert.ok(conflict.message.includes(dshHome), '诊断必须列出 DSH_HOME 的值');
  assert.ok(conflict.message.includes(override), '诊断必须列出 SWARMOPS_HARNESS_HOME 的值');
  assert.equal(conflict.severity, 'warning', '默认模式：显性记录但仍可用');

  const strict = resolveRuntimeContext({
    env: cleanEnv({ DSH_HOME: dshHome, SWARMOPS_HARNESS_HOME: override, [RUNTIME_STRICT_ENV]: '1' }),
  });
  assert.equal(strict.strict, true);
  assert.equal(strict.conflicts.find((item) => item.code === 'HARNESS_ROOT_CONFLICT').severity, 'error');
});

test('OB2.2 严格模式启动闸门：有 error 级诊断即拒绝；默认模式不抛（宿主 failOnStartupError 默认 false）', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, assertRuntimeUsable, RuntimeContractError, RUNTIME_STRICT_ENV } = await loadRuntime();
  const missingHome = join(SCRATCH_ROOT, 'missing-home', 'harness');

  // 默认模式：harness 根不存在也只是 error 级诊断，不抛（否则工具静默消失，比报错更难查）。
  const relaxed = resolveRuntimeContext({ env: cleanEnv({ DSH_HOME: missingHome }) });
  assert.ok(relaxed.diagnostics.some((item) => item.code === 'HARNESS_ROOT_MISSING'));
  assert.doesNotThrow(() => assertRuntimeUsable(relaxed));

  // 严格模式：同一份事实直接拒绝启动。
  const strict = resolveRuntimeContext({ env: cleanEnv({ DSH_HOME: missingHome, [RUNTIME_STRICT_ENV]: '1' }) });
  assert.throws(() => assertRuntimeUsable(strict), (error) => {
    assert.ok(error instanceof RuntimeContractError);
    assert.ok(error.codes.includes('HARNESS_ROOT_MISSING'));
    return true;
  });
});

test('OB2.2 诊断不泄凭据：DSH_WEB_URL 剥掉 query/token；非法 URL 整条丢弃', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, redactUrl } = await loadRuntime();

  // 宿主当前形态不带 token，但纪律要求按"可能带"处理。
  assert.equal(redactUrl('http://127.0.0.1:43129/?token=SECRET-abc123'), 'http://127.0.0.1:43129/');
  assert.equal(redactUrl('http://127.0.0.1:43129'), 'http://127.0.0.1:43129/');
  assert.equal(redactUrl('not a url'), null);
  assert.equal(redactUrl(undefined), null);

  const ctx = resolveRuntimeContext({
    env: cleanEnv({
      DSH_HOME: join(SCRATCH_ROOT, 'redact', 'harness'),
      DSH_WEB_URL: 'http://127.0.0.1:43129/?token=SECRET-abc123',
    }),
  });
  assert.equal(ctx.host.webUrl, 'http://127.0.0.1:43129/');
  // 整个上下文投影里不得出现 token 原文。
  const { describeRuntimeContext } = await loadRuntime();
  const text = JSON.stringify(describeRuntimeContext(ctx));
  assert.ok(!text.includes('SECRET-abc123'), '投影不得包含 token 原文');
});

test('OB2.2 错误与未知分开：未注入任何 DSH_* 时不得声称"已验证是同一宿主"', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext } = await loadRuntime();
  const ctx = resolveRuntimeContext({ env: cleanEnv() });
  // host 三个定位值全空 ⇒ 调用方据此报"无法核实"，而不是"错误"。
  assert.equal(ctx.host.dshHome, null);
  assert.equal(ctx.host.profileDir, null);
  assert.equal(ctx.host.profile, null);
  assert.equal(ctx.host.sessionId, null);
  // 来源标签必须能说明"这是默认布局推导"，不能伪装成宿主注入。
  assert.equal(ctx.harnessHome.source, 'default-layout');
  assert.ok(ctx.diagnostics.some((item) => item.code === 'HOST_ROOT_FROM_DEFAULT_LAYOUT'));
});

test('OB2.3 启动合同：Electron 运行时用 execPath + ELECTRON_RUN_AS_NODE=1', { skip: !typeStripping }, async () => {
  const { resolveHostLaunchContract } = await loadRuntime();
  const exe = 'E:\\soft\\DSH Desktop\\DSH Desktop.exe';

  const electron = resolveHostLaunchContract({
    env: { DSH_HOME: 'C:\\h\\harness', DSH_PROFILE: 'web', DSH_PROFILE_DIR: 'C:\\h\\harness\\profiles\\web' },
    launch: { executable: exe, electron: true },
  });
  assert.equal(electron.runtime, 'electron-node');
  assert.equal(electron.executable, exe);
  assert.equal(electron.env.ELECTRON_RUN_AS_NODE, '1');
  // 只传非敏感定位值，不整体转发环境。
  assert.deepEqual(Object.keys(electron.env).sort(), ['DSH_HOME', 'DSH_PROFILE', 'DSH_PROFILE_DIR', 'ELECTRON_RUN_AS_NODE']);
  assert.ok(electron.reason.includes('Electron'));

  const plain = resolveHostLaunchContract({ env: {}, launch: { executable: 'C:\\nodejs\\node.exe', electron: false } });
  assert.equal(plain.runtime, 'node');
  assert.equal(plain.env.ELECTRON_RUN_AS_NODE, undefined, '普通 Node 不该写 ELECTRON_RUN_AS_NODE');
  assert.ok(plain.warnings.length > 0, '普通 Node 必须提示"解释器被钉死为绝对路径"的风险');
});

test('OB2.3 注册条目：不再写裸 node；含 ELECTRON_RUN_AS_NODE 与宿主定位值；换行被拒', { skip: !typeStripping }, async () => {
  const { buildMcpEntryText, resolveHostLaunchContract } = await loadRuntime();
  const launch = resolveHostLaunchContract({
    env: { DSH_HOME: 'C:\\h\\harness' },
    launch: { executable: 'E:\\soft\\DSH Desktop\\DSH Desktop.exe', electron: true },
  });

  const entry = buildMcpEntryText('E:\\pkg\\dist\\mcp\\server.js', '0.1.5', launch);
  assert.ok(entry.includes("- id: mcp-swarmops"));
  assert.ok(!/^\s+command: node$/m.test(entry), '不得再写裸 command: node（干净机器没有 node）');
  assert.match(entry, /command: 'E:\\soft\\DSH Desktop\\DSH Desktop\.exe'/);
  assert.match(entry, /ELECTRON_RUN_AS_NODE: '1'/);
  assert.match(entry, /DSH_HOME: 'C:\\h\\harness'/);
  // 单引号内的 Windows 反斜杠原样保留（YAML 单引号不做转义）。
  assert.ok(entry.includes("args: [ 'E:\\pkg\\dist\\mcp\\server.js' ]"));

  // 路径含换行必须拒绝——否则能把任意 YAML 注进宿主配置。
  assert.throws(() => buildMcpEntryText('bad\npath.js', '0.1.5', launch), /不能含换行/);

  // 单引号转义：路径里带 ' 时必须写成 ''。
  const quoted = buildMcpEntryText("E:\\O'Brien\\server.js", '0.1.5', launch);
  assert.ok(quoted.includes("E:\\O''Brien\\server.js"));
});

test('OB2.4 launcher：明确 PowerShell 7.3+，字面量引用与结构化 argv（仅候选，不执行命令）', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, buildLauncherPayload, quoteArgForShell } = await loadRuntime();
  const exe = "E:\\O'Brien $host\\DSH Desktop.exe";
  const cli = 'E:\\共享 目录\\$(not-code)\\cli.js';
  const ctx = resolveRuntimeContext({
    env: { APPDATA: join(SCRATCH_ROOT, 'launcher', 'appdata'), DSH_HOME: join(SCRATCH_ROOT, 'launcher', 'harness') },
    launch: { executable: exe, electron: true },
  });
  // 故意含单双引号、$、子表达式、分号、换行与反引号；只断言命令文本，不启动 shell。
  ctx.launch.env.DSH_PROFILE = 'a\'b" $env:PATH $(Write-Output bad);`\n中文';
  const payload = buildLauncherPayload(ctx, cli, '0.1.5', 'powershell');
  const ps = (value) => quoteArgForShell(value, 'powershell');
  assert.equal(payload.schema, 'swarmops.launcher/1');
  assert.equal(payload.shell, 'powershell');
  assert.match(payload.shellRequirement, /7\.3/);
  assert.equal(payload.executable, exe);
  assert.equal(payload.env.ELECTRON_RUN_AS_NODE, '1');
  assert.deepEqual(payload.argv, [cli, 'watch']);
  assert.ok(payload.watchPrefix.includes("$PSVersionTable.PSVersion -lt [version]'7.3'"));
  assert.ok(payload.watchPrefix.includes("$PSNativeCommandArgumentPassing = 'Standard';"));
  assert.ok(payload.watchPrefix.includes(`$env:DSH_PROFILE = ${ps(ctx.launch.env.DSH_PROFILE)};`));
  assert.ok(payload.watchPrefix.includes(`& ${ps(exe)} @args | Out-Host }`), 'native 进程必须经管道等待完整输出');
  assert.ok(payload.watchPrefix.endsWith(`${ps(cli)} 'watch'`));
  assert.equal(payload.watchSuffix, '; exit $LASTEXITCODE', '正式后台命令必须保留 native 退出码');
  assert.ok(payload.watchPrefix.includes('$PSNativeCommandUseErrorActionPreference = $false;'));
  assert.equal(ps(''), "''", '空串不能丢失 argv 边界');
  assert.equal(ps("O'Brien"), "'O''Brien'");
  assert.equal(ps('a"b'), "'a\"b'", 'PS 单引号内双引号原样，不用反斜杠转义');
  assert.equal(ps('$x $(Get-Date);`'), "'$x $(Get-Date);`'");
  assert.equal(ps('C:\\with space\\'), "'C:\\with space\\'");
  assert.throws(() => ps('bad\0arg'), /NUL/);
  ctx.launch.env['BAD;KEY'] = 'x';
  assert.throws(() => buildLauncherPayload(ctx, cli, '0.1.5', 'powershell'), /环境键非法/);
});

test('SO-03 PowerShell launcher waits for native stdout and propagates the exact exit code', { skip: !typeStripping }, async (t) => {
  const pwsh = process.env.SWARMOPS_TEST_PWSH ?? 'E:\\soft\\PowerShell\\pwsh.exe';
  if (!existsSync(pwsh)) { t.skip('PowerShell 7.3+ executable is unavailable; no live wait claim'); return; }
  const { resolveRuntimeContext, buildLauncherPayload, quoteArgForShell } = await loadRuntime();
  const ctx = resolveRuntimeContext({ env: cleanEnv(), launch: { executable: pwsh, electron: false } });
  const script = join(scratch('relay-wait'), 'delayed-exit.ps1');
  writeFileSync(script, "[Console]::WriteLine('RELAY_BEGIN fixture'); Start-Sleep -Milliseconds 350; [Console]::WriteLine('RELAY_END fixture'); exit 7\n", 'utf8');
  const launcher = buildLauncherPayload(ctx, script, '0.2.0', 'powershell');
  const args = ['--fixture', 'quote with spaces'];
  const command = [launcher.watchPrefix, ...args.map(value => quoteArgForShell(value, 'powershell'))].join(' ') + launcher.watchSuffix;
  const started = Date.now();
  const run = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000, windowsHide: true,
  });
  const elapsed = Date.now() - started;
  assert.equal(run.error, undefined, run.error?.message);
  assert.equal(run.signal, null);
  assert.equal(run.status, 7, `launcher must preserve native exit 7; stderr=${run.stderr}`);
  assert.match(run.stdout, /RELAY_BEGIN fixture/u);
  assert.match(run.stdout, /RELAY_END fixture/u);
  assert.ok(elapsed >= 300, `launcher returned before native child finished (${elapsed}ms)`);
});

test('OB2.4 非 Windows launcher 明确 POSIX sh，不混入 PowerShell 赋值或调用运算符', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, buildLauncherPayload, quoteArgForShell } = await loadRuntime();
  const ctx = resolveRuntimeContext({ env: {}, launch: { executable: '/opt/DSH Desktop/dsh', electron: true } });
  ctx.launch.env.DSH_PROFILE = "O'Brien $x $(not-code)";
  const cli = '/opt/共享 目录/cli.js';
  const payload = buildLauncherPayload(ctx, cli, '0.1.5', 'posix-sh');
  assert.equal(payload.shell, 'posix-sh');
  assert.equal(payload.watchSuffix, '', 'POSIX 原生命令自然保留退出码，不混入 PowerShell 结尾');
  assert.deepEqual(payload.argv, [cli, 'watch']);
  assert.match(payload.watchPrefix, /^env /);
  assert.ok(payload.watchPrefix.includes(quoteArgForShell(`DSH_PROFILE=${ctx.launch.env.DSH_PROFILE}`, 'posix-sh')));
  assert.equal(quoteArgForShell("O'Brien", 'posix-sh'), "'O'\"'\"'Brien'");
  assert.ok(!payload.watchPrefix.includes('$env:'));
  assert.ok(!payload.watchPrefix.includes('$PSNativeCommandArgumentPassing'));
  const automatic = buildLauncherPayload(ctx, cli, '0.1.5');
  assert.equal(automatic.shell, process.platform === 'win32' ? 'powershell' : 'posix-sh');
});

test('OB2.4 CLI 消费载荷的 shell 与 argv，不在消费侧猜 PowerShell', () => {
  const cli = readFileSync(join(REPO_ROOT, 'src', 'cli.ts'), 'utf8');
  assert.ok(cli.includes('quoteArgForShell(value, launcher.shell)'));
  assert.ok(cli.includes('const argv = [...launcher.argv, ...watchArgs]'));
  assert.ok(cli.includes('+ launcher.watchSuffix'), '完整命令不得漏掉退出码结尾');
  assert.ok(cli.includes('{ ...launcher, argv, command }'));
  assert.ok(cli.includes('目标 shell：${launcher.shellRequirement}'));
  assert.ok(cli.includes("launcher.shell === 'powershell'"));
});

test('OB2.8 重复注册检测：只读；"没有条目"与"无法核实"必须分开', { skip: !typeStripping }, async () => {
  const { detectLegacyRegistration } = await loadRuntime();
  const dir = scratch('register-detect');

  // 1) 文件不存在 ⇒ 不可读（不是"没有条目"）
  const missing = detectLegacyRegistration(join(dir, 'nope.yml'));
  assert.equal(missing.readable, false);
  assert.equal(missing.present, false);
  assert.match(missing.unreadableReason, /ENOENT/);

  // 2) 存在但无条目
  const clean = join(dir, 'clean.yml');
  writeFileSync(clean, '- insert:\n    - id: other\n      config: {}\n', 'utf8');
  const cleanFinding = detectLegacyRegistration(clean);
  assert.equal(cleanFinding.readable, true);
  assert.equal(cleanFinding.present, false);

  // 3) 有手写条目（带引号/注释变体也要认）
  const legacy = join(dir, 'legacy.yml');
  writeFileSync(legacy, [
    '- insert:',
    '    - id: mcp-swarmops',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config: {}',
    '- id: other',
    "  - id: 'mcp-swarmops'",
    '',
  ].join('\n'), 'utf8');
  const legacyFinding = detectLegacyRegistration(legacy);
  assert.equal(legacyFinding.present, true);
  assert.deepEqual(legacyFinding.lines, [2, 6]);
  // 只读：文件内容必须原样保留（OB2.8：不自动删旧注册/用户配置）。
  assert.equal(readFileSync(legacy, 'utf8').includes('- id: mcp-swarmops'), true);

  rmSync(dir, { recursive: true, force: true });
});

test('OB2.2 冲突检测覆盖 profile 越界与 profile 名不一致（只记录，不擅改路径）', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext } = await loadRuntime();
  const harness = join(SCRATCH_ROOT, 'outside', 'harness');
  const elsewhere = join(SCRATCH_ROOT, 'outside', 'other-profile');

  const ctx = resolveRuntimeContext({
    env: cleanEnv({ DSH_HOME: harness, DSH_PROFILE: 'web', DSH_PROFILE_DIR: elsewhere }),
  });
  assert.ok(ctx.conflicts.some((item) => item.code === 'PROFILE_OUTSIDE_HARNESS'));
  assert.ok(ctx.conflicts.some((item) => item.code === 'PROFILE_NAME_MISMATCH'));
  // 冲突不改变实际路径——仍按来源给出的值使用。
  assert.equal(ctx.profileDir.path, elsewhere);
});
