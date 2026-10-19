import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeScratch, spawnNode } from './helpers.mjs';

test('spawnNode terminates an owned child on timeout and reports timedOut', async () => {
  const scratch = makeScratch('helper-timeout');
  const script = join(scratch, 'hang.js');
  writeFileSync(script, "setInterval(() => {}, 1000);\n", 'utf8');

  const started = Date.now();
  const result = await spawnNode(script, [], {}, { timeoutMs: 50 });

  assert.equal(result.timedOut, true);
  assert.equal(result.signal, 'SIGTERM');
  assert.ok(Date.now() - started < 5_000, 'timed-out child should converge promptly');
});
