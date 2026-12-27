/** Workspace authorization is not identity, execution, or demo evidence. */
import { constants, closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { classifyIgnoreLine, detectRepoExposure } from './firstrun.js';
import type { FirstRunCheck, RepoExposure } from './firstrun.js';
import { planWorkspaceProbe } from './preflight-evidence.js';
import type { WorkspaceProbePlan, WorkspaceProbeReceipt, WorkspaceProbeRegistry } from './preflight-evidence.js';

const SCHEMA = 'swarmops.workspace-consent/1' as const;
const ANONYMOUS_BINDING = 'swarmops-workspace-consent:no-session-identity';
const MARKER = '# SwarmOps workspace consent: local agent artifacts';
const same = (a: string, b: string): boolean => process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
const object = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
export interface WorkspaceAcknowledgement { agentsWrite: true; gitExposure: 'ignore' | 'accept'; modelCost: true; fullAccess: true }
export type ConsentReceiptSummary = Pick<WorkspaceProbeReceipt, 'id' | 'sessionId' | 'createdAt' | 'bytes' | 'sha256' | 'source' | 'scope'>;
export interface WorkspaceConsent extends WorkspaceAcknowledgement {
  schema: typeof SCHEMA; version: 1; cwd: string; createdAt: string;
  probeReceipt: ConsentReceiptSummary | null; revokedAt?: string;
}
export interface ConsentObservation { status: 'missing' | 'active' | 'revoked' | 'invalid' | 'unverifiable'; path: string; consent: WorkspaceConsent | null; reason: string }
export interface ConsentPlan {
  cwd: string; sessionId: string; consentPath: string; directories: string[]; acknowledge: WorkspaceAcknowledgement; revoke: boolean;
  gitignore: { path: string; action: 'append' | 'already-ignored' | 'accepted' | 'non-repository' | 'unverifiable'; appendText: string | null };
  probe: WorkspaceProbePlan | null;
}
export interface ConsentExecution {
  executed: boolean; alreadyConsented: boolean; revoked: boolean; consentPath: string; receipt: WorkspaceProbeReceipt | null;
  gitignore: ConsentPlan['gitignore']; errors: Array<{ step: string; code: string }>;
  revokeHint: string; scope: string;
}

export function parseWorkspaceAcknowledgement(value: unknown): WorkspaceAcknowledgement | undefined {
  const item = object(value);
  if (item === undefined || Object.keys(item).length !== 4 || item['agentsWrite'] !== true || item['modelCost'] !== true || item['fullAccess'] !== true
    || (item['gitExposure'] !== 'ignore' && item['gitExposure'] !== 'accept')) return undefined;
  return { agentsWrite: true, gitExposure: item['gitExposure'], modelCost: true, fullAccess: true };
}
function code(error: unknown): string { const value = object(error)?.['code']; return typeof value === 'string' && /^[A-Z0-9_]+$/.test(value) ? value : 'OPERATION_FAILED'; }
function plainDirectory(path: string): string {
  if (!isAbsolute(path) || path.includes('\0')) throw new Error('absolute workspace directory required');
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('workspace directory is redirected or invalid');
  return realpathSync(path);
}
function checkAncestors(cwd: string, create = false): void {
  const realRoot = plainDirectory(cwd);
  let path = resolve(cwd);
  for (const segment of ['.agents', 'swarmops']) {
    path = join(path, segment);
    if (!existsSync(path)) { if (!create) return; mkdirSync(path); }
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink() || !same(realpathSync(path), join(realRoot, ...['.agents', 'swarmops'].slice(0, segment === '.agents' ? 1 : 2)))) throw new Error('consent ancestor is redirected');
  }
}
function regularFile(path: string): void {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('consent target is not a single-link regular file');
}
function summary(receipt: WorkspaceProbeReceipt): ConsentReceiptSummary {
  const { id, sessionId, createdAt, bytes, sha256, source, scope } = receipt;
  return { id, sessionId, createdAt, bytes, sha256, source, scope };
}
function parseConsent(value: unknown, cwd: string): WorkspaceConsent | undefined {
  const item = object(value);
  if (item === undefined || Object.keys(item).some(key => !['schema', 'version', 'cwd', 'createdAt', 'agentsWrite', 'gitExposure', 'modelCost', 'fullAccess', 'probeReceipt', 'revokedAt'].includes(key))
    || item['schema'] !== SCHEMA || item['version'] !== 1 || typeof item['cwd'] !== 'string' || !same(item['cwd'], cwd)
    || typeof item['createdAt'] !== 'string' || !Number.isFinite(Date.parse(item['createdAt']))) return undefined;
  const ack = parseWorkspaceAcknowledgement({ agentsWrite: item['agentsWrite'], gitExposure: item['gitExposure'], modelCost: item['modelCost'], fullAccess: item['fullAccess'] });
  if (ack === undefined || (item['revokedAt'] !== undefined && (typeof item['revokedAt'] !== 'string' || !Number.isFinite(Date.parse(item['revokedAt']))))) return undefined;
  let receipt: ConsentReceiptSummary | null = null;
  if (item['probeReceipt'] !== null) {
    const r = object(item['probeReceipt']);
    if (r === undefined || typeof r['id'] !== 'string' || !/^[0-9a-f-]{36}$/.test(r['id']) || typeof r['sessionId'] !== 'string'
      || typeof r['createdAt'] !== 'number' || !Number.isFinite(r['createdAt']) || typeof r['bytes'] !== 'number' || r['bytes'] <= 0
      || typeof r['sha256'] !== 'string' || !/^[a-f0-9]{64}$/.test(r['sha256']) || r['source'] !== 'confirmed-process-write-readback' || r['scope'] !== 'current-process-only') return undefined;
    receipt = { id: r['id'], sessionId: r['sessionId'], createdAt: r['createdAt'], bytes: r['bytes'], sha256: r['sha256'], source: r['source'], scope: r['scope'] };
  }
  return { schema: SCHEMA, version: 1, cwd: resolve(cwd), createdAt: item['createdAt'], ...ack, probeReceipt: receipt,
    ...(item['revokedAt'] === undefined ? {} : { revokedAt: item['revokedAt'] as string }) };
}
export function readWorkspaceConsent(cwd: string): ConsentObservation {
  const path = join(resolve(cwd), '.agents', 'swarmops', 'consent.json');
  try {
    checkAncestors(cwd);
    if (!existsSync(path)) return { status: 'missing', path, consent: null, reason: 'No workspace consent record.' };
    regularFile(path);
    const consent = parseConsent(JSON.parse(readFileSync(path, 'utf8')), cwd);
    if (consent === undefined) return { status: 'invalid', path, consent: null, reason: 'Consent schema, cwd or acknowledgement is invalid; no authority inferred.' };
    return { status: consent.revokedAt === undefined ? 'active' : 'revoked', path, consent, reason: consent.revokedAt === undefined ? 'Workspace acknowledgement is recorded; not a writable or identity receipt.' : 'Workspace consent was revoked.' };
  } catch { return { status: 'unverifiable', path, consent: null, reason: 'Consent could not be safely read; no authorization inferred.' }; }
}

/** Existing repository observation plus a cwd-local ignore rule (never writes a parent repo). */
export function consentRepoExposure(cwd: string): RepoExposure {
  const observed = detectRepoExposure(cwd);
  if (observed.isRepo !== true || observed.gitRoot === null || same(observed.gitRoot, cwd)) return observed;
  const local = join(cwd, '.gitignore');
  try {
    if (!existsSync(local)) return observed;
    regularFile(local);
    let state = observed.agentsIgnored;
    for (const line of readFileSync(local, 'utf8').split(/\r?\n/)) {
      const result = classifyIgnoreLine(line);
      if (result !== 'no') state = result;
    }
    return { ...observed, agentsIgnored: state, reason: state === 'yes' ? '工作区自己的 .gitignore 已静态忽略 .agents/；未修改父仓库文件。' : observed.reason };
  } catch { return { ...observed, agentsIgnored: 'unknown', reason: '工作区 .gitignore 无法安全核实。' }; }
}

export class WorkspaceConsentRegistry {
  private readonly plans = new Map<string, ConsentPlan>();
  private readonly refreshed = new Map<string, WorkspaceProbeReceipt>();
  private readonly probes: WorkspaceProbeRegistry;
  private readonly now: () => number;
  constructor(probes: WorkspaceProbeRegistry, now: () => number = Date.now) { this.probes = probes; this.now = now; }
  private key(cwd: string, sessionId?: string): string { return `${process.platform === 'win32' ? resolve(cwd).toLowerCase() : resolve(cwd)}\0${sessionId ?? ANONYMOUS_BINDING}`; }
  plan(cwd: string, acknowledge: WorkspaceAcknowledgement, sessionId?: string, revoke = false): ConsentPlan {
    plainDirectory(cwd); checkAncestors(cwd);
    const root = resolve(cwd), exposure = consentRepoExposure(root), ignorePath = join(root, '.gitignore');
    let action: ConsentPlan['gitignore']['action'] = acknowledge.gitExposure === 'accept' ? 'accepted'
      : exposure.isRepo === false ? 'non-repository' : exposure.isRepo !== true ? 'unverifiable'
        : exposure.agentsIgnored === 'yes' ? 'already-ignored' : 'append';
    if (revoke) action = 'accepted';
    const key = `${this.key(root, sessionId)}\0${acknowledge.gitExposure}\0${revoke}`;
    const previous = this.plans.get(key);
    const plan: ConsentPlan = {
      cwd: root, sessionId: sessionId ?? ANONYMOUS_BINDING, acknowledge: { ...acknowledge }, revoke,
      consentPath: join(root, '.agents', 'swarmops', 'consent.json'),
      directories: revoke ? [] : [join(root, '.agents'), join(root, '.agents', 'swarmops'), join(root, '.agents', 'swarmops-probes')],
      gitignore: { path: ignorePath, action, appendText: action === 'append' ? `\n${MARKER}\n.agents/\n` : null },
      probe: revoke ? null : previous?.probe ?? planWorkspaceProbe(root, sessionId ?? ANONYMOUS_BINDING),
    };
    if (this.plans.size >= 256) this.plans.delete(this.plans.keys().next().value!);
    this.plans.set(key, plan);
    return structuredClone(plan);
  }
  observe(cwd: string, sessionId?: string): { observation: ConsentObservation; receipt: WorkspaceProbeReceipt | null } {
    const observation = readWorkspaceConsent(cwd);
    if (observation.status !== 'active' || observation.consent === null) return { observation, receipt: null };
    const saved = this.refreshed.get(this.key(cwd, sessionId)) ?? this.refreshed.get(this.key(cwd)) ?? observation.consent.probeReceipt;
    if (saved === null || (sessionId !== undefined && saved.sessionId !== ANONYMOUS_BINDING && saved.sessionId !== sessionId)) return { observation, receipt: null };
    const checked = this.probes.observe(saved.id, resolve(cwd), saved.sessionId);
    return { observation, receipt: checked.ok ? checked.receipt : null };
  }
  execute(plan: ConsentPlan, confirmed: boolean): ConsentExecution {
    if (confirmed !== true) throw new Error('consent requires explicit confirmation');
    const rebuilt = this.plan(plan.cwd, plan.acknowledge, plan.sessionId === ANONYMOUS_BINDING ? undefined : plan.sessionId, plan.revoke);
    if (JSON.stringify(plan) !== JSON.stringify(rebuilt)) throw new Error('consent plan changed');
    const out: ConsentExecution = { executed: false, alreadyConsented: false, revoked: false, consentPath: plan.consentPath, receipt: null,
      gitignore: plan.gitignore, errors: [], revokeHint: '撤销仅标记：sessionWorkspaceConsent({cwd, acknowledge, revoke:true, confirm:true})；不会删除文件或忽略规则。',
      scope: '只证该 cwd 写权限，不证明调用方身份；不证明 worker 沙箱、执行或演示成功。' };
    const existing = readWorkspaceConsent(plan.cwd);
    if (plan.revoke) {
      if (existing.consent === null || !['active', 'revoked'].includes(existing.status)) { out.errors.push({ step: 'revoke', code: 'NO_VALID_CONSENT' }); return out; }
      if (existing.status === 'revoked') { out.revoked = true; return out; }
      try {
        this.rewrite(plan, { ...existing.consent, revokedAt: new Date(this.now()).toISOString() });
        out.executed = true; out.revoked = true;
      } catch (error) { out.errors.push({ step: 'revoke', code: code(error) }); }
      return out;
    }
    if (existing.status === 'active' && existing.consent !== null) {
      out.alreadyConsented = true;
      if (existing.consent.gitExposure !== plan.acknowledge.gitExposure) { out.errors.push({ step: 'consent', code: 'EXISTING_POLICY_NOT_OVERWRITTEN' }); return out; }
      const view = this.observe(plan.cwd, plan.sessionId === ANONYMOUS_BINDING ? undefined : plan.sessionId);
      if (view.receipt !== null) { out.receipt = view.receipt; return out; }
      try { out.receipt = this.runProbe(plan); out.executed = true; }
      catch (error) { out.errors.push({ step: 'probe-refresh', code: code(error) }); }
      return out; // Refresh only the actual process receipt, never overwrite valid consent.
    }
    if (existing.status !== 'missing') { out.errors.push({ step: 'consent', code: 'EXISTING_RECORD_NOT_OVERWRITTEN' }); return out; }
    if (plan.gitignore.action === 'unverifiable') { out.errors.push({ step: 'gitignore', code: 'REPOSITORY_UNVERIFIABLE' }); return out; }
    let fd: number | undefined;
    try {
      checkAncestors(plan.cwd, true);
      if (plan.gitignore.action === 'append') this.appendIgnore(plan);
      const record: WorkspaceConsent = { schema: SCHEMA, version: 1, cwd: plan.cwd, createdAt: new Date(this.now()).toISOString(), ...plan.acknowledge, probeReceipt: null };
      fd = openSync(plan.consentPath, 'wx', 0o600);
      const persist = () => {
        const info = fstatSync(fd!), named = lstatSync(plan.consentPath);
        if (!info.isFile() || info.nlink !== 1 || named.isSymbolicLink() || info.ino !== named.ino || info.dev !== named.dev) throw new Error('created consent identity changed');
        const text = JSON.stringify(record, null, 2) + '\n'; ftruncateSync(fd!, 0); writeSync(fd!, text, 0, 'utf8'); fsyncSync(fd!);
      };
      persist(); out.executed = true;
      try { out.receipt = this.runProbe(plan); record.probeReceipt = summary(out.receipt); persist(); }
      catch (error) { out.errors.push({ step: 'probe', code: code(error) }); }
    } catch (error) { out.errors.push({ step: fd === undefined ? 'consent-or-gitignore' : 'consent-summary', code: code(error) }); }
    finally { if (fd !== undefined) closeSync(fd); }
    return out;
  }
  private runProbe(plan: ConsentPlan): WorkspaceProbeReceipt {
    if (plan.probe === null) throw new Error('missing probe plan');
    const receipt = this.probes.execute(plan.probe, true);
    this.refreshed.set(this.key(plan.cwd, plan.sessionId === ANONYMOUS_BINDING ? undefined : plan.sessionId), receipt);
    // Retire this plan after a successful probe; a later TTL refresh needs a NEW exclusive UUID.
    for (const [key, saved] of this.plans) if (saved.probe?.id === plan.probe.id) this.plans.delete(key);
    return receipt;
  }
  private appendIgnore(plan: ConsentPlan): void {
    const path = plan.gitignore.path;
    try { regularFile(path); } catch (error) { if (code(error) !== 'ENOENT') throw error; }
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || !same(realpathSync(path), join(plainDirectory(plan.cwd), '.gitignore'))) throw new Error('ignore target redirected');
      writeSync(fd, plan.gitignore.appendText!); fsyncSync(fd);
    } finally { closeSync(fd); }
  }
  private rewrite(plan: ConsentPlan, record: WorkspaceConsent): void {
    checkAncestors(plan.cwd); regularFile(plan.consentPath);
    const fd = openSync(plan.consentPath, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || !same(realpathSync(plan.consentPath), join(plainDirectory(plan.cwd), '.agents', 'swarmops', 'consent.json'))) throw new Error('consent redirected');
      const text = JSON.stringify(record, null, 2) + '\n'; ftruncateSync(fd, 0); writeSync(fd, text, 0, 'utf8'); fsyncSync(fd);
    } finally { closeSync(fd); }
  }
}

/** Replace only the two authorization-sensitive gates; never touch identity/model/skill/etc. */
export function applyWorkspaceConsentChecks(checks: readonly FirstRunCheck[], view: ReturnType<WorkspaceConsentRegistry['observe']>, cwd: string): FirstRunCheck[] {
  if (view.observation.status !== 'active' || view.observation.consent === null) return [...checks];
  const consent = view.observation.consent, exposure = consentRepoExposure(cwd);
  return checks.map(check => {
    if (check.id === 'workspace') {
      if (view.receipt !== null) return { ...check, state: 'static-ok', detail: `本进程既有探针回执 ${view.receipt.id} 仍有效，SHA-256=${view.receipt.sha256}；只证该 cwd 写权限，不证明调用方身份。`, hint: undefined };
      if (check.state === 'static-ok') return check;
      return { ...check, state: 'unverifiable', detail: '一次性授权仍有效，但本进程没有未过期的真实探针回执；磁盘 consent/marker 不补可写证据。',
        hint: '程序调用 sessionWorkspaceConsent，复用已记录 acknowledge 并 confirm=true 自动刷新探针；不要求用户再次授权。' };
    }
    if (check.id === 'repo-exposure' && exposure.isRepo === true && consent.gitExposure === 'accept' && exposure.agentsIgnored === 'no') {
      return { ...check, state: 'static-ok', detail: '用户已知情接受，未忽略 .agents/；授权记录仅处理版本控制暴露面，不替代其它硬门。', hint: undefined };
    }
    if (check.id === 'repo-exposure' && consent.gitExposure === 'ignore' && exposure.agentsIgnored === 'yes') {
      return { ...check, state: 'static-ok', detail: `用户授权的忽略规则已生效：${exposure.reason}`, hint: undefined };
    }
    return check;
  });
}
