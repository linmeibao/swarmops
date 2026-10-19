import test from 'node:test';
import assert from 'node:assert/strict';

import { DshSessions } from '../dist/adapters/dsh/sessions.js';

const UUID_A = '01234567-89ab-4cde-8fab-0123456789ab';
const UUID_B = '01234567-89ab-4cde-8fab-0123456789ac';

function session(sessionId, currentValue) {
  return {
    sessionId,
    projections: { values: { permissions: { currentValue } } },
  };
}

function makeSessions(items) {
  const calls = [];
  const rpc = {
    async callOrThrow(method, args) {
      calls.push({ method, args });
      if (method === 'session/list') return { items };
      if (method === 'commands/execute') return {};
      throw new Error(`Unexpected RPC method: ${method}`);
    },
  };
  return { sessions: new DshSessions(rpc), calls };
}

test('readPermission: listed session-<uuid> matches requested bare UUID', async () => {
  const { sessions } = makeSessions([session(`session-${UUID_A}`, 'workspace-write')]);
  assert.equal(await sessions.readPermission(UUID_A), 'workspace-write');
});

test('readPermission: listed bare UUID matches requested session-<uuid>', async () => {
  const { sessions } = makeSessions([session(UUID_A, 'read-only')]);
  assert.equal(await sessions.readPermission(`session-${UUID_A}`), 'read-only');
});

test('readPermission: exact same bare and prefixed forms still match', async () => {
  const bare = makeSessions([session(UUID_A, 'read-only')]);
  assert.equal(await bare.sessions.readPermission(UUID_A), 'read-only');

  const prefixed = makeSessions([session(`session-${UUID_A}`, 'danger-full-access')]);
  assert.equal(await prefixed.sessions.readPermission(`session-${UUID_A}`), 'danger-full-access');
});

test('readPermission: different IDs do not match, including IDs sharing a long prefix', async () => {
  const { sessions } = makeSessions([session(UUID_A, 'danger-full-access')]);
  assert.equal(await sessions.readPermission(UUID_B), undefined);
  assert.equal(await sessions.readPermission(UUID_A.slice(0, -1)), undefined);
});

test('readPermission: returns the permission belonging to the one matching session', async () => {
  const { sessions } = makeSessions([
    session(`session-${UUID_A}`, 'read-only'),
    session(UUID_B, 'workspace-write'),
  ]);
  assert.equal(await sessions.readPermission(UUID_B), 'workspace-write');
});

test('sessionSetPermission: only a matching session ID can verify the requested preset', async () => {
  const target = makeSessions([session(`session-${UUID_A}`, 'danger-full-access')]);
  assert.deepEqual(await target.sessions.sessionSetPermission(UUID_A, 'danger-full-access'), {
    sessionId: UUID_A,
    preset: 'danger-full-access',
    currentValue: 'danger-full-access',
    verified: true,
  });

  const unrelated = makeSessions([session(UUID_B, 'danger-full-access')]);
  assert.deepEqual(await unrelated.sessions.sessionSetPermission(UUID_A, 'danger-full-access'), {
    sessionId: UUID_A,
    preset: 'danger-full-access',
    currentValue: undefined,
    verified: false,
  });
  assert.deepEqual(unrelated.calls[0], {
    method: 'commands/execute',
    args: {
      agentId: UUID_A,
      line: '/permission danger-full-access',
      submittedAttachments: [],
    },
  });
});
