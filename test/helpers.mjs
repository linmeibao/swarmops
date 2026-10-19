/**
 * SwarmOps 测试辅助（test/ 共用，不入库真实数据）：
 * 1. MockDshServer —— 伪装 DSH web（GET /?token= 303 发 cookie；POST /api/session/list 回信封），
 *    让 stdio 探针/CLI status 走完整 auth+RPC 链路而不依赖真实 DSH 运行时；
 * 2. writeSyntheticV4Log —— 按 v4 真实 schema 合成多帧 zstd 会话日志（session 头 + 正文事件，
 *    形态对照 2026-10-18 本机日志探针：id=session-<uuid> 全形态、seq 从 0 递增、time 毫秒 epoch）；
 * 3. spawnCli —— 以注入环境变量跑 dist/cli.js（APPDATA/SWARMOPS_HARNESS_LOG/SWARMOPS_AUDIT_DIR/
 *    SWARMOPS_TEMPLATES_DIR 全部指向临时目录，零污染真实宿主）。
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { compress as zstdCompress } from '@mongodb-js/zstd';

/** swarmops 包根（test/helpers.mjs 的上一级） */
export const PKG_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const CLI_JS = join(PKG_ROOT, 'dist', 'cli.js');
export const SERVER_JS = join(PKG_ROOT, 'dist', 'mcp', 'server.js');

/** mock 凭据（harness.log 正则 [A-Za-z0-9_-]+ 内） */
export const MOCK_TOKEN = 'mock-token-0123456789abcdef';

/**
 * 伪装 DSH web server：
 * - GET /?token=<MOCK_TOKEN> → 303 + Set-Cookie（对齐 auth.ts 建会话链路：手动跟跳收集 cookie）；
 * - GET / → 200（跟跳落点）；
 * - POST /api/session/list → 校验 cookie 后回 DSH 信封 {"type":"server-response","result":{"ok":true,"value":{"items":[…]}}}。
 */
export class MockDshServer {
  constructor() {
    this.port = 0;
    /** @type {import('node:http').Server} */
    this.server = createServer((req, res) => this.handle(req, res));
    /** @type {Array<Record<string, unknown>>} */
    this.items = [];
    /** 收到的请求行（断言用） */
    this.requests = [];
    /** 是否对写类 RPC 回成功信封（默认 false：既有用例依赖 404 → 异常路径） */
    this.rpcOk = false;
    /** 是否对 /api/session/list 回失败信封（默认 false；bridge-unavailable 用例用） */
    this.listFails = false;
  }

  /**
   * 启动并注册会话清单（两个不同 cwd 的会话，供 --cwd 过滤断言）。
   * @param {string} cwdA 会话 A 的工作目录
   * @param {string} cwdB 会话 B 的工作目录
   */
  async start(cwdA, cwdB) {
    this.items = [
      {
        sessionId: 'session-11111111-aaaa-4bbb-8ccc-000000000001',
        updatedAt: '2026-10-18T01:00:00.000Z',
        running: true,
        blank: false,
        cwd: cwdA,
        projections: {
          values: {
            title: '窗口A',
            permissions: { currentValue: 'danger-full-access' },
            // S4/D30：模型选择投影实测形态（2026-10-18 809 条全量核验）
            modelSelection: {
              lastUsed: { provider: 'modelreply', model: 'glm-5.3-flash', reasoningEffort: 'max' },
              next: { provider: 'modelreply', model: 'glm-5.3-flash', reasoningEffort: 'max' },
            },
            // D31：token 用量与上下文水位实测形态（2026-10-18 812 条全量核验）
            tokenUsage: { uncachedInputTokens: 240068, outputTokens: 50074, cacheReadTokens: 4615872, cacheWriteTokens: 0 },
            contextPressure: { pressureTokens: 153903, projectedTokens: 153958, contextWindow: 1048576 },
          },
        },
      },
      {
        sessionId: 'session-22222222-aaaa-4bbb-8ccc-000000000002',
        updatedAt: '2026-10-18T00:30:00.000Z',
        running: false,
        blank: true,
        cwd: cwdB,
        projections: { values: { title: '窗口B(blank)', permissions: { currentValue: 'read-only' } } },
      },
    ];
    await new Promise((resolveListen) => this.server.listen(0, '127.0.0.1', resolveListen));
    this.port = /** @type {import('node:net').AddressInfo} */ (this.server.address()).port;
    return this.port;
  }

  async stop() {
    this.server.close();
    await once(this.server, 'close');
  }

  /** 假 harness.log（dsh web: 行 = auth.ts 解析源），写入指定路径 */
  writeHarnessLog(logPath) {
    writeFileSync(logPath, `2026-10-18T00:00:00.000Z [info] dsh web: http://127.0.0.1:${this.port}/?token=${MOCK_TOKEN}\n`, 'utf8');
  }

  handle(req, res) {
    const url = req.url ?? '/';
    this.requests.push(`${req.method} ${url}`);
    if (req.method === 'GET' && url === `/?token=${MOCK_TOKEN}`) {
      res.writeHead(303, { 'set-cookie': ['dsh-auth-test=abcdef123456; Path=/; HttpOnly'], location: '/' });
      res.end();
      return;
    }
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html>dsh web mock</html>');
      return;
    }
    if (req.method === 'POST' && url === '/api/session/list') {
      const cookie = req.headers['cookie'] ?? '';
      if (!cookie.includes('dsh-auth-test=abcdef123456')) {
        res.writeHead(401);
        res.end('unauthorized');
        return;
      }
      if (this.listFails) {
        // 桥接数据源不可用：回 ok=false 信封（上层按"两路皆空"走显式报错）
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ type: 'server-response', result: { ok: false, error: { code: 'BRIDGE_UNAVAILABLE', message: 'session/list 不可用' } } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ type: 'server-response', result: { ok: true, value: { items: this.items } } }));
      return;
    }
    if (req.method === 'POST' && url.startsWith('/api/') && this.rpcOk) {
      const cookie = req.headers['cookie'] ?? '';
      if (!cookie.includes('dsh-auth-test=abcdef123456')) {
        res.writeHead(401);
        res.end('unauthorized');
        return;
      }
      // 通用写类成功信封（默认关闭，见 this.rpcOk 注释）：
      // session/create 回 { sessionId }（适配器按 value.sessionId 取值），其余方法回空对象
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        const value = url === '/api/session/create'
          ? { sessionId: 'session-99999999-aaaa-4bbb-8ccc-000000000009' }
          : {};
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ type: 'server-response', result: { ok: true, value } }));
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  }
}

/**
 * 写假 desktop-storage.json（GUI 排序表桥接源，workspace.ts readStorageBridge 的输入）。
 * @param {string} profileDir profiles/web 目录（自动创建）
 * @param {Record<string, string[]>} sessionOrderByAccount { workspaceId: [sessionId…] }
 */
export function writeDesktopStorage(profileDir, sessionOrderByAccount) {
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(
    join(profileDir, 'desktop-storage.json'),
    JSON.stringify({ 'dsh.workspace.view.v5': JSON.stringify({ sessionOrderByAccount }) }),
    'utf8',
  );
}

/**
 * 按 v4 真实 schema 合成多帧 zstd 会话日志。
 * @param {string} dir 输出目录（自动创建）
 * @param {{ uuid: string, cwd: string, createdAt?: number, events?: Array<Record<string, unknown>> }} spec
 *   events 缺省时生成一组带 turn/start + turn/end(kind=completed) 的最小批次；
 *   每个事件自动补 seq（从 0 递增）与 time（createdAt+10ms 步进）。
 * @returns 日志文件绝对路径
 */
export async function writeSyntheticV4Log(dir, spec) {
  mkdirSync(dir, { recursive: true });
  const createdAt = spec.createdAt ?? 1_760_000_000_000;
  const header = {
    type: 'session',
    version: 4,
    id: `session-${spec.uuid}`,
    createdAt,
    cwd: spec.cwd,
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: null,
  };
  const rawEvents = spec.events ?? [
    { type: 'permission/preset', data: { preset: 'danger-full-access' } },
    { type: 'turn/start', data: {} },
    { type: 'user/message', data: {} },
    { type: 'turn/end', data: { reason: { kind: 'completed', reason: 'stop' } } },
  ];
  const events = rawEvents.map((event, index) => ({ ...event, seq: index, time: createdAt + 10 * (index + 1) }));

  // 多帧拼接（真实日志为追加式多帧；3 帧足以覆盖跨帧解压路径）
  const allLines = [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))];
  const chunks = [];
  const perFrame = Math.ceil(allLines.length / 3);
  for (let i = 0; i < allLines.length; i += perFrame) {
    const frameText = allLines.slice(i, i + perFrame).join('\n') + '\n';
    chunks.push(await zstdCompress(Buffer.from(frameText, 'utf8')));
  }
  const logPath = join(dir, 'session.v4.jsonl.zstd');
  writeFileSync(logPath, Buffer.concat(chunks));
  return logPath;
}

/** 造一组 aborted 尾边界事件（classify/once 冒烟用） */
export function abortedTailEvents() {
  return [
    { type: 'turn/start', data: {} },
    { type: 'user/message', data: {} },
    { type: 'turn/end', data: { reason: { kind: 'aborted', reason: 'user_abort' } } },
  ];
}

/** 造一组 error 尾边界事件（SwarmOps 扩展 kind，2026-10-17 PI_AI_ERROR 实测形态） */
export function errorTailEvents() {
  return [
    { type: 'turn/start', data: {} },
    { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'PI_AI_ERROR', message: '(正文不进测试快照)' } } } },
  ];
}

/**
 * spawn dist/cli.js（注入环境：伪造宿主目录/假日志/临时审计/临时模板）。
 * @param {string[]} args CLI 参数
 * @param {Record<string, string|undefined>} envOverrides 额外环境变量（undefined 的键会被删除）
 * @param {{ timeoutMs?: number }} [options]
 * @returns {{ code: number, stdout: string, stderr: string, signal: string|null, timedOut: boolean }}
 */
export function spawnCli(args, envOverrides = {}, options = {}) {
  return spawnNode(CLI_JS, args, envOverrides, options);
}

/**
 * spawn 任意 node 脚本并收集 stdout/stderr 与退出码（子进程结束才返回，无挂起）。
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ code: number, stdout: string, stderr: string, signal: string|null, timedOut: boolean }>}
 */
export function spawnNode(scriptPath, args, envOverrides = {}, options = {}) {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const env = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [scriptPath, ...args], { env, cwd: PKG_ROOT });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolveRun({ code: code ?? -1, stdout, stderr, signal, timedOut });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolveRun({ code: -1, stdout, stderr: `${stderr}\n${err.message}`, signal: null, timedOut });
    });
  });
}

/** 临时目录三元组根（每个测试文件独立，避免并行互踩） */
export function makeScratch(label) {
  const root = join(PKG_ROOT, 'tmp', 'test-scratch', `${label}-${process.pid}-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  return root;
}
