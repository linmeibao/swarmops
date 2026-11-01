// R1P 的静态策略合同候选：只检查规程/提示/schema 和既有代码门形状。
// 不调用模型、不执行 MCP handler，不证明调度模型的真实行为，也不替代实机验收。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (relativePath) => readFileSync(join(REPO_ROOT, relativePath), 'utf8');

test('R1P static policy: authorized formal execution uses programmatic probe confirmation', () => {
  const skill = read('skills/batch-dispatch-dsh/SKILL.md');
  const handoff = read('src/host/commands.ts');
  const mcp = read('src/mcp/server.ts');

  assert.match(skill, /已获用户授权、确需开执行窗的正式任务/u);
  assert.match(skill, /同一\*\* `workspaceProbeId`、`probeWorkspace:true,confirm:true`/u);
  assert.match(skill, /不再单独问用户探针或回执过期/u);
  assert.match(skill, /check`、`guide`、未获正式执行授权的纯检查，以及微任务不执行写入探针/u);
  assert.match(skill, /mayOpenWindow:false` \/ unknown 改成 true/u);
  assert.match(skill, /不重复刷探针、不换通道、不提权\/修 ACL/u);

  assert.match(handoff, /check\/guide、未获正式执行授权的纯检查和微任务均只读/u);
  assert.match(handoff, /同一 workspaceProbeId 程序确认/u);
  assert.match(handoff, /不扩展到其它写入、提权、付费、测试、构建、部署、发布或删除/u);
  assert.match(mcp, /probeWorkspace 默认 false/u);
  assert.match(mcp, /confirm 是工具写动作门，不要求再向用户询问探针或回执期限/u);
});

test('R1P static policy: MCP retains dry-run precedence and explicit UUID confirmation gates', () => {
  const mcp = read('src/mcp/server.ts');
  assert.match(mcp, /description: 'true 优先：绝不创建目录或探针文件'/u);
  assert.match(mcp, /const probeRequested = args\['probeWorkspace'\] === true/u);
  assert.match(mcp, /const probeConfirmed = args\['confirm'\] === true && args\['dry_run'\] !== true/u);
  assert.match(mcp, /if \(probeRequested && probeConfirmed && probeId === undefined\)/u);
  assert.match(mcp, /const verdict = judgePreflight\(checks\)/u);
  assert.match(mcp, /verdict\.mayOpenWindow=false 时禁止继续开窗/u);
  assert.match(mcp, /保留专用探针，不自动删除/u);
});
