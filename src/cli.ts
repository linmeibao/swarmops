#!/usr/bin/env node
/**
 * SwarmOps · CLI 入口（阶段 3 实现）
 *
 * 三命令（bin=swarmops，npx 零安装试用）：
 * - swarmops init [目录]     项目内建 .agents/ 骨架 + 填空式计划文档模板（幂等：已有 PLAN.md 不覆盖）
 * - swarmops status [--cwd X] 列当前工作区会话状态（复用 sessionList，按 cwd 过滤）
 * - swarmops watch [...]     看守（参数与输出合同对齐 watch_session.py：--once/持续均支持，
 *                            watching → MONITOR_READY → RESULT 行逐字同构；--once 等价 MCP sessionWatch）
 *
 * 退出码：0 成功；1 运行错误（RPC/日志读取失败）；2 用法错误（未知命令/参数）。
 * 传播承诺（第一小时体验）：npx swarmops init → 2~5 分钟出 .agents 骨架 → 对 Agent 说"按流水线跑任务1"。
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DshAuth, DshRpc, DshSessions, parseWatchArgs, samePath, watchSession } from './index.js';
import type { SessionInfo } from './core/types.js';

/** 从会话条目取 cwd：顶层优先（2026-10-17 上游漂移后 cwd 在条目顶层）、投影兜底（旧版 DSH） */
function sessionCwdOf(session: SessionInfo): string | null {
  if (typeof session.cwd === 'string') return session.cwd;
  const cwd = session.projections?.values?.cwd;
  return typeof cwd === 'string' ? cwd : null;
}

/** ============ usage ============ */

function usage(): string {
  return [
    'swarmops — 多会话 Agent 流水线的运维与治理层（v1 仅 DSH）',
    '',
    '用法:',
    '  swarmops init [目录]        项目内建 .agents/ 骨架 + 填空式计划文档模板（默认当前目录）',
    '  swarmops status [--cwd X]   列工作区会话状态（--cwd 默认当前目录）',
    '  swarmops watch [参数...]    会话日志看守（参数对齐 watch_session.py，见下）',
    '',
    'watch 参数（与 Python 原型 watch_session.py 一致）:',
    '  --session-dir <目录>   会话日志目录（…\\sessions\\--<cwd化名>--\\session-<id>\\）【必填】',
    '  --session-id <uuid>    会话 UUID【必填】',
    '  --cwd <目录>           锁定工作区 cwd【必填】',
    '  --after-seq <n>        轮次起点游标（持续看守必填；--once 缺省 -1）',
    '  --once                 立时巡检一次即返回（等价 MCP sessionWatch）',
    '  --deadline <s>         总时长上限秒（(0,280]，默认 280）',
    '  --interval <s>         轮询间隔秒（(0,20]，默认 20）',
    '  --idle-stall <s>       无新事件判定阈值秒（默认 240；0=关闭）',
    '',
    '退出码: 0 成功 / 1 运行错误 / 2 用法错误',
  ].join('\n');
}

/** ============ swarmops init ============ */

/** .agents/README.md：目录职责说明 */
const AGENTS_README = `# .agents/（swarmops init 生成）

多会话流水线的工作区骨架（建议整体入库，audit/ 除外）：

| 路径 | 职责 |
| --- | --- |
| PLAN.md | 流水线计划（填空式模板，批次登记表在此） |
| session/ | 会话交接档（收口产物；session-handoff 规程落这里） |
| plans/ | 批次计划与中间决策记录 |
| sessions/ | 会话登记（可选；.gitkeep 占位） |
| audit/ | 本机审计产物（建议 .gitignore，不入库） |

下一步：填 PLAN.md 的空，然后对 Agent 说"按流水线跑任务1"。
`;

/** .agents/PLAN.md：填空式计划文档模板 */
const PLAN_TEMPLATE = `# <项目名> · 多会话流水线计划

> swarmops init 生成。把 <尖括号> 占位替换成实际值；每开一个批次在登记表加一行。
> 方法论（L1）见 SwarmOps README；本文档是项目侧规程入口（L2）。

## 项目信息

- 项目名：<项目名>
- 项目根（cwd）：<项目根绝对路径>
- 总调度会话：<DSH 会话 UUID，或"待开">
- SwarmOps 版本：<npm ls swarmops 或 package.json 查询>

## 批次登记表（每批一行）

| 批次 | 主题 | 会话 UUID | 权限 | 状态 | 交接档路径 |
| --- | --- | --- | --- | --- | --- |
| <批次号> | <主题> | <sessionId> | <read-only\\|workspace-write\\|danger-full-access> | <待命/运行/收口> | .agents/session/<文件名>.md |

## 开窗纪律（每批冷启动词必含）

1. 窗口 UUID、总调度会话、窗口模型与权限、职责边界（禁 goal 工具/开仓建会话/git 提交）。
2. 只执行本窗任务，不是总调度；读档待命（材料清单+SHA 核对+职责复述+等开工令）。
3. 语义标题：<项目>-<批次>-<主题>。

## 看守纪律

1. 持续看守走独立子代理（第三方证词原则），主对话/本 CLI 只做 --once 巡检；
2. 收口双条件：turn/end + 本轮新交接，二者齐备才算收口；旧交接不算本轮收口；
3. 发送本轮指令前 --once 冻结旧尾游标（--after-seq），同轮接力沿用原起点不前移。

## 护栏（不可省略）

1. 破坏类/删除类操作必须先列清单走用户确认，绝不先斩后奏；
2. 写类 MCP 工具默认 dry_run=true 返回待确认摘要，confirm=true 才真发；
3. 审计日志按 workspace 分组落盘（位置见 SwarmOps 收口报告）。

## 验收

- <本批次验收判据，逐条来自需求原文，不用猜测值冒充已完成>
`;

/** 一次写文件的错误包装（目录权限等异常 → 中文可读信息） */
function writeTextFile(file: string, content: string): void {
  try {
    writeFileSync(file, content, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    throw new Error(`写入 ${file} 失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

/** cmdInit：建 .agents/ 骨架 + 填空式计划文档（幂等：已有 PLAN.md 不覆盖） */
async function cmdInit(args: string[]): Promise<number> {
  const targetDir = resolve(args[0] ?? '.');
  const agentsDir = join(targetDir, '.agents');
  const planFile = join(agentsDir, 'PLAN.md');

  if (existsSync(planFile)) {
    console.log(`已存在 ${planFile}——init 幂等，不覆盖任何已有文件。`);
    console.log(`骨架根目录：${agentsDir}`);
    return 0;
  }

  // 目录骨架（recursive 幂等）
  for (const dir of [agentsDir, join(agentsDir, 'session'), join(agentsDir, 'plans'), join(agentsDir, 'sessions'), join(agentsDir, 'audit')]) {
    mkdirSync(dir, { recursive: true });
  }
  // 空目录占位（sessions/ 暂无内容）
  writeTextFile(join(agentsDir, 'sessions', '.gitkeep'), '');
  // 计划文档模板与目录说明（flag:'wx' 双保险：绝不覆盖已有文件）
  writeTextFile(join(agentsDir, 'README.md'), AGENTS_README);
  writeTextFile(planFile, PLAN_TEMPLATE);

  console.log(`已生成 .agents/ 骨架于 ${agentsDir}`);
  console.log('  .agents/PLAN.md     填空式流水线计划（先填空）');
  console.log('  .agents/README.md   目录职责说明');
  console.log('  .agents/session/    交接档目录（收口产物）');
  console.log('  .agents/plans/      批次计划与决策记录');
  console.log('  .agents/sessions/   会话登记');
  console.log('  .agents/audit/      本机审计产物（建议 .gitignore）');
  console.log('');
  console.log('下一步（第一小时体验路径）：');
  console.log('  1. 填 PLAN.md 的 <尖括号> 占位；');
  console.log('  2. 对 Agent 说："按流水线跑任务1"→ 自动开窗/待命/开工/看守；');
  console.log('  3. 第一个批次收口后，交接档落 .agents/session/。');
  return 0;
}

/** ============ swarmops status ============ */

/** 会话一行的展示字段（列表渲染与排序用） */
interface StatusRow {
  sessionId: string;
  title: string;
  running: boolean;
  blank: boolean;
  permission: string;
  cwd: string | null;
  updatedAt: string;
}

/** cmdStatus：列工作区会话状态（复用 DshSessions.sessionList，cwd 过滤） */
async function cmdStatus(args: string[]): Promise<number> {
  let cwdFilter = process.cwd();
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--cwd') {
      const value = args[i + 1];
      if (value === undefined) {
        console.error('status：--cwd 需要一个目录参数');
        return 2;
      }
      cwdFilter = resolve(value);
      i += 1;
      continue;
    }
    console.error(`status：未知参数 ${args[i]}（仅支持 --cwd <目录>）`);
    return 2;
  }

  const sessions = new DshSessions(new DshRpc(new DshAuth()));
  const all = await sessions.sessionList();

  const rows: StatusRow[] = [];
  for (const session of all) {
    const values = session.projections?.values;
    const cwd = sessionCwdOf(session);
    if (cwd === null || !samePath(cwd, cwdFilter)) continue;
    const permission = values?.permissions?.currentValue;
    rows.push({
      sessionId: session.sessionId,
      title: typeof values?.title === 'string' ? values.title : '(无标题)',
      running: session.running === true,
      blank: session.blank === true,
      permission: typeof permission === 'string' ? permission : '-',
      cwd,
      updatedAt: typeof session.updatedAt === 'string' ? session.updatedAt : '',
    });
  }

  // 最近活动优先（updatedAt 倒序；缺失排最后）
  rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const idWidth = Math.max('SESSION-ID'.length, ...rows.map((r) => r.sessionId.length));

  console.log(`工作区 ${cwdFilter}：${rows.length} 个会话（全库共 ${all.length} 个）`);
  if (rows.length === 0) {
    console.log('未发现以该目录为工作目录的会话；可用 --cwd 指定其他目录。');
    return 0;
  }
  console.log(`${'SESSION-ID'.padEnd(idWidth)}  RUNNING  PERMISSION            TITLE`);
  for (const row of rows) {
    const flags = [row.running ? 'yes' : 'no', row.blank ? '(blank)' : ''].filter(Boolean).join(',');
    console.log(
      `${row.sessionId.padEnd(idWidth)}  ${flags.padEnd(8)}  ${row.permission.padEnd(20)}  ${row.title}`,
    );
  }
  return 0;
}

/** ============ swarmops watch ============ */

/** cmdWatch：看守（参数与输出合同对齐 watch_session.py；RESULT 决定退出码） */
async function cmdWatch(args: string[]): Promise<number> {
  const parsed = parseWatchArgs(args);
  if (!parsed.ok) {
    console.error(`watch：${parsed.error}`);
    console.error('用法：swarmops watch --session-dir <目录> --session-id <uuid> --cwd <目录> [--after-seq n] [--once] ...');
    return 2;
  }
  // watchSession 自行输出 watching / MONITOR_READY 合同行（与 Python 逐字对齐），
  // RESULT 行作为返回值在此打印
  const result = await watchSession(parsed.args);
  console.log(result);
  return result.includes('READ_ERROR') ? 1 : 0;
}

/** ============ 命令分发 ============ */

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    console.log(usage());
    return command === undefined ? 2 : 0;
  }
  switch (command) {
    case 'init':
      return await cmdInit(argv.slice(1));
    case 'status':
      return await cmdStatus(argv.slice(1));
    case 'watch':
      return await cmdWatch(argv.slice(1));
    default:
      console.error(`未知命令：${command}`);
      console.error(usage());
      return 2;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(`swarmops：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
