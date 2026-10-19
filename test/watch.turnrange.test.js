/**
 * S1 测试：readTurnRange（定向闭区间正文 + 轮次终态回取）。
 *
 * 核心价值：relay 把终态锁在「冻结游标之后的**第一个** turn/end」，而 readLastTurn 取
 * 「**最新**轮」——两轮日志里两者分叉。本文件的第一个测试就是这条分叉的实证：
 * 同一次读取，定向形态拿到 completed@seq4，默认形态拿到 error@seq7。
 *
 * 全部走 writeSyntheticV4Log 合成日志（多帧 zstd），零真实 DSH 依赖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { readLastTurn, readTurnRange, WatchReadError } from '../dist/adapters/dsh/watch.js';
import { writeSyntheticV4Log, makeScratch } from './helpers.mjs';

/** 两轮 fixture（与 watch.lastturn 同构）：轮1 completed@seq4+正文，轮2 error@seq7+正文 */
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

const UUID = 'bbbbbbbb-cccc-4ddd-8eee-000000000001';

async function fixture(name) {
  const scratch = makeScratch(name);
  const cwd = join(scratch, 'proj');
  const dir = join(scratch, 'sessions', 'ws', `session-${UUID}`);
  await writeSyntheticV4Log(dir, { uuid: UUID, cwd, events: twoTurnEvents() });
  return { dir, cwd, id: `session-${UUID}` };
}

test('readTurnRange：定向取第一轮——relay 锁的那个终态轮，与 readLastTurn 的分叉实证', async () => {
  const { dir, cwd, id } = await fixture('turnrange-first');

  const r = await readTurnRange(dir, id, cwd, 1, 4);
  assert.equal(r.cwd, cwd);
  assert.equal(r.seqFrom, 1);
  assert.equal(r.seqTo, 4);
  // lastSeq 是日志真实末事件游标（7），不是请求终点（4）——调度者对账要用它
  assert.equal(r.lastSeq, 7);
  assert.equal(r.bodies.length, 1);
  assert.equal(r.bodies[0].text, '第一轮回复');
  assert.equal(r.turnEnd?.kind, 'completed');
  assert.equal(r.turnEnd?.seq, 4);

  // 同一次读取，默认形态落在另一段证据上：这正是必须提供定向形态的原因
  const last = await readLastTurn(dir, id, cwd);
  assert.equal(last.seqFrom, 5);
  assert.equal(last.lastTurnEnd?.kind, 'error');
  assert.notEqual(last.lastTurnEnd?.seq, r.turnEnd?.seq);
});

test('readTurnRange：区间内无 turn/end 时 turnEnd=null，正文照常回取', async () => {
  const { dir, cwd, id } = await fixture('turnrange-noterm');
  const r = await readTurnRange(dir, id, cwd, 2, 3);
  assert.equal(r.turnEnd, null);
  assert.equal(r.bodies.length, 1);
  assert.equal(r.bodies[0].seq, 3);
});

test('readTurnRange：跨两轮区间取区间内最后一个终态，两条正文按 seq 升序', async () => {
  const { dir, cwd, id } = await fixture('turnrange-span');
  const r = await readTurnRange(dir, id, cwd, 1, 7);
  assert.equal(r.bodies.length, 2);
  assert.deepEqual(r.bodies.map((b) => b.seq), [3, 6]);
  assert.equal(r.turnEnd?.seq, 7);
  assert.equal(r.turnEnd?.kind, 'error');
  // error 详情完整透出（与 readLastTurn 同口径）
  assert.equal(r.turnEnd?.reason?.error?.code, 'PI_AI_ERROR');
  assert.equal(r.turnEnd?.reason?.error?.message, 'boom');
});

test('readTurnRange：区间外事件不入结果（空区间 = 空正文 + 无终态）', async () => {
  const { dir, cwd, id } = await fixture('turnrange-empty');
  const r = await readTurnRange(dir, id, cwd, 0, 0);
  assert.equal(r.bodies.length, 0);
  assert.equal(r.turnEnd, null);
});

test('readTurnRange：参数校验——负数/非整数/区间倒置一律拒', async () => {
  const { dir, cwd, id } = await fixture('turnrange-badargs');
  const cases = [
    [-1, 3],
    [1.5, 3],
    [1, 2.5],
    [5, 4],
  ];
  for (const [from, to] of cases) {
    await assert.rejects(
      () => readTurnRange(dir, id, cwd, from, to),
      (err) => err instanceof WatchReadError,
      `seq ${from}~${to} 应被拒`,
    );
  }
});

test('readTurnRange：sessionId 双形态容错——裸 uuid 入参命中 session-<uuid> 目录', async () => {
  const { dir, cwd } = await fixture('turnrange-bareuuid');
  // 传裸 uuid，日志头是 session-<uuid>：内部须自动换形态重试（同 readLastTurn）
  const r = await readTurnRange(dir, UUID, cwd, 1, 4);
  assert.equal(r.bodies.length, 1);
  assert.equal(r.bodies[0].text, '第一轮回复');
  assert.equal(r.turnEnd?.kind, 'completed');
});
