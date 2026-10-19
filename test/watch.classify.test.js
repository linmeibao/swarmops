/**
 * 3.5b 测试②：watch classify 七态单测 + parseWatchArgs 分级域校验（node:test，零网络零文件）。
 * 覆盖：TURN_END kind=completed/aborted/error 三 kind、WAITING_START、RUNNING、WAITING_INPUT（D37）、
 *       afterSeq 边界过滤、deadline (0,900] 分级域、idle-stall (0,870] 且 < deadline、默认值不变。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { classify, parseWatchArgs, WatchReadError } from '../dist/index.js';

/** v4 最小日志事件组（头 + 正文；classify 只看边界与游标，data 不参与） */
function makeEvents(bodies) {
  const header = { type: 'session', version: 4, id: 'session-u1', createdAt: 1760000000000, cwd: 'E:\\proj' };
  return [header, ...bodies.map((b, i) => ({ ...b, seq: i, time: 1760000000000 + 10 * (i + 1) }))];
}

test('classify: WAITING_START——afterSeq 之后无边界事件', () => {
  const events = makeEvents([
    { type: 'permission/preset', data: { preset: 'read-only' } },
    { type: 'turn/start', data: {} },
    { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
  ]);
  // 三事件 seq=0/1/2，afterSeq=2 → seq>2 无边界 → WAITING_START（旧 turn/end 已被游标住）
  const events2 = makeEvents([{ type: 'permission/preset', data: {} }]);
  assert.deepEqual(classify(events, 2), { status: 'WAITING_START', boundary: null });
  assert.deepEqual(classify(events2, -1), { status: 'WAITING_START', boundary: null });
});

test('classify: RUNNING——最新边界是 turn/start', () => {
  const events = makeEvents([
    { type: 'turn/start', data: {} },
    { type: 'user/message', data: {} },
  ]);
  const { status, boundary } = classify(events, -1);
  assert.equal(status, 'RUNNING');
  assert.equal(boundary.type, 'turn/start');
  assert.equal(boundary.seq, 0, '正文事件 seq 从 0 起（本机真实日志探针口径）');
});

test('classify: TURN_END kind=completed', () => {
  const events = makeEvents([
    { type: 'turn/start', data: {} },
    { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
  ]);
  const { status, boundary } = classify(events, -1);
  assert.equal(status, 'TURN_END kind=completed');
  assert.equal(boundary.kind, 'completed');
  assert.equal(boundary.type, 'turn/end');
});

test('classify: TURN_END kind=aborted', () => {
  const events = makeEvents([
    { type: 'turn/start', data: {} },
    { type: 'turn/end', data: { reason: { kind: 'aborted', reason: 'user_abort' } } },
  ]);
  const { status, boundary } = classify(events, -1);
  assert.equal(status, 'TURN_END kind=aborted');
  assert.equal(boundary.kind, 'aborted');
});

test('classify: TURN_END kind=error（SwarmOps 扩展，PI_AI_ERROR 形态）', () => {
  const events = makeEvents([
    { type: 'turn/start', data: {} },
    { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'PI_AI_ERROR', message: 'bad json' } } } },
  ]);
  const { status, boundary } = classify(events, -1);
  assert.equal(status, 'TURN_END kind=error');
  assert.equal(boundary.kind, 'error');
});

test('classify: afterSeq 过滤旧边界——旧 turn/end 不误判新轮结束，新 turn/start 判 RUNNING', () => {
  const events = makeEvents([
    { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
    { type: 'turn/start', data: {} },
  ]);
  // afterSeq=0（冻结在旧尾 seq=0）→ 只有新 turn/start(seq=1) 在 afterSeq 之后
  const { status, boundary } = classify(events, 0);
  assert.equal(status, 'RUNNING');
  assert.equal(boundary.seq, 1);
  // afterSeq=1（含住新 turn/start）→ 无更晚边界 → WAITING_START
  assert.deepEqual(classify(events, 1), { status: 'WAITING_START', boundary: null });
});

test('classify: 未知 turn/end reason.kind 抛 WatchReadError', () => {
  const events = makeEvents([
    { type: 'turn/end', data: { reason: { kind: 'mystery' } } },
  ]);
  assert.throws(() => classify(events, -1), WatchReadError);
});

test('classify: WAITING_INPUT——turn/start 后等待类工具未闭环 tool/call（D37，复刻 B4 弹卡片挂起实锤形态）', () => {
  // B4 日志 seq=55 实锤：第一阶段完成后 ask_user_question tool/call 无对应 tool/result，worker 停在此处
  const events = makeEvents([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: '{}' } },
    { type: 'tool/result', data: { turn: 1, step: 1, message: { role: 'tool', source: { kind: 'tool', callId: 'c1' }, toolCallId: 'c1', content: [] } } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 2, callId: 'c2', name: 'ask_user_question', arguments: '{"questions":[]}' } },
  ]);
  const { status, boundary } = classify(events, -1);
  assert.equal(status, 'WAITING_INPUT');
  assert.equal(boundary.type, 'turn/start');
});

test('classify: WAITING_INPUT——mid-term 派守无边界+未闭环卡片（2026-10-20 QA-R1-P1 修复：afterSeq 晚于本轮 turn/start）', () => {
  // QA-R1-P1 实证形态：分段看守在卡片挂起后补派（afterSeq=卡片 seq），本轮 turn/start
  // 早于 afterSeq → afterSeq 之后无任何边界事件。修复前 boundary===null 恒判 WAITING_START，
  // 挂起对检测隐身直到轮末（看守 afterSeq=141/154 双双漏报 S3/S4 挂起的实锤形态）。
  const events = makeEvents([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: '{}' } },
    { type: 'tool/result', data: { turn: 1, step: 1, message: { role: 'tool', source: { kind: 'tool', callId: 'c1' }, toolCallId: 'c1', content: [] } } },
    { type: 'tool/call', data: { turn: 1, step: 2, callId: 'c2', name: 'ask_user_question', arguments: '{"questions":[]}' } },
  ]);
  // seq：turn/start=0、pwsh=1、result=2、卡片=3；afterSeq=2 → 之后只剩卡片 tool/call，无边界
  const { status, boundary } = classify(events, 2);
  assert.equal(status, 'WAITING_INPUT');
  assert.equal(boundary, null);
  // 对照：无挂起的 mid-term 派守仍判 WAITING_START（不误报）
  const running = makeEvents([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: '{}' } },
  ]);
  assert.equal(classify(running, 0).status, 'WAITING_START');
});

test('classify: 白名单外工具未闭环不算挂起——pwsh 长命令执行中仍判 RUNNING（B4 5 分钟命令期间零事件）', () => {
  const events = makeEvents([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: '{}' } },
  ]);
  assert.equal(classify(events, -1).status, 'RUNNING');
});

test('classify: ask_user_question 闭环后恢复 RUNNING；终态优先于挂起态；afterSeq 过滤旧挂起', () => {
  // 闭环：tool/result 出现 → 不再挂起（用户答完卡片，worker 继续）
  const closed = makeEvents([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'ask_user_question', arguments: '{}' } },
    { type: 'tool/result', data: { turn: 1, step: 1, message: { role: 'tool', source: { kind: 'tool', callId: 'c1' }, toolCallId: 'c1', content: [] } } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
  ]);
  assert.equal(classify(closed, -1).status, 'RUNNING');
  // 终态优先：挂起未闭环但轮次已 turn/end → TURN_END（挂起态不得掩盖终态）
  const ended = makeEvents([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'ask_user_question', arguments: '{}' } },
    { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
  ]);
  assert.equal(classify(ended, -1).status, 'TURN_END kind=completed');
  // afterSeq 过滤：挂起的 tool/call（seq=1）被冻结值住、新轮 turn/start（seq=2）在冻结之后
  //   → 边界取新轮 start，旧挂起不得跨冻结误判（模拟"上轮遗留挂起已冻结 + 新轮开始"）
  const hanging = makeEvents([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'ask_user_question', arguments: '{}' } },
    { type: 'turn/start', data: { turn: 2 } },
  ]);
  assert.equal(classify(hanging, -1).status, 'WAITING_INPUT');
  assert.equal(classify(hanging, 1).status, 'RUNNING', '挂起事件在冻结值之前不得误判');
  // 多个等待调用：一个闭环一个未闭环 → 仍未闭环者算挂起
  const mixed = makeEvents([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'ask_user_question', arguments: '{}' } },
    { type: 'tool/result', data: { turn: 1, step: 1, message: { role: 'tool', source: { kind: 'tool', callId: 'c1' }, toolCallId: 'c1', content: [] } } },
    { type: 'tool/call', data: { turn: 1, step: 2, callId: 'c2', name: 'ask_user_question', arguments: '{}' } },
  ]);
  assert.equal(classify(mixed, -1).status, 'WAITING_INPUT');
});

test('parseWatchArgs: deadline 分级域——280 默认 / 900 上界过 / 900.01 拒 / 0 拒 / 负拒', () => {
  // 默认 280 不变（D7）
  const base = ['--session-dir', 'D', '--session-id', 'session-u1', '--cwd', 'C', '--once'];
  assert.equal(parseWatchArgs(base).args.deadline, 280);
  assert.equal(parseWatchArgs([...base, '--deadline', '280']).ok, true);
  assert.equal(parseWatchArgs([...base, '--deadline', '600']).ok, true);
  assert.equal(parseWatchArgs([...base, '--deadline', '900']).ok, true, '900 上界应放行');
  assert.equal(parseWatchArgs([...base, '--deadline', '900.01']).ok, false, '超 900 拒绝');
  assert.equal(parseWatchArgs([...base, '--deadline', '0']).ok, false);
  assert.equal(parseWatchArgs([...base, '--deadline', '-5']).ok, false);
  assert.equal(parseWatchArgs([...base, '--deadline', 'abc']).ok, false);
});

test('parseWatchArgs: idle-stall (0,870] 且 < deadline——870 过 / 871 拒 / >=deadline 拒 / 0=关闭过 / 默认 240 不变', () => {
  const base = ['--session-dir', 'D', '--session-id', 'session-u1', '--cwd', 'C', '--once'];
  assert.equal(parseWatchArgs(base).args.idleStall, 240, '默认 240 不变（D7）');
  // 870 上界只有在 deadline=900 时才可能放行（idle-stall 必须小于 deadline）
  assert.equal(parseWatchArgs([...base, '--deadline', '900', '--idle-stall', '870']).ok, true, '870 上界应放行');
  assert.equal(parseWatchArgs([...base, '--deadline', '900', '--idle-stall', '871']).ok, false, '超 870 拒绝');
  assert.equal(parseWatchArgs([...base, '--idle-stall', '0']).ok, true, '0=关闭放行');
  assert.equal(parseWatchArgs([...base, '--idle-stall', '-1']).ok, false);
  // idle-stall 必须小于 deadline：deadline 280 时 280/900 均拒
  assert.equal(parseWatchArgs([...base, '--idle-stall', '280']).ok, false, 'idle-stall=deadline 拒');
  assert.equal(parseWatchArgs([...base, '--idle-stall', '900']).ok, false);
  // deadline 放宽到 900 后，idle-stall 600 可用（长任务档）
  assert.equal(parseWatchArgs([...base, '--deadline', '900', '--idle-stall', '600']).ok, true, '900 档配 600 闲置阈值应放行');
  assert.equal(parseWatchArgs([...base, '--deadline', '900', '--idle-stall', '900']).ok, false, 'idle-stall=deadline 拒');
});

test('parseWatchArgs: stall 域（2026-10-20 QA-R5 停滞底盘）——0=关闭过 / 870 过 / 871 拒 / -1 拒 / 默认 180', () => {
  const base = ['--session-dir', 'D', '--session-id', 'session-u1', '--cwd', 'C', '--once'];
  assert.equal(parseWatchArgs(base).args.stall, 180, '默认 180 秒');
  assert.equal(parseWatchArgs([...base, '--stall', '0']).ok, true, '0=关闭放行');
  assert.equal(parseWatchArgs([...base, '--stall', '870']).ok, true, '870 上界放行');
  assert.equal(parseWatchArgs([...base, '--stall', '871']).ok, false, '超 870 拒绝');
  assert.equal(parseWatchArgs([...base, '--stall', '-1']).ok, false, '负值拒绝');
  // relay 模式 stall 不强制关闭（与 idle-stall 相反：stall 有未闭环 call 豁免，不会误截静默长任务）
  const relayStall = parseWatchArgs([...base.filter((a) => a !== '--once'), '--after-seq', '0', '--relay', '--relay-slice', '2', '--relay-total', '4']);
  assert.equal(relayStall.ok && relayStall.args.stall, 180, 'relay 模式 stall 保持默认 180');
});

test('parseWatchArgs: interval 域不变 (0,20]、after-seq/必填语义不变（D7 回归）', () => {
  const base = ['--session-dir', 'D', '--session-id', 'session-u1', '--cwd', 'C', '--once'];
  assert.equal(parseWatchArgs(base).args.interval, 20);
  assert.equal(parseWatchArgs([...base, '--interval', '20']).ok, true);
  assert.equal(parseWatchArgs([...base, '--interval', '20.5']).ok, false);
  // 持续监控仍必须显式 after-seq
  const persistent = ['--session-dir', 'D', '--session-id', 'session-u1', '--cwd', 'C'];
  const parsed = parseWatchArgs(persistent);
  assert.equal(parsed.ok, false);
  // --once 缺省 afterSeq=-1
  assert.equal(parseWatchArgs(base).args.afterSeq, -1);
});

test('parseWatchArgs: relay 默认单棒300秒/总墙钟2400秒；游标必传、边界不可越', () => {
  const base = ['--session-dir', 'D', '--session-id', 'session-u1', '--cwd', 'C', '--after-seq', '10', '--relay'];
  const parsed = parseWatchArgs(base);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.args.relaySlice, 300);
    assert.equal(parsed.args.relayTotal, 2400);
    assert.equal(parsed.args.idleStall, 0, 'relay 默认关闭短于5分钟棒界的 idle-stall');
    assert.equal(parsed.args.afterSeq, 10);
  }
  assert.equal(parseWatchArgs(['--session-dir', 'D', '--session-id', 'S', '--cwd', 'C', '--relay']).ok, false, '持续 relay 必须显式冻结游标');
  assert.equal(parseWatchArgs([...base, '--once']).ok, false, '--relay 与 --once 不兼容');
  assert.equal(parseWatchArgs([...base, '--deadline', '300']).ok, false, '--relay 与 --deadline 不混用');
  assert.equal(parseWatchArgs([...base, '--relay-slice', '301']).ok, false, '单棒上限300秒');
  assert.equal(parseWatchArgs([...base, '--relay-slice', '0']).ok, false);
  assert.equal(parseWatchArgs([...base, '--relay-total', '2401']).ok, false, '总墙钟上限2400秒');
  assert.equal(parseWatchArgs([...base, '--relay-slice', '120', '--relay-total', '60']).ok, false, '总墙钟不得短于单棒');
  assert.equal(parseWatchArgs([...base, '--relay-slice', '1', '--relay-total', '3', '--idle-stall', '0']).ok, true, '测试档短时配置应放行');
  assert.equal(parseWatchArgs(['--session-dir', 'D', '--session-id', 'S', '--cwd', 'C', '--after-seq', '0', '--relay-slice', '1']).ok, false, 'relay 子参数须配 --relay');
});
