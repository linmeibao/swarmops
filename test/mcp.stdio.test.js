/**
 * 3.5b 测试①：MCP stdio 探针——spawn dist/mcp/server.js 跑
 * initialize → tools/list → sessionList → sessionLastReply/sessionTurnRange → sessionAnswerQuestion。
 * 零网络（sessionList 走本进程 mock DSH web）、零真实 DSH 运行时
 * （auth 指向临时假日志 SWARMOPS_HARNESS_LOG；审计写临时 SWARMOPS_AUDIT_DIR）。
 *
 * 追加 IT06/O04（投递结果不确定）四组合成边界：上游已接收但响应丢失 / 未知态不得伪报未投递 /
 * queue 延迟日志目录暂缺 / 两次合法投递的 requestId 各自新生成。详见文件末尾用例注释。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';

import { SERVER_JS, MOCK_TOKEN, MockDshServer, hostEnv, withCleanup, withMockProbe, writeDesktopStorage, writeSyntheticV4Log } from './helpers.mjs';

// 本文件的运行产物遵循调用方标准 TEMP/TMP 隔离；不改共享 helper。
const makeScratch = (label) => mkdtempSync(join(tmpdir(), `swarmops-${label}-`));
const firstTraceStart = performance.now();
const firstDiagnostic = (event, detail = {}) => {
  process.stderr.write(`[stdio-first] ${JSON.stringify({ elapsedMs: performance.now() - firstTraceStart, event, ...detail })}\n`);
};
import { readWorkspaceMap, writeWorkspaceMap } from '../dist/adapters/dsh/workspace.js';

import { McpProbe as StdioProbe } from './mcp-probe.mjs';
import { FirstStdioBudget, FIRST_HANDSHAKE_MS, FIRST_CASE_TOTAL_MS, spawnWithDiagnostic } from './stdio-handshake.mjs';

/** 默认请求 2s + close 最多 1s，为 IT06 的 10s 总预算留出收尾空间。 */
class McpProbe extends StdioProbe {
  constructor(env, nodeArgs = [], options = {}) {
    super(spawnWithDiagnostic(() => spawn(process.execPath, [...nodeArgs, SERVER_JS], { env, cwd: join(SERVER_JS, '..', '..', '..') }), options.diagnostic), options);
  }
}

for (const repoMode of ['ignored-repo', 'no-repo', 'unignored-repo', 'deep-unknown']) test(`SO-01/02/05 stdio medium preflight ${repoMode}: native evidence, dry-run priority and confirmed probe without opening a worker`, { timeout: 20_000 }, async () => {
  const scratch = makeScratch('preflight-medium');
  const projectRoot = join(scratch, 'project');
  const cwd = repoMode === 'deep-unknown' ? join(projectRoot, ...Array(66).fill('d')) : projectRoot;
  const harness = join(scratch, 'harness'), profile = join(harness, 'profiles', 'web');
  const mock = new MockDshServer();
  await withMockProbe(mock, async useProbe => {
    await mock.start(cwd, join(scratch, 'other'));
    mock.rpcOk = true;
    mkdirSync(cwd, { recursive: true });
    if (repoMode !== 'no-repo') mkdirSync(join(projectRoot, '.git'), { recursive: true });
    if (repoMode === 'ignored-repo' || repoMode === 'deep-unknown') writeFileSync(join(projectRoot, '.gitignore'), '.agents/\n', 'utf8');
    mkdirSync(join(harness, 'storages'), { recursive: true });
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'cordis.patch.yml'), '- insert: []\n', 'utf8');
    writeFileSync(join(harness, 'storages', 'workspace.json'), JSON.stringify({ unit: { name: 'workspace' }, tables: { workspaces: { unique: { path: cwd } } } }), 'utf8');
    const uuid = '11111111-aaaa-4bbb-8ccc-000000000001';
    const sessionId = `session-${uuid}`;
    const body = readFileSync(join(SERVER_JS, '..', '..', '..', 'skills', 'batch-dispatch-dsh', 'SKILL.md'), 'utf8');
    const { renderSkillContent } = await import('@deepseek-ai/dsh-skill');
    const wrapped = renderSkillContent({ name: 'batch-dispatch-dsh', content: body,
      resourceBase: { kind: 'directory', path: join(SERVER_JS, '..', '..', '..', 'skills', 'batch-dispatch-dsh') } });
    await writeSyntheticV4Log(join(harness, 'sessions', '--fixture--', sessionId), { uuid, cwd, events: [
      { type: 'tool/call', data: { callId: 'native-skill', name: 'skill', arguments: JSON.stringify({ name: 'batch-dispatch-dsh' }) } },
      { type: 'tool/result', data: { message: { toolCallId: 'native-skill', isError: false, content: [{ type: 'text', text: wrapped }] } } },
    ] });
    const env = { ...hostEnv(), DSH_HOME: harness, DSH_PROFILE: 'web', DSH_PROFILE_DIR: profile,
      SWARMOPS_HARNESS_HOME: harness, SWARMOPS_PROFILE_DIR: profile, SWARMOPS_SESSIONS_ROOT: join(harness, 'sessions'),
      SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'), SWARMOPS_AUDIT_DIR: join(scratch, 'audit'), SWARMOPS_DISABLE_REMOTE_EVENTS: '1' };
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    const probe = useProbe(() => new McpProbe(env, [], { firstHandshakeTimeoutMs: 4000 }));
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'repair-preflight', version: '1' } });
    probe.notify('notifications/initialized', {});
    const invoke = async extra => {
      const response = await probe.request('tools/call', { name: 'sessionFirstRunCheck', arguments: { cwd, sessionId, taskProfile: 'medium', ...extra } });
      assert.ok(!response.result.isError, response.result.content?.[0]?.text);
      return JSON.parse(response.result.content[0].text);
    };
    const dry = await invoke({ probeWorkspace: true, dry_run: true });
    assert.equal(dry.verdict.mayOpenWindow, false);
    assert.equal(dry.demoPlan, null, 'ordinary medium task must not generate a demo ceremony');
    assert.equal(dry.checks.find(c => c.id === 'watcher-launcher').state, 'static-ok', '开窗必配看守：medium 也必须是看守前置门');
    assert.equal(existsSync(join(cwd, '.agents')), false);
    const privacyBlocked = repoMode === 'unignored-repo' || repoMode === 'deep-unknown';
    assert.equal(dry.checks.find(c => c.id === 'repo-exposure').state, privacyBlocked ? 'unverifiable' : 'static-ok');
    if (repoMode === 'no-repo') assert.match(dry.checks.find(c => c.id === 'repo-exposure').detail, /不在 Git 仓库内/, 'the no-repo fixture must really be outside a Git worktree');
    if (repoMode === 'deep-unknown') assert.match(dry.checks.find(c => c.id === 'repo-exposure').detail, /上溯上限|无法读取/);
    if (privacyBlocked) {
      assert.equal(dry.verdict.mayOpenWindow, false, 'real unignored or unverified repositories must remain blocked');
      assert.equal(dry.workspaceProbe.executed, false, 'a dry plan must never count as a completed write');
      const blocked = await invoke({ probeWorkspace: true, workspaceProbeId: dry.workspaceProbe.id, confirm: true });
      assert.equal(blocked.workspaceProbe.executed, false, 'confirmation cannot bypass an unresolved privacy gate');
      assert.equal(blocked.verdict.mayOpenWindow, false);
      assert.equal(existsSync(join(cwd, '.agents')), false);
      assert.equal(mock.requests.filter(r => r === 'POST /api/session/create').length, 0);
      assert.equal(mock.requests.filter(r => r === 'POST /api/session/prompt').length, 0);
      return;
    }
    const id = dry.workspaceProbe.id;
    await invoke({ probeWorkspace: true, workspaceProbeId: id, confirm: true, dry_run: true });
    assert.equal(existsSync(join(cwd, '.agents')), false, 'explicit dry_run wins over confirm');
    const actual = await invoke({ probeWorkspace: true, workspaceProbeId: id, confirm: true });
    assert.equal(actual.workspaceProbe.executed, true);
    assert.equal(actual.verdict.mayOpenWindow, true, JSON.stringify(actual.checks));
    assert.equal(actual.verdict.requiresUserOverride, false);
    assert.equal(mock.requests.filter(r => r === 'POST /api/session/create').length, 0);
    assert.equal(mock.requests.filter(r => r === 'POST /api/session/prompt').length, 0);
  });
});

test('stdio 探针多连：initialize → tools/list(十二工具) → sessionList(mock) → sessionLastReply/sessionTurnRange(fixture) → sessionAnswerQuestion(D40 防呆)', { timeout: FIRST_CASE_TOTAL_MS }, async (t) => {
  // 10s 总预算从 setup 前起算；7.5s 工作窗口 + 2.5s close/stop/调度预留。
  // 4s 首握手是原失败 2s 的有限余量，不是已测得纯启动时间；其它 request 仍最多 2s。
  const budget = new FirstStdioBudget();
  const mock = new MockDshServer();
  await withMockProbe(mock, (useProbe) => budget.run(async () => {
    const scratch = makeScratch('mcp-stdio');
    const appData = join(scratch, 'appdata');
    const cwdA = join(scratch, 'projA');
    await mock.start(cwdA, join(scratch, 'projB'));
    budget.remainingMs(); // start 晚到不得在 deadline 后构造子进程。
    const env = {
      ...hostEnv(),
      APPDATA: appData,
      SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'),
      SWARMOPS_AUDIT_DIR: join(scratch, 'audit'),
    };
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    const probe = useProbe(() => {
      budget.remainingMs();
      return new McpProbe(env, [], { diagnostic: firstDiagnostic, firstHandshakeTimeoutMs: FIRST_HANDSHAKE_MS });
    });
    const request = (method, params) => budget.request(probe, method, params);
    // ① initialize：协议握手 + serverInfo
    const init = await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'swarmops-smoke', version: '0.0.0' },
    });
    assert.equal(init.result.serverInfo.name, 'swarmops');
    assert.ok(typeof init.result.serverInfo.version === 'string');
    probe.notify('notifications/initialized', {});

    // ② tools/list：流水线工具在位（sessionWatch 默认不暴露，见文件末尾的暴露边界测试）
    // 新增 sessionWorkspaceConsent 是**写类**工具（默认 dry_run），用于每工作区一次授权 + 探针回执；
    // 它不改变原有写门，只是把"用户每次替内部探针作答"收敛成一次。
    const tools = await request('tools/list', {});
    const names = tools.result.tools.map((t) => t.name);
    assert.deepEqual(
      [...names].sort(),
      ['sessionOpen', 'sessionCreate', 'sessionAnswerQuestion', 'sessionWorkspaceConsent', 'sessionFirstRunCheck', 'sessionDemoVerify', 'sessionLastReply', 'sessionList', 'sessionPrompt', 'sessionRename', 'sessionSelectModel', 'sessionSetPermission', 'sessionTurnRange'].sort(),
    );

    // ③ sessionList：走 mock HTTP（auth 建会话+RPC 信封），两条 mock 会话
    const list = await request('tools/call', { name: 'sessionList', arguments: {} });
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
    const lastReply = await request('tools/call', {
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
    const targeted = await request('tools/call', {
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
    const badPair = await request('tools/call', {
      name: 'sessionTurnRange',
      arguments: { sessionId: s5uuid, cwd: cwdA, seqFrom: 1 },
    });
    assert.ok(badPair.result.isError, '缺 seqTo 应报错');
    assert.ok(badPair.result.content[0].text.includes('seqFrom'));

    // ④ sessionAnswerQuestion（D40）：缺参数 invalid_args + 无挂起显性报错。
    //    mock 无 remote.mux（事件流连不上属预期），缓存必空 → error 出口必须自解释
    const badAnswers = await request('tools/call', {
      name: 'sessionAnswerQuestion',
      arguments: { sessionId: 'session-whatever' }, // 缺 answers
    });
    assert.ok(badAnswers.result.isError, '缺 answers 应报错');
    assert.ok(badAnswers.result.content[0].text.includes('answers'));

    const noPending = await request('tools/call', {
      name: 'sessionAnswerQuestion',
      arguments: { sessionId: 'session-whatever', answers: [{ id: 'q1', selected: ['A'] }] },
    });
    assert.ok(noPending.result.isError, '无挂起请求应报错（不许静默通过）');
    assert.ok(noPending.result.content[0].text.includes('没有挂起中的 ask_user_question'));

  }, { signal: t.signal }));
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
    ...hostEnv(),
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

  await withCleanup(async () => {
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
  }, [() => probe.close(), () => mock.stop()]);
  void port;
});

test('sessionOpen：一次调用把窗开到可用；预演不触上游写、真发按序执行四步并给出回读事实', async () => {
  const scratch = makeScratch('mcp-open');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  const port = await mock.start(cwdA, join(scratch, 'projB'));
  mock.rpcOk = true; // 写类 RPC 回成功信封（默认 404 是留给"异常路径"用例的）

  const env = {
    ...hostEnv(),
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

  await withCleanup(async () => {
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
  }, [() => probe.close(), () => mock.stop()]);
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
    const env = { ...hostEnv(), APPDATA: join(scratch, 'appdata'), SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'), SWARMOPS_AUDIT_DIR: auditDir };
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    writeWorkspaceMap(join(env.APPDATA, 'dsh-desktop', 'harness'), { byCwd: { [cwd.toLowerCase()]: 'workspace-test' } });
    const probe = new McpProbe(env);
    await withCleanup(async () => {
      await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'sentinel-test', version: '0' } });
      probe.notify('notifications/initialized', {});
      const result = await probe.request('tools/call', { name: 'sessionOpen', arguments: { cwd, title: 'sentinel-test', provider: 'modelreply', model: 'm', reasoningEffort: 'max', confirm: true } });
      const text = result.result.content[0].text;
      const payload = JSON.parse(text);
      assert.equal(payload.failedStep, failedStep);
      assert.equal(payload.allStepsCompleted, false);
      assert.deepEqual(payload.completedSteps, ['create', ...(failedStep === 'rename' ? [] : ['rename']), ...(failedStep === 'setPermission' ? ['selectModel'] : [])]);
      assert.equal(payload.sessionId, 'session-99999999-aaaa-4bbb-8ccc-000000000009', '保留同一已建 sessionId');
      assert.equal(payload.permissionCheck, null, '未执行/抛错的权限步骤不得伪造检查结果');
      assert.equal(payload.modelSelection, null, '回读缺失不得以请求模型填充');
      const writePaths = ['/api/session/rename', '/api/session/selectModel', '/api/commands/execute'];
      for (const path of writePaths.slice(writePaths.indexOf(failedPath) + 1)) {
        assert.ok(!mock.requests.includes(`POST ${path}`), '失败后不得调用后续写步骤');
      }
      assert.ok(!text.includes(sentinel));
      const auditText = readdirSync(auditDir, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => readdirSync(join(auditDir, e.name)).map((n) => readFileSync(join(auditDir, e.name, n), 'utf8'))).join('\n');
      assert.ok(!auditText.includes(sentinel), '审计不得含哨兵');
    }, [() => probe.close(), () => mock.stop()]);
  }
});

test('workspace 解析三态：缓存命中 / GUI 桥接命中并自动落缓存 / 两路皆空显式报错', async () => {
  const scratch = makeScratch('mcp-workspace-resolve');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  const port = await mock.start(cwdA, join(scratch, 'projB'));
  mock.rpcOk = true; // 写类 RPC 回成功信封（解析成功后的建窗四步要真跑）
  const originalHandle = mock.handle.bind(mock);
  mock.handle = (req, res) => {
    if (req.method === 'POST' && req.url === '/api/session/create') {
      req.once('end', () => {
        const id = 'session-99999999-aaaa-4bbb-8ccc-000000000009';
        mock.items = [...mock.items.filter((item) => item.sessionId !== id), { sessionId: id, cwd: cwdA }];
      });
    }
    originalHandle(req, res);
  };
  const appData = join(scratch, 'appdata');
  const harnessHome = join(appData, 'dsh-desktop', 'harness');
  const profileDir = join(harnessHome, 'profiles', 'web');
  const env = {
    ...hostEnv(),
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

  await withCleanup(async () => {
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
    // 建窗后实际回读同一sessionId的cwd匹配，才晋升桥接映射。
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
    assert.ok(missText.includes('storages'), 'D48：报错应带第三来源（后端存储）路径');
    assert.equal(countOf('/api/session/create'), beforeCreate, '解析失败不得触上游建窗');
  }, [() => probe.close(), () => mock.stop()]);
  void port;
});

test('D48: 后端权威存储命中——source=store、真发带该 UUID、不落缓存', { timeout: 30_000 }, async () => {
  const scratch = makeScratch('d48-store-source');
  const mock = new MockDshServer();
  await withMockProbe(mock, async (useProbe) => {
    const cwd = join(scratch, 'swarmops_demo');
    await mock.start(cwd, join(scratch, 'other'));
    mock.rpcOk = true;
    const env = deliveryEnv(scratch);
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    // 只给后端存储，缓存与 GUI 排序表都不给：这正是 D48 实测的失败现场（新工作区）
    const storeFile = join(env.SWARMOPS_HARNESS_HOME, 'storages', 'workspace.json');
    mkdirSync(join(env.SWARMOPS_HARNESS_HOME, 'storages'), { recursive: true });
    const uuid = '2c0cf04c-6774-41b6-95a8-2e7e523a2513';
    writeFileSync(storeFile, JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, workspaceIds: [uuid], archivedSessionIds: [], pinnedSessionIds: [] },
      tables: { workspaces: { [uuid]: { path: cwd, title: 'swarmops_demo', sessionIds: [], createdAt: '2026-10-24T17:25:01.316Z', updatedAt: '2026-10-24T18:04:09.393Z' } } },
    }), 'utf8');
    const storeBefore = readFileSync(storeFile, 'utf8');
    const received = [];
    const original = mock.handle.bind(mock);
    mock.handle = (req, res) => {
      if (req.method === 'POST' && req.url === '/api/session/create') {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.once('end', () => { received.push(JSON.parse(raw)); });
      }
      original(req, res);
    };
    await p2Probe(useProbe, env, async (probe) => {
      const dry = await probe.request('tools/call', { name: 'sessionCreate', arguments: { cwd } });
      assert.ok(!dry.result.isError, `后端存储命中预演不应报错：${dry.result.content?.[0]?.text?.slice(0, 300)}`);
      const dryPayload = JSON.parse(dry.result.content[0].text);
      assert.deepEqual(dryPayload.wouldExecute.workspaceResolution, { cwd, workspaceId: uuid, source: 'store' });
      assert.equal(received.length, 0, '预演不得触上游');
      const real = await probe.request('tools/call', { name: 'sessionCreate', arguments: { cwd, confirm: true } });
      assert.ok(!real.result.isError, `后端存储命中真发不应报错：${real.result.content?.[0]?.text?.slice(0, 300)}`);
      assert.equal(received.length, 1);
      assert.equal(received[0].payload.args.request.workspaceId, uuid, '真发必须带后端存储解析出的 UUID');
      // 后端存储是权威直接映射：不需要像桥接那样"回读匹配后晋升缓存"
      assert.equal(existsSync(join(env.SWARMOPS_HARNESS_HOME, 'workspace-map.json')), false, 'store 命中不写缓存');
      assert.equal(readFileSync(storeFile, 'utf8'), storeBefore, '后端存储只读，绝不被改写');
    });
  });
});

test('IT01/C03: sessionOpen 只聚合原始权限检查和实际模型，不裁决可用性', async () => {
  const scratch = makeScratch('mcp-open-integrity');
  const cwd = join(scratch, 'project');
  const mock = new MockDshServer();
  await withMockProbe(mock, async (useProbe) => {
    await mock.start(cwd, join(scratch, 'other'));
    mock.rpcOk = true;
    const sessionId = 'session-99999999-aaaa-4bbb-8ccc-000000000009';
    const route = { provider: 'modelreply', model: 'requested-model', reasoningEffort: 'max' };
    const actualModel = { lastUsed: null, next: route };
    const snapshot = (permission, modelSelection = actualModel, actualCwd = cwd) => ({
      sessionId, cwd: actualCwd,
      projections: { values: { title: 'actual-title', permissions: { currentValue: permission }, modelSelection } },
    });
    let snapshots = [];
    let listCalls = 0;
    const originalHandle = mock.handle.bind(mock);
    mock.handle = (req, res) => {
      if (req.method !== 'POST' || req.url !== '/api/session/list') return originalHandle(req, res);
      req.resume();
      const item = snapshots[listCalls++];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'server-response', result: item === 'error'
        ? { ok: false, error: { code: 'MOCK_LIST_FAILURE', message: 'SENTINEL_LIST_SECRET' } }
        : { ok: true, value: { items: item === null ? [] : [item] } } }));
    };
    const harnessHome = join(scratch, 'harness');
    const env = {
      ...hostEnv(), APPDATA: join(scratch, 'appdata'),
      SWARMOPS_HARNESS_HOME: harnessHome, SWARMOPS_PROFILE_DIR: join(scratch, 'profile'),
      SWARMOPS_SESSIONS_ROOT: join(scratch, 'sessions'), SWARMOPS_DISABLE_REMOTE_EVENTS: '1',
      SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'), SWARMOPS_AUDIT_DIR: join(scratch, 'audit'),
    };
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    writeWorkspaceMap(harnessHome, { byCwd: { [cwd.toLowerCase()]: 'ws-integrity' } });
    const probe = useProbe(() => new McpProbe(env));
    const cases = [
      ['normal', snapshot('danger-full-access'), snapshot('danger-full-access')],
      ['permission mismatch', snapshot('read-only'), snapshot('read-only')],
      ['permission unknown', snapshot('unknown'), snapshot('unknown')],
      ['model unchanged', snapshot('danger-full-access'), snapshot('danger-full-access', { lastUsed: route, next: { model: 'old-model' } })],
      ['model null', snapshot('danger-full-access'), snapshot('danger-full-access', null)],
      ['model empty', snapshot('danger-full-access'), snapshot('danger-full-access', {})],
      ['projection absent', { sessionId, cwd }, { sessionId, cwd }],
      ['session absent', null, null],
      ['cwd mismatch', snapshot('danger-full-access'), snapshot('danger-full-access', actualModel, join(scratch, 'wrong'))],
      ['separate readbacks', snapshot('read-only'), snapshot('danger-full-access')],
      ['final lookup missing', snapshot('danger-full-access'), null],
      ['final lookup throws', snapshot('danger-full-access'), 'error'],
    ];
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'integrity-open', version: '0' } });
    probe.notify('notifications/initialized', {});
    for (const [label, first, final] of cases) {
      snapshots = [first, final];
      listCalls = 0;
      const before = mock.requests.length;
      const args = { cwd, title: 'requested-title', ...route, confirm: true };
      const response = await probe.request('tools/call', { name: 'sessionOpen', arguments: args });
      assert.equal(response.result.isError, false, label);
      const payload = JSON.parse(response.result.content[0].text);
      assert.equal(payload.executed, true, label);
      assert.equal(payload.allStepsCompleted, true, `${label}: 调用未抛错，不代表已验证可用`);
      assert.equal(payload.failedStep, null, label);
      assert.equal(payload.failure, null, label);
      assert.deepEqual(payload.completedSteps, ['create', 'rename', 'selectModel', 'setPermission'], label);
      assert.equal(payload.sessionId, sessionId, label);
      const currentValue = first?.projections?.values?.permissions?.currentValue;
      // undefined 与 standalone sessionSetPermission 一样经 JSON 序列化省略，禁止补请求值。
      const permissionCheck = { sessionId, preset: 'danger-full-access', verified: currentValue === 'danger-full-access' };
      if (currentValue !== undefined) permissionCheck.currentValue = currentValue;
      assert.deepEqual(payload.permissionCheck, permissionCheck, label);
      const info = final === 'error' ? null : final;
      assert.equal(payload.cwd, info?.cwd ?? null, label);
      assert.equal(payload.title, info?.projections?.values?.title ?? null, label);
      assert.equal(payload.permission, info?.projections?.values?.permissions?.currentValue ?? null, label);
      assert.deepEqual(payload.modelSelection, info?.projections?.values?.modelSelection ?? null, label);
      assert.deepEqual(payload.requested, { cwd, title: 'requested-title', ...route }, label);
      assert.equal(listCalls, 2, `${label}: 不为聚合增添读取或写重试`);
      assert.deepEqual(mock.requests.slice(before).filter((request) => request.startsWith('POST ')), [
        'POST /api/session/create', 'POST /api/session/rename',
        'POST /api/session/selectModel', 'POST /api/commands/execute',
      ], `${label}: 写序列保持不变`);
      assert.ok(!response.result.content[0].text.includes('SENTINEL_LIST_SECRET'));
    }
  });
});

test('IT03/C04: 合成 waterfall 多题完整性——非法零提交、原 pending 随后合法恰好提交一次', async () => {
  const { createHash } = await import('node:crypto');
  const scratch = makeScratch('mcp-answer-integrity');
  const mock = new MockDshServer();
  await mock.start(join(scratch, 'project'), join(scratch, 'other'));
  const questions = [
    { id: 'single', question: '单选？', options: [{ label: 'A（原文）' }, { label: 'B' }], multiSelect: false },
    { id: 'multi', question: '多选？', options: [{ label: 'X' }, { label: 'Y' }], multiSelect: true },
    { id: 'default', question: '缺省单选？', options: [{ label: 'D' }, { label: 'E' }] },
  ];
  const valid = () => [
    { id: 'single', selected: ['A（原文）'] }, { id: 'multi', selected: ['X', 'Y'] }, { id: 'default', selected: ['D'] },
  ];
  const cases = [
    ['missing question', valid().slice(0, 2)],
    ['duplicate ID', [valid()[0], valid()[1], valid()[1]]],
    ['extra duplicate ID', [...valid(), valid()[0]]],
    ['unknown ID', [valid()[0], valid()[1], { id: 'unknown', selected: ['D'] }]],
    ['extra unknown ID', [...valid(), { id: 'unknown', selected: ['D'] }]],
    ['wrong label', [{ id: 'single', selected: ['A'] }, ...valid().slice(1)]],
    ['label from another question', [{ id: 'single', selected: ['X'] }, ...valid().slice(1)]],
    ['single multiple labels', [{ id: 'single', selected: ['A（原文）', 'B'] }, ...valid().slice(1)]],
    ['default multiple labels', [...valid().slice(0, 2), { id: 'default', selected: ['D', 'E'] }]],
    ['duplicate multi label', [valid()[0], { id: 'multi', selected: ['X', 'X'] }, valid()[2]]],
    ['empty batch', []], ['null batch', null], ['object batch', {}],
    ['null item', [null, ...valid().slice(1)]], ['array item', [[], ...valid().slice(1)]],
    ['missing selected', [{ id: 'single' }, ...valid().slice(1)]],
    ['selected scalar', [{ id: 'single', selected: 'B' }, ...valid().slice(1)]],
    ['non-string selected', [{ id: 'single', selected: [1] }, ...valid().slice(1)]],
    ['empty label', [{ id: 'single', selected: [''] }, ...valid().slice(1)]],
    ['empty ID', [{ id: '', selected: ['B'] }, ...valid().slice(1)]],
    ['custom not supported', [{ id: 'single', selected: ['B'], custom: 'must not silently drop' }, ...valid().slice(1)]],
    ['unexpected field', [{ ...valid()[0], extra: true }, ...valid().slice(1)]],
    ['valid reversed order', undefined, valid().reverse()],
    ['valid explicit skip', undefined, [{ id: 'single', selected: [] }, ...valid().slice(1)]],
    ['valid all skipped', undefined, valid().map((item) => ({ ...item, selected: [] }))],
    ['valid two questions', undefined, valid().slice(0, 2), questions.slice(0, 2)],
    ['valid single question', undefined, [valid()[0]], [questions[0]]],
  ];
  const submissions = [];
  const originalHandle = mock.handle.bind(mock);
  mock.handle = (req, res) => {
    if (req.method !== 'POST' || req.url !== '/api/$events/result') return originalHandle(req, res);
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      submissions.push(JSON.parse(raw));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'server-response', result: { ok: true } }));
    });
  };
  const sockets = [];
  const ready = {};
  ready.promise = new Promise((resolve, reject) => { ready.resolve = resolve; ready.reject = reject; });
  const frame = (opcode, payload) => {
    const bytes = Buffer.from(payload);
    const header = bytes.length < 126 ? Buffer.from([0x80 | opcode, bytes.length]) : Buffer.alloc(4);
    if (bytes.length >= 126) { header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(bytes.length, 2); }
    return Buffer.concat([header, bytes]);
  };
  mock.server.on('upgrade', (req, socket) => {
    sockets.push(socket);
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buffer = Buffer.alloc(0);
    socket.on('error', (error) => ready.reject(error));
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      // 仅解析本夹具的短客户端 open/pong 帧；保留半帧，不依赖 TCP 分包方式。
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        let length = buffer[1] & 0x7f;
        let offset = 2;
        if (length === 126) { if (buffer.length < 4) break; length = buffer.readUInt16BE(2); offset = 4; }
        if (length === 127) { ready.reject(new Error('unexpected large fixture frame')); return; }
        if (buffer.length < offset + (masked ? 4 : 0) + length) break;
        const mask = masked ? buffer.subarray(offset, offset + 4) : null;
        offset += masked ? 4 : 0;
        const payload = Buffer.from(buffer.subarray(offset, offset + length));
        buffer = buffer.subarray(offset + length);
        if (mask !== null) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        if (opcode === 10 && payload.toString() === 'cache-barrier') { ready.resolve(); continue; }
        if (opcode !== 1) continue;
        const message = JSON.parse(payload.toString());
        if (message.type !== 'open') continue;
        assert.equal(message.endpoint, '$events');
        socket.write(frame(1, JSON.stringify({ type: 'item', value: { type: 'ready', clientId: 'synthetic-client' } })));
        cases.forEach((entry, index) => socket.write(frame(1, JSON.stringify({ type: 'item', value: {
          type: 'waterfall', event: 'user-questions/request', eventId: `synthetic-event-${index}`,
          agentId: `session-synthetic-${index}`, request: { questions: entry[3] ?? questions },
        } }))));
        // pong 证明前面的 waterfall 均已被客户端处理；绝不靠错误写请求探 pending。
        socket.write(frame(9, 'cache-barrier'));
      }
    });
  });
  const env = {
    ...hostEnv(), APPDATA: join(scratch, 'appdata'),
    SWARMOPS_HARNESS_HOME: join(scratch, 'harness'), SWARMOPS_PROFILE_DIR: join(scratch, 'profile'),
    SWARMOPS_SESSIONS_ROOT: join(scratch, 'sessions'), SWARMOPS_DISABLE_REMOTE_EVENTS: '0',
    SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'), SWARMOPS_AUDIT_DIR: join(scratch, 'audit'),
  };
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
  const probe = new McpProbe(env);
  let barrierTimeout;
  await withCleanup(async () => {
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'integrity-answer', version: '0' } });
    probe.notify('notifications/initialized', {});
    await Promise.race([ready.promise, new Promise((_, reject) => { barrierTimeout = setTimeout(() => reject(new Error('synthetic waterfall barrier timeout')), 8000); })]);
    clearTimeout(barrierTimeout);
    for (const [index, [label, bad, good = valid()]] of cases.entries()) {
      const sessionId = `session-synthetic-${index}`;
      const call = (answers) => probe.request('tools/call', { name: 'sessionAnswerQuestion', arguments: { sessionId, answers } });
      const before = submissions.length;
      if (bad !== undefined) {
        const rejected = await call(bad);
        assert.equal(rejected.result.isError, true, label);
        const rejectedBody = JSON.parse(rejected.result.content[0].text);
        assert.equal(typeof rejectedBody.error, 'string', label);
        assert.ok(rejectedBody.error.trim().length > 0, label);
        assert.equal(submissions.length, before, `${label}: 非法答案必须零上游提交`);
      }
      const accepted = await call(good);
      assert.equal(accepted.result.isError, false, `${label}: 原 pending 必须仍可答复`);
      const result = JSON.parse(accepted.result.content[0].text);
      assert.equal(result.answered, true, label);
      assert.equal(result.eventId, `synthetic-event-${index}`, label);
      assert.deepEqual(result.answers, good, label);
      assert.equal(submissions.length, before + 1, `${label}: 合法答案恰好提交一次`);
      assert.equal(submissions.at(-1).method, '$events/result', label);
      assert.deepEqual(submissions.at(-1).payload.args, {
        clientId: 'synthetic-client', eventId: `synthetic-event-${index}`,
        outcome: { kind: 'result', value: { answers: good } },
      }, label);
      const replay = await call(good);
      assert.equal(replay.result.isError, true, `${label}: 成功后 pending 已消费`);
      assert.equal(submissions.length, before + 1, `${label}: 重复调用不得再次提交`);
    }
  }, [
    () => clearTimeout(barrierTimeout),
    () => probe.close(),
    () => withCleanup(async () => {}, sockets.map((socket) => () => socket.destroy())),
    () => mock.stop(),
  ]);
});

/* ============================================================================
 * IT06（O04 投递结果不确定）—— 合成边界用例
 *
 * 方案原文（.agents/session/SwarmOps-整体审查与持续QA改造方案-2026-10-19.md O04 行 / IT06）：
 * sessions.ts:194-203 每次新 requestId；响应丢失可能已接收；sessionDir 也可能暂未生成。
 * 验证办法：mock「接收后断连」、queue 延迟、目录暂缺；必须保留已知/未知并先核现场，
 * 不重发原开工令；以后按需增加 requestId 可追踪事实。
 *
 * 本组用例验证投递关联与保守结果合同；显式错误信封也不等于无副作用。
 * 每条用例自带 { timeout: 10_000 }，无固定 sleep：只用响应/条件推进，全部 handle 经 withCleanup 收尾，业务错误优先。
 * ========================================================================== */

/**
 * IT06 夹具：接管 /api/session/prompt 的上游行为，其余请求回落既有 MockDshServer.handle。
 * onBody(parsed, req, res) 决定「已接收之后如何回应」——本文件用它模拟「接收后断连（响应丢失）」。
 * 返回按到达顺序累计的请求体（上游视角的写次数与幂等键，断言的数据源）。
 */
function interceptPrompt(mock, onBody) {
  const original = mock.handle.bind(mock);
  const bodies = [];
  mock.handle = (req, res) => {
    if (req.method === 'POST' && req.url === '/api/session/prompt') {
      mock.requests.push(`${req.method} ${req.url}`);
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        const parsed = JSON.parse(raw);
        bodies.push(parsed);
        onBody(parsed, req, res);
      });
      return;
    }
    original(req, res);
  };
  return bodies;
}

/** 读本轮审计：entries（逐条 JSON）+ raw（全文，供"是否泄露/是否回显"类检查） */
function readAudit(auditDir) {
  if (!existsSync(auditDir)) return { entries: [], raw: '' };
  const files = readdirSync(auditDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((group) => readdirSync(join(auditDir, group.name))
      .filter((name) => name.startsWith('audit-'))
      .map((name) => join(auditDir, group.name, name)));
  const raw = files.map((file) => readFileSync(file, 'utf8')).join('\n');
  return { entries: raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)), raw };
}

/** IT06 统一注入环境：全部指向临时目录，远端事件流关掉（本组用例不涉及挂起卡片） */
function deliveryEnv(scratch) {
  return {
    ...hostEnv(),
    APPDATA: join(scratch, 'appdata'),
    SWARMOPS_HARNESS_HOME: join(scratch, 'harness'),
    SWARMOPS_PROFILE_DIR: join(scratch, 'profile'),
    SWARMOPS_SESSIONS_ROOT: join(scratch, 'sessions'),
    SWARMOPS_DISABLE_REMOTE_EVENTS: '1',
    SWARMOPS_HARNESS_LOG: join(scratch, 'harness.log'),
    SWARMOPS_AUDIT_DIR: join(scratch, 'audit'),
  };
}

test('IT06/O04-a: 上游已接收但响应丢失 → 明确失败（非成功）、上游写次数=1、文案脱敏', { timeout: 10_000 }, async () => {
  const scratch = makeScratch('it06-lost-response');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  await mock.start(cwdA, join(scratch, 'projB'));
  const env = deliveryEnv(scratch);
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
  const sentinel = 'IT06_LOST_SENTINEL_X1';
  const sessionId = 'session-11111111-aaaa-4bbb-8ccc-000000000001';
  // 上游「已接收但响应丢失」：读完整请求体（= 已接收）后直接断连，一个字节都不回
  const received = interceptPrompt(mock, (parsed, req, res) => { res.destroy(); });
  const probe = new McpProbe(env);
  await withCleanup(async () => {
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'it06-lost', version: '0' } });
    probe.notify('notifications/initialized', {});
    const response = await probe.request('tools/call', {
      name: 'sessionPrompt',
      arguments: { sessionId, content: `${sentinel} 开工令正文`, confirm: true },
    });
    // 前提：上游确实收到过一次完整写请求（否则本用例根本没测到"已接收"）
    assert.equal(received.length, 1, '本用例前提：上游已完整接收该写请求');
    const text = response.result.content[0].text;

    // ① 结果必须是明确的失败/未知态：isError=true，且不带任何"已投递"的成功事实
    assert.equal(response.result.isError, true, '响应丢失必须落成 isError=true，不得当成功返回');
    const payload = JSON.parse(text);
    assert.deepEqual(payload, {
      error: 'MCP 工具执行失败；异常详情已脱敏。',
      requestId: received[0].payload.args.request.requestId,
      deliveryState: 'unknown',
      watcherTask: null,
      watcherTaskStatus: 'not-accepted',
    });
    assert.equal(payload.executed, undefined, '不得给出 executed 成功事实');
    assert.ok(!('sessionDir' in payload), '失败结果不得带 sessionDir（带路径会被读成"已投递"）');
    assert.ok(!('value' in payload));

    // ② 不自动重发原开工令：await 链路内只发生一次 session/prompt 写
    assert.equal(
      mock.requests.filter((request) => request === 'POST /api/session/prompt').length,
      1,
      '不得自动重发第二次 session/prompt（重发会把未知态变成重复开工）',
    );

    // ③ 文案可判定且不泄露：正文哨兵与底层连接错误细节都不得出现在工具结果里
    assert.ok(!text.includes(sentinel), '工具结果不得回显正文哨兵');
    assert.ok(
      !/ECONNRESET|fetch failed|RPC 请求未完成|127\.0\.0\.1|session\/prompt/.test(text),
      '底层连接错误/上游方法名不得浮出工具结果',
    );

    // ④ 审计：恰好一条，结果态可判（error），error 字段不带上游异常正文
    const audit = readAudit(env.SWARMOPS_AUDIT_DIR);
    const entries = audit.entries.filter((entry) => entry.tool === 'sessionPrompt');
    assert.equal(entries.length, 1, '异常投递必须恰好一条审计（不重复记账）');
    assert.equal(entries[0].outcome, 'error');
    assert.equal(entries[0].ok, false);
    assert.equal(entries[0].requestId, payload.requestId);
    assert.equal(entries[0].deliveryState, payload.deliveryState);
    assert.equal(entries[0].error, 'MCP 工具执行失败；异常详情已脱敏。', '审计 error 字段不得携带上游异常正文');
    // 说明：paramsDigest.content 按设计保留正文预览（审计用于核现场），不是异常泄露；
    // 恰恰是这条摘要让"未知态"仍可人工核对到底哪份开工令可能已落地。
    assert.ok(String(entries[0].paramsDigest.content).startsWith(sentinel), 'audit 保留正文预览（核现场用）');
  }, [() => probe.close(), () => mock.stop()]);
});

test('IT06/O04-b: 未知态不得伪报"未投递"，本地 requestId 贯穿结果与审计', { timeout: 10_000 }, async () => {
  const scratch = makeScratch('it06-unknown-state');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  await mock.start(cwdA, join(scratch, 'projB'));
  const env = deliveryEnv(scratch);
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
  const sentinel = 'IT06_UNKNOWN_SENTINEL_Y2';
  const sessionId = 'session-11111111-aaaa-4bbb-8ccc-000000000001';
  const content = `${sentinel} 开工令正文`;
  const received = interceptPrompt(mock, (parsed, req, res) => { res.destroy(); });
  const probe = new McpProbe(env);
  await withCleanup(async () => {
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'it06-unknown', version: '0' } });
    probe.notify('notifications/initialized', {});
    const response = await probe.request('tools/call', {
      name: 'sessionPrompt',
      arguments: { sessionId, content, mode: 'queue', confirm: true },
    });
    const text = response.result.content[0].text;
    const payload = JSON.parse(text);
    assert.equal(received.length, 1, '本用例前提：上游已完整接收该写请求');
    const upstreamRequest = received[0].payload.args.request;
    assert.match(
      String(upstreamRequest.requestId),
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      '上游确实收到了 uuid4 幂等键（现状：每次新生成）',
    );

    // ① 不得把"未知"说成"未投递"，也不得报成功
    assert.equal(payload.executed, undefined);
    assert.ok(!payload.value);
    assert.ok(!/(未投递|未发送|未执行|没有投递|not delivered)/i.test(text), '未知态不得伪报为"未投递"');

    // ② 可核现场的事实必须保留：sessionId / mode / 正文预览 / 目标 cwd / 时间 / 结果态
    const audit = readAudit(env.SWARMOPS_AUDIT_DIR);
    const entry = audit.entries.find((item) => item.tool === 'sessionPrompt');
    assert.ok(entry !== undefined, '必须留下一条 sessionPrompt 审计');
    assert.equal(entry.outcome, 'error');
    assert.equal(entry.paramsDigest.sessionId, sessionId);
    assert.equal(entry.paramsDigest.mode, 'queue');
    assert.ok(String(entry.paramsDigest.content).startsWith(sentinel), '正文预览可核对"这一单"是哪份开工令');
    assert.equal(entry.targetCwd, cwdA, '审计保留目标 cwd（先核现场再决定是否重投）');
    assert.equal(typeof entry.ts, 'string');

    // ③ 本地业务 requestId 不是 RPC 信封 rpcId，结果与审计必须一致。
    assert.equal(response.result.isError, true);
    assert.equal(payload.requestId, upstreamRequest.requestId);
    assert.equal(payload.deliveryState, 'unknown');
    assert.equal(entry.requestId, payload.requestId);
    assert.equal(entry.deliveryState, payload.deliveryState);
    assert.notEqual(payload.requestId, received[0].rpcId);
  }, [() => probe.close(), () => mock.stop()]);
});

test('IT06/O04-c: queue 延迟——日志目录暂缺时 sessionDir 为 null（不伪造路径），目录到位后可定位回取', { timeout: 10_000 }, async () => {
  const scratch = makeScratch('it06-queue-delay');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  await mock.start(cwdA, join(scratch, 'projB'));
  mock.rpcOk = true; // 上游立即回 ok：queue 语义=受理即返回，日志未必已落盘
  const env = deliveryEnv(scratch);
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
  const uuid = '11111111-aaaa-4bbb-8ccc-000000000001';
  const sessionId = `session-${uuid}`;
  const sessionsRoot = env.SWARMOPS_SESSIONS_ROOT; // 刻意不创建：模拟"投递已受理但日志目录尚未生成"
  const probe = new McpProbe(env);
  await withCleanup(async () => {
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'it06-delay', version: '0' } });
    probe.notify('notifications/initialized', {});

    const delivered = await probe.request('tools/call', {
      name: 'sessionPrompt',
      arguments: { sessionId, content: 'queue 延迟投递正文', confirm: true },
    });
    assert.ok(!delivered.result.isError, `受理成功不应报错：${delivered.result.content?.[0]?.text?.slice(0, 200)}`);
    const payload = JSON.parse(delivered.result.content[0].text);
    assert.equal(payload.executed, true, '上游已回 ok ⇒ 投递已受理');
    assert.equal(payload.deliveryState, 'accepted');
    assert.match(payload.requestId, /^[0-9a-f-]{36}$/i);
    const deliveryEntry = readAudit(env.SWARMOPS_AUDIT_DIR).entries.find((entry) => entry.tool === 'sessionPrompt');
    assert.equal(deliveryEntry.requestId, payload.requestId);
    assert.equal(deliveryEntry.deliveryState, payload.deliveryState);
    assert.equal(payload.mode, 'queue');
    // 关键：目录暂缺时如实给 null，绝不伪造路径（伪造路径会把"未知"变成假事实）
    assert.equal(payload.sessionDir, null, '日志目录暂缺时必须为 null，不得伪造路径');
    assert.ok(!String(payload.sessionDir ?? '').includes('session-'), '不得拼一个看似可用的假目录');

    // 目录到位后（模拟 DSH 稍后落盘）：按 sessionId 自动定位即可回取，无需调用方手工拼路径
    const laterDir = join(sessionsRoot, '--ws--', `session-${uuid}`);
    await writeSyntheticV4Log(laterDir, {
      uuid,
      cwd: cwdA,
      events: [
        { type: 'turn/start', data: {} },
        { type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '目录到位后的首轮正文' }] } } },
        { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
      ],
    });
    const lastReply = await probe.request('tools/call', {
      name: 'sessionLastReply',
      arguments: { sessionId, cwd: cwdA }, // 不传 sessionDir：靠 locateSessionDir 自动定位
    });
    assert.ok(!lastReply.result.isError, `目录到位后应能定位：${lastReply.result.content?.[0]?.text?.slice(0, 200)}`);
    const reply = JSON.parse(lastReply.result.content[0].text);
    assert.equal(reply.sessionDir, laterDir, '目录出现后应定位到真实目录（与投递时 null 不矛盾）');
    assert.equal(reply.bodies.count, 1);
    assert.equal(reply.bodies.items[0].text, '目录到位后的首轮正文');
    assert.equal(reply.lastTurnEnd.kind, 'completed');

    const range = await probe.request('tools/call', {
      name: 'sessionTurnRange',
      arguments: { sessionId, cwd: cwdA, seqFrom: 0, seqTo: 2 },
    });
    assert.ok(!range.result.isError, `定向回取不应报错：${range.result.content?.[0]?.text?.slice(0, 200)}`);
    const targeted = JSON.parse(range.result.content[0].text);
    assert.equal(targeted.bodies.count, 1);
    assert.deepEqual(targeted.targeted, { seqFrom: 0, seqTo: 2 });
    assert.equal(targeted.lastTurnEnd.kind, 'completed');
  }, [() => probe.close(), () => mock.stop()]);
});

test('IT06/O04-d: 两次合法投递各自新生成 requestId（幂等键不因重复调用复用）', { timeout: 10_000 }, async () => {
  const scratch = makeScratch('it06-request-id');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  await mock.start(cwdA, join(scratch, 'projB'));
  const env = deliveryEnv(scratch);
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
  const sessionId = 'session-11111111-aaaa-4bbb-8ccc-000000000001';
  const content = '同一份开工令';
  const received = interceptPrompt(mock, (parsed, req, res) => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ type: 'server-response', rpcId: parsed.rpcId, result: { ok: true, value: {} } }));
  });
  const probe = new McpProbe(env);
  await withCleanup(async () => {
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'it06-request-id', version: '0' } });
    probe.notify('notifications/initialized', {});
    const call = () => probe.request('tools/call', {
      name: 'sessionPrompt',
      arguments: { sessionId, content, confirm: true },
    });
    const responses = [await call(), await call()];
    for (const [index, response] of responses.entries()) {
      assert.ok(!response.result.isError, `第 ${index + 1} 次合法投递不应报错`);
      const payload = JSON.parse(response.result.content[0].text);
      assert.equal(payload.executed, true);
      assert.equal(payload.mode, 'queue');
      assert.equal(payload.deliveryState, 'accepted');
      assert.equal(payload.requestId, received[index].payload.args.request.requestId);
      const entry = readAudit(env.SWARMOPS_AUDIT_DIR).entries.filter((item) => item.tool === 'sessionPrompt')[index];
      assert.equal(entry.requestId, payload.requestId);
      assert.equal(entry.deliveryState, payload.deliveryState);
    }
    assert.equal(received.length, 2, '两次调用恰好两次上游写（无额外重发）');

    const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const requestIds = received.map((body) => String(body.payload.args.request.requestId));
    assert.ok(requestIds.every((id) => uuidV4.test(id)), `每次都必须是新 uuid4：${requestIds.join(', ')}`);
    assert.notEqual(requestIds[0], requestIds[1], '重复调用不得复用同一 requestId（复用会被上游幂等吞掉第二次投递）');
    assert.notEqual(received[0].rpcId, received[1].rpcId, 'RPC 信封 rpcId 亦每次新生成（别把 rpcId 当 requestId 的证据）');

    // 除幂等键外请求体逐字段一致（合法重发/重投的前提：content/mode/sessionId 不变）
    const withoutKey = (body) => {
      const { requestId, ...rest } = body.payload.args.request;
      void requestId;
      return rest;
    };
    assert.deepEqual(withoutKey(received[0]), withoutKey(received[1]));
    assert.deepEqual(received[0].payload.args.request.content, [{ type: 'text', text: content }]);
    assert.equal(received[0].payload.args.request.mode, 'queue');
    assert.equal(received[0].payload.args.request.sessionId, sessionId);
  }, [() => probe.close(), () => mock.stop()]);
});

// 显式拒绝信封对照：没有可信错误码合同时仍 unknown，不猜测无副作用。
for (const scenario of ['explicit-error', 'bad-json', 'body-read', 'http-error', '401-success', '401-bounded']) {
  test(`IT06/O04-e: ${scenario} / 结果与审计同键同态、隐私、有界重试`, { timeout: 10_000 }, async () => {
    const scratch = makeScratch(`it06-${scenario}`);
    const mock = new MockDshServer();
    await mock.start(join(scratch, 'projA'), join(scratch, 'projB'));
    const env = deliveryEnv(scratch);
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    const sentinel = `PRIVATE_${scenario}_https://private.invalid/?token=${MOCK_TOKEN}; cookie=SECRET`;
    let count = 0;
    const received = interceptPrompt(mock, (parsed, _req, res) => {
      count++;
      if (scenario.startsWith('401-') && (count === 1 || scenario === '401-bounded')) {
        res.writeHead(401);
        res.end(sentinel);
      } else if (scenario === 'bad-json') {
        res.writeHead(200);
        res.end(sentinel);
      } else if (scenario === 'body-read') {
        // 声明较长 body 后提前结束，模拟 headers 成功而正文读取失败。
        res.writeHead(200, { 'content-length': '10000', connection: 'close' });
        res.end(sentinel);
      } else if (scenario === 'http-error') {
        res.writeHead(503);
        res.end(sentinel);
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'server-response', rpcId: parsed.rpcId, result: scenario === 'explicit-error'
          ? { ok: false, error: { code: 'SESSION_NOT_FOUND', message: sentinel, details: { token: sentinel } } }
          : { ok: true, value: { preserved: true } } }));
      }
    });
    const probe = new McpProbe(env);
    await withCleanup(async () => {
      await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'it06-safe', version: '0' } });
      probe.notify('notifications/initialized', {});
      const response = await probe.request('tools/call', {
        name: 'sessionPrompt',
        arguments: {
          sessionId: 'session-11111111-aaaa-4bbb-8ccc-000000000001', content: 'benign content', confirm: true,
          requestId: sentinel, deliveryState: 'accepted', error: sentinel, extra: { token: sentinel },
        },
      });
      const text = response.result.content[0].text;
      const payload = JSON.parse(text);
      const accepted = scenario === '401-success';
      assert.equal(response.result.isError, !accepted);
      assert.equal(payload.deliveryState, accepted ? 'accepted' : 'unknown');
      assert.equal(received.length, scenario.startsWith('401-') ? 2 : 1);
      assert.equal(payload.requestId, received[0].payload.args.request.requestId);
      assert.match(payload.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.ok(received.every((body) => body.payload.args.request.requestId === payload.requestId));
      if (received.length === 2) assert.notEqual(received[0].rpcId, received[1].rpcId);
      if (accepted) {
        assert.equal(payload.executed, true);
        assert.deepEqual(payload.value, { preserved: true });
        assert.equal(payload.sessionDir, null);
      } else {
        assert.equal(payload.error, 'MCP 工具执行失败；异常详情已脱敏。');
        assert.equal(payload.executed, undefined);
        assert.ok(!('value' in payload));
        assert.ok(!('sessionDir' in payload));
        assert.ok(!/(未投递|未发送|没有投递|not delivered)/i.test(text));
      }
      const audit = readAudit(env.SWARMOPS_AUDIT_DIR);
      const entries = audit.entries.filter((entry) => entry.tool === 'sessionPrompt');
      assert.equal(entries.length, 1);
      assert.equal(entries[0].requestId, payload.requestId);
      assert.equal(entries[0].deliveryState, payload.deliveryState);
      assert.equal(entries[0].ok, accepted);
      assert.equal(entries[0].outcome, accepted ? 'executed' : 'error');
      for (const key of ['requestId', 'deliveryState', 'error', 'extra']) assert.ok(!(key in entries[0].paramsDigest));
      for (const output of [text, audit.raw]) {
        assert.ok(!output.includes(sentinel));
        assert.ok(!output.includes(MOCK_TOKEN));
        assert.ok(!/private\.invalid|cookie=SECRET|SESSION_NOT_FOUND/.test(output));
      }
    }, [() => probe.close(), () => mock.stop()]);
  });
}

test('IT06/O04-f: 预演、未确认及非法参数零写入且不伪造投递证据', { timeout: 10_000 }, async () => {
  const scratch = makeScratch('it06-zero-write');
  const mock = new MockDshServer();
  await mock.start(join(scratch, 'projA'), join(scratch, 'projB'));
  const env = deliveryEnv(scratch);
  mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
  const received = interceptPrompt(mock, (_body, _req, res) => { res.destroy(); });
  const probe = new McpProbe(env);
  await withCleanup(async () => {
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'it06-zero', version: '0' } });
    probe.notify('notifications/initialized', {});
    const base = { sessionId: 'session-11111111-aaaa-4bbb-8ccc-000000000001', content: 'benign', requestId: 'FORGED', deliveryState: 'accepted' };
    const invalidFields = ['confirm', 'dry_run', 'content', 'sessionId', 'mode'];
    const sentinel = 'IT06_NESTED_PRIVATE_SENTINEL';
    const invalidValue = { nested: { token: `${sentinel}_TOKEN`, path: `E:\\${sentinel}\\private`, url: `https://${sentinel}.invalid/` } };
    const cases = [
      [{}, false], [{ confirm: false }, false], [{ dry_run: true }, false],
      [{ dry_run: true, confirm: true }, false],
      [{ mode: 'invalid', confirm: true }, true], [{ content: '', confirm: true }, true],
      [{ confirm: 'true' }, true], [{ dry_run: 'false', confirm: true }, true],
      ...invalidFields.map((key) => [{ confirm: true, [key]: invalidValue }, true]),
    ];
    for (const [args, invalid] of cases) {
      const response = await probe.request('tools/call', { name: 'sessionPrompt', arguments: { ...base, ...args } });
      assert.equal(response.result.isError, invalid);
      assert.ok(!response.result.content[0].text.includes(sentinel), '非法嵌套实参不得进入工具结果');
      const payload = JSON.parse(response.result.content[0].text);
      if (!invalid) {
        assert.equal(payload.dryRun, true);
        assert.ok(payload.confirmHint.includes('移除 dry_run'), '预演提示必须说明移除预演标志再确认');
      }
      assert.ok(!('requestId' in payload));
      assert.ok(!('deliveryState' in payload));
      assert.ok(!('executed' in payload));
    }
    assert.equal(received.length, 0);
    assert.equal(mock.requests.filter((request) => request === 'POST /api/session/prompt').length, 0);
    const audit = readAudit(env.SWARMOPS_AUDIT_DIR);
    assert.equal(audit.entries.length, cases.length);
    for (const entry of audit.entries) {
      assert.equal(entry.auditSchema, 2);
      assert.ok(!('requestId' in entry));
      assert.ok(!('deliveryState' in entry));
      assert.ok(!('requestId' in entry.paramsDigest));
      assert.ok(!('deliveryState' in entry.paramsDigest));
    }
    assert.ok(!audit.raw.includes('FORGED'));
    assert.ok(!audit.raw.includes(sentinel), '非法嵌套token/path/URL不得进入审计');
    for (const [index, key] of invalidFields.entries()) {
      const entry = audit.entries[cases.length - invalidFields.length + index];
      assert.equal(entry.outcome, 'invalid_args');
      assert.equal(entry.paramsDigest[key], '[INVALID]', `${key} 错类型必须记固定占位符`);
    }
    assert.equal(audit.entries[0].paramsDigest.content, base.content, '合法正文保留既有预览合同');
  }, [() => probe.close(), () => mock.stop()]);
});

test('IT06/O04-h: accepted 后结果序列化抛错仍保留同键受理事实；隔离 preload 不污染其他进程', { timeout: 10_000 }, async () => {
  const scratch = makeScratch('it06-postprocess');
  const mock = new MockDshServer();
  await withMockProbe(mock, async (useProbe) => {
    await mock.start(join(scratch, 'projA'), join(scratch, 'projB'));
    const env = deliveryEnv(scratch);
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    const received = interceptPrompt(mock, (body, _req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: { upstreamAccepted: true } } }));
    });
    const preload = new URL('./fixtures/prompt-postprocess-failure.mjs', import.meta.url).href;
    // --import 只传给本次 child；不设置 NODE_OPTIONS，不修改生产故障开关/共享 dist。
    const probe = useProbe(() => new McpProbe(env, ['--import', preload]));
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'it06-postprocess', version: '0' } });
    probe.notify('notifications/initialized', {});
    const response = await probe.request('tools/call', { name: 'sessionPrompt', arguments: {
      sessionId: 'session-11111111-aaaa-4bbb-8ccc-000000000001', content: 'benign postprocess content', confirm: true,
    } });
    assert.equal(response.error, undefined, '必须落到工具结果 catch，而非协议错误');
    assert.equal(response.result.isError, true, '人工 toJSON 抛错必须真的触发格式化 catch');
    assert.equal(received.length, 1, '先经原方法成功写入，且不重发');
    assert.equal(mock.requests.filter((line) => line === 'POST /api/session/prompt').length, 1);
    const text = response.result.content[0].text;
    const payload = JSON.parse(text);
    const requestId = received[0].payload.args.request.requestId;
    assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.deepEqual(payload, { error: 'MCP 工具执行失败；异常详情已脱敏。', requestId, deliveryState: 'accepted',
      watcherTask: null, watcherTaskStatus: 'receipt-error' });
    assert.equal(payload.executed, undefined, '本地格式化失败不可伪称整条工具成功');
    const audit = readAudit(env.SWARMOPS_AUDIT_DIR);
    const entries = audit.entries.filter((entry) => entry.tool === 'sessionPrompt');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].outcome, 'error');
    assert.equal(entries[0].ok, false);
    assert.equal(entries[0].requestId, requestId);
    assert.equal(entries[0].deliveryState, 'accepted', '本地后处理失败不得降级上游已受理事实');
    assert.equal(entries[0].auditSchema, 2);
    assert.equal(entries[0].error, payload.error);
    for (const output of [text, audit.raw]) {
      assert.ok(!output.includes('O04_POSTPROCESS_PRIVATE_SENTINEL'));
      assert.ok(!output.includes('synthetic_cookie=private'));
      assert.ok(!output.includes(MOCK_TOKEN));
    }
  });
});

test('IT06/O04-g: 审计写失败不丢受理事实、不泄露本地异常路径', { timeout: 10_000 }, async () => {
  const marker = 'PRIVATE_AUDIT_PATH';
  const scratch = makeScratch(marker);
  const mock = new MockDshServer();
  await withMockProbe(mock, async (useProbe) => {
    await mock.start(join(scratch, 'projA'), join(scratch, 'projB'));
    const env = deliveryEnv(scratch);
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    // 现存普通文件不可充作审计目录；只在临时夹具内制造确定的写失败。
    env.SWARMOPS_AUDIT_DIR = env.SWARMOPS_HARNESS_LOG;
    const received = interceptPrompt(mock, (body, _req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: {} } }));
    });
    const probe = useProbe(() => new McpProbe(env));
    await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'it06-audit-fail', version: '0' } });
    probe.notify('notifications/initialized', {});
    const response = await probe.request('tools/call', { name: 'sessionPrompt', arguments: {
      sessionId: 'session-11111111-aaaa-4bbb-8ccc-000000000001', content: 'benign', confirm: true,
    } });
    assert.equal(response.result.isError, false);
    assert.equal(received.length, 1);
    const text = response.result.content.map((part) => part.text).join('\n');
    assert.equal(response.result.content.length, 2);
    const payload = JSON.parse(response.result.content[0].text);
    assert.equal(payload.executed, true);
    assert.equal(payload.deliveryState, 'accepted');
    assert.equal(payload.requestId, received[0].payload.args.request.requestId);
    assert.deepEqual(JSON.parse(response.result.content[1].text), { code: 'AUDIT_WRITE_FAILED', message: '审计写入失败；异常详情已脱敏。' });
    assert.ok(!text.includes(marker));
    assert.ok(!text.includes(env.SWARMOPS_AUDIT_DIR));
    assert.ok(!/ENOTDIR|EEXIST|mkdir/.test(text));
  });
});

// useProbe来自已在start前建立的withMockProbe作用域，不能在helper外遗漏setup清理。
async function p2Probe(useProbe, env, body, nodeArgs = []) {
  const probe = useProbe(() => new McpProbe(env, nodeArgs));
  await probe.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'p2-static-candidate', version: '0' } });
  probe.notify('notifications/initialized', {});
  return await body(probe);
}

// 同一安全摘要供成功断言失败提示与既有负向 fixture 验证；不改变业务合同。
function p2AssertionMessage(name, mode, result, requests, created = false, afterLists = 0) {
  let assertionMessage = `${name}/${mode}`;
  if (result.isError !== false) {
    // 只输出固定分类和方法名；上游未暴露的业务码/内部阶段不能补造。
    let businessCode = 'not-exposed', errorStage = 'unclassified-redacted';
    try {
      const failure = JSON.parse(result.content?.[0]?.text ?? '');
      if (typeof failure?.code === 'string') {
        businessCode = ['AUDIT_WRITE_FAILED', 'INVALID_PARAMS'].includes(failure.code)
          ? failure.code : 'unrecognized-redacted';
      }
      if (failure?.error === 'MCP 工具执行失败；异常详情已脱敏。') errorStage = 'dispatcher-redacted';
      else if (typeof failure?.error === 'string' && failure.error.startsWith('无法解析 workspaceId：')) errorStage = 'workspace-resolution';
    } catch { errorStage = 'non-json-result'; }
    const safeMethods = new Map([
      ['GET /', 'GET/root'], ['POST /api/session/list', 'session/list'],
      ['POST /api/session/create', 'session/create'], ['POST /api/session/rename', 'session/rename'],
      ['POST /api/session/selectModel', 'session/selectModel'], ['POST /api/commands/execute', 'commands/execute'],
    ]);
    const methods = requests.map((line) => safeMethods.get(line)
      ?? (line.startsWith('GET /?') ? 'GET/auth-redacted' : 'OTHER/redacted'));
    const mockStage = created
      ? (afterLists > 0 ? 'created/readback-observed' : 'created/no-readback-observed')
      : (methods.includes('session/create') ? 'create-request-observed/not-created' : 'before-create-observed');
    assertionMessage += `; ${JSON.stringify({ businessCode, errorStage, mockStage, methods })}`;
  }
  return assertionMessage;
}

test('IT07/O05: 双候选正反顺序，Create/Open已确认仍零上游写且坏缓存不改', { timeout: 30_000 }, async (t) => {
  for (const reverse of [false, true]) {
    const scratch = makeScratch(`p2-ambiguous-${reverse}`);
    const mock = new MockDshServer();
    await withMockProbe(mock, async (useProbe) => {
      const cwd = join(scratch, 'project');
      await mock.start(cwd, cwd);
      mock.rpcOk = true;
      const env = deliveryEnv(scratch);
      mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
      const profile = env.SWARMOPS_PROFILE_DIR;
      const entries = [['ws-a', [mock.items[0].sessionId]], ['ws-b', [mock.items[1].sessionId]]];
      writeDesktopStorage(profile, Object.fromEntries(reverse ? entries.reverse() : entries));
      mkdirSync(env.SWARMOPS_HARNESS_HOME, { recursive: true });
      const mapFile = join(env.SWARMOPS_HARNESS_HOME, 'workspace-map.json');
      const raw = '{INVALID_CACHE_MUST_REMAIN';
      writeFileSync(mapFile, raw, 'utf8');
      await p2Probe(useProbe, env, async (probe) => {
        for (const name of ['sessionCreate', 'sessionOpen']) {
          const response = await probe.request('tools/call', { name, arguments: { cwd, title: 'P2', provider: 'mock', model: 'm', reasoningEffort: 'medium', confirm: true } });
          assert.equal(response.result.isError, true, name);
          const payload = JSON.parse(response.result.content[0].text);
          assert.match(payload.error, /无法解析 workspaceId/);
          assert.equal(payload.executed, undefined);
          const expectedMethods = ['GET/auth-redacted', 'GET/root', 'session/list',
            ...(name === 'sessionOpen' ? ['session/list'] : [])];
          const expected = `${name}/ambiguous; ${JSON.stringify({ businessCode: 'not-exposed',
            errorStage: 'workspace-resolution', mockStage: 'before-create-observed', methods: expectedMethods })}`;
          assert.ok(p2AssertionMessage(name, 'ambiguous', response.result, mock.requests) === expected,
            '既有 isError 负向 fixture 的固定分类与实际方法顺序应一致');
          if (!reverse && name === 'sessionCreate') {
            const marker = 'P2_DIAG_PRIVATE_SENTINEL';
            const fixedError = { isError: true, content: [{ text: JSON.stringify({
              error: 'MCP 工具执行失败；异常详情已脱敏。', code: marker,
              rawResponse: { headers: { authorization: marker, cookie: marker } }, parameters: { content: marker },
            }) }] };
            const diagnostic = p2AssertionMessage(name, 'negative-fixture', fixedError,
              [`GET /?token=${marker}`, 'POST /api/session/create', `POST /private?${marker}`, 'POST /api/session/list'], true, 1);
            const fixedExpected = `${name}/negative-fixture; ${JSON.stringify({ businessCode: 'unrecognized-redacted',
              errorStage: 'dispatcher-redacted', mockStage: 'created/readback-observed',
              methods: ['GET/auth-redacted', 'session/create', 'OTHER/redacted', 'session/list'] })}`;
            assert.ok(diagnostic === fixedExpected, '固定假错误的分类与方法顺序不得漂移');
            assert.ok(!/PRIVATE|authorization|cookie|headers|parameters|rawResponse|token=/.test(diagnostic),
              '安全摘要不得包含原响应、参数、凭据或未知请求路径');
            t.diagnostic('A06_DIAG_NEGATIVE_VERIFIED');
            // 只记录许可字段的摘要；不输出整份环境或原始值，不影响测试行为。
            const { createHash } = await import('node:crypto');
            const keys = ['TEMP', 'TMP', 'TMPDIR', 'npm_config_cache', 'HOME', 'USERPROFILE', 'APPDATA',
              'LOCALAPPDATA', 'PATH', 'INIT_CWD', 'npm_lifecycle_event', 'npm_lifecycle_script', 'npm_node_execpath', 'npm_execpath', 'PYTHONUTF8'];
            const envHashes = Object.fromEntries(keys.map((key) => [key, process.env[key] === undefined ? null
              : createHash('sha256').update(process.env[key]).digest('hex')]));
            t.diagnostic('A06_NPM_CONTEXT ' + JSON.stringify({ execPath: process.execPath, envHashes }));
          }
        }
        assert.deepEqual(mock.requests.filter((line) => line.startsWith('POST ') && line !== 'POST /api/session/list'), []);
        assert.equal(readFileSync(mapFile, 'utf8'), raw);
      });
    });
  }
});

test('IT07/O05: Create/Open仅实际cwd匹配晋升，缺失/冲突/查询或缓存失败保留已建事实', { timeout: 60_000 }, async () => {
  const names = ['sessionCreate', 'sessionOpen'];
  for (const name of names) {
    for (const mode of ['match', 'wrong', 'missing', 'cwd-absent', 'final-error', 'bad-json', 'bad-shape', 'write-fail', 'stale-cache']) {
      const scratch = makeScratch(`p2-promote-${name}-${mode}`);
      const mock = new MockDshServer();
      await withMockProbe(mock, async (useProbe) => {
        const cwd = join(scratch, 'project');
        const wrong = join(scratch, 'different-project');
        await mock.start(cwd, join(scratch, 'other'));
        mock.rpcOk = true;
        const env = deliveryEnv(scratch);
        mkdirSync(env.SWARMOPS_HARNESS_HOME, { recursive: true });
        mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
        writeDesktopStorage(env.SWARMOPS_PROFILE_DIR, { 'ws-bridge': [mock.items[0].sessionId] });
        const mapFile = join(env.SWARMOPS_HARNESS_HOME, 'workspace-map.json');
        let before = null;
        if (mode === 'bad-json' || mode === 'bad-shape') {
          before = mode === 'bad-json' ? '{PRIVATE_BAD_CACHE' : JSON.stringify({ byCwd: 'PRIVATE_BAD_STRUCTURE' });
          writeFileSync(mapFile, before, 'utf8');
        } else if (mode === 'stale-cache') {
          before = JSON.stringify({ byCwd: { [cwd.toLowerCase()]: 'ws-cached' } });
          writeFileSync(mapFile, before, 'utf8');
        }
        const original = mock.handle.bind(mock);
        let created = false, afterLists = 0;
        const received = [];
        mock.handle = (req, res) => {
          if (req.method === 'POST' && req.url === '/api/session/create') {
            let raw = '';
            req.on('data', (chunk) => { raw += chunk; });
            req.once('end', () => { received.push(JSON.parse(raw)); created = true; });
            return original(req, res);
          }
          if (req.method === 'POST' && req.url === '/api/session/list') {
            mock.requests.push('POST /api/session/list');
            req.resume();
            if (created) afterLists++;
            const fail = created && mode === 'final-error' && (name === 'sessionCreate' || afterLists >= 2);
            const actual = mode === 'wrong' || mode === 'stale-cache' ? wrong : cwd;
            const item = { sessionId: 'session-99999999-aaaa-4bbb-8ccc-000000000009', cwd: actual, projections: { values: { permissions: { currentValue: 'danger-full-access' } } } };
            if (mode === 'cwd-absent') delete item.cwd;
            const items = [...mock.items, ...(created && mode !== 'missing' ? [item] : [])];
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ type: 'server-response', result: fail ? { ok: false, error: { code: 'PRIVATE_LIST_FAILURE', message: 'PRIVATE_LIST_SECRET' } } : { ok: true, value: { items } } }));
            return;
          }
          original(req, res);
        };
        const writeMarker = join(scratch, 'cache-write-attempted');
        const preloadCode = `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const original=fs.writeFileSync;fs.writeFileSync=function(file,...args){if(String(file).endsWith('workspace-map.json')){original.call(this,${JSON.stringify(writeMarker)},'attempted','utf8');throw new Error('PRIVATE_CACHE_WRITE_FAILURE');}return original.call(this,file,...args);};syncBuiltinESMExports();`;
        const nodeArgs = mode === 'write-fail' ? ['--import', 'data:text/javascript,' + encodeURIComponent(preloadCode)] : [];
        await p2Probe(useProbe, env, async (probe) => {
          const response = await probe.request('tools/call', { name, arguments: { cwd, title: 'P2', provider: 'mock', model: 'm', reasoningEffort: 'medium', confirm: true } });
          assert.equal(response.result.isError, false,
            p2AssertionMessage(name, mode, response.result, mock.requests, created, afterLists));
          const payload = JSON.parse(response.result.content[0].text);
          assert.equal(payload.executed, true);
          assert.equal(payload.sessionId, 'session-99999999-aaaa-4bbb-8ccc-000000000009');
          assert.equal(received.length, 1, '缓存/查询失败不得自动再建窗');
          assert.equal(received[0].payload.args.request.workspaceId, mode === 'stale-cache' ? 'ws-cached' : 'ws-bridge');
          const paths = mock.requests.filter((line) => line.startsWith('POST ') && line !== 'POST /api/session/list');
          assert.deepEqual(paths, name === 'sessionCreate' ? ['POST /api/session/create'] : ['POST /api/session/create', 'POST /api/session/rename', 'POST /api/session/selectModel', 'POST /api/commands/execute']);
          if (name === 'sessionOpen') {
            assert.equal(payload.allStepsCompleted, true, '仍只表达4个步骤未抛错，不裁决cwd可用性');
            assert.deepEqual(payload.completedSteps, ['create', 'rename', 'selectModel', 'setPermission']);
            assert.equal(payload.cwd, mode === 'missing' || mode === 'cwd-absent' || mode === 'final-error' ? null : mode === 'wrong' || mode === 'stale-cache' ? wrong : cwd);
          }
          if (mode === 'match') {
            assert.equal(readWorkspaceMap(env.SWARMOPS_HARNESS_HOME).byCwd[cwd.toLowerCase()], 'ws-bridge');
          } else if (before !== null) {
            assert.equal(readFileSync(mapFile, 'utf8'), before, '坏缓存和已有可信缓存均不可被覆盖');
          } else if (mode === 'write-fail') {
            assert.equal(readFileSync(writeMarker, 'utf8'), 'attempted', '必须确实命中记缓存写失败注入');
            assert.equal(existsSync(mapFile), false);
          } else {
            assert.equal(existsSync(mapFile), false, '缺实际匹配回读时不晋升映射');
          }
          assert.ok(!JSON.stringify(response).includes('PRIVATE_LIST_SECRET') && !JSON.stringify(response).includes('PRIVATE_CACHE_WRITE_FAILURE'));
        }, nodeArgs);
      });
    }
  }
});

test('B5/P2: 审计失败第一块始终完整JSON，警告独立固定脱敏，业务事实与写次数不变', { timeout: 30_000 }, async () => {
  const scratch = makeScratch('p2-audit-shape');
  const mock = new MockDshServer();
  await withMockProbe(mock, async (useProbe) => {
    await mock.start(join(scratch, 'project'), join(scratch, 'other'));
    mock.rpcOk = true;
    const env = deliveryEnv(scratch);
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    const marker = 'PRIVATE_AUDIT_WARNING_MARKER';
    env.SWARMOPS_AUDIT_DIR = join(scratch, marker);
    writeFileSync(env.SWARMOPS_AUDIT_DIR, 'not-a-directory', 'utf8');
    let unknown = false, failList = false, failWrite = false;
    const received = interceptPrompt(mock, (body, _req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: unknown ? { ok: false, error: { code: 'MOCK_FAILURE', message: 'PRIVATE_UPSTREAM_SECRET' } } : { ok: true, value: {} } }));
    });
    const original = mock.handle.bind(mock);
    mock.handle = (req, res) => {
      if (req.method === 'POST' && ((req.url === '/api/session/list' && failList) || (req.url === '/api/session/rename' && failWrite))) {
        mock.requests.push(`POST ${req.url}`);
        req.resume();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'server-response', result: { ok: false, error: { code: 'MOCK_FAILURE', message: 'PRIVATE_UPSTREAM_SECRET' } } }));
        return;
      }
      original(req, res);
    };
    const id = 'session-11111111-aaaa-4bbb-8ccc-000000000001';
    const cases = [
      ['accepted', 'sessionPrompt', { sessionId: id, content: 'benign', confirm: true }, false, 1],
      ['unknown', 'sessionPrompt', { sessionId: id, content: 'benign', confirm: true }, true, 1],
      ['dry', 'sessionPrompt', { sessionId: id, content: 'benign', dry_run: true }, false, 0],
      ['invalid', 'sessionPrompt', { sessionId: id, content: '', confirm: true }, true, 0],
      ['read', 'sessionList', {}, false, 0],
      ['read-error', 'sessionList', {}, true, 0],
      ['write', 'sessionRename', { sessionId: id, title: 'P2', confirm: true }, false, 1],
      ['write-error', 'sessionRename', { sessionId: id, title: 'P2', confirm: true }, true, 1],
    ];
    await p2Probe(useProbe, env, async (probe) => {
      for (const [label, name, args, isError, writes] of cases) {
        unknown = label === 'unknown';
        failList = label === 'read-error';
        failWrite = label === 'write-error';
        const before = mock.requests.length;
        const promptBefore = received.length;
        const response = await probe.request('tools/call', { name, arguments: args });
        assert.equal(response.result.isError, isError, label);
        assert.equal(response.result.content.length, 2, label);
        const payload = JSON.parse(response.result.content[0].text);
        assert.deepEqual(JSON.parse(response.result.content[1].text), { code: 'AUDIT_WRITE_FAILED', message: '审计写入失败；异常详情已脱敏。' });
        const currentWrites = mock.requests.slice(before).filter((line) => line.startsWith('POST ') && line !== 'POST /api/session/list');
        assert.equal(currentWrites.length, writes, `${label}: 审计失败不得改变上游写次数`);
        if (label === 'accepted' || label === 'unknown') {
          assert.equal(received.length, promptBefore + 1);
          assert.match(payload.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
          assert.equal(payload.requestId, received[promptBefore].payload.args.request.requestId);
          assert.equal(payload.deliveryState, label === 'accepted' ? 'accepted' : 'unknown');
          assert.equal(payload.executed, label === 'accepted' ? true : undefined);
        } else {
          assert.equal(received.length, promptBefore);
          assert.equal(payload.requestId, undefined);
          assert.equal(payload.deliveryState, undefined);
          if (label === 'dry') assert.equal(payload.dryRun, true);
          if (label === 'write') assert.equal(payload.executed, true);
        }
        const text = response.result.content.map((part) => part.text).join('\n');
        for (const secret of [marker, env.SWARMOPS_AUDIT_DIR, 'PRIVATE_UPSTREAM_SECRET']) assert.ok(!text.includes(secret), `${label}: 不泄露本地或上游异常`);
        assert.ok(!/ENOTDIR|EEXIST|mkdir/.test(response.result.content[1].text));
      }
    });
  });
});

test('first-value: stdio compact preflight preserves every gate and supplies explicit host worker runtime', { timeout: 30_000 }, async () => {
  const scratch = makeScratch('first-value-preflight');
  const mock = new MockDshServer();
  await withMockProbe(mock, async (useProbe) => {
    const cwd = join(scratch, 'project');
    await mock.start(cwd, join(scratch, 'other'));
    mock.rpcOk = true;
    const env = deliveryEnv(scratch);
    mock.writeHarnessLog(env.SWARMOPS_HARNESS_LOG);
    await p2Probe(useProbe, env, async (probe) => {
      const args = { cwd, sessionId: mock.items[0].sessionId, taskProfile: 'medium' };
      const get = async (extra) => {
        const response = await probe.request('tools/call', { name: 'sessionFirstRunCheck', arguments: { ...args, ...extra } });
        assert.equal(response.result.isError, false);
        return { text: response.result.content[0].text, data: JSON.parse(response.result.content[0].text) };
      };
      const full = await get({ detail: 'full' });
      const summary = await get({ detail: 'summary' });
      const { rendered, ...evidence } = full.data;
      assert.deepEqual(summary.data, { ...evidence, detail: 'summary' });
      assert.ok(summary.text.length < full.text.length);
      assert.equal(summary.data.verdict.mayOpenWindow, false, 'missing native skill evidence still blocks launch');
      assert.ok(summary.data.verdict.unknowns.length > 0);
      assert.equal(summary.data.workerRuntime.schema, 'swarmops.worker-runtime/1');
      assert.ok(isAbsolute(summary.data.workerRuntime.executable));
      assert.match(summary.data.workerRuntime.example.command, /node:fs/);
      assert.equal(summary.data.workerRuntime.source.executable, 'process.execPath');
      assert.equal(summary.data.workerRuntime.env.DSH_SESSION_ID, undefined);
      assert.equal(summary.data.workspaceProbe, null);
      assert.equal(mock.requests.filter(line => line.startsWith('POST ') && line !== 'POST /api/session/list').length, 0);
      const invalid = await probe.request('tools/call', { name: 'sessionFirstRunCheck', arguments: { ...args, detail: 'guess' } });
      assert.equal(invalid.result.isError, true);
    });
  });
});
