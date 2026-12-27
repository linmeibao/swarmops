// Windows 上参数化验证 Mac/POSIX 规则；不是 macOS/DSH 真机验收。
// 普通 npm test 使用其刚编译的 dist；SWARMOPS_TEST_SOURCE=1 显式选择新版 Node 的源码模式。
// 本文件不构建；合成 fixture 只在仓库 tmp 下新增并保留，不删旧产物。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Source mode is opt-in: Node >=20.19 normal npm test must not require type stripping or registerHooks.
const useSource = process.env.SWARMOPS_TEST_SOURCE === '1';
if (useSource && (typeof nodeModule.registerHooks !== 'function' || !process.features?.typescript)) {
  throw new Error('SWARMOPS_TEST_SOURCE=1 requires Node type stripping and module.registerHooks; normal npm test uses dist');
}
// Node type stripping 不重映射 TS 源码内的 .js 相对导入；仅在 src 内改读同名 .ts。
const sourceRoot = new URL('../src/', import.meta.url).href;
const sourceHook = useSource ? nodeModule.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') && specifier.endsWith('.js')) {
      const target = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (existsSync(target)) return nextResolve(target.href, context);
    }
    return nextResolve(specifier, context);
  },
}) : null;
const root = useSource ? '../src/' : '../dist/';
const extension = useSource ? '.ts' : '.js';
const runtime = await import(`${root}core/runtime${extension}`);
const workspace = await import(`${root}adapters/dsh/workspace${extension}`);
const { DshAuth } = await import(`${root}adapters/dsh/auth${extension}`);
const { samePath } = await import(`${root}adapters/dsh/watch${extension}`);
sourceHook?.deregister();
const { sameRuntimePath, isUnderRuntimePath, normalizeRuntimePath, defaultAppDataDir, defaultHarnessLogPath, resolveRuntimeContext } = runtime;

const scratchRoot = fileURLToPath(new URL('../tmp/macos-paths/', import.meta.url));
function fixture(label) {
  mkdirSync(scratchRoot, { recursive: true });
  const root = mkdtempSync(join(scratchRoot, `${label}-`));
  const home = join(root, 'harness');
  const profile = join(root, 'profile');
  mkdirSync(join(home, 'storages'), { recursive: true });
  mkdirSync(profile, { recursive: true });
  return { home, profile };
}
function store(home, entries) {
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace' },
    tables: { workspaces: Object.fromEntries(entries.map(([id, path]) => [id, { path }])) },
  }), 'utf8');
}
function bridge(profile, entries) {
  writeFileSync(join(profile, 'desktop-storage.json'), JSON.stringify({
    'dsh.workspace.view.v5': { sessionOrderByAccount: Object.fromEntries(entries) },
  }), 'utf8');
}

test('Mac Desktop startup log is found without user configuration; explicit overrides still win', () => {
  assert.equal(defaultHarnessLogPath('/Users/Alice/Library/Application Support/dsh-desktop/harness', 'darwin', '/Users/Alice'), '/Users/Alice/Library/Logs/DSH Desktop/harness.log');
  assert.equal(defaultHarnessLogPath('E:\\DSH\\harness', 'win32', 'C:\\Users\\Alice'), 'E:\\DSH\\logs\\harness.log');
  assert.equal(defaultHarnessLogPath('/opt/dsh/harness', 'linux', '/home/alice'), '/opt/dsh/logs/harness.log');
  const context = resolveRuntimeContext({ env: { DSH_HOME: '/custom/harness' } });
  assert.equal(context.harnessLog.path, resolve(defaultHarnessLogPath('/custom/harness')));
  assert.equal(context.harnessLog.source, process.platform === 'darwin' ? 'derived:platform-log' : 'derived:harness');
  assert.equal(new DshAuth({ dshHome: '/custom/harness' }).harnessLogPath, defaultHarnessLogPath('/custom/harness'));
  assert.equal(new DshAuth({ harnessLogPath: '/explicit/private.log' }).harnessLogPath, '/explicit/private.log');
  assert.equal(resolveRuntimeContext({ env: { DSH_HOME: '/custom/harness', SWARMOPS_HARNESS_LOG: '/explicit/private.log' } }).harnessLog.source, 'env:SWARMOPS_HARNESS_LOG');
  const expected = defaultHarnessLogPath('/custom/harness');
  const same = resolveRuntimeContext({ env: { DSH_HOME: '/custom/harness', SWARMOPS_HARNESS_LOG: expected, SWARMOPS_RUNTIME_STRICT: '1' } });
  assert.equal(same.conflicts.some(item => item.code === 'HARNESS_LOG_CONFLICT'), false);
  const different = resolveRuntimeContext({ env: { DSH_HOME: '/custom/harness', SWARMOPS_HARNESS_LOG: '/different/private.log', SWARMOPS_RUNTIME_STRICT: '1' } });
  assert.equal(different.conflicts.some(item => item.code === 'HARNESS_LOG_CONFLICT' && item.severity === 'error'), true);
});

for (const platform of ['darwin', 'linux']) {
  test(`${platform}: runtime 路径保持大小写、空格和字面反斜杠，保留 POSIX 根`, () => {
    assert.equal(sameRuntimePath('/Users/Alice/My Project///', '/Users/Alice/My Project', platform), true);
    assert.equal(sameRuntimePath('/Users/Alice/My Project', '/Users/alice/My Project', platform), false);
    assert.equal(sameRuntimePath('/My Project', '/My  Project', platform), false);
    assert.equal(sameRuntimePath('/My Project ', '/My Project', platform), false);
    assert.equal(sameRuntimePath('/a\\b', '/a/b', platform), false);
    assert.equal(sameRuntimePath('/a\\', '/a', platform), false);
    assert.equal(sameRuntimePath('///', '/', platform), true);
    assert.equal(sameRuntimePath('/', '', platform), false);
    assert.equal(normalizeRuntimePath('/Users/Alice/项目', platform), '/Users/Alice/项目');
  });

  test(`${platform}: runtime 目录边界与根目录，不把相似前缀当子目录`, () => {
    for (const child of ['/', '/Users/Alice', '/Users/Alice/']) assert.equal(isUnderRuntimePath(child, '/', platform), true);
    assert.equal(isUnderRuntimePath('Users/Alice', '/', platform), false);
    assert.equal(isUnderRuntimePath('/Users/Alice/My Project/child', '/Users/Alice/My Project/', platform), true);
    assert.equal(isUnderRuntimePath('/Users/Alice/My Project2', '/Users/Alice/My Project', platform), false);
    assert.equal(isUnderRuntimePath('/Users/Alice/my Project/child', '/Users/Alice/My Project', platform), false);
    assert.equal(isUnderRuntimePath('/a\\child', '/a', platform), false);
    assert.equal(isUnderRuntimePath('/a', '', platform), false);
  });

  test(`${platform}: watch 按 POSIX 归一 ./..，但不折叠大小写或反斜杠`, () => {
    assert.equal(samePath('/Users/Alice/My Project/./child/../', '/Users/Alice/My Project', platform), true);
    assert.equal(samePath('/Users/Alice', '/Users/alice', platform), false);
    assert.equal(samePath('/a\\b', '/a/b', platform), false);
    assert.equal(samePath('/a\\', '/a', platform), false);
    assert.equal(samePath('/a/', '/a', platform), true);
    assert.equal(samePath('/', '///', platform), true);
    assert.equal(samePath('/', '.', platform), false);
    assert.equal(samePath('/a', '/ab', platform), false);
  });
}

test('Windows: runtime 既有大小写/混合分隔符规则与包含边界保持', () => {
  assert.equal(sameRuntimePath('E:\\Work\\My Project\\', 'e:/WORK/My Project///', 'win32'), true);
  assert.equal(sameRuntimePath('\\\\HOST\\Share\\', '//host/share', 'win32'), true);
  assert.equal(isUnderRuntimePath('C:\\My Project', 'c:/', 'win32'), true);
  assert.equal(isUnderRuntimePath('D:\\My Project', 'c:/', 'win32'), false);
  assert.equal(isUnderRuntimePath('E:\\Work\\Project2', 'e:/work/project/', 'win32'), false);
  assert.equal(isUnderRuntimePath('E:\\Work\\Project\\child', 'e:/work/project/', 'win32'), true);
  assert.equal(isUnderRuntimePath('\\\\host\\share\\child', '//HOST/share/', 'win32'), true);
});

test('Windows: watch 保留既有归一 ./..、盘根和 UNC 根比较语义', () => {
  assert.equal(samePath('E:\\Work\\My Project\\child\\..\\', 'e:/WORK/My Project', 'win32'), true);
  assert.equal(samePath('C:\\', 'c:/', 'win32'), true);
  assert.equal(samePath('C:\\', 'C:', 'win32'), false);
  assert.equal(samePath('\\\\HOST\\Share\\', '//host/share', 'win32'), true);
  assert.equal(samePath('a\\', 'a', 'win32'), false); // 保留既有 Windows 短相对路径语义。
  assert.equal(samePath('E:\\A', 'E:\\AB', 'win32'), false);
});

test('默认 AppData: macOS Library/Application Support、Windows 原目录、Linux 常规配置目录', () => {
  assert.equal(defaultAppDataDir({}, 'darwin', '/Users/Alice Smith'), '/Users/Alice Smith/Library/Application Support');
  assert.equal(defaultAppDataDir({ APPDATA: '' }, 'darwin', '/Users/Alice'), '/Users/Alice/Library/Application Support');
  assert.equal(defaultAppDataDir({ APPDATA: '   ' }, 'darwin', '/Users/Alice'), '/Users/Alice/Library/Application Support');
  assert.equal(defaultAppDataDir({ XDG_CONFIG_HOME: '/not-mac-default' }, 'darwin', '/Users/Alice'), '/Users/Alice/Library/Application Support');
  assert.equal(defaultAppDataDir({}, 'win32', 'C:\\Users\\Alice Smith'), 'C:\\Users\\Alice Smith\\AppData\\Roaming');
  assert.equal(defaultAppDataDir({}, 'linux', '/home/alice'), '/home/alice/.config');
  assert.equal(defaultAppDataDir({ XDG_CONFIG_HOME: '/custom/config dir' }, 'linux', '/home/alice'), '/custom/config dir');
  for (const platform of ['win32', 'darwin', 'linux']) {
    assert.equal(defaultAppDataDir({ APPDATA: 'Explicit Path With Spaces' }, platform, '/ignored'), 'Explicit Path With Spaces');
  }
});

test('运行根优先级不变: 宿主 DSH_HOME/profile 覆盖默认目录，显式 option/SWARMOPS 继续优先', () => {
  const { home, profile } = fixture('runtime-priority');
  const appData = join(home, 'not-host');
  const env = { APPDATA: appData, DSH_HOME: home, DSH_PROFILE_DIR: profile };
  const ctx = resolveRuntimeContext({ env });
  assert.equal(ctx.harnessHome.path, resolve(home));
  assert.equal(ctx.harnessHome.source, 'env:DSH_HOME');
  assert.equal(ctx.profileDir.path, resolve(profile));
  assert.equal(ctx.profileDir.source, 'env:DSH_PROFILE_DIR');
  assert.equal(ctx.auditRoot.path, join(appData, 'swarmops', 'audit'));
  const override = join(home, 'override');
  const explicit = join(home, 'explicit');
  assert.equal(resolveRuntimeContext({ env: { ...env, SWARMOPS_HARNESS_HOME: override } }).harnessHome.path, override);
  assert.equal(resolveRuntimeContext({ harnessHome: explicit, env: { ...env, SWARMOPS_HARNESS_HOME: override } }).harnessHome.path, explicit);
});

test('Auth 默认目录复用 core；显式日志/dshHome/appDataDir 的既有优先级保留（无网络）', () => {
  const { home } = fixture('auth-priority');
  const appData = join(home, 'App Data');
  const explicitLog = join(home, 'override.log');
  assert.equal(new DshAuth({ harnessLogPath: explicitLog, dshHome: home, appDataDir: appData }).harnessLogPath, explicitLog);
  assert.equal(new DshAuth({ dshHome: home, appDataDir: appData }).harnessLogPath, defaultHarnessLogPath(home));
  assert.equal(new DshAuth({ appDataDir: appData }).harnessLogPath, defaultHarnessLogPath(join(appData, 'dsh-desktop', 'harness')));
  assert.equal(new DshAuth().harnessLogPath, defaultHarnessLogPath(join(defaultAppDataDir(process.env, process.platform, homedir()), 'dsh-desktop', 'harness')));
});

for (const platform of ['darwin', 'linux', 'win32']) {
  test(`${platform}: workspace 缓存/store/bridge 与诊断使用同一平台规则`, () => {
    const { home, profile } = fixture(`workspace-${platform}`);
    const upper = platform === 'win32' ? 'E:\\Work\\My Project' : '/Users/Alice/My Project';
    const lower = platform === 'win32' ? 'e:/work/my project/' : '/Users/Alice/my Project';
    const trailing = platform === 'win32' ? `${upper}\\` : `${upper}///`;
    const expectedLower = platform === 'win32' ? 'upper' : 'lower';
    workspace.rememberWorkspace(home, upper, 'upper', platform);
    workspace.rememberWorkspace(home, lower, 'lower', platform);
    assert.equal(workspace.lookupCachedWorkspace(home, trailing, platform), 'upper');
    assert.equal(workspace.lookupCachedWorkspace(home, lower, platform), expectedLower);
    assert.equal(workspace.diagnoseWorkspaceCache(home, trailing, platform).workspaceId, 'upper');
    const cached = JSON.parse(readFileSync(join(home, 'workspace-map.json'), 'utf8')).byCwd;
    assert.equal(Object.keys(cached).length, platform === 'win32' ? 1 : 2);
    store(home, [['upper', upper], ...(platform === 'win32' ? [] : [['lower', lower]])]);
    assert.equal(workspace.lookupBackendWorkspace(home, trailing, platform), 'upper');
    assert.equal(workspace.lookupBackendWorkspace(home, lower, platform), expectedLower);
    assert.equal(workspace.diagnoseBackendWorkspaceStore(home, lower, platform).workspaceId, expectedLower);
    bridge(profile, [['upper', ['s-upper']], ...(platform === 'win32' ? [] : [['lower', ['s-lower']]])]);
    const sessions = new Map([['s-upper', upper], ['s-lower', lower]]);
    assert.equal(workspace.lookupBridgedWorkspace(profile, trailing, sessions, platform), 'upper');
    assert.equal(workspace.lookupBridgedWorkspace(profile, lower, sessions, platform), expectedLower);
    assert.equal(workspace.diagnoseStorageBridge(profile, lower, sessions, platform).workspaceId, expectedLower);
    assert.equal(workspace.resolveWorkspaceIdByCwd(home, profile, trailing, sessions, platform), 'upper');
    const child = `${upper}${platform === 'win32' ? '\\' : '/'}child`;
    const near = workspace.diagnoseBackendWorkspaceStore(home, child, platform);
    assert.equal(near.state, 'no-match');
    assert.ok(near.nearMatches.some(entry => entry.workspaceId === 'upper'));
    assert.equal(workspace.diagnoseBackendWorkspaceStore(home, `${upper}2/child`, platform).nearMatches.length, 0);
  });
}

test('macOS workspace: 根、字面反斜杠、大小写不匹配与歧义不得误命中', () => {
  const { home, profile } = fixture('workspace-posix-boundaries');
  workspace.rememberWorkspace(home, '/', 'root', 'darwin');
  assert.equal(workspace.lookupCachedWorkspace(home, '///', 'darwin'), 'root');
  assert.equal(workspace.lookupCachedWorkspace(home, '', 'darwin'), undefined);
  store(home, [['root', '/'], ['literal', '/Users/Alice/a\\b'], ['project', '/Users/Alice/Project']]);
  assert.equal(workspace.lookupBackendWorkspace(home, '/', 'darwin'), 'root');
  assert.equal(workspace.lookupBackendWorkspace(home, '/Users/Alice/a/b', 'darwin'), undefined);
  assert.equal(workspace.lookupBackendWorkspace(home, '/Users/Alice/project', 'darwin'), undefined);
  assert.equal(workspace.diagnoseBackendWorkspaceStore(home, '/Users/Alice/project', 'darwin').state, 'no-match');
  bridge(profile, [['one', ['s-one']], ['two', ['s-two']]]);
  const sessions = new Map([['s-one', '/Users/Alice/Project'], ['s-two', '/Users/Alice/Project/']]);
  assert.equal(workspace.lookupBridgedWorkspace(profile, '/Users/Alice/Project', sessions, 'darwin'), undefined);
  assert.equal(workspace.diagnoseStorageBridge(profile, '/Users/Alice/Project', sessions, 'darwin').state, 'ambiguous');
  store(home, [['one', '/Users/Alice/Project'], ['two', '/Users/Alice/Project/']]);
  assert.equal(workspace.lookupBackendWorkspace(home, '/Users/Alice/Project', 'darwin'), undefined);
  assert.equal(workspace.diagnoseBackendWorkspaceStore(home, '/Users/Alice/Project', 'darwin').state, 'ambiguous');
});
