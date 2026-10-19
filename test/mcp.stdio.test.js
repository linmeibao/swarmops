/**
 * 3.5b 测试①：MCP stdio 探针——spawn dist/mcp/server.js 跑
 * initialize → tools/list → sessionList → sessionLastReply/sessionTurnRange → sessionAnswerQuestion。
 * 零网络（sessionList 走本进程 mock DSH web）、零真实 DSH 运行时
 * （auth 指向临时假日志 SWARMOPS_HARNESS_LOG；审计写临时 SWARMOPS_AUDIT_DIR）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { SERVER_JS, MOCK_TOKEN, MockDshServer, writeDesktopStorage, writeSyntheticV4Log, makeScratch } from './helpers.mjs';
import { readWorkspaceMap, writeWorkspaceMap } from '../dist/adapters/dsh/workspace.js';

/** 行式 MCP 客户端：spawn server，按 id 等响应（超时 15s） */
class McpProbe {
  constructor(env) {
    this.child = spawn(process.execPath, [SERVER_JS], { env, cwd: join(SERVER_JS, '..', '..', '..') });
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.onData(chunk));
    this.child.stderr.setEncoding('utf8');
    this.childStderr = '';
    this.child.stderr.on('data', (chunk) => { this.childStderr += chunk; });
  }

  onData(chunk) {
    this.buffer += chunk;
    for (;;) {
      const idx = this.buffer.indexOf('\n');
      if (idx < 0) break;
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line === '') continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        assert.fail(`server stdout 出现非 JSON 行：${line.slice(0, 120)}`);
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        resolve(msg);
      }
    }
  }

  request(method, params) {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    const promise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`等待 ${method} 响应超时（15s）；stderr=${this.childStderr.slice(0, 300)}`));
        }
      }, 15_000);
    });
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    return promise;
  }

  notify(method, params) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async close() {
    this.child.stdin.end();
    await new Promise((resolveClose) => this.child.on('close', resolveClose));
  }
}

test('stdio 探针多连：initialize → tools/list(十工具) → sessionList(mock) → sessionLastReply/sessionTurnRange(fixture) → sessionAnswerQuestion(D40 防呆)', async () => {
  const scratch = makeScratch('mcp-stdio');
  const appData = join(scratch, 'appdata');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  const port = await mock.start(cwdA, join(scratch, 'projB'));

  const env = {
    ...process.env,
    APPDATA: appData,
    SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'),
    SWARMOPS_AUDIT_DIR: join(scratch, 'audit'),
  };
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);

  const probe = new McpProbe(env);
  try {
    // ① initialize：协议握手 + serverInfo
    const init = await probe.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'swarmops-smoke', version: '0.0.0' },
    });
    assert.equal(init.result.serverInfo.name, 'swarmops');
    assert.ok(typeof init.result.serverInfo.version === 'string');
    probe.notify('notifications/initialized', {});

    // ② tools/list：流水线十工具在位（sessionWatch 默认不暴露，见文件末尾的暴露边界测试）
    const tools = await probe.request('tools/list', {});
    const names = tools.result.tools.map((t) => t.name);
    assert.deepEqual(
      [...names].sort(),
      ['sessionOpen', 'sessionCreate', 'sessionAnswerQuestion', 'sessionLastReply', 'sessionList', 'sessionPrompt', 'sessionRename', 'sessionSelectModel', 'sessionSetPermission', 'sessionTurnRange'].sort(),
    );

    // ③ sessionList：走 mock HTTP（auth 建会话+RPC 信封），两条 mock 会话
    const list = await probe.request('tools/call', { name: 'sessionList', arguments: {} });
    assert.ok(!list.result.isError, `sessionList 不应报错：${list.result.content?.[0]?.text?.slice(0, 200)}`);
    const listPayload = JSON.parse(list.result.content[0].text);
    assert.equal(listPayload.count, 2);
    assert.equal(listPayload.sessions[0].title, '窗口A');
    // S4/D30：模型选择投影透传——窗口A 有值（lastUsed/next），窗口B(blank) 缺失为 null
    assert.equal(listPayload.sessions[0].modelSelection?.lastUsed?.model, 'glm-5.3-flash');
    assert.equal(listPayload.sessions[0].modelSelection?.next?.provider, 'modelreply');
    assert.equal(listPayload.sessions[1].modelSelection, null);
    // D31：tokenUsage / contextPressure 透传——窗口A 有值，窗口B 缺失为 null
    assert.equal(listPayload.sessions[0].tokenUsage?.uncachedInputTokens, 240068);
    assert.equal(listPayload.sessions[0].contextPressure?.contextWindow, 1048576);
    assert.equal(listPayload.sessions[1].tokenUsage, null);
    assert.equal(listPayload.sessions[1].contextPressure, null);

    // ③' sessionLastReply（S5）：假 APPDATA 的 sessions 结构 + 两轮 fixture 日志，
    //    自动定位（不传 sessionDir）→ 回最后一轮正文 + error 终态详情
    const s5uuid = '44444444-cccc-4ddd-8eee-000000000004';
    const s5dir = join(appData, 'dsh-desktop', 'harness', 'sessions', '--ws--', `session-${s5uuid}`);
    await writeSyntheticV4Log(s5dir, {
      uuid: s5uuid,
      cwd: cwdA,
      events: [
        { type: 'turn/start', data: {} },
        { type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '第一轮回复' }] } } },
        { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
        { type: 'turn/start', data: {} },
        { type: 'assistant/message', data: { turn: 2, step: 2, message: { content: [{ type: 'text', text: '第二轮收口发言' }] } } },
        { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'PI_AI_ERROR', message: 'boom' } } } },
      ],
    });
    const lastReply = await probe.request('tools/call', {
      name: 'sessionLastReply',
      arguments: { sessionId: s5uuid, cwd: cwdA }, // 不传 sessionDir：走 locateSessionDir 自动定位
    });
    assert.ok(!lastReply.result.isError, `sessionLastReply 不应报错：${lastReply.result.content?.[0]?.text?.slice(0, 200)}`);
    const s5 = JSON.parse(lastReply.result.content[0].text);
    assert.equal(s5.bodies.count, 1);
    assert.equal(s5.bodies.items[0].turn, 2);
    assert.equal(s5.bodies.items[0].text, '第二轮收口发言');
    assert.equal(s5.lastTurnEnd.kind, 'error');
    assert.equal(s5.lastTurnEnd.reason.error.code, 'PI_AI_ERROR');
    assert.ok(s5.sessionDir.includes('session-44444444-cccc-4ddd-8eee-000000000004'));

    // ③'' sessionTurnRange：按 seq 闭区间定向回取 relay 锁定的那个终态轮。
    //     fixture seq：轮1 start=1/正文=2/end=3；轮2 start=4/正文=5/end=6
    //     定向取轮1 → completed，而 sessionLastReply 取到的是轮2 的 error——正是接口张力那条分叉
    const targeted = await probe.request('tools/call', {
      name: 'sessionTurnRange',
      arguments: { sessionId: s5uuid, cwd: cwdA, seqFrom: 1, seqTo: 3 },
    });
    assert.ok(!targeted.result.isError, `定向回取不应报错：${targeted.result.content?.[0]?.text?.slice(0, 200)}`);
    const tg = JSON.parse(targeted.result.content[0].text);
    assert.equal(tg.bodies.count, 1);
    assert.equal(tg.bodies.items[0].text, '第一轮回复');
    assert.equal(tg.lastTurnEnd.kind, 'completed'); // 与 sessionLastReply 的 error 分叉
    assert.equal(tg.lastTurn.seqFrom, 1);
    assert.equal(tg.lastTurn.seqTo, 3);
    assert.deepEqual(tg.targeted, { seqFrom: 1, seqTo: 3 });

    // ③''' 缺参数 → 明确报错（不静默降级）
    const badPair = await probe.request('tools/call', {
      name: 'sessionTurnRange',
      arguments: { sessionId: s5uuid, cwd: cwdA, seqFrom: 1 },
    });
    assert.ok(badPair.result.isError, '缺 seqTo 应报错');
    assert.ok(badPair.result.content[0].text.includes('seqFrom'));

    // ④ sessionAnswerQuestion（D40）：缺参数 invalid_args + 无挂起显性报错。
    //    mock 无 remote.mux（事件流连不上属预期），缓存必空 → error 出口必须自解释
    const badAnswers = await probe.request('tools/call', {
      name: 'sessionAnswerQuestion',
      arguments: { sessionId: 'session-whatever' }, // 缺 answers
    });
    assert.ok(badAnswers.result.isError, '缺 answers 应报错');
    assert.ok(badAnswers.result.content[0].text.includes('answers'));

    const noPending = await probe.request('tools/call', {
      name: 'sessionAnswerQuestion',
      arguments: { sessionId: 'session-whatever', answers: [{ id: 'q1', selected: ['A'] }] },
    });
    assert.ok(noPending.result.isError, '无挂起请求应报错（不许静默通过）');
    assert.ok(noPending.result.content[0].text.includes('没有挂起中的 ask_user_question'));

  } finally {
    await probe.close();
    await mock.stop();
  }
  void port;
});

test('工具分发异常统一为脱敏 isError 结果并记 error 审计，且写调用确认门有效', async () => {
  const scratch = makeScratch('mcp-error-audit');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  const cwdB = join(scratch, 'projB');
  const port = await mock.start(cwdA, cwdB);
  const originalHandle = mock.handle.bind(mock);
  mock.handle = (req, res) => {
    if (req.method === 'POST' && req.url === '/api/session/create') {
      mock.requests.push(`${req.method} ${req.url}`);
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        type: 'server-response',
        result: { ok: false, error: { code: 'UPSTREAM_TEST_ERROR', message: `token=${MOCK_TOKEN}; cookie=synthetic-cookie; marker=${exceptionMarker}` } },
      }));
      return;
    }
    originalHandle(req, res);
  };

  const auditDir = join(scratch, 'audit');
  const exceptionMarker = 'synthetic-exception-marker';
  const env = {
    ...process.env,
    APPDATA: join(scratch, 'appdata'),
    SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'),
    SWARMOPS_AUDIT_DIR: auditDir,
    // 本用例要用 sessionWatch 制造上游异常，而它默认不暴露 → 显式放出（顺带覆盖开关机制）
    SWARMOPS_MCP_EXTRA_TOOLS: 'sessionWatch',
  };
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
  // 预置缓存：cwd=audit-target → workspace-target（解析在确认门前完成；缓存命中路径）
  writeWorkspaceMap(join(env.APPDATA, 'dsh-desktop', 'harness'), { byCwd: { 'audit-target': 'workspace-target' } });
  const probe = new McpProbe(env);
  const assertSanitizedToolError = (response, label) => {
    assert.ok(response.result, `${label} 应为 JSON-RPC result 而非 protocol error：${JSON.stringify(response)}`);
    assert.equal(response.error, undefined, `${label} 不应落为 JSON-RPC error`);
    assert.equal(response.result.isError, true, `${label} 应置 isError=true`);
    assert.equal(response.result.content?.[0]?.type, 'text');
    const resultText = response.result.content[0].text;
    assert.deepEqual(JSON.parse(resultText), { error: 'MCP 工具执行失败；异常详情已脱敏。' });
    assert.ok(!resultText.includes(MOCK_TOKEN));
    assert.ok(!resultText.includes('synthetic-cookie'));
    assert.ok(!resultText.includes(exceptionMarker));
  };

  try {
    const init = await probe.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'swarmops-error-test', version: '0.0.0' },
    });
    assert.equal(init.result.serverInfo.name, 'swarmops');
    probe.notify('notifications/initialized', {});

    // readLastTurn 读日志失败时异常不能越过工具结果出口；sessionWatch 的 readState/readBodies 也共用此分发出口。
    const lastReply = await probe.request('tools/call', {
      name: 'sessionLastReply',
      arguments: { sessionId: '55555555-cccc-4ddd-8eee-000000000005', cwd: 'audit-target', sessionDir: join(scratch, 'missing-reply-log') },
    });
    assertSanitizedToolError(lastReply, 'sessionLastReply');

    // readState 读取失败应同样落成工具错误结果。
    const watch = await probe.request('tools/call', {
      name: 'sessionWatch',
      arguments: { sessionDir: join(scratch, 'missing-watch-log'), sessionId: '66666666-cccc-4ddd-8eee-000000000006', cwd: 'watch-target' },
    });
    assertSanitizedToolError(watch, 'sessionWatch');

    // 默认调用只预演，不触发 session/create；明确 confirm=true 后才测试 exec 抛错路径。
    // （cwd 必填；workspaceId 由 server 按缓存解析为 workspace-target）
    const dryRun = await probe.request('tools/call', {
      name: 'sessionCreate',
      arguments: { cwd: 'audit-target' },
    });
    assert.ok(!dryRun.result.isError);
    assert.equal(JSON.parse(dryRun.result.content[0].text).dryRun, true);
    assert.equal(mock.requests.filter((request) => request === 'POST /api/session/create').length, 0);

    const create = await probe.request('tools/call', {
      name: 'sessionCreate',
      arguments: { cwd: 'audit-target', confirm: true },
    });
    assertSanitizedToolError(create, 'sessionCreate');
    assert.equal(mock.requests.filter((request) => request === 'POST /api/session/create').length, 1);

    // 会话级写异常的分组按目标 sessionId 回查，而不是信任额外 cwd 参数。
    const rename = await probe.request('tools/call', {
      name: 'sessionRename',
      arguments: {
        sessionId: 'session-11111111-aaaa-4bbb-8ccc-000000000001',
        title: '模拟失败',
        cwd: 'untrusted-extra-cwd',
        confirm: true,
      },
    });
    assertSanitizedToolError(rename, 'sessionRename');
    assert.equal(mock.requests.filter((request) => request === 'POST /api/session/rename').length, 1);

    const auditFiles = readdirSync(auditDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((group) => readdirSync(join(auditDir, group.name))
        .filter((name) => name.startsWith('audit-'))
        .map((name) => join(auditDir, group.name, name)));
    const auditEntries = auditFiles.flatMap((file) => readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse));
    const errorEntries = auditEntries.filter((entry) => entry.outcome === 'error');
    assert.equal(errorEntries.length, 4, '每个异常调用必须恰好追加一条 outcome=error 审计');
    assert.deepEqual(errorEntries.map((entry) => entry.tool).sort(), ['sessionCreate', 'sessionLastReply', 'sessionRename', 'sessionWatch']);
    assert.ok(errorEntries.every((entry) => entry.ok === false && entry.error === 'MCP 工具执行失败；异常详情已脱敏。'));
    const renameAudit = errorEntries.find((entry) => entry.tool === 'sessionRename');
    const expectedSessionGroup = cwdA.toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'unknown';
    assert.equal(renameAudit.targetCwd, cwdA);
    assert.equal(renameAudit.workspaceGroup, expectedSessionGroup);
    const auditText = auditFiles.map((file) => readFileSync(file, 'utf8')).join('\n');
    assert.ok(!auditText.includes(MOCK_TOKEN), '审计不得泄露 token');
    assert.ok(!auditText.includes('synthetic-cookie'), '审计不得泄露 cookie');
    assert.ok(!auditText.includes(exceptionMarker), '完整审计内容不得泄露异常正文哨兵');
  } finally {
    await probe.close();
    await mock.stop();
  }
  void port;
});

test('sessionOpen：一次调用把窗开到可用；预演不触上游写、真发按序执行四步并给出回读事实', async () => {
  const scratch = makeScratch('mcp-open');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  const port = await mock.start(cwdA, join(scratch, 'projB'));
  mock.rpcOk = true; // 写类 RPC 回成功信封（默认 404 是留给"异常路径"用例的）

  const env = {
    ...process.env,
    APPDATA: join(scratch, 'appdata'),
    SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'),
    SWARMOPS_AUDIT_DIR: join(scratch, 'audit'),
  };
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
  // 预置缓存：cwd=projA（小写化）→ ws-open-test；解析走缓存命中路径（桥接不参与）
  writeWorkspaceMap(join(env.APPDATA, 'dsh-desktop', 'harness'), { byCwd: { [cwdA.toLowerCase()]: 'ws-open-test' } });
  const probe = new McpProbe(env);
  const openArgs = {
    cwd: cwdA,
    title: '项目-B1-主题',
    provider: 'modelreply',
    model: 'glm-5.3-flash',
    reasoningEffort: 'max',
  };
  const countOf = (path) => mock.requests.filter((request) => request === `POST ${path}`).length;

  try {
    const init = await probe.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'swarmops-open', version: '0.0.0' },
    });
    assert.equal(init.result.serverInfo.name, 'swarmops');
    probe.notify('notifications/initialized', {});

    // ① 预演：列出四个将执行的动作 + 工作区解析事实，且一个上游写都不发生
    const dry = await probe.request('tools/call', { name: 'sessionOpen', arguments: openArgs });
    assert.ok(!dry.result.isError, `预演不应报错：${dry.result.content?.[0]?.text?.slice(0, 200)}`);
    const dryPayload = JSON.parse(dry.result.content[0].text);
    assert.equal(dryPayload.dryRun, true);
    assert.equal(dryPayload.wouldExecute.steps.length, 4);
    assert.deepEqual(dryPayload.wouldExecute.workspaceResolution, { cwd: cwdA, workspaceId: 'ws-open-test', source: 'cache' });
    assert.equal(dryPayload.wouldExecute.steps[3].args.line, '/permission danger-full-access', '权限固定完全控制（常量默认）');
    assert.equal(countOf('/api/session/create'), 0, '预演不得触上游写');

    // ② 真发：四步按序执行，completedSteps 全绿
    const done = await probe.request('tools/call', {
      name: 'sessionOpen',
      arguments: { ...openArgs, confirm: true },
    });
    assert.ok(!done.result.isError, `真发不应报错：${done.result.content?.[0]?.text?.slice(0, 200)}`);
    const payload = JSON.parse(done.result.content[0].text);
    assert.equal(payload.executed, true);
    assert.equal(payload.allStepsCompleted, true);
    assert.equal(payload.failedStep, null);
    assert.deepEqual(payload.completedSteps, ['create', 'rename', 'selectModel', 'setPermission']);
    assert.equal(payload.sessionId, 'session-99999999-aaaa-4bbb-8ccc-000000000009');
    for (const path of ['/api/session/create', '/api/session/rename', '/api/session/selectModel', '/api/commands/execute']) {
      assert.equal(countOf(path), 1, `${path} 应恰好调用一次`);
    }
    // 回读事实字段在位（新窗不在 mock 清单里 → best-effort 取不到即 null，但字段必须存在）
    assert.ok('cwd' in payload);
    assert.ok('permission' in payload);
    assert.deepEqual(payload.requested, {
      cwd: openArgs.cwd,
      title: openArgs.title,
      provider: openArgs.provider,
      model: openArgs.model,
      reasoningEffort: openArgs.reasoningEffort,
    });

    // ③ 缺必传参数：明确报错，不静默降级
    const bad = await probe.request('tools/call', {
      name: 'sessionOpen',
      arguments: { cwd: cwdA, title: '只给了两个参数' },
    });
    assert.ok(bad.result.isError, '缺必传参数应报错');
  } finally {
    await probe.close();
    await mock.stop();
  }
  void port;
});

test('sessionOpen 部分失败保留恢复事实但不泄露哨兵异常正文', async () => {
  const sentinel = 'SENTINEL_SECRET_X91';
  const steps = [
    ['/api/session/rename', 'rename'],
    ['/api/session/selectModel', 'selectModel'],
    ['/api/commands/execute', 'setPermission'],
  ];
  for (const [failedPath, failedStep] of steps) {
    const scratch = makeScratch(`mcp-open-${failedStep}`);
    const mock = new MockDshServer();
    const cwd = join(scratch, 'project');
    await mock.start(cwd, join(scratch, 'other'));
    mock.rpcOk = true;
    const originalHandle = mock.handle.bind(mock);
    mock.handle = (req, res) => {
      if (req.method === 'POST' && req.url === failedPath) {
        mock.requests.push(`${req.method} ${req.url}`);
        req.resume();
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ type: 'server-response', result: { ok: false, error: { code: 'MOCK_FAILURE', message: sentinel } } }));
        return;
      }
      originalHandle(req, res);
    };
    const auditDir = join(scratch, 'audit');
    const env = { ...process.env, APPDATA: join(scratch, 'appdata'), SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'), SWARMOPS_AUDIT_DIR: auditDir };
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    writeWorkspaceMap(join(env.APPDATA, 'dsh-desktop', 'harness'), { byCwd: { [cwd.toLowerCase()]: 'workspace-test' } });
    const probe = new McpProbe(env);
    try {
      await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'sentinel-test', version: '0' } });
      probe.notify('notifications/initialized', {});
      const result = await probe.request('tools/call', { name: 'sessionOpen', arguments: { cwd, title: 'sentinel-test', provider: 'modelreply', model: 'm', reasoningEffort: 'max', confirm: true } });
      const text = result.result.content[0].text;
      const payload = JSON.parse(text);
      assert.equal(payload.failedStep, failedStep);
      assert.deepEqual(payload.completedSteps, ['create', ...(failedStep === 'rename' ? [] : ['rename']), ...(failedStep === 'setPermission' ? ['selectModel'] : [])]);
      assert.ok(payload.sessionId, '保留已建 sessionId');
      assert.ok(!text.includes(sentinel));
      const auditText = readdirSync(auditDir, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => readdirSync(join(auditDir, e.name)).map((n) => readFileSync(join(auditDir, e.name, n), 'utf8'))).join('\n');
      assert.ok(!auditText.includes(sentinel), '审计不得含哨兵');
    } finally {
      await probe.close();
      await mock.stop();
    }
  }
});

test('workspace 解析三态：缓存命中 / GUI 桥接命中并自动落缓存 / 两路皆空显式报错', async () => {
  const scratch = makeScratch('mcp-workspace-resolve');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  const port = await mock.start(cwdA, join(scratch, 'projB'));
  mock.rpcOk = true; // 写类 RPC 回成功信封（解析成功后的建窗四步要真跑）
  const appData = join(scratch, 'appdata');
  const harnessHome = join(appData, 'dsh-desktop', 'harness');
  const profileDir = join(harnessHome, 'profiles', 'web');
  const env = {
    ...process.env,
    APPDATA: appData,
    SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'),
    SWARMOPS_AUDIT_DIR: join(scratch, 'audit'),
  };
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
  const probe = new McpProbe(env);
  const openArgs = {
    title: '解析-B1-主题',
    provider: 'modelreply',
    model: 'glm-5.3-flash',
    reasoningEffort: 'max',
  };
  const countOf = (path) => mock.requests.filter((request) => request === `POST ${path}`).length;

  try {
    const init = await probe.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'swarmops-resolve', version: '0.0.0' },
    });
    assert.equal(init.result.serverInfo.name, 'swarmops');
    probe.notify('notifications/initialized', {});

    // 态① 缓存命中：预置 cwd=projA → ws-cache；预演摘要带 source=cache，真发后缓存值不变
    writeWorkspaceMap(harnessHome, { byCwd: { [cwdA.toLowerCase()]: 'ws-cache' } });
    const dry = await probe.request('tools/call', { name: 'sessionCreate', arguments: { cwd: cwdA } });
    assert.ok(!dry.result.isError, `缓存命中预演不应报错：${dry.result.content?.[0]?.text?.slice(0, 200)}`);
    const dryPayload = JSON.parse(dry.result.content[0].text);
    assert.equal(dryPayload.wouldExecute.workspaceResolution.source, 'cache');
    assert.equal(dryPayload.wouldExecute.args.workspaceId, 'ws-cache');
    assert.equal(countOf('/api/session/create'), 0, '预演不得触上游');
    const cacheHit = await probe.request('tools/call', { name: 'sessionCreate', arguments: { cwd: cwdA, confirm: true } });
    assert.ok(!cacheHit.result.isError, `缓存命中真发不应报错：${cacheHit.result.content?.[0]?.text?.slice(0, 200)}`);
    assert.equal(readWorkspaceMap(harnessHome).byCwd[cwdA.toLowerCase()], 'ws-cache');

    // 态② 桥接命中并自动落缓存：删缓存 → 写 GUI 排序表把 ws-bridge 映射到 mock 清单的 session-1111…（其 cwd=projA）
    rmSync(join(harnessHome, 'workspace-map.json'), { force: true });
    writeDesktopStorage(profileDir, { 'ws-bridge': ['session-11111111-aaaa-4bbb-8ccc-000000000001'] });
    const bridgeHit = await probe.request('tools/call', {
      name: 'sessionOpen',
      arguments: { ...openArgs, cwd: cwdA, confirm: true },
    });
    assert.ok(!bridgeHit.result.isError, `桥接命中不应报错：${bridgeHit.result.content?.[0]?.text?.slice(0, 200)}`);
    const bridgePayload = JSON.parse(bridgeHit.result.content[0].text);
    assert.equal(bridgePayload.executed, true);
    assert.equal(bridgePayload.allStepsCompleted, true);
    // 桥接触发建窗成功后自动落缓存（下次同 cwd 直接命中，不再依赖 GUI 表）
    assert.equal(readWorkspaceMap(harnessHome).byCwd[cwdA.toLowerCase()], 'ws-bridge');

    // 态③ 两路皆空：删缓存 + 无桥接映射的 cwd → 显式报错带修复指引，且一个上游写都不发生
    rmSync(join(harnessHome, 'workspace-map.json'), { force: true });
    const beforeCreate = countOf('/api/session/create');
    const miss = await probe.request('tools/call', {
      name: 'sessionOpen',
      arguments: { ...openArgs, cwd: join(scratch, 'no-such-workspace') },
    });
    assert.ok(miss.result.isError, '解析失败应报错');
    const missText = miss.result.content[0].text;
    assert.ok(missText.includes('无法解析 workspaceId'), '报错应点明无法解析');
    assert.ok(missText.includes('workspace-map.json'), '报错应带缓存文件路径');
    assert.ok(missText.includes('desktop-storage.json'), '报错应带桥接文件路径');
    assert.equal(countOf('/api/session/create'), beforeCreate, '解析失败不得触上游建窗');
  } finally {
    await probe.close();
    await mock.stop();
  }
  void port;
});
