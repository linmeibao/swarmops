// PUBB2 candidate: preload only in an explicitly owned E: scratch. NOT RUN.
// Node API: https://nodejs.org/docs/latest-v20.x/api/module.html#modulesyncbuiltinesmexports
// No production hook, loader thread, server import, global Nth-read or fabricated Stats.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const plan = JSON.parse(process.env.SWARMOPS_REGISTER_FIXTURE_PLAN ?? 'null');
if (!plan || typeof plan.root !== 'string') throw new Error('REGISTER_FIXTURE_PLAN_REQUIRED');
const root = resolve(plan.root);
const owned = (p) => typeof p === 'string' && resolve(p).startsWith(root + '\\');
const target = join(root, 'appdata', 'dsh-desktop', 'harness', 'profiles', 'web', 'cordis.patch.yml');
const server = join(root, "O'Brien-package", 'dist', 'mcp', 'server.js');
if (process.platform !== 'win32' || !/^E:\\/i.test(root)
    || !/^pubB2-register-[A-Za-z0-9_-]+$/.test(root.split('\\').at(-1))
    || !owned(plan.trace) || dirname(resolve(plan.trace)) !== root
    || !/^trace-[A-Za-z0-9-]+\.json$/.test(plan.trace.split('\\').at(-1))
    || resolve(plan.target) !== target || resolve(plan.server) !== server
    || resolve(process.env.APPDATA ?? '') !== join(root, 'appdata')) {
  throw new Error('REGISTER_FIXTURE_ISOLATION_GUARD');
}
const apiNames = ['lstatSync', 'fstatSync', 'openSync', 'readSync', 'writeSync', 'ftruncateSync', 'closeSync'];
const raw = Object.fromEntries([...apiNames, 'readFileSync', 'writeFileSync', 'renameSync', 'utimesSync']
  .map((name) => [name, fs[name].bind(fs)]));
if (raw.readFileSync(join(root, '.pubB2-owned'), 'utf8') !== plan.owner) throw new Error('REGISTER_FIXTURE_OWNER_MISMATCH');
// Static containment checks only; not a security boundary against hostile concurrent ancestor replacement.
for (const leaf of [root, dirname(target), dirname(server)]) {
  for (let p = leaf; /^E:\\/i.test(p); p = dirname(p)) {
    const s = raw.lstatSync(p);
    if (!s.isDirectory() || s.isSymbolicLink() || fs.realpathSync(p) !== p) throw new Error('REGISTER_FIXTURE_ANCESTOR_REDIRECT');
    if (dirname(p) === p) break;
  }
}
const rules = plan.rules ?? [];
const kinds = new Set(['throw', 'zero', 'invalid', 'short', 'partial-throw', 'truncate-throw', 'collision', 'mutate', 'close-reuse']);
const ids = new Set();
for (const r of rules) {
  if (!/^[A-Za-z0-9_-]+$/.test(r.id) || ids.has(r.id) || !apiNames.includes(r.op) || !kinds.has(r.kind)
      || !['target-ro', 'target-rw', 'server', 'backup-write', 'backup-read'].includes(r.role)
      || (['invalid', 'short', 'partial-throw'].includes(r.kind) && r.op !== 'writeSync')
      || (r.kind === 'zero' && !['readSync', 'writeSync'].includes(r.op))
      || (r.kind === 'truncate-throw' && r.op !== 'ftruncateSync')
      || (r.kind === 'collision' && !(r.op === 'openSync' && r.role === 'backup-write'))
      || (r.kind === 'close-reuse' && r.op !== 'closeSync')
      || (r.kind === 'mutate' && (!r.role.startsWith('target-') || !['openSync', 'lstatSync', 'fstatSync', 'readSync'].includes(r.op)))) {
    throw new Error('REGISTER_FIXTURE_BAD_RULE');
  }
  ids.add(r.id);
}
const trace = { schema: 2, owner: plan.owner, events: [], hits: {}, counts: {}, effects: [], backup: null, reused: null, reuseBoundaries: [] };
const descriptors = new Map();
let generation = 0;
// Released target descriptors stay observable until a wrapped open reuses their number.
const retired = new Map();
const opens = {};
function acquired(fd, role) {
  const old = retired.get(fd);
  if (old) trace.reuseBoundaries.push({ fd, oldGeneration: old.generation, newRole: role, afterSeq: trace.events.length });
  retired.delete(fd);
}
let internal = false;
const inside = (fn) => { const previous = internal; internal = true; try { return fn(); } finally { internal = previous; } };
const save = () => inside(() => raw.writeFileSync(plan.trace, JSON.stringify(trace, null, 2), 'utf8'));
const error = (r) => Object.assign(new Error(r.message ?? `REGISTER_${r.id}`), { code: r.code ?? 'EIO' });
function pathOf(file) {
  if (typeof file === 'number') return null;
  if (file instanceof URL) return resolve(fileURLToPath(file));
  if (typeof file === 'string' || Buffer.isBuffer(file)) return resolve(String(file));
  return null;
}
function backupName(p) {
  if (!p?.startsWith(target + '.bak-')) return false;
  return /^\.bak-\d{14}-[0-9a-f-]{36}-swarmops-register$/i.test(p.slice(target.length));
}
function roleOf(p, flags) {
  if (p === target) return flags === 'r+' ? 'target-rw' : 'target-ro';
  if (p === server) return 'server';
  if (p === trace.backup) return flags === 'wx' ? 'backup-write' : 'backup-read';
  return null;
}
function phaseOf(ctx) {
  if (ctx.role !== 'target-rw') return ctx.role;
  if (ctx.recoveryWriting) return 'recovery';
  if (ctx.recovering) return 'recovery-check';
  return ctx.truncated ? 'post' : 'prewrite';
}
function event(op, ctx, detail = {}) {
  const phase = phaseOf(ctx);
  const e = { seq: trace.events.length + 1, op, role: ctx.role, phase, fd: ctx.fd,
    open: ctx.open, generation: ctx.generation, afterClose: Boolean(ctx.retired),
    snapshot: ctx.snapshots?.[phase] ?? 0, ...detail };
  trace.events.push(e);
  const key = `${e.role}.${e.op}`;
  trace.counts[key] = (trace.counts[key] ?? 0) + 1;
  return e;
}
const seen = new Map();
function pick(e) {
  for (const r of rules) {
    if (r.op !== e.op || r.role !== e.role || (r.phase && r.phase !== e.phase)
        || (r.snapshot !== undefined && r.snapshot !== e.snapshot)
        || (r.open !== undefined && r.open !== e.open)
        || (r.position !== undefined && r.position !== e.position)
        || (r.flags !== undefined && r.flags !== e.flags)) continue;
    const n = (seen.get(r.id) ?? 0) + 1; seen.set(r.id, n);
    if (n !== (r.at ?? 1) && !(r.repeat && n >= (r.at ?? 1))) continue;
    trace.hits[r.id] = (trace.hits[r.id] ?? 0) + 1;
    e.hit = r.id;
    return r;
  }
  return null;
}
function mutate(r, e) {
  // All effects are real native operations on the exact owned target. No synthetic stat/read result.
  const before = raw.lstatSync(target, { bigint: true });
  const bytes = raw.readFileSync(target);
  if (r.change === 'bytes') {
    const changed = Buffer.from(bytes); changed[0] ^= 1;
    raw.writeFileSync(target, changed);
  } else if (r.change === 'metadata') {
    raw.utimesSync(target, before.atime, new Date(Number(before.mtimeMs) + 10_000));
  } else if (r.change === 'identity' || r.change === 'disappear') {
    const displaced = join(root, `displaced-${r.id}.yml`);
    if (!owned(displaced) || /[\\/]/.test(r.id)) throw new Error('REGISTER_EFFECT_PATH_REJECTED');
    raw.renameSync(target, displaced); // retain evidence; never unlink to simulate disappearance
    if (r.change === 'identity') raw.writeFileSync(target, bytes, { flag: 'wx' });
    trace.effects.push({ hit: r.id, displaced });
  } else throw new Error('REGISTER_UNKNOWN_MUTATION');
  const after = r.change === 'disappear' ? null : raw.lstatSync(target, { bigint: true });
  trace.effects.push({ hit: r.id, op: e.op, change: r.change, before: {
    ino: String(before.ino), mtimeNs: String(before.mtimeNs), ctimeNs: String(before.ctimeNs),
  }, after: after && { ino: String(after.ino), mtimeNs: String(after.mtimeNs), ctimeNs: String(after.ctimeNs) } });
}
function invoke(e, ctx, call, args) {
  const r = pick(e);
  try {
    const result = inside(() => {
      if (r?.kind === 'mutate') { mutate(r, e); if (r.message) throw error(r); }
      if (r?.kind === 'throw') { if (e.op === 'writeSync') e.nativeBytes = 0; throw error(r); }
      if (r?.kind === 'zero') { if (e.op === 'writeSync') e.nativeBytes = 0; return 0; }
      if (r?.kind === 'invalid') {
        if (e.op !== 'writeSync') throw new Error('REGISTER_INVALID_RETURN_REQUIRES_WRITE');
        e.nativeBytes = 0;
        return r.value === 'overlong' ? args[3] + 1 : r.value;
      }
      if (r?.kind === 'short' || r?.kind === 'partial-throw') {
        const [fd, buffer, offset, length, position] = args;
        const n = raw.writeSync(fd, buffer, offset, Math.min(length, r.bytes ?? 7), position);
        e.nativeBytes = n;
        if (r.kind === 'partial-throw') throw error(r);
        return n;
      }
      if (r?.kind === 'truncate-throw') { raw.ftruncateSync(...args); e.nativeApplied = true; throw error(r); }
      if (r?.kind === 'collision') {
        raw.writeFileSync(trace.backup, 'COLLISION_SENTINEL\n', { flag: 'wx' });
        // Let the real wx open throw EEXIST. Do not return synthetic success or overwrite the collision.
      }
      if (r?.kind === 'close-reuse') {
        raw.closeSync(ctx.fd); descriptors.delete(ctx.fd); e.nativeApplied = true;
        const sentinel = join(root, 'reused-fd-sentinel');
        ctx.retired = true; retired.set(ctx.fd, ctx);
        const reusedFd = raw.openSync(sentinel, 'wx', 0o600);
        acquired(reusedFd, 'reused');
        trace.reused = { oldFd: ctx.fd, oldGeneration: ctx.generation, fd: reusedFd,
          generation: ++generation, sameNumber: reusedFd === ctx.fd, sentinel };
        descriptors.set(reusedFd, { role: 'reused', fd: reusedFd, generation, open: 1, snapshots: {} });
        // Intentionally leave this owned fd for OS process-exit cleanup, not a fixture close retry.
        throw error(r);
      }
      return call(...args);
    });
    e.result = typeof result === 'bigint' ? String(result) : (typeof result === 'number' ? result : 'returned');
    if (e.op === 'writeSync' && e.nativeBytes === undefined) e.nativeBytes = result;
    if (e.op === 'ftruncateSync') e.nativeApplied = true;
    return result;
  } catch (err) {
    e.error = { code: err.code ?? null, message: err.message };
    if (ctx.role === 'target-rw' && e.phase === 'post' && ['readSync', 'fstatSync', 'lstatSync'].includes(e.op)
        && r && ['throw', 'mutate'].includes(r.kind) && (r.kind === 'throw' || r.message)) ctx.recovering = true;
    throw err;
  } finally { save(); }
}
fs.openSync = function(file, flags, ...args) {
  if (internal) return raw.openSync(file, flags, ...args);
  const p = pathOf(file);
  if (flags === 'wx' && backupName(p) && trace.backup === null) trace.backup = p;
  const role = roleOf(p, flags);
  if (!role) { const fd = raw.openSync(file, flags, ...args); acquired(fd, 'unowned'); return fd; }
  const ctx = { role, open: (opens[role] ?? 0) + 1, snapshots: {}, readState: 'idle', truncated: false,
    recovering: false, recoveryWriting: false };
  opens[role] = ctx.open;
  const e = event('openSync', ctx, { path: p, flags, mode: args[0] });
  const fd = invoke(e, ctx, raw.openSync, [file, flags, ...args]);
  acquired(fd, role); ctx.generation = ++generation;
  ctx.fd = fd; e.fd = fd; e.generation = ctx.generation; descriptors.set(fd, ctx); save(); return fd;
};
fs.lstatSync = function(file, ...args) {
  if (internal) return raw.lstatSync(file, ...args);
  const p = pathOf(file);
  const rw = [...descriptors.values()].find((c) => c.role === 'target-rw');
  const role = roleOf(p);
  if (!role) return raw.lstatSync(file, ...args);
  const ctx = p === target && rw ? rw : { role, open: opens[role] ?? 0, snapshots: {} };
  return invoke(event('lstatSync', ctx, { path: p }), ctx, raw.lstatSync, [file, ...args]);
};
fs.fstatSync = function(fd, ...args) {
  const ctx = descriptors.get(fd) ?? retired.get(fd);
  if (internal || !ctx) return raw.fstatSync(fd, ...args);
  if (ctx.readState === 'eof') ctx.readState = 'after';
  else {
    const phase = phaseOf(ctx); ctx.snapshots[phase] = (ctx.snapshots[phase] ?? 0) + 1;
    ctx.readState = 'reading';
  }
  return invoke(event('fstatSync', ctx), ctx, raw.fstatSync, [fd, ...args]);
};
fs.readSync = function(fd, buffer, offset, length, position) {
  const ctx = descriptors.get(fd) ?? retired.get(fd);
  if (internal || !ctx) return raw.readSync(...arguments);
  const n = invoke(event('readSync', ctx, { offset, length, position }), ctx, raw.readSync, [...arguments]);
  if (n === 0) ctx.readState = 'eof';
  return n;
};
fs.writeSync = function(fd, buffer, offset, length, position) {
  const ctx = descriptors.get(fd) ?? retired.get(fd);
  if (internal || !ctx) return raw.writeSync(...arguments);
  if (ctx.role === 'target-rw' && ctx.recovering) ctx.recoveryWriting = true;
  const e = event('writeSync', ctx, { offset, length, position, bytes: buffer.subarray(offset, offset + length).toString('base64') });
  return invoke(e, ctx, raw.writeSync, [...arguments]);
};
fs.ftruncateSync = function(fd, length) {
  const ctx = descriptors.get(fd) ?? retired.get(fd);
  if (internal || !ctx) return raw.ftruncateSync(...arguments);
  const e = event('ftruncateSync', ctx, { length });
  const result = invoke(e, ctx, raw.ftruncateSync, [...arguments]);
  if (ctx.role === 'target-rw' && !ctx.recovering) { ctx.truncated = true; ctx.readState = 'idle'; }
  return result;
};
fs.closeSync = function(fd) {
  const ctx = descriptors.get(fd) ?? retired.get(fd);
  if (internal || !ctx) return raw.closeSync(fd);
  const e = event('closeSync', ctx);
  try { const result = invoke(e, ctx, raw.closeSync, [fd]); e.nativeApplied = true; return result; }
  finally {
    if (descriptors.get(fd) === ctx) descriptors.delete(fd);
    ctx.retired = true;
    // A fixture sentinel may already own the same numeric slot. Never overwrite that generation.
    if (!descriptors.has(fd)) retired.set(fd, ctx);
    save();
  }
};
syncBuiltinESMExports(); // fs named imports in CLI must see precisely these wrappers.
process.once('exit', (code) => { trace.exitCode = code; trace.live = [...descriptors.values()].map((c) => ({ role: c.role, fd: c.fd })); save(); });
save();
