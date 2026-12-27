import test from 'node:test';
import assert from 'node:assert/strict';
const subject = process.env.SWARMOPS_TEST_SOURCE === '1' ? '../src/core/watcher-evidence.ts' : '../dist/core/watcher-evidence.js';
const { inspectWatcherEvidence } = await import(subject);
const WATCHER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const WORKER = 'session-11111111-2222-4333-8444-555555555555';
const COMMAND = "formal package launcher --session-id 'locked' --after-seq '9' --relay; exit $LASTEXITCODE";
function call(name, args, seq, id, time = 200) { return { type: 'tool/call', seq, time, data: { name, callId: id, arguments: JSON.stringify(args) } }; }
function result(id, text, seq, time = 210) { return { type: 'tool/result', seq, time, data: { message: { toolCallId: id, isError: false, content: [{ type: 'text', text }] } } }; }
function fixture(kind = 'completed', shell = 'powershell') {
  const protocol = kind === 'completed' ? 'RELAY_END' : 'RELAY_STOP';
  const tool = shell === 'powershell' ? 'pwsh' : 'bash';
  const jobId = tool === 'pwsh' ? 'pwsh-42' : 'bash-02e816ab80424a10';
  const command = shell === 'powershell' ? COMMAND : "env 'ELECTRON_RUN_AS_NODE=1' '/Applications/DSH Desktop.app/Contents/MacOS/DSH Desktop' '/installed/cli.js' watch --relay";
  const exit = kind === 'error' ? 1 : 0;
  const output = [
    'RELAY_BEGIN ' + JSON.stringify({ session_id: WORKER, after_seq: 9, started_at_ms: 200 }),
    protocol + ' ' + JSON.stringify({ reason: `turn_end_${kind}`, after_seq: 9, turn_end_seq: 20 }),
    `[status: completed, exit code: ${exit}]`,
  ].join('\n');
  return {
    dispatcherEvents: [call('subagent', { prompt: `Run exactly: ${command}` }, 1, 'dispatch', 100), result('dispatch', `Subagent id: ${WATCHER}`, 2, 201)],
    watcherEvents: [
      call(tool, { command, run_in_background: true }, 1, 'launch'),
      result('launch', `Started background job ${jobId}`, 2),
      call('job_output', { job_id: jobId, wait: true }, 3, 'output'),
      result('output', output, 4),
    ],
    watcherSessionId: WATCHER, workerSessionId: WORKER, command, shell,
    frozenAfterSeq: 9, turnEndSeq: 20, turnEndKind: kind, acceptedAt: 50, turnEndMs: 500,
  };
}
function editOutput(input, fn) { input.watcherEvents[3].data.message.content[0].text = fn(input.watcherEvents[3].data.message.content[0].text); return input; }

test('SO-04 native parent dispatch + exact background launch + completed job/relay terminal correlate', () => {
  assert.deepEqual(inspectWatcherEvidence(fixture()), { ok: true, jobId: 'pwsh-42', dispatchSeq: 1, launchSeq: 1, closedSeq: 4 });
});
test('Mac bash native job ids correlate using the trusted POSIX launcher shell', () => {
  assert.deepEqual(inspectWatcherEvidence(fixture('completed', 'posix-sh')), { ok: true, jobId: 'bash-02e816ab80424a10', dispatchSeq: 1, launchSeq: 1, closedSeq: 4 });
  assert.equal(inspectWatcherEvidence(fixture('error', 'posix-sh')).ok, true);
  const qualified = fixture('completed', 'posix-sh'); qualified.watcherEvents[0].data.name = 'functions.bash';
  assert.equal(inspectWatcherEvidence(qualified).ok, true);
});
test('Mac shell matching never accepts a pwsh result, ambiguous ids, malformed ids or a different job output', () => {
  const wrongTool = fixture('completed', 'posix-sh'); wrongTool.watcherEvents[0].data.name = 'pwsh';
  assert.equal(inspectWatcherEvidence(wrongTool).ok, false);
  const wrongShell = fixture('completed', 'posix-sh'); wrongShell.shell = 'powershell';
  assert.equal(inspectWatcherEvidence(wrongShell).ok, false);
  for (const text of ['Started background job pwsh-42', 'Started background job bash-abc', 'Started background job bash-02e816ab80424a101', 'Started background job bash-02e816ab80424a10 and pwsh-42']) {
    const input = fixture('completed', 'posix-sh'); input.watcherEvents[1].data.message.content[0].text = text;
    assert.equal(inspectWatcherEvidence(input).ok, false, text);
  }
  const wrongJob = fixture('completed', 'posix-sh'); wrongJob.watcherEvents[2].data.arguments = JSON.stringify({ job_id: 'bash-ffffffffffffffff' });
  assert.equal(inspectWatcherEvidence(wrongJob).ok, false);
  const fake = fixture('completed', 'posix-sh'); fake.watcherEvents[0].type = 'assistant/message';
  assert.equal(inspectWatcherEvidence(fake).ok, false);
});
test('SO-04 aborted/error watcher records retain their real terminal and exit code', () => {
  assert.equal(inspectWatcherEvidence(fixture('aborted')).ok, true);
  assert.equal(inspectWatcherEvidence(fixture('error')).ok, true);
  assert.equal(inspectWatcherEvidence(editOutput(fixture('error'), s => s.replace('exit code: 1', 'exit code: 0'))).ok, false);
});
test('SO-04 reported watcher id, assistant prose or a dispatch prompt alone cannot mint watcher proof', () => {
  const noParent = fixture(); noParent.dispatcherEvents = []; assert.equal(inspectWatcherEvidence(noParent).ok, false);
  const missingResult = fixture(); missingResult.dispatcherEvents.pop(); assert.equal(inspectWatcherEvidence(missingResult).ok, false);
  const prose = fixture(); prose.watcherEvents = [{ type: 'assistant/message', seq: 1, time: 1000, data: { content: 'Everything passed pwsh-42' } }];
  assert.equal(inspectWatcherEvidence(prose).ok, false);
});
test('SO-04 worker cannot watch itself, and native parent result must uniquely identify this watcher', () => {
  const self = fixture(); self.watcherSessionId = WORKER; assert.equal(inspectWatcherEvidence(self).ok, false);
  const wrong = fixture(); wrong.watcherSessionId = '99999999-aaaa-4bbb-8ccc-dddddddddddd'; assert.equal(inspectWatcherEvidence(wrong).ok, false);
});
test('SO-04 modified command, foreground execution or early launch rejects without granting evidence', () => {
  const changed = fixture(); changed.command += ' --after-seq 19'; assert.equal(inspectWatcherEvidence(changed).ok, false);
  const front = fixture(); front.watcherEvents[0].data.arguments = JSON.stringify({ command: COMMAND, run_in_background: false }); assert.equal(inspectWatcherEvidence(front).ok, false);
  const early = fixture(); early.watcherEvents[0].time = 1; assert.equal(inspectWatcherEvidence(early).ok, false);
});
test('SO-04 post-terminal replay or missing watcher start time cannot count as live observation', () => {
  assert.equal(inspectWatcherEvidence(editOutput(fixture(), s => s.replace('"started_at_ms":200', '"started_at_ms":600'))).ok, false);
  assert.equal(inspectWatcherEvidence(editOutput(fixture(), s => s.replace(',"started_at_ms":200', ''))).ok, false);
});

test('SO-04 no native job completion, wrong job, or output failure cannot be mistaken for relay success', () => {
  assert.equal(inspectWatcherEvidence(editOutput(fixture(), s => s.replace('[status: completed, exit code: 0]', '[status: running]'))).ok, false);
  const wrongJob = fixture(); wrongJob.watcherEvents[2].data.arguments = JSON.stringify({ job_id: 'pwsh-999' }); assert.equal(inspectWatcherEvidence(wrongJob).ok, false);
  const failed = fixture(); failed.watcherEvents[3].data.message.isError = true; assert.equal(inspectWatcherEvidence(failed).ok, false);
});
test('SO-04 swapped worker, moved frozen cursor, or substituted later terminal rejects', () => {
  for (const fragment of ['session_id', 'after_seq', 'turn_end_seq']) {
    const input = fixture();
    editOutput(input, s => s.replace(fragment === 'session_id' ? WORKER : fragment === 'after_seq' ? '"after_seq":9' : '"turn_end_seq":20', fragment === 'session_id' ? 'wrong-worker' : fragment === 'after_seq' ? '"after_seq":19' : '"turn_end_seq":30'));
    assert.equal(inspectWatcherEvidence(input).ok, false, fragment);
  }
});
test('SO-04 malformed JSON and conflicting relay stop lines reject; repeated identical cumulative output is safe', () => {
  assert.equal(inspectWatcherEvidence(editOutput(fixture(), s => s.replace('RELAY_BEGIN {', 'RELAY_BEGIN {invalid,'))).ok, false);
  assert.equal(inspectWatcherEvidence(editOutput(fixture(), s => s + '\nRELAY_STOP {"reason":"read_error"}')).ok, false);
  assert.equal(inspectWatcherEvidence(editOutput(fixture(), s => s + '\n' + s)).ok, true);
});
