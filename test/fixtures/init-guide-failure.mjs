import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { resolve } from 'node:path';

const target = resolve(process.env.SWARMOPS_GUIDE_FIXTURE_TARGET);
const mode = process.env.SWARMOPS_GUIDE_FIXTURE_MODE;
const traceFile = process.env.SWARMOPS_GUIDE_FIXTURE_TRACE;
const original = { openSync: fs.openSync, closeSync: fs.closeSync, writeSync: fs.writeSync, ftruncateSync: fs.ftruncateSync, writeFileSync: fs.writeFileSync, readFileSync: fs.readFileSync, renameSync: fs.renameSync };
const descriptors = new Set();
let written = false, fired = false, partial = false, rootWrites = 0, truncateCalls = 0, rootOpenAttempts = 0, closeAttempts = 0;
const save = () => original.writeFileSync(traceFile, JSON.stringify({ fired, rootWrites, truncateCalls, rootOpenAttempts, closeAttempts, liveDescriptors: descriptors.size }), 'utf8');
process.once('exit', save);
fs.openSync = function(file, flags, ...args) {
  const isTarget = typeof file !== 'number' && resolve(String(file)) === target;
  if (isTarget && flags === 'r+') {
    rootOpenAttempts++;
    // 只在产品只读快照已取得、真正打开r+之前改实际文件；不伪造stat/read或成功trace。
    if (!fired && mode === 'before-rplus-content') {
      original.writeFileSync(target, 'EXTERNAL_BEFORE_RPLUS\n', 'utf8');
      fired = true; save();
    }
    if (!fired && mode === 'before-rplus-identity') {
      original.renameSync(target, `${target}.owned-evidence`);
      original.writeFileSync(target, 'EXTERNAL_BEFORE_RPLUS\n', 'utf8');
      fired = true; save();
    }
    if (mode === 'deny-rplus') {
      fired = true; save();
      const error = new Error('EACCES: GUIDE_RPLUS_DENIED'); error.code = 'EACCES'; throw error;
    }
  }
  const fd = original.openSync.call(this, file, flags, ...args);
  if (isTarget) descriptors.add(fd);
  return fd;
};
fs.closeSync = function(fd) {
  try { return original.closeSync.call(this, fd); }
  finally { if (descriptors.delete(fd)) closeAttempts++; }
};
fs.writeSync = function(fd, buffer, offset, length, position) {
  if (!descriptors.has(fd)) return original.writeSync.apply(this, arguments);
  if (mode === 'write-partial' && !partial) {
    partial = true;
    const n = original.writeSync.call(this, fd, buffer, offset, Math.min(length, 5), position);
    written = true; rootWrites++; save(); return n;
  }
  if (mode === 'write-partial' && !fired) {
    fired = true; save(); throw new Error('GUIDE_PRIMARY');
  }
  const n = original.writeSync.apply(this, arguments);
  written = true; rootWrites++; return n;
};
fs.writeFileSync = function(file, ...args) {
  if (typeof file === 'number' || resolve(String(file)) !== target) return original.writeFileSync.call(this, file, ...args);
  if (mode === 'create-race' && !fired) {
    original.writeFileSync(target, 'EXTERNAL_ROOT\n', 'utf8');
    fired = true; save();
  }
  const result = original.writeFileSync.call(this, file, ...args);
  written = true; rootWrites++; return result;
};
fs.readFileSync = function(file, ...args) {
  const isTarget = typeof file !== 'number' && resolve(String(file)) === target;
  if (isTarget && written && !fired && ['verify-read', 'verify-content', 'restore-fail', 'concurrent-append', 'path-replaced', 'create-verify'].includes(mode)) {
    fired = true;
    if (mode === 'concurrent-append') original.writeFileSync(target, Buffer.concat([original.readFileSync(target), Buffer.from('EXTERNAL_APPEND\n')]));
    if (mode === 'path-replaced') {
      original.renameSync(target, `${target}.owned-evidence`);
      original.writeFileSync(target, 'EXTERNAL_ROOT\n', 'utf8');
    }
    save();
    if (mode === 'verify-content') return Buffer.from('synthetic read without expected anchors');
    throw new Error('GUIDE_PRIMARY');
  }
  return original.readFileSync.call(this, file, ...args);
};
fs.ftruncateSync = function(fd, length) {
  if (descriptors.has(fd)) {
    truncateCalls++;
    save();
    if (mode === 'restore-fail') throw new Error('GUIDE_SECONDARY');
  }
  return original.ftruncateSync.call(this, fd, length);
};
syncBuiltinESMExports();
