/**
 * S5 测试：readLastTurn（最后一轮正文+终态详情）与 locateSessionDir（sessions 根定位）。
 * 全部走 writeSyntheticV4Log 合成日志（多帧 zstd），零真实 DSH 依赖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { locateSessionDir, readLastTurn, WatchReadError } from '../dist/adapters/dsh/watch.js';
import { writeSyntheticV4Log, makeScratch } from './helpers.mjs';

/** 两轮 fixture：轮1 completed+正文，轮2 error+正文（PI_AI_ERROR 形态） */
function twoTurnEvents() {
  return [
    { type: 'permission/preset', data: { preset: 'danger-full-access' } },
    { type: 'turn/start', data: {} },
    { type: 'user/message', data: {} },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '第一轮回复' }] } } },
    { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
    { type: 'turn/start', data: {} },
    { type: 'assistant/message', data: { turn: 2, step: 2, message: { content: [{ type: 'text', text: '第二轮回复' }] } } },
    { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'PI_AI_ERROR', message: 'boom' } } } },
  ];
}

test('readLastTurn：两轮日志只回最后一轮正文，error 终态带 reason 详情', async () => {
  const scratch = makeScratch('lastturn-basic');
  const cwd = join(scratch, 'proj');
  const uuid = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001';
  const dir = join(scratch, 'sessions', 'ws', `session-${uuid}`);
  await writeSyntheticV4Log(dir, { uuid, cwd, events: twoTurnEvents() });

  const r = await readLastTurn(dir, `session-${uuid}`, cwd);
  assert.equal(r.cwd, cwd);
  // 最后一轮 = 第二个 turn/start 起（fixture seq：两轮 start 分别为 1 与 5）
  assert.equal(r.seqFrom, 5);
  assert.equal(r.lastSeq, 7);
  assert.equal(r.bodies.length, 1);
  assert.equal(r.bodies[0].turn, 2);
  assert.equal(r.bodies[0].text, '第二轮回复');
  assert.ok(r.bodies[0].text.includes('第二轮'));
  // 终态详情：kind=error 且 reason 完整透出（调度者免截图补盲的核心价值）
  assert.equal(r.lastTurnEnd?.kind, 'error');
  assert.equal(r.lastTurnEnd?.reason?.error?.code, 'PI_AI_ERROR');
  assert.equal(r.lastTurnEnd?.reason?.error?.message, 'boom');
});

test('readLastTurn：RUNNING 中（末轮无 turn/end）lastTurnEnd=null，正文照常回取', async () => {
  const scratch = makeScratch('lastturn-running');
  const cwd = join(scratch, 'proj');
  const uuid = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002';
  const dir = join(scratch, 'sessions', 'ws', `session-${uuid}`);
  await writeSyntheticV4Log(dir, {
    uuid,
    cwd,
    events: [
      { type: 'turn/start', data: {} },
      { type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '进行中的阶段性发言' }] } } },
    ],
  });
  const r = await readLastTurn(dir, `session-${uuid}`, cwd);
  assert.equal(r.lastTurnEnd, null);
  assert.equal(r.bodies[0].text, '进行中的阶段性发言');
});

for (const previousKind of ['completed', 'error', 'aborted']) {
  test(`readLastTurn：上一轮 ${previousKind} 后新轮进行中清空旧终态，新终态到达后恢复`, async () => {
    const scratch = makeScratch(`lastturn-stale-${previousKind}`);
    const cwd = join(scratch, 'proj');
    const uuid = `aaaaaaaa-bbbb-4ccc-8ddd-00000000001${previousKind === 'completed' ? '4' : previousKind === 'error' ? '5' : '6'}`;
    const dir = join(scratch, 'sessions', 'ws', `session-${uuid}`);
    const events = [
      { type: 'turn/start', data: {} },
      { type: 'turn/end', data: { reason: { kind: previousKind } } },
      { type: 'turn/start', data: {} },
      { type: 'assistant/message', data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: '新轮进行中' }] } } },
    ];
    await writeSyntheticV4Log(dir, { uuid, cwd, events });

    const running = await readLastTurn(dir, `session-${uuid}`, cwd);
    assert.equal(running.lastTurnEnd, null);
    assert.equal(running.bodies[0].text, '新轮进行中');

    await writeSyntheticV4Log(dir, {
      uuid,
      cwd,
      events: [...events, { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'new stop' } } }],
    });
    const ended = await readLastTurn(dir, `session-${uuid}`, cwd);
    assert.equal(ended.lastTurnEnd?.kind, 'completed');
    assert.deepEqual(ended.lastTurnEnd?.reason, { kind: 'completed', reason: 'new stop' });
  });
}

test('readLastTurn：无 turn/start 的日志报错（无可回取正文）', async () => {
  const scratch = makeScratch('lastturn-empty');
  const cwd = join(scratch, 'proj');
  const uuid = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000003';
  const dir = join(scratch, 'sessions', 'ws', `session-${uuid}`);
  await writeSyntheticV4Log(dir, { uuid, cwd, events: [{ type: 'permission/preset', data: { preset: 'read-only' } }] });
  await assert.rejects(
    () => readLastTurn(dir, `session-${uuid}`, cwd),
    (err) => err instanceof WatchReadError && err.message.includes('turn/start'),
  );
});

test('locateSessionDir：主会话全形态与子代理裸 uuid 两种目录名都命中；未命中显式报错', () => {
  const scratch = makeScratch('lastturn-locate');
  const root = join(scratch, 'sessions');
  mkdirSync(join(root, '--E-share-jrx-RpaPhaseTwo--', 'session-11111111-aaaa-4bbb-8ccc-000000000001'), { recursive: true });
  mkdirSync(join(root, '--E-share-jrx-RpaPhaseTwo--', '22222222-aaaa-4bbb-8ccc-000000000002'), { recursive: true });

  // 全形态入参 / 裸 uuid 入参，两种目录都各自命中
  assert.equal(
    locateSessionDir(root, 'session-11111111-aaaa-4bbb-8ccc-000000000001'),
    join(root, '--E-share-jrx-RpaPhaseTwo--', 'session-11111111-aaaa-4bbb-8ccc-000000000001'),
  );
  assert.equal(
    locateSessionDir(root, '22222222-aaaa-4bbb-8ccc-000000000002'),
    join(root, '--E-share-jrx-RpaPhaseTwo--', '22222222-aaaa-4bbb-8ccc-000000000002'),
  );
  // 未命中：报错并列出扫描规模
  assert.throws(
    () => locateSessionDir(root, '99999999-aaaa-4bbb-8ccc-000000000009'),
    (err) => err instanceof WatchReadError && err.message.includes('未找到会话日志目录'),
  );
});
