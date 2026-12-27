// Integration against the actual installed host public API, not a mock registry.
// Run with the supplied Electron-as-Node command so ASAR module reads are supported.
// SWARMOPS_TEST_HOST_SDK_ROOT may explicitly name another installed host's node_modules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CURRENT_CONTEXT_TOOL_NAME, createCurrentContextTool, fallbackToolFactory, readCurrentContext, registerCurrentContextTool } from '../src/host/current-context.ts';

const hostRoot = process.env.SWARMOPS_TEST_HOST_SDK_ROOT ?? fileURLToPath(new URL('../node_modules/', import.meta.url));
const hostModule = name => pathToFileURL(join(hostRoot, '@deepseek-ai', name, 'lib', 'index.js')).href;
const [{ Context }, { default: SystemPrompt }, toolsSDK, { Session, SessionId }] = await Promise.all([
  import(hostModule('cordis')), import(hostModule('dsh-system-prompt')),
  import(hostModule('dsh-tools')), import(hostModule('dsh-session')),
]);
const { defineTool, ToolRuntime } = toolsSDK;
const hostVersion = JSON.parse(readFileSync(join(hostRoot, '@deepseek-ai', 'dsh-tools', 'package.json'), 'utf8')).version;

function registry(t, factory = defineTool) {
  const ctx = new Context();
  new SystemPrompt(ctx, { includeHarnessIdentity: false, includeRuntimeContext: false });
  const runtime = new ToolRuntime(ctx);
  const dispose = registerCurrentContextTool(ctx, factory);
  t.after(async () => { dispose(); await ctx.fiber.dispose(); });
  return { ctx, runtime, dispose };
}
function agent(ctx, suffix, cwd) {
  const id = `session-${suffix}`;
  const session = Session.create(SessionId(id), undefined, { version: 4, id, createdAt: 1, isSeeded: false, cwd });
  // The public runtime consumes an Agent carrier; Session itself is the real host class.
  // No loop, provider, model service or shared GUI session is created by this fixture.
  return { id, ctx: ctx.extend(), session };
}
let calls = 0;
async function invoke(runtime, nativeAgent, args = {}) {
  return runtime.execute({ name: CURRENT_CONTEXT_TOOL_NAME, callId: `context-fixture-${++calls}`,
    arguments: args, signal: new AbortController().signal,
    ...(nativeAgent === undefined ? {} : { agent: nativeAgent }),
  });
}

function value(result) {
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.deepEqual(JSON.parse(result.content.find(block => block.type === 'text').text), result.value);
  return result.value;
}

test('real installed native tool exposes an empty strict schema and read-only parallel-safe classification', (t) => {
  const { runtime } = registry(t);
  t.diagnostic(`Actual host dsh-tools=${hostVersion}; runtime=${runtime.constructor.name}; execute=${typeof runtime.execute}; invoke=${typeof runtime.invoke}`);
  const schema = runtime.schemas().find(tool => tool.name === CURRENT_CONTEXT_TOOL_NAME);
  assert.equal(schema.name, 'swarmops_current_context');
  assert.deepEqual(schema.parameters, { type: 'object', properties: {}, additionalProperties: false });
  assert.deepEqual(runtime.executionMode({ name: CURRENT_CONTEXT_TOOL_NAME, arguments: {} }), { kind: 'parallel' });
});

test('one actual plugin registration dynamically observes different real Sessions, not startup environment', async (t) => {
  const { ctx, runtime } = registry(t);
  const a = agent(ctx, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', 'E:\\project A\\中文');
  const b = agent(ctx, 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', 'E:\\project B');
  const beforeA = a.session.snapshotEvents();
  const beforeB = b.session.snapshotEvents();
  const startupId = process.env.DSH_SESSION_ID;
  process.env.DSH_SESSION_ID = 'mcp-startup-stale-session-not-the-caller';
  t.after(() => { if (startupId === undefined) delete process.env.DSH_SESSION_ID; else process.env.DSH_SESSION_ID = startupId; });
  const results = await Promise.all([invoke(runtime, a), invoke(runtime, b), invoke(runtime, a)]);
  for (const [index, expected] of [a, b, a].entries()) {
    const observed = value(results[index]);
    assert.equal(observed.ok, true);
    assert.equal(observed.state, 'observed');
    assert.equal(observed.source, 'exec.agent.session');
    assert.equal(observed.sessionId, expected.session.id);
    assert.equal(observed.cwd, expected.session.header.cwd);
    assert.ok(!JSON.stringify(observed).includes('mcp-startup-stale'));
    assert.ok(observed.limitations.some(text => text.includes('does not authenticate')));
  }
  assert.deepEqual(a.session.snapshotEvents(), beforeA, 'no durable session writes');
  assert.deepEqual(b.session.snapshotEvents(), beforeB, 'no durable session writes');
});

test('real native standalone invocation without an Agent fails closed rather than asking for or guessing identity', async (t) => {
  const { runtime } = registry(t);
  const observed = value(await invoke(runtime));
  assert.equal(observed.ok, false);
  assert.equal(observed.state, 'unverifiable');
  assert.equal(observed.sessionId, null);
  assert.equal(observed.cwd, null);
});

test('caller-supplied identity, cwd, Agent or source arguments are rejected by the actual SDK schema', async (t) => {
  const { ctx, runtime } = registry(t);
  const actual = agent(ctx, 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa', 'E:\\actual project');
  for (const args of [
    { sessionId: 'forged' }, { cwd: 'E:\\forged' }, { agent: { session: { id: 'forged' } } },
    { source: 'exec.agent.session' }, { requestHeader: { sessionId: 'forged' } },
  ]) {
    const rejected = await invoke(runtime, actual, args);
    assert.equal(rejected.isError, true, JSON.stringify(rejected));
    assert.equal(rejected.error.info?.code, 'INVALID_ARGS');
    assert.equal(rejected.value, undefined);
  }
  assert.equal(value(await invoke(runtime, actual)).sessionId, actual.session.id);
});

test('missing or conflicting native metadata and context getter failures never leak partial identity or errors', () => {
  for (const invocation of [
    undefined, {}, { agent: {} }, { agent: { session: {} } },
    { agent: { session: { id: 'one', header: { id: 'two', cwd: 'E:\\project' } } } },
    { agent: { id: 'other', session: { id: 'one', header: { id: 'one', cwd: 'E:\\project' } } } },
    { agent: { session: { id: 'one', header: { id: 'one' } } } },
    { agent: { session: { id: 'one', header: { id: 'one', cwd: 'relative/project' } } } },
    { agent: { get session() { throw new Error('fake-secret-never-echo'); } } },
  ]) {
    const observed = readCurrentContext(invocation);
    assert.equal(observed.ok, false);
    assert.equal(observed.sessionId, null);
    assert.equal(observed.cwd, null);
    assert.ok(!JSON.stringify(observed).includes('fake-secret'));
  }
});

test('no model or requestHeader is invoked, and extra Agent context is not serialized', async (t) => {
  const { ctx, runtime } = registry(t);
  const actual = agent(ctx, 'dddddddd-eeee-4fff-8aaa-bbbbbbbbbbbb', 'E:\\read only');
  let modelOrHeaderCalls = 0;
  actual.session.requestHeader = () => { modelOrHeaderCalls++; throw new Error('must-not-request-header'); };
  Object.defineProperty(actual, 'model', { get() { modelOrHeaderCalls++; throw new Error('must-not-access-model'); } });
  actual.secret = 'fake-secret-not-a-context-field';
  const before = actual.session.snapshotEvents();
  const observed = value(await invoke(runtime, actual));
  assert.equal(observed.ok, true);
  assert.equal(modelOrHeaderCalls, 0);
  assert.ok(!JSON.stringify(observed).includes('fake-secret'));
  assert.equal(Object.hasOwn(observed, 'provider'), false);
  assert.equal(Object.hasOwn(observed, 'model'), false);
  assert.deepEqual(actual.session.snapshotEvents(), before);
});

test('native disposer removes the exact registration; a real public factory is required explicitly', async (t) => {
  const { runtime, dispose } = registry(t);
  assert.equal(typeof runtime.get(CURRENT_CONTEXT_TOOL_NAME), 'object');
  dispose();
  assert.equal(runtime.get(CURRENT_CONTEXT_TOOL_NAME), undefined);
  assert.equal((await invoke(runtime)).isError, true);
  assert.throws(() => createCurrentContextTool(undefined), /public dsh-tools defineTool/);
});

function declaration(value) {
  if (typeof value === 'function') return '[function]';
  if (Array.isArray(value)) return value.map(declaration);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, declaration(item)]));
  return value;
}

test('fallback and actual defineTool produce deeply equivalent public definitions apart from function identity', async () => {
  const actual = createCurrentContextTool(defineTool);
  const fallback = createCurrentContextTool(fallbackToolFactory);
  assert.deepEqual(declaration(fallback), declaration(actual));
  assert.deepEqual(fallback.output.schema, {}, 'public ToolDefinition uses canonical JSON schema, not defineTool DSL type:json');
  assert.deepEqual(fallback.parameters, { type: 'object', properties: {}, additionalProperties: false });
  assert.equal(fallback.isConcurrencySafe({}), actual.isConcurrencySafe({}));
  assert.equal(fallback.isConcurrencySafe({ sessionId: 'forged' }), actual.isConcurrencySafe({ sessionId: 'forged' }));
  assert.deepEqual(await fallback.execute({}, {}), await actual.execute({}, {}));
});

test('raw fallback public definition is accepted by actual host registry without calling defineTool, dynamically across Sessions', async (t) => {
  let factoryCalls = 0;
  const { ctx, runtime, dispose } = registry(t, options => { factoryCalls++; return fallbackToolFactory(options); });
  assert.equal(factoryCalls, 1);
  const a = agent(ctx, 'eeeeeeee-ffff-4aaa-8bbb-cccccccccccc', 'E:\\fallback A\\中文');
  const b = agent(ctx, 'ffffffff-aaaa-4bbb-8ccc-dddddddddddd', 'E:\\fallback B');
  const beforeA = a.session.snapshotEvents(), beforeB = b.session.snapshotEvents();
  const results = await Promise.all([invoke(runtime, a), invoke(runtime, b), invoke(runtime, a)]);
  for (const [index, expected] of [a, b, a].entries()) {
    const observed = value(results[index]);
    assert.equal(observed.ok, true);
    assert.equal(observed.sessionId, expected.session.id);
    assert.equal(observed.cwd, expected.session.header.cwd);
    assert.equal(observed.source, 'exec.agent.session');
  }
  for (const args of [{ sessionId: 'forged' }, { cwd: 'E:\\forged' }, { agent: { session: { id: 'forged' } } }]) {
    const rejected = await invoke(runtime, a, args);
    assert.equal(rejected.isError, true, JSON.stringify(rejected));
    assert.match(rejected.error.message, /^INVALID_ARGS:/);
    assert.equal(rejected.value, undefined);
  }
  const missing = value(await invoke(runtime));
  assert.equal(missing.ok, false); assert.equal(missing.sessionId, null); assert.equal(missing.cwd, null);
  const conflicting = value(await invoke(runtime, { id: 'wrong', session: a.session, ctx: a.ctx }));
  assert.equal(conflicting.ok, false); assert.equal(conflicting.sessionId, null);
  assert.deepEqual(a.session.snapshotEvents(), beforeA); assert.deepEqual(b.session.snapshotEvents(), beforeB);
  dispose(); assert.equal(runtime.get(CURRENT_CONTEXT_TOOL_NAME), undefined);
  assert.equal((await invoke(runtime, a)).isError, true);
  t.diagnostic('Actual host accepted raw fallback ToolDefinition; no defineTool call was made on this registration path.');
});

test('actual registry rejects unconverted defineTool DSL output schema, proving canonical schema normalization is required', (t) => {
  const { runtime } = registry(t, fallbackToolFactory);
  const raw = createCurrentContextTool(fallbackToolFactory);
  assert.throws(() => runtime.register({ ...raw, name: 'invalid_json_dsl', output: { ...raw.output, schema: { type: 'json' } } }), /unsupported|schema/i);
});

test('handler has no filesystem, environment, session enumeration or hidden SDK dependency', () => {
  const text = readFileSync(new URL('../src/host/current-context.ts', import.meta.url), 'utf8');
  assert.ok(!/from ['"]node:(?:fs|child_process)['"]/.test(text));
  assert.ok(!/process\.env|sessionList\s*\(|requestHeader\s*\(/.test(text));
  assert.ok(!/import\s*\(/.test(text));
});
