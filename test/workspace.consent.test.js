import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { McpProbe } from './mcp-probe.mjs';
import { MockDshServer, hostEnv } from './helpers.mjs';

const sourceRoot = new URL('../src/', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') && specifier.endsWith('.js')) {
    const target = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
    if (existsSync(target)) return nextResolve(target.href, context);
  }
  return nextResolve(specifier, context);
} });
const { WorkspaceConsentRegistry, applyWorkspaceConsentChecks, parseWorkspaceAcknowledgement, readWorkspaceConsent, consentRepoExposure } = await import('../src/core/workspace-consent.ts');
const { WorkspaceProbeRegistry } = await import('../src/core/preflight-evidence.ts');
const { inspectCandidateGeneration, candidateGenerationReadyCheck } = await import('../src/core/candidate-generation.ts');
hook.deregister();
const scratchRoot = process.platform === 'win32' ? 'E:\\tmp\\swarmops-consent-tests' : join(tmpdir(), 'swarmops-consent-tests');
mkdirSync(scratchRoot, { recursive: true });
const scratch = label => mkdtempSync(join(scratchRoot, label + '-'));
const ack = gitExposure => ({ agentsWrite: true, gitExposure, modelCost: true, fullAccess: true });
const checks = () => [
  { id: 'workspace', label: 'write', state: 'unverifiable', detail: 'no probe' },
  { id: 'repo-exposure', label: 'repo', state: 'unverifiable', detail: 'not ignored' },
  { id: 'current-identity', label: 'identity', state: 'unverifiable', detail: 'must not be replaced' },
];

for (const mode of ['ignored', 'unignored', 'non-repo']) test(`consent ${mode}: pure plan, exact bounded writes and actual probe receipt`, () => {
  const cwd = scratch(mode), probes = new WorkspaceProbeRegistry(), registry = new WorkspaceConsentRegistry(probes);
  if (mode !== 'non-repo') mkdirSync(join(cwd, '.git'));
  if (mode === 'ignored') writeFileSync(join(cwd, '.gitignore'), '# existing\n.agents/\n');
  if (mode === 'unignored') writeFileSync(join(cwd, '.gitignore'), '# keep this byte-for-byte prefix\n');
  const oldIgnore = existsSync(join(cwd, '.gitignore')) ? readFileSync(join(cwd, '.gitignore'), 'utf8') : null;
  const before = readdirSync(cwd);
  const plan = registry.plan(cwd, ack('ignore'), 'test-session');
  assert.deepEqual(readdirSync(cwd), before, 'planning creates no directories or files');
  assert.equal(plan.gitignore.action, mode === 'ignored' ? 'already-ignored' : mode === 'unignored' ? 'append' : 'non-repository');
  assert.match(plan.probe.id, /^[a-f0-9-]{36}$/);
  assert.equal(registry.plan(cwd, ack('ignore'), 'test-session').probe.id, plan.probe.id, 'dry to confirm keeps planned UUID');
  const result = registry.execute(plan, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.executed, true);
  assert.equal(result.receipt.id, plan.probe.id);
  assert.equal(probes.observe(result.receipt.id, cwd, 'test-session').ok, true);
  const recorded = JSON.parse(readFileSync(result.consentPath, 'utf8'));
  assert.equal(recorded.schema, 'swarmops.workspace-consent/1');
  assert.equal(recorded.cwd, cwd);
  assert.equal(recorded.gitExposure, 'ignore');
  assert.equal(recorded.probeReceipt.sha256, result.receipt.sha256);
  assert.equal(registry.observe(cwd, 'test-session').receipt.id, result.receipt.id);
  if (mode === 'unignored') {
    assert.ok(readFileSync(join(cwd, '.gitignore'), 'utf8').startsWith(oldIgnore));
    assert.match(readFileSync(join(cwd, '.gitignore'), 'utf8'), /# SwarmOps workspace consent:[^\n]+\n\.agents\/\n$/);
  } else if (mode === 'ignored') assert.equal(readFileSync(join(cwd, '.gitignore'), 'utf8'), oldIgnore);
  else assert.equal(existsSync(join(cwd, '.gitignore')), false);
  const adjusted = applyWorkspaceConsentChecks(checks(), registry.observe(cwd, 'test-session'), cwd);
  assert.equal(adjusted[0].state, 'static-ok');
  assert.equal(adjusted[2].state, 'unverifiable', 'consent never replaces identity');
  if (mode !== 'non-repo') assert.equal(adjusted[1].state, 'static-ok');
});

test('acknowledgements are complete, exact and affirmative; cwd must be an existing absolute directory', () => {
  for (const value of [undefined, {}, { ...ack('accept'), agentsWrite: false }, { ...ack('ignore'), modelCost: false },
    { ...ack('accept'), fullAccess: false }, { ...ack('accept'), gitExposure: 'maybe' }, { ...ack('accept'), token: 'not-allowed' }]) {
    assert.equal(parseWorkspaceAcknowledgement(value), undefined);
  }
  const registry = new WorkspaceConsentRegistry(new WorkspaceProbeRegistry());
  assert.throws(() => registry.plan('relative', ack('accept')));
  assert.throws(() => registry.plan(join(scratchRoot, 'does-not-exist'), ack('accept')));
  assert.deepEqual(parseWorkspaceAcknowledgement(ack('accept')), ack('accept'));
});

test('valid consent is not overwritten; accept handles exposure, expiry/restart remain unknown until an actual fresh probe', () => {
  const cwd = scratch('accept-expiry'); mkdirSync(join(cwd, '.git'));
  let now = Date.now();
  const probes = new WorkspaceProbeRegistry(() => now), registry = new WorkspaceConsentRegistry(probes, () => now);
  const first = registry.execute(registry.plan(cwd, ack('accept')), true);
  const original = readFileSync(first.consentPath, 'utf8');
  assert.equal(existsSync(join(cwd, '.gitignore')), false);
  const existing = registry.execute(registry.plan(cwd, ack('accept')), true);
  assert.equal(existing.alreadyConsented, true);
  assert.equal(existing.executed, false);
  assert.equal(readFileSync(first.consentPath, 'utf8'), original);
  const accepted = applyWorkspaceConsentChecks(checks(), registry.observe(cwd, 'another-session'), cwd);
  assert.equal(accepted[0].state, 'static-ok', 'anonymous binding is only cwd/process writability, never identity');
  assert.match(accepted[0].detail, /不证明调用方身份/);
  assert.equal(accepted[1].state, 'static-ok'); assert.match(accepted[1].detail, /用户已知情接受，未忽略/);
  assert.equal(accepted[2].state, 'unverifiable');
  now += 10 * 60_000 + 1;
  const expired = applyWorkspaceConsentChecks(checks(), registry.observe(cwd), cwd);
  assert.equal(expired[0].state, 'unverifiable'); assert.match(expired[0].hint, /sessionWorkspaceConsent/);
  assert.match(expired[0].hint, /不要求用户再次授权/);
  const refreshed = registry.execute(registry.plan(cwd, ack('accept')), true);
  assert.deepEqual(refreshed.errors, []); assert.equal(refreshed.alreadyConsented, true);
  assert.notEqual(refreshed.receipt.id, first.receipt.id, 'refresh uses a new exclusive UUID; expired marker is not overwritten');
  assert.equal(readFileSync(first.consentPath, 'utf8'), original, 'refresh does not rewrite the authorization');
  assert.equal(existsSync(first.receipt.path), true);
  const restarted = new WorkspaceConsentRegistry(new WorkspaceProbeRegistry());
  assert.equal(restarted.observe(cwd).observation.status, 'active'); assert.equal(restarted.observe(cwd).receipt, null);
  const restartedRefresh = restarted.execute(restarted.plan(cwd, ack('accept')), true);
  assert.equal(restartedRefresh.executed, true, 'restart needs a real exclusive probe even on direct confirmation');
  assert.equal(restartedRefresh.alreadyConsented, true);
  assert.notEqual(restartedRefresh.receipt.id, refreshed.receipt.id);
  assert.equal(readFileSync(first.consentPath, 'utf8'), original, 'restart refresh preserves the consent bytes');
  const policyChange = registry.execute(registry.plan(cwd, ack('ignore')), true);
  assert.equal(policyChange.alreadyConsented, true); assert.equal(policyChange.errors[0].code, 'EXISTING_POLICY_NOT_OVERWRITTEN');
  assert.equal(readFileSync(first.consentPath, 'utf8'), original);
});

test('revoke dry plan is read-only and confirmed revoke only adds revokedAt; files and ignore rule stay', () => {
  const cwd = scratch('revoke'); mkdirSync(join(cwd, '.git'));
  const registry = new WorkspaceConsentRegistry(new WorkspaceProbeRegistry());
  const first = registry.execute(registry.plan(cwd, ack('ignore'), 'audit-session'), true);
  const before = JSON.parse(readFileSync(first.consentPath, 'utf8')), ignore = readFileSync(join(cwd, '.gitignore'), 'utf8');
  const revoke = registry.plan(cwd, ack('ignore'), 'audit-session', true);
  assert.equal(JSON.parse(readFileSync(first.consentPath, 'utf8')).revokedAt, undefined);
  assert.throws(() => registry.execute(revoke, false), /confirmation/);
  const result = registry.execute(revoke, true);
  assert.deepEqual(result.errors, []); assert.equal(result.revoked, true);
  const after = JSON.parse(readFileSync(first.consentPath, 'utf8'));
  assert.ok(Number.isFinite(Date.parse(after.revokedAt))); delete after.revokedAt;
  assert.deepEqual(after, before);
  assert.equal(readFileSync(join(cwd, '.gitignore'), 'utf8'), ignore);
  assert.equal(existsSync(first.receipt.path), true);
  assert.equal(registry.observe(cwd, 'audit-session').receipt, null);
  assert.deepEqual(applyWorkspaceConsentChecks(checks(), registry.observe(cwd), cwd), checks());
});

test('nested workspace ignores only its own .gitignore, never parent repo files', () => {
  const parent = scratch('nested'); mkdirSync(join(parent, '.git'));
  writeFileSync(join(parent, '.gitignore'), '# parent unchanged\n');
  const cwd = join(parent, 'nested project'); mkdirSync(cwd);
  const registry = new WorkspaceConsentRegistry(new WorkspaceProbeRegistry());
  const result = registry.execute(registry.plan(cwd, ack('ignore')), true);
  assert.deepEqual(result.errors, []);
  assert.equal(readFileSync(join(parent, '.gitignore'), 'utf8'), '# parent unchanged\n');
  assert.equal(consentRepoExposure(cwd).agentsIgnored, 'yes');
});

test('invalid or cwd-mismatched consent cannot grant either gate or be silently overwritten', () => {
  const cwd = scratch('invalid'); mkdirSync(join(cwd, '.agents', 'swarmops'), { recursive: true });
  const file = join(cwd, '.agents', 'swarmops', 'consent.json');
  writeFileSync(file, JSON.stringify({ schema: 'swarmops.workspace-consent/1', cwd: 'wrong' }));
  const before = readFileSync(file, 'utf8');
  const registry = new WorkspaceConsentRegistry(new WorkspaceProbeRegistry());
  assert.equal(readWorkspaceConsent(cwd).status, 'invalid');
  const result = registry.execute(registry.plan(cwd, ack('accept')), true);
  assert.equal(result.errors[0].code, 'EXISTING_RECORD_NOT_OVERWRITTEN');
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(applyWorkspaceConsentChecks(checks(), registry.observe(cwd), cwd), checks());
});

for (const mode of ['same', 'different', 'missing', 'ambiguous', 'non-generation']) test(`generation ${mode}: exact version/hash or unknown, only mismatch is a blocking ready check`, () => {
  const harness = scratch('generation-' + mode), live = join(harness, 'profiles', '.generations', 'live'); mkdirSync(live, { recursive: true });
  const loadedTag = 'swarmops+1.2.3+aaaaaaaaaaaa';
  if (!['missing', 'non-generation'].includes(mode)) mkdirSync(join(live, mode === 'different' ? 'swarmops+1.2.4+bbbbbbbbbbbb' : loadedTag));
  if (mode === 'ambiguous') mkdirSync(join(live, 'swarmops+1.2.4+bbbbbbbbbbbb'));
  const entry = mode === 'non-generation' ? join(harness, 'checkout', 'src', 'server.ts') : join(harness, 'old', loadedTag, 'dist', 'mcp', 'server.js');
  const result = inspectCandidateGeneration(entry, harness);
  assert.equal(result.state, ['same', 'different'].includes(mode) ? mode : 'unknown');
  const check = candidateGenerationReadyCheck(result);
  if (mode === 'different') { assert.equal(check.state, 'missing-prerequisite'); assert.match(check.hint, /手动重开 DSH 一次/); assert.match(check.hint, /不能自动重启/); }
  else assert.equal(check, null);
});

test('MCP source integration: missing ack rejects, dry wins, consent writes/probes, firstRun preserves all other gates', { timeout: 15_000 }, async () => {
  const root = scratch('mcp'), cwd = join(root, 'project'), harness = join(root, 'harness'), profile = join(harness, 'profiles', 'web');
  mkdirSync(join(cwd, '.git'), { recursive: true }); mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, 'cordis.patch.yml'), '- insert: []\n');
  const preload = join(root, 'source-hook.mjs');
  writeFileSync(preload, `import {registerHooks} from 'node:module'; import {existsSync} from 'node:fs'; const root=${JSON.stringify(sourceRoot)}; registerHooks({resolve(s,c,n){if(c.parentURL?.startsWith(root)&&s.startsWith('.')&&s.endsWith('.js')){const u=new URL(s.slice(0,-3)+'.ts',c.parentURL);if(existsSync(u))return n(u.href,c);}return n(s,c);}});`);
  const mock = new MockDshServer(); let probe;
  try {
    await mock.start(cwd, join(root, 'other'));
    const log = join(root, 'harness.log'); mock.writeHarnessLog(log);
    const env = hostEnv({ DSH_HOME: harness, DSH_PROFILE: 'web', DSH_PROFILE_DIR: profile,
      SWARMOPS_HARNESS_LOG: log, SWARMOPS_AUDIT_DIR: join(root, 'audit'), SWARMOPS_DISABLE_REMOTE_EVENTS: '1',
      PYTHONUTF8: '1', TEMP: root, TMP: root });
    probe = new McpProbe(spawn(process.execPath, ['--import', pathToFileURL(preload).href, fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url))], { env, cwd: fileURLToPath(new URL('..', import.meta.url)) }), { firstHandshakeTimeoutMs: 4000, requestTimeoutMs: 4000 });
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'consent-directed', version: '1' } });
    probe.notify('notifications/initialized', {});
    const tools = await probe.request('tools/list', {}); assert.ok(tools.result.tools.some(tool => tool.name === 'sessionWorkspaceConsent'));
    const call = async (name, args) => { const response = await probe.request('tools/call', { name, arguments: args }); return { error: response.result.isError, body: JSON.parse(response.result.content[0].text) }; };
    for (const acknowledge of [undefined, {}, { ...ack('accept'), fullAccess: false }]) {
      const invalid = await call('sessionWorkspaceConsent', { cwd, acknowledge, confirm: true });
      assert.equal(invalid.error, true); assert.match(JSON.stringify(invalid.body), /用户未完成一次性授权/);
    }
    assert.equal(existsSync(join(cwd, '.agents')), false);
    const dry = await call('sessionWorkspaceConsent', { cwd, acknowledge: ack('accept'), confirm: true, dry_run: true });
    assert.equal(dry.body.dryRun, true); assert.equal(existsSync(join(cwd, '.agents')), false);
    assert.equal(existsSync(join(cwd, '.gitignore')), false);
    const actual = await call('sessionWorkspaceConsent', { cwd, acknowledge: ack('accept'), confirm: true });
    assert.equal(actual.error, false, JSON.stringify(actual.body)); assert.equal(actual.body.executed, true);
    assert.equal(actual.body.receipt.id, dry.body.plan.probe.id);
    assert.equal(mock.requests.length, 0, 'consent never looks up a session or sends a model/RPC request');
    const check = await call('sessionFirstRunCheck', { cwd, taskProfile: 'medium' });
    assert.equal(check.error, false, JSON.stringify(check.body));
    assert.equal(check.body.checks.find(item => item.id === 'workspace').state, 'static-ok');
    assert.equal(check.body.checks.find(item => item.id === 'repo-exposure').state, 'static-ok');
    assert.equal(check.body.checks.find(item => item.id === 'current-identity').state, 'unverifiable');
    assert.equal(check.body.verdict.mayOpenWindow, false, 'consent does not skip identity or other hard gates');
    assert.equal(check.body.candidateIdentity.generation.state, 'unknown', 'source checkout must not claim a generation');
    assert.equal(check.body.workspaceConsent.status, 'active');
    assert.deepEqual(check.body.workspaceConsent.acknowledge, ack('accept'), 'reuse only the exact stored choice');
    const consentBefore = readFileSync(actual.body.consentPath, 'utf8');
    const reused = await call('sessionWorkspaceConsent', { cwd, acknowledge: check.body.workspaceConsent.acknowledge, confirm: true });
    assert.equal(reused.error, false);
    assert.equal(reused.body.alreadyConsented, true);
    assert.equal(reused.body.executed, false, 'valid receipt reuse is not another write');
    assert.equal(reused.body.receipt.id, actual.body.receipt.id);
    const refreshed = await call('sessionWorkspaceConsent', { cwd, sessionId: 'new-audit-session', acknowledge: check.body.workspaceConsent.acknowledge, confirm: true });
    assert.equal(refreshed.error, false);
    assert.equal(refreshed.body.alreadyConsented, true);
    assert.equal(refreshed.body.executed, false, 'an anonymous cwd/process receipt remains valid for a new audit binding');
    assert.equal(refreshed.body.receipt.id, actual.body.receipt.id, 'do not create a redundant probe when the current-process receipt is valid');
    assert.equal(readFileSync(actual.body.consentPath, 'utf8'), consentBefore, 'refresh preserves original policy bytes');
    const revoked = await call('sessionWorkspaceConsent', { cwd, acknowledge: ack('accept'), revoke: true, confirm: true });
    assert.equal(revoked.body.revoked, true); assert.equal(existsSync(actual.body.receipt.path), true);
    const after = await call('sessionFirstRunCheck', { cwd, taskProfile: 'medium' });
    assert.equal(after.body.checks.find(item => item.id === 'workspace').state, 'unverifiable');
    assert.equal(after.body.checks.find(item => item.id === 'repo-exposure').state, 'unverifiable');
  } finally { if (probe) await probe.close(); await mock.stop(); }
});
