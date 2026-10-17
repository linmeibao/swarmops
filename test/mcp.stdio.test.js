/**
 * 3.5b 测试①：MCP stdio 探针四连——spawn dist/mcp/server.js 跑
 * initialize → tools/list → sessionList → sessionWatch，四步全部走真协议帧。
 * 零网络（sessionList 走本进程 mock DSH web）、零真实 DSH 运行时
 * （auth 指向临时假日志 SWARMOPS_HARNESS_LOG；审计写临时 SWARMOPS_AUDIT_DIR）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

import { SERVER_JS, MockDshServer, writeSyntheticV4Log, makeScratch } from './helpers.mjs';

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

test('stdio 探针四连：initialize → tools/list(七工具) → sessionList(mock) → sessionWatch(fixture)', async () => {
  const scratch = makeScratch('mcp-stdio');
  const appData = join(scratch, 'appdata');
  const mock = new MockDshServer();
  const cwdA = join(scratch, 'projA');
  const port = await mock.start(cwdA, join(scratch, 'projB'));

  // 合成 v4 日志（多帧 zstd）：尾边界 completed，sessionWatch 应判 TURN_END kind=completed
  const watchUuid = '33333333-cccc-4ddd-8eee-000000000003';
  const sessionDir = join(scratch, 'logs', `session-${watchUuid}`);
  await writeSyntheticV4Log(sessionDir, { uuid: watchUuid, cwd: cwdA });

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

    // ② tools/list：七工具在位
    const tools = await probe.request('tools/list', {});
    const names = tools.result.tools.map((t) => t.name);
    assert.deepEqual(
      [...names].sort(),
      ['sessionCreate', 'sessionList', 'sessionPrompt', 'sessionRename', 'sessionSelectModel', 'sessionSetPermission', 'sessionWatch'].sort(),
    );

    // ③ sessionList：走 mock HTTP（auth 建会话+RPC 信封），两条 mock 会话
    const list = await probe.request('tools/call', { name: 'sessionList', arguments: {} });
    assert.ok(!list.result.isError, `sessionList 不应报错：${list.result.content?.[0]?.text?.slice(0, 200)}`);
    const listPayload = JSON.parse(list.result.content[0].text);
    assert.equal(listPayload.count, 2);
    assert.equal(listPayload.sessions[0].title, '窗口A');

    // ④ sessionWatch：--once 巡检形态，读合成日志返回六态
    const watch = await probe.request('tools/call', {
      name: 'sessionWatch',
      arguments: { sessionDir, sessionId: `session-${watchUuid}`, cwd: cwdA, afterSeq: -1 },
    });
    const watchPayload = JSON.parse(watch.result.content[0].text);
    assert.equal(watchPayload.status, 'TURN_END kind=completed');
    assert.equal(watchPayload.format, 4);
    assert.equal(watchPayload.cursorKind, 'seq');
    assert.ok(watchPayload.resultLine.startsWith('RESULT: waited='));
    assert.ok(watchPayload.logPath.endsWith('session.v4.jsonl.zstd'));
  } finally {
    await probe.close();
    await mock.stop();
  }
  void port;
});
