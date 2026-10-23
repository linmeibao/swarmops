import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lookupCachedWorkspace, readStorageBridge, readWorkspaceMap, rememberWorkspace, resolveWorkspaceIdByCwd, writeWorkspaceMap } from '../dist/adapters/dsh/workspace.js';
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
