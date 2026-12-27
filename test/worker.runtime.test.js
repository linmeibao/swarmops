// Worker Node contract: source TS only; no build, PATH interpreter or package install.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const scratchRoot = join(repo, 'tmp', 'worker-runtime');
const typeStripping = typeof process.features?.typescript === 'string' && process.features.typescript !== 'false';
const source = () => import(new URL('../src/core/runtime.ts', import.meta.url));

function scratch(label) {
  mkdirSync(scratchRoot, { recursive: true });
  // Keep fixtures on E: with the repo; do not delete shared/unrelated fixtures.
  return mkdtempSync(join(scratchRoot, `${label}-`));
}

function nativeEnv(payload) {
  // A test's existing host env is not part of the serialized public contract.
  return { ...process.env, ...payload.env };
}

test('worker runtime reports process provenance, not PATH or a watcher CLI', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, buildWorkerRuntimePayload } = await source();
  const ctx = resolveRuntimeContext({ env: {} });
  const payload = buildWorkerRuntimePayload(ctx);
  assert.equal(payload.schema, 'swarmops.worker-runtime/1');
  assert.equal(payload.executable, process.execPath);
  assert.deepEqual(payload.source, { executable: 'process.execPath', runtime: 'process.versions.electron' });
  assert.equal(payload.runtime, process.versions.electron === undefined ? 'node' : 'electron-node');
  assert.deepEqual(payload.argvPrefix, []);
  assert.equal(payload.shell, process.platform === 'win32' ? 'powershell' : 'posix-sh');
  assert.ok(!Object.hasOwn(payload, 'cliJs'));
  assert.ok(!Object.hasOwn(payload, 'watchPrefix'));
  assert.ok(payload.warnings.some(value => value.includes('第三方包可达')));
  assert.ok(payload.warnings.some(value => value.includes('不是机械禁止')));
  assert.ok(payload.example.command.includes('node:fs'));
  assert.ok(payload.example.command.includes('node:path'));
  assert.ok(payload.example.command.includes('new Date()'));
});

test('worker runtime whitelists locator env even when ctx is mutated, without credentials', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, buildWorkerRuntimePayload } = await source();
  const ctx = resolveRuntimeContext({ env: {
    DSH_HOME: 'E:\\host data', DSH_PROFILE: 'web', DSH_PROFILE_DIR: 'E:\\host data\\profiles\\web',
    DSH_TOKEN: 'fake-secret-a', DSH_WEB_URL: 'http://127.0.0.1/?token=fake-secret-b',
  }, launch: { executable: 'E:\\DSH Desktop\\DSH Desktop.exe', electron: true } });
  Object.assign(ctx.launch.env, {
    DSH_TOKEN: 'fake-secret-c', DSH_SESSION_ID: 'not-a-locator', NODE_OPTIONS: '--require malicious',
    PATH: 'must-not-be-forwarded', 'BAD;KEY': 'fake-secret-d', ELECTRON_RUN_AS_NODE: '0',
  });
  const payload = buildWorkerRuntimePayload(ctx, 'powershell');
  assert.deepEqual(payload.env, {
    ELECTRON_RUN_AS_NODE: '1', DSH_HOME: 'E:\\host data', DSH_PROFILE: 'web', DSH_PROFILE_DIR: 'E:\\host data\\profiles\\web',
  });
  assert.deepEqual(payload.source, { executable: 'option:launch.executable', runtime: 'option:launch.electron' });
  assert.ok(!JSON.stringify(payload).includes('fake-secret'));
  assert.ok(!JSON.stringify(payload).includes('malicious'));
  payload.env.DSH_PROFILE = 'changed';
  assert.equal(ctx.launch.env.DSH_PROFILE, 'web', 'public env must be a fresh projection');

  delete ctx.launch.source;
  assert.deepEqual(buildWorkerRuntimePayload(ctx).source, {
    executable: 'runtimeContext.launch', runtime: 'runtimeContext.launch',
  }, 'handwritten contracts must not pretend to be process observations');
});

test('worker runtime never overwrites a new worker identity with the MCP startup session ID', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, buildWorkerRuntimePayload, buildLauncherPayload, buildWorkerRuntimeCommand } = await source();
  const startupId = 'mcp-startup-session-not-the-worker';
  const ctx = resolveRuntimeContext({
    env: { DSH_SESSION_ID: startupId, DSH_HOME: 'E:\\host data', DSH_PROFILE: 'web' },
    launch: { executable: 'E:\\DSH Desktop\\DSH Desktop.exe', electron: true },
  });
  assert.equal(ctx.host.sessionId, startupId, 'startup anchor is preserved as host evidence, not a worker env override');
  // Also cover old/manually assembled launcher contracts that still carry the dynamic anchor.
  ctx.launch.env.DSH_SESSION_ID = startupId;
  const originalEnv = { ...ctx.launch.env };
  for (const shell of ['powershell', 'posix-sh']) {
    const payload = buildWorkerRuntimePayload(ctx, shell);
    assert.ok(!Object.hasOwn(payload.env, 'DSH_SESSION_ID'));
    for (const text of [payload.commandPrefix, payload.example.command, buildWorkerRuntimeCommand(payload, ['--version'])]) {
      assert.ok(!text.includes('DSH_SESSION_ID'));
      assert.ok(!text.includes(startupId));
    }
    assert.equal(payload.env.DSH_HOME, 'E:\\host data');
    assert.equal(payload.env.DSH_PROFILE, 'web');
    const launcher = buildLauncherPayload(ctx, 'E:\\package\\cli.js', 'fixture', shell);
    assert.equal(launcher.env.DSH_SESSION_ID, startupId, 'worker-only filtering must not rewrite the watcher contract');
    assert.ok(launcher.watchPrefix.includes(startupId));
  }
  assert.deepEqual(ctx.launch.env, originalEnv, 'worker projection must not mutate shared runtime context');
});

test('worker PowerShell quotes spaced Windows paths and arbitrary JS literally, retaining native wait and exit', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, buildWorkerRuntimePayload, buildWorkerRuntimeCommand, quoteArgForShell } = await source();
  const exe = "E:\\O'Brien $host\\DSH Desktop.exe";
  const ctx = resolveRuntimeContext({ env: { DSH_PROFILE: 'a\'b" $x $(bad);`\n中文' }, launch: { executable: exe, electron: true } });
  const payload = buildWorkerRuntimePayload(ctx, 'powershell');
  const argv = ['--eval', 'console.log("quote \' $x $(bad);`")', '', 'E:\\空 格\\ends\\'];
  const command = buildWorkerRuntimeCommand(payload, argv);
  assert.ok(command.includes(`& ${quoteArgForShell(exe, 'powershell')} @args | Out-Host }`));
  assert.ok(command.includes("$PSNativeCommandArgumentPassing = 'Standard';"));
  assert.ok(command.includes('$PSNativeCommandUseErrorActionPreference = $false;'));
  assert.ok(command.endsWith(argv.map(arg => quoteArgForShell(arg, 'powershell')).join(' ') + '; exit $LASTEXITCODE'));
  assert.equal(payload.commandSuffix, '; exit $LASTEXITCODE');
  assert.match(payload.shellRequirement, /7\.3/);
  assert.throws(() => buildWorkerRuntimeCommand(payload, ['bad\0arg']), /NUL/);
});

test('worker POSIX quotes spaced Mac app paths, apostrophes and literal substitutions', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, buildWorkerRuntimePayload, buildWorkerRuntimeCommand, quoteArgForShell } = await source();
  const exe = "/Applications/O'Brien DSH.app/Contents/MacOS/DSH Desktop";
  const ctx = resolveRuntimeContext({ env: { DSH_HOME: '/Users/me/Library/Application Support/DSH', DSH_PROFILE: "O'Brien $(bad)" }, launch: { executable: exe, electron: true } });
  const payload = buildWorkerRuntimePayload(ctx, 'posix-sh');
  assert.ok(payload.commandPrefix.startsWith('env '));
  assert.ok(payload.commandPrefix.endsWith(quoteArgForShell(exe, 'posix-sh')));
  assert.ok(payload.commandPrefix.includes(quoteArgForShell('ELECTRON_RUN_AS_NODE=1', 'posix-sh')));
  assert.ok(payload.commandPrefix.includes(quoteArgForShell(`DSH_PROFILE=${ctx.launch.env.DSH_PROFILE}`, 'posix-sh')));
  assert.ok(!payload.commandPrefix.includes('$env:'));
  assert.equal(payload.commandSuffix, '');
  assert.equal(buildWorkerRuntimeCommand(payload, ['--eval', '$x; `bad`']), `${payload.commandPrefix} '--eval' '$x; \`bad\`'`);
});

test('worker rejects PATH commands and NUL executable/env values', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, buildWorkerRuntimePayload } = await source();
  for (const executable of ['node', 'python3', './node', 'node.cmd', '']) {
    const ctx = resolveRuntimeContext({ env: {}, launch: { executable, electron: false } });
    assert.throws(() => buildWorkerRuntimePayload(ctx), /绝对路径/);
  }
  const ctx = resolveRuntimeContext({ env: {}, launch: { executable: '/absolute/bad\0node', electron: false } });
  assert.throws(() => buildWorkerRuntimePayload(ctx), /NUL/);
  ctx.launch.executable = process.execPath;
  ctx.launch.env.DSH_HOME = 'bad\0env';
  assert.throws(() => buildWorkerRuntimePayload(ctx), /NUL/);
});

test('worker structured spec actually executes standard libraries and a spaced script without PATH node', { skip: !typeStripping }, async () => {
  const { resolveRuntimeContext, buildWorkerRuntimePayload } = await source();
  const payload = buildWorkerRuntimePayload(resolveRuntimeContext({ env: {} }));
  const dir = scratch('space 中文');
  const file = join(dir, 'worker script.cjs');
  const output = join(dir, 'result.json');
  writeFileSync(file, "const fs = require('node:fs'); const path = require('node:path'); fs.writeFileSync(process.argv[2], JSON.stringify({ base: path.basename(__filename), at: new Date().toISOString(), args: process.argv.slice(3) }));", 'utf8');
  const args = ['', 'a"b', "O'Brien", '$x $(bad);`', 'tail\\'];
  const env = nativeEnv(payload);
  env.PATH = '';
  const run = spawnSync(payload.executable, [...payload.argvPrefix, file, output, ...args], {
    cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 10_000,
  });
  assert.equal(run.error, undefined, run.error?.message);
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(result.base, 'worker script.cjs');
  assert.ok(Number.isFinite(Date.parse(result.at)));
  assert.deepEqual(result.args, args);
  const example = spawnSync(payload.executable, [...payload.argvPrefix, ...payload.example.argv], {
    cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 10_000,
  });
  assert.equal(example.error, undefined, example.error?.message);
  assert.equal(example.status, 0, example.stderr);
  assert.ok(JSON.parse(example.stdout).entries >= 2);
});

test('worker full PowerShell command runs eval with exact argv and propagates native exit 7', { skip: !typeStripping || process.platform !== 'win32' }, async (t) => {
  const pwsh = process.env.SWARMOPS_TEST_PWSH ?? 'E:\\soft\\PowerShell\\pwsh.exe';
  if (!existsSync(pwsh)) { t.skip('PowerShell 7.3+ unavailable; no live shell claim'); return; }
  const { resolveRuntimeContext, buildWorkerRuntimePayload, buildWorkerRuntimeCommand } = await source();
  const payload = buildWorkerRuntimePayload(resolveRuntimeContext({ env: {} }), 'powershell');
  const dir = scratch('shell space');
  const output = join(dir, 'argv.json');
  const args = ['', 'a"b', "O'Brien", '$x $(bad);`', 'tail\\'];
  const code = "const fs = require('node:fs'); const path = require('node:path'); fs.writeFileSync(process.argv[1], JSON.stringify({base: path.basename(process.argv[1]), at: new Date().toISOString(), args: process.argv.slice(2)})); console.log('WORKER_STDOUT_READY'); process.exit(7);";
  const command = buildWorkerRuntimeCommand(payload, ['--input-type=commonjs', '--eval', code, '--', output, ...args]);
  const run = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    cwd: dir, env: nativeEnv(payload), encoding: 'utf8', windowsHide: true, timeout: 10_000,
  });
  assert.equal(run.error, undefined, run.error?.message);
  assert.equal(run.status, 7, run.stderr);
  assert.match(run.stdout, /WORKER_STDOUT_READY/);
  const result = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(result.base, 'argv.json');
  assert.ok(Number.isFinite(Date.parse(result.at)));
  assert.deepEqual(result.args, args);
  const example = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', payload.example.command], {
    cwd: dir, env: nativeEnv(payload), encoding: 'utf8', windowsHide: true, timeout: 10_000,
  });
  assert.equal(example.error, undefined, example.error?.message);
  assert.equal(example.status, 0, example.stderr);
  const sample = JSON.parse(example.stdout);
  assert.equal(sample.cwd, dir);
  assert.ok(sample.entries >= 1);
  assert.ok(Number.isFinite(Date.parse(sample.at)));
});

test('worker full POSIX command executes eval on a real POSIX host', { skip: !typeStripping || process.platform === 'win32' }, async () => {
  const { resolveRuntimeContext, buildWorkerRuntimePayload, buildWorkerRuntimeCommand } = await source();
  const payload = buildWorkerRuntimePayload(resolveRuntimeContext({ env: {} }), 'posix-sh');
  const code = "const fs = require('node:fs'); const path = require('node:path'); console.log(JSON.stringify({cwd: path.resolve('.'), entries: fs.readdirSync('.').length, at: new Date().toISOString(), args: process.argv.slice(1)})); process.exit(7);";
  const args = ['', 'a"b', "O'Brien", '$x $(bad);`', 'tail\\'];
  const run = spawnSync('/bin/sh', ['-c', buildWorkerRuntimeCommand(payload, ['--input-type=commonjs', '--eval', code, '--', ...args])], {
    cwd: repo, env: nativeEnv(payload), encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(run.error, undefined, run.error?.message);
  assert.equal(run.status, 7, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).args, args);
});
