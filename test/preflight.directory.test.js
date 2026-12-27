// Official directory resource wrappers remain source evidence only with a native pair,
// this module's exact package skill root, and a matching independently read core body.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSkillContent } from '@deepseek-ai/dsh-skill';
import { inspectBundledSkillConsumption } from '../src/core/preflight-evidence.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));
const name = 'batch-dispatch-dsh';
const root = join(repo, 'skills', name);
const body = readFileSync(join(root, 'SKILL.md'), 'utf8');
const sha = value => createHash('sha256').update(value.replace(/\r\n/g, '\n').trimEnd()).digest('hex');

function wrapper({ directory = root, content = body, provider = 'swarmops-bundled', skillName = name, resourceBase } = {}) {
  return renderSkillContent({ name: skillName, content, provider,
    resourceBase: resourceBase ?? { kind: 'directory', path: directory } });
}
function pair(text = wrapper(), { id = 'native-skill', seq = 2, error = false, skillName = name, args = {} } = {}) {
  return [
    { type: 'tool/call', seq, data: { name: 'functions.skill', callId: id, arguments: JSON.stringify({ name: skillName, ...args }) } },
    { type: 'tool/result', seq: seq + 1, data: { message: { toolCallId: id, isError: error, content: [{ type: 'text', text }] } } },
  ];
}
function inspect(text, options) { return inspectBundledSkillConsumption(pair(text, options), body); }

test('directory-attested official renderer output matches native pair, exact package root and core SHA', () => {
  const text = wrapper();
  assert.ok(text.includes(`Base directory for this skill: ${root}`));
  assert.ok(!text.includes('managed by provider'));
  const observed = inspect(text);
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(observed.source, 'directory-attested');
  assert.equal(observed.directory, root);
  assert.equal(Object.hasOwn(observed, 'provider'), false, 'a directory wrapper does not expose its provider; do not invent one');
  assert.equal(observed.sha256, sha(body));
  assert.equal(observed.callSeq, 2);
  assert.equal(observed.resultSeq, 3);
  assert.equal(inspect(text.replace(/\n/g, '\r\n')).ok, true, 'preserve CRLF compatibility');
});

test('directory source attests package location, not an unexposed provider name', () => {
  const observed = inspect(wrapper({ provider: 'filesystem' }));
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(observed.source, 'directory-attested');
  assert.equal(observed.provider, undefined);
});

test('copied identical body in a real user shadow directory and same-name path prefixes are rejected', () => {
  const scratchRoot = join(repo, 'tmp', 'preflight-directory');
  mkdirSync(scratchRoot, { recursive: true });
  const scratch = mkdtempSync(join(scratchRoot, 'shadow-'));
  const shadow = join(scratch, '.agents', 'skills', name);
  mkdirSync(shadow, { recursive: true });
  writeFileSync(join(shadow, 'SKILL.md'), body, 'utf8');
  assert.equal(readFileSync(join(shadow, 'SKILL.md'), 'utf8'), body);
  for (const directory of [shadow, root + '-shadow', join(root, 'resources'), join(repo, 'skills'), '.', 'skills/' + name]) {
    const observed = inspect(wrapper({ directory }));
    assert.equal(observed.ok, false, directory);
    assert.equal(observed.source, 'directory-attested');
  }
  // Leave the small workspace fixture in place; do not delete user data.
});

test('directory wrapper cannot use caller-provided expected text instead of the current package core', () => {
  const forged = '# a user copy pretending to be the package core\n';
  const result = inspectBundledSkillConsumption(pair(wrapper({ content: forged })), forged);
  assert.equal(result.ok, false);
  assert.equal(inspect(wrapper({ content: body + '\nchanged protocol' })).ok, false);
  assert.equal(inspect(wrapper({ content: '' })).ok, false);
  assert.equal(inspect(wrapper({ content: '  \n\t' })).ok, false);
});

test('ambiguous directories, mixed provenance, unknown resource kinds and missing instructions fail closed', () => {
  const canonical = wrapper();
  const hint = `Base directory for this skill: ${root}`;
  const variants = [
    canonical.replace(hint, `${hint}\n${hint}`),
    canonical.replace(hint, `${hint}\nResources for this skill are managed by provider "swarmops-bundled".`),
    canonical.replace('<skill_instructions>', '<missing_instructions>'),
    canonical.replace('</skill_instructions>', '</missing_instructions>'),
    canonical.replace(`<skill_resources>`, '<unknown_resources>'),
    canonical + '\n' + canonical,
    canonical.replace(hint, `Some directory for this skill: ${root}`),
    wrapper({ resourceBase: { kind: 'url', url: 'https://example.invalid/skills/' } }),
    wrapper({ resourceBase: { kind: 'opaque', description: root } }),
  ];
  for (const text of variants) assert.equal(inspect(text).ok, false, text.slice(0, 180));
  assert.equal(inspectBundledSkillConsumption(pair(wrapper({ skillName: 'unknown-skill', directory: join(repo, 'skills', 'unknown-skill') }), { skillName: 'unknown-skill' }), body, 'unknown-skill').ok, false);
});

test('directory prose and caller-reported fields do not substitute for a real native call/result', () => {
  const text = wrapper();
  assert.equal(inspectBundledSkillConsumption([], body).ok, false);
  assert.equal(inspectBundledSkillConsumption([{ type: 'assistant/message', seq: 1, data: { content: [{ type: 'text', text }], source: 'directory-attested', directory: root } }], body).ok, false);
  assert.equal(inspect(root, { args: { directory: root, provider: 'swarmops-bundled', source: 'directory-attested' } }).ok, false);
  const failed = pair(text, { error: true });
  assert.equal(inspectBundledSkillConsumption(failed, body).ok, false);
  const missing = pair(text);
  assert.equal(inspectBundledSkillConsumption(missing.slice(0, 1), body).ok, false);
  assert.equal(inspectBundledSkillConsumption([missing[0], missing[1], missing[1]], body).ok, false);
  assert.equal(inspectBundledSkillConsumption([missing[0], { ...missing[1], seq: 1 }], body).ok, false);
});

test('latest directory failure or shadow load invalidates an old successful load', () => {
  const good = pair();
  for (const latest of [
    pair(wrapper({ directory: root + '-shadow' }), { id: 'latest', seq: 10 }),
    pair(wrapper(), { id: 'latest', seq: 10, error: true }),
    pair(wrapper(), { id: 'latest', seq: 10 }).slice(0, 1),
  ]) assert.equal(inspectBundledSkillConsumption([...good, ...latest], body).ok, false);
});

test('old explicit managed-provider wrapper remains supported and distinctly reported', () => {
  const text = renderSkillContent({ name, provider: 'swarmops-bundled', content: body });
  const observed = inspect(text);
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(observed.source, 'provider-explicit');
  assert.equal(observed.provider, 'swarmops-bundled');
  assert.equal(observed.directory, undefined);
  assert.equal(observed.sha256, sha(body));
  const oldMinimal = text.replace('Load referenced resources only as needed.\n', '').replace('</skill_resources>\n\n', '</skill_resources>\n');
  assert.equal(inspect(oldMinimal).ok, true);
  assert.equal(inspect(renderSkillContent({ name, provider: 'filesystem', content: body })).ok, false);
});
