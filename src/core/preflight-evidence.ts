/**
 * SO-01: independently observed preflight facts, not caller assertions.
 * Read-only checks never run a write probe. A probe requires explicit confirmation,
 * creates one exclusive local marker, and leaves it in place (no automatic deletion).
 * Receipts are process-local and expire; an argument or an old marker cannot mint one.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const PROBE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RECEIPT_TTL_MS = 10 * 60_000;
const MAX_RECEIPTS = 256;
const hash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
const same = (a: string, b: string): boolean => process.platform === 'win32'
  ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

export interface WorkspaceProbePlan {
  id: string;
  cwd: string;
  sessionId: string;
  path: string;
  bytes: number;
  content: string;
}
export interface WorkspaceProbeReceipt {
  id: string;
  cwd: string;
  sessionId: string;
  path: string;
  realRoot: string;
  createdAt: number;
  bytes: number;
  sha256: string;
  source: 'confirmed-process-write-readback';
  scope: 'current-process-only';
}
export type ProbeObservation = { ok: true; receipt: WorkspaceProbeReceipt } | { ok: false; reason: string };

/** Pure planning: no directory creation, access check, or write. */
export function planWorkspaceProbe(cwd: string, sessionId: string, id: string = randomUUID()): WorkspaceProbePlan {
  if (!isAbsolute(cwd) || !sessionId.trim() || !PROBE_ID.test(id)) throw new Error('invalid workspace probe identity');
  const root = resolve(cwd);
  const content = `SwarmOps workspace probe\n${id}\n`;
  return { id, cwd: root, sessionId, path: join(root, '.agents', 'swarmops-probes', `${id}.txt`), bytes: Buffer.byteLength(content), content };
}

/** Refuse redirected probe ancestors; never follow a workspace child symlink. */
function probeDirectory(root: string): string {
  const realRoot = realpathSync(root);
  if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) throw new Error('probe workspace is not a plain directory');
  let current = root;
  for (const segment of ['.agents', 'swarmops-probes']) {
    current = join(current, segment);
    try { mkdirSync(current); } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = lstatSync(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('probe ancestor is redirected or not a directory');
    const rel = relative(realRoot, realpathSync(current));
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('probe ancestor escapes workspace');
  }
  if (!same(realpathSync(root), realRoot)) throw new Error('probe workspace changed during preparation');
  return realRoot;
}

export class WorkspaceProbeRegistry {
  private readonly receipts = new Map<string, WorkspaceProbeReceipt>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }

  execute(plan: WorkspaceProbePlan, confirmed: boolean): WorkspaceProbeReceipt {
    if (confirmed !== true) throw new Error('workspace write probe requires explicit confirmation');
    // Rebuild every path: callers cannot redirect a plan by replacing its path/content.
    const rebuilt = planWorkspaceProbe(plan.cwd, plan.sessionId, plan.id);
    if (plan.path !== rebuilt.path || plan.content !== rebuilt.content || plan.bytes !== rebuilt.bytes) throw new Error('workspace probe plan was changed');
    const prior = this.receipts.get(plan.id);
    if (prior !== undefined) {
      const observed = this.observe(plan.id, plan.cwd, plan.sessionId);
      if (!observed.ok) throw new Error(observed.reason);
      return observed.receipt;
    }
    const realRoot = probeDirectory(plan.cwd);
    const fd = openSync(plan.path, 'wx', 0o600);
    try {
      writeFileSync(fd, plan.content, 'utf8');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    const info = lstatSync(plan.path);
    const actual = readFileSync(plan.path);
    if (info.isSymbolicLink() || !info.isFile() || actual.toString('utf8') !== plan.content
      || !same(realpathSync(plan.cwd), realRoot)) throw new Error('workspace probe readback failed');
    const receipt: WorkspaceProbeReceipt = {
      id: plan.id, cwd: plan.cwd, sessionId: plan.sessionId, path: plan.path, realRoot,
      createdAt: this.now(), bytes: actual.length, sha256: hash(actual),
      source: 'confirmed-process-write-readback', scope: 'current-process-only',
    };
    for (const [id, saved] of this.receipts) if (this.now() - saved.createdAt > RECEIPT_TTL_MS) this.receipts.delete(id);
    if (this.receipts.size >= MAX_RECEIPTS) this.receipts.delete(this.receipts.keys().next().value!);
    this.receipts.set(plan.id, receipt);
    return { ...receipt };
  }

  observe(id: string, cwd: string, sessionId: string): ProbeObservation {
    const saved = this.receipts.get(id);
    if (saved === undefined) return { ok: false, reason: 'no receipt from a confirmed probe in this process; markers or arguments are not receipts' };
    if (!same(saved.cwd, cwd) || saved.sessionId !== sessionId) return { ok: false, reason: 'probe receipt identity does not match this session/workspace' };
    if (this.now() < saved.createdAt || this.now() - saved.createdAt > RECEIPT_TTL_MS) return { ok: false, reason: 'probe receipt expired; run a newly confirmed probe' };
    try {
      const info = lstatSync(saved.path);
      if (info.isSymbolicLink() || !info.isFile() || !same(realpathSync(cwd), saved.realRoot)) throw new Error('probe identity changed');
      const rel = relative(saved.realRoot, realpathSync(saved.path));
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('probe escaped workspace');
      const bytes = readFileSync(saved.path);
      if (bytes.length !== saved.bytes || hash(bytes) !== saved.sha256) throw new Error('probe content changed');
      return { ok: true, receipt: { ...saved } };
    } catch { return { ok: false, reason: 'probe file is missing, changed or redirected; no writable claim is available' }; }
  }
}

export interface DemoRunRecord {
  runId: string;
  cwd: string;
  filePath: string;
  content: string;
  dispatcherSessionId: string;
  createdAt: number;
  workerSessionId: string | null;
  workerOpenReserved: boolean;
  promptReserved: boolean;
  promptRequestId: string | null;
  promptContentSha256: string | null;
  frozenAfterSeq: number | null;
  deliveryState: 'accepted' | 'unknown' | 'rejected' | null;
  acceptedAt: number | null;
}

/** MCP-process-local linkage. Restart loses authority; no caller-supplied fields can mint a record. */
export class DemoRunRegistry {
  private readonly runs = new Map<string, DemoRunRecord>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }
  registerPlan(input: Omit<DemoRunRecord, 'createdAt' | 'workerSessionId' | 'workerOpenReserved' | 'promptReserved' | 'promptRequestId' | 'promptContentSha256' | 'frozenAfterSeq' | 'deliveryState' | 'acceptedAt'>): void {
    if (!/^\d{8}-\d{6}-[a-z0-9]{6}$/.test(input.runId)) throw new Error('invalid runId');
    if (!isAbsolute(input.cwd) || !isAbsolute(input.filePath) || !input.dispatcherSessionId.trim()) throw new Error('run plan paths and dispatcher identity must be explicit');
    for (const [id, entry] of this.runs) if (this.now() - entry.createdAt > 24 * 60 * 60_000) this.runs.delete(id);
    const prior = this.runs.get(input.runId);
    if (prior !== undefined && (!same(prior.cwd, input.cwd) || prior.filePath !== input.filePath || prior.content !== input.content || prior.dispatcherSessionId !== input.dispatcherSessionId)) throw new Error('runId conflicts with existing plan');
    if (prior === undefined) {
      if (this.runs.size >= 256) this.runs.delete(this.runs.keys().next().value!);
      this.runs.set(input.runId, { ...input, createdAt: this.now(), workerSessionId: null, workerOpenReserved: false, promptReserved: false, promptRequestId: null, promptContentSha256: null, frozenAfterSeq: null, deliveryState: null, acceptedAt: null });
    }
  }
  /** Reserve before an upstream create can yield. Unknown creation is never auto-retried. */
  reserveWorkerOpen(runId: string, cwd: string): boolean {
    const entry = this.get(runId, cwd);
    if (entry === null || entry.workerOpenReserved || entry.workerSessionId !== null) return false;
    this.runs.get(runId)!.workerOpenReserved = true;
    return true;
  }
  /** Reserve before any prompt RPC. Freeze/read failures happen before this lock is acquired. */
  reservePrompt(runId: string, cwd: string, sessionId: string): boolean {
    const entry = this.get(runId, cwd);
    if (entry === null || entry.workerSessionId !== sessionId || entry.promptReserved || entry.promptRequestId !== null) return false;
    this.runs.get(runId)!.promptReserved = true;
    return true;
  }
  bindWorker(runId: string, cwd: string, sessionId: string): boolean {
    const record = this.runs.get(runId);
    if (record === undefined || !record.workerOpenReserved || this.now() < record.createdAt || this.now() - record.createdAt > 24 * 60 * 60_000 || !same(record.cwd, cwd) || !sessionId.trim()) return false;
    if (record.workerSessionId !== null && record.workerSessionId !== sessionId) return false;
    record.workerSessionId = sessionId;
    return true;
  }
  bindPrompt(runId: string, cwd: string, sessionId: string, requestId: string, afterSeq: number, content: string, state: 'accepted' | 'unknown' | 'rejected'): boolean {
    const record = this.runs.get(runId);
    if (record === undefined || !record.promptReserved || this.get(runId, cwd) === null || record.workerSessionId !== sessionId || !Number.isSafeInteger(afterSeq) || afterSeq < -1 || !requestId.trim()) return false;
    const digest = hash(content);
    if (record.promptRequestId !== null && (record.promptRequestId !== requestId
      || record.promptContentSha256 !== digest || record.frozenAfterSeq !== afterSeq)) return false;
    // Only unknown -> accepted is a valid progression for the same immutable request.
    if (record.deliveryState !== null && record.deliveryState !== 'unknown' && record.deliveryState !== state) return false;
    record.promptRequestId = requestId;
    record.promptContentSha256 = digest;
    record.frozenAfterSeq = afterSeq;
    record.deliveryState = state;
    if (state === 'accepted' && record.acceptedAt === null) record.acceptedAt = this.now();
    return true;
  }
  get(runId: string, cwd: string): DemoRunRecord | null {
    const record = this.getById(runId);
    return record === null || !same(record.cwd, cwd) ? null : record;
  }
  getById(runId: string): DemoRunRecord | null {
    const record = this.runs.get(runId);
    if (record === undefined || this.now() < record.createdAt || this.now() - record.createdAt > 24 * 60 * 60_000) return null;
    return { ...record };
  }
}

export interface PromptEventEvidence {
  ok: boolean;
  seq: number | null;
  reason: string;
}

/** Match an accepted, server-recorded prompt hash to one durable user/message after its frozen cursor. */
export function findPromptMessageEvent(events: readonly Record<string, unknown>[], afterSeq: number, expectedSha256: string): PromptEventEvidence {
  const hits: number[] = [];
  for (const event of events) {
    if (event['type'] !== 'user/message') continue;
    const seq = event['seq'];
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= afterSeq) continue;
    const data = record(event['data']), blocks = data?.['content'];
    const text = Array.isArray(blocks) ? blocks.map(record).filter(block => block?.['type'] === 'text').map(block => String(block!['text'] ?? '')).join('') : '';
    if (hash(text) === expectedSha256) hits.push(seq);
  }
  if (hits.length === 1) return { ok: true, seq: hits[0]!, reason: 'exact accepted prompt hash found after frozen cursor' };
  return { ok: false, seq: null, reason: hits.length === 0 ? 'accepted prompt is not present in durable log after frozen cursor' : 'accepted prompt hash is ambiguous in the frozen interval' };
}

export interface PromptTurnEvidence {
  ok: boolean;
  turnStartSeq: number | null;
  turnStartMs: number | null;
  turnEndSeq: number | null;
  turnEndMs: number | null;
  turnEndKind: 'completed' | 'aborted' | 'error' | null;
  firstTurnEndAfterFreeze: boolean;
  reason: string;
}

/** Select exactly the first terminal after the frozen cursor and bind it to the prompt's following turn. */
export function inspectPromptTurn(events: readonly Record<string, unknown>[], afterSeq: number, promptSeq: number): PromptTurnEvidence {
  const ends = events.filter(event => event['type'] === 'turn/end' && typeof event['seq'] === 'number'
    && Number.isSafeInteger(event['seq']) && (event['seq'] as number) > afterSeq).sort((a, b) => Number(a['seq']) - Number(b['seq']));
  const first = ends[0];
  if (first === undefined) return { ok: false, turnStartSeq: null, turnStartMs: null, turnEndSeq: null, turnEndMs: null, turnEndKind: null, firstTurnEndAfterFreeze: false, reason: 'no turn/end exists after frozen cursor' };
  const firstSeq = first['seq'] as number;
  if (firstSeq <= promptSeq) return { ok: false, turnStartSeq: null, turnStartMs: null, turnEndSeq: firstSeq, turnEndMs: typeof first['time'] === 'number' ? first['time'] : null, turnEndKind: null, firstTurnEndAfterFreeze: false, reason: 'first terminal after freeze precedes matched prompt' };
  // DSH can persist turn/start before draining user/message from its inbox.
  // Require one unambiguous start in the frozen interval, not a guessed ordering of these two event types.
  const starts = events.filter(event => event['type'] === 'turn/start' && typeof event['seq'] === 'number'
    && Number.isSafeInteger(event['seq']) && (event['seq'] as number) > afterSeq && (event['seq'] as number) < firstSeq);
  const otherPrompts = events.filter(event => event['type'] === 'user/message' && typeof event['seq'] === 'number'
    && (event['seq'] as number) > afterSeq && (event['seq'] as number) < firstSeq && event['seq'] !== promptSeq);
  const start = starts.length === 1 && otherPrompts.length === 0 ? starts[0] : undefined;
  const kindRaw = record(record(first['data'])?.['reason'])?.['kind'];
  const kind = kindRaw === 'completed' || kindRaw === 'aborted' || kindRaw === 'error' ? kindRaw : null;
  const startTime = start?.['time'];
  const endTime = first['time'];
  if (start === undefined || kind === null || typeof startTime !== 'number' || !Number.isFinite(startTime)
    || typeof endTime !== 'number' || !Number.isFinite(endTime) || endTime < startTime) {
    return { ok: false, turnStartSeq: typeof start?.['seq'] === 'number' ? start['seq'] : null, turnStartMs: typeof startTime === 'number' ? startTime : null, turnEndSeq: firstSeq, turnEndMs: typeof endTime === 'number' ? endTime : null, turnEndKind: kind, firstTurnEndAfterFreeze: true, reason: 'prompt turn start or terminal metadata is incomplete' };
  }
  return { ok: true, turnStartSeq: start['seq'] as number, turnStartMs: startTime, turnEndSeq: firstSeq, turnEndMs: endTime, turnEndKind: kind, firstTurnEndAfterFreeze: true, reason: 'first turn/end after freeze follows the matched prompt turn' };
}

export interface SkillConsumptionEvidence {
  ok: boolean;
  reason: string;
  callSeq?: number;
  resultSeq?: number;
  provider?: string;
  sha256?: string;
}
const record = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

/**
 * Read a real native skill tool call/result pair, not assistant prose mentioning
 * a provider. The latest attempt wins: a later failure/override invalidates an
 * older bundled observation. Session UUID/cwd validation belongs to readEvents.
 */
export function inspectBundledSkillConsumption(
  events: readonly Record<string, unknown>[], expectedContent: string, name = 'batch-dispatch-dsh',
): SkillConsumptionEvidence {
  let latest: { id: string; seq: number } | undefined;
  for (const event of events) {
    if (event['type'] !== 'tool/call') continue;
    const data = record(event['data']);
    if (!data || !/^(?:functions\.)?skill$/.test(String(data['name'] ?? ''))) continue;
    let args: Record<string, unknown> | undefined;
    try { args = record(typeof data['arguments'] === 'string' ? JSON.parse(data['arguments']) : data['arguments']); } catch { continue; }
    if (args?.['name'] !== name) continue;
    const seq = event['seq'];
    if (typeof data['callId'] !== 'string' || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
      return { ok: false, reason: 'skill call lacks a valid durable identity/sequence' };
    }
    latest = { id: data['callId'], seq };
  }
  if (!latest) return { ok: false, reason: 'no native skill loading record for this session; load the bundled dispatch skill first' };
  const selected = latest;
  const matches = events.filter(event => {
    if (event['type'] !== 'tool/result') return false;
    const data = record(event['data']), message = record(data?.['message']);
    return (message?.['toolCallId'] ?? record(message?.['source'])?.['callId']) === selected.id;
  });
  if (matches.length !== 1) return { ok: false, reason: 'latest skill load has no unique completed tool result', callSeq: latest.seq };
  const event = matches[0]!, data = record(event['data']), message = record(data?.['message']);
  const seq = event['seq'];
  if (message?.['isError'] !== false || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= latest.seq) {
    return { ok: false, reason: 'latest skill load failed or its result sequence is invalid', callSeq: latest.seq };
  }
  const blocks = message['content'];
  const text = Array.isArray(blocks) ? blocks.map(record).filter(b => b?.['type'] === 'text').map(b => String(b!['text'] ?? '')).join('\n') : '';
  const header = /^<skill_content name="([^"]+)">\r?\n<skill_resources>\r?\nResources for this skill are managed by provider "([^"]+)"\./.exec(text);
  if (!header || header[1] !== name || header[2] !== 'swarmops-bundled') {
    return { ok: false, reason: 'latest skill result does not identify the bundled provider', callSeq: latest.seq, resultSeq: seq, provider: header?.[2] };
  }
  const start = text.indexOf('<skill_instructions>\n') >= 0 ? text.indexOf('<skill_instructions>\n') + '<skill_instructions>\n'.length
    : text.indexOf('<skill_instructions>\r\n') >= 0 ? text.indexOf('<skill_instructions>\r\n') + '<skill_instructions>\r\n'.length : -1;
  const end = text.lastIndexOf('</skill_instructions>');
  const normalize = (s: string) => s.replace(/\r\n/g, '\n').trimEnd();
  if (start < 0 || end < start || normalize(text.slice(start, end)) !== normalize(expectedContent)) {
    return { ok: false, reason: 'loaded bundled instructions differ from the current package; reload the dispatch skill', callSeq: latest.seq, resultSeq: seq, provider: header[2] };
  }
  return { ok: true, reason: 'native skill call/result and current package content independently match', callSeq: latest.seq, resultSeq: seq, provider: header[2], sha256: hash(normalize(expectedContent)) };
}
