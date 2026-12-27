// OB2.5 定向测试候选：bundled skill provider 的**真实**读取诊断。
//
// 为什么必须测这个：旧实现 `lib/index.js` 在注册后打印常量 `SKILLS.length`
// （OB1 实测 `lib/index.js:171-174`）。那条日志既没 await `list()`、也没读文件，
// 所以"日志里有 3"不能证明三份 SKILL.md 可读，更不能证明 agent 会用这一份。
// 本文件把"注册成功"的判据换成**可复算的事实**：真实计数、每份字节数、失败原因。
//
// 另外两条纪律：
//   - **不写用户级目录**：provider 只从包内读，测试断言包内文件在测后未被改写；
//   - **遮蔽要说清**：rank 600 会被 rank 500/400 的同名副本遮蔽，describe() 必须
//     把这件事写成"本进程看不到，因此不能断言生效的是 bundled 版"，而不是默认成功。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Context } from '@deepseek-ai/cordis';
import { SkillRegistry, renderSkillContent } from '@deepseek-ai/dsh-skill';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SCRATCH_ROOT = join(REPO_ROOT, 'tmp', 'ob2-scratch');

/** 动态导入 host 入口（ESM，无构建依赖） */
async function loadHost() {
  return await import(pathToFileURL(join(REPO_ROOT, 'lib', 'index.js')).href);
}

/** 最小的 mock ctx：只提供本文件用到的 services */
function mockCtx() {
  const registered = [];
  const logs = { info: [], warn: [] };
  return {
    registered,
    logs,
    ctx: {
      logger: {
        info: (message) => logs.info.push(message),
        warn: (message) => logs.warn.push(message),
      },
      skills: {
        registerProvider: (factory) => registered.push(factory()),
      },
    },
  };
}

function scratch(label) {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  return mkdtempSync(join(SCRATCH_ROOT, `${label}-`));
}

test('OB2.5 注册后打印的是**真实可读计数**，不是常量', async () => {
  const host = await loadHost();
  const { ctx, registered, logs } = mockCtx();
  host.apply(ctx, {});

  assert.equal(registered.length, 1, 'apply 应注册恰好一个 provider');
  const provider = registered[0];
  assert.equal(provider.name, 'swarmops-bundled');

  // 异步探测：等一个 tick 让 probeSkills 落地。
  await new Promise((resolve) => setTimeout(resolve, 200));

  const all = [...logs.info, ...logs.warn].join('\n');
  assert.match(all, /readable \d+\/3/, '必须报"可读 N/3"，不是裸常量');
  // 每一份都要有独立的 locator 与字节数——证明是真读了文件。
  for (const name of ['batch-dispatch-dsh', 'session-log-watch-dsh', 'session-handoff']) {
    assert.ok(all.includes(`skill ok ${name}`), `缺少 ${name} 的真实探测行`);
  }
  assert.match(all, /bytes=\d+ chars=\d+/);
  // 遮蔽提示必须出现（不能默认"列表里看见三个 = 生效"）。
  assert.match(all, /shadowing: rank 600/);
  assert.match(all, /does NOT prove/);
});

test('OB2.5 provider.list()/get() 从包内真实读取；describe() 给出真实计数与遮蔽说明', async () => {
  const host = await loadHost();
  const { ctx, registered } = mockCtx();
  host.apply(ctx, {});
  const provider = registered[0];

  const listed = await provider.list();
  assert.equal(listed.length, 3);
  for (const item of listed) {
    assert.equal(item.provider, 'swarmops-bundled');
    assert.equal(item.source, 'bundled');
    assert.equal(item.rank, 600);
    assert.match(item.locator, /SKILL\.md$/);
  }

  const got = await provider.get({ name: 'session-log-watch-dsh' });
  assert.ok(got !== undefined);
  assert.ok(got.content.length > 1000, '内容应是真的 SKILL.md 正文');
  // 内容必须与仓库源本逐字一致（不写用户目录、不加工）。
  const source = readFileSync(join(REPO_ROOT, 'skills', 'session-log-watch-dsh', 'SKILL.md'), 'utf8');
  assert.equal(got.content, source);

  // 未知名字返回 undefined，不抛。
  assert.equal(await provider.get({ name: 'nope' }), undefined);

  const described = await provider.describe();
  assert.equal(described.declared, 3);
  assert.equal(described.readable, 3, 'describe 的 readable 必须是真实可读数量');
  assert.equal(described.rank, 600);
  assert.equal(described.shadowing.ours, 600);
  assert.match(described.shadowing.note, /rank 500/);
  assert.match(described.shadowing.note, /rank 400/);
  assert.match(described.shadowing.note, /不能断言/);
  assert.match(described.shadowing.howToCheck, /provider/);
});

test('首效入口：provider 目录资源经真实 dsh-skill registry/render API 可定位，正文 SHA 不变', async () => {
  const host = await loadHost();
  const { ctx, registered } = mockCtx();
  host.apply(ctx, {});
  // Use the installed public API, not a mock that simply tolerates extra fields.
  const registry = new SkillRegistry(new Context());
  const dispose = registry.registerProvider(() => registered[0]);
  try {
    const listed = await registry.list();
    assert.equal(listed.length, 3);
    for (const item of listed) {
      assert.ok(isAbsolute(item.path));
      assert.deepEqual(item.resourceBase, { kind: 'directory', path: dirname(item.path) });
      const loaded = await registry.get(item.name);
      assert.deepEqual(loaded.resourceBase, item.resourceBase);
      const source = readFileSync(item.path, 'utf8');
      assert.equal(loaded.content, source, 'resource metadata must not be injected into the core body');
      const rendered = renderSkillContent(loaded);
      assert.ok(rendered.includes(`Base directory for this skill: ${item.resourceBase.path}`));
      assert.match(rendered, /Load referenced resources only as needed/);
      const instructions = rendered.split('<skill_instructions>\n')[1].split('\n</skill_instructions>')[0];
      const sha = (body) => createHash('sha256').update(body, 'utf8').digest('hex');
      assert.equal(sha(instructions), sha(source), 'independent native body SHA must remain identical');
    }
    const batch = await registry.get('batch-dispatch-dsh');
    assert.match(batch.description, /用SwarmOps/);
    assert.match(batch.description, /不强制 Hello/);
    for (const file of ['demo.md', 'qa.md', 'incident-history.md']) {
      const resource = readFileSync(resolve(batch.resourceBase.path, 'resources', file), 'utf8');
      assert.ok(resource.length > 500, `${file}: actual package resource must be readable`);
      assert.ok(!batch.content.includes(resource), `${file}: must not be appended to loaded instructions`);
    }
    assert.ok(batch.content.length < 8000, 'short core budget is a static regression bound, not a runtime token guarantee');
    assert.ok(!batch.content.includes('## QA 测试模式'));
  } finally {
    dispose();
  }
});

test('provider 保留 legacy references 排序拼接，resources 不自动 append', async () => {
  const host = await loadHost();
  const dir = scratch('resource-contract');
  const root = join(dir, 'skills', 'batch-dispatch-dsh');
  mkdirSync(join(root, 'references'), { recursive: true });
  mkdirSync(join(root, 'resources'), { recursive: true });
  const core = '---\nname: batch-dispatch-dsh\n---\n\n# Core\n';
  writeFileSync(join(root, 'SKILL.md'), core, 'utf8');
  writeFileSync(join(root, 'references', 'b.md'), 'LEGACY B', 'utf8');
  writeFileSync(join(root, 'references', 'a.md'), 'LEGACY A', 'utf8');
  writeFileSync(join(root, 'resources', 'large.md'), 'OPTIONAL ONLY', 'utf8');
  const { ctx, registered } = mockCtx();
  host.apply(ctx, { skillsRoot: dir });
  const loaded = await registered[0].get({ name: 'batch-dispatch-dsh' });
  assert.equal(loaded.content, `${core}\n\n<!-- references/a.md -->\n\nLEGACY A\n\n<!-- references/b.md -->\n\nLEGACY B`);
  assert.ok(!loaded.content.includes('OPTIONAL ONLY'));
  assert.equal(readFileSync(resolve(loaded.resourceBase.path, 'resources/large.md'), 'utf8'), 'OPTIONAL ONLY');
  // Leave this small fixture in the workspace scratch area; never delete user data.
});

// 真机故障回归：宿主直接读取 skill.invocation.modelInvocable / userInvocable。
// 只验证文件可读和 provider 已注册，不能发现缺少调用策略导致的请求前崩溃。
test('bundled provider：三份技能的 list/get 都提供完整调用策略', async () => {
  const host = await loadHost();
  const { ctx, registered } = mockCtx();
  host.apply(ctx, {});
  const provider = registered[0];
  const listed = await provider.list();
  assert.equal(listed.length, 3);

  for (const item of listed) {
    const policy = { modelInvocable: true, userInvocable: true };
    assert.deepEqual(item.invocation, policy, `${item.name}: list 缺少调用策略`);
    const loaded = await provider.get(item);
    assert.ok(loaded, `${item.name}: get 必须返回技能`);
    assert.deepEqual(loaded.invocation, policy, `${item.name}: get 缺少调用策略`);
    assert.equal(loaded.provider, 'swarmops-bundled');
    assert.equal(loaded.content, readFileSync(item.locator, 'utf8'));
  }
});

test('bundled provider：按宿主访问方式筛选不崩溃，缺字段旧结构可复现故障', async () => {
  const host = await loadHost();
  const { ctx, registered } = mockCtx();
  host.apply(ctx, {});
  const listed = await registered[0].list();
  // 与已安装宿主 dsh-skill 的 isModelInvocable / isUserInvocable 一致，
  // 不加 optional chaining 掩盖 provider 的合同缺失。
  const modelVisible = listed.filter((skill) => skill.invocation.modelInvocable);
  const userVisible = listed.filter((skill) => skill.invocation.userInvocable);
  assert.equal(modelVisible.length, 3);
  assert.equal(userVisible.length, 3);

  const { invocation, ...legacy } = listed[0];
  assert.ok(invocation);
  assert.throws(() => [legacy].filter((skill) => skill.invocation.modelInvocable), {
    name: 'TypeError',
    message: /Cannot read properties of undefined.*modelInvocable/,
  });
});

test('OB2.5 缺文件时**不冒充成功**：list 少一份、describe 报 ok:false、stderr 警告', async () => {
  const host = await loadHost();
  const dir = scratch('skill-missing');
  // 造一个只有两份 SKILL.md 的假包根（skillsRoot 覆盖仅供测试）。
  for (const name of ['batch-dispatch-dsh', 'session-handoff']) {
    mkdirSync(join(dir, 'skills', name), { recursive: true });
    writeFileSync(join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n\n# ${name}\n`, 'utf8');
  }
  const { ctx, registered, logs } = mockCtx();
  host.apply(ctx, { skillsRoot: dir });
  const provider = registered[0];

  const listed = await provider.list();
  assert.equal(listed.length, 2, '缺的那份不得被广告');
  assert.deepEqual(listed.map((item) => item.name).sort(), ['batch-dispatch-dsh', 'session-handoff']);
  assert.ok(logs.warn.some((line) => line.includes('skipped 1 skill')), 'list 跳过的必须写进 warn');

  const described = await provider.describe();
  assert.equal(described.declared, 3);
  assert.equal(described.readable, 2);
  const missing = described.skills.find((item) => item.name === 'session-log-watch-dsh');
  assert.equal(missing.ok, false);
  assert.match(missing.error, /ENOENT/);

  rmSync(dir, { recursive: true, force: true });
});

test('OB2.5 空 SKILL.md 也算不可用（否则 agent 拿到空规程）', async () => {
  const host = await loadHost();
  const dir = scratch('skill-empty');
  for (const name of ['batch-dispatch-dsh', 'session-log-watch-dsh', 'session-handoff']) {
    mkdirSync(join(dir, 'skills', name), { recursive: true });
    writeFileSync(join(dir, 'skills', name, 'SKILL.md'), '   \n\n', 'utf8');
  }
  const { ctx, registered, logs } = mockCtx();
  host.apply(ctx, { skillsRoot: dir });
  await new Promise((resolve) => setTimeout(resolve, 200));

  const described = await registered[0].describe();
  assert.equal(described.readable, 0, '空白文件不得算作可读');
  assert.equal(described.skills.every((item) => item.empty === true), true);
  assert.ok(logs.warn.some((line) => line.includes('EMPTY')));

  rmSync(dir, { recursive: true, force: true });
});

test('OB2.5 注册失败不瘫宿主：registerProvider 抛错被接住，stderr 有 FAILED', async () => {
  const host = await loadHost();
  const logs = { info: [], warn: [] };
  const ctx = {
    logger: { info: (m) => logs.info.push(m), warn: (m) => logs.warn.push(m) },
    skills: {
      registerProvider: () => { throw new Error('skills service exploded'); },
    },
  };
  // 不得抛出——插件坏了是降级，不是宿主启动失败。
  assert.doesNotThrow(() => host.apply(ctx, {}));
  assert.ok(logs.warn.some((line) => line.includes('could not register bundled skills')));
});

test('OB2.5 不写用户级共用目录（红线 1）：包内源本在测后逐字未变', async () => {
  const host = await loadHost();
  const { ctx, registered } = mockCtx();
  const before = new Map();
  for (const name of ['batch-dispatch-dsh', 'session-log-watch-dsh', 'session-handoff']) {
    const file = join(REPO_ROOT, 'skills', name, 'SKILL.md');
    before.set(file, readFileSync(file, 'utf8'));
  }
  host.apply(ctx, {});
  const provider = registered[0];
  await provider.list();
  await provider.get({ name: 'batch-dispatch-dsh' });

  for (const [file, text] of before) {
    assert.equal(readFileSync(file, 'utf8'), text, `${file} 不得被 provider 改写`);
  }
  // provider 的 locator 全部落在包内 skills/ 下（不是 ~/.agents/skills）。
  const described = await provider.describe();
  for (const item of described.skills) {
    assert.ok(item.locator.startsWith(join(REPO_ROOT, 'skills')), `${item.name} 的 locator 应在包内`);
    assert.ok(!/\.agents[\\/]skills/.test(item.locator), `${item.name} 的 locator 不得指向用户级目录`);
  }
});
