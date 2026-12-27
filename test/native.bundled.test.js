// Fixed bundled-native contract. Fixture tests are not evidence of native ABI/codec support;
// the final test loads the real shipped addon without any loader substitution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SOURCE = readFileSync(join(ROOT, 'src/adapters/dsh/native.ts'), 'utf8');
const SCRATCH = join(ROOT, 'tmp/native-bundled');
const typeStripping = typeof process.features?.typescript === 'string' && process.features.typescript !== 'false';
const fixtureWrapper = `exports.compress = async b => Buffer.from(b);
exports.decompress = async b => Buffer.from(b);`;

function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function fixture({ tree = 'src', platform = 'win32', arch = 'x64', wrapper = fixtureWrapper,
  binary = true, fakeAddon = true, addonBody = "module.exports = { getDefinedNapiVersion: () => '9' };" } = {}) {
  mkdirSync(SCRATCH, { recursive: true });
  // Deliberately retain only generated scratch files under E: for failure inspection.
  const root = mkdtempSync(join(SCRATCH, '中文 space-case-'));
  put(join(root, 'package.json'), '{"type":"module"}');
  const entry = join(root, tree, 'adapters/dsh/native.ts');
  put(entry, SOURCE);
  const base = join(root, 'vendor/zstd', `${platform}-${arch}`);
  const binaryPath = join(base, 'build/Release/zstd.node');
  if (wrapper !== null) put(join(base, 'lib/index.cjs'), wrapper);
  if (binary) put(binaryPath, 'not a native binary');
  // Poisoned ancestor package proves the loader must not search node_modules.
  put(join(root, 'node_modules/@mongodb-js/zstd/package.json'), '{"main":"index.cjs"}');
  put(join(root, 'node_modules/@mongodb-js/zstd/index.cjs'), "throw new Error('ANCESTOR_PACKAGE_USED');");
  const script = `
    import { createRequire } from 'node:module';
    Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
    Object.defineProperty(process, 'arch', { value: ${JSON.stringify(arch)} });
    const require = createRequire(import.meta.url);
    if (${fakeAddon}) {
      // Unit fixture only: never intercept any path outside this case's exact .node file.
      const Module = require('node:module');
      const original = Module._extensions['.node'];
      Module._extensions['.node'] = (module, filename) => {
        if (filename !== ${JSON.stringify(binaryPath)}) return original(module, filename);
        ${addonBody}
      };
    }
    const native = await import(${JSON.stringify(pathToFileURL(entry).href)});
    const status = await native.probeZstd();
    let failure;
    try { await native.requireZstd(); }
    catch (e) { failure = { name: e.name, code: e.status?.code, cause: e.cause?.message }; }
    console.log(JSON.stringify({ status, projection: native.describeNativeStatus(status),
      sameStatus: status === await native.probeZstd(), failure }));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: root, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, TMP: SCRATCH, TEMP: SCRATCH, TMPDIR: SCRATCH },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  return { ...JSON.parse(result.stdout.trim()), root, binaryPath };
}

function assertRepair(status) {
  assert.equal(status.available, false);
  assert.match(status.nextSteps.join('\n'), /修复|受支持的平台/);
  assert.doesNotMatch(status.nextSteps.join('\n'), /approve|rebuild|node-gyp|批准|工具链|编译环境/i);
}

test('bundled paths are fixed to the package root in both src and dist, with spaces and CJK decoded', { skip: !typeStripping }, () => {
  for (const tree of ['src', 'dist']) {
    for (const platform of ['win32', 'darwin']) {
      const f = fixture({ tree, platform });
      assert.equal(f.status.available, true);
      assert.equal(f.status.binaryPath, f.binaryPath);
      assert.match(f.status.binaryMtime, /^\d{4}-/);
      assert.equal(f.sameStatus, true);
      assert.equal(f.failure, undefined);
    }
  }
});

test('unsupported Linux and ARM fail explicitly before consulting any assets or ancestor package', { skip: !typeStripping }, () => {
  for (const [platform, arch] of [['linux', 'x64'], ['darwin', 'arm64'], ['win32', 'arm64']]) {
    const f = fixture({ platform, arch, binary: false, wrapper: null });
    assert.equal(f.status.code, 'UNSUPPORTED_PLATFORM');
    assert.match(f.status.message, new RegExp(`${platform}-${arch}`));
    assert.equal(f.status.binaryPath, null);
    assert.equal(f.failure.name, 'NativeDependencyError');
    assertRepair(f.status);
  }
});

test('missing wrapper or Release binary does not fall back to ancestor node_modules', { skip: !typeStripping }, () => {
  for (const options of [{ wrapper: null }, { binary: false }]) {
    const f = fixture(options);
    assert.equal(f.status.code, 'MODULE_NOT_FOUND');
    assert.equal(f.status.binaryPath, null);
    assert.equal(f.failure.code, 'MODULE_NOT_FOUND');
    assert.doesNotMatch(JSON.stringify(f.projection), /ANCESTOR_PACKAGE_USED/);
    assertRepair(f.status);
  }
});

test('Release dlopen errors are preserved before the official wrapper can mask them with a Debug lookup', { skip: !typeStripping }, () => {
  const f = fixture({ fakeAddon: false, wrapper: "throw new Error('WRAPPER_MUST_NOT_RUN');" });
  assert.equal(f.status.code, 'ERR_DLOPEN_FAILED');
  assert.equal(f.status.binaryPath, null);
  assert.ok(f.failure.cause);
  assert.doesNotMatch(f.failure.cause, /WRAPPER_MUST_NOT_RUN/);
  assertRepair(f.status);
});

test('ABI mismatch remains separate from ordinary dlopen failure; raw cause stays out of the diagnostic projection', { skip: !typeStripping }, () => {
  for (const [message, code] of [
    ['NODE_MODULE_VERSION fixture-private-detail', 'NODE_MODULE_VERSION_MISMATCH'],
    ['fixture-private-detail', 'ERR_DLOPEN_FAILED'],
  ]) {
    const f = fixture({ addonBody: `throw Object.assign(new Error(${JSON.stringify(message)}), {code:'ERR_DLOPEN_FAILED'});` });
    assert.equal(f.status.code, code);
    assert.equal(f.failure.cause, message);
    assert.doesNotMatch(JSON.stringify(f.projection), /fixture-private-detail/);
    assertRepair(f.status);
  }
});

test('N-API 9, module shape, real roundtrip result and full concatenated-frame result are mandatory', { skip: !typeStripping }, () => {
  const cases = [
    { addonBody: 'module.exports = { getDefinedNapiVersion: () => 8 };' },
    { wrapper: 'module.exports = {};' },
    { wrapper: 'exports.compress = async b => b; exports.decompress = async b => Buffer.from("wrong");' },
    // Single probe works, but concatenated probe is deliberately truncated to the first frame.
    { wrapper: 'exports.compress = async b => b; exports.decompress = async b => b.subarray(0, 21);' },
    { wrapper: 'exports.compress = async b => b; exports.decompress = async b => { throw new Error("fixture-private-detail"); };' },
  ];
  for (const options of cases) {
    const f = fixture(options);
    assert.equal(f.status.code, 'PROBE_FAILED');
    assert.equal(f.failure.name, 'NativeDependencyError');
    assert.ok(f.failure.cause);
    assert.doesNotMatch(JSON.stringify(f.projection), /fixture-private-detail/);
    assertRepair(f.status);
  }
});

const supported = process.arch === 'x64' && ['win32', 'darwin'].includes(process.platform);
const realBase = join(ROOT, 'vendor/zstd', `${process.platform}-${process.arch}`);
const realPresent = existsSync(join(realBase, 'lib/index.cjs')) && existsSync(join(realBase, 'build/Release/zstd.node'));

test('real shipped N-API 9 addon: same-runtime compression roundtrip and complete multi-frame log payload (no fixture hooks)', {
  skip: !typeStripping ? 'runtime lacks TS source stripping' : !supported ? 'platform not supported' : !realPresent ? 'bundled assets not provided yet' : false,
}, async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const addon = require(join(realBase, 'build/Release/zstd.node'));
  assert.equal(addon.getDefinedNapiVersion(), '9');
  const native = await import(pathToFileURL(join(ROOT, 'src/adapters/dsh/native.ts')).href);
  const status = await native.probeZstd();
  assert.equal(status.available, true, JSON.stringify(status));
  assert.equal(status.binaryPath, join(realBase, 'build/Release/zstd.node'));
  const zstd = await native.requireZstd();
  const frames = [
    Buffer.from('{"type":"session","seq":0}\n'),
    Buffer.from('{"type":"message","seq":1,"text":"中文多帧"}\n'),
    Buffer.from('{"type":"turn/end","seq":2,"kind":"completed"}\n'),
  ];
  const compressed = await Promise.all(frames.map(b => zstd.compress(b)));
  assert.deepEqual(await zstd.decompress(Buffer.concat(compressed)), Buffer.concat(frames));
  assert.deepEqual(await zstd.decompress(await zstd.compress(Buffer.concat(frames))), Buffer.concat(frames));
  await assert.rejects(zstd.decompress(Buffer.from('not-zstd')), /zstd|decompress|frame|format/i);
});
