// Release-time only. The published plugin never invokes esbuild or downloads dependencies.
import { build } from 'esbuild';
import { builtinModules, isBuiltin } from 'node:module';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/mcp/sdk.ts'],
  outfile: 'dist/mcp/sdk.js',
  bundle: true,
  packages: 'bundle',
  platform: 'node',
  format: 'esm',
  target: 'node20.19',
  legalComments: 'external',
  metafile: true,
  sourcemap: true,
  sourcesContent: false,
  // Some bundled upstream dependencies are CJS and require Node built-ins.
  banner: { js: 'import { createRequire as __swarmopsCreateRequire } from "node:module"; const require = __swarmopsCreateRequire(import.meta.url);' },
});

// A release must be a real bundle, not a hidden lookup into host/system node_modules.
for (const output of Object.values(result.metafile.outputs)) {
  for (const item of output.imports) {
    if (item.external && !(isBuiltin(item.path) || builtinModules.includes(item.path))) {
      throw new Error(`SDK bundle retained a non-builtin runtime import: ${item.path}`);
    }
  }
}

const packages = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  if (!input.includes('node_modules/')) continue;
  let directory = dirname(resolve(root, input));
  while (directory.startsWith(root)) {
    const manifestPath = join(directory, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (typeof manifest.name === 'string' && typeof manifest.version === 'string') {
        packages.set(`${manifest.name}@${manifest.version}`, { directory, manifest });
        break;
      }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
}

const notices = ['SwarmOps bundled official MCP SDK and included dependency licenses', 'Generated from the actual bundle input graph. No runtime dependency install is required.', ''];
const inventory = [];
for (const [id, { directory, manifest }] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
  const files = readdirSync(directory).filter(name => /^(?:licen[sc]e|copying|notice)(?:\.[a-z0-9-]+)?$/i.test(name));
  if (files.length === 0) throw new Error(`Bundled dependency has no retained license/notice: ${id}`);
  notices.push(`===== ${id} | declared license: ${manifest.license ?? 'SEE LICENSE'} =====`);
  for (const name of files.sort()) notices.push(`--- ${name} ---`, readFileSync(join(directory, name), 'utf8'), '');
  inventory.push({ name: manifest.name, version: manifest.version, license: manifest.license ?? null, notices: files, sourceDirectory: relative(root, directory).replaceAll('\\', '/') });
}
writeFileSync(join(root, 'dist/mcp/THIRD-PARTY-LICENSES.txt'), `${notices.join('\n')}\n`, 'utf8');
writeFileSync(join(root, 'dist/mcp/bundled-dependencies.json'), `${JSON.stringify(inventory, null, 2)}\n`, 'utf8');
console.log(`Bundled official MCP SDK: ${inventory.length} dependency packages; only Node built-ins remain external.`);
