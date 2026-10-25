import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lookupBackendWorkspace, lookupCachedWorkspace, readBackendWorkspaceStore, readStorageBridge, readWorkspaceMap, rememberWorkspace, resolveWorkspaceIdByCwd, writeWorkspaceMap } from '../dist/adapters/dsh/workspace.js';
import { makeScratch } from './helpers.mjs';

function fixture(label) {
  const scratch = makeScratch(label);
  const home = join(scratch, 'harness');
  const profile = join(scratch, 'profile');
  mkdirSync(home, { recursive: true });
  mkdirSync(profile, { recursive: true });
  return { home, profile, file: join(home, 'workspace-map.json') };
}
function storage(f, value) {
  writeFileSync(join(f.profile, 'desktop-storage.json'), JSON.stringify(value), 'utf8');
}
function bridge(f, accounts, asString = false) {
  const view = { sessionOrderByAccount: accounts };
  storage(f, { 'dsh.workspace.view.v5': asString ? JSON.stringify(view) : view });
}
/** DSH 后端权威存储（harness/storages/workspace.json，D48 第三来源）；value 为原始 JSON 值 */
function storeFile(f, value) {
  const dir = join(f.home, 'storages');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'workspace.json');
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
  return file;
}
/** 按真实结构合成 tables.workspaces（{ uuid: { path, title, sessionIds } }） */
function storeShape(entries, unit = { name: 'workspace', version: 2 }) {
  const workspaces = Object.fromEntries(Object.entries(entries).map(([id, path]) => [
    id,
    { path, title: path.split('\\').pop(), sessionIds: [], createdAt: '2026-10-24T17:25:01.316Z', updatedAt: '2026-10-24T18:04:09.393Z' },
  ]));
  return { unit, global: { initialized: true, workspaceIds: Object.keys(entries), archivedSessionIds: [], pinnedSessionIds: [] }, tables: { workspaces } };
}
const cwd = 'E:\\Work\\项目';
const sid = 'session-source';
const sessions = new Map([[sid, cwd], ['duplicate', `${cwd}\\`], ['[object Object]', cwd], ['1', cwd]]);

test('O05: 有效缓存优先、规范化查询、既有映射不被辅助记忆覆盖', () => {
  const f = fixture('workspace-cache-priority');
  writeWorkspaceMap(f.home, { byCwd: { [cwd.toLowerCase()]: 'trusted' } });
  bridge(f, { other: [sid], another: ['duplicate'] });
  assert.equal(lookupCachedWorkspace(f.home, 'e:/WORK/项目///'), 'trusted');
  assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, cwd, sessions), 'trusted');
  assert.equal(lookupCachedWorkspace(f.home, 'constructor'), undefined);
  const before = readFileSync(f.file, 'utf8');
  rememberWorkspace(f.home, cwd, 'do-not-replace');
  assert.equal(readFileSync(f.file, 'utf8'), before);
  rememberWorkspace(f.home, 'E:\\Other', 'other-workspace');
  assert.equal(lookupCachedWorkspace(f.home, 'e:/other/'), 'other-workspace');
  assert.equal(Object.getPrototypeOf(readWorkspaceMap(f.home).byCwd), null);
});

test('O05: 坏JSON/坏缓存结构可降级解析，但remember保留原始字节', () => {
  const invalid = [
    'not-json', 'null', '[]', '1', '"text"', '{}',
    ...[null, 0, [], 'bad'].map((byCwd) => JSON.stringify({ byCwd })),
    ...['', '   ', 0, {}].map((value) => JSON.stringify({ byCwd: { [cwd.toLowerCase()]: value } })),
    '{"__proto__":{"byCwd":{}}}',
  ];
  for (const [index, raw] of invalid.entries()) {
    const f = fixture(`workspace-invalid-${index}`);
    writeFileSync(f.file, raw, 'utf8');
    assert.deepEqual(Object.keys(readWorkspaceMap(f.home).byCwd), []);
    assert.equal(lookupCachedWorkspace(f.home, cwd), undefined);
    assert.doesNotThrow(() => rememberWorkspace(f.home, cwd, 'must-not-write'));
    assert.equal(readFileSync(f.file, 'utf8'), raw);
    bridge(f, { valid: [sid] });
    assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, cwd, sessions), 'valid');
    rememberWorkspace(f.home, cwd, 'valid');
    assert.equal(readFileSync(f.file, 'utf8'), raw, '桥接成功也不能覆盖坏缓存证据');
  }
});

test('O05: JSON字面原型键是自有数据，不能制造继承属性命中', () => {
  const f = fixture('workspace-own-keys');
  writeFileSync(f.file, '{"byCwd":{"__proto__":"literal","constructor":"ctor"}}', 'utf8');
  assert.equal(lookupCachedWorkspace(f.home, '__proto__'), 'literal');
  assert.equal(lookupCachedWorkspace(f.home, 'toString'), undefined);
  assert.equal(Object.getPrototypeOf(readWorkspaceMap(f.home).byCwd), null);
});

test('O05: 缓存缺失可首次记忆，读取或写入路径失败不抛并保留障碍', () => {
  const f = fixture('workspace-first-remember');
  rememberWorkspace(f.home, cwd, 'new-workspace');
  assert.equal(lookupCachedWorkspace(f.home, cwd), 'new-workspace');
  const broken = fixture('workspace-unreadable-cache');
  mkdirSync(broken.file);
  assert.doesNotThrow(() => rememberWorkspace(broken.home, cwd, 'must-not-write'));
  assert.equal(statSync(broken.file).isDirectory(), true);
  const blocked = join(broken.home, 'ordinary-file');
  writeFileSync(blocked, 'preserved', 'utf8');
  assert.doesNotThrow(() => rememberWorkspace(blocked, cwd, 'must-not-write'));
  assert.equal(readFileSync(blocked, 'utf8'), 'preserved');
  assert.equal(lookupCachedWorkspace(blocked, cwd), undefined);
});

test('O05: bridge根/view/account/sid结构错误不得制造伪workspaceId', () => {
  const bad = [
    null, [], 0, 'bad', {}, { 'dsh.workspace.view.v5': {} },
    { 'dsh.workspace.view.v5': [] },
    { 'dsh.workspace.view.v5': 'not-json' },
    { 'dsh.workspace.view.v5': { sessionOrderByAccount: [] } },
    { 'dsh.workspace.view.v5': { sessionOrderByAccount: null } },
    { 'dsh.workspace.view.v5': { sessionOrderByAccount: { bad: sid } } },
    { 'dsh.workspace.view.v5': { sessionOrderByAccount: { bad: [{}] } } },
    { 'dsh.workspace.view.v5': { sessionOrderByAccount: { bad: [1] } } },
    { 'dsh.workspace.view.v5': { sessionOrderByAccount: { bad: [sid, {}] } } },
    { 'dsh.workspace.view.v5': { sessionOrderByAccount: { '   ': [sid] } } },
  ];
  for (const [index, value] of bad.entries()) {
    const f = fixture(`workspace-bridge-invalid-${index}`);
    storage(f, value);
    assert.deepEqual(readStorageBridge(f.profile, sessions), { workspaces: [] });
    assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, cwd, sessions), undefined);
    assert.equal(existsSync(f.file), false);
  }
});

test('O05: bridge对象/字符串两形态，同workspace多sid仍是唯一候选', () => {
  for (const asString of [false, true]) {
    const f = fixture(`workspace-bridge-unique-${asString}`);
    bridge(f, { ws: [sid, 'duplicate', sid] }, asString);
    const result = readStorageBridge(f.profile, sessions);
    assert.equal(result.workspaces.length, 1);
    assert.equal(result.workspaces[0].workspaceId, 'ws');
    assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, 'e:/WORK/项目/', sessions), 'ws');
    assert.equal(existsSync(f.file), false, '解析本身不能晋升缓存');
  }
});

test('O05: 同cwd双workspace正反顺序均拒绝，不取首项或最新项', () => {
  for (const reverse of [false, true]) {
    const f = fixture(`workspace-bridge-ambiguous-${reverse}`);
    const entries = [['ws-a', [sid]], ['ws-b', ['duplicate']]];
    if (reverse) entries.reverse();
    bridge(f, Object.fromEntries(entries));
    assert.equal(readStorageBridge(f.profile, sessions).workspaces.length, 2);
    assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, cwd, sessions), undefined);
    assert.equal(existsSync(f.file), false);
  }
});

/** ============ D48：第三来源 DSH 后端权威存储 harness/storages/workspace.json ============ */

const UUID = '2c0cf04c-6774-41b6-95a8-2e7e523a2513';
const demoCwd = 'C:\\fixtures\\sample\\archive-demo';

test('D48: 后端存储命中（path→workspaceId 直接映射，无需 sessionId 中转、无需 GUI 桥接）', () => {
  const f = fixture('d48-store-hit');
  storeFile(f, storeShape({ [UUID]: demoCwd }));
  // 无缓存、无桥接文件：唯一来源就是后端存储
  assert.equal(existsSync(f.file), false);
  assert.equal(existsSync(join(f.profile, 'desktop-storage.json')), false);
  const parsed = readBackendWorkspaceStore(f.home);
  assert.equal(parsed.workspaces.length, 1);
  assert.equal(parsed.workspaces[0].workspaceId, UUID);
  assert.equal(parsed.workspaces[0].path, demoCwd);
  assert.equal(lookupBackendWorkspace(f.home, demoCwd), UUID);
  // 大小写/斜杠/尾分隔符归一化后仍命中；空映射表也能工作
  assert.equal(lookupBackendWorkspace(f.home, 'c:/FIXTURES/sample/archive-demo/'), UUID);
  assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, demoCwd, new Map()), UUID);
  assert.equal(existsSync(f.file), false, '解析本身不能晋升缓存');
});

test('D48: 后端存储缺失时降级到 GUI 桥接（老版本 DSH 无 storages 目录）', () => {
  const f = fixture('d48-store-missing');
  bridge(f, { ws: [sid] });
  assert.deepEqual(readBackendWorkspaceStore(f.home), { workspaces: [] });
  assert.equal(lookupBackendWorkspace(f.home, cwd), undefined);
  assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, cwd, sessions), 'ws');
});

test('D48: 后端存储结构损坏一律降级（不抛），桥接仍可命中', () => {
  const bad = [
    'not-json', 'null', '[]', '1', '"text"', '{}',
    JSON.stringify({ unit: { name: 'workspace', version: 2 } }),                                  // 缺 tables
    JSON.stringify({ tables: {} }),                                                                // 缺 tables.workspaces
    JSON.stringify({ tables: { workspaces: [] } }),                                                // 非对象
    JSON.stringify({ tables: { workspaces: 'bad' } }),
    JSON.stringify({ tables: { workspaces: null } }),
    JSON.stringify({ unit: { name: 'other-unit', version: 2 }, tables: { workspaces: { [UUID]: { path: demoCwd } } } }), // unit.name 不符
  ];
  for (const [index, raw] of bad.entries()) {
    const f = fixture(`d48-store-broken-${index}`);
    storeFile(f, raw);
    assert.doesNotThrow(() => readBackendWorkspaceStore(f.home), `#${index}`);
    assert.deepEqual(readBackendWorkspaceStore(f.home), { workspaces: [] }, `#${index}`);
    assert.equal(lookupBackendWorkspace(f.home, demoCwd), undefined, `#${index}`);
    bridge(f, { ws: [sid] });
    assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, cwd, sessions), 'ws', `#${index}`);
    assert.equal(readFileSync(join(f.home, 'storages', 'workspace.json'), 'utf8'), raw, '后端存储只读，不得改写');
  }
});

test('D48: 条目缺 path 或形状错误跳过该条，不污染其他候选', () => {
  const f = fixture('d48-store-entry-shape');
  storeFile(f, {
    unit: { name: 'workspace', version: 2 },
    tables: {
      workspaces: {
        good: { path: cwd, title: 'ok', sessionIds: [] },
        noPath: { title: 'missing-path' },
        emptyPath: { path: '   ' },
        nonStringPath: { path: 42 },
        nullPath: { path: null },
        notRecord: 'not-an-object',
        '   ': { path: cwd },            // 空白键：不是合法 workspaceId
        otherCwd: { path: 'E:\\Elsewhere' },
      },
    },
  });
  const parsed = readBackendWorkspaceStore(f.home);
  assert.deepEqual(parsed.workspaces, [{ workspaceId: 'good', path: cwd }, { workspaceId: 'otherCwd', path: 'E:\\Elsewhere' }]);
  assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, cwd, sessions), 'good');
});

test('D48: unit.name 缺失不判死、version 变化降级而非报错', () => {
  const units = [undefined, { version: 99 }, { name: 'workspace' }, { name: 'workspace', version: 7 }];
  for (const [index, unit] of units.entries()) {
    const f = fixture(`d48-store-unit-${index}`);
    const shape = storeShape({ [UUID]: demoCwd });
    if (unit === undefined) delete shape.unit;
    else shape.unit = unit;
    storeFile(f, shape);
    assert.equal(lookupBackendWorkspace(f.home, demoCwd), UUID, `unit#${index}=${JSON.stringify(unit)}`);
  }
});

test('D48: 同 cwd 多个 UUID 歧义 → undefined（不取首项/最新项，正反顺序均拒）', () => {
  const withDemo = new Map([...sessions, ['demo-session', demoCwd]]);
  for (const reverse of [false, true]) {
    const f = fixture(`d48-store-ambiguous-${reverse}`);
    const entries = [[UUID, demoCwd], ['9f8e7d6c-5b4a-4938-8271-6a5b4c3d2e1f', `${demoCwd}\\`]];
    if (reverse) entries.reverse();
    storeFile(f, storeShape(Object.fromEntries(entries)));
    assert.equal(readBackendWorkspaceStore(f.home).workspaces.length, 2);
    assert.equal(lookupBackendWorkspace(f.home, demoCwd), undefined);
    assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, demoCwd, withDemo), undefined);
    // 该路歧义即视为该路未命中，继续看下一路（后端存储与 GUI 桥接是同一事实的两个来源）
    bridge(f, { 'from-bridge': ['demo-session'] });
    assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, demoCwd, withDemo), 'from-bridge');
    // 桥接对别的 cwd 的映射不受影响
    assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, cwd, withDemo), undefined);
  }
});

test('D48: 优先级 缓存 > 后端存储 > GUI 桥接', () => {
  const f = fixture('d48-priority');
  // 三者同时给出不同答案
  writeWorkspaceMap(f.home, { byCwd: { [cwd.toLowerCase()]: 'from-cache' } });
  storeFile(f, storeShape({ 'from-store': cwd }));
  bridge(f, { 'from-bridge': [sid] });
  assert.equal(resolveWorkspaceIdByCwd(f.home, f.profile, cwd, sessions), 'from-cache');

  // 去掉缓存 → 后端存储胜出（即使桥接也命中同一 cwd）
  const noCache = fixture('d48-priority-store-over-bridge');
  storeFile(noCache, storeShape({ 'from-store': cwd }));
  bridge(noCache, { 'from-bridge': [sid] });
  assert.equal(resolveWorkspaceIdByCwd(noCache.home, noCache.profile, cwd, sessions), 'from-store');

  // 后端存储缺失 → 桥接
  const noStore = fixture('d48-priority-bridge-only');
  bridge(noStore, { 'from-bridge': [sid] });
  assert.equal(resolveWorkspaceIdByCwd(noStore.home, noStore.profile, cwd, sessions), 'from-bridge');

  // 后端存储存在但不含该 cwd → 不拦路，降级到桥接
  const otherStore = fixture('d48-priority-store-miss');
  storeFile(otherStore, storeShape({ 'unrelated': 'E:\\Elsewhere' }));
  bridge(otherStore, { 'from-bridge': [sid] });
  assert.equal(resolveWorkspaceIdByCwd(otherStore.home, otherStore.profile, cwd, sessions), 'from-bridge');

  // 三路皆空 → undefined
  const empty = fixture('d48-priority-none');
  assert.equal(resolveWorkspaceIdByCwd(empty.home, empty.profile, cwd, sessions), undefined);
});
