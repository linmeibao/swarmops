// Host entry wiring only. SDK/registration loaders are explicit test seams;
// this file does not claim a Mac SDK or real Agent identity has been validated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Context, Service } from '@deepseek-ai/cordis';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as contextRegistration from '../src/host/current-context.ts';
import { apply, inject, registerCurrentContextToolBridge } from '../lib/index.js';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const defineTool = (options) => options;

function harness() {
  const callbacks = [], warnings = [], registrations = [], removals = [];
  const ctx = { inject(deps, callback) { assert.deepEqual(deps, ['tools']); callbacks.push(callback); } };
  function activate() {
    const effects = [], active = new Set();
    const child = {
      effect(run) { const undo = run(); assert.equal(typeof undo, 'function'); effects.push(undo); return undo; },
      tools: { register(definition) {
        registrations.push({ child, definition });
        active.add(definition);
        return child.effect(() => () => { active.delete(definition); removals.push(definition); });
      } },
    };
    const done = callbacks[0](child);
    return { child, done, active, effects, dispose() { for (const undo of effects.splice(0).reverse()) undo(); } };
  }
  return { ctx, callbacks, warnings, registrations, removals, activate, warn: message => warnings.push(message) };
}
function loaders(state, overrides = {}) {
  return {
    warn: state.warn,
    loadSdk: async () => ({ defineTool }),
    loadRegistration: async () => ({ registerCurrentContextTool(child, sdkFactory) {
      assert.equal(sdkFactory, defineTool, 'must pass the exact public SDK factory, not a replacement');
      return child.tools.register(sdkFactory({ name: 'swarmops_current_context' }));
    } }),
    ...overrides,
  };
}

test('tools may arrive late: synchronous injection, one registration, exact child ownership and no double disposer', async () => {
  const h = harness(); let sdkLoads = 0;
  assert.deepEqual(registerCurrentContextToolBridge(h.ctx, loaders(h, { loadSdk: async () => { sdkLoads++; return { defineTool }; } })), { scheduled: true, via: 'inject' });
  assert.equal(h.callbacks.length, 1, 'injection must be installed synchronously');
  assert.equal(sdkLoads, 0, 'do not load SDK before tools is available');
  const first = h.activate();
  assert.equal(await first.done, undefined, 'do not return the already-owned native disposer from plugin startup');
  assert.equal(sdkLoads, 1); assert.equal(h.registrations.length, 1);
  assert.equal(h.registrations[0].child, first.child);
  assert.equal(first.effects.length, 2, 'exactly cancellation marker plus native registration; no extra wrapper');
  first.dispose();
  assert.equal(first.active.size, 0); assert.equal(h.removals.length, 1);
  assert.deepEqual(h.warnings, []);
});

test('unload during SDK await prevents loading or registering into an expired child', async () => {
  const h = harness(), sdk = deferred(); let moduleLoads = 0;
  registerCurrentContextToolBridge(h.ctx, loaders(h, {
    loadSdk: () => sdk.promise,
    loadRegistration: async () => { moduleLoads++; throw new Error('must not load after cancellation'); },
  }));
  const generation = h.activate(); generation.dispose();
  sdk.resolve({ defineTool }); await generation.done;
  assert.equal(moduleLoads, 0); assert.equal(h.registrations.length, 0); assert.deepEqual(h.warnings, []);
});

test('unload during dist await prevents late registration; cancelled failure stays quiet', async () => {
  const h = harness(), module = deferred(), entered = deferred();
  registerCurrentContextToolBridge(h.ctx, loaders(h, { loadRegistration: () => { entered.resolve(); return module.promise; } }));
  const generation = h.activate(); await entered.promise; generation.dispose();
  module.reject(new Error('dist import completed after disposal')); await generation.done;
  assert.equal(h.registrations.length, 0); assert.deepEqual(h.warnings, []);
});

test('service replacement gets a fresh child and removes exactly one native registration per generation', async () => {
  const h = harness(); registerCurrentContextToolBridge(h.ctx, loaders(h));
  const first = h.activate(); await first.done; first.dispose();
  const second = h.activate(); await second.done;
  assert.notEqual(first.child, second.child); assert.equal(first.active.size, 0); assert.equal(second.active.size, 1);
  assert.equal(h.registrations.length, 2); assert.equal(h.removals.length, 1);
  second.dispose(); assert.equal(h.removals.length, 2); assert.deepEqual(h.warnings, []);
});

for (const [label, overrides, pattern] of [
  ['SDK missing and fallback export missing', { loadSdk: async () => { throw new Error('Cannot find @deepseek-ai/dsh-tools'); } }, /host SDK unavailable.*does not export fallbackToolFactory/],
  ['SDK factory missing and fallback export missing', { loadSdk: async () => ({}) }, /does not export public defineTool.*does not export fallbackToolFactory/],
  ['dist missing', { loadRegistration: async () => { throw new Error('Cannot find dist/host/current-context.js'); } }, /dist\/host\/current-context/],
  ['dist export missing', { loadRegistration: async () => ({}) }, /does not export registerCurrentContextTool/],
  ['native registration rejected', { loadRegistration: async () => ({ registerCurrentContextTool() { throw new Error('duplicate native definition'); } }) }, /duplicate native definition/],
]) {
  test(`${label}: warns without failing skill registration`, async () => {
    const h = harness(); registerCurrentContextToolBridge(h.ctx, loaders(h, overrides));
    const generation = h.activate(); await generation.done;
    assert.equal(h.registrations.length, 0); assert.equal(h.warnings.length, 1);
    assert.match(h.warnings[0], pattern); assert.match(h.warnings[0], /skills and MCP remain independent/);
    generation.dispose();
  });
}

test('cancelled fallback load never registers or reports a completed downgrade', async () => {
  const h = harness(), module = deferred(), entered = deferred();
  registerCurrentContextToolBridge(h.ctx, loaders(h, {
    loadSdk: async () => { throw new Error('Mac peer cannot resolve'); },
    loadRegistration: () => { entered.resolve(); return module.promise; },
  }));
  const generation = h.activate(); await entered.promise; generation.dispose();
  module.resolve({
    fallbackToolFactory: defineTool,
    registerCurrentContextTool() { assert.fail('expired fallback must not register'); },
  });
  await generation.done;
  assert.equal(h.registrations.length, 0); assert.deepEqual(h.warnings, []);
});

// Exercise both bridge paths against the actual installed host runtime, rather
// than treating a fake factory as proof that the local definition executes.
const hostRoot = process.env.SWARMOPS_TEST_HOST_SDK_ROOT ?? fileURLToPath(new URL('../node_modules/', import.meta.url));
const hostModule = name => pathToFileURL(join(hostRoot, '@deepseek-ai', name, 'lib', 'index.js')).href;
for (const mode of ['SDK', 'fallback']) {
  test(`actual native runtime: ${mode} bridge registers once, executes and disposes`, async (t) => {
    const [{ Context: HostContext }, { default: SystemPrompt }, sdk, { Session, SessionId }] = await Promise.all([
      import(hostModule('cordis')), import(hostModule('dsh-system-prompt')),
      import(hostModule('dsh-tools')), import(hostModule('dsh-session')),
    ]);
    const version = JSON.parse(readFileSync(join(hostRoot, '@deepseek-ai/dsh-tools/package.json'), 'utf8')).version;
    t.diagnostic(`Actual installed host dsh-tools=${version}; path=${mode}; not a Mac device acceptance result`);
    assert.equal(typeof contextRegistration.fallbackToolFactory, 'function', 'fallback must come from the real registration module');
    const ctx = new HostContext();
    new SystemPrompt(ctx, { includeHarnessIdentity: false, includeRuntimeContext: false });
    const runtime = new sdk.ToolRuntime(ctx), ready = deferred(), warnings = [];
    let registrations = 0, factoryUsed;
    const host = ctx.plugin((child) => {
      registerCurrentContextToolBridge(child, {
        warn: message => warnings.push(message),
        loadSdk: mode === 'SDK' ? async () => sdk : async () => { throw new Error('Cannot resolve host peer from Mac plugin directory'); },
        loadRegistration: async () => ({
          ...contextRegistration,
          registerCurrentContextTool(registrationChild, factory) {
            registrations++; factoryUsed = factory;
            const dispose = contextRegistration.registerCurrentContextTool(registrationChild, factory);
            ready.resolve(); return dispose;
          },
        }),
      });
    });
    t.after(async () => { await host.dispose(); await ctx.fiber.dispose(); });
    await host; await ready.promise;
    assert.equal(registrations, 1);
    assert.equal(factoryUsed, mode === 'SDK' ? sdk.defineTool : contextRegistration.fallbackToolFactory);
    assert.deepEqual(runtime.schemas().find(tool => tool.name === 'swarmops_current_context').parameters,
      { type: 'object', properties: {}, additionalProperties: false });
    const id = `session-${mode === 'SDK' ? 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' : 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'}`;
    const session = Session.create(SessionId(id), undefined, { version: 4, id, createdAt: 1, isSeeded: false, cwd: 'E:\\bridge-fixture' });
    const before = session.snapshotEvents();
    const execute = args => runtime.execute({ name: 'swarmops_current_context', callId: `bridge-${mode}-${JSON.stringify(args)}`,
      arguments: args, signal: new AbortController().signal, agent: { id, ctx: ctx.extend(), session } });
    const result = await execute({});
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.equal(result.value.ok, true); assert.equal(result.value.sessionId, id);
    assert.equal(JSON.parse(result.content[0].text).sessionId, id);
    assert.equal((await execute({ sessionId: 'forged' })).isError, true);
    assert.deepEqual(session.snapshotEvents(), before, 'native current-context must not write session events');
    assert.equal(registrations, 1);
    if (mode === 'fallback') {
      assert.equal(warnings.length, 1); assert.match(warnings[0], /宿主 SDK 不可解析，已用等价本地定义降级/);
    } else assert.deepEqual(warnings, []);
    await host.dispose();
    assert.equal(runtime.get('swarmops_current_context'), undefined);
    assert.equal((await execute({})).isError, true, 'disposed definition must no longer execute');
  });
}

test('absent injection or lifecycle API fails explicitly without unsafe direct registration', async () => {
  const h = harness();
  assert.deepEqual(registerCurrentContextToolBridge({}, loaders(h)), { scheduled: false, via: 'none' });
  assert.match(h.warnings[0], /ctx.inject is missing/);
  registerCurrentContextToolBridge(h.ctx, loaders(h));
  await h.callbacks[0]({ tools: { register() { assert.fail('must not register without cancellation lifecycle'); } } });
  assert.match(h.warnings[1], /public lifecycle effect/);
  assert.equal(h.registrations.length, 0);
});

test('actual Cordis service-late injection owns tool cleanup and replaces generations', async () => {
  const ctx = new Context(), ready = [deferred(), deferred()], warnings = [];
  let generation = 0, calls = 0, removals = 0;
  class Tools extends Service {
    constructor(host) { super(host, 'tools'); }
    register() {
      calls++;
      return this.ctx.effect(() => () => { removals++; }, 'test.native-tool');
    }
  }
  const host = ctx.plugin((child) => {
    registerCurrentContextToolBridge(child, {
      warn: message => warnings.push(message), loadSdk: async () => ({ defineTool }),
      loadRegistration: async () => ({ registerCurrentContextTool(registrationChild, actualDefineTool) {
        assert.equal(actualDefineTool, defineTool);
        const undo = registrationChild.tools.register({ name: 'swarmops_current_context' });
        ready[generation++].resolve(); return undo;
      } }),
    });
  });
  await host;
  assert.equal(calls, 0);
  const firstService = ctx.plugin((child) => { new Tools(child); });
  await firstService; await ready[0].promise;
  assert.equal(calls, 1);
  await firstService.dispose();
  assert.equal(removals, 1);
  const secondService = ctx.plugin((child) => { new Tools(child); });
  await secondService; await ready[1].promise;
  assert.equal(calls, 2);
  await host.dispose();
  assert.equal(removals, 2);
  await secondService.dispose();
  assert.equal(removals, 2, 'native disposer must not be called twice');
  assert.deepEqual(warnings, []);
});

test('host apply keeps skills independent and leaves tools out of static required injection', async () => {
  assert.deepEqual(inject, ['skills']);
  const providers = [], warnings = [], callbacks = [];
  const ctx = {
    skills: { registerProvider(factory) { providers.push(factory()); } },
    logger: { info() {}, warn(message) { warnings.push(message); } },
    inject(deps, callback) { callbacks.push({ deps, callback }); },
  };
  assert.doesNotThrow(() => apply(ctx));
  assert.equal(providers.length, 1);
  assert.equal((await providers[0].list()).length, 3);
  assert.equal(callbacks.filter(item => item.deps.length === 1 && item.deps[0] === 'tools').length, 1);
  // A malformed tools service must not unregister the already available skills.
  await callbacks.find(item => item.deps[0] === 'tools').callback({ effect(run) { return run(); }, tools: {} });
  assert.ok(warnings.some(message => message.includes('swarmops_current_context unavailable')));
  assert.equal((await providers[0].list()).length, 3);
});
