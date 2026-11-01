import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectWorkspaceEvidence, freezeSessionCursor, mergeWorkspaceChecks, readSessionEvidence } from '../dist/adapters/dsh/preflight.js';
import { WorkspaceProbeRegistry } from '../dist/core/preflight-evidence.js';
import { judgePreflight } from '../dist/core/firstrun.js';
import { makeScratch } from './helpers.mjs';
const UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SID = `session-${UUID}`;
const BODY = '# test dispatch instructions\n';
function setup(label) {
  const root = makeScratch(label), cwd = join(root, 'project'), harnessHome = join(root, 'harness'), sessionsRoot = join(harnessHome, 'sessions');
  const packageRoot = join(root, 'package'), dir = join(sessionsRoot, '--project--', SID);
  mkdirSync(cwd, { recursive: true }); mkdirSync(dir, { recursive: true });
  mkdirSync(join(packageRoot, 'skills', 'batch-dispatch-dsh'), { recursive: true });
  writeFileSync(join(packageRoot, 'skills', 'batch-dispatch-dsh', 'SKILL.md'), BODY, 'utf8');
  mkdirSync(join(harnessHome, 'storages'), { recursive: true });
  writeFileSync(join(harnessHome, 'storages', 'workspace.json'), JSON.stringify({ unit: { name: 'workspace' }, tables: { workspaces: { exact: { path: cwd } } } }), 'utf8');
  return { cwd, harnessHome, sessionsRoot, packageRoot, dir };
}
function log(fixture, events = []) {
  writeFileSync(join(fixture.dir, 'session.v4.jsonl'), [
    { type: 'session', id: SID, cwd: fixture.cwd, version: 4, createdAt: 100 },
    ...events.map((e, i) => ({ ...e, seq: i, time: 110 + i })),
  ].map(JSON.stringify).join('\n') + '\n', 'utf8');
}
function skillLog(fixture) {
  log(fixture, [
    { type: 'tool/call', data: { callId: 'skill-load', name: 'skill', arguments: JSON.stringify({ name: 'batch-dispatch-dsh' }) } },
    { type: 'tool/result', data: { message: { isError: false, toolCallId: 'skill-load', content: [{ type: 'text', text:
      `<skill_content name="batch-dispatch-dsh">\n<skill_resources>\nResources for this skill are managed by provider "swarmops-bundled".\n</skill_resources>\n<skill_instructions>\n${BODY}\n</skill_instructions>\n</skill_content>` }] } } },
  ]);
}
const initialChecks = () => ['workspace', 'workspace-registration', 'bundled-skill-consumption'].map(id => ({ id, label: id, state: 'unverifiable', detail: 'provisional only' }));

test('SO-01 adapter replaces provisional unknowns; only confirmed probe plus actual store/skill observations yield ready', async () => {
  const f = setup('preflight-adapter-positive'); skillLog(f);
  const options = { ...f, sessionId: SID, identityVerified: true, otherChecks: initialChecks(), probes: new WorkspaceProbeRegistry(), probeRequested: true, probeConfirmed: false };
  const dry = await collectWorkspaceEvidence(options);
  assert.equal(dry.probeExecuted, false); assert.equal(existsSync(join(f.cwd, '.agents')), false);
  assert.equal(judgePreflight(mergeWorkspaceChecks(options.otherChecks, dry)).mayOpenWindow, false);
  const confirmed = await collectWorkspaceEvidence({ ...options, probeConfirmed: true, probeId: dry.probePlan.id });
  assert.equal(confirmed.probeExecuted, true);
  assert.equal(judgePreflight(mergeWorkspaceChecks(options.otherChecks, confirmed)).mayOpenWindow, true);
  assert.equal(existsSync(confirmed.probeReceipt.path), true);
});

test('SO-01 missing caller identity or ambiguous backend ownership causes zero probe writes', async () => {
  const f = setup('preflight-adapter-negative'); skillLog(f);
  const options = { ...f, sessionId: SID, identityVerified: false, otherChecks: [], probes: new WorkspaceProbeRegistry(), probeRequested: true, probeConfirmed: true };
  const noIdentity = await collectWorkspaceEvidence(options);
  assert.equal(noIdentity.probeExecuted, false); assert.equal(noIdentity.probePlan, null);
  writeFileSync(join(f.harnessHome, 'storages', 'workspace.json'), JSON.stringify({ tables: { workspaces: { a: { path: f.cwd }, b: { path: f.cwd } } } }), 'utf8');
  const ambiguous = await collectWorkspaceEvidence({ ...options, identityVerified: true });
  assert.equal(ambiguous.probeExecuted, false); assert.equal(existsSync(join(f.cwd, '.agents')), false);
});

test('SO-04 fresh blank with no log directory freezes at -1; explicit running overrides blank', async () => {
  const f = setup('freeze-fresh-blank');
  const unused = 'session-99999999-aaaa-4bbb-8ccc-dddddddddddd';
  const row = { sessionId: unused, cwd: f.cwd, blank: true, running: false };
  assert.deepEqual(await freezeSessionCursor(f.sessionsRoot, [row], unused), { cwd: f.cwd, sessionDir: null, afterSeq: -1 });
  await assert.rejects(() => freezeSessionCursor(f.sessionsRoot, [{ ...row, running: true }], unused), /idle state/);
  await assert.rejects(() => freezeSessionCursor(f.sessionsRoot, [{ ...row, blank: false }], unused), /missing/);
});

test('SO-04 header-only blank, duplicate identities and open turns remain distinct', async () => {
  const f = setup('freeze-header-only'); log(f);
  const row = { sessionId: SID, cwd: f.cwd, blank: true, running: false };
  assert.equal((await freezeSessionCursor(f.sessionsRoot, [row], SID)).afterSeq, -1);
  log(f, [{ type: 'turn/start', data: {} }]);
  await assert.rejects(() => freezeSessionCursor(f.sessionsRoot, [{ ...row, blank: false }], SID), /open turn/);
  mkdirSync(join(f.sessionsRoot, '--another--', SID), { recursive: true });
  await assert.rejects(() => readSessionEvidence(f.sessionsRoot, SID, f.cwd), /ambiguous/);
});
