// OB2.6 / OB2.7 定向测试候选：工作区错误分类 + 原生依赖失败处理。
//
// OB2.6 的核心：旧报错把「缺失 / 结构无效 / 候选有歧义」混成一句，并让用户去
// `workspace-map.json` 手写 UUID（OB1 §4.4 实测 `server.ts:320-332`）。UUID 存在一个
// 37KB 的 `storages/workspace.json` 里，普通用户不可读——"指引不可执行"。
// 本文件断言三件事：
//   1. 三种状态能分开报（missing / invalid / unit-mismatch / ambiguous / no-match）；
//   2. 近似条目（同末级目录名、仅大小写差异）被直接列出；
//   3. 缺前置与"前置已满足仍失败"给出**不同**的下一步。
//
// OB2.7 的核心：原生依赖不可用时，诊断必须只说"逐包批准"这一条路，给出确切包名，
// 不得建议全局允许脚本；且探针本身不抛（不能因为原生依赖坏了就让 server 起不来）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SCRATCH_ROOT = join(REPO_ROOT, 'tmp', 'ob2-scratch');
const typeStripping = typeof process.features?.typescript === 'string' && process.features.typescript !== 'false';

async function loadWorkspace() {
  return await import(pathToFileURL(join(REPO_ROOT, 'src', 'adapters', 'dsh', 'workspace.ts')).href);
}

async function loadNative() {
  return await import(pathToFileURL(join(REPO_ROOT, 'src', 'adapters', 'dsh', 'native.ts')).href);
}

function scratch(label) {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  return mkdtempSync(join(SCRATCH_ROOT, `${label}-`));
}

/** 写一份后端权威工作区存储（DSH 真实形态：unit.name + tables.workspaces[].path） */
function writeStore(harnessHome, workspaces, unitName = 'workspace') {
  mkdirSync(join(harnessHome, 'storages'), { recursive: true });
  writeFileSync(
    join(harnessHome, 'storages', 'workspace.json'),
    JSON.stringify({ unit: { name: unitName, version: 3 }, tables: { workspaces } }),
    'utf8',
  );
}

test('OB2.6 store 诊断：缺失 / 结构无效 / 别家单元 / 歧义 / 无匹配 五种状态可分开报', { skip: !typeStripping }, async () => {
  const { diagnoseBackendWorkspaceStore } = await loadWorkspace();
  const dir = scratch('ws-store');

  // 1) 文件缺失 —— 典型"从未在 GUI 添加过工作区"
  const missing = diagnoseBackendWorkspaceStore(join(dir, 'absent'), 'E:\\proj\\a');
  assert.equal(missing.state, 'missing');
  assert.equal(missing.entryCount, 0);

  // 2) JSON 坏
  const broken = join(dir, 'broken');
  mkdirSync(join(broken, 'storages'), { recursive: true });
  writeFileSync(join(broken, 'storages', 'workspace.json'), '{ not json', 'utf8');
  assert.equal(diagnoseBackendWorkspaceStore(broken, 'E:\\proj\\a').state, 'invalid');

  // 3) 别的存储单元
  const otherUnit = join(dir, 'other-unit');
  writeStore(otherUnit, {}, 'session');
  assert.equal(diagnoseBackendWorkspaceStore(otherUnit, 'E:\\proj\\a').state, 'unit-mismatch');

  // 4) 歧义：两个 UUID 指向同一 path
  const ambiguous = join(dir, 'ambiguous');
  writeStore(ambiguous, {
    'uuid-1': { path: 'E:\\proj\\a' },
    'uuid-2': { path: 'E:\\proj\\a' },
  });
  const ambiguousDiag = diagnoseBackendWorkspaceStore(ambiguous, 'E:\\proj\\a');
  assert.equal(ambiguousDiag.state, 'ambiguous');
  assert.deepEqual(ambiguousDiag.candidates.sort(), ['uuid-1', 'uuid-2']);

  // 5) 唯一命中
  const hit = join(dir, 'hit');
  writeStore(hit, { 'uuid-ok': { path: 'E:\\proj\\a' } });
  const hitDiag = diagnoseBackendWorkspaceStore(hit, 'E:\\proj\\a');
  assert.equal(hitDiag.state, 'hit');
  assert.equal(hitDiag.workspaceId, 'uuid-ok');

  // 6) 有数据但没有该 cwd —— 与"缺失"必须区分
  const noMatch = diagnoseBackendWorkspaceStore(hit, 'E:\\proj\\b');
  assert.equal(noMatch.state, 'no-match');
  assert.equal(noMatch.entryCount, 1);

  rmSync(dir, { recursive: true, force: true });
});

test('OB2.6 近似条目：仅大小写/尾分隔符差异、或同末级目录名时直接列出候选', { skip: !typeStripping }, async () => {
  const { diagnoseBackendWorkspaceStore } = await loadWorkspace();
  const dir = scratch('ws-near');
  writeStore(dir, {
    'uuid-case': { path: 'e:\\share\\proj\\Alpha' },
    'uuid-sibling': { path: 'E:\\other\\Alpha' },
    'uuid-unrelated': { path: 'E:\\share\\proj\\Beta' },
  });

  // 目标 cwd 与 uuid-case 只差大小写 ⇒ 精确比较已命中（Windows 口径不敏感）
  const exact = diagnoseBackendWorkspaceStore(dir, 'E:\\share\\proj\\alpha');
  assert.equal(exact.state, 'hit');
  assert.equal(exact.workspaceId, 'uuid-case');

  // 目标不存在的子目录 ⇒ 无匹配，但近似条目里应出现"条目是目标祖先"的那条
  const near = diagnoseBackendWorkspaceStore(dir, 'E:\\share\\proj\\Alpha\\sub');
  assert.equal(near.state, 'no-match');
  const nearPaths = near.nearMatches.map((item) => item.path.toLowerCase()).sort();
  assert.ok(nearPaths.includes('e:\\share\\proj\\alpha'), '条目是目标祖先时必须列出（用户传了子目录）');
  assert.ok(!nearPaths.includes('e:\\share\\proj\\beta'), '无关条目不得混入');

  // 目标末级名与别处条目同名 ⇒ 也要列出（同一项目在别的父目录下有一份）
  const sameLeaf = diagnoseBackendWorkspaceStore(dir, 'E:\\workspace\\Alpha');
  assert.equal(sameLeaf.state, 'no-match');
  const leafPaths = sameLeaf.nearMatches.map((item) => item.path.toLowerCase()).sort();
  assert.ok(leafPaths.includes('e:\\share\\proj\\alpha'), '同末级名要列出（供人判断）');
  assert.ok(leafPaths.includes('e:\\other\\alpha'), '不同父目录但同末级名也要列出');
  assert.ok(!leafPaths.includes('e:\\share\\proj\\beta'), '无关条目不得混入');

  rmSync(dir, { recursive: true, force: true });
});

test('OB2.6 桥接诊断：文件缺失 vs 有数据无匹配 分开报', { skip: !typeStripping }, async () => {
  const { diagnoseStorageBridge } = await loadWorkspace();
  const dir = scratch('ws-bridge');

  const missing = diagnoseStorageBridge(join(dir, 'absent-profile'), 'E:\\proj\\a', new Map());
  assert.equal(missing.state, 'missing');

  // 有 desktop-storage.json，但 sessionId→cwd 映射里没有对应会话
  const profile = join(dir, 'profile');
  mkdirSync(profile, { recursive: true });
  writeFileSync(
    join(profile, 'desktop-storage.json'),
    JSON.stringify({
      'dsh.workspace.view.v5': JSON.stringify({ sessionOrderByAccount: { 'ws-1': ['session-x'] } }),
    }),
    'utf8',
  );
  const noMap = diagnoseStorageBridge(profile, 'E:\\proj\\a', new Map());
  assert.equal(noMap.state, 'no-match');
  assert.match(noMap.detail, /没有可用条目|没有一条等于该 cwd/);

  // 提供 sessionId→cwd 映射后应命中
  const hit = diagnoseStorageBridge(profile, 'E:\\proj\\a', new Map([['session-x', 'E:\\proj\\a']]));
  assert.equal(hit.state, 'hit');
  assert.equal(hit.workspaceId, 'ws-1');

  rmSync(dir, { recursive: true, force: true });
});

test('OB2.6 缓存诊断：坏 JSON 与结构无效分开，且不冒充命中', { skip: !typeStripping }, async () => {
  const { diagnoseWorkspaceCache } = await loadWorkspace();
  const dir = scratch('ws-cache');

  assert.equal(diagnoseWorkspaceCache(join(dir, 'absent'), 'E:\\a').state, 'missing');

  writeFileSync(join(dir, 'workspace-map.json'), 'nope', 'utf8');
  assert.equal(diagnoseWorkspaceCache(dir, 'E:\\a').state, 'invalid');

  writeFileSync(join(dir, 'workspace-map.json'), JSON.stringify({ byCwd: { 'e:\\a': '' } }), 'utf8');
  assert.equal(diagnoseWorkspaceCache(dir, 'E:\\a').state, 'invalid', '空 workspaceId 视为结构无效');

  writeFileSync(join(dir, 'workspace-map.json'), JSON.stringify({ byCwd: { 'e:\\a': 'uuid-a' } }), 'utf8');
  const hit = diagnoseWorkspaceCache(dir, 'E:\\A');
  assert.equal(hit.state, 'hit', 'Windows 口径大小写不敏感');
  assert.equal(hit.workspaceId, 'uuid-a');

  rmSync(dir, { recursive: true, force: true });
});

test('OB2.7 原生探针：不抛错、结论可复算；成功时给出二进制路径与 mtime', async () => {
  const { probeZstd, describeNativeStatus } = await loadNative();
  // 不抛：探针失败不该让 server 起不来（这正是 OB2.7 要修的死法）。
  const status = await probeZstd();
  assert.equal(status.packageName, '@mongodb-js/zstd');
  assert.equal(typeof status.available, 'boolean');
  if (status.available) {
    assert.equal(status.code, null);
    assert.equal(status.message, null);
    assert.deepEqual(status.nextSteps, []);
    // 二进制路径与 mtime 是可核证据（用于识别"陈旧产物"）。
    assert.ok(status.binaryPath === null || status.binaryPath.endsWith('zstd.node'));
  } else {
    assert.notEqual(status.code, null);
    assert.ok(status.nextSteps.length > 0, '不可用时必须给出可执行下一步');
  }
  const projection = describeNativeStatus(status);
  assert.equal(projection.packageName, '@mongodb-js/zstd');
  // 投影不得包含任何凭据样式字段
  const text = JSON.stringify(projection);
  assert.ok(!/token|cookie|password|secret/i.test(text), '原生诊断投影不得含凭据字段');
});

test('OB2.7 失败诊断只给"逐包批准"这一条路：含确切包名，且不出现"全局允许脚本"', async () => {
  const { probeZstd } = await loadNative();
  const status = await probeZstd();
  // 无论当前是否可用，nextSteps 的措辞契约都必须能被断言（不可用时才有内容）。
  const steps = status.nextSteps.join('\n');
  if (status.available) {
    assert.equal(steps, '');
    return;
  }
  assert.ok(steps.includes('@mongodb-js/zstd'), '必须给出确切包名');
  assert.match(steps, /只批准这一个包|逐包/);
  // 禁止建议：全局放开安装脚本保护。
  assert.ok(!/关闭.{0,6}全局.{0,6}保护/.test(steps) || /不要关闭全局/.test(steps),
    '不得建议关闭全局安装脚本保护（可以说"不要关闭"）');
  assert.match(steps, /不要关闭全局/);
});
