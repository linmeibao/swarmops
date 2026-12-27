import test from 'node:test';
import assert from 'node:assert/strict';
import { compactFirstRunPayload } from '../src/core/first-value.ts';

test('summary removes only the duplicate table, never a gate, unknown, receipt or failure', () => {
  const payload = {
    schema: 'swarmops.firstrun-check/1',
    checks: [
      { id: 'current-identity', state: 'unverifiable', detail: 'unproved caller' },
      { id: 'workspace-write', state: 'missing-prerequisite', hint: 'do not launch' },
      { id: 'skill-source', state: 'static-ok', evidence: { sha256: 'observed' } },
    ],
    verdict: { mayOpenWindow: false, blockers: ['workspace-write'], unknowns: ['current-identity'] },
    workspaceProbe: { id: 'planned-only', executed: false, receipt: null },
    candidateIdentity: { matchesStartupDisk: false, dependencyGraphVerified: false },
    workerRuntime: { executable: 'absolute-host-path', source: 'actual-host', warnings: ['not a sandbox'] },
    rendered: 'the same long diagnostic table\n'.repeat(30),
  };
  const before = JSON.stringify(payload);
  const result = compactFirstRunPayload(payload);
  const { rendered, ...expected } = payload;
  assert.deepEqual(result, { ...expected, detail: 'summary' });
  assert.equal(JSON.stringify(payload), before);
  assert.ok(JSON.stringify(result).length < JSON.stringify(payload, null, 2).length);
});

// These transport cases depend on the caller's unified build of dist/mcp/server.js.
// Imports stay inside the cases so --test-name-pattern=summary remains source-only.
for (const scenario of ['accepted', 'unknown', 'upstream-rejected', 'null-cursor', 'dry-run', 'default-dry-run']) {
  test(`watcherTask transport ${scenario}: server evidence only, no extra RPC or replay`, { timeout: 20_000 }, async () => {
    const { spawn } = await import('node:child_process');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { SERVER_JS, PKG_ROOT, MockDshServer, hostEnv, makeScratch, withMockProbe, writeSyntheticV4Log } = await import('./helpers.mjs');
    const { McpProbe } = await import('./mcp-probe.mjs');
    const scratch = makeScratch(`watcher-task-${scenario}`);
    const cwd = join(scratch, 'project');
    const harness = join(scratch, 'harness');
    const sessionsRoot = join(harness, 'sessions');
    const profile = join(harness, 'profiles', 'web');
    const mock = new MockDshServer();
    await withMockProbe(mock, async useProbe => {
      await mock.start(cwd, join(scratch, 'other'));
      mkdirSync(cwd, { recursive: true });
      mkdirSync(profile, { recursive: true });
      mkdirSync(join(harness, 'storages'), { recursive: true });
      writeFileSync(join(harness, 'storages', 'workspace.json'), JSON.stringify({ unit: { name: 'workspace' }, tables: { workspaces: { only: { path: cwd } } } }), 'utf8');
      const workerSessionId = mock.items[0].sessionId;
      mock.items[0].running = scenario === 'null-cursor';
      const sessionDir = join(sessionsRoot, '--fixture--', workerSessionId);
      // An existing completed terminal must not promote a failed delivery to accepted.
      await writeSyntheticV4Log(sessionDir, { uuid: workerSessionId.slice(8), cwd, events: [
        { type: 'turn/start', data: {} },
        { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
      ] });
      const requests = [];
      const handle = mock.handle.bind(mock);
      mock.handle = (req, res) => {
        if (req.method !== 'POST' || req.url !== '/api/session/prompt') return handle(req, res);
        mock.requests.push(`${req.method} ${req.url}`);
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          requests.push(JSON.parse(body));
          res.writeHead(scenario === 'unknown' ? 503 : 200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'server-response', result: scenario === 'upstream-rejected'
            ? { ok: false, error: { code: 'TEST_REJECTION', message: 'do not replay' } }
            : { ok: true, value: { watcherTask: { description: 'fake', prompt: 'UPSTREAM_FAKE_TASK' }, frozenAfterSeq: 9000, deliveryState: 'accepted' } } }));
        });
      };
      const env = hostEnv({
        DSH_HOME: harness, DSH_PROFILE: 'web', DSH_PROFILE_DIR: profile,
        SWARMOPS_HARNESS_HOME: harness, SWARMOPS_PROFILE_DIR: profile, SWARMOPS_SESSIONS_ROOT: sessionsRoot,
        SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'), SWARMOPS_AUDIT_DIR: join(scratch, 'audit'), SWARMOPS_DISABLE_REMOTE_EVENTS: '1',
      });
      mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
      const probe = useProbe(() => new McpProbe(spawn(process.execPath, [SERVER_JS], { cwd: PKG_ROOT, env }), { firstHandshakeTimeoutMs: 4000 }));
      await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'watcher-task-test', version: '1' } });
      probe.notify('notifications/initialized', {});
      const isDry = scenario === 'dry-run' || scenario === 'default-dry-run';
      const arguments_ = {
        sessionId: workerSessionId, content: 'CALLER_BUSINESS_BODY_DO_NOT_FORWARD',
        ...(scenario === 'default-dry-run' ? {} : { confirm: true }), ...(scenario === 'dry-run' ? { dry_run: true } : {}),
        // Extra caller fields are never evidence or task instructions.
        frozenAfterSeq: 9000, watcherShell: 'evil-shell', watcherCommand: 'CALLER_FAKE_COMMAND',
        watcherTask: { description: 'fake', prompt: 'CALLER_FAKE_TASK' }, parentAgentId: 'CALLER_FAKE_PARENT',
        deliveryState: 'accepted', sessionDir: 'CALLER_FAKE_DIR',
      };
      const before = mock.requests.length;
      const response = await probe.request('tools/call', { name: 'sessionPrompt', arguments: arguments_ });
      const result = JSON.parse(response.result.content[0].text);
      const rpc = mock.requests.slice(before).filter(line => line.startsWith('POST /api/'));
      assert.equal(requests.length, isDry ? 0 : 1, 'no extra prompt delivery or replay');
      assert.equal(rpc.filter(line => line === 'POST /api/session/list').length, isDry ? 1 : 2, 'only pre-freeze + existing post-readback; no task RPC');
      assert.equal(rpc.length, isDry ? 1 : 3, 'task projection must not call additional tools/RPC');
      if (isDry) {
        assert.equal(result.dryRun, true);
        assert.equal(result.watcherTask, null);
        assert.equal(result.watcherTaskStatus, 'dry-run');
        assert.equal(Object.hasOwn(result, 'requestId'), false);
      } else if (scenario === 'unknown' || scenario === 'upstream-rejected') {
        assert.equal(response.result.isError, true);
        assert.equal(result.deliveryState, 'unknown', 'current adapter cannot prove rejection, even from an error envelope');
        assert.equal(result.watcherTask, null);
        assert.equal(result.watcherTaskStatus, 'not-accepted');
        assert.match(result.requestId, /^[0-9a-f-]{36}$/i);
      } else {
        assert.notEqual(response.result.isError, true);
        assert.equal(result.deliveryState, 'accepted');
        if (scenario === 'null-cursor') {
          assert.equal(result.frozenAfterSeq, null);
          assert.equal(result.watcherCommand, null);
          assert.equal(result.watcherTask, null);
          assert.equal(result.watcherTaskStatus, 'missing-frozen-cursor');
        } else {
          assert.equal(result.frozenAfterSeq, 1);
          assert.equal(result.sessionDir, sessionDir);
          assert.equal(result.watcherTaskStatus, 'ready');
          assert.deepEqual(Object.keys(result.watcherTask).sort(), ['description', 'prompt']);
          const line = result.watcherTask.prompt.split('\n').find(line => line.startsWith('WATCHER_BINDING_JSON='));
          const binding = JSON.parse(line.slice('WATCHER_BINDING_JSON='.length));
          assert.deepEqual(binding, { workerSessionId, cwd, sessionDir, frozenAfterSeq: 1, watcherShell: result.watcherShell, watcherCommand: result.watcherCommand });
          assert.equal(result.watcherShell, process.platform === 'win32' ? 'powershell' : 'posix-sh');
          for (const malicious of ['CALLER_FAKE', 'UPSTREAM_FAKE_TASK', 'CALLER_BUSINESS_BODY_DO_NOT_FORWARD']) assert.equal(result.watcherTask.prompt.includes(malicious), false);
        }
      }
      assert.equal(mock.requests.filter(line => /\/api\/(session\/create|commands\/execute)/.test(line)).length, 0, 'no watcher startup or worker open');
    });
  });
}

test('sessionOpen transport: explicit dry-run beats confirm; boolean guard and direct-confirm descriptions', { timeout: 20_000 }, async () => {
  const { spawn } = await import('node:child_process');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { SERVER_JS, PKG_ROOT, MockDshServer, hostEnv, makeScratch, withMockProbe } = await import('./helpers.mjs');
  const { McpProbe } = await import('./mcp-probe.mjs');
  const scratch = makeScratch('watcher-task-open-guard');
  const cwd = join(scratch, 'project');
  const harness = join(scratch, 'harness');
  const mock = new MockDshServer();
  await withMockProbe(mock, async useProbe => {
    await mock.start(cwd, join(scratch, 'other'));
    mkdirSync(join(harness, 'storages'), { recursive: true });
    writeFileSync(join(harness, 'storages', 'workspace.json'), JSON.stringify({ unit: { name: 'workspace' }, tables: { workspaces: { only: { path: cwd } } } }), 'utf8');
    const env = hostEnv({ DSH_HOME: harness, SWARMOPS_HARNESS_HOME: harness, SWARMOPS_PROFILE_DIR: join(harness, 'profiles', 'web'),
      SWARMOPS_SESSIONS_ROOT: join(harness, 'sessions'), SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'),
      SWARMOPS_AUDIT_DIR: join(scratch, 'audit'), SWARMOPS_DISABLE_REMOTE_EVENTS: '1' });
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    const probe = useProbe(() => new McpProbe(spawn(process.execPath, [SERVER_JS], { cwd: PKG_ROOT, env }), { firstHandshakeTimeoutMs: 4000 }));
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'open-guard-test', version: '1' } });
    probe.notify('notifications/initialized', {});
    const args = { cwd, title: 'project-batch-worker', provider: 'fixture', model: 'fixture', reasoningEffort: 'max' };
    const dry = await probe.request('tools/call', { name: 'sessionOpen', arguments: { ...args, confirm: true, dry_run: true } });
    assert.equal(JSON.parse(dry.result.content[0].text).dryRun, true);
    for (const extra of [{ confirm: 'true' }, { dry_run: 'true', confirm: true }]) {
      const invalid = await probe.request('tools/call', { name: 'sessionOpen', arguments: { ...args, ...extra } });
      assert.equal(invalid.result.isError, true);
      assert.match(invalid.result.content[0].text, /boolean/);
    }
    assert.equal(mock.requests.filter(line => line.startsWith('POST /api/')).length, 0, 'dry/invalid open must not call create/model/permission/list');
    const tools = (await probe.request('tools/list', {})).result.tools;
    for (const name of ['sessionOpen', 'sessionPrompt']) {
      const description = tools.find(tool => tool.name === name).description;
      assert.match(description, /可直接单次 confirm=true/);
      assert.match(description, /不绕过/);
      assert.match(description, /dry_run=true.*优先/);
    }
  });
});
