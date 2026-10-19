/**
 * D39 测试：relay 上岗即遇挂起（WAITING_INPUT）→ 必须输出 RELAY_WAITING_INPUT 行并以 0 结束作业。
 * 这是"无论上岗时已挂起、还是看守中途弹卡片，watcher 都必然抓到"的合成实证：
 * 作业一结束，watcher 的 job_output 立即返回全量输出（含本行），不存在阻塞等待盲区。
 * 中途弹卡片场景由真实数据实测覆盖（B5：跑到约 5 分钟弹卡片，relay 检出即结束）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { spawnCli, writeSyntheticV4Log, makeScratch } from './helpers.mjs';

test('relay: 上岗即遇挂起 → RELAY_WAITING_INPUT 行 + exit 0 结束作业（D39）', async () => {
  const scratch = makeScratch('relay-waiting-input');
  const cwdA = join(scratch, 'projA');
  const uuid = '77777777-aaaa-4bbb-8ccc-000000000007';
  const dir = join(scratch, `session-${uuid}`);
  // 挂起 fixture（B5 实战形态）：turn/start + ask_user_question 未闭环 tool/call，之后无事件
  await writeSyntheticV4Log(dir, {
    uuid,
    cwd: cwdA,
    events: [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'ask_user_question', arguments: '{"questions":[]}' } },
    ],
  });
  const run = await spawnCli(
    ['watch', '--session-dir', dir, '--session-id', `session-${uuid}`, '--cwd', cwdA, '--after-seq', '-1', '--relay', '--relay-slice', '2', '--relay-total', '5'],
    {},
    { timeoutMs: 30000 },
  );
  assert.ok(run.stdout.includes('RELAY_BEGIN'), '应有 RELAY_BEGIN');
  assert.ok(run.stdout.includes('RELAY_WAITING_INPUT'), '上岗即挂起必须输出 RELAY_WAITING_INPUT（D39）');
  assert.equal(run.code, 0, '挂起交接以 0 结束作业（不是异常）');
  const line = run.stdout.split(/\r?\n/).find((l) => l.startsWith('RELAY_WAITING_INPUT '));
  assert.ok(line !== undefined);
  const payload = JSON.parse(line.slice('RELAY_WAITING_INPUT '.length));
  assert.equal(payload.after_seq, -1);
  assert.equal(payload.seq, 1, '挂起的 tool/call 事件 seq');
  assert.ok(payload.hops >= 1, '至少完成 1 棒');
  // 不得出现 wall_clock_limit（挂起必须被即时捕获，不是靠墙钟兜底）
  assert.ok(!run.stdout.includes('wall_clock_limit'), '挂起应即时结束，不得拖到墙钟');
});
