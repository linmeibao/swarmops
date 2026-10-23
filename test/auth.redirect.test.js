import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { DshAuth, DshAuthError } from '../dist/adapters/dsh/auth.js';

const PORT = 32123;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TOKEN = 'AUTH_TOKEN_PRIVATE';
const COOKIE = 'dsh-auth-test=AUTH_COOKIE_PRIVATE';
const LOCATION_SECRET = 'AUTH_LOCATION_PRIVATE';
const SECRETS = [
  TOKEN,
  'AUTH_COOKIE_PRIVATE',
  LOCATION_SECRET,
  'AUTH_USER_PRIVATE',
  'AUTH_PASSWORD_PRIVATE',
];

// 单文件只有一个串行父测试；fake fetch每次均在finally还原，不改公共helper或真实网络。
function makeAuth(port = PORT) {
  const auth = new DshAuth({ harnessLogPath: 'synthetic-auth.log' });
  auth.parseToken = () => ({ port, token: TOKEN });
  return auth;
}

function makeReply(status, { location = null, cookies = [] } = {}) {
  const state = { reads: 0 };
  return {
    state,
    response: {
      status,
      headers: {
        getSetCookie() {
          return [...cookies];
        },
        get(name) {
          if (name.toLowerCase() !== 'location') return null;
          assert.equal(state.reads, 1, '读取Location时上一响应体必须已消费');
          return location;
        },
      },
      async arrayBuffer() {
        state.reads += 1;
        return new ArrayBuffer(0);
      },
    },
  };
}

async function withFakeFetch(reply, body) {
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const timeoutDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  const requests = [];
  const timeoutCalls = [];
  // 替身只记录出站，不负责拒绝恶意目标；每跳预算通过调用记录断言，不真等15秒。
  try {
    Object.defineProperty(AbortSignal, 'timeout', {
      ...timeoutDescriptor,
      value(ms) {
        timeoutCalls.push(ms);
        return new AbortController().signal;
      },
    });
    Object.defineProperty(globalThis, 'fetch', {
      ...fetchDescriptor,
      value: async (input, init = {}) => {
        const request = {
          url: new URL(String(input)),
          cookie: new Headers(init.headers).get('cookie'),
          redirect: init.redirect,
          signal: init.signal,
        };
        requests.push(request);
        return await reply(request, requests);
      },
    });
    const result = await body(requests);
    assert.deepEqual(timeoutCalls, requests.map(() => 15_000), '每次fetch均须传入15000ms超时预算');
    return result;
  } finally {
    try {
      if (fetchDescriptor) Object.defineProperty(globalThis, 'fetch', fetchDescriptor);
      else delete globalThis.fetch;
    } finally {
      if (timeoutDescriptor) Object.defineProperty(AbortSignal, 'timeout', timeoutDescriptor);
      else delete AbortSignal.timeout;
    }
  }
}

function assertRedacted(error) {
  assert.ok(error instanceof DshAuthError);
  const visible = inspect(error, { depth: 10 }) + JSON.stringify(error);
  for (const secret of SECRETS) {
    assert.equal(
      visible.includes(secret),
      false,
      '结果与嵌套cause不能含人工私密哨兵',
    );
  }
}

async function rejectedAuth(auth) {
  let error;
  await assert.rejects(auth.ensureReady(), (value) => {
    error = value;
    assertRedacted(value);
    return true;
  });
  assert.equal(
    auth.currentCookieHeader,
    null,
    '失败不得把本轮收集到的cookie发布为可用会话',
  );
  return error;
}

function untrustedRequests(requests) {
  return requests.filter(({ url }) =>
    url.origin !== ORIGIN || url.username !== '' || url.password !== '',
  );
}

test('O06 auth：同源重定向、出站边界与错误脱敏', { concurrency: false }, async (t) => {
  const originalFetch = globalThis.fetch;
  const originalFetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const originalTimeoutDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');

  for (const [label, location] of [
    ['relative', '/ready?step=2'],
    ['absolute-same-origin', `${ORIGIN}/ready?step=2`],
  ]) {
    await t.test(label, { timeout: 2_000 }, async () => {
      const auth = makeAuth();
      const first = makeReply(303, {
        location,
        cookies: [`${COOKIE}; Path=/; HttpOnly`],
      });
      const last = makeReply(200);

      await withFakeFetch((_request, requests) => {
        if (requests.length === 2) {
          assert.equal(
            first.state.reads,
            1,
            '跟跳前必须消费上一响应体',
          );
        }
        return requests.length === 1 ? first.response : last.response;
      }, async (requests) => {
        const session = await auth.ensureReady();
        assert.deepEqual(session, {
          baseUrl: ORIGIN,
          cookieHeader: COOKIE,
        });
        assert.equal(requests.length, 2);
        assert.equal(requests[0].url.href, `${ORIGIN}/?token=${TOKEN}`);
        assert.equal(requests[0].cookie, null);
        assert.equal(requests[1].url.href, `${ORIGIN}/ready?step=2`);
        assert.equal(
          requests[1].cookie,
          COOKIE,
          '只向同源下一跳回发已收集cookie',
        );
        assert.ok(requests.every((request) => request.redirect === 'manual'));
        assert.ok(requests.every((request) => request.signal instanceof AbortSignal));
        assert.equal(untrustedRequests(requests).length, 0);
        assert.equal(first.state.reads, 1);
        assert.equal(last.state.reads, 1);
        assert.deepEqual(await auth.ensureReady(), session);
        assert.equal(
          requests.length,
          2,
          '已建立会话继续复用，不新增fetch',
        );
      });

      assert.equal(globalThis.fetch, originalFetch);
      assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'fetch'), originalFetchDescriptor);
      assert.deepEqual(Object.getOwnPropertyDescriptor(AbortSignal, 'timeout'), originalTimeoutDescriptor);
    });
  }

  const rejectedLocations = [
    [
      'other-host',
      `http://outside.invalid:${PORT}/?private=${LOCATION_SECRET}`,
    ],
    [
      'localhost-is-not-127',
      `http://localhost:${PORT}/?private=${LOCATION_SECRET}`,
    ],
    [
      'other-port',
      `http://127.0.0.1:${PORT + 1}/?private=${LOCATION_SECRET}`,
    ],
    [
      'https',
      `https://127.0.0.1:${PORT}/?private=${LOCATION_SECRET}`,
    ],
    [
      'ftp',
      `ftp://127.0.0.1:${PORT}/?private=${LOCATION_SECRET}`,
    ],
    [
      'data',
      `data:text/plain,${LOCATION_SECRET}`,
    ],
    [
      'protocol-relative-host',
      `//outside.invalid:${PORT}/?private=${LOCATION_SECRET}`,
    ],
    [
      'userinfo',
      `http://AUTH_USER_PRIVATE:AUTH_PASSWORD_PRIVATE@127.0.0.1:${PORT}/?private=${LOCATION_SECRET}`,
    ],
    [
      'username-only',
      `//AUTH_USER_PRIVATE@127.0.0.1:${PORT}/?private=${LOCATION_SECRET}`,
    ],
    [
      'invalid-location',
      `http://[${LOCATION_SECRET}`,
    ],
  ];

  for (const [label, location] of rejectedLocations) {
    await t.test(label, { timeout: 2_000 }, async () => {
      const auth = makeAuth();
      const first = makeReply(303, {
        location,
        cookies: [`${COOKIE}; Path=/`],
      });
      // 反例若真的出站会记录到requests；不让fixture自己替产品拦截目标。
      const unsafeSuccess = makeReply(200, { cookies: [COOKIE] });

      await withFakeFetch(
        (_request, requests) =>
          requests.length === 1 ? first.response : unsafeSuccess.response,
        async (requests) => {
          const error = await rejectedAuth(auth);
          assert.match(
            error.message,
            /拒绝非同源或含用户信息|重定向地址无效/,
          );
          assert.equal(
            requests.length,
            1,
            '拒绝必须发生在第二次fetch之前',
          );
          assert.equal(requests[0].cookie, null);
          assert.equal(
            untrustedRequests(requests).length,
            0,
            '跨源或含userinfo目标的fetch计数必须为零',
          );
          assert.equal(
            first.state.reads,
            1,
            '即使Location无效/不允许，已收到响应体仍已消费',
          );
          assert.equal(unsafeSuccess.state.reads, 0);
        },
      );

      assert.equal(globalThis.fetch, originalFetch);
      assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'fetch'), originalFetchDescriptor);
      assert.deepEqual(Object.getOwnPropertyDescriptor(AbortSignal, 'timeout'), originalTimeoutDescriptor);
    });
  }

  await t.test(
    '每跳检查：两次合法跟跳后仍拦截下一次跨源',
    { timeout: 2_000 },
    async () => {
      const auth = makeAuth();
      const replies = [
        makeReply(303, {
          location: '/second',
          cookies: [COOKIE],
        }),
        makeReply(302, {
          location: `${ORIGIN}/third`,
          cookies: ['scope=two'],
        }),
        makeReply(307, {
          location: `http://outside.invalid/?private=${LOCATION_SECRET}`,
        }),
      ];

      await withFakeFetch((_request, requests) => {
        const index = requests.length - 1;
        if (index > 0) {
          assert.equal(replies[index - 1].state.reads, 1);
        }
        return replies[index]?.response ?? makeReply(200).response;
      }, async (requests) => {
        await rejectedAuth(auth);
        assert.equal(requests.length, 3);
        assert.equal(untrustedRequests(requests).length, 0);
        assert.deepEqual(
          requests.map((request) => request.cookie),
          [null, COOKIE, `${COOKIE}; scope=two`],
        );
        assert.ok(replies.every((reply) => reply.state.reads === 1));
      });
    },
  );

  await t.test(
    '同源循环保持原五次请求上限并消费所有响应体',
    { timeout: 2_000 },
    async () => {
      const auth = makeAuth();
      const replies = [];

      await withFakeFetch((_request, requests) => {
        const reply = makeReply(303, {
          location: `/loop/${requests.length}`,
          cookies: [COOKIE],
        });
        replies.push(reply);
        return reply.response;
      }, async (requests) => {
        const error = await rejectedAuth(auth);
        assert.match(error.message, /未收到 2xx/);
        assert.equal(
          requests.length,
          5,
          'MAX_REDIRECT_HOPS仍为5，不增加第六次fetch',
        );
        assert.equal(requests[0].cookie, null);
        assert.ok(
          requests.slice(1).every((request) => request.cookie === COOKIE),
        );
        assert.equal(untrustedRequests(requests).length, 0);
        assert.ok(replies.every((reply) => reply.state.reads === 1));
      });
    },
  );

  for (const status of [303, 401]) {
    await t.test(
      `无可用落点 status=${status}：不自行重试`,
      { timeout: 2_000 },
      async () => {
        const auth = makeAuth();
        const reply = makeReply(status, { cookies: [COOKIE] });

        await withFakeFetch(() => reply.response, async (requests) => {
          await rejectedAuth(auth);
          assert.equal(requests.length, 1);
          assert.equal(reply.state.reads, 1);
        });
      },
    );
  }

  for (const timedOut of [false, true]) {
    await t.test(
      `异常cause脱敏 / ${timedOut ? 'timeout' : 'network'}`,
      { timeout: 2_000 },
      async () => {
        const auth = makeAuth();
        const upstream = new Error(
          `${ORIGIN}/?token=${TOKEN}; cookie=${COOKIE}; ${LOCATION_SECRET}`,
        );
        upstream.input =
          `http://AUTH_USER_PRIVATE:AUTH_PASSWORD_PRIVATE@outside.invalid/${LOCATION_SECRET}`;
        if (timedOut) upstream.name = 'TimeoutError';

        await withFakeFetch(() => {
          throw upstream;
        }, async (requests) => {
          const error = await rejectedAuth(auth);
          assert.equal(requests.length, 1);
          assert.match(
            error.message,
            timedOut ? /超时（15s）/ : /连接异常/,
          );
          assert.ok(error.cause instanceof Error);
          assert.notEqual(
            error.cause,
            upstream,
            '不得公开原始含私密输入的cause对象',
          );
          assert.equal(
            error.cause.name,
            timedOut ? 'TimeoutError' : 'Error',
          );
          assert.equal(
            error.cause.message,
            timedOut ? 'DSH_AUTH_TIMEOUT' : 'DSH_AUTH_CONNECTION_FAILED',
          );
        });
      },
    );
  }

  await t.test(
    '显式refresh重新解析端口并使用新同源边界，不携旧cookie',
    { timeout: 2_000 },
    async () => {
      const auth = makeAuth();
      const newPort = PORT + 2;
      const newOrigin = `http://127.0.0.1:${newPort}`;

      await withFakeFetch(
        () => makeReply(200, { cookies: [COOKIE] }).response,
        async (requests) => {
          assert.equal((await auth.ensureReady()).baseUrl, ORIGIN);
          auth.parseToken = () => ({ port: newPort, token: TOKEN });
          assert.equal((await auth.refresh()).baseUrl, newOrigin);
          assert.equal(requests.length, 2);
          assert.deepEqual(
            requests.map((request) => request.url.origin),
            [ORIGIN, newOrigin],
          );
          assert.deepEqual(
            requests.map((request) => request.cookie),
            [null, null],
          );
          assert.equal(auth.currentCredentials.port, newPort);
        },
      );
    },
  );

  await t.test(
    '测试体抛错也恢复global fetch且不替换业务异常',
    async () => {
      const marker = Object.freeze(new Error('synthetic-test-body-failure'));
      await assert.rejects(
        withFakeFetch(
          () => makeReply(200).response,
          async () => {
            throw marker;
          },
        ),
        (error) => error === marker,
      );
      assert.equal(globalThis.fetch, originalFetch);
      assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'fetch'), originalFetchDescriptor);
      assert.deepEqual(Object.getOwnPropertyDescriptor(AbortSignal, 'timeout'), originalTimeoutDescriptor);
    },
  );

  assert.equal(globalThis.fetch, originalFetch);
  assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'fetch'), originalFetchDescriptor);
  assert.deepEqual(Object.getOwnPropertyDescriptor(AbortSignal, 'timeout'), originalTimeoutDescriptor);
});
