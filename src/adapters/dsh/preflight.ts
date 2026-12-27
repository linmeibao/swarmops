/** Shared MCP/CLI observation path for SO-01; never accepts caller-supplied proofs. */
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { judgePreflight } from '../../core/firstrun.js';
import type { FirstRunCheck } from '../../core/firstrun.js';
import { inspectBundledSkillConsumption, planWorkspaceProbe, WorkspaceProbeRegistry } from '../../core/preflight-evidence.js';
import type { WorkspaceProbePlan, WorkspaceProbeReceipt } from '../../core/preflight-evidence.js';
import { lookupBackendWorkspace } from './workspace.js';
import { eventCursors, readEvents, validateMetadata } from './watch.js';

import type { SessionInfo } from '../../core/types.js';

export interface FrozenSessionCursor {
  cwd: string;
  sessionDir: string | null;
  afterSeq: number;
}

/** Freeze a caller-named idle session from the durable log; no latest-session guessing. */
export async function freezeSessionCursor(sessionsRoot: string, rows: readonly SessionInfo[], sessionId: string): Promise<FrozenSessionCursor> {
  const matches = rows.filter(row => row.sessionId === sessionId);
  if (matches.length !== 1) throw new Error('sessionId does not identify exactly one projected session');
  const row = matches[0]!;
  const cwd = typeof row.cwd === 'string' ? row.cwd : row.projections?.values?.cwd;
  if (typeof cwd !== 'string' || cwd.trim() === '') throw new Error('session cwd is not projected');
  if (row.running === true || (row.running !== false && row.blank !== true)) {
    throw new Error('session idle state is not independently confirmed; cannot freeze a new prompt cursor');
  }
  if (!sessionId.trim() || /[\\/]/.test(sessionId) || sessionId === '.' || sessionId === '..') throw new Error('invalid session path identity');
  const bare = sessionId.startsWith('session-') ? sessionId.slice(8) : sessionId;
  const names = [...new Set([sessionId, bare, `session-${bare}`])];
  const dirs: string[] = [];
  // Unlike locateSessionDir's legacy first-hit contract, new run linkage rejects duplicate directories.
  // A read denial is never treated as an empty/blank session.
  for (const workspace of readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!workspace.isDirectory() || workspace.isSymbolicLink()) continue;
    for (const name of names) {
      const candidate = join(sessionsRoot, workspace.name, name);
      const info = lstatSync(candidate, { throwIfNoEntry: false });
      if (info === undefined) continue;
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('session directory is redirected or not a directory');
      dirs.push(candidate);
    }
  }
  if (dirs.length > 1) throw new Error('session directory identity is ambiguous');
  const sessionDir = dirs[0] ?? null;
  if (sessionDir === null) {
    if (row.blank !== true) throw new Error('session directory missing and session is not confirmed blank');
    return { cwd, sessionDir: null, afterSeq: -1 };
  }
  const entries = readdirSync(sessionDir);
  const hasLog = entries.some(name => /^session\.(?:v\d+\.jsonl(?:\.zstd)?|jsonl(?:\.zstd)?)$/.test(name));
  if (!hasLog) {
    if (row.blank !== true || entries.length !== 0) throw new Error('session directory contains no readable supported log');
    return { cwd, sessionDir, afterSeq: -1 };
  }
  const loaded = await readEvents(sessionDir, sessionId, cwd);
  validateMetadata(loaded.events);
  const cursors = eventCursors(loaded.events);
  if (cursors.kind !== 'seq') throw new Error('demo linkage requires durable seq cursors');
  const body = loaded.events.filter(event => event['type'] !== 'session');
  if (body.length === 0) {
    if (row.blank !== true) throw new Error('header-only log is not independently confirmed blank');
    return { cwd, sessionDir, afterSeq: -1 };
  }
  const last = body.at(-1)?.['seq'];
  if (typeof last !== 'number' || !Number.isSafeInteger(last) || last < 0) throw new Error('last durable session seq is invalid');
  const lastBoundary = body.filter(event => event['type'] === 'turn/start' || event['type'] === 'turn/end').at(-1);
  if (lastBoundary?.['type'] === 'turn/start') throw new Error('session log still contains an open turn');
  return { cwd, sessionDir, afterSeq: last };
}

/** For independent evidence: find exactly one directory and validate header + durable seq metadata. */
export async function readSessionEvidence(sessionsRoot: string, sessionId: string, cwd: string): Promise<Record<string, unknown>[]> {
  const bare = sessionId.startsWith('session-') ? sessionId.slice(8) : sessionId;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bare)) throw new Error('evidence requires full session UUID');
  const candidates: string[] = [];
  for (const workspace of readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!workspace.isDirectory() || workspace.isSymbolicLink()) continue;
    for (const name of [bare, `session-${bare}`]) {
      const candidate = join(sessionsRoot, workspace.name, name);
      const info = lstatSync(candidate, { throwIfNoEntry: false });
      if (info === undefined) continue;
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('evidence session directory is redirected');
      candidates.push(candidate);
    }
  }
  if (candidates.length !== 1) throw new Error('evidence session directory is absent or ambiguous');
  let loaded: Awaited<ReturnType<typeof readEvents>>;
  try { loaded = await readEvents(candidates[0]!, `session-${bare}`, cwd); }
  catch (error: unknown) {
    if (!(error instanceof Error) || !error.message.includes('会话 UUID 与锁定目标不符')) throw error;
    loaded = await readEvents(candidates[0]!, bare, cwd);
  }
  validateMetadata(loaded.events);
  const sequence = eventCursors(loaded.events);
  if (sequence.kind !== 'seq' || sequence.cursors.some(seq => !Number.isSafeInteger(seq))) throw new Error('evidence requires safe durable seq metadata');
  return loaded.events;
}

export interface WorkspaceEvidenceOptions {
  cwd: string;
  sessionId?: string;
  identityVerified: boolean;
  harnessHome: string;
  sessionsRoot: string;
  packageRoot: string;
  otherChecks: readonly FirstRunCheck[];
  probes: WorkspaceProbeRegistry;
  probeRequested: boolean;
  probeConfirmed: boolean;
  probeId?: string;
}
export interface WorkspaceEvidenceResult {
  checks: FirstRunCheck[];
  probePlan: WorkspaceProbePlan | null;
  probeReceipt: WorkspaceProbeReceipt | null;
  probeExecuted: boolean;
  notes: string[];
  invalidArgs?: string;
}

export async function collectWorkspaceEvidence(options: WorkspaceEvidenceOptions): Promise<WorkspaceEvidenceResult> {
  const { cwd, sessionId } = options;
  const result: WorkspaceEvidenceResult = { checks: [], probePlan: null, probeReceipt: null, probeExecuted: false, notes: [] };
  const registered = lookupBackendWorkspace(options.harnessHome, cwd);
  result.checks.push({
    id: 'workspace-registration', label: '宿主已添加真实根工作区',
    state: registered === undefined ? 'unverifiable' : 'static-ok',
    detail: registered === undefined
      ? '后端工作区存储没有唯一的精确根路径匹配；缓存或会话 cwd 不补证。'
      : `独立读取后端工作区存储：cwd 精确匹配唯一工作区 ${registered}；没有自动添加或修改宿主配置。`,
  });
  let skill: FirstRunCheck = {
    id: 'bundled-skill-consumption', label: '当前会话实际加载的 bundled 调度规程', state: 'unverifiable',
    detail: '无法独立读取绑定 sessionId/cwd 的原生技能加载记录；不得由 args 自报来源补证。',
  };
  if (options.identityVerified && sessionId !== undefined) {
    try {
      const events = await readSessionEvidence(options.sessionsRoot, sessionId, cwd);
      const content = readFileSync(join(options.packageRoot, 'skills', 'batch-dispatch-dsh', 'SKILL.md'), 'utf8');
      const evidence = inspectBundledSkillConsumption(events, content);
      skill = {
        id: skill.id, label: skill.label, state: evidence.ok ? 'static-ok' : 'unverifiable',
        detail: evidence.ok
          ? `独立读取原生 skill 调用 ${evidence.callSeq} → 结果 ${evidence.resultSeq}；来源=${evidence.source === 'directory-attested' ? `当前包资源目录 ${evidence.directory}（官方目录输出未提供 provider 标签）` : `provider=${evidence.provider}`}；正文 SHA-256=${evidence.sha256} 与当前包一致。此项不证明模型执行质量。`
          : evidence.reason,
        hint: evidence.ok ? undefined : '先通过原生 skill 工具加载当前插件的 batch-dispatch-dsh，再重新检查；不恢复旧用户副本冒充插件来源。',
      };
    } catch { /* Retain unverifiable; never promote a failed read. */ }
    if (options.probeRequested || options.probeId !== undefined) {
      try { result.probePlan = planWorkspaceProbe(cwd, sessionId, options.probeId); }
      catch { result.invalidArgs = 'workspaceProbeId 必须是预演返回的 UUID，cwd 必须为绝对目录'; return result; }
      if (options.probeId !== undefined) {
        const observed = options.probes.observe(options.probeId, cwd, sessionId);
        if (observed.ok) result.probeReceipt = observed.receipt;
      }
      if (options.probeRequested && options.probeConfirmed && result.probeReceipt === null) {
        // Replace the provisional unknowns rather than counting both old and newly observed facts.
        const otherChecks = options.otherChecks.filter(check => !['workspace', 'workspace-registration', 'bundled-skill-consumption'].includes(check.id));
        const verdict = judgePreflight([...otherChecks, ...result.checks, skill]);
        if (verdict.mayOpenWindow) {
          try {
            result.probeReceipt = options.probes.execute(result.probePlan, true);
            result.probeExecuted = true;
          } catch (error: unknown) {
            const code = (error as NodeJS.ErrnoException).code;
            result.notes.push(`工作区探针未获可写证据（${typeof code === 'string' ? code : 'probe-failed'}）；不改权限、不删除或覆盖现场。`);
          }
        } else result.notes.push('其他前置尚未通过：本次没有执行写探针。');
      }
    }
  } else if (options.probeRequested || options.probeId !== undefined) {
    result.notes.push('调用方 sessionId/cwd 尚未核对，不规划或执行写探针。');
  }
  result.checks.push(skill, {
    id: 'workspace', label: '工作区可写性（当前核验进程）',
    state: result.probeReceipt === null ? 'unverifiable' : 'static-ok',
    detail: result.probeReceipt === null
      ? '没有本进程已确认且未过期的写入/回读回执；默认检查保持只读，目录存在或 marker 文件本身不补证。'
      : `本进程已独占写入并回读 ${result.probeReceipt.bytes} 字节；SHA-256=${result.probeReceipt.sha256}；回执 ${result.probeReceipt.id}。仅证此进程，不证明父会话沙箱或未来 worker 可写。`,
    hint: result.probeReceipt === null ? 'probeWorkspace=true,dry_run=true 取精确计划；确认后携 workspaceProbeId、probeWorkspace=true、confirm=true 重检。' : undefined,
  });
  return result;
}

export function mergeWorkspaceChecks(checks: readonly FirstRunCheck[], result: WorkspaceEvidenceResult): FirstRunCheck[] {
  const replacements = new Map(result.checks.map(check => [check.id, check]));
  const merged = checks.map(check => replacements.get(check.id) ?? check);
  for (const check of result.checks) if (!merged.some(item => item.id === check.id)) merged.push(check);
  return merged;
}
