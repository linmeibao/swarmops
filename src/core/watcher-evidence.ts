/** SO-04: independent readback of native dispatch and job records, never assistant prose. */
export type EvidenceEvent = Record<string, unknown>;
const object = (v: unknown): Record<string, unknown> | null => typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null;
const shortName = (v: unknown): string => typeof v === 'string' ? v.replace(/^functions\./, '') : '';
const bareId = (v: string): string => v.startsWith('session-') ? v.slice(8) : v;
const textOf = (message: Record<string, unknown>): string => Array.isArray(message['content'])
  ? message['content'].map(object).filter(b => b?.['type'] === 'text' && typeof b['text'] === 'string').map(b => b!['text']).join('\n') : '';
function argsOf(event: EvidenceEvent): Record<string, unknown> | null {
  const value = object(event['data'])?.['arguments'];
  try { return object(typeof value === 'string' ? JSON.parse(value) : value); } catch { return null; }
}
function pairedResult(events: readonly EvidenceEvent[], call: EvidenceEvent): { text: string; seq: number; time: number } | null {
  const id = object(call['data'])?.['callId'];
  if (typeof id !== 'string' || typeof call['seq'] !== 'number') return null;
  const hits = events.filter(event => {
    if (event['type'] !== 'tool/result') return false;
    const message = object(object(event['data'])?.['message']);
    return (message?.['toolCallId'] ?? object(message?.['source'])?.['callId']) === id;
  });
  if (hits.length !== 1) return null;
  const hit = hits[0]!, message = object(object(hit['data'])?.['message']);
  if (message?.['isError'] !== false || !Number.isSafeInteger(hit['seq']) || Number(hit['seq']) <= call['seq']
    || typeof hit['time'] !== 'number' || !Number.isFinite(hit['time'])) return null;
  return { text: textOf(message), seq: Number(hit['seq']), time: hit['time'] };
}

export interface WatcherEvidenceInput {
  dispatcherEvents: readonly EvidenceEvent[];
  watcherEvents: readonly EvidenceEvent[];
  watcherSessionId: string;
  workerSessionId: string;
  /** Exact package-generated complete background command (including shell suffix). */
  command: string;
  /** Trusted package launcher shell, not a caller-reported tool name. */
  shell?: 'powershell' | 'posix-sh';
  frozenAfterSeq: number;
  turnEndSeq: number;
  turnEndKind: 'completed' | 'aborted' | 'error';
  acceptedAt: number;
  turnEndMs: number;
}
export type WatcherEvidence = { ok: true; jobId: string; dispatchSeq: number; launchSeq: number; closedSeq: number }
  | { ok: false; reason: string };

/**
 * Require three independent native links:
 * dispatcher subagent call/result -> actual watcher id;
 * watcher shell-matched pwsh/bash call/result -> actual job id;
 * watcher job_output call/result -> matching relay terminal plus host-completed job.
 * Unknown host formats reject; stdout or an assistant report alone cannot mint evidence.
 */
export function inspectWatcherEvidence(input: WatcherEvidenceInput): WatcherEvidence {
  const fail = (reason: string): WatcherEvidence => ({ ok: false, reason });
  const id = bareId(input.watcherSessionId);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return fail('watcher identity is not a full session UUID');
  if (bareId(input.workerSessionId).toLowerCase() === id.toLowerCase()) return fail('worker cannot watch itself');
  if (!Number.isSafeInteger(input.frozenAfterSeq) || input.frozenAfterSeq < -1 || !Number.isSafeInteger(input.turnEndSeq)
    || input.turnEndSeq <= input.frozenAfterSeq || !Number.isFinite(input.acceptedAt) || input.acceptedAt < 0
    || !Number.isFinite(input.turnEndMs) || input.turnEndMs < input.acceptedAt) return fail('invalid frozen interval or acceptance/terminal time');
  const calls = (events: readonly EvidenceEvent[], names: string[]) => events.filter(event => event['type'] === 'tool/call'
    && names.includes(shortName(object(event['data'])?.['name'])));
  const dispatches = calls(input.dispatcherEvents, ['subagent', 'subagent_fork']).filter(call => {
    const args = argsOf(call);
    if (typeof args?.['prompt'] !== 'string' || !args['prompt'].includes(input.command)
      || typeof call['time'] !== 'number' || call['time'] < input.acceptedAt) return false;
    const result = pairedResult(input.dispatcherEvents, call);
    if (result === null) return false;
    // The native dispatch result carries the child id. A prompt merely naming it is not sufficient.
    const ids = result.text.match(/(?:session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
    const unique = [...new Set(ids.map(value => bareId(value).toLowerCase()))];
    return unique.length === 1 && unique[0] === id.toLowerCase();
  });
  if (dispatches.length !== 1) return fail('no unique native parent dispatch/result binds this watcher and exact command');
  const shell = input.shell ?? (process.platform === 'win32' ? 'powershell' : 'posix-sh');
  if (shell !== 'powershell' && shell !== 'posix-sh') return fail('unknown package launcher shell');
  const launchTool = shell === 'powershell' ? 'pwsh' : 'bash';
  const launches = calls(input.watcherEvents, [launchTool]).filter(call => {
    const args = argsOf(call);
    return args?.['command'] === input.command && args['run_in_background'] === true
      && typeof call['time'] === 'number' && call['time'] >= input.acceptedAt;
  });
  if (launches.length !== 1) return fail('no unique native background launch of the exact frozen command after acceptance');
  const launch = launches[0]!, launchResult = pairedResult(input.watcherEvents, launch);
  const dispatchResult = pairedResult(input.dispatcherEvents, dispatches[0]!);
  // A watcher may begin before its parent's dispatch call returns; only the dispatch call itself must precede launch.
  if (Number(dispatches[0]!['time']) > Number(launch['time']) || dispatchResult === null) return fail('watcher launch precedes its native parent dispatch');
  if (launchResult === null) return fail('background launch has no unique successful native result');
  const ids = [...new Set(launchResult.text.match(/\b(?:pwsh-\d+|bash-[0-9a-f]{16})\b/g) ?? [])];
  if (ids.length !== 1 || !ids[0]!.startsWith(`${launchTool}-`)) return fail('native launch result does not contain one unambiguous shell-matched job id');
  const jobId = ids[0]!;
  let closedSeq: number | null = null;
  const chunks: string[] = [launchResult.text];
  for (const call of calls(input.watcherEvents, ['job_output'])) {
    if (Number(call['seq']) <= Number(launch['seq']) || argsOf(call)?.['job_id'] !== jobId) continue;
    const result = pairedResult(input.watcherEvents, call);
    if (result === null) return fail('job output call failed or is missing its native result');
    chunks.push(result.text);
    const completed = /\[status: completed, exit code: (-?\d+)\]/.exec(result.text);
    if (completed !== null) {
      const expectedCode = input.turnEndKind === 'error' ? 1 : 0;
      if (Number(completed[1]) !== expectedCode) return fail('host job exit code conflicts with the relay terminal');
      closedSeq = result.seq;
    }
  }
  if (closedSeq === null) return fail('native job has not reported completed with the expected exit code');
  const output = chunks.join('\n');
  if (output.length > 2_000_000) return fail('watcher output exceeds bounded verification budget');
  const begins: Record<string, unknown>[] = [], terminals: Record<string, unknown>[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^(RELAY_BEGIN|RELAY_END|RELAY_STOP) (\{.*\})$/.exec(line);
    if (!match) continue;
    let body: Record<string, unknown> | null;
    try { body = object(JSON.parse(match[2]!)); } catch { return fail('malformed relay JSON in native job output'); }
    if (body === null) return fail('relay body is not an object');
    if (match[1] === 'RELAY_BEGIN') begins.push(body);
    else terminals.push({ ...body, protocol: match[1] });
  }
  // job_output can return cumulative chunks; identical observations are harmless, conflicting ones are not.
  if (begins.length === 0 || begins.some(begin => begin['session_id'] !== input.workerSessionId || begin['after_seq'] !== input.frozenAfterSeq
    || typeof begin['started_at_ms'] !== 'number' || !Number.isFinite(begin['started_at_ms'])
    || begin['started_at_ms'] < input.acceptedAt || begin['started_at_ms'] > input.turnEndMs)) {
    return fail('relay begin identity/cursor/start time is missing or conflicts; post-terminal replay is not a live watcher');
  }
  const expectedProtocol = input.turnEndKind === 'completed' ? 'RELAY_END' : 'RELAY_STOP';
  if (terminals.length === 0 || terminals.some(end => end['protocol'] !== expectedProtocol
    || end['reason'] !== `turn_end_${input.turnEndKind}` || end['after_seq'] !== input.frozenAfterSeq || end['turn_end_seq'] !== input.turnEndSeq)) {
    return fail('relay terminal conflicts with the independently read first worker terminal');
  }
  return { ok: true, jobId, dispatchSeq: Number(dispatches[0]!['seq']), launchSeq: Number(launch['seq']), closedSeq };
}
