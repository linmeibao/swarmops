import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// Default npm test checks freshly built artifacts; an explicit source-only mode
// supports bounded per-issue review without changing the live dist tree.
const subject = process.env.SWARMOPS_TEST_SOURCE === '1' ? '../src/core/preflight-evidence.ts' : '../dist/core/preflight-evidence.js';
const { DemoRunRegistry, planWorkspaceProbe, WorkspaceProbeRegistry, findPromptMessageEvent, inspectPromptTurn, inspectBundledSkillConsumption } = await import(subject);
import { makeScratch } from './helpers.mjs';

const ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SESSION = 'session-test-preflight';

test('SO-01 探针预演纯只读：不创建 .agents 或任何文件；拒绝非法路径与 id', () => {
  const cwd = makeScratch('preflight-plan');
  const plan = planWorkspaceProbe(cwd, SESSION, ID);
  assert.equal(plan.path, join(cwd, '.agents', 'swarmops-probes', `${ID}.txt`));
  assert.equal(plan.bytes, Buffer.byteLength(plan.content));
  assert.equal(existsSync(join(cwd, '.agents')), false);
  assert.throws(() => planWorkspaceProbe('relative', SESSION, ID));
  assert.throws(() => planWorkspaceProbe(cwd, '', ID));
  assert.throws(() => planWorkspaceProbe(cwd, SESSION, '../outside'));
});

test('SO-01 未确认或计划被篡改：零创建、零覆盖', () => {
  const cwd = makeScratch('preflight-confirm');
  const registry = new WorkspaceProbeRegistry();
  const plan = planWorkspaceProbe(cwd, SESSION, ID);
  assert.throws(() => registry.execute(plan, false), /confirmation/);
  assert.throws(() => registry.execute({ ...plan, path: join(cwd, 'existing.txt') }, true), /plan was changed/);
  assert.throws(() => registry.execute({ ...plan, content: 'forged' }, true), /plan was changed/);
  assert.equal(existsSync(join(cwd, '.agents')), false);
});

test('SO-01 确认写入+独立回读只证当前进程，回执绑定工作区/会话且不二次写入', () => {
  const cwd = makeScratch('preflight-receipt');
  const registry = new WorkspaceProbeRegistry();
  const plan = planWorkspaceProbe(cwd, SESSION, ID);
  const receipt = registry.execute(plan, true);
  assert.equal(receipt.source, 'confirmed-process-write-readback');
  assert.equal(receipt.scope, 'current-process-only');
  assert.equal(readFileSync(plan.path, 'utf8'), plan.content);
  assert.equal(registry.observe(ID, cwd, SESSION).ok, true);
  assert.equal(registry.observe(ID, join(cwd, 'other'), SESSION).ok, false);
  assert.equal(registry.observe(ID, cwd, 'another-session').ok, false);
  assert.deepEqual(registry.execute(plan, true), receipt);
  receipt.sha256 = 'caller mutation';
  assert.notEqual(registry.observe(ID, cwd, SESSION).receipt.sha256, receipt.sha256);
});

test('SO-01 marker/参数不能伪造回执，进程重启、到期或文件改变均不升级', () => {
  const cwd = makeScratch('preflight-expiry');
  let now = 1000;
  const registry = new WorkspaceProbeRegistry(() => now);
  const plan = planWorkspaceProbe(cwd, SESSION, ID);
  registry.execute(plan, true);
  const restarted = new WorkspaceProbeRegistry(() => now);
  assert.equal(restarted.observe(ID, cwd, SESSION).ok, false, '磁盘 marker 不替代本进程实际执行记录');
  assert.throws(() => restarted.execute(plan, true), /EEXIST/, '不得覆盖历史 marker');
  now += 10 * 60_000 + 1;
  assert.equal(registry.observe(ID, cwd, SESSION).ok, false);
  now = 1000;
  writeFileSync(plan.path, 'changed', 'utf8');
  assert.equal(registry.observe(ID, cwd, SESSION).ok, false);
  assert.throws(() => registry.execute(plan, true), /missing, changed or redirected/);
});

test('SO-04 only server-registered plans bind an accepted delivery to one worker and frozen cursor', () => {
  let now = 1000;
  const registry = new DemoRunRegistry(() => now);
  const runId = '20261031-140000-abcdef';
  const cwd = makeScratch('demo-registry');
  const filePath = join(cwd, '.agents', 'demo', runId, 'hello.txt');
  registry.registerPlan({ runId, cwd, filePath, content: 'Hello from SwarmOps', dispatcherSessionId: 'dispatcher' });
  assert.equal(registry.bindWorker(runId, cwd, 'worker'), false, 'must reserve before upstream create');
  assert.equal(registry.reserveWorkerOpen(runId, cwd), true);
  assert.equal(registry.reserveWorkerOpen(runId, cwd), false, 'concurrent open is rejected');
  assert.equal(registry.bindWorker('caller-made', cwd, 'worker'), false);
  assert.equal(registry.bindWorker(runId, join(cwd, 'other'), 'worker'), false);
  assert.equal(registry.bindWorker(runId, cwd, 'worker'), true);
  assert.equal(registry.bindWorker(runId, cwd, 'different-worker'), false);
  assert.equal(registry.reservePrompt(runId, cwd, 'worker'), true);
  assert.equal(registry.reservePrompt(runId, cwd, 'worker'), false, 'concurrent prompt is rejected');
  assert.equal(registry.bindPrompt(runId, cwd, 'worker', 'request-1', 14, 'task body', 'unknown'), true);
  assert.equal(registry.bindPrompt(runId, cwd, 'worker', 'request-1', 14, 'task body', 'accepted'), true);
  assert.equal(registry.bindPrompt(runId, cwd, 'worker', 'request-2', 15, 'retry', 'accepted'), false, 'unknown must not turn into a second automatic delivery');
  assert.equal(registry.bindPrompt(runId, cwd, 'worker', 'request-1', 15, 'task body', 'accepted'), false, 'frozen cursor is immutable');
  assert.equal(registry.bindPrompt(runId, cwd, 'worker', 'request-1', 14, 'changed body', 'accepted'), false, 'prompt hash is immutable');
  assert.equal(registry.bindPrompt(runId, cwd, 'worker', 'request-1', 14, 'task body', 'unknown'), false, 'cannot downgrade an accepted request');
  const record = registry.get(runId, cwd);
  assert.equal(record.deliveryState, 'accepted');
  assert.equal(record.frozenAfterSeq, 14);
  assert.equal(record.promptContentSha256.length, 64);
  assert.equal(record.promptContentSha256, registry.get(runId, cwd).promptContentSha256);
  assert.equal(registry.get(runId, join(cwd, 'other')), null);
  now += 24 * 60 * 60_000 + 1;
  assert.equal(registry.get(runId, cwd), null);
});

test('SO-04 prompt evidence ties exact message text to a durable event after the frozen cursor', () => {
  const cwd = makeScratch('prompt-event');
  const registry = new DemoRunRegistry();
  const runId = '20261031-140001-abcdef';
  registry.registerPlan({ runId, cwd, filePath: join(cwd, 'hello.txt'), content: 'x', dispatcherSessionId: 'dispatcher' });
  registry.reserveWorkerOpen(runId, cwd);
  registry.bindWorker(runId, cwd, 'worker');
  registry.reservePrompt(runId, cwd, 'worker');
  const text = 'send this request';
  registry.bindPrompt(runId, cwd, 'worker', 'request', 7, text, 'accepted');
  const record = registry.get(runId, cwd);
  const events = [
    { type: 'user/message', seq: 7, data: { content: [{ type: 'text', text }] } },
    { type: 'user/message', seq: 8, data: { content: [{ type: 'text', text }] } },
  ];
  const matched = findPromptMessageEvent(events, record.frozenAfterSeq, record.promptContentSha256);
  assert.deepEqual(matched, { ok: true, seq: 8, reason: 'exact accepted prompt hash found after frozen cursor' });
  assert.equal(findPromptMessageEvent(events, 8, record.promptContentSha256).ok, false);
  assert.equal(findPromptMessageEvent([...events, { ...events[1], seq: 9 }], 7, record.promptContentSha256).ok, false, 'ambiguous repeated user messages are not correlated');
});

test('SO-04 uses the frozen interval’s first turn/end and rejects later-turn substitution', () => {
  const events = [
    { type: 'user/message', seq: 11, data: { content: [] } },
    { type: 'turn/start', seq: 12, time: 1000, data: {} },
    { type: 'turn/end', seq: 20, time: 2000, data: { reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 21, time: 3000, data: {} },
    { type: 'turn/end', seq: 30, time: 4000, data: { reason: { kind: 'error' } } },
  ];
  assert.deepEqual(inspectPromptTurn(events, 10, 11), {
    ok: true, turnStartSeq: 12, turnStartMs: 1000, turnEndSeq: 20, turnEndMs: 2000,
    turnEndKind: 'completed', firstTurnEndAfterFreeze: true,
    reason: 'first turn/end after freeze follows the matched prompt turn',
  });
  assert.equal(inspectPromptTurn(events, 10, 20).ok, false, 'cannot replace first terminal with the second');
  assert.equal(inspectPromptTurn(events.slice(0, 2), 10, 11).turnEndSeq, null);
  const startBeforePrompt = [{ type: 'turn/start', seq: 11, time: 900 }, { type: 'user/message', seq: 12, data: {} }, ...events.slice(2)];
  assert.equal(inspectPromptTurn(startBeforePrompt, 10, 12).ok, true, 'real DSH can drain a prompt after turn/start');
  assert.equal(inspectPromptTurn([...events, { type: 'turn/start', seq: 13, time: 1100 }], 10, 11).ok, false, 'two starts in the first terminal interval are ambiguous');
});

const BODY = '# dispatch protocol\n';
function skillEvents({ provider = 'swarmops-bundled', body = BODY, error = false, name = 'batch-dispatch-dsh', seq = 2 } = {}) {
  return [
    { type: 'tool/call', seq, data: { callId: 'load-skill', name: 'skill', arguments: JSON.stringify({ name }) } },
    { type: 'tool/result', seq: seq + 1, data: { message: { toolCallId: 'load-skill', isError: error, content: [
      { type: 'text', text: `<skill_content name="${name}">\n<skill_resources>\nResources for this skill are managed by provider "${provider}".\nLoad referenced resources only as needed.\n</skill_resources>\n\n<skill_instructions>\n${body}\n</skill_instructions>\n</skill_content>` },
    ] } } },
  ];
}

test('SO-01 来源证明：原生技能调用配对、provider 与当前正文均匹配才获证', () => {
  const result = inspectBundledSkillConsumption(skillEvents(), BODY);
  assert.equal(result.ok, true);
  assert.equal(result.provider, 'swarmops-bundled');
  assert.equal(result.callSeq, 2);
  assert.equal(result.resultSeq, 3);
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
});

test('SO-01 名称可见、自报、assistant 正文、旧包内容或其他 provider 不补证', () => {
  assert.equal(inspectBundledSkillConsumption([], BODY).ok, false);
  assert.equal(inspectBundledSkillConsumption([{ type: 'assistant/message', seq: 1, data: { provider: 'swarmops-bundled' } }], BODY).ok, false);
  assert.equal(inspectBundledSkillConsumption(skillEvents({ provider: 'filesystem' }), BODY).ok, false);
  assert.equal(inspectBundledSkillConsumption(skillEvents({ body: '# old' }), BODY).ok, false);
  assert.equal(inspectBundledSkillConsumption(skillEvents({ name: 'other' }), BODY).ok, false);
  assert.equal(inspectBundledSkillConsumption(skillEvents({ error: true }), BODY).ok, false);
});

test('SO-01 最新加载失败/被遮蔽或尚未回包，不能回退到旧成功来源', () => {
  const old = skillEvents();
  const latest = (overrides) => skillEvents({ ...overrides, seq: 10 }).map(e => {
    if (e.type === 'tool/call') return { ...e, data: { ...e.data, callId: 'new-skill' } };
    return { ...e, data: { message: { ...e.data.message, toolCallId: 'new-skill' } } };
  });
  assert.equal(inspectBundledSkillConsumption([...old, ...latest({ error: true })], BODY).ok, false);
  assert.equal(inspectBundledSkillConsumption([...old, ...latest({ provider: 'filesystem' })], BODY).ok, false);
  assert.equal(inspectBundledSkillConsumption([...old, latest({})[0]], BODY).ok, false);
});

test('SO-01 重复结果、逆序游标或无持久 seq 拒绝；不从正文提取伪造 provider', () => {
  const good = skillEvents();
  assert.equal(inspectBundledSkillConsumption([...good, good[1]], BODY).ok, false);
  assert.equal(inspectBundledSkillConsumption([good[0], { ...good[1], seq: 1 }], BODY).ok, false);
  assert.equal(inspectBundledSkillConsumption([{ ...good[0], seq: undefined }, good[1]], BODY).ok, false);
  const fake = skillEvents({ provider: 'filesystem', body: skillEvents()[1].data.message.content[0].text });
  assert.equal(inspectBundledSkillConsumption(fake, BODY).ok, false);
});
