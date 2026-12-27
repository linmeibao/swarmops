// OB5.1 / OB5.5 / OB5.6 / OB5.7 定向测试候选：**发布元数据与打包面不变量**。
//
// 本文件只做**静态**断言（读 package.json / package-lock.json / cordis.patch.yml / 磁盘文件），
// 不构建、不打包、不安装、不联网、不碰宿主。它是"候选包冻结前的自洽闸门"，
// **不证明**构建可复现、tarball 内容、或真机可加载——那些要等获准后集中执行。
//
// 为什么要有这份：OB5.1 改 version/exports/bin/peer，OB5.5–5.7 检查发布文件集、入口与
// scripts 风险。这几件事全是"改一次、之后每批都可能悄悄漂回去"的类型（OB2 的教训：
// 同一事实两处实现迟早对不上）。把不变量写成用例，漂移会当场变红，而不是等到 pack 之后。
//
// 纪律：**没有构建产物时不得假装通过**。凡依赖 `dist/` 的断言一律 `skip` 并写明原因，
// 绝不把"文件不存在"写成"检查通过"。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(PKG_ROOT, rel), 'utf8'));
const readText = (rel) => readFileSync(join(PKG_ROOT, rel), 'utf8');

const pkg = readJson('package.json');
const lock = readJson('package-lock.json');
const lockRoot = lock.packages[''];

/** 递归列出某目录下所有文件的相对路径（不跟随符号链接；目录不存在返回 []） */
function listFiles(relDir) {
  const abs = join(PKG_ROOT, relDir);
  if (!existsSync(abs)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = join(dir, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) out.push(relative(PKG_ROOT, child).replaceAll('\\', '/'));
    }
  };
  walk(abs);
  return out;
}

// ─────────────────────────────────────────────────────────────
// OB5.1 版本与 lock 根元数据
// ─────────────────────────────────────────────────────────────

test('OB5.1 版本为 0.1.0 候选，且 package.json 与 lock 两处根版本一致', () => {
  assert.equal(pkg.version, '0.1.0', 'OB5.1 的候选版本是 0.1.0');
  assert.equal(lock.version, pkg.version, 'package-lock.json 顶层 version 必须同步');
  assert.equal(lockRoot.version, pkg.version, 'package-lock.json packages[""].version 必须同步');
  assert.equal(lockRoot.name, pkg.name, 'lock 根 name 必须与 package.json 一致');
});

test('OB5.1 lock root metadata and pinned development dependency integrity remain consistent', () => {
  // Release bundling may update development dependencies; every downloaded entry retains provenance.
  assert.equal(lock.lockfileVersion, 3, 'lockfileVersion 未变更');
  assert.deepEqual(lockRoot.dependencies, pkg.dependencies, 'lock 根 dependencies 与 package.json 一致');
  assert.deepEqual(lockRoot.devDependencies, pkg.devDependencies, 'lock 根 devDependencies 一致');
  // npm 写 lock 时会把 bin 的 `./` 前缀规范化掉（实测 `./dist/cli.js` → `dist/cli.js`），
  // 所以这里比的是规范化后的值，不是原始字节。差异只允许出现在这一处。
  const normalizeBin = (bin) => Object.fromEntries(
    Object.entries(bin ?? {}).map(([name, target]) => [name, String(target).replace(/^\.\//, '')]),
  );
  assert.deepEqual(normalizeBin(lockRoot.bin), normalizeBin(pkg.bin), 'lock 根 bin 指向同一产物');
  assert.deepEqual(lockRoot.engines, pkg.engines, 'lock 根 engines 一致');
  assert.deepEqual(lockRoot.peerDependencies, pkg.peerDependencies, 'lock 根 peerDependencies 与 package.json 一致');
  assert.deepEqual(lockRoot.peerDependenciesMeta, pkg.peerDependenciesMeta,
    'lock 根 peerDependenciesMeta 与 package.json 一致');

  const resolved = Object.entries(lock.packages).filter(([key]) => key !== '');
  assert.ok(resolved.length > 50, `依赖条目应完整保留（实得 ${resolved.length}）`);
  for (const [key, entry] of resolved) {
    if (entry.link === true) continue;
    assert.ok(typeof entry.resolved === 'string' && entry.resolved.startsWith('http'),
      `${key} 应保留 resolved 来源`);
    assert.ok(typeof entry.integrity === 'string' && entry.integrity.startsWith('sha'),
      `${key} 应保留 integrity`);
  }
});

test('OB5.1 peer 只声明**真实用到**的那些，不抄他包的长列表', () => {
  const peers = pkg.peerDependencies ?? {};
  const names = Object.keys(peers);

  // 三个 host peer，各自须有真实代码依据；不是另让用户安装运行环境：
  //   ① @deepseek-ai/dsh-skill —— 宿主侧 `inject ['skills']`（该 Service 名就是 "skills"，
  //      实测见 tmp 提取的 dsh-skill/lib/index.js:132）。
  //   ② @deepseek-ai/dsh-llm   —— `/swarmops <要做的活>` 交接时**动态导入** createUserMessage，
  //      用它把这一批交给当前会话。标为 optional：缺它只让交接降级报错，
  //      check / guide / 三份 skill / MCP 工具都不受影响。
  assert.deepEqual(names.sort(), ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-skill', '@deepseek-ai/dsh-tools'],
    '只允许三个有代码依据的host peer，不把宿主SDK包装成用户运行环境依赖');

  // 反证：这条 peer 有代码依据，不是凑数。
  const hostEntry = readText('lib/index.js');
  assert.match(hostEntry, /export const inject = \['skills'\]/,
    'lib/index.js 必须 inject skills 服务，否则这条 peer 是虚假依赖');
  assert.match(hostEntry, /import\('@deepseek-ai\/dsh-tools'\)/u,
    '原生上下文工具必须显式加载真实host SDK，不能隐藏依赖或伪造宿主协议');

  // 反证：dsh-llm 这条 peer 同样有代码依据，且必须是**可选**的——
  // 缺它时只影响交接，不能让插件整体加载失败。
  const commandSource = readText('src/host/commands.ts');
  assert.match(commandSource, /'@deepseek-ai\/dsh-llm'/u,
    'commands.ts 必须真的引用 @deepseek-ai/dsh-llm，否则这条 peer 是虚假依赖');
  const meta = pkg.peerDependenciesMeta ?? {};
  assert.equal(meta['@deepseek-ai/dsh-llm']?.optional, true,
    'dsh-llm 必须是 optional peer：缺它时应降级交接，而不是让插件加载失败');

  // 反证：本包源码里没有 import 任何 @deepseek-ai/* 运行时包（只有一处字符串常量，
  // 那是 register 生成的 mcp-client 条目里的 name 字段，不是 import）。
  // 注意：交接那条用的是 `await import(变量说明符)`，不是静态 import，因此不在此列。
  const offenders = [];
  for (const rel of [...listFiles('src'), ...listFiles('lib')]) {
    if (!rel.endsWith('.ts') && !rel.endsWith('.js')) continue;
    readText(rel).split('\n').forEach((line, index) => {
      if (/^\s*import\b/.test(line) && line.includes('@deepseek-ai/')) {
        offenders.push(`${rel}:${index + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, [], '本包不得 import @deepseek-ai/* 运行时包（否则应升级为 dependencies）');
});

test('OB5.1 peer retains the original baseline and explicitly admits the target Mac candidate, not future prereleases', (t) => {
  const range = pkg.peerDependencies['@deepseek-ai/dsh-skill'];
  assert.equal(range, '^0.2.0-rc.2 || 0.2.1-rc.2', 'include the observed target Mac component version without claiming runtime acceptance');
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-llm'], range);
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-tools'], '0.2.0-rc.2 || 0.2.1-rc.2', '新增原生工具仅声明已观察的两个host版本，不扩大未测支持面');

  // semver 是**传递**依赖（@modelcontextprotocol/sdk 引入），不是本包的直接依赖。
  // 在测试里硬依赖它会制造隐性前提，所以拿不到就如实 skip，不降级成"通过"。
  let semver;
  try {
    semver = createRequire(join(PKG_ROOT, 'package.json'))('semver');
  } catch {
    t.diagnostic('semver 不可解析：跳过范围求值（不冒充通过）');
    return;
  }
  const opts = {};
  assert.equal(semver.satisfies('0.2.1-rc.2', '^0.2.0-rc.2', opts), false, 'ordinary package-manager semver excludes a different prerelease tuple');
  assert.equal(semver.satisfies('0.2.1-rc.2', range, opts), true, 'the observed target Mac version must be installable as a candidate');
  assert.equal(semver.satisfies('0.2.1-rc.3', range, opts), false, 'do not silently admit unobserved next prereleases');
  assert.equal(semver.satisfies('0.2.2-rc.1', range, opts), false);
  assert.equal(semver.satisfies('0.2.0-rc.2', range, opts), true, '必须覆盖本机实测内核 0.2.0-rc.2');
  assert.equal(semver.satisfies('0.3.0', range, opts), false, '不得把未验证的 0.3.x 纳入支持面');
  assert.equal(semver.satisfies('0.2.0-rc.1', range, opts), false,
    '0.2.0-rc.1 未在目标机验证，不写进范围（OB1 §七 未决项，本批不擅自放宽）');
});

// ─────────────────────────────────────────────────────────────
// OB5.1 / OB5.6 入口、exports、bin
// ─────────────────────────────────────────────────────────────

test('OB5.1 exports 三入口齐备，且 ./dsh 指向真实存在的宿主入口', () => {
  assert.deepEqual(Object.keys(pkg.exports).sort(), ['.', './dsh', './package.json'].sort());
  assert.equal(pkg.exports['.'], './dist/index.js', '库 API 走编译产物');
  assert.equal(pkg.exports['./dsh'], './lib/index.js', 'Cordis 入口走源码分发（无需构建）');
  assert.equal(pkg.exports['./package.json'], './package.json');

  // ./dsh 是安装形态下**唯一**不依赖构建就能生效的入口，必须真实存在。
  assert.ok(existsSync(join(PKG_ROOT, 'lib/index.js')), 'lib/index.js 必须存在');
  assert.equal(pkg.main, './lib/index.js', 'main 与 ./dsh 同源，避免两套解析面');
});

test('OB5.1 bin 指向编译产物，且 src 侧有 shebang（构建后才能直接执行）', () => {
  assert.deepEqual(pkg.bin, { swarmops: './dist/cli.js' });
  const shebang = readText('src/cli.ts').split('\n')[0];
  assert.equal(shebang, '#!/usr/bin/env node', 'src/cli.ts 首行必须是 shebang，否则 dist 产物不可执行');
});

test('OB5.6 打包 patch 与 exports 自洽：插入行必须是 swarmops/dsh，不能是裸包名', () => {
  const patch = readText('cordis.patch.yml');
  assert.match(patch, /name:\s*'swarmops\/dsh'/,
    'patch 必须插 swarmops/dsh 行；exports["."] 是库 API，没有 apply/inject');
  assert.ok(!/name:\s*['"]?swarmops['"]?\s*$/m.test(patch),
    'patch 不得用裸包名插行（会解析到库 API，skill provider 静默不注册）');
  assert.ok(pkg.exports['./dsh'], 'exports 必须提供 ./dsh 子路径，否则 patch 行解析不到');
});

test('OB5.7 scripts 无生命周期安装钩子（安装时不执行任意脚本）', () => {
  const scripts = pkg.scripts ?? {};
  const forbidden = ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'postpack'];
  const present = forbidden.filter((key) => key in scripts);
  assert.deepEqual(present, [], '包内不得声明安装期脚本；依赖的原生构建走宿主逐包批准');
  assert.deepEqual(Object.keys(scripts).sort(), ['build', 'test'], 'scripts 面保持最小');
});

// ─────────────────────────────────────────────────────────────
// OB5.5 发布文件集合
// ─────────────────────────────────────────────────────────────

test('OB5.5 files 白名单精确覆盖运行入口与完整根规范', () => {
  const expected = [
    'dist/', 'lib/', 'skills/', 'templates/', 'vendor/', 'THIRD_PARTY_NOTICES.md', 'cordis.patch.yml',
    'README.md', 'README.zh-CN.md', 'LICENSE',
    'docs/QUICKSTART.md', 'docs/QUICKSTART.zh-CN.md',
    'docs/SECURITY.md', 'docs/SECURITY.zh-CN.md',
    'docs/CONTRIBUTING.md', 'docs/CODE_OF_CONDUCT.md', 'docs/SUPPORT.md', 'docs/CHANGELOG.md',
  ];
  assert.deepEqual(pkg.files, expected, 'files 必须是精确文件集合；禁止 docs/ 或 docs/assets/ 目录兜底');
  assert.ok(pkg.files.includes('docs/SECURITY.zh-CN.md'), '安全规范必须中英成对随包');
  for (const entry of pkg.files) {
    assert.equal(typeof entry, 'string');
    assert.ok(!entry.startsWith('!'), `files 不支持否定项：${entry}`);
    assert.ok(!entry.includes('*'), `files 不支持通配：${entry}`);
    assert.ok(!isAbsolute(entry), `files 必须是包内相对路径：${entry}`);
    assert.ok(existsSync(join(PKG_ROOT, entry)), `files 条目不存在：${entry}`);
  }
});

test('OB5.5 files 排除说明文档、展示图片与截图索引', () => {
  const banned = ['test/', 'tmp/', '.agents/', 'node_modules/', '.git', 'profiles/', 'screenshots.json'];
  // 根规范文档已迁入 docs/；只允许这些显式条目的文件进入运行包，
  // 不允许 docs/ 目录整体兜底，也不允许草稿、归档或说明文档混入。
  const allowedDocs = [
    'docs/QUICKSTART.md', 'docs/QUICKSTART.zh-CN.md',
    'docs/SECURITY.md', 'docs/SECURITY.zh-CN.md', 'docs/CONTRIBUTING.md',
    'docs/CODE_OF_CONDUCT.md', 'docs/SUPPORT.md', 'docs/CHANGELOG.md',
  ];
  for (const entry of pkg.files) {
    for (const bad of banned) assert.notEqual(entry, bad, `files 不得纳入明确排除项：${bad}`);
    if (entry.startsWith('docs/')) {
      assert.ok(allowedDocs.includes(entry), `docs/ 下只允许显式根规范文件：${entry}`);
    }
    assert.ok(!entry.startsWith('docs/archive/'), `归档文档不进运行包：${entry}`);
    assert.ok(!/\.(?:png|jpe?g|gif|webp|svg)$/i.test(entry), `展示图片不进运行包：${entry}`);
    for (const bad of banned.filter((item) => item.endsWith('/'))) {
      assert.ok(!entry.startsWith(bad), `files 不得包含排除目录 ${bad}`);
    }
  }
  assert.equal(existsSync(join(PKG_ROOT, 'docs/archive')), false,
    '旧版归档已移除，不再保留重复文档');
});

test('OB5.5 用 files 作为唯一打包口径：不存在竞争的 .npmignore', () => {
  assert.equal(existsSync(join(PKG_ROOT, '.npmignore')), false,
    '同时存在 files 与 .npmignore 会产生两套口径；本包只用 files');
});

test('OB5.5 幽灵文件闸门：lib/ 下只有 index.js，没有未清理的空壳', () => {
  const libFiles = listFiles('lib');
  assert.deepEqual(libFiles, ['lib/index.js'],
    'lib/ 只允许 host 入口；OB3 的 lib/firstrun.js 空壳已确认不存在，若再出现即越界');
});

test('OB5.6 包内运行期必需资产齐备（skills / templates / patch）', () => {
  const skills = listFiles('skills').filter((rel) => rel.endsWith('SKILL.md'));
  assert.deepEqual(skills.sort(), [
    'skills/batch-dispatch-dsh/SKILL.md',
    'skills/session-handoff/SKILL.md',
    'skills/session-log-watch-dsh/SKILL.md',
  ], '三份 skill 源本必须齐（lib/index.js 的 SKILLS 表逐份声明）');

  for (const rel of skills) {
    assert.ok(statSync(join(PKG_ROOT, rel)).size > 0, `${rel} 不得为空（空文件会被 provider 判不可用）`);
  }

  const templates = listFiles('templates').filter((rel) => rel.endsWith('.tmpl')).sort();
  assert.deepEqual(templates, [
    'templates/AGENT_GUIDE.md.tmpl',
    'templates/HANDOFF.md.tmpl',
    'templates/PLAN.md.tmpl',
  ], 'init 依赖的三份模板必须齐');

  assert.ok(pkg.files.includes('cordis.patch.yml'), 'patch 必须进包，否则安装后无任何行被插入');
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml', 'dsh.bundle.patch 指向包内 patch');
});

test('OB5.6 lib/index.js 声明的 skill 目录名与实际磁盘一致（防改名漂移）', () => {
  const hostEntry = readText('lib/index.js');
  const declared = [...hostEntry.matchAll(/dir:\s*'skills\/([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(declared.sort(), ['batch-dispatch-dsh', 'session-handoff', 'session-log-watch-dsh']);
  for (const name of declared) {
    assert.ok(existsSync(join(PKG_ROOT, 'skills', name, 'SKILL.md')),
      `lib/index.js 声明了 ${name}，但磁盘上缺这份 SKILL.md`);
  }
});

// ─────────────────────────────────────────────────────────────
// OB5.7 运行依赖与 native 前置
// ─────────────────────────────────────────────────────────────

test('OB5.7 release is self-contained: official SDK is bundled and native assets are lazy, not install-time dependencies', () => {
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [], 'plugin installation must not download runtime dependencies');
  assert.equal(pkg.devDependencies['@modelcontextprotocol/sdk'], '1.32.1');
  assert.equal(pkg.devDependencies['@mongodb-js/zstd'], '7.0.0');
  assert.match(readText('src/mcp/server.ts'), /from '\.\/sdk\.js'/);
  assert.match(readText('src/mcp/sdk.ts'), /from '@modelcontextprotocol\/sdk\/server\/index\.js'/, 'the bundle still uses the official SDK');
  assert.match(readText('scripts/bundle-sdk.mjs'), /bundle: true/);
  assert.match(pkg.scripts.build, /scripts\/bundle-sdk\.mjs/);
  const nativeTs = readText('src/adapters/dsh/native.ts');
  assert.match(nativeTs, /vendor\/zstd/);
  assert.doesNotMatch(nativeTs, /await import\('@mongodb-js\/zstd'\)/);
  assert.deepEqual(readText('src/adapters/dsh/watch.ts').split('\n').filter(line => /^import .*@mongodb-js\/zstd/.test(line)), []);
});

test('OB5.7 bundled native diagnostics never ask the user to install a toolchain or bypass script policy', () => {
  const nativeTs = readText('src/adapters/dsh/native.ts');
  assert.match(nativeTs, /@mongodb-js\/zstd/);
  assert.match(nativeTs, /修复/);
  for (const bad of ['--ignore-scripts', 'ignore-scripts=false', 'strict-ssl=false', 'pnpm approve-builds', 'npm rebuild', 'node-gyp rebuild']) {
    assert.ok(!nativeTs.includes(bad), `diagnostics must not prescribe ${bad}`);
  }
  const manifest = readJson('vendor/zstd/manifest.json');
  assert.deepEqual(manifest.assets.map(item => item.platform).sort(), ['darwin-x64', 'win32-x64']);
  for (const asset of manifest.assets) {
    assert.equal(asset.napi, 9);
    assert.ok(existsSync(join(PKG_ROOT, 'vendor/zstd', asset.binaryPath)));
    assert.ok(existsSync(join(PKG_ROOT, 'vendor/zstd', asset.wrapperPath)));
  }
  for (const license of ['vendor/zstd/LICENSE-MONGODB-APACHE-2.0.txt', 'vendor/zstd/LICENSE-ZSTANDARD-BSD.txt', 'vendor/zstd/LICENSE-NODE-ADDON-API-MIT.md', 'THIRD_PARTY_NOTICES.md']) {
    assert.ok(existsSync(join(PKG_ROOT, license)), `retain third-party notice ${license}`);
  }
});

// ─────────────────────────────────────────────────────────────
// 构建门（不构建就明确 skip，绝不冒充通过）
// ─────────────────────────────────────────────────────────────

test('OB5.7 dist 与 src 的新鲜度：旧产物必须显式跳过，不得冒充候选', (t) => {
  const distCli = join(PKG_ROOT, 'dist', 'cli.js');
  const srcCli = join(PKG_ROOT, 'src', 'cli.ts');
  if (!existsSync(distCli)) {
    t.skip('dist/cli.js 不存在：未构建，本用例无意义（不得写成通过）');
    return;
  }
  const distTime = statSync(distCli).mtimeMs;
  const srcFiles = listFiles('src');
  const stale = srcFiles.filter((rel) => statSync(join(PKG_ROOT, rel)).mtimeMs > distTime);
  if (stale.length > 0) {
    t.skip(`dist/ 早于 ${stale.length} 份 src 文件（如 ${stale[0]}）：构建门未过，`
      + '按项目纪律须先获准集中构建；本用例拒绝拿旧产物验证新源码');
    return;
  }
  // 只有新鲜构建才继续检查产物完整性。
  assert.ok(existsSync(join(PKG_ROOT, 'dist', 'mcp', 'server.js')), 'server 产物必须在');
  assert.ok(existsSync(join(PKG_ROOT, 'dist', 'host', 'commands.js')),
    '/swarmops 命令产物必须在（OB3.1 新增；缺它命令只能降级）');
  assert.match(readText('dist/cli.js'), /fullWriteCompleted/, '构建必须含 B1 register 状态机');
});

test('OB5.5 dist/ 被仓库忽略：源码直装（git dependency）不是支持形态', () => {
  const gitignore = readText('.gitignore');
  assert.match(gitignore, /^dist\/$/m,
    'dist/ 仍在 .gitignore 中 ⇒ git 直装拿不到编译产物，必须在文档里写成不支持');
  assert.match(gitignore, /^\/\.agents\/$/m, '本仓本地材料忽略规则必须保留（R05 已收口）');
});
