// Source-only, scoped readiness tests. No dist build, host GUI, restart, installation or real host writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRATCH = join(ROOT, 'tmp', 'host-readiness-scratch');
const typeStripping = typeof process.features?.typescript === 'string' && process.features.typescript !== 'false';

async function fixture(kind) {
  mkdirSync(SCRATCH, { recursive: true });
  const root = mkdtempSync(join(SCRATCH, 'run-'));
  const loadedTag = 'swarmops+0.1.0+aaaaaaaa';
  const liveTag = kind === 'different' ? 'swarmops+0.1.0+bbbbbbbb' : loadedTag;
  const loaded = join(root, kind === 'source' ? 'workspace-source' : loadedTag);
  const live = kind === 'source' ? join(root, liveTag) : kind === 'different' ? join(root, liveTag) : loaded;
  const home = join(root, 'harness');
  const generationRoot = join(home, 'profiles', '.generations');
  mkdirSync(join(loaded, 'dist', 'host'), { recursive: true });
  mkdirSync(join(loaded, 'dist', 'core'), { recursive: true });
  mkdirSync(live, { recursive: true });
  mkdirSync(generationRoot, { recursive: true });
  if (kind !== 'missing-live') symlinkSync(live, join(generationRoot, 'live'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const [source, target] of [
    ['host/commands.ts', 'host/commands.ts'],
    ['core/firstrun.ts', 'core/firstrun.ts'],
    ['core/candidate-generation.ts', 'core/candidate-generation.ts'],
  ]) {
    // Only local relative import suffixes change; no implementation is stubbed.
    const body = readFileSync(join(ROOT, 'src', source), 'utf8')
      .replace(/(from '\.\.\/core\/(?:firstrun|candidate-generation))\.js'/gu, "$1.ts'");
    writeFileSync(join(loaded, 'dist', target), body, 'utf8');
  }
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  writeFileSync(join(home, 'settings.yaml'), '# host sentinel, never edit\n', 'utf8');
  writeFileSync(join(cwd, 'original.txt'), '业务原文件不改\n', 'utf8');
  const host = await import(pathToFileURL(join(loaded, 'dist', 'host', 'commands.ts')).href);
  return { host, root, home, cwd, loadedTag, liveTag, loaded };
}

// Fingerprint paths, bytes and mtimes without traversing the live symlink.
function inventory(root) {
  const result = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = join(dir, entry.name);
      if (entry.isSymbolicLink()) result.push([file, 'link', readlinkSync(file)]);
      else if (entry.isDirectory()) { result.push([file, 'dir']); visit(file); }
      else result.push([file, statSync(file).mtimeMs, createHash('sha256').update(readFileSync(file)).digest('hex')]);
    }
  }
  visit(root);
  return result;
}

for (const state of ['same', 'different']) {
  test(`真实命令entry与宿主home只读generation观察：${state}`, { skip: !typeStripping }, async () => {
    const f = await fixture(state);
    const before = inventory(f.root);
    const ready = f.host.inspectCommandGeneration({ DSH_HOME: f.home });
    assert.equal(ready.entry, join(f.loaded, 'dist', 'host', 'commands.ts'));
    assert.equal(ready.harnessHome, f.home);
    assert.equal(ready.observation.state, state);
    assert.equal(ready.observation.matches, state === 'same');
    assert.equal(ready.observation.loaded.tag, f.loadedTag);
    assert.equal(ready.observation.live.tag, f.liveTag);
    const text = f.host.renderCommandGeneration(ready);
    assert.match(text, new RegExp(`命令 generation：${state}`));
    assert.ok(text.includes(`loaded=${f.loadedTag}`));
    assert.ok(text.includes(`live=${f.liveTag}`));
    assert.match(text, /仅观察插件命令进程.*独立 MCP 进程.*candidateIdentity\.generation/u);
    if (state === 'different') assert.match(text, /手动完全退出并重开 DSH 一次.*不会自动重启宿主/u);
    else assert.match(text, /不证明完整依赖图或执行通过/u);
    assert.deepEqual(inventory(f.root), before, 'generation观察不能写探针或改宿主资料');
  });
}

test('unknown不猜：源码布局、live缺失、无真实home均不伪报same/different', { skip: !typeStripping }, async () => {
  for (const kind of ['source', 'missing-live']) {
    const f = await fixture(kind);
    const before = inventory(f.root);
    const ready = f.host.inspectCommandGeneration({ DSH_HOME: f.home });
    assert.equal(ready.observation.state, 'unknown');
    assert.equal(ready.observation.matches, null);
    assert.match(f.host.renderCommandGeneration(ready), /命令 generation：unknown/u);
    assert.deepEqual(inventory(f.root), before);
    for (const env of [{}, { SWARMOPS_HARNESS_HOME: f.home }, { DSH_HOME: 'relative-home' }]) {
      const absent = f.host.inspectCommandGeneration(env);
      assert.equal(absent.harnessHome, null);
      assert.equal(absent.observation, null);
      assert.match(f.host.renderCommandGeneration(absent), /unknown.*不使用默认目录或覆盖变量猜测/su);
    }
  }
});

test('registered check/guide/handoff：只读探查且不冒充MCP认证或宿主安装UI', { skip: !typeStripping }, async () => {
  const f = await fixture('different');
  let definition;
  const followups = [];
  const agent = {
    session: { id: 'session-12345678-1234-4abc-8def-000000000001', header: { cwd: f.cwd } },
    followup: message => followups.push(message),
  };
  const outcome = f.host.registerSwarmopsCommand({
    get: name => name === 'commands' ? { register: value => { definition = value; } } : undefined,
  }, {
    packageRoot: f.cwd, // Not a generation: must never replace the actual command entry.
    env: { DSH_HOME: f.home },
    log: () => {},
    loadCreateUserMessage: async () => input => input,
  });
  assert.equal(outcome.registered, true);
  const before = inventory(f.root);
  for (const rawInput of ['', 'check']) {
    const result = await definition.handler({ rawInput, agent });
    assert.equal(result.kind, 'success');
    assert.match(result.text, /只检查、不执行/u);
    assert.match(result.text, /命令 generation：different/u);
    assert.ok(result.text.includes(`loaded=${f.loadedTag}`));
    assert.ok(result.text.includes(`live=${f.liveTag}`));
    assert.match(result.text, /独立 MCP 进程须另核/u);
    assert.equal(followups.length, 0);
  }
  for (const rawInput of ['guide', '列出顶层文件类型']) {
    const result = await definition.handler({ rawInput, agent });
    assert.equal(result.kind, 'success');
    assert.match(result.text, /\/swarmops check.*(?:generation|版本就绪)/u);
    assert.doesNotMatch(result.text, /安装成功卡会显示|详情页会显示/u);
  }
  assert.equal(followups.length, 1, '只有明确任务才交接，空命令仍只是check');
  assert.equal(existsSync(join(f.cwd, '.agents')), false, '所有入口都不写探针/运行记录');
  assert.deepEqual(inventory(f.root), before, '插件命令不能修改宿主配置、live链接或业务文件');
});

test('中英文用户入口同步：可选try、空命令check、0.1.0与generation/费用欠证边界', () => {
  for (const file of ['README.md', 'README.zh-CN.md', 'docs/QUICKSTART.md', 'docs/QUICKSTART.zh-CN.md']) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    assert.match(text, /\/swarmops try/u, file);
    assert.match(text, /(?:Bare|空) `\/swarmops`.*(?:check)/u, file);
    for (const value of ['0.1.0', 'loaded', 'live', 'same', 'different', 'unknown', 'candidateIdentity.generation', 'workspace-write', 'danger-full-access']) {
      assert.ok(text.includes(value), `${file}: missing ${value}`);
    }
    assert.match(text, /(?:installation-success card|安装成功卡)/u, file);
    assert.match(text, /(?:uninstall instructions|卸载提示)/u, file);
    assert.match(text, /(?:cached-token counts are not a bill|缓存 token 累计值不是账单)/u, file);
    assert.match(text, /(?:awaits? authorized Mac|await authorized Mac|待获授权后 Mac)/u, file);
  }
});

test('实现仅有只读fs调用，不绕过宿主UI或原前置/确认门', () => {
  const source = readFileSync(join(ROOT, 'src', 'host', 'commands.ts'), 'utf8');
  assert.doesNotMatch(source, /import\s+.*(?:writeFile|mkdir|unlink|rmSync|symlink|child_process)|\b(?:exec|spawn)\(/u);
  assert.match(source, /inspectCandidateGeneration\(entry, home\)/u);
  assert.match(source, /entry = fileURLToPath\(import\.meta\.url\)/u);
  assert.match(source, /mayOpenWindow=false 时不得开窗/u);
  assert.match(source, /显式 dry_run=true 始终优先/u);
  assert.match(source, /真实 skill 正文 SHA/u);
  assert.match(source, /同一 workspaceProbeId 程序确认/u);
  assert.match(source, /unknown 时先核对现场，不自动重发/u);
});
