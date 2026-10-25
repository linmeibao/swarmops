// PUBB2: authored static candidate, NOT RUN. Requires an explicitly authorized fresh build.
// This file does not import helpers.mjs (its scratch naming/dependencies are broader than this batch).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PRELOAD = pathToFileURL(join(ROOT, 'test', 'fixtures', 'register-write-failure.mjs')).href;
const DIST = join(ROOT, 'dist');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const supported = process.platform === 'win32' && /^E:\\/i.test(ROOT);
const DEFAULT = '# 中文😀�（literal U+FFFD）\n- id: other\n  value: keep\n';
const PRIMARY = 'REGISTER_PRIMARY';
const SECONDARY = 'REGISTER_RECOVERY_SECONDARY';
const CLOSE = 'REGISTER_CLOSE_SECONDARY';
const buf = (s) => Buffer.isBuffer(s) ? Buffer.from(s) : Buffer.from(s, 'utf8');

/**
 * OB2.3 方案 A：注册条目的期望形态。
 *
 * 条目里的解释器**不再是裸 `node`**，而是写死当前运行时的绝对路径；Electron 宿主
 * （本机 `node` 经 `.desktop-bin\node.cmd` 命中 `DSH Desktop.exe`）另带
 * `ELECTRON_RUN_AS_NODE: '1'`，因为缺它 Electron 会走单实例逻辑静默 exit 0。
 *
 * 期望值独立推导：子进程是用 `spawn(process.execPath, …)` 起的，所以"该写哪个解释器"
 * 由测试自己知道（`process.execPath`），不需要问实现。
 * `run()` 会删掉所有 `DSH_*`，因此条目里不应出现 DSH_ 定位项。
 */
const ENTRY_EXEC = process.execPath;
const ENTRY_IS_ELECTRON = process.versions.electron !== undefined;
const yamlQuote = (s) => `'${s.replace(/'/g, "''")}'`;
function entry(h, eol = '\n') {
  const lines = [
    `    # swarmops v${VERSION}（此条由 swarmops register 维护；升级后重启 DSH 以加载新 MCP server）`,
    '    - id: mcp-swarmops',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:', '        transport: stdio', '        serverName: swarmops',
    `        command: ${yamlQuote(ENTRY_EXEC)}`, `        args: [ ${yamlQuote(h.server)} ]`,
  ];
  if (ENTRY_IS_ELECTRON) lines.push('        env:', "          ELECTRON_RUN_AS_NODE: '1'");
  return lines.join(eol);
}
function defaultPending(h) {
  return buf('# 中文😀�（literal U+FFFD）\n- insert:\n' + entry(h) + '\n- id: other\n  value: keep\n');
}
function checkBuild() {
  const cli = join(DIST, 'cli.js');
  assert.ok(existsSync(cli), '验收前先获准统一构建；不可拿缺失/旧dist验证新TS');
  assert.ok(statSync(cli).mtimeMs >= statSync(join(ROOT, 'src', 'cli.ts')).mtimeMs,
    'dist/cli.js比当前src/cli.ts旧：必须先获准构建，不降级旧产物冒充候选');
  assert.match(readFileSync(cli, 'utf8'), /fullWriteCompleted/,
    '构建必须含B1 register状态机；时间戳只是粗门，不证明全部依赖新鲜度');
}
function inventory(h) {
  // Never clean automatically, including on setup/assertion failure. Later deletion needs main-window approval.
  assert.equal(dirname(h.root), join(ROOT, 'tmp'));
  assert.match(h.root.split(sep).at(-1), /^pubB2-register-[A-Za-z0-9_-]+$/);
  assert.equal(lstatSync(h.root).isSymbolicLink(), false);
  assert.equal(realpathSync(h.root), h.realRoot);
  assert.equal(readFileSync(join(h.root, '.pubB2-owned'), 'utf8'), h.owner);
  const items = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name); const s = lstatSync(path);
      items.push({ path, bytes: s.size, kind: s.isSymbolicLink() ? 'symlink' : s.isDirectory() ? 'directory' : 'file' });
      if (s.isDirectory() && !s.isSymbolicLink()) walk(path);
    }
  };
  walk(h.root);
  const path = join(h.root, 'retained-inventory.json');
  writeFileSync(path, JSON.stringify({ owner: h.owner, root: h.root, items,
    note: 'Retained, not approved for deletion; inventory excludes its own size.' }, null, 2), { flag: 'wx' });
  return path;
}
function host(t, original = DEFAULT, options = {}) {
  checkBuild();
  assert.equal(realpathSync(ROOT), ROOT, '不允许祖先junction/symlink把scratch重定向到别处');
  const parent = join(ROOT, 'tmp'); mkdirSync(parent, { recursive: true });
  assert.equal(realpathSync(parent), parent, 'scratch父目录必须是当前E盘仓库内真实目录');
  const root = mkdtempSync(join(parent, 'pubB2-register-'));
  const h = { root, realRoot: realpathSync(root), owner: randomUUID(), original: buf(original) };
  writeFileSync(join(root, '.pubB2-owned'), h.owner, { flag: 'wx' });
  t.diagnostic(`PUBB2 retained scratch: ${root} (owner=${h.owner})`);
  t.after(() => { t.diagnostic(`PUBB2 retained inventory: ${inventory(h)}`); }); // even failed setup stays locatable
  h.appdata = join(root, 'appdata');
  h.target = join(h.appdata, 'dsh-desktop', 'harness', 'profiles', 'web', 'cordis.patch.yml');
  h.pkg = join(root, "O'Brien-package");
  h.cli = join(h.pkg, 'dist', 'cli.js');
  h.server = join(h.pkg, 'dist', 'mcp', 'server.js');
  mkdirSync(dirname(h.target), { recursive: true });
  mkdirSync(h.pkg, { recursive: true });
  if (!options.missingTarget) writeFileSync(h.target, h.original, { flag: 'wx' });
  cpSync(join(ROOT, 'package.json'), join(h.pkg, 'package.json'), { errorOnExist: true, force: false });
  // Missing-server case excludes only this copied file. Real dist is never renamed/deleted/edited.
  cpSync(DIST, join(h.pkg, 'dist'), { recursive: true, errorOnExist: true, force: false,
    filter: (source) => !(options.missingServer && resolve(source) === join(DIST, 'mcp', 'server.js')) });
  for (const name of ['audit', 'temp', 'home', 'profiles', 'templates']) mkdirSync(join(root, name));
  h.log = join(root, 'harness.log'); writeFileSync(h.log, '', { flag: 'wx' });
  return h;
}
function run(h, { rules = [], args = ['register', '--write', '--yes'], tty } = {}) {
  const tracePath = join(h.root, `trace-${randomUUID()}.json`);
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:SWARMOPS_|NODE_OPTIONS$|NODE_PATH$|DSH_)/i.test(key)) delete env[key];
  }
  Object.assign(env, {
    APPDATA: h.appdata, LOCALAPPDATA: join(h.root, 'home'), HOME: join(h.root, 'home'),
    USERPROFILE: join(h.root, 'home'), TEMP: join(h.root, 'temp'), TMP: join(h.root, 'temp'),
    TMPDIR: join(h.root, 'temp'), SWARMOPS_HARNESS_LOG: h.log,
    SWARMOPS_AUDIT_DIR: join(h.root, 'audit'), SWARMOPS_PROFILES_DIR: join(h.root, 'profiles'),
    SWARMOPS_TEMPLATES_DIR: join(h.root, 'templates'),
    SWARMOPS_REGISTER_FIXTURE_PLAN: JSON.stringify({ root: h.root, owner: h.owner,
      target: h.target, server: h.server, trace: tracePath, rules }),
  });
  if (tty !== undefined) env.SWARMOPS_TTY_INPUT = tty; // existing B1 interface, not real TTY evidence
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, ['--import', PRELOAD, h.cli, ...args], {
      cwd: h.pkg, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 15_000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (s) => { stdout += s; }); child.stderr.on('data', (s) => { stderr += s; });
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      try {
        assert.equal(timedOut, false, `超时不当作业务exit：${stderr}`);
        assert.equal(signal, null, `信号终止不当作业务exit：${stderr}`);
        assert.ok(existsSync(tracePath), `preload必须真实落trace：${stderr}`);
        const trace = JSON.parse(readFileSync(tracePath, 'utf8'));
        assert.equal(trace.owner, h.owner); assert.equal(trace.exitCode, code);
        for (const r of rules) assert.ok(trace.hits[r.id] > 0, `未命中规则 ${r.id} 不可充作覆盖：${stderr}`);
        const closed = new Set();
        for (const e of trace.events) {
          assert.equal(e.afterClose, false, `退役生命周期发生 ${e.op}：${JSON.stringify(e)}`);
          assert.notEqual(e.role, 'reused', '生产代码不得操作夹具内部sentinel句柄');
          if (e.op === 'openSync') {
            assert.equal(e.flags, ({ 'target-ro': 'r', 'target-rw': 'r+', server: 'r', 'backup-write': 'wx', 'backup-read': 'r' })[e.role]);
            if (e.role === 'backup-write') assert.equal(e.mode, 0o600);
          } else if (e.fd !== undefined) {
            assert.ok(Number.isInteger(e.generation));
            assert.equal(closed.has(e.generation), false, '关闭后不能再使用同一代句柄');
            if (e.op === 'closeSync') closed.add(e.generation);
          }
        }
        assert.ok(trace.events.filter((e) => e.role === 'target-rw' && e.op === 'openSync').length <= 1, '不重开目标');
        resolveRun({ code, stdout, stderr, trace, tracePath });
      } catch (err) { reject(err); }
    });
  });
}
const events = (r, role, op, phase) => r.trace.events.filter((e) => e.role === role && e.op === op && (!phase || e.phase === phase));
function exit(r, code, diagnostic) {
  assert.equal(r.code, code, r.stderr);
  if (diagnostic) assert.match(r.stderr + r.stdout, diagnostic);
}
function bytes(h, expected) { assert.deepEqual(readFileSync(h.target), buf(expected), '精确核对现场全文字节/长度'); }
function hit(r, id, count = 1) {
  assert.equal(r.trace.hits[id] ?? 0, count, `实际包装调用未按预期命中 ${id}；${r.stderr}`);
  assert.equal(r.trace.events.filter((e) => e.hit === id).length, count);
}
function noTargetWrite(r, { rplus = 0 } = {}) {
  assert.equal(events(r, 'target-rw', 'openSync').length, rplus);
  assert.equal(events(r, 'target-rw', 'writeSync').length, 0);
  assert.equal(events(r, 'target-rw', 'ftruncateSync').length, 0);
}
function backupFiles(h) { return readdirSync(dirname(h.target)).filter((p) => p.endsWith('-swarmops-register')); }
function noBackup(h, r) {
  assert.deepEqual(backupFiles(h), []); assert.equal(r.trace.backup, null);
  assert.equal(events(r, 'backup-write', 'openSync').length, 0);
}
function validBackup(h, r) {
  const files = backupFiles(h); assert.equal(files.length, 1);
  const p = join(dirname(h.target), files[0]);
  assert.equal(r.trace.backup, p);
  assert.match(p.slice(h.target.length), /^\.bak-\d{14}-[0-9a-f-]{36}-swarmops-register$/i);
  assert.deepEqual(readFileSync(p), h.original);
  assert.equal(events(r, 'backup-write', 'openSync')[0].flags, 'wx');
  assert.equal(events(r, 'backup-write', 'closeSync').length, 1);
  assert.ok(events(r, 'backup-read', 'readSync').length > 0, '必须关闭后回读，不仅文件存在');
  assert.equal(events(r, 'backup-read', 'closeSync').length, 1);
}
function onceFd(r) {
  assert.equal(events(r, 'target-rw', 'openSync').length, 1, '不可重开目标');
  assert.equal(events(r, 'target-rw', 'closeSync').length, 1, '唯一目标句柄仅关一次');
  assert.equal(events(r, 'reused', 'closeSync').length, 0, '不可补关未知复用fd');
  for (const op of ['readSync', 'writeSync', 'fstatSync', 'ftruncateSync', 'closeSync']) {
    assert.equal(events(r, 'reused', op).length, 0, `不得触碰复用句柄：${op}`);
  }
  const close = events(r, 'target-rw', 'closeSync')[0];
  assert.equal(r.trace.events.filter((e) => e.generation === close.generation && e.seq > close.seq).length, 0);
}
function noRecovery(r) {
  assert.equal(events(r, 'target-rw', 'writeSync', 'recovery').length, 0);
  assert.equal(events(r, 'target-rw', 'ftruncateSync', 'recovery').length, 0);
}
function replay(before, writes, truncates) {
  let b = Buffer.from(before);
  for (const e of [...writes, ...truncates].sort((a, b) => a.seq - b.seq)) {
    if (e.op === 'ftruncateSync') {
      if (e.nativeApplied) { const next = Buffer.alloc(e.length); b.copy(next, 0, 0, Math.min(b.length, e.length)); b = next; }
      continue;
    }
    const n = e.nativeBytes ?? 0; if (!n) continue;
    const data = Buffer.from(e.bytes, 'base64').subarray(0, n);
    const next = Buffer.alloc(Math.max(b.length, e.position + n)); b.copy(next); data.copy(next, e.position); b = next;
  }
  return b;
}
function rule(id, role, op, kind, extra = {}) { return { id, role, op, kind, ...extra }; }
function primary(snapshot = 1) {
  return rule('primary', 'target-rw', 'readSync', 'throw', { phase: 'post', snapshot, position: 0, message: PRIMARY });
}
function safety(name, fn) {
  test(`PUBB2 ${name}`, { skip: supported ? false : '仅支持Windows且仓库位于E盘；不得落到系统临时盘', concurrency: false }, fn);
}

for (const missingServer of [false, true]) {
  safety(`preview/skip/noTTY/TTY拒绝零写（missingServer=${missingServer}）`, async (t) => {
    for (const scenario of ['preview', 'skip', 'noTTY', 'n', 'q']) {
      const h = host(t, scenario === 'skip' ? '- insert:\n    - id: mcp-swarmops\n      config: {}\n' : DEFAULT, { missingServer });
      const options = scenario === 'preview' ? { args: ['register'] }
        : scenario === 'skip' ? {} : { args: ['register', '--write'], ...(scenario === 'noTTY' ? {} : { tty: scenario }) };
      const r = await run(h, options);
      exit(r, ['preview', 'skip'].includes(scenario) ? 0 : 2);
      bytes(h, h.original); noTargetWrite(r); noBackup(h, r);
      assert.equal(events(r, 'server', 'openSync').length, 0, '这些分支不得要求可读server');
      assert.deepEqual(r.trace.hits, {});
    }
  });
}
safety('需写真缺server仅操作隔离产物副本', async (t) => {
  const h = host(t, DEFAULT, { missingServer: true });
  assert.equal(existsSync(h.server), false);
  const r = await run(h); exit(r, 1, /server 不是稳定可读的普通文件/);
  bytes(h, h.original); noTargetWrite(r); noBackup(h, r); assert.deepEqual(r.trace.hits, {});
});
safety('文件不可读/不稳和server不可读（真实包装点）', async (t) => {
  for (const [role, op, kind] of [['target-ro', 'openSync', 'throw'], ['target-ro', 'readSync', 'mutate'], ['server', 'readSync', 'throw']]) {
    const h = host(t);
    const fault = rule('unreadable', role, op, kind, kind === 'mutate' ? { change: 'metadata', position: 0 } : { code: 'EACCES' });
    const r = await run(h, { rules: [fault] }); exit(r, 1); hit(r, 'unreadable');
    bytes(h, h.original); noTargetWrite(r); noBackup(h, r);
    if (kind === 'mutate') {
      const effect = r.trace.effects.find((e) => e.after); assert.notEqual(effect.before.mtimeNs, effect.after.mtimeNs);
      assert.match(r.stderr, /变化|不一致/);
    }
  }
});
safety('末级目录及symlink拒绝（配置与server）', async (t) => {
  for (const role of ['target', 'server']) {
    // Keep original artifacts intact: choose fresh isolated hosts, move nothing in real dist.
    const options = role === 'target' ? { missingTarget: true } : { missingServer: true };
    const directoryHost = host(t, DEFAULT, options);
    const path = directoryHost[role];
    const saved = join(directoryHost.root, `saved-${role}`);
    if (role === 'target') writeFileSync(saved, directoryHost.original, { flag: 'wx' });
    else cpSync(join(DIST, 'mcp', 'server.js'), saved);
    mkdirSync(path);
    const d = await run(directoryHost); exit(d, 1, /普通文件/); noTargetWrite(d); noBackup(directoryHost, d);
    if (role === 'target') assert.ok(lstatSync(path).isDirectory()); else bytes(directoryHost, directoryHost.original);
    assert.deepEqual(readFileSync(saved), role === 'target' ? directoryHost.original : readFileSync(join(DIST, 'mcp', 'server.js')));
    const h = host(t, DEFAULT, options); const p = h[role]; const linked = join(h.root, `symlink-content-${role}`);
    if (role === 'target') writeFileSync(linked, h.original, { flag: 'wx' });
    else cpSync(join(DIST, 'mcp', 'server.js'), linked);
    try { symlinkSync(linked, p, 'file'); }
    catch (err) {
      if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(err.code)) {
        await t.test(`${role} symlink不可创建`, (st) => st.skip(`环境不支持末级文件symlink：${err.code}`)); continue;
      }
      throw err;
    }
    const r = await run(h); exit(r, 1, /普通文件|symlink/); noTargetWrite(r); noBackup(h, r);
    assert.equal(lstatSync(p).isSymbolicLink(), true);
    assert.deepEqual(readFileSync(linked), role === 'target' ? h.original : readFileSync(join(DIST, 'mcp', 'server.js')));
  }
});
const rejected = [
  ['utf8-bom', [0xef, 0xbb, 0xbf, 35]], ['utf16-le', [0xff, 0xfe, 35, 0]],
  ['utf16-be', [0xfe, 0xff, 0, 35]], ['nul', [35, 0, 10]], ['bad-continuation', [0xc3, 0x28]],
  ['overlong', [0xc0, 0xaf]], ['truncated', [0xe4, 0xb8]], ['surrogate', [0xed, 0xa0, 0x80]],
];
for (const [name, raw] of rejected) safety(`拒绝编码 ${name}`, async (t) => {
  const h = host(t, Buffer.from(raw)); const r = await run(h);
  exit(r, 1, /BOM|NUL|UTF-8/); bytes(h, h.original); noTargetWrite(r); noBackup(h, r); assert.deepEqual(r.trace.hits, {});
});

safety('LF/CRLF/mixed插入/新insert/force字节边界及二次幂等', async (t) => {
  for (const kind of ['insert-list', 'new-insert', 'force']) for (const style of ['LF', 'CRLF', 'mixed']) {
    const h = host(t);
    const lead = style === 'LF' ? '\n' : '\r\n';
    const boundary = style === 'CRLF' ? '\r\n' : '\n';
    const prefix = '# 中文😀� untouched' + lead;
    const memory = '    - id: memory' + lead + '      value: keep' + lead;
    const tail = '- id: untouched' + boundary + '  value: 原字节' + boundary + boundary;
    let before, expected;
    if (kind === 'insert-list') {
      before = prefix + '- insert:' + lead + memory + tail;
      expected = prefix + '- insert:' + lead + memory + entry(h, boundary) + boundary + tail;
    } else if (kind === 'new-insert') {
      before = prefix + tail;
      expected = prefix + '- insert:' + boundary + entry(h, boundary) + boundary + tail;
    } else {
      before = prefix + '- insert:' + lead + memory + '    # swarmops vOLD' + boundary
        + '    - id: mcp-swarmops' + boundary + '      config: {}' + boundary + tail;
      expected = prefix + '- insert:' + lead + memory + entry(h, boundary) + boundary + tail;
    }
    h.original = buf(before); writeFileSync(h.target, h.original);
    const r = await run(h, { args: ['register', '--write', '--yes', ...(kind === 'force' ? ['--force'] : [])] });
    exit(r, 0); bytes(h, expected); validBackup(h, r); onceFd(r); noRecovery(r);
    assert.ok(readFileSync(h.target).subarray(0, buf(prefix).length).equals(buf(prefix)));
    assert.ok(readFileSync(h.target).subarray(-buf(tail).length).equals(buf(tail)));
    assert.ok(expected.includes("O''Brien-package"), '单引号路径必须双写');
    const backups = backupFiles(h); const again = await run(h);
    exit(again, 0, /已注册/); bytes(h, expected); noTargetWrite(again);
    assert.deepEqual(backupFiles(h), backups); assert.equal(again.trace.backup, null);
  }
});
safety('无尾换行/空/仅注释/尾空行保留', async (t) => {
  for (const before of ['', '# 中文😀�', '# 中文\r\n', '# 中文\n\n', '- id: other', '- insert:\n    - id: other']) {
    const h = host(t, before); let expected;
    if (before === '') expected = '- insert:\n' + entry(h);
    else if (before.startsWith('#')) {
      const eol = before.endsWith('\r\n') ? '\r\n' : '\n';
      expected = before + (before.endsWith('\n') ? '' : eol) + '- insert:' + eol + entry(h, eol);
    } else if (before.startsWith('- insert:')) expected = before + '\n' + entry(h);
    else expected = '- insert:\n' + entry(h) + '\n' + before;
    const r = await run(h); exit(r, 0); bytes(h, expected); validBackup(h, r); onceFd(r);
  }
});
safety('force变长/变短/等长都必须truncate到准确长度', async (t) => {
  for (const delta of [-13, 0, 137]) {
    const h = host(t);
    const prefix = '# 保留prefix\n- insert:\n'; const suffix = '- id: untouched\n  value: suffix\n';
    const replacement = entry(h) + '\n';
    const skeleton = '    - id: mcp-swarmops\n      value: ';
    const old = skeleton + 'x'.repeat(buf(replacement).length + delta - buf(skeleton + '\n').length) + '\n';
    h.original = buf(prefix + old + suffix); writeFileSync(h.target, h.original);
    const expected = buf(prefix + replacement + suffix);
    assert.equal(h.original.length - expected.length, delta);
    const r = await run(h, { args: ['register', '--write', '--yes', '--force'] });
    exit(r, 0); bytes(h, expected); validBackup(h, r); onceFd(r);
    const truncates = events(r, 'target-rw', 'ftruncateSync', 'prewrite');
    assert.equal(truncates.length, 1); assert.equal(truncates[0].length, expected.length); assert.equal(truncates[0].nativeApplied, true);
    const again = await run(h); exit(again, 0); bytes(h, expected); noTargetWrite(again);
  }
});

safety('确认后/备份后/r+打开前与打开后实际外部变化', async (t) => {
  const points = [
    ['confirm', 'target-ro', 'openSync', { open: 2 }],
    ['after-backup', 'target-ro', 'openSync', { open: 3 }],
    ['before-rplus', 'target-rw', 'openSync', {}],
    ['after-rplus', 'target-rw', 'fstatSync', { phase: 'prewrite', snapshot: 1 }],
  ];
  for (const [point, role, op, at] of points) for (const change of ['bytes', 'metadata', 'identity', 'disappear']) {
    const h = host(t);
    const r = await run(h, { rules: [rule('external', role, op, 'mutate', { ...at, change })] });
    exit(r, 1, /变化|不一致|消失|不可定位|ENOENT|no such file/); hit(r, 'external');
    const rw = events(r, 'target-rw', 'openSync').filter((e) => !e.error).length;
    noTargetWrite(r, { rplus: point.includes('rplus') ? 1 : 0 }); noRecovery(r);
    if (rw) onceFd(r);
    if (point === 'confirm') noBackup(h, r); else validBackup(h, r);
    if (change === 'disappear') assert.equal(existsSync(h.target), false);
    else if (change === 'bytes') { const b = Buffer.from(h.original); b[0] ^= 1; bytes(h, b); }
    else bytes(h, h.original);
    for (const e of r.trace.effects.filter((e) => e.displaced)) assert.deepEqual(readFileSync(e.displaced), h.original);
    if (change === 'metadata') { const e = r.trace.effects.find((e) => e.after); assert.notEqual(e.before.mtimeNs, e.after.mtimeNs); }
  }
});

const backupFaults = [
  ['collision', 'backup-write', 'openSync', 'collision', {}],
  ['create', 'backup-write', 'openSync', 'throw', { code: 'EACCES' }],
  ['zero', 'backup-write', 'writeSync', 'zero', {}],
  ['partial', 'backup-write', 'writeSync', 'partial-throw', { bytes: 7 }],
  ['write', 'backup-write', 'writeSync', 'throw', {}],
  ['stat', 'backup-write', 'fstatSync', 'throw', {}],
  ['close', 'backup-write', 'closeSync', 'close-reuse', {}],
  ['readback', 'backup-read', 'readSync', 'throw', { position: 0 }],
  ['read-open', 'backup-read', 'openSync', 'throw', {}],
  ['read-stat', 'backup-read', 'fstatSync', 'throw', {}],
  ['read-zero', 'backup-read', 'readSync', 'zero', { position: 0 }],
  ['read-close', 'backup-read', 'closeSync', 'close-reuse', {}],
];
for (const [id, role, op, kind, extra] of backupFaults) safety(`备份失败 ${id}：不触目标、保留无效残留`, async (t) => {
  const h = host(t); const r = await run(h, { rules: [rule(id, role, op, kind, extra)] });
  exit(r, 1, /备份失败/); hit(r, id); bytes(h, h.original); noTargetWrite(r); noRecovery(r);
  assert.match(r.stderr, /未获有效性确认|不可据此恢复/);
  const files = backupFiles(h);
  if (id === 'create') assert.deepEqual(files, []);
  else {
    assert.equal(files.length, 1); const actual = readFileSync(join(dirname(h.target), files[0]));
    const expected = id === 'collision' ? buf('COLLISION_SENTINEL\n') : id === 'zero' || id === 'write' ? Buffer.alloc(0)
      : id === 'partial' ? h.original.subarray(0, 7) : h.original;
    assert.deepEqual(actual, expected);
  }
  assert.equal(events(r, 'backup-write', 'openSync').length, 1, 'wx失败不换名重试');
  assert.ok(events(r, 'backup-write', 'closeSync').length <= 1);
  assert.equal(events(r, 'reused', 'closeSync').length, 0);
});
safety('备份与目标正常短写循环（位置与实际字节）', async (t) => {
  for (const role of ['backup-write', 'target-rw']) {
    const h = host(t); const r = await run(h, { rules: [rule('short', role, 'writeSync', 'short', { bytes: 11, repeat: true })] });
    exit(r, 0); bytes(h, defaultPending(h)); validBackup(h, r); onceFd(r); noRecovery(r);
    const writes = events(r, role, 'writeSync'); hit(r, 'short', writes.length); assert.ok(writes.length > 1);
    let offset = 0;
    for (const e of writes) { assert.equal(e.position, offset); assert.ok(e.nativeBytes > 0 && e.nativeBytes <= 11); offset += e.nativeBytes; }
    assert.equal(offset, role === 'backup-write' ? h.original.length : defaultPending(h).length);
  }
});
for (const kind of ['zero', 'partial-throw', 'throw', 'truncate-throw']) safety(`目标${kind}：未完整返回禁止恢复`, async (t) => {
  const h = host(t); const op = kind === 'truncate-throw' ? 'ftruncateSync' : 'writeSync';
  const r = await run(h, { rules: [rule('target-fail', 'target-rw', op, kind, { message: PRIMARY })] });
  exit(r, 1, /未确认完整|不完整/); hit(r, 'target-fail'); validBackup(h, r); onceFd(r); noRecovery(r);
  if (kind !== 'zero') assert.match(r.stderr, /REGISTER_PRIMARY/);
  const writes = events(r, 'target-rw', 'writeSync'); const truncates = events(r, 'target-rw', 'ftruncateSync');
  bytes(h, replay(h.original, writes, truncates));
  assert.equal(writes.length, 1); assert.equal(truncates.length, kind === 'truncate-throw' ? 1 : 0);
  if (kind === 'truncate-throw') bytes(h, defaultPending(h));
});

for (const snapshot of [1, 2]) safety(`普通后验EIO条件恢复（可信post=${snapshot === 2}）仍exit1`, async (t) => {
  const h = host(t); const r = await run(h, { rules: [primary(snapshot)] });
  exit(r, 1, /已条件恢复原始字节及长度并全文核对/); hit(r, 'primary'); bytes(h, h.original); validBackup(h, r); onceFd(r);
  assert.match(r.stderr, /REGISTER_PRIMARY/);
  assert.equal(events(r, 'target-rw', 'writeSync', 'recovery').length, 1);
  assert.equal(events(r, 'target-rw', 'ftruncateSync', 'recovery').length, 1);
  assert.equal(events(r, 'target-rw', 'fstatSync', 'recovery-check').filter((e) => e.result === 'returned').length, 4);
  assert.ok(events(r, 'target-rw', 'readSync', 'recovery').some((e) => e.result === 0));
});
safety('完整写后外部字节/元信息/身份/消失与读取中不稳均禁止恢复', async (t) => {
  for (const change of ['bytes', 'metadata', 'identity', 'disappear']) for (const point of ['before-stat', 'during-read']) {
    const h = host(t); const op = point === 'before-stat' ? 'fstatSync' : 'readSync';
    const r = await run(h, { rules: [rule('post-external', 'target-rw', op, 'mutate', {
      phase: 'post', snapshot: 1, ...(op === 'readSync' ? { position: 0 } : {}), change,
    })] });
    exit(r, 1); hit(r, 'post-external'); validBackup(h, r); onceFd(r); noRecovery(r);
    const pending = defaultPending(h);
    if (change === 'disappear') assert.equal(existsSync(h.target), false);
    else if (change === 'bytes') { const b = Buffer.from(pending); b[0] ^= 1; bytes(h, b); }
    else bytes(h, pending);
    for (const e of r.trace.effects.filter((e) => e.displaced)) assert.deepEqual(readFileSync(e.displaced), pending);
    assert.doesNotMatch(r.stderr, /已条件恢复/);
  }
});
safety('已有可信post，随后同字节时间变化+普通EIO仍禁止恢复', async (t) => {
  const h = host(t); const r = await run(h, { rules: [rule('trusted-changed', 'target-rw', 'readSync', 'mutate', {
    phase: 'post', snapshot: 2, position: 0, change: 'metadata', message: PRIMARY,
  })] });
  exit(r, 1, /无法确认安全恢复/); hit(r, 'trusted-changed'); bytes(h, defaultPending(h)); validBackup(h, r); onceFd(r); noRecovery(r);
  assert.match(r.stderr, /REGISTER_PRIMARY/); assert.match(r.stderr, /次错误.*恢复检查失败/);
});
const recoveryFaults = [
  ['check1', 'readSync', 'throw', 'recovery-check', 1],
  ['check2', 'readSync', 'throw', 'recovery-check', 2],
  ['write', 'writeSync', 'throw', 'recovery', undefined],
  ['partial', 'writeSync', 'partial-throw', 'recovery', undefined],
  ['truncate', 'ftruncateSync', 'truncate-throw', 'recovery', undefined],
  ['readback', 'readSync', 'throw', 'recovery', 1],
];
for (const [id, op, kind, phase, snapshot] of recoveryFaults) safety(`恢复${id}失败：主次错保留、不再尝试`, async (t) => {
  const h = host(t);
  const fault = rule('recovery-fail', 'target-rw', op, kind, { phase, snapshot,
    ...(op === 'readSync' ? { position: 0 } : {}), message: SECONDARY });
  const r = await run(h, { rules: [primary(), fault] });
  exit(r, 1); hit(r, 'primary'); hit(r, 'recovery-fail'); validBackup(h, r); onceFd(r);
  assert.match(r.stderr, /REGISTER_PRIMARY/); assert.match(r.stderr, /次错误.*REGISTER_RECOVERY_SECONDARY/);
  const w = events(r, 'target-rw', 'writeSync', 'recovery'); const tr = events(r, 'target-rw', 'ftruncateSync', 'recovery');
  assert.equal(w.length, phase === 'recovery-check' ? 0 : 1); assert.ok(tr.length <= 1);
  bytes(h, replay(defaultPending(h), w, tr)); assert.doesNotMatch(r.stderr, /已条件恢复原始字节/);
});
safety('恢复检查外部变化（第一/第二次）不得写回', async (t) => {
  for (const snapshot of [1, 2]) for (const change of ['bytes', 'metadata', 'identity', 'disappear']) {
    const h = host(t); const r = await run(h, { rules: [primary(), rule('check-external', 'target-rw', 'readSync', 'mutate', {
      phase: 'recovery-check', snapshot, position: 0, change,
    })] });
    exit(r, 1, /恢复检查失败/); hit(r, 'primary'); hit(r, 'check-external'); validBackup(h, r); onceFd(r); noRecovery(r);
    const pending = defaultPending(h);
    if (change === 'disappear') assert.equal(existsSync(h.target), false);
    else if (change === 'bytes') { const b = Buffer.from(pending); b[0] ^= 1; bytes(h, b); } else bytes(h, pending);
  }
});
safety('close-only/主错+close/恢复成功+close/恢复失败+close：无补关无重开', async (t) => {
  for (const mode of ['only', 'primary', 'restored', 'recovery-failed']) {
    const h = host(t); const rules = [];
    if (mode === 'primary') rules.push(rule('primary', 'target-rw', 'writeSync', 'partial-throw', { message: PRIMARY }));
    if (['restored', 'recovery-failed'].includes(mode)) rules.push(primary());
    if (mode === 'recovery-failed') rules.push(rule('recovery-fail', 'target-rw', 'writeSync', 'throw', { phase: 'recovery', message: SECONDARY }));
    rules.push(rule('close', 'target-rw', 'closeSync', 'close-reuse', { message: CLOSE }));
    const r = await run(h, { rules }); exit(r, 1); hit(r, 'close'); validBackup(h, r); onceFd(r);
    assert.match(r.stderr, /REGISTER_CLOSE_SECONDARY/);
    assert.doesNotMatch(r.stdout, /写入完成/);
    assert.ok(r.trace.reused, '必须实际close并打开独立sentinel，而非仅伪造计数');
    if (!r.trace.reused.sameNumber) {
      await t.test(`${mode} 未获得相同fd编号`, (st) => st.skip('OS本次未复用相同fd；无补关断言仍有效，但不冒称编号复用获证'));
    }
    assert.deepEqual(readFileSync(r.trace.reused.sentinel), Buffer.alloc(0));
    if (mode !== 'only') { hit(r, 'primary'); assert.match(r.stderr, /REGISTER_PRIMARY/); assert.match(r.stderr, /次错误.*目标关闭失败/); }
    if (mode === 'only') { bytes(h, defaultPending(h)); noRecovery(r); }
    if (mode === 'restored') { bytes(h, h.original); assert.match(r.stderr, /恢复写回及全文核对已完成，但关闭失败/); }
    if (mode === 'primary') { bytes(h, replay(h.original, events(r, 'target-rw', 'writeSync'), [])); noRecovery(r); }
    if (mode === 'recovery-failed') { hit(r, 'recovery-fail'); bytes(h, defaultPending(h)); assert.match(r.stderr, /REGISTER_RECOVERY_SECONDARY/); }
  }
});
safety('直接缺配置及TTY yes模拟路径', async (t) => {
  const missing = host(t, DEFAULT, { missingTarget: true });
  const m = await run(missing); exit(m, 1, /不存在/); assert.equal(existsSync(missing.target), false); noTargetWrite(m); noBackup(missing, m);
  const h = host(t); const r = await run(h, { args: ['register', '--write'], tty: 'yes' });
  exit(r, 0); bytes(h, defaultPending(h)); validBackup(h, r); onceFd(r); noRecovery(r);
});
for (const role of ['backup-write', 'target-rw']) for (const value of [-1, 0.5, 'overlong']) {
  safety(`${role}非法写进展 ${value}：零原生字节、不恢复`, async (t) => {
    const h = host(t); const r = await run(h, { rules: [rule('invalid', role, 'writeSync', 'invalid', { value })] });
    exit(r, 1, /零进展或非法返回值/); hit(r, 'invalid'); bytes(h, h.original); noRecovery(r);
    const w = events(r, role, 'writeSync'); assert.equal(w.length, 1); assert.equal(w[0].nativeBytes, 0);
    if (role === 'backup-write') {
      noTargetWrite(r); assert.equal(backupFiles(h).length, 1); assert.deepEqual(readFileSync(r.trace.backup), Buffer.alloc(0));
      assert.match(r.stderr, /未获有效性确认/);
    } else { validBackup(h, r); onceFd(r); }
  });
}
for (const role of ['backup-write', 'target-rw']) for (const kind of ['zero', 'throw']) {
  safety(`${role}短写后${kind}：必须保留真实前缀`, async (t) => {
    const h = host(t); const r = await run(h, { rules: [
      rule('prefix', role, 'writeSync', 'short', { bytes: 7, at: 1 }),
      rule('after-prefix', role, 'writeSync', kind, { position: 7, message: PRIMARY }),
    ] });
    exit(r, 1); hit(r, 'prefix'); hit(r, 'after-prefix'); noRecovery(r);
    const w = events(r, role, 'writeSync'); assert.equal(w.length, 2);
    assert.equal(w[0].position, 0); assert.equal(w[0].nativeBytes, 7); assert.equal(w[1].position, 7); assert.equal(w[1].nativeBytes, 0);
    if (kind === 'throw') assert.match(r.stderr, /REGISTER_PRIMARY/);
    if (role === 'backup-write') {
      bytes(h, h.original); noTargetWrite(r); assert.equal(backupFiles(h).length, 1);
      assert.deepEqual(readFileSync(r.trace.backup), h.original.subarray(0, 7)); assert.match(r.stderr, /未获有效性确认/);
    } else { bytes(h, replay(h.original, w, [])); validBackup(h, r); onceFd(r); assert.equal(events(r, role, 'ftruncateSync').length, 0); }
  });
}
safety('恢复零进展及短写循环仍只准一次恢复', async (t) => {
  for (const kind of ['zero', 'short']) {
    const h = host(t); const r = await run(h, { rules: [primary(), rule('restore-progress', 'target-rw', 'writeSync', kind,
      { phase: 'recovery', bytes: 7, repeat: kind === 'short', message: SECONDARY })] });
    exit(r, 1); hit(r, 'primary'); validBackup(h, r); onceFd(r);
    const w = events(r, 'target-rw', 'writeSync', 'recovery'); hit(r, 'restore-progress', w.length);
    const tr = events(r, 'target-rw', 'ftruncateSync', 'recovery');
    if (kind === 'zero') { assert.equal(w.length, 1); assert.equal(tr.length, 0); bytes(h, defaultPending(h)); assert.match(r.stderr, /次错误.*恢复写入/); }
    else {
      assert.ok(w.length > 1); let position = 0;
      for (const e of w) { assert.equal(e.position, position); assert.ok(e.nativeBytes > 0 && e.nativeBytes <= 7); position += e.nativeBytes; }
      assert.equal(position, h.original.length); assert.equal(tr.length, 1); bytes(h, h.original); assert.match(r.stderr, /已条件恢复原始字节/);
    }
  }
});
// Coverage boundary: wrapped faults are deterministic greenhouse probes, not OS-lock/CAS/race/durability proof.
// No test here starts the MCP server, contacts the real host, deploys a skill, or asserts publication readiness.
