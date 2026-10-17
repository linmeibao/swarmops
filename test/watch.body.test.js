/**
 * S1 反哺测试：readBodies 轮次正文回查 + parseWatchArgs body 参数校验（node:test）。
 * 覆盖：区间过滤（闭区间）、assistant/message 正文提取（content[] text 拼接）、
 * 结构漂移防御（message/content 缺失 → text=''）、user/message 不入 body、
 * 非负整数校验、seqTo>=seqFrom、成对提供、仅 --once 形态。
 * 零网络；文件用 mkdtemp 临时 v4.jsonl（非 zstd 形态，免原生依赖）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseWatchArgs, readBodies, WatchReadError } from '../dist/index.js';

/** 构造临时 v4 日志（events 为正文事件数组，seq 自动 0 起；返回会话日志目录） */
function makeLog(events) {
  const dir = mkdtempSync(join(tmpdir(), 'swarmops-body-'));
  const header = { type: 'session', version: 4, id: 'session-u1', createdAt: 1760000000000, cwd: 'E:\\proj' };
  const lines = [header, ...events.map((e, i) => ({ ...e, seq: i, time: 1760000000000 + 10 * (i + 1) }))];
  writeFileSync(join(dir, 'session.v4.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return dir;
}

const CWD = 'E:\\proj';
const SID = 'session-u1';

/** 一条 assistant/message 事件（content text 块形态按实探样本） */
function assistant(seqData, text) {
  return {
    type: 'assistant/message',
    data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } },
    ...seqData,
  };
}

test('readBodies: 区间过滤与正文提取（闭区间，text 块拼接）', async () => {
  const dir = makeLog([
    { type: 'turn/start', data: {} },
    assistant({}, '第一条复述'),
    { type: 'tool/call', data: { name: 'read', arguments: '{}' } },
    assistant({}, '第二条复述A'),
    { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
    assistant({}, '区间外的第三条'),
  ]);
  try {
    // 事件 seq：0=turn/start 1=assistant 2=tool 3=assistant 4=turn/end 5=assistant
    const bodies = await readBodies(dir, SID, CWD, 0, 4);
    assert.deepEqual(
      bodies.map((b) => b.text),
      ['第一条复述', '第二条复述A'],
      '闭区间 [0,4] 内仅两条 assistant 正文',
    );
    assert.deepEqual(bodies.map((b) => b.seq), [1, 3]);
    assert.equal(bodies[0].chars, 5);
    assert.equal(bodies[0].turn, 1);
    assert.equal(bodies[0].step, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readBodies: 多 text 块按序拼接 + 空 assistant 事件 text 为空串', async () => {
  const dir = makeLog([
    {
      type: 'assistant/message',
      data: {
        turn: 2,
        step: 3,
        message: { role: 'assistant', content: [{ type: 'text', text: '甲' }, { type: 'tool_use', text: 'x' }, { type: 'text', text: '乙' }] },
      },
    },
    { type: 'assistant/message', data: { turn: 2, step: 4, message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1' }] } } },
  ]);
  try {
    const bodies = await readBodies(dir, SID, CWD, 0, 1);
    assert.equal(bodies[0].text, '甲\n乙', 'text 块按序 join，非 text 块跳过');
    assert.equal(bodies[1].text, '', '无 text 块 → 空串（chars=0 为结构信号）');
    assert.equal(bodies[1].chars, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readBodies: 结构漂移防御——message/content 缺失不炸，text=""', async () => {
  const dir = makeLog([
    { type: 'assistant/message', data: { turn: 1, step: 1 } },
    { type: 'assistant/message', data: { message: { role: 'assistant', content: '不是数组' } } },
    { type: 'assistant/message', data: { message: null } },
  ]);
  try {
    const bodies = await readBodies(dir, SID, CWD, 0, 2);
    assert.equal(bodies.length, 3);
    assert.ok(bodies.every((b) => b.text === '' && b.chars === 0));
    assert.equal(bodies[2].turn, null, 'turn 缺失 → null');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readBodies: user/message 与边界事件不入 body', async () => {
  const dir = makeLog([
    { type: 'user/message', data: { content: [{ type: 'text', text: '总调度的指令' }] } },
    { type: 'turn/start', data: {} },
    assistant({}, '只有我在 body 里'),
  ]);
  try {
    const bodies = await readBodies(dir, SID, CWD, 0, 2);
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].text, '只有我在 body 里');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readBodies: 参数校验——负数/非整数/区间倒置', async () => {
  const dir = makeLog([assistant({}, 'x')]);
  try {
    await assert.rejects(() => readBodies(dir, SID, CWD, -1, 5), WatchReadError);
    await assert.rejects(() => readBodies(dir, SID, CWD, 0.5, 5), WatchReadError);
    await assert.rejects(() => readBodies(dir, SID, CWD, 5, 1), WatchReadError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseWatchArgs: body 参数校验（成对/to>=from/仅 --once）', () => {
  const base = ['--session-dir', 'D', '--session-id', 'S', '--cwd', 'C'];
  // 成对缺失
  assert.equal(parseWatchArgs([...base, '--once', '--seq-from', '1']).ok, false);
  assert.equal(parseWatchArgs([...base, '--once', '--seq-to', '1']).ok, false);
  // to < from
  assert.equal(parseWatchArgs([...base, '--once', '--seq-from', '9', '--seq-to', '3']).ok, false);
  // 非 --once 形态拒绝（持续看守证词流不含正文）
  assert.equal(
    parseWatchArgs([...base, '--after-seq', '5', '--seq-from', '1', '--seq-to', '2']).ok,
    false,
  );
  // 非负整数
  assert.equal(parseWatchArgs([...base, '--once', '--seq-from', '-1', '--seq-to', '2']).ok, false);
  // 合法：--once + 闭区间
  const ok = parseWatchArgs([...base, '--once', '--seq-from', '10', '--seq-to', '43']);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.args.seqFrom, 10);
    assert.equal(ok.args.seqTo, 43);
  }
  // 不传 body 参数：字段缺省 undefined（D7 旧参数行为零变化）
  const plain = parseWatchArgs([...base, '--once']);
  if (plain.ok) {
    assert.equal(plain.args.seqFrom, undefined);
    assert.equal(plain.args.seqTo, undefined);
  }
});
