#!/usr/bin/env node
/**
 * SwarmOps · CLI 入口（阶段 3 实现；3.5b 增补 register + init 模板接入 + watch 分级）
 *
 * 四命令（bin=swarmops；0.1.0 候选，仅 GitHub 源码开发预览，尚未发布 npm/npx 分发）：
 * - swarmops init [目录]     项目内建 .agents/ 骨架 + 模板填充（3.5b：优先复制包内 templates/*.tmpl
 *                            并填充 {{PROJECT_NAME}} 等占位符；templates 缺失时退回内置模板。幂等：已存在不覆盖。
 *                            3.5c：--guide-to-root 把 AGENT_GUIDE 自动写入项目根 AGENTS.md——根无则创建、
 *                            已有则追加独立二级节（同名节存在则跳过不重复写）；默认行为不变（D7 只增不改名））
 * - swarmops status [--cwd X] 列当前工作区会话状态（复用 sessionList，按 cwd 过滤）
 * - swarmops watch [...]     看守（参数与输出合同对齐 watch_session.py：--once/持续均支持，
 *                            watching → MONITOR_READY → RESULT 行逐字同构；--once 等价 MCP sessionWatch；
 *                            3.5b：deadline 分级 (0,900]，280 短查/600 常规/900 长任务，默认仍 280）
 * - swarmops register [--write] [--yes]
 *                            生成 DSH MCP 注册预览+人工核对指引（实验性写入；不承诺可靠回滚）；
 *                            --write 直写宿主 cordis.patch.yml（写前卡片确认/TTY 问答 y/n、自动备份、
 *                            UTF-8 无 BOM、写后回读验证中文完好；agent 场景经用户确认后加 --yes。
 *                            3.5c：TTY 确认改问答式 y/n，语义不变——y 写入、n 拒绝）
 *
 * 退出码不是业务验收：relay exit 0 含 completed/aborted/WAITING_INPUT/STALLED；
 * 1 运行/error/读取失败；2 用法错误；3 总墙钟/idle-stall/代码变化等非终态停报。
 * 执行合同以三 skill 为准，PLAYBOOK 只作原理参考；源码构建、技能部署/加载、工作区识别、
 * 注册预览与宿主加载分立核对，无耗时保证。完全控制不是安全沙箱，上下文不隔离文件或进程。
 */

import { spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, statSync, writeFileSync, writeSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';

import {
  DshAuth,
  DshRpc,
  DshSessions,
  buildLauncherPayload,
  buildMcpEntryText as buildMcpEntryTextFromRuntime,
  describeRuntimeContext,
  detectLegacyRegistration,
  formatDiagnosticLine,
  formatOnceResultLine,
  parseWatchArgs,
  quoteArgForShell,
  readBodies,
  readState,
  readTurnEnds,
  resolveRuntimeContext,
  samePath,
  watchSession,
} from './index.js';
import { probeNativeZstd } from './adapters/dsh/watch.js';
import {
  RECOVERY_CARDS,
  SECOND_RUN_CONTRACT,
  TASK_TEMPLATES,
  buildAuthorizationBriefing,
  buildWorkspacePreflightChecks,
  detectRepoExposure,
  judgePreflight,
  matchDemoIntent,
  planDemoRun,
  renderPreflightChecks,
  renderRecovery,
  resolveTrustedSessionContext,
  sha256OfText,
} from './core/firstrun.js';
import { WorkspaceProbeRegistry } from './core/preflight-evidence.js';
import { collectWorkspaceEvidence, mergeWorkspaceChecks } from './adapters/dsh/preflight.js';
import type { FirstRunCheck, RecoveryScenario } from './core/firstrun.js';
import type { SessionInfo } from './core/types.js';
import type { WatchArgs } from './adapters/dsh/watch.js';

/** 包版本（单一来源=package.json；读不到时降级占位，不阻塞命令） */
const SWARMOPS_VERSION: string = (() => {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    return (JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string }).version;
  } catch {
    return '(unknown)';
  }
})();

/** 从会话条目取 cwd：顶层优先（2026-10-17 上游漂移后 cwd 在条目顶层）、投影兜底（旧版 DSH） */
function sessionCwdOf(session: SessionInfo): string | null {
  if (typeof session.cwd === 'string') return session.cwd;
  const cwd = session.projections?.values?.cwd;
  return typeof cwd === 'string' ? cwd : null;
}

/** ============ usage ============ */

function usage(): string {
  return [
    'swarmops — 多会话 Agent 流水线的运维与治理层（0.1.0 候选，源码开发预览；证据主要为 Windows 桌面 DSH）',
    '执行合同：batch-dispatch-dsh / session-log-watch-dsh / session-handoff；PLAYBOOK 只作原理参考。',
    '接入须分别核对：源码构建、技能手工部署/加载、DSH 真实 cwd 工作区识别、注册预览与宿主加载。',
    '完全控制不是安全沙箱；上下文独立不等于文件/进程隔离；confirm/--yes 不证明人类授权。',
    '',
    '用法:',
    '  swarmops init [目录] [--guide-to-root]  项目内建 .agents/ 骨架 + 模板填充（默认当前目录；幂等不覆盖）',
    '                             --guide-to-root：AGENT_GUIDE 内容自动写入项目根 AGENTS.md',
    '                             （根无则创建；已有则追加独立二级节，同名节存在则跳过不重复写）',
    '  swarmops status [--cwd X]   列工作区会话状态（--cwd 默认当前目录）',
    '  swarmops watch [参数...]    会话日志看守（流水线由独立 watcher 跑 --relay；--once 仅可选诊断）',
    '  swarmops register           注册预览（零写入）+源码接入指引；先预览、人工核对，自动写入属实验性',
    '  swarmops doctor             只读环境诊断：每个路径的来源/是否存在、宿主注入了什么、原生依赖能否加载、',
    '                             是否有重复注册、以及交给独立 watcher 的启动器（launcher）命令',
    '  swarmops launcher --session-dir D --session-id ID --cwd C --after-seq N [--json]',
    '                             打印可复制的看守命令（含解释器/CLI 绝对路径与环境），不依赖全局 swarmops；',
    '                             只打印不执行；四个输入值缺一即停，不猜冻结游标',
    '  swarmops firstrun <check|plan|brief|templates|recovery|intent> [参数]',
    '                             首次体验（OB3）：前置检查 / 演示落点计划 / 一次性授权说明 /',
    '                             任务模板 / 失败场景提示 / 自然语言触发识别。全部只读——',
    '                             不建目录、不写文件、不开窗、不改宿主；模型路由不接受猜默认值',
    '',
    '环境来源优先级（MCP 与 CLI 共用同一套，OB2.1）：',
    '  显式选项 > SWARMOPS_* 覆盖 > 宿主注入的 DSH_*（DSH_HOME / DSH_PROFILE_DIR / DSH_PROFILE）',
    '            > DSH_HOME 推导 > 默认布局（%APPDATA%\\dsh-desktop\\harness）',
    '  审计根是例外：只受 SWARMOPS_AUDIT_DIR 与 %APPDATA%\\swarmops\\audit 控制，不跟随宿主。',
    '  冲突默认显性并列（不静默选边）；SWARMOPS_RUNTIME_STRICT=1 时冲突直接拒绝启动。',
    '',
    'watch 参数（与 Python 原型 watch_session.py 一致；3.5b 分级扩展）:',
    '  --session-dir <目录>   会话日志目录（…\\sessions\\--<cwd化名>--\\session-<id>\\）【必填】',
    '  --session-id <uuid>    会话 UUID【必填】（与日志头 id 一致，DSH 实测为 session-<uuid> 全形态）',
    '  --cwd <目录>           锁定工作区 cwd【必填】',
    '  --after-seq <n>        冻结轮次起点（持续看守必填；新空窗=-1，续轮=上轮正式 lastSeq）',
    '                         投递前冻结，同轮接力及答卡不前移；缺游标停报，不猜值',
    '  --once                 单次诊断（缺省 after-seq=-1），不是流水线必经步骤',
    '                         relay 锁定轮用 sessionTurnRange：seqFrom=冻结值+1、seqTo=turn_end_seq；',
    '                         sessionLastReply 只取最新轮，不替代锁定轮核验',
    '  --deadline <s>         总时长上限秒（(0,900]，默认 280）',
    '                         分级表：≤280 短查 / ≤600 常规批次 / ≤900 长任务',
    '                         参数域仅供参考；流水线 watcher 按技能使用默认值，不自行改参',
    '  --interval <s>         轮询间隔秒（(0,20]，默认 20）',
    '  --idle-stall <s>       无新事件阈值（普通默认 240，relay 默认 0；0=关闭，否则 (0,870] 且短于本段）',
    '  --stall <s>            无未闭环 tool/call 时的停滞收敛（默认 180；0=关闭，否则 (0,870]）',
    '                         STALLED 与 IDLE_STALL 不同；未闭环工具调用豁免 STALLED',
    '  --seq-from <n>         正文回查闭区间起点（S1 反哺；与 --seq-to 成对，仅 --once 形态）',
    '                         输出 BODY_DUMP 单行 JSON（区间内 assistant 轮次正文）+ RESULT 状态行',
    '  --relay                子代理内自动接力：每棒到期仍 RUNNING/WAITING_START 时沿用原游标续棒',
    '  --relay-slice <s>      relay 单棒秒数（默认 300=5分钟；范围 1..300）',
    '  --relay-total <s>      relay 总墙钟秒数（默认 2400=40分钟；范围 relay-slice..2400）',
    '                         relay 默认关闭 idle-stall（让静默长任务也能到5分钟棒界）；显式 --idle-stall 可提前停报',
    '',
    'register 参数:',
    '  --write                把 MCP 注册条目直写进宿主 cordis.patch.yml（默认只输出片段到 stdout）',
    '                         写入前需真实用户授权（TTY 问答 y/n；非交互取得授权后才加 --yes）；',
    '                         条目里的解释器是**当前进程的绝对路径**（Electron 宿主另带 ELECTRON_RUN_AS_NODE=1），',
    '                         不再写裸 node——OB1 实测裸 node 走系统 PATH，干净机器上必然 spawn 失败且工具静默缺失；',
    '                         B 源码/测试候选已写，未独立审查/未运行验收/未部署生效；有限布局、严格 UTF-8/保字节、唯一 wx 备份关闭回读；',
    '                         同 fd 定位短写循环+truncate+全文/身份核验；仅全写及 truncate 成功、普通后验读失败，续核同身份/元信息与完整 pending（有可信 post 还比 post）才准一次条件恢复，成功仍 exit 1；',
    '                         预览/skip/拒绝不要求 server 可用，真正需写必须校验 server；部分写/截断异常、冲突/不稳/消失/身份不明不恢复，不补关重开；TOCTOU/ABA/恶意换链仍在，不保证可靠回滚或 fsync/断电安全，详见 SECURITY.md / docs/VALIDATION.md',
    '  --yes                  跳过交互确认（仅在用户已明确确认后使用）',
    '  --force                替换注册条目（非运行时热加载）：原地替换既有条目，带版本注释并备份/回读；',
    '                         注意：实测宿主不会因既有条目替换自动重拉 server，MCP 进程需重启 DSH 才加载新 server；',
    '                         无 --force 保持幂等不写',
    '',
    'init 参数:',
    '  --guide-to-root        把 AGENT_GUIDE 内容自动写入项目根 AGENTS.md（3.5c）：',
    '                         根无 AGENTS.md → 创建并写入；已有 → 追加独立二级节',
    '                         （## SwarmOps Agent Guide，同名节存在则跳过不重复写）；',
    '                         写入 UTF-8 无 BOM，写后回读验证中文完好；不带参数时默认行为不变',
    '                         子目录指引不保证自动加载；已有生成文件不覆盖，未知业务占位保留待手填',
    '                         .agents/ 默认本机留存、不入库；init 不自动修改接入项目 .gitignore',
    '',
    '目标状态：TURN_END completed|aborted|error / RUNNING / WAITING_START / WAITING_INPUT；',
    '停滞/读取结果另层：STALLED / IDLE_STALL / READ_ERROR；看守失败不等于会话失败，终态未知。',
    'completed 后先分读档待命 / 需决策 / 候选交付；只有候选交付核本轮新交接与文件。',
    '退出码不是业务成功：relay 0 含 completed/aborted/WAITING_INPUT/STALLED（后两者非终态）；',
    '  1 error/读取或元数据失败等运行错误；2 用法错误；3 总墙钟/idle-stall/代码变化停报。',
    '尚未发布 npm/npx 分发，无耗时保证；当前候选运行验证 not-run，跨平台/最低版本/冷安装未验证。',
  ].join('\n');
}

/** ============ swarmops init ============ */

/** .agents/README.md：目录职责说明 */
const AGENTS_README = `# .agents/（swarmops init 生成）

多会话流水线的本机工作区骨架：.agents/ 默认本机留存、不入库。
init 不自动修改接入项目 .gitignore；请人工核对跟踪与忽略策略，不整体提交交接、审计或会话材料。
执行合同以已部署并加载的 batch-dispatch-dsh / session-log-watch-dsh / session-handoff 为准；PLAYBOOK 只作原理参考。

| 路径 | 职责 |
| --- | --- |
| PLAN.md | 流水线计划（填空式模板，批次登记表在此） |
| session/ | 会话交接档（收口产物；session-handoff 规程落这里） |
| plans/ | 批次计划与中间决策记录 |
| sessions/ | 会话登记（可选；.gitkeep 占位） |
| audit/ | 本机审计产物（可能敏感，不入库） |

接入前分别核对：源码构建、技能手工部署/加载、DSH 真实 cwd 工作区识别、注册预览与宿主加载。
init 不装技能、不注册 MCP；子目录指引不保证自动加载，须核对根指引与实际加载。
完全控制不是安全沙箱，上下文独立不等于文件/进程隔离；confirm/--yes 不证明人类授权。
下一步：手填 PLAN.md 的业务范围/门/验收判据，取得对应动作授权后按角色技能执行；无耗时保证。
`;

/** .agents/PLAN.md：填空式计划文档模板 */
const PLAN_TEMPLATE = `# <项目名> · 多会话流水线计划

> swarmops init 生成。把 <尖括号> 占位替换成实际值；每开一个批次在登记表加一行。
> 执行合同以已部署并加载的 batch-dispatch-dsh / session-log-watch-dsh / session-handoff 为准；PLAYBOOK 只作原理参考。
> 本文只管批次范围与门，不替代真实用户授权；未知业务占位保留待手填，不猜值。
> 接入前分别核对技能手工部署/加载、DSH 真实 cwd 工作区识别、注册预览与宿主加载；子目录指引不保证自动加载。
> .agents/ 默认本机留存、不入库；init 不自动修改接入项目 .gitignore。完全控制不是安全沙箱，上下文不隔离文件/进程。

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

1. 窗口 UUID、总调度会话、窗口模型与权限、职责边界（禁 goal 工具/开窗建会话/git 提交）。
2. 只执行本窗任务，不是总调度；读档待命（材料清单+按提示词核对指纹+职责复述+等开工令）。
3. 语义标题：<项目>-<批次>-<主题>；sessionOpen 后逐值核对 sessionId/cwd/permission/modelSelection.next，运行后核 lastUsed。
4. 冷启动提示词末句逐字为：读完交接材料和以上提示词后，先什么都不要操作，等我发话。
   执行窗读档回报末行是「等待开工令」，不是提示词末句；新业务问题正文列原问题与选项后停轮，不弹卡。

## 看守纪律

1. 持续看守由独立 watcher 按 session-log-watch-dsh 跑 watch --relay；--once 只是可选诊断，不是必经步骤；
2. 新空窗 afterSeq=-1；续轮用上轮正式取得的 lastSeq，发令前冻结，同轮接力及答卡不前移，缺值停报；
3. relay 锁定轮以 sessionTurnRange 回取 seqFrom=冻结值+1、seqTo=turn_end_seq，不用 latest 的 sessionLastReply 替代；
4. completed 后先分读档待命 / 需决策 / 候选交付；只有候选交付核本轮新交接与文件，读档或决策轮不伪造交接；
5. 目标状态与 STALLED/IDLE_STALL/READ_ERROR 分层；exit 0 可为 WAITING_INPUT 或 STALLED，非业务成功；看守失败时目标终态未知；
6. --stall 默认 180、无未闭环 tool/call 才收敛；--idle-stall 普通默认 240、relay 默认 0，两者不同。

## 护栏（不可省略）

1. 破坏类/删除类操作必须先列清单走用户确认，绝不先斩后奏；
2. 六个写类 MCP 工具默认预演，confirm=true 才执行（显式 dry_run=true 仍只预演）；confirm/--yes 不证明人类授权；
3. sessionAnswerQuestion 无确认门：主窗口先取得用户真实选择再回投；不得代选或重复回投；
4. 注册先预览、人工核对；B 源码/测试候选已写，未独立审查/未运行验收/未部署生效；预览/skip/拒绝不要求 server 可用，真正需写必须校验 server；仅完整写入且 truncate 成功、普通后验读失败，续核同身份/元信息与完整 pending（有可信 post 还比 post）才准一次条件恢复，成功仍 exit 1；部分写/截断异常、冲突/不稳/消失/身份不明不恢复，不补关重开；不是锁/CAS/事务或 fsync/断电保证，TOCTOU/ABA/恶意换链局限仍在，不保证可靠回滚；
5. 审计/交接可能敏感；不公开原始日志，不把静态候选写成运行通过。共享写入须单写者或错峰。

## 验收

- <本批次验收判据，逐条来自需求原文，不用猜测值冒充已完成>
- 候选交付核对任务单指定路径、本轮写入证据、内容一致及本轮新交接；completed 不等于验收。
- 仅按获准范围验证；未获测试/构建授权填 not-run，不为模板要求绕门执行。
`;

/** 一次写文件的错误包装（目录权限等异常 → 中文可读信息） */
function writeTextFile(file: string, content: string): void {
  try {
    writeFileSync(file, content, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    throw new Error(`写入 ${file} 失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

/** 仅在文件不存在时写入（幂等：已存在返回 false 且不改动）；UTF-8 无 BOM */
function writeNewFile(file: string, content: string): boolean {
  if (existsSync(file)) return false;
  try {
    writeFileSync(file, content, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (err) {
    throw new Error(`写入 ${file} 失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * 模板目录解析（3.5b init 接入 templates/）：
 * 环境变量 SWARMOPS_TEMPLATES_DIR 覆盖（测试/定制注入）> 包根 templates/（3.5a 交付物）。
 * 包根由 dist/cli.js 位置推导：dist 的上一级；源码态运行时同样按上级目录推导。
 */
function resolveTemplatesDir(): string {
  const override = process.env['SWARMOPS_TEMPLATES_DIR'];
  if (override !== undefined && override !== '') return resolve(override);
  const here = dirname(fileURLToPath(import.meta.url)); // <包根>/dist（或 <包根>/src）
  return join(dirname(here), 'templates');
}

/** 枚举模板目录下的 *.tmpl（目标名=去 .tmpl 后缀，如 PLAN.md.tmpl → PLAN.md） */
function listTemplates(dir: string): Array<{ src: string; dest: string }> {
  if (!existsSync(dir)) return [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith('.tmpl'))
    .map((name) => ({ src: join(dir, name), dest: name.slice(0, -'.tmpl'.length) }));
}

/**
 * 占位符填充：{{KEY}} 大写键按映射替换；未知键原样保留并收集（不猜测值冒充——
 * 未知键由使用者手填，init 输出里列出待填键名）。
 */
function fillTemplate(text: string, values: Record<string, string>): { text: string; unknownKeys: string[] } {
  const unknown = new Set<string>();
  const out = text.replace(/\{\{([A-Z0-9_]+)\}\}/g, (whole, key: string) => {
    if (key in values) return values[key];
    unknown.add(key);
    return whole;
  });
  return { text: out, unknownKeys: [...unknown].sort() };
}

/** 3.5a 模板合同补充键：默认 .agents/ 落位路径（AGENT_GUIDE 占位符约定，总调度裁决「以模板实际内容为准」） */
function pathTemplateValues(agentsDir: string): Record<string, string> {
  return {
    PLAYBOOK_PATH: join(agentsDir, 'PLAYBOOK.md'),
    PLAN_PATH: join(agentsDir, 'PLAN.md'),
    HANDOFF_PATH: join(agentsDir, 'HANDOFF.md'),
    CLI_NAME: 'swarmops',
  };
}

/** init 场景的内置占位符映射（模板交给 3.5a，占位符合同以模板实际使用为准，缺的键原样保留） */
function builtinTemplateValues(targetDir: string, agentsDir: string): Record<string, string> {
  return {
    PROJECT_NAME: basename(targetDir),
    PROJECT_ROOT: targetDir,
    SWARMOPS_VERSION: SWARMOPS_VERSION,
    DATE: new Date().toISOString().slice(0, 10),
    ...pathTemplateValues(agentsDir),
  };
}

/** --guide-to-root 写入根 AGENTS.md 的结果（三态：创建/追加/跳过；failed 时错误已抛出） */
interface GuideToRootResult {
  action: 'created' | 'appended' | 'skipped';
}

/**
 * 3.5c --guide-to-root：把 AGENT_GUIDE 内容写入项目根 AGENTS.md（幂等三态）：
 * - 根无 AGENTS.md → 创建并写入（guide 即正文，新项目零指令自动加载"脑"）；
 * - 已有 → 追加独立二级节（## SwarmOps Agent Guide），不覆盖既有内容；
 * - 追加前检查同名节（## SwarmOps Agent Guide）已存在 → 跳过不重复写。
 * UTF-8 无 BOM（Node utf8 默认），写后回读验证中文锚点完好，失败抛错（init 退出 1）。
 * 编码铁律：显式无 BOM 写入 + 回读校验，禁止任何编码推断改写。
 */
/** 根指引专用身份/内容快照；不是文件锁或原子 CAS。 */
function sameGuideFileSnapshot(file: string, fd: number): Buffer {
  const opened = fstatSync(fd, { bigint: true });
  const matches = (): boolean => {
    const current = lstatSync(file, { bigint: true });
    return current.isFile() && current.dev === opened.dev && current.ino === opened.ino;
  };
  if (!matches()) throw new Error('--guide-to-root：根文件身份已变化，保留现场。');
  const bytes = readFileSync(file);
  if (!matches() || BigInt(bytes.length) !== fstatSync(fd, { bigint: true }).size) {
    throw new Error('--guide-to-root：读取期间根文件发生变化，保留现场。');
  }
  return bytes;
}

/** 已有用户文件的可预测编码错误须在写前拒绝，不猜测或改写编码。 */
function validateGuideBytes(bytes: Buffer): void {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw new Error('--guide-to-root：已有根文件带 UTF-8 BOM，未写入。');
  if (!bytes.equals(Buffer.from(bytes.toString('utf8'), 'utf8'))) throw new Error('--guide-to-root：已有根文件不是完整 UTF-8，未写入。');
}

function writeGuideToRoot(rootAgentsFile: string, guideText: string): GuideToRootResult {
  const GUIDE_SECTION_HEADER = '## SwarmOps Agent Guide';
  // 统一形态：无论创建还是追加，guide 正文都包裹在独立二级节下——重跑判定只看节标记，幂等无歧义
  const sectionBlock = `${GUIDE_SECTION_HEADER}\n${guideText}`;

  if (!existsSync(rootAgentsFile)) {
    try {
      writeFileSync(rootAgentsFile, sectionBlock, { encoding: 'utf8', flag: 'wx' });
      verifyGuideRootWrite(rootAgentsFile, guideText);
      return { action: 'created' };
    } catch (error) {
      console.error('--guide-to-root：新建或校验失败，保留现场，不自动删除或覆盖新根文件。');
      throw error;
    }
  }

  const observed = lstatSync(rootAgentsFile, { bigint: true });
  if (!observed.isFile()) throw new Error('--guide-to-root：已有根路径不是普通文件，未写入。');
  const original = readFileSync(rootAgentsFile);
  const afterRead = lstatSync(rootAgentsFile, { bigint: true });
  if (!afterRead.isFile() || afterRead.dev !== observed.dev || afterRead.ino !== observed.ino || afterRead.size !== BigInt(original.length) || afterRead.mtimeNs !== observed.mtimeNs || afterRead.ctimeNs !== observed.ctimeNs) throw new Error('--guide-to-root：只读检查期间根文件已变化，未写入。');
  validateGuideBytes(original);
  const existing = original.toString('utf8');
  const firstGuideHeading = guideText.split('\n').find((line) => line.startsWith('## '))?.trim() ?? '';
  if (
    existing.split('\n').some((line) => line.trim() === GUIDE_SECTION_HEADER) ||
    (firstGuideHeading.includes('SwarmOps') && existing.includes(firstGuideHeading))
  ) {
    return { action: 'skipped' };
  }
  const fd = openSync(rootAgentsFile, 'r+');
  let failed = false;
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (opened.dev !== observed.dev || opened.ino !== observed.ino || opened.mtimeNs !== afterRead.mtimeNs || opened.ctimeNs !== afterRead.ctimeNs || !sameGuideFileSnapshot(rootAgentsFile, fd).equals(original)) throw new Error('--guide-to-root：取得写入句柄后根文件已变化，未追加。');
    const separator = existing.endsWith('\n') ? (existing.endsWith('\n\n') ? '' : '\n') : '\n\n';
    const suffix = Buffer.from(`${separator}${sectionBlock}`, 'utf8');
    const expected = Buffer.concat([original, suffix]);
    let attempted = false;
    try {
      if (!sameGuideFileSnapshot(rootAgentsFile, fd).equals(original)) throw new Error('--guide-to-root：写前内容已变化，未追加。');
      attempted = true;
      for (let offset = 0; offset < suffix.length;) {
        const written = writeSync(fd, suffix, offset, suffix.length - offset, original.length + offset);
        if (written <= 0) throw new Error('--guide-to-root：追加未取得写入进展。');
        offset += written;
      }
      verifyGuideRootWrite(rootAgentsFile, guideText);
      if (!sameGuideFileSnapshot(rootAgentsFile, fd).equals(expected)) throw new Error('--guide-to-root：回读内容与本次追加不一致。');
      return { action: 'appended' };
    } catch (error) {
      if (attempted) {
        try {
          const current = sameGuideFileSnapshot(rootAgentsFile, fd);
          const length = current.length - original.length;
          if (length < 0 || length > suffix.length || !current.subarray(0, original.length).equals(original) || !current.subarray(original.length).equals(suffix.subarray(0, length))) {
            throw new Error('--guide-to-root：存在非本次写入内容，拒绝自动截断。');
          }
          if (length > 0) ftruncateSync(fd, original.length);
          if (!sameGuideFileSnapshot(rootAgentsFile, fd).equals(original)) throw new Error('--guide-to-root：恢复回读不一致。');
          console.error('--guide-to-root：失败后已恢复原始字节。');
        } catch {
          console.error('--guide-to-root：恢复未完成，检测到冲突或无法安全恢复；保留现场，原始错误如下。');
        }
      }
      throw error;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try { closeSync(fd); } catch (error) {
      if (!failed) throw error;
      console.error('--guide-to-root：关闭文件失败，保留原始错误。');
    }
  }
}

/** --guide-to-root 写后回读验证：无 BOM + 中文锚点完好（编码铁律落地），失败抛错 */
function verifyGuideRootWrite(rootAgentsFile: string, guideText: string): void {
  const buf = readFileSync(rootAgentsFile);
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    throw new Error(`--guide-to-root 回读验证失败：${rootAgentsFile} 带 UTF-8 BOM（要求无 BOM）`);
  }
  const anchors = extractChineseAnchors(guideText);
  const text = buf.toString('utf8');
  for (const anchor of anchors) {
    if (!text.includes(anchor)) {
      throw new Error(`--guide-to-root 回读验证失败：中文锚点丢失「${anchor.slice(0, 15)}…」（${rootAgentsFile}）`);
    }
  }
}

/**
 * cmdInit：建 .agents/ 骨架 + 填充模板（3.5b）。
 * 模板来源：包内 templates/*.tmpl（3.5a 交付：PLAN.md.tmpl/AGENT_GUIDE.md.tmpl/HANDOFF.md.tmpl），
 * 复制进 .agents/ 并填充 {{PROJECT_NAME}} 等占位符；templates 缺失时 PLAN.md 退回内置模板。
 * 幂等：按目标逐项补缺，任何已有文件一律不覆盖；根指引选项每次独立兑现。
 * 3.5c：--guide-to-root 时 AGENT_GUIDE 内容额外写入项目根 AGENTS.md（幂等三态，见 writeGuideToRoot）。
 */
async function cmdInit(args: string[]): Promise<number> {
  let guideToRoot = false;
  const positional: string[] = [];
  for (const arg of args) {
    if (arg === '--guide-to-root') guideToRoot = true;
    else if (arg.startsWith('--')) {
      console.error(`init：未知参数 ${arg}（仅支持 --guide-to-root）`);
      return 2;
    } else positional.push(arg);
  }
  if (positional.length > 1) {
    console.error('init：至多一个目录参数');
    return 2;
  }
  const targetDir = resolve(positional[0] ?? '.');
  const agentsDir = join(targetDir, '.agents');
  const planFile = join(agentsDir, 'PLAN.md');

  // 目录骨架（recursive 幂等）
  for (const dir of [agentsDir, join(agentsDir, 'session'), join(agentsDir, 'plans'), join(agentsDir, 'sessions'), join(agentsDir, 'audit')]) {
    mkdirSync(dir, { recursive: true });
  }
  // 空目录占位（sessions/ 暂无内容）
  writeNewFile(join(agentsDir, 'sessions', '.gitkeep'), '');
  // 目录说明
  writeNewFile(join(agentsDir, 'README.md'), AGENTS_README);

  // 模板填充（3.5b）：优先包内 templates/，缺失退回内置 PLAN 模板；
  // docs/PLAYBOOK.md 按源文件原样随模板落盘 .agents/（只作原理参考；执行入口以 skills/ 三件套为主）；
  // AGENT_GUIDE 的 {{PLAYBOOK_PATH}} 指向该副本，缺源不阻塞 init。
  const templatesDir = resolveTemplatesDir();
  const templates = listTemplates(templatesDir);
  const values = builtinTemplateValues(targetDir, agentsDir);
  const written: string[] = [];
  const unknownKeyReport = new Map<string, string[]>(); // 文件 → 未填充键

  const playbookSource = join(dirname(templatesDir), 'docs', 'PLAYBOOK.md');
  if (existsSync(playbookSource)) {
    if (writeNewFile(join(agentsDir, 'PLAYBOOK.md'), readFileSync(playbookSource, 'utf8'))) {
      written.push('PLAYBOOK.md');
    }
  }

  if (templates.length > 0) {
    // AGENT_GUIDE 单独落位（模板注释合同，3.5a）：项目根有 AGENTS.md → 落独立片段
    // .agents/AGENT_GUIDE.md 供手工拼接（init 不自动改用户根文件）；根无 → 直接创建
    // .agents/AGENTS.md（新项目零根文件侵入，AGENT_GUIDE 内容即该文件正文）。
    const guideTemplate = templates.find((t) => t.dest === 'AGENT_GUIDE.md');
    for (const template of templates) {
      if (template === guideTemplate) continue;
      const destFile = join(agentsDir, template.dest);
      const raw = readFileSync(template.src, 'utf8');
      const filled = fillTemplate(raw, values);
      if (writeNewFile(destFile, filled.text)) {
        written.push(template.dest);
        if (filled.unknownKeys.length > 0) unknownKeyReport.set(template.dest, filled.unknownKeys);
      }
    }
    if (guideTemplate !== undefined) {
      const filledGuide = fillTemplate(readFileSync(guideTemplate.src, 'utf8'), values);
      const rootAgentsFile = join(targetDir, 'AGENTS.md');
      const guideDest = existsSync(rootAgentsFile) ? 'AGENT_GUIDE.md' : 'AGENTS.md';
      if (writeNewFile(join(agentsDir, guideDest), filledGuide.text)) {
        written.push(guideDest);
        if (filledGuide.unknownKeys.length > 0) unknownKeyReport.set(guideDest, filledGuide.unknownKeys);
      }
      // 3.5c --guide-to-root：AGENT_GUIDE 内容自动写入项目根 AGENTS.md（幂等三态）；
      // .agents/ 落位行为不变（.agents/AGENTS.md 或独立片段），根文件写入是增量能力
      if (guideToRoot) {
        const rootResult = writeGuideToRoot(rootAgentsFile, filledGuide.text);
        switch (rootResult.action) {
          case 'created':
            console.log(`  根 AGENTS.md 已创建并写入 AGENT_GUIDE 内容（--guide-to-root）`);
            break;
          case 'appended':
            console.log(`  根 AGENTS.md 已追加独立二级节「## SwarmOps Agent Guide」（--guide-to-root）`);
            break;
          case 'skipped':
            console.log(`  根 AGENTS.md 已含「## SwarmOps Agent Guide」节——跳过，不重复写入（--guide-to-root 幂等）`);
            break;
          default:
            break; // failed：错误已在 writeGuideToRoot 内抛出
        }
      }
    }
  }
  if (!existsSync(planFile)) {
    const planTemplate = templates.find((t) => t.dest === 'PLAN.md');
    const planBody =
      planTemplate !== undefined
        ? fillTemplate(readFileSync(planTemplate.src, 'utf8'), values).text
        : PLAN_TEMPLATE;
    writeNewFile(planFile, planBody);
  }

  console.log(`已生成 .agents/ 骨架于 ${agentsDir}`);
  console.log(`  .agents/PLAN.md     流水线计划（${templates.some((t) => t.dest === 'PLAN.md') ? 'templates/PLAN.md.tmpl 填充' : '内置模板，先填空'}）`);
  if (written.includes('PLAYBOOK.md')) {
    console.log('  .agents/PLAYBOOK.md 原理参考（docs/PLAYBOOK.md 副本；执行合同以已加载三 skill 为准）');
  } else if (!existsSync(join(agentsDir, 'PLAYBOOK.md'))) {
    console.log(`  ! 未发现 ${playbookSource}——.agents/ 无方法论副本，AGENT_GUIDE 指针待手指向`);
  }
  for (const name of written.filter((n) => !['PLAN.md', 'PLAYBOOK.md', 'AGENT_GUIDE.md', 'AGENTS.md'].includes(n))) {
    console.log(`  .agents/${name.padEnd(19)} templates/${name}.tmpl 填充`);
  }
  if (written.includes('AGENTS.md')) {
    console.log('  .agents/AGENTS.md   本地指引（根尚无 AGENTS.md；子目录指引不保证自动加载，须人工核对根指引及加载）');
  } else if (written.includes('AGENT_GUIDE.md')) {
    console.log(
      guideToRoot
        ? '  .agents/AGENT_GUIDE.md  新会话指引片段（项目根 AGENTS.md 已由 --guide-to-root 追加独立节，本副本供手工合并）'
        : '  .agents/AGENT_GUIDE.md  新会话指引片段（项目根已有 AGENTS.md——按模板注释手工拼接，init 不改根文件）',
    );
  }
  for (const [file, keys] of unknownKeyReport) {
    console.log(`  ! .agents/${file} 有待手填占位符：${keys.join(', ')}（init 不猜测值）`);
  }
  console.log('  .agents/README.md   目录职责说明');
  console.log('  .agents/session/    交接档目录（收口产物）');
  console.log('  .agents/plans/      批次计划与决策记录');
  console.log('  .agents/sessions/   会话登记');
  console.log('  .agents/audit/      本机审计产物（可能敏感）；.agents/ 默认本机留存、不入库，init 不自动修改接入项目 .gitignore');
  if (templates.length === 0) {
    console.log(`  （未发现模板目录 ${templatesDir}——PLAN.md 用内置模板；无 AGENT_GUIDE，不生成指引，即使指定 --guide-to-root 也不补造；请核源码 templates/）`);
  }
  console.log('');
  console.log('下一步（接入前提分别核对，无耗时保证）：');
  console.log('  1. 手工部署并按角色加载 batch-dispatch-dsh / session-log-watch-dsh / session-handoff；init 不装技能、不注册 MCP；');
  console.log('  2. 确认 DSH 已识别真实 cwd 工作区，注册先预览、人工核对并另获宿主改动授权，确认宿主加载；');
  console.log('  3. 填 PLAN.md 的 <尖括号>/{{占位符}}，保留未知业务值待手填；根指引与子目录加载须人工核对；');
  console.log('  4. 授权范围内按技能执行；PLAYBOOK 只作原理参考，完全控制不是安全沙箱，上下文不隔离文件/进程。');
  return 0;
}

/** ============ swarmops register ============ */

/**
 * DSH MCP 注册配置文件路径（OB2.1）。
 *
 * 旧实现硬编码 `%APPDATA%\dsh-desktop\harness\profiles\web\cordis.patch.yml`，
 * 不读 `DSH_PROFILE`/`DSH_PROFILE_DIR`（OB1 §2.1 实测）。换 profile 时条目会写进
 * **别的 profile**——用户看到"注册成功"但插件不生效。现在改由统一运行上下文解析：
 * SWARMOPS_PROFILE_DIR > DSH_PROFILE_DIR > <harness>/profiles/<DSH_PROFILE> > 默认布局。
 *
 * 保留此函数作为唯一出口（供 register 与将来子命令复用），实现只做一次解析。
 */
function resolveDshPatchFile(): string {
  return resolveRuntimeContext().patchFile.path;
}

/**
 * dist/mcp/server.js 绝对路径推导（MCP server 启动形态 = <宿主运行时> <dist>/mcp/server.js，stdio）。
 * CLI 编译产物在 dist/cli.js，server 在 dist/mcp/server.js；源码态运行时给出构建提示。
 */
function resolveServerJs(): { path: string; exists: boolean; needsBuild: boolean } {
  const here = dirname(fileURLToPath(import.meta.url)); // <包根>/dist
  const pkgRoot = dirname(here);
  const serverJs = join(pkgRoot, 'dist', 'mcp', 'server.js');
  const exists = existsSync(serverJs);
  return { path: serverJs, exists, needsBuild: !exists };
}

/**
 * MCP 注册条目 YAML 文本（OB2.3 方案 A：显式解释器 + ELECTRON_RUN_AS_NODE + 宿主定位值）。
 *
 * 实现在 `core/runtime.ts`（`buildMcpEntryText`），此处只做**向后兼容的再导出**：
 * 既有测试与调用方按 `buildMcpEntryText(path, version)` 两参调用，行为改为"用当前进程的
 * 启动合同"，语义仍是"给我一个能跑起来的条目"。需要显式控制时直接调 runtime 版本。
 *
 * 关键变更（相对旧版 `command: node`）：OB1/OB1b 实测裸 `node` 走系统 PATH，干净机器没有；
 * 而宿主 `failOnStartupError` 默认 false ⇒ 宿主照常启动、工具静默缺失。
 */
export function buildMcpEntryText(serverJsPath: string, version: string): string {
  return buildMcpEntryTextFromRuntime(serverJsPath, version);
}

/** 条目文本按指定缩进整块缩进（顶层条目 0 缩进 → insert 列表内条目缩进） */
function indentBlock(block: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return block
    .split('\n')
    .map((line) => (line === '' ? line : pad + line))
    .join('\n');
}

/** 只拼接编辑范围，不重写原行尾；混合 LF/CRLF 取编辑起点行、再取最近前行的行尾。 */
function editRegisterLines(text: string, start: number, count: number, replacement: string[]): string {
  const lines = text.split('\n');
  const offsetOf = (index: number): number => {
    let offset = 0;
    for (let i = 0; i < index && i < lines.length; i++) offset += lines[i].length + (i < lines.length - 1 ? 1 : 0);
    return offset;
  };
  let eol = '\n';
  // 优先使用编辑边界这一行已有的换行；EOF 则向前找最近的换行。
  const nearby = Math.min(start, lines.length - 2);
  if (nearby >= 0) eol = lines[nearby].endsWith('\r') ? '\r\n' : '\n';
  const begin = offsetOf(start);
  const end = offsetOf(start + count);
  const prefix = text.slice(0, begin);
  const suffix = text.slice(end);
  const separator = start >= lines.length && prefix !== '' && !prefix.endsWith('\n') ? eol : '';
  const trailing = start + count < lines.length ? eol : '';
  return prefix + separator + replacement.join(eol) + trailing + suffix;
}

/** 有限 block-insert 文本检查；不等于通用 YAML 语义解析。 */
function registerLayout(text: string): { lines: string[]; insert: number; end: number; indent: number; target: number } {
  const lines = text.split('\n');
  const fail = (reason: string): never => { throw new Error(`register：无法安全定位配置编辑区域（${reason}），未写入。`); };
  const first = lines.find((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));
  if (first !== undefined && !first.startsWith('- ')) fail('仅支持顶层 block 列表');
  if (lines.some((line) => /^-\s*[\[{]/.test(line))) fail('顶层 flow 结构不在安全编辑范围');
  const heads = lines.flatMap((line, index) => /^-\s+(?:insert|'insert'|"insert")\s*:/.test(line) ? [index] : []);
  if (heads.length > 1) fail('存在多个 insert 候选');
  const targets: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:-\s+)?(?:"id"|'id')\s*:/.test(lines[i])) fail('quoted id key 不在安全编辑范围');
    if (/^\s*id\s*:\s*['"]?mcp-swarmops(?:['"]?\s*(?:#.*)?)$/.test(lines[i])) fail('目标 id 不是可定位的首 key');
    if (/^\s*-\s*[\[{].*\bmcp-swarmops\b/.test(lines[i])) fail('flow 目标需要人工核对');
    if (/^\s*-\s+id\s*:\s*['"]?mcp-swarmops(?:['"]?\s*(?:#.*)?)$/.test(lines[i])) {
      if (!/^\s*- id: mcp-swarmops\s*$/.test(lines[i])) fail('目标 id 的文本形式不受支持');
      targets.push(i);
    }
  }
  if (targets.length > 1) fail('存在多个 mcp-swarmops 目标');
  const insert = heads[0] ?? -1;
  const target = targets[0] ?? -1;
  if (insert < 0) {
    if (target >= 0) fail('目标不在可定位的 insert 列表');
    return { lines, insert, end: lines.length, indent: 4, target };
  }
  if (!/^- insert:\s*$/.test(lines[insert])) fail('insert 不是明确的 block 列表头');
  let end = insert + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() === '' || line.trimStart().startsWith('#')) { end++; continue; }
    const spaces = line.length - line.trimStart().length;
    if (spaces <= 1) {
      if (spaces !== 0 || !line.startsWith('- ')) fail('insert 边界不明确');
      break;
    }
    end++;
  }
  let indent = 4;
  let sampled = false;
  for (let i = insert + 1; i < end; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (/^\s*\t/.test(line)) fail('编辑区域含 tab 缩进');
    const spaces = line.length - line.trimStart().length;
    if (!sampled) {
      if (!/^ +-\s+\S/.test(line)) fail('insert 的值不是列表');
      indent = spaces;
      sampled = true;
    }
    if (spaces === indent && /^ +-\s*[\[{]/.test(line)) fail('直接列表 flow 项不在安全编辑范围');
    if (spaces < indent || (spaces === indent && !/^ +-\s+\S/.test(line))) fail('直接列表层无法唯一定位');
    if (spaces === indent && /^ +- id:/.test(line) && !/^ +- id: [A-Za-z0-9_.-]+\s*$/.test(line)) fail('直接列表 id 需要人工核对');
  }
  if (target >= 0 && !(target > insert && target < end && lines[target].length - lines[target].trimStart().length === indent)) fail('目标不在唯一直接列表层');
  return { lines, insert, end, indent, target };
}

/**
 * 把 MCP 条目插入 cordis.patch.yml 文本（只做文本级拼接，不引 YAML 库；写后回读验证兜底）：
 * - 已含 mcp-swarmops 条目 → 返回 null（由调用方走幂等分支）；
 * - 有 `- insert:` 条目 → 在其插入列表尾部追加（列表内条目缩进取样，缺省 4 空格）；
 * - 无 `- insert:` → 在首个顶层条目之前新建整个 insert 块。
 */
export function insertMcpEntryIntoText(text: string, entryBlock: string): { text: string; insertedLines: number; mode: 'insert-list' | 'new-insert' } | null {
  const { lines, insert, end, indent, target } = registerLayout(text);
  if (target >= 0) return null;
  if (insert >= 0) {
    const entryLines = indentBlock(entryBlock, indent).split('\n');
    return { text: editRegisterLines(text, end, 0, entryLines), insertedLines: entryLines.length, mode: 'insert-list' };
  }

  // 无 insert 条目：在首个顶层条目（非注释的 "- " 行）之前插入完整 insert 块；全文只有注释/空行时追加末尾
  let anchor = lines.findIndex((line) => !line.trimStart().startsWith('#') && line.trimStart().startsWith('- '));
  if (anchor < 0) anchor = lines.length;
  const insertBlock = [`- insert:`, indentBlock(entryBlock, 4)].join('\n');
  const entryLines = insertBlock.split('\n');
  return { text: editRegisterLines(text, anchor, 0, entryLines), insertedLines: entryLines.length, mode: 'new-insert' };
}

/** 中文锚点提取（写后回读验证用）：含非 ASCII 字符的行截片段，最多 8 条 */
function extractChineseAnchors(text: string): string[] {
  const anchors: string[] = [];
  for (const line of text.split('\n')) {
    if (anchors.length >= 8) break;
    if (/[^\x00-\x7F]/.test(line) && line.trim() !== '') {
      anchors.push(line.trim().slice(0, 30));
    }
  }
  return anchors;
}

/**
 * S2 反哺：原地替换既有 mcp-swarmops 条目块（--force 热升级路径）。
 * 定位规则与 insertMcpEntryIntoText 的"已存在"判定同源：从 `- id: mcp-swarmops`
 * 行起，回吞紧邻的 swarmops 版本注释行（若有），到下一个同缩进任意序列项行、
 * insert 列表结束（缩进≤1 的顶层行）或 EOF 止——整块替换为新条目。
 * 未命中返回 null（调用方走插入分支）。
 */
export function replaceMcpEntryInText(text: string, entryBlock: string): { text: string; replacedLines: number } | null {
  const { lines, target: startIdx, end: regionEnd, indent: entryIndent } = registerLayout(text);
  if (startIdx < 0) return null;
  let blockStart = startIdx;
  const prev = lines[startIdx - 1];
  if (prev !== undefined && prev.trim().startsWith('# swarmops v') && prev.length - prev.trimStart().length === entryIndent) blockStart--;
  let endIdx = regionEnd;
  for (let i = startIdx + 1; i < regionEnd; i++) {
    if (/^ +-\s+\S/.test(lines[i]) && lines[i].length - lines[i].trimStart().length === entryIndent) { endIdx = i; break; }
  }
  while (endIdx > startIdx + 1 && (lines[endIdx - 1].trim() === '' || lines[endIdx - 1].trimStart().startsWith('#'))) endIdx--;
  const newLines = indentBlock(entryBlock, entryIndent).split('\n');
  return { text: editRegisterLines(text, blockStart, endIdx - blockStart, newLines), replacedLines: newLines.length };
}

/** register 私有快照；不与 init/W3 的尾部撤回逻辑共用。 */
interface RegisterSnapshot {
  stat: BigIntStats;
  bytes: Buffer;
}

/** 已观察到变化/不稳定时，禁止把一次重读当作恢复授权。 */
class RegisterConflictError extends Error {}

function registerError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

function sameRegisterIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino
    && a.birthtimeNs === b.birthtimeNs && a.mode === b.mode
    && a.uid === b.uid && a.gid === b.gid && a.nlink === b.nlink;
}

function sameRegisterStat(a: BigIntStats, b: BigIntStats): boolean {
  // 读取可能改变 atime，故不比较它；时间精度仍受文件系统限制，不能证明不存在 ABA。
  return sameRegisterIdentity(a, b) && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function registerPathStat(filePath: string): BigIntStats {
  let stat: BigIntStats;
  try { stat = lstatSync(filePath, { bigint: true }); } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') {
      throw new RegisterConflictError(`路径已消失/不可定位，保留现场：${filePath}；${registerError(err).message}`, { cause: err });
    }
    throw err;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new RegisterConflictError(`不是可编辑的普通文件（拒绝末级 symlink/目录）：${filePath}`);
  return stat;
}

/** 显式 position 读取，避免 readFileSync(fd) 的共享游标副作用；读取前后交叉核对路径/句柄。 */
function readRegisterFdSnapshot(filePath: string, fd: number): RegisterSnapshot {
  const pathBefore = registerPathStat(filePath);
  const before = fstatSync(fd, { bigint: true });
  if (!sameRegisterStat(pathBefore, before)) throw new RegisterConflictError(`路径/句柄身份或元信息不一致：${filePath}`);
  const length = Number(before.size);
  if (!Number.isSafeInteger(length) || length < 0) throw new Error(`文件长度超出可精确读取范围：${filePath}`);
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const n = readSync(fd, bytes, offset, length - offset, offset);
    if (!Number.isInteger(n) || n <= 0 || n > length - offset) throw new RegisterConflictError(`读取未完成或进展异常：${filePath}`);
    offset += n;
  }
  if (readSync(fd, Buffer.alloc(1), 0, 1, length) !== 0) throw new RegisterConflictError(`读取期间文件长度变化：${filePath}`);
  const after = fstatSync(fd, { bigint: true });
  const pathAfter = registerPathStat(filePath);
  if (!sameRegisterStat(before, after) || !sameRegisterStat(after, pathAfter)) throw new RegisterConflictError(`读取期间文件身份/元信息变化：${filePath}`);
  return { stat: after, bytes };
}

/** 只读打开；close 仅尝试一次，失败时不重关可能已被复用的 fd。 */
function readRegisterSnapshot(filePath: string): RegisterSnapshot {
  const before = registerPathStat(filePath);
  const fd = openSync(filePath, 'r');
  let snapshot: RegisterSnapshot | undefined;
  let failure: Error | undefined;
  try {
    snapshot = readRegisterFdSnapshot(filePath, fd);
    if (!sameRegisterStat(before, snapshot.stat)) throw new RegisterConflictError(`打开期间文件变化：${filePath}`);
  } catch (err) {
    failure = registerError(err);
  } finally {
    try { closeSync(fd); } catch (err) {
      failure = failure === undefined ? registerError(err)
        : new Error(`${failure.message}；只读句柄关闭失败：${registerError(err).message}`, { cause: failure });
    }
  }
  if (failure !== undefined) throw failure;
  return snapshot!;
}

function assertRegisterSnapshot(actual: RegisterSnapshot, expected: RegisterSnapshot): void {
  if (!sameRegisterStat(actual.stat, expected.stat) || !actual.bytes.equals(expected.bytes)) {
    throw new RegisterConflictError('原快照已变化，原预览已失效；不刷新基线、不覆盖外部更新。');
  }
}

/** 严格接受无 BOM/NUL 的 UTF-8 字节，不猜测或转码；合法 U+FFFD 可往返，不误拒。 */
function decodeRegisterBytes(bytes: Buffer): string {
  if ((bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    || (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    throw new Error('输入带 UTF-8/UTF-16 BOM；要求无 BOM 的严格 UTF-8，拒绝自动转码。');
  }
  if (bytes.includes(0)) throw new Error('输入含 NUL（可能是 UTF-16 等编码），拒绝写入；请人工核对编码。');
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error('输入不是合法完整的 UTF-8（含非法/截断序列），拒绝自动转码。');
  return text;
}

/** 只证明普通文件可完整读取，不执行/import，也不证明构建新鲜度。 */
function requireRegisterServerFile(serverPath: string): void {
  try { readRegisterSnapshot(serverPath); } catch (err) {
    throw new Error(`server 不是稳定可读的普通文件：${serverPath}；请人工核对构建产物（不证明为最新构建）：${registerError(err).message}`, { cause: err });
  }
}

/** 正常短写继续，异常/零进展立即失败；所有写均为显式位置，不以 w 模式截断目标。 */
function writeRegisterBytes(fd: number, bytes: Buffer): void {
  let offset = 0;
  while (offset < bytes.length) {
    const n = writeSync(fd, bytes, offset, bytes.length - offset, offset);
    if (!Number.isInteger(n) || n <= 0 || n > bytes.length - offset) throw new Error(`写入零进展或非法返回值（已完成 ${offset}/${bytes.length} 字节）`);
    offset += n;
  }
}

/** 唯一名由调用方生成；wx 碰撞不重试，不覆盖/删除任何备份。 */
function createRegisterBackup(backupFile: string, originalBytes: Buffer): void {
  let fd: number | undefined;
  let created = false;
  let writtenStat: BigIntStats | undefined;
  let failure: Error | undefined;
  try {
    fd = openSync(backupFile, 'wx', 0o600);
    created = true;
    writeRegisterBytes(fd, originalBytes);
    writtenStat = fstatSync(fd, { bigint: true });
  } catch (err) {
    failure = registerError(err);
  } finally {
    if (fd !== undefined) {
      const closingFd = fd;
      fd = undefined;
      try { closeSync(closingFd); } catch (err) {
        failure = failure === undefined ? registerError(err)
          : new Error(`${failure.message}；备份关闭失败：${registerError(err).message}`, { cause: failure });
      }
    }
  }
  if (failure === undefined) {
    try {
      const backup = readRegisterSnapshot(backupFile);
      if (!sameRegisterStat(writtenStat!, backup.stat) || !backup.bytes.equals(originalBytes)) throw new Error('备份关闭后回读身份/元信息/完整字节不一致');
    } catch (err) { failure = registerError(err); }
  }
  if (failure !== undefined) {
    throw new Error(`备份失败：${failure.message}；${created ? '本次备份无效，残留保留、不可据此恢复' : '未成功创建本次备份，碰撞时既有文件未覆盖'}：${backupFile}`, { cause: failure });
  }
}

/** TTY 交互确认输入源（测试注入口；生产环境未设置时走 process.stdin，行为零变化） */
export interface TtyConfirmIO {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  isTTY: boolean;
}

/** 默认 TTY 输入源 = 真实 stdin/stdout（生产路径唯一形态，测试用 SWARMOPS_TTY_INPUT 覆盖） */
function resolveTtyIO(): TtyConfirmIO {
  const injected = process.env['SWARMOPS_TTY_INPUT'];
  if (injected !== undefined && injected !== '') {
    // 测试注入形态：'y'/'n'——把一行文本变成可读流，喂给 readline（模拟 TTY 回答）
    return {
      input: Readable.from([`${injected}\n`]),
      output: process.stdout,
      isTTY: true, // 注入即视为交互环境（测试模拟 TTY 回答路径）
    };
  }
  return { input: process.stdin, output: process.stdout, isTTY: process.stdin.isTTY === true };
}

/**
 * TTY 问答式确认（--write 默认路径；3.5c：y/n 形态）：
 * 提示"写入 SwarmOps 条目？(y/n)"——y/yes → 写入；n 或其他任意输入 → 拒绝。
 * 非交互无 --yes 时由调用方拒绝（保持 3.5b 行为）。
 */
async function confirmViaTTY(prompt: string): Promise<boolean> {
  const io = resolveTtyIO();
  return new Promise((resolveConfirm) => {
    const rl = createInterface({ input: io.input, output: io.output });
    rl.question(prompt, (answer) => {
      rl.close();
      const normalized = answer.trim().toLowerCase();
      resolveConfirm(normalized === 'y' || normalized === 'yes');
    });
  });
}

/**
 * cmdRegister：默认输出注册预览与源码接入指引（零写入）；先预览、人工核对。
 * B 源码/测试候选已写、未独立审查/未运行验收/未部署生效：确认 → server校验 → 唯一wx备份关闭回读 → 同fd定位写/truncate/全文身份核验。
 * 仅全写及truncate成功、普通后验读失败，续核同身份/元信息与完整pending（有可信post还比post）才准一次恢复，成功仍exit1；异常/冲突/不稳/消失/身份不明不恢复，不补关重开。
 * 预览/skip/拒绝不要求server可用；有限布局不是锁/CAS/事务/无条件回滚或fsync/断电保证，TOCTOU/ABA/恶意换链局限仍在；C只同步说明、不改算法。
 */
async function cmdRegister(args: string[]): Promise<number> {
  let write = false;
  let yes = false;
  let force = false;
  for (const arg of args) {
    if (arg === '--write') write = true;
    else if (arg === '--yes') yes = true;
    else if (arg === '--force') force = true;
    else {
      console.error(`register：未知参数 ${arg}（仅支持 --write、--yes、--force）`);
      return 2;
    }
  }

  const server = resolveServerJs();
  const runtimeCtx = resolveRuntimeContext();
  const patchFile = runtimeCtx.patchFile.path;
  const entryBlock = buildMcpEntryText(server.path, SWARMOPS_VERSION);

  console.log('SwarmOps · DSH MCP 注册配置（OB2.3 方案 A：显式解释器 + ELECTRON_RUN_AS_NODE）');
  console.log('');
  console.log(`宿主配置文件：${patchFile}`);
  console.log(`路径来源：${runtimeCtx.profileDir.source}（不再硬编码 profiles\\web）`);
  console.log(`文件状态：${existsSync(patchFile) ? '已存在' : '未发现——新机器需先安装 DSH 桌面端并启动过一次'}`);
  console.log(`server 入口：${server.path}`);
  console.log(`解释器：${runtimeCtx.launch.executable}（运行时 ${runtimeCtx.launch.runtime}）`);
  console.log(`依据：${runtimeCtx.launch.reason}`);
  if (!server.exists) {
    console.log('  ! dist/mcp/server.js 不存在——请先 npm run build（或重装 swarmops 包）');
  }
  console.log('');
  console.log('为什么不再写 `command: node`（OB1/OB1b 实测）：');
  console.log('  裸 node 在 Windows 上走系统 PATH，干净机器没有 Node 时 spawn 直接失败；');
  console.log('  而宿主 failOnStartupError 默认 false ⇒ 宿主照常启动、十个工具静默缺失，日志里只有一条 warn。');
  console.log('  本条目改为写死当前宿主运行时（Electron 宿主另带 ELECTRON_RUN_AS_NODE=1），零系统依赖。');
  for (const warning of runtimeCtx.launch.warnings) console.log(`  ! ${warning}`);
  console.log('');
  console.log('把以下条目加进宿主配置文件顶部的 `- insert:` 列表（无则新建一个）：');
  console.log('');
  for (const line of indentBlock(entryBlock, 4).split('\n')) {
    console.log(line);
  }
  console.log('');
  console.log('粘贴指引：条目插入 `- insert:` 之后、下一个顶层 `- id:` 之前，缩进与既有 mcp- 条目对齐');
  console.log('         （4 空格起，config 内层再缩 2）；serverName 即会话内工具前缀（mcp__swarmops__*）。');
  console.log('');
  console.log('重复注册提醒（OB2.8）：');
  const legacy = detectLegacyRegistration(patchFile);
  if (!legacy.readable) {
    console.log(`  [无法核实] ${legacy.unreadableReason}`);
  } else if (legacy.present) {
    console.log(`  [已存在] 第 ${legacy.lines.join(', ')} 行有手写 mcp-swarmops 条目——register 幂等，不会重复写入；`);
    console.log('           升级条目请加 --force（原地替换并更新版本注释）。register 不会删除你的旧条目。');
  } else {
    console.log('  [无] 未发现手写的 mcp-swarmops 条目。');
  }
  console.log('');
  console.log('源码接入指引（0.1.0 候选，仅 GitHub 开发预览，无耗时保证）：');
  console.log('  1. 源码安装：git clone https://github.com/linmeibao/swarmops.git → npm install → npm run build → npm link；');
  console.log('     尚未发布 npm/npx 分发；Node 声明 >=20.19，最低版本/冷安装/跨平台未验证，证据主要为 Windows 桌面 DSH；');
  console.log('  2. 手工部署并按角色加载 batch-dispatch-dsh / session-log-watch-dsh / session-handoff；PLAYBOOK 只作原理参考；');
  console.log('  3. 在 DSH 识别真实项目根 cwd 工作区，不猜 workspace UUID，不假定任意子目录自动映射；');
  console.log('  4. 注册先预览、人工核对：检查 server 产物、宿主路径和 YAML；注册与宿主加载分立确认，宿主改动/重启另获授权；');
  console.log('     B 源码/测试候选已写，未独立审查/未运行验收/未部署生效；有限布局、稳定普通文件/严格 UTF-8（保留合法 U+FFFD）/局部换行与未改区保字节、唯一 wx 备份关闭回读；');
  console.log('     同 fd 定位短写循环+truncate+全文/身份核验；仅完整写入且 truncate 成功、普通后验读失败，续核同身份/元信息与完整 pending（有可信 post 还比 post）才准一次条件恢复，成功仍 exit 1；部分写/截断异常、冲突/不稳/消失/身份不明不恢复，不补关重开；');
  console.log('     预览/skip/拒绝不要求 server 可用，真正需写必须校验 server；不是锁/CAS/事务/无条件回滚或 fsync/断电保证，TOCTOU/ABA/恶意换链仍在，不保证可靠回滚；失败先核现场与备份，不能凭预览/成功字样证明可运行；详见 SECURITY.md / docs/VALIDATION.md；');
  console.log('  5. 在项目根 init 并审阅 PLAN/根指引、status 按 cwd 核对，再按技能及真实授权执行；init 不装技能、不注册 MCP；');
  console.log('     子目录指引不保证自动加载；.agents/ 默认本机留存、不入库，init 不自动修改接入项目 .gitignore；');
  console.log('     完全控制不是安全沙箱，上下文独立不等于文件/进程隔离；confirm/--yes 不证明人类授权。');

  if (!write) {
    console.log('');
    console.log('（默认只输出片段不写入；确认后可加 --write 直写宿主配置）');
    return 0;
  }

  // ---- --write 路径 ----
  if (!existsSync(patchFile)) {
    console.error(`register --write：宿主配置文件不存在（${patchFile}）——新机器先安装并启动一次 DSH 再注册，或按上面片段手工粘贴。`);
    return 1;
  }

  let original: RegisterSnapshot;
  let pendingBytes: Buffer;
  let pendingMode: 'insert-list' | 'new-insert' | 'replace';
  let pendingLines: number;
  try {
    original = readRegisterSnapshot(patchFile);
    const originalText = decodeRegisterBytes(original.bytes);
    // 仍复用有限布局及路径转义守卫；无 --force 幂等分支不要求 server、不备份、不开 r+。
    const insertResult = insertMcpEntryIntoText(originalText, entryBlock);
    const replaceResult = insertResult === null && force ? replaceMcpEntryInText(originalText, entryBlock) : null;
    if (insertResult === null && replaceResult === null) {
      if (force) throw new Error('条目替换失败（既有条目块定位不到边界），请人工核对 patch 结构。');
      console.log(`已注册：${patchFile} 中已存在 mcp-swarmops 条目——register 幂等，不重复写入。`);
      console.log('  （升级部署请加 --force：原地替换条目并更新版本注释；要加载新版 MCP server 需重启 DSH）');
      return 0;
    }
    const result = insertResult ?? replaceResult!;
    pendingBytes = Buffer.from(result.text, 'utf8');
    decodeRegisterBytes(pendingBytes);
    pendingMode = insertResult !== null ? insertResult.mode : 'replace';
    pendingLines = insertResult !== null ? insertResult.insertedLines : replaceResult!.replacedLines;
  } catch (err) {
    console.error(`register --write：写前检查失败，未写配置：${registerError(err).message}`);
    return 1;
  }

  // 确认门：TTY 问答式确认（3.5c：y/n）；非交互（agent 场景）必须显式 --yes（表示用户已走卡片确认）
  if (!yes) {
    if (!resolveTtyIO().isTTY) {
      console.error('register --write：非交互环境需要用户确认——请在会话确认卡片获得用户同意后加 --yes 重跑。');
      return 2;
    }
    console.log('');
    console.log(`即将写入：${patchFile}`);
    console.log(`写入方式：${pendingMode === 'replace' ? `原地替换既有条目块为 ${pendingLines} 行（--force 更新版本注释）` : `在 ${pendingMode === 'insert-list' ? '既有 insert: 列表尾部' : '文件首部新建 insert: 块'}追加 ${pendingLines} 行（mcp-swarmops 条目）`}`);
    console.log(`自动备份：${patchFile}.bak-<时间戳>-<UUID>-swarmops-register（排他创建，关闭后全文核对）`);
    const confirmed = await confirmViaTTY('检测到 DSH 配置（cordis.patch.yml），写入 SwarmOps 条目？(y/n)：');
    if (!confirmed) {
      console.log('已放弃写入（未做任何修改）。');
      return 2;
    }
  }

  let backupFile: string | undefined;
  let backupVerified = false;
  let fd: number | undefined;
  let stage = '确认后重核';
  let writeStarted = false;
  let fullWriteCompleted = false;
  let postWriteSnapshot: RegisterSnapshot | undefined;
  let failure: Error | undefined;
  let failedStage = '';
  const secondary: string[] = [];
  let recovery = '未尝试恢复（配置未写）';
  let restored = false;
  let closeFailed = false;
  try {
    // 确认期间变化不能变成新的预览基线。拒绝/noTTY 已先返回2，server 检查只属于真正写路径。
    assertRegisterSnapshot(readRegisterSnapshot(patchFile), original);
    requireRegisterServerFile(server.path);
    stage = '排他备份';
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..*$/, '');
    backupFile = `${patchFile}.bak-${stamp}-${randomUUID()}-swarmops-register`;
    createRegisterBackup(backupFile, original.bytes);
    backupVerified = true;
    stage = '备份后写前重核';
    requireRegisterServerFile(server.path);
    assertRegisterSnapshot(readRegisterSnapshot(patchFile), original);
    fd = openSync(patchFile, 'r+'); // 绝不以 w 模式预截断
    assertRegisterSnapshot(readRegisterFdSnapshot(patchFile, fd), original);
    // 最后一次路径/句柄核对到 write 之间仍有 TOCTOU；没有 OS 锁/无锁 CAS/祖先路径沙箱保证。
    stage = '目标写入/截断';
    writeStarted = true; // writeSync 即使抛错也可能已部分写入
    recovery = '未自动恢复：写入/截断未确认完整，保留现场和有效备份，请人工核对可能不完整的配置';
    writeRegisterBytes(fd, pendingBytes);
    ftruncateSync(fd, pendingBytes.length);
    fullWriteCompleted = true; // 仅两者都正常返回，才能进入条件恢复候选
    stage = '全文/身份后验';
    postWriteSnapshot = readRegisterFdSnapshot(patchFile, fd);
    if (!sameRegisterIdentity(original.stat, postWriteSnapshot.stat) || !postWriteSnapshot.bytes.equals(pendingBytes)) {
      throw new RegisterConflictError('后验失败：身份/元信息或全文与本次预期不符，保留现场，不覆盖可能的外部更新。');
    }
    // 保留可信后验基线；若接下来的重核读取失败，恢复还必须满足此基线的元信息和全文。
    assertRegisterSnapshot(readRegisterFdSnapshot(patchFile, fd), postWriteSnapshot);
  } catch (err) {
    failure = registerError(err);
    failedStage = stage;
    if (fullWriteCompleted && fd !== undefined) {
      recovery = '未自动恢复：已观察到变化/不稳定，保留现场和备份';
      if (!(err instanceof RegisterConflictError)) {
        // 只为完整写+truncate 成功后的读取错误开放一次条件恢复；检查失败绝不写回。
        let restoreStarted = false;
        try {
          const current = readRegisterFdSnapshot(patchFile, fd);
          if (!sameRegisterIdentity(original.stat, current.stat) || !current.bytes.equals(pendingBytes)) {
            throw new RegisterConflictError('无法确认安全恢复：同一目标当前并非本次完整预期字节。');
          }
          if (postWriteSnapshot !== undefined) assertRegisterSnapshot(current, postWriteSnapshot);
          // 实际恢复写前再次完整核对；仍不是原子比较写，未知 ABA/并发写仍可能发生。
          assertRegisterSnapshot(readRegisterFdSnapshot(patchFile, fd), current);
          restoreStarted = true;
          writeRegisterBytes(fd, original.bytes);
          ftruncateSync(fd, original.bytes.length);
          const recovered = readRegisterFdSnapshot(patchFile, fd);
          if (!sameRegisterIdentity(original.stat, recovered.stat) || !recovered.bytes.equals(original.bytes)) {
            throw new RegisterConflictError('恢复后身份/全文核对失败');
          }
          restored = true;
          recovery = '已条件恢复原始字节及长度并全文核对；原操作仍失败（exit 1），备份保留';
        } catch (restoreErr) {
          recovery = restoreStarted ? '一次条件恢复失败，不再重试；保留现场及备份，请人工核对' : '无法确认安全恢复，未写回原字节；保留现场及备份';
          secondary.push(`恢复${restoreStarted ? '写入/截断/后验' : '检查'}失败：${registerError(restoreErr).message}`);
        }
      }
    }
  } finally {
    if (fd !== undefined) {
      const closingFd = fd;
      fd = undefined; // close 抛错后也不补关、不重新打开目标，避免关闭未知复用 fd
      try { closeSync(closingFd); } catch (err) {
        closeFailed = true;
        const closeError = registerError(err);
        if (failure === undefined) {
          failure = closeError;
          failedStage = '目标关闭';
          recovery = '未自动恢复：仅关闭失败不构成恢复授权；配置写入及全文后验已返回成功，但关闭状态无法确认';
        } else secondary.push(`目标关闭失败：${closeError.message}`);
      }
    }
  }
  if (failure !== undefined) {
    console.error(`register --write：${failedStage}失败：${failure.message}`);
    console.error(`  现场：${writeStarted ? '目标可能已修改，禁止盲目覆盖' : '未发起目标写入'}；${restored && closeFailed ? '恢复写回及全文核对已完成，但关闭失败，仍需人工核对' : recovery}。`);
    for (const detail of secondary) console.error(`  次错误：${detail}`);
    if (backupFile !== undefined) console.error(`  备份${backupVerified ? '（已关闭回读核对，仍须人工核对当前现场）' : '（未获有效性确认，不可据此恢复）'}：${backupFile}`);
    return 1;
  }

  console.log('');
  console.log(`写入完成：${patchFile}`);
  console.log(`  备份：${backupFile}`);
  console.log(`  验证：UTF-8 无 BOM ✓ 完整预期字节及身份后验 ✓ 目标关闭成功 ✓（v${SWARMOPS_VERSION}）`);
  console.log('  范围：仅完成配置写入，不证明 DSH 已加载或技能已同步；没有 OS 锁/事务/可靠回滚保证。');
  if (pendingMode === 'replace') {
    console.log('  生效：宿主配置已更新并备份；已实测现有 MCP server 不会自动重拉，需重启 DSH 加载新版。');
  } else {
    console.log('  生效：重启 DSH 后仍须另行核对 patch 加载，会话内工具前缀 mcp__swarmops__*。');
  }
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
  /** 模型路由摘要（S4/D30：next 优先、lastUsed 兜底，形态 provider/model(effort)；缺失 '-'） */
  model: string;
  cwd: string | null;
  updatedAt: string;
}

/**
 * 从 modelSelection 投影取模型路由摘要（S4/D30）。
 * next=下一轮将用（selectModel 写入处，"当前会话模型"的调度语义）；无 next 用 lastUsed。
 * 形态紧凑串 provider/model(effort)；字段缺失逐级降级为 '?'/'-'，不抛错（展示层宽容）。
 */
function modelBriefOf(session: SessionInfo): string {
  const sel = session.projections?.values?.modelSelection;
  if (sel === undefined || sel === null) return '-';
  const pick = sel.next ?? sel.lastUsed;
  if (pick === undefined || pick === null) return '-';
  const provider = typeof pick.provider === 'string' ? pick.provider : '?';
  const model = typeof pick.model === 'string' ? pick.model : '?';
  const effort = typeof pick.reasoningEffort === 'string' ? pick.reasoningEffort : '-';
  return `${provider}/${model}(${effort})`;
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

  // SWARMOPS_HARNESS_LOG：测试注入口（假日志→mock DSH web，探针不依赖真实 DSH 运行时）；
  // 未设置时走统一运行上下文（OB2.1：含 DSH_HOME 推导），与 mcp/server.ts 的注入点对齐。
  const harnessLogOverride = process.env['SWARMOPS_HARNESS_LOG'];
  const auth = new DshAuth({
    harnessLogPath: harnessLogOverride !== undefined && harnessLogOverride !== ''
      ? harnessLogOverride
      : resolveRuntimeContext().harnessLog.path,
  });
  const sessions = new DshSessions(new DshRpc(auth));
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
      model: modelBriefOf(session),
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
  console.log(`${'SESSION-ID'.padEnd(idWidth)}  RUNNING  PERMISSION            MODEL                          TITLE`);
  for (const row of rows) {
    const flags = [row.running ? 'yes' : 'no', row.blank ? '(blank)' : ''].filter(Boolean).join(',');
    console.log(
      `${row.sessionId.padEnd(idWidth)}  ${flags.padEnd(8)}  ${row.permission.padEnd(20)}  ${row.model.padEnd(29)}  ${row.title}`,
    );
  }
  return 0;
}

/** ============ swarmops watch ============ */

/**
 * 单个看守子代理内自动接力（S3）：每棒最多 5 分钟，RUNNING/WAITING_START 到棒界后
 * 自动重跑同一冻结 afterSeq；总墙钟默认最多 40 分钟。completed/aborted/error 为本轮终态，
 * 不跨用户轮次续看；多轮任务由同一专属看守子代理按新冻结游标逐轮再调用本命令。
 * 自监自证禁令不变：本函数只在独立看守子代理里运行；总调度不代替看守。
 */
interface RelayHopProcessResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

/** 在独立 Node 子进程运行一棒；父进程计时并可强制结束阻塞的同步读盘/解压。 */
function runRelayHopProcess(childArgs: string[], timeoutMs: number): Promise<RelayHopProcessResult> {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...childArgs], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // 看守子进程无业务副作用，棒界直接强杀，确保同步读盘/解压不能拖住父 relay。
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun({ code: null, signal: null, timedOut, stdout, stderr: `${stderr}${err.message}` });
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun({ code, signal, timedOut, stdout, stderr });
    });
  });
}

/** relay 子进程单棒入口：七态巡检后附加安全 turn/end 元数据。 */
async function cmdWatchRelayHop(args: WatchArgs): Promise<number> {
  const result = await watchSession({ ...args, relay: false, relayHop: false, once: false });
  console.log(result);
  if (/^RESULT:.*\bREAD_ERROR:/.test(result)) {
    console.log('RELAY_HOP_META ' + JSON.stringify({ result, readError: true }));
    return 1;
  }
  try {
    const turnEnds = await readTurnEnds(args.sessionDir, args.sessionId, args.cwd, args.afterSeq);
    console.log('RELAY_HOP_META ' + JSON.stringify({ result, turnEnds }));
    return 0;
  } catch (err: unknown) {
    const errorName = err instanceof Error ? err.name : String(err);
    console.log('RELAY_HOP_META ' + JSON.stringify({ result, boundaryReadError: errorName }));
    return 1;
  }
}

/** relay 父进程启动时的代码指纹（D38）：热部署后磁盘代码会变（npm run build 重写 dist/cli.js），
 * 运行中的父进程不热加载——父子版本混跑会让旧父把新子的新能力当异常（B4 实战：旧父把新子的
 * WAITING_INPUT 判 unexpected_watch_result 自杀，看守断链）。父进程记下启动时指纹，每棒前
 * 重算比对，检测到热部署就主动明确退出（RELAY_STOP code_changed_during_watch），
 * 让总调度用新代码重建看守——不猜、不混跑。 */
function codeFingerprint(): string {
  try {
    const self = fileURLToPath(import.meta.url);
    const stat = statSync(self, { bigint: true });
    return `${stat.size}:${stat.mtimeNs}`;
  } catch {
    return 'unknown';
  }
}

async function cmdWatchRelay(args: WatchArgs): Promise<number> {
  const started = performance.now();
  let hop = 0;
  const codeFpAtStart = codeFingerprint(); // D38：版本一致性基线
  const frozenAfterSeq = args.afterSeq;
  console.log(
    'RELAY_BEGIN ' +
      JSON.stringify({ session_id: args.sessionId, after_seq: frozenAfterSeq, started_at_ms: Date.now(), slice_seconds: args.relaySlice, total_seconds: args.relayTotal }),
  );

  for (;;) {
    const elapsed = (performance.now() - started) / 1000;
    const remaining = args.relayTotal - elapsed;
    if (remaining <= 0 || (hop > 0 && remaining <= 1)) {
      console.log('RELAY_STOP ' + JSON.stringify({ reason: 'wall_clock_limit', hops: hop, after_seq: frozenAfterSeq }));
      return 3;
    }

    // D38：每棒前校验磁盘代码未被热部署改写（父子版本一致性）。变了就主动明确退出——
    // 总调度收到 code_changed_during_watch 后用新代码重建看守，好过旧父把新能力当异常自杀。
    const codeFpNow = codeFingerprint();
    if (codeFpNow !== codeFpAtStart) {
      console.log('RELAY_STOP ' + JSON.stringify({ reason: 'code_changed_during_watch', hops: hop, after_seq: frozenAfterSeq, code_fp_at_start: codeFpAtStart, code_fp_now: codeFpNow }));
      return 3;
    }

    hop += 1;
    const hopBudget = Math.min(args.relaySlice, remaining);
    const reserve = Math.min(1, hopBudget / 3);
    const childDeadline = Math.max(0.001, hopBudget - reserve);
    const childIdleStall = args.idleStall > 0 ? Math.min(args.idleStall, Math.max(0, childDeadline - 0.001)) : 0;
    const childArgs = [
      'watch', '--session-dir', args.sessionDir, '--session-id', args.sessionId, '--cwd', args.cwd,
      '--after-seq', String(frozenAfterSeq), '--deadline', String(childDeadline),
      '--interval', String(args.interval), '--idle-stall', String(childIdleStall), '--relay-hop',
    ];
    const child = await runRelayHopProcess(childArgs, Math.max(1, Math.ceil(hopBudget * 1000)));
    if (child.stdout !== '') process.stdout.write(child.stdout);
    if (child.stderr !== '') process.stderr.write(child.stderr);
    const hopReady = child.stdout.includes('MONITOR_READY ');

    const metaLine = child.stdout.split(/\r?\n/).find((line) => line.startsWith('RELAY_HOP_META '));
    let meta: {
      result?: string;
      readError?: boolean;
      boundaryReadError?: string;
      turnEnds?: Array<{ seq: number; kind: 'completed' | 'aborted' | 'error' }>;
    } | undefined;
    if (metaLine !== undefined) {
      try {
        meta = JSON.parse(metaLine.slice('RELAY_HOP_META '.length)) as typeof meta;
      } catch {
        console.log('RELAY_STOP ' + JSON.stringify({ reason: 'invalid_hop_metadata', hops: hop, after_seq: frozenAfterSeq }));
        return 1;
      }
    }

    const elapsedAfterHop = (performance.now() - started) / 1000;
    const childReadError = meta?.readError === true || meta?.boundaryReadError !== undefined || /^RESULT:.*\bREAD_ERROR:/m.test(child.stdout);
    if (childReadError || (child.code !== 0 && !child.timedOut)) {
      console.log(
        'RELAY_STOP ' +
          JSON.stringify({ reason: meta?.boundaryReadError ? 'boundary_read_error' : 'read_error', error: meta?.boundaryReadError ?? child.stderr.slice(0, 200), wall_clock_exceeded: elapsedAfterHop >= args.relayTotal, hops: hop, after_seq: frozenAfterSeq }),
      );
      return 1;
    }
    const turnEnds = meta?.turnEnds ?? [];
    const firstEnd = turnEnds[0];
    const resultEnd = /RESULT:.*TURN_END kind=(completed|aborted|error).*?\bseq=(\d+)/m.exec(child.stdout);
    const observedEnd = firstEnd ?? (resultEnd === null ? undefined : { seq: Number(resultEnd[2]), kind: resultEnd[1] as 'completed' | 'aborted' | 'error' });
    if (observedEnd?.kind === 'error') {
      console.log('RELAY_STOP ' + JSON.stringify({ reason: 'turn_end_error', turn_end_seq: observedEnd.seq, wall_clock_exceeded: elapsedAfterHop >= args.relayTotal, hops: hop, after_seq: frozenAfterSeq }));
      return 1;
    }
    // RESULT 已观察到 completed/aborted 时，它比棒界打断 META 写出更权威；error 已在上面优先拦截。
    if (observedEnd !== undefined) {
      console.log(`RELAY_${observedEnd.kind === 'completed' ? 'END' : 'STOP'} ` + JSON.stringify({ reason: `turn_end_${observedEnd.kind}`, hops: hop, after_seq: frozenAfterSeq, turn_end_seq: observedEnd.seq, turn_ends_seen: turnEnds.length }));
      return 0;
    }
    // D39：挂起等外部输入（worker 弹卡片/等审批）→ 输出 RELAY_WAITING_INPUT 并**立即结束作业**（exit 0）。
    // 这是"无论上岗时已挂起、还是看守中途挂起，watcher 都必然抓到"的充分条件：作业一结束，
    // watcher 的 job_output 立即返回全量输出（含本行）——不存在"阻塞等待期间读不到中间态行"
    // 的结构性盲区（D37 曾让 relay 报完继续续棒，导致 watcher 长阻塞 job_output 与中间态增量
    // 读取不可兼得，B5 实战第三次翻车）。挂起后的后半场由总调度补派新 watcher 分段看守。
    if (/^RESULT:.*\bWAITING_INPUT\b/m.test(child.stdout) || (meta?.result?.includes('WAITING_INPUT') ?? false)) {
      const wiSeq = /RESULT:.*WAITING_INPUT.*?\bseq=(\d+)/m.exec(child.stdout);
      console.log('RELAY_WAITING_INPUT ' + JSON.stringify({ hops: hop, after_seq: frozenAfterSeq, seq: wiSeq !== null ? Number(wiSeq[1]) : null }));
      return 0;
    }
    // 2026-10-20 QA-R5 实证修复：停滞收敛（唤醒后悬挂等无合法静默理由的形态）→ 输出 RELAY_STALLED 并立即结束作业（exit 0）。
    // 与 RELAY_WAITING_INPUT 同构：作业结束 watcher 的 job_output 立即返回，主窗口秒级知情，
    // 不再干等 40 分钟总墙钟零信号（R5 实证：9 棒全程 WAITING_START+agent/inbox/spliced）。
    if (/^RESULT:.*\bSTALLED\b/m.test(child.stdout) || (meta?.result?.includes('STALLED') ?? false)) {
      const stSeq = /RESULT:.*STALLED.*?\bseq=(\d+)/m.exec(child.stdout);
      console.log('RELAY_STALLED ' + JSON.stringify({ hops: hop, after_seq: frozenAfterSeq, seq: stSeq !== null ? Number(stSeq[1]) : null }));
      return 0;
    }
    const hasResultLine = /^RESULT:/m.test(child.stdout);
    if (!hopReady || !hasResultLine || !meta) {
      console.log(
        'RELAY_STOP ' +
          JSON.stringify({ reason: child.timedOut ? 'hop_timeout_without_verified_state' : 'missing_hop_metadata', child_code: child.code, hops: hop, after_seq: frozenAfterSeq }),
      );
      return 1;
    }
    if (elapsedAfterHop >= args.relayTotal) {
      console.log('RELAY_STOP ' + JSON.stringify({ reason: 'wall_clock_limit', hops: hop, after_seq: frozenAfterSeq }));
      return 3;
    }
    if (meta?.result?.includes('IDLE_STALL') || child.stdout.includes('IDLE_STALL')) {
      console.log('RELAY_STOP ' + JSON.stringify({ reason: 'idle_stall', hops: hop, after_seq: frozenAfterSeq }));
      return 3;
    }
    if (meta?.result !== undefined && !meta.result.includes(' RUNNING ') && !meta.result.includes(' WAITING_START ') && !meta.result.includes(' WAITING_INPUT ')) {
      // D38：未知状态串不再自杀断链（B4 实战教训：旧代码把新代码的新能力判异常，看守猝死）。
      // 降级为中间态回报行 + 继续接力——主对话看得见、看守不断；真异常（读失败/元数据坏）
      // 已在上方 childReadError 分支优先拦截，到不了这里。
      const unknownSeq = /RESULT:.*\bseq=(\d+)/m.exec(child.stdout);
      console.log('RELAY_UNKNOWN_STATE ' + JSON.stringify({ hops: hop, after_seq: frozenAfterSeq, seq: unknownSeq !== null ? Number(unknownSeq[1]) : null, result: meta.result }));
    }
    if (args.relayTotal - elapsedAfterHop <= 1) {
      console.log('RELAY_STOP ' + JSON.stringify({ reason: 'wall_clock_limit', hops: hop, after_seq: frozenAfterSeq }));
      return 3;
    }

    console.log('RELAY_HANDOFF ' + JSON.stringify({ hop, next_hop: hop + 1, after_seq: frozenAfterSeq, child_timeout: child.timedOut, remaining_seconds: Math.floor(args.relayTotal - elapsedAfterHop) }));
  }
}

/** cmdWatch：看守（参数与输出合同对齐 watch_session.py；RESULT 决定退出码）。
 * S1：--seq-from/--seq-to 触发正文回查；S3：--relay 在独立看守子代理内循环接力。 */
async function cmdWatch(args: string[]): Promise<number> {
  const parsed = parseWatchArgs(args);
  if (!parsed.ok) {
    console.error(`watch：${parsed.error}`);
    console.error('用法：swarmops watch --session-dir <目录> --session-id <uuid> --cwd <目录> [--after-seq n] [--once] ...');
    return 2;
  }
  const a = parsed.args;
  if (a.relayHop) return await cmdWatchRelayHop(a);
  if (a.relay) return await cmdWatchRelay(a);
  if (a.seqFrom !== undefined && a.seqTo !== undefined) {
    // 正文回查模式：BODY_DUMP 行（一次性快照）→ RESULT 行（独立 readState 快照）
    const started = performance.now();
    try {
      const bodies = await readBodies(a.sessionDir, a.sessionId, a.cwd, a.seqFrom, a.seqTo);
      const dumpWaited = ((performance.now() - started) / 1000).toFixed(3);
      console.log(
        `BODY_DUMP ` +
          JSON.stringify({
            session_id: a.sessionId,
            cwd: a.cwd,
            seq_from: a.seqFrom,
            seq_to: a.seqTo,
            count: bodies.length,
            waited: dumpWaited,
            bodies,
          }),
      );
      const state = await readState(a.sessionDir, a.sessionId, a.cwd, a.afterSeq, null);
      const waitedMs = performance.now() - started;
      console.log(formatOnceResultLine(waitedMs, state));
      return 0;
    } catch (err: unknown) {
      const waited = ((performance.now() - started) / 1000).toFixed(3);
      const errName = err instanceof Error ? err.name : String(err);
      const detail = err instanceof Error && err.name === 'WatchReadError' ? err.message : '日志读取失败，未回显正文';
      console.log(`RESULT: waited=${waited}s READ_ERROR: ${errName}: ${detail}`);
      return 1;
    }
  }
  // watchSession 自行输出 watching / MONITOR_READY 合同行（与 Python 逐字对齐），
  // RESULT 行作为返回值在此打印
  const result = await watchSession(parsed.args);
  console.log(result);
  return /^RESULT:.*\bREAD_ERROR:/.test(result) ? 1 : 0;
}

/** ============ swarmops doctor ============ */

/**
 * cmdDoctor：只读环境诊断（OB2.2）。
 *
 * 为什么需要它：MCP 侧的诊断只能写进 stderr，而宿主日志桥只桥 warn/error，
 * 用户在"插件装了但工具没了"时几乎没有可自查的入口。本命令把同一份事实
 * （`core/runtime.ts` 的解析结果 + 原生依赖探针 + 重复注册扫描）打到 stdout，
 * 且**不需要 MCP 可用**——这恰好是排查"server 起不来"时最需要的形态。
 *
 * 纪律：
 *   - 只读：不写宿主配置、不改注册、不启动 server；
 *   - 不泄凭据：不解析 token、不打印日志内容，只报路径与来源；
 *   - 区分错误与未知：`verdict.errors` 是确定不可用，`verdict.unknown` 是无法核实。
 *
 * 退出码：0 = 无 error 级诊断；1 = 有 error 级诊断（供脚本/CI 判定）。
 */
async function cmdDoctor(args: string[]): Promise<number> {
  let json = false;
  for (const arg of args) {
    if (arg === '--json') json = true;
    else {
      console.error(`doctor：未知参数 ${arg}（仅支持 --json）`);
      return 2;
    }
  }

  const ctx = resolveRuntimeContext();
  const native = await probeNativeZstd();
  const legacy = detectLegacyRegistration(ctx.patchFile.path);
  const cliJs = join(dirname(fileURLToPath(import.meta.url)), 'cli.js');
  const launcher = buildLauncherPayload(ctx, cliJs, SWARMOPS_VERSION);
  const errors = ctx.diagnostics.filter((item) => item.severity === 'error');
  const warnings = ctx.diagnostics.filter((item) => item.severity === 'warning');
  const hostIdentified = ctx.host.dshHome !== null || ctx.host.profileDir !== null;
  const unknown: string[] = [];
  if (!hostIdentified) {
    unknown.push(
      '未收到任何宿主注入的 DSH_* 定位值（DSH_HOME / DSH_PROFILE / DSH_PROFILE_DIR 全空）：'
      + '当前路径全部来自 SWARMOPS_* 覆盖或默认布局，无法证明连的是启动本进程的那个宿主。',
    );
  }

  const report = {
    schema: 'swarmops.doctor/1',
    version: SWARMOPS_VERSION,
    runtime: describeRuntimeContext(ctx),
    native: {
      packageName: native.packageName,
      available: native.available,
      binaryPath: native.binaryPath,
      binaryMtime: native.binaryMtime,
      code: native.code,
      message: native.message,
      nextSteps: native.nextSteps,
    },
    launcher,
    registration: {
      patchFile: ctx.patchFile.path,
      legacyEntry: legacy,
      note: legacy.present
        ? '宿主 profile 里存在手写的 mcp-swarmops 条目（与插件 bundle 的条目可能重复）。'
          + 'doctor 只报告，不删除也不改写；保留哪一种安装形态由用户决定。'
        : '宿主 profile 里没有手写的 mcp-swarmops 条目（插件 bundle 条目在运行时插入，不写回该文件）。',
    },
    verdict: {
      errors: errors.map((item) => ({ code: item.code, message: item.message, hint: item.hint })),
      warnings: warnings.map((item) => ({ code: item.code, message: item.message, hint: item.hint })),
      unknown,
      usable: errors.length === 0,
    },
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return errors.length === 0 ? 0 : 1;
  }

  console.log(`SwarmOps 环境诊断（v${SWARMOPS_VERSION}，只读）`);
  console.log('');
  console.log('路径（来源 = 该路径是按哪条优先级得到的；exists = 当前是否真的存在）：');
  const pathLines: Array<[string, { path: string; source: string; exists: boolean }]> = [
    ['harness 根', ctx.harnessHome],
    ['profile 目录', ctx.profileDir],
    ['sessions 根', ctx.sessionsRoot],
    ['宿主日志', ctx.harnessLog],
    ['审计根', ctx.auditRoot],
    ['profile patch', ctx.patchFile],
  ];
  for (const [label, value] of pathLines) {
    console.log(`  ${label.padEnd(14)} ${value.exists ? '[ok]     ' : '[missing]'} ${value.path}`);
    console.log(`  ${''.padEnd(14)} 来源：${value.source}`);
  }
  console.log('');
  console.log('宿主注入（只记录宿主明确给了什么，不据此推断调用方身份）：');
  console.log(`  DSH_HOME        ${ctx.host.dshHome ?? '(未注入)'}`);
  console.log(`  DSH_PROFILE     ${ctx.host.profile ?? '(未注入)'}`);
  console.log(`  DSH_PROFILE_DIR ${ctx.host.profileDir ?? '(未注入)'}`);
  console.log(`  DSH_SESSION_ID  ${ctx.host.sessionId ?? '(未注入)'}`);
  console.log(`  DSH_WEB_URL     ${ctx.host.webUrl ?? '(未注入)'}（已剥离 query，不含 token）`);
  console.log('');
  console.log('启动合同（交给独立 watcher 用，不依赖系统 PATH 上的 node）：');
  console.log(`  运行时：${ctx.launch.runtime}（${ctx.launch.reason}）`);
  console.log(`  可执行：${ctx.launch.executable}`);
  console.log(`  环境键：${Object.keys(ctx.launch.env).sort().join(', ') || '(无)'}`);
  console.log(`  CLI   ：${launcher.cliJs}`);
  for (const warning of ctx.launch.warnings) console.log(`  ! ${warning}`);
  console.log('');
  console.log('原生依赖（@mongodb-js/zstd，看守与正文回取需要）：');
  if (native.available) {
    console.log(`  [ok] 已加载并可压缩往返；二进制 ${native.binaryPath ?? '(未解析到路径)'}（mtime ${native.binaryMtime ?? '未知'}）`);
  } else {
    console.log(`  [fail] ${native.code} ${native.message ?? ''}`);
    for (const step of native.nextSteps) console.log(`         - ${step}`);
  }
  console.log('');
  console.log('重复注册检查（只报告，不删除、不改写）：');
  if (!legacy.readable) {
    console.log(`  [无法核实] ${legacy.unreadableReason}`);
  } else if (legacy.present) {
    console.log(`  [存在] ${ctx.patchFile.path} 第 ${legacy.lines.join(', ')} 行有手写 mcp-swarmops 条目`);
    console.log('         → 插件 bundle 也会插一条同 id 的条目，可能出现两套同名工具；保留哪一种由你决定。');
  } else {
    console.log('  [无] 未发现手写的 mcp-swarmops 条目');
  }
  console.log('');
  const unknownText = unknown.length > 0 ? unknown.join('；') : '(无)';
  console.log(`结论：${errors.length === 0 ? '无确定错误' : `${errors.length} 项错误`}；${unknown.length} 项无法核实。`);
  for (const diagnostic of [...errors, ...warnings]) console.log(`  ${formatDiagnosticLine(diagnostic)}`);
  if (unknown.length > 0) console.log(`  无法核实：${unknownText}`);
  console.log('');
  console.log('提示：本命令只读，不写宿主配置、不改注册、不启动 server；不解析 token，也不打印日志内容。');
  return errors.length === 0 ? 0 : 1;
}

/** ============ swarmops launcher ============ */

/**
 * cmdLauncher：输出**可直接复制执行**的看守命令（OB2.4）。
 *
 * 为什么需要它：`skills/session-log-watch-dsh/SKILL.md` 里写的是裸 `swarmops watch --relay`
 * （OB1 §5.2 实测）。本机能用是因为作者机上有 `E:\soft\npm-global` 的 junction + PATH；
 * 用户把插件装进 profile 后，**任意工作区**并不保证 PATH 上有 `swarmops`（V2 §4.2）。
 * 因此启动合同改成：由插件算出「解释器绝对路径 + CLI 绝对路径 + 必须的环境」，
 * 拼成一条带引号的命令交给 watcher——不让模型猜安装路径，也不改全局 PATH。
 *
 * 参数边界（缺一个即停，与看守规程一致）：`--session-dir` / `--session-id` / `--cwd` / `--after-seq`。
 *
 * 输出三种形态（都只打印，不执行）：
 *   - 默认：纯文本命令行（仅适用于载荷指定的 shell，不可跨 shell 粘贴）；
 *   - `--json`：结构化的 launcher 载荷（供调度方程序化取用）；
 *   - `--pwsh-background`：带 `run_in_background` 语义的 pwsh 片段说明（作业由调度方起）。
 */
function cmdLauncher(args: string[]): number {
  let json = false;
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--pwsh-background') {
      // 说明性开关：不改变输出内容，只在文本形态追加后台作业提示。
      values.set('__background', '1');
      continue;
    }
    if (arg === '--session-dir' || arg === '--session-id' || arg === '--cwd' || arg === '--after-seq') {
      const value = args[i + 1];
      if (value === undefined || value === '') {
        console.error(`launcher：${arg} 需要一个值`);
        return 2;
      }
      values.set(arg, value);
      i += 1;
      continue;
    }
    console.error(`launcher：未知参数 ${arg}（支持 --session-dir/--session-id/--cwd/--after-seq/--json/--pwsh-background）`);
    return 2;
  }

  const missing = ['--session-dir', '--session-id', '--cwd', '--after-seq'].filter((key) => !values.has(key));
  if (missing.length > 0) {
    console.error(`launcher：缺参数 ${missing.join(', ')}（看守合同的四个输入值缺一不可，不猜默认值）`);
    return 2;
  }
  const afterSeqRaw = values.get('--after-seq') as string;
  if (!/^-?\d+$/.test(afterSeqRaw)) {
    console.error(`launcher：--after-seq 必须是整数（收到 "${afterSeqRaw}"）；冻结游标由调度方给出，不在这里推导`);
    return 2;
  }

  const ctx = resolveRuntimeContext();
  const cliJs = join(dirname(fileURLToPath(import.meta.url)), 'cli.js');
  const launcher = buildLauncherPayload(ctx, cliJs, SWARMOPS_VERSION);
  const watchArgs = [
    '--session-dir', values.get('--session-dir') as string,
    '--session-id', values.get('--session-id') as string,
    '--cwd', values.get('--cwd') as string,
    '--after-seq', afterSeqRaw,
    '--relay',
  ];
  const argv = [...launcher.argv, ...watchArgs];
  const command = [launcher.watchPrefix, ...watchArgs.map((value) => quoteArgForShell(value, launcher.shell))].join(' ') + launcher.watchSuffix;

  if (json) {
    console.log(JSON.stringify({ ...launcher, argv, command }, null, 2));
    return 0;
  }

  console.log('SwarmOps 看守启动器（launcher）— 只打印，不执行');
  console.log('');
  console.log(`目标 shell：${launcher.shellRequirement}；命令只打印，不执行。`);
  if (launcher.shell === 'powershell') console.log('这是专用后台 pwsh 作业命令：等待完整输出后按 native 退出码结束该作业；不要在需要保留的交互式主终端直接粘贴完整命令。');
  console.log('仅在上述 shell 复制执行（不要交给 cmd 或另一种 shell）：');
  console.log('');
  console.log(`  ${command}`);
  console.log('');
  console.log('启动合同：');
  console.log(`  运行时    ${launcher.runtime}（${launcher.reason}）`);
  console.log(`  可执行    ${launcher.executable}`);
  console.log(`  CLI 入口  ${launcher.cliJs}`);
  console.log(`  环境键    ${Object.keys(launcher.env).sort().join(', ') || '(无)'}`);
  for (const warning of launcher.warnings) console.log(`  ! ${warning}`);
  console.log('');
  console.log('交给独立 watcher 的纪律（不变）：');
  console.log('  - 用匹配目标 shell 的后台作业工具启动；PowerShell 使用 pwsh + run_in_background: true，勿跨 shell；');
  console.log('  - --after-seq 必须是调度方冻结的那个值，不许改成最新 lastSeq；');
  console.log('  - 只启动一次；不改 --relay-slice/--relay-total/--idle-stall；');
  console.log('  - relay 会派生子进程（stdio: pipe）并强制在棒界杀掉它——这需要能创建进程与管道；');
  console.log('    实测 danger-full-access 下正常；其他沙箱预设下是否 EPERM 尚未验证（OB1 §5.3 挂账）。');
  if (values.get('__background') === '1') {
    console.log('');
    console.log(launcher.shell === 'powershell'
      ? '后台作业形态：使用符合上述版本要求的 pwsh，把命令原样作为 command，并设置 run_in_background: true。'
      : '这是 POSIX sh 命令：交给同种 shell 的后台执行工具，不要粘贴为 pwsh command。');
    console.log('不要另包 start 或自建后台语法；命令内的 & 是 PowerShell 调用运算符，不是后台启动。');
  }
  return 0;
}

/** ============ swarmops firstrun（OB3 首次体验，只读） ============ */

/**
 * cmdFirstRun：把 OB3 的五件事实（runId/落点、前置检查、授权说明、证据阶梯、任务模板）
 * 做成**不需要开窗、不需要 MCP** 的命令，供主窗、文档与测试共用同一份实现。
 *
 * 子命令：
 *   - `check`   前置检查（四态并列；缺前置/无法核实就不许开窗）
 *   - `plan`    生成一次 demo 的落点计划（runId + 写入点 + Git 暴露面）
 *   - `brief`   把 `plan` 的授权说明整段打印（首次写入前一次性说清的那五件事）
 *   - `templates` 三个低风险模板 + 二次运行合同
 *   - `recovery <scenario>` 挂起/拒绝/失败/无进展/停止后的提示卡
 *   - `intent <文本>` 自然语言触发识别（中英文同一流程）
 *
 * 纪律：全部只读——**不建目录、不写文件、不开窗、不改宿主**。
 * 唯一的"计划"是打印出来的字符串；真正写入由主窗在拿到授权后执行。
 */
async function cmdFirstRun(args: string[]): Promise<number> {
  const sub = args[0];
  if (sub === undefined) {
    console.error('firstrun：需要子命令（check|plan|brief|templates|recovery|intent）');
    return 2;
  }
  let json = false;
  let cwd = process.cwd();
  let modelRoute: { provider: string; model: string; reasoningEffort: string; source: string } | null = null;
  let launcherCommand: string | null = null;
  let callerSessionId: string | undefined;
  let taskProfile = 'batch';
  let taskProfileProvided = false;
  let probeRequested = false;
  let probeConfirmed = false;
  let dryRun = false;
  let probeId: string | undefined;
  const positional: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--probe-workspace') { probeRequested = true; continue; }
    if (arg === '--confirm') { probeConfirmed = true; continue; }
    if (arg === '--dry-run') { dryRun = true; continue; }
    if (arg === '--session-id' || arg === '--task-profile' || arg === '--probe-id') {
      const value = args[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) { console.error(`firstrun：${arg} 需要一个值`); return 2; }
      if (arg === '--session-id') callerSessionId = value;
      else if (arg === '--task-profile') { taskProfile = value; taskProfileProvided = true; }
      else probeId = value;
      i += 1;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--cwd') {
      const value = args[i + 1];
      if (value === undefined || value === '') {
        console.error('firstrun：--cwd 需要一个目录');
        return 2;
      }
      cwd = resolve(value);
      i += 1;
      continue;
    }
    if (arg === '--provider' || arg === '--model' || arg === '--effort' || arg === '--model-source') {
      const value = args[i + 1];
      if (value === undefined || value === '') {
        console.error(`firstrun：${arg} 需要一个值`);
        return 2;
      }
      modelRoute ??= { provider: '', model: '', reasoningEffort: '', source: '' };
      if (arg === '--provider') modelRoute.provider = value;
      else if (arg === '--model') modelRoute.model = value;
      else if (arg === '--effort') modelRoute.reasoningEffort = value;
      else modelRoute.source = value;
      i += 1;
      continue;
    }
    if (arg === '--launcher') {
      const value = args[i + 1];
      if (value === undefined) {
        console.error('firstrun：--launcher 需要一个值');
        return 2;
      }
      launcherCommand = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) {
      console.error(`firstrun：未知参数 ${arg}`);
      return 2;
    }
    positional.push(arg);
  }

  if (!['demo', 'medium', 'batch'].includes(taskProfile)) { console.error('firstrun：--task-profile 必须为 demo/medium/batch'); return 2; }
  if (sub !== 'check' && (callerSessionId !== undefined || taskProfileProvided || probeRequested || probeConfirmed || dryRun || probeId !== undefined)) {
    console.error('firstrun：会话核验与探针选项仅用于 check'); return 2;
  }
  if (sub === 'check' && probeRequested && probeConfirmed && !dryRun && probeId === undefined) {
    console.error('firstrun：确认探针需 --probe-id；先 --probe-workspace --dry-run 取得精确写入计划'); return 2;
  }

  if (sub === 'intent') {
    const text = positional.join(' ');
    if (text.trim() === '') {
      console.error('firstrun intent：需要一段文本（例："用 SwarmOps 跑一个演示批次"）');
      return 2;
    }
    const intent = matchDemoIntent(text);
    if (json) {
      console.log(JSON.stringify(intent, null, 2));
      return intent.matched ? 0 : 1;
    }
    console.log(`匹配：${intent.matched ? '是' : '否'}${intent.kind === null ? '' : `（类别 ${intent.kind}）`}`);
    if (intent.phrases.length > 0) console.log(`命中短语：${intent.phrases.join(' / ')}`);
    console.log(`回应：${intent.acknowledgement}`);
    return intent.matched ? 0 : 1;
  }

  if (sub === 'templates') {
    if (json) {
      console.log(JSON.stringify({ templates: TASK_TEMPLATES, secondRun: SECOND_RUN_CONTRACT }, null, 2));
      return 0;
    }
    console.log('SwarmOps 换成你的任务 · 三个低风险模板（路径白名单与验收标准都可以改，但必须投递前写清）');
    for (const [index, template] of TASK_TEMPLATES.entries()) {
      console.log('');
      console.log(`${index + 1}. ${template.title}（${template.id}）`);
      console.log(`   用途：${template.intent}`);
      console.log(`   白名单：${template.allowedPaths.join('；')}`);
      console.log('   验收：');
      for (const item of template.acceptance) console.log(`     - ${item}`);
      console.log(`   风险：${template.risk}`);
    }
    console.log('');
    console.log('二次运行合同：');
    for (const line of SECOND_RUN_CONTRACT.split('\n')) console.log(`  ${line}`);
    console.log('');
    console.log('提示：`swarmops firstrun templates --json` 给出可程序化取用的同一份数据。');
    return 0;
  }

  if (sub === 'recovery') {
    const scenario = positional[0];
    if (scenario === undefined) {
      console.error(`firstrun recovery：需要场景名（${Object.keys(RECOVERY_CARDS).join('|')}）`);
      return 2;
    }
    if (!(scenario in RECOVERY_CARDS)) {
      console.error(`firstrun recovery：未知场景 "${scenario}"（可用：${Object.keys(RECOVERY_CARDS).join('|')}）`);
      return 2;
    }
    const key = scenario as RecoveryScenario;
    if (json) {
      console.log(JSON.stringify(RECOVERY_CARDS[key], null, 2));
      return 0;
    }
    console.log(renderRecovery(key));
    return 0;
  }

  // check / plan / brief 都要先算出同一份计划（plan 是其余两者的基础）
  const planned = planDemoRun({ cwd });
  const exposure = detectRepoExposure(cwd);
  const workspaceEmpty = (() => {
    try {
      const entries = readdirSync(cwd).filter((name) => name !== '.' && name !== '..');
      return entries.length === 0;
    } catch {
      return null;
    }
  })();

  if (sub === 'check') {
    const ctx = resolveRuntimeContext();
    const native = await probeNativeZstd();
    const legacy = detectLegacyRegistration(ctx.patchFile.path);
    const hostIdentified = ctx.host.dshHome !== null || ctx.host.profileDir !== null;
    const cliJs = join(dirname(fileURLToPath(import.meta.url)), 'cli.js');
    const launcher = buildLauncherPayload(ctx, cliJs, SWARMOPS_VERSION);

    const checks: FirstRunCheck[] = buildWorkspacePreflightChecks(cwd, planned).filter(check => taskProfile === 'demo' || check.id !== 'workspace-plan');
    // 必须显式点名调用会话；环境中的启动锚点不能冒充调用方。
    let trusted: ReturnType<typeof resolveTrustedSessionContext> | null = null;
    let identityDetail = '未传 --session-id；显式模型、宿主定位值或 DSH_SESSION_ID 都不补证当前身份。';
    if (callerSessionId !== undefined) {
      try {
        const sessions = new DshSessions(new DshRpc(new DshAuth({ harnessLogPath: ctx.harnessLog.path })));
        const rows = await sessions.sessionList();
        trusted = resolveTrustedSessionContext({
          sessions: rows.map(item => ({ sessionId: item.sessionId, cwd: sessionCwdOf(item), modelSelection: item.projections?.values?.modelSelection ?? null })),
          sessionId: callerSessionId, cwd, routePreference: 'next-config',
        });
        identityDetail = trusted.ok ? `显式 id=${trusted.sessionId} 与独立投影 cwd 一致；不等于调用者身份认证。` : trusted.message;
        if (trusted.ok && modelRoute === null && trusted.model !== null) modelRoute = trusted.model;
      } catch { identityDetail = '拉取 session/list 失败，调用会话与 cwd 无法核实。'; }
    }
    checks.push({
      id: 'current-identity', label: '当前调用会话身份与 cwd', state: trusted?.ok === true ? 'static-ok' : 'unverifiable',
      detail: identityDetail,
    });
    // ② 宿主身份
    checks.push({
      id: 'host-identity',
      label: '宿主定位值（DSH_HOME / profile）',
      state: hostIdentified ? 'static-ok' : 'unverifiable',
      detail: hostIdentified
        ? `harness 根来源 ${ctx.harnessHome.source}；profile 来源 ${ctx.profileDir.source}`
        : '未收到任何 DSH_* 定位值：当前路径来自覆盖或默认布局，无法证明连的是启动本进程的宿主。',
      hint: hostIdentified ? undefined : '由宿主 bundle 正常启动时应当有；缺它说明 patch 的 env 没传回（或本命令不是宿主派生的）。',
    });
    // ③ 宿主日志（端口/token 唯一来源）
    checks.push({
      id: 'harness-log',
      label: '宿主日志（RPC 端口/token 的唯一来源）',
      state: ctx.harnessLog.exists ? 'static-ok' : 'missing-prerequisite',
      detail: `${ctx.harnessLog.exists ? '存在' : '不存在'}：${ctx.harnessLog.path}`,
      hint: ctx.harnessLog.exists ? undefined : '确认 DSH 至少启动过一次；本工具不会创建宿主数据目录。',
    });
    // ④ 原生依赖（看守/正文回取）
    checks.push({
      id: 'native-zstd',
      label: '原生依赖 @mongodb-js/zstd（看守与正文回取需要）',
      state: native.available ? 'static-ok' : 'missing-prerequisite',
      detail: native.available
        ? `可用：${native.binaryPath ?? '(未解析到路径)'}`
        : `${native.code}：${native.message ?? ''}`,
      hint: native.available ? undefined : '在宿主里按"逐包批准"安装该依赖；不要关闭全局安装脚本保护。',
    });
    // ⑤ 显式路由三件套与来源必须齐全；只证输入完整，不声称已实跑/当前可达。
    const routeComplete = modelRoute !== null
      && [modelRoute.provider, modelRoute.model, modelRoute.reasoningEffort, modelRoute.source].every((value) => value.trim() !== '');
    checks.push({
      id: 'model-route',
      label: '模型路由输入（非实跑或可达性证明）',
      state: routeComplete ? 'static-ok' : 'unverifiable',
      detail: routeComplete && modelRoute !== null
        ? `${modelRoute.provider} / ${modelRoute.model} / ${modelRoute.reasoningEffort}（调用方来源：${modelRoute.source}；未试调，不把 next 当实跑）`
        : '缺完整 provider/model/effort 或来源；本命令不猜默认值，也不独立核实调用方自报的实跑来源。',
      hint: routeComplete ? undefined : '提供完整 --provider/--model/--effort/--model-source；next 仅是意图。',
    });
    // ⑥ 看守前缀从当前运行时生成，与 MCP 使用同一启动合同。
    const launcherAvailable = existsSync(launcher.executable) && existsSync(launcher.cliJs);
    checks.push({
      id: 'watcher-launcher',
      label: '看守启动命令（launcher）',
      state: taskProfile === 'medium' ? 'visible' : launcherAvailable ? 'static-ok' : 'missing-prerequisite',
      detail: taskProfile === 'medium' ? '中任务可免看守，本项不作为开窗门。'
        : launcherAvailable ? `当前运行时生成且入口存在：${launcher.watchPrefix}；仅静态前置，非实跑证明。`
          : '当前运行时可执行文件或包内 CLI 不存在。',
      hint: launcherCommand === null ? undefined : '旧 --launcher 输入仅作说明，不用调用方字符串补证。',
    });
    // ⑦ Git/隐私暴露面
    checks.push({
      id: 'repo-exposure',
      label: '版本控制暴露面（.agents/ 是否被忽略）',
      state: exposure.agentsIgnored === 'yes' ? 'static-ok' : exposure.agentsIgnored === 'no' ? 'unverifiable' : 'unverifiable',
      detail: exposure.reason,
      hint: exposure.agentsIgnored === 'no'
        ? '本工具不会偷偷改忽略规则；若不愿这些文件进版本控制，请单独授权后自行添加规则。'
        : undefined,
    });
    // ⑧ 重复注册（只报告）
    checks.push({
      id: 'duplicate-registration',
      label: '重复注册（手写 mcp-swarmops 条目）',
      state: !legacy.readable ? 'unverifiable' : legacy.present ? 'unverifiable' : 'static-ok',
      detail: !legacy.readable
        ? `无法读取宿主 patch：${legacy.unreadableReason}`
        : legacy.present
          ? `宿主 patch 第 ${legacy.lines.join(', ')} 行有手写条目：可能出现两套同名工具（只报告，不删不改）`
          : '未发现手写条目',
    });
    // ⑨ 真实演示证据：**默认未跑过**，绝不因为其它项绿了就写成已验证
    checks.push({
      id: 'demo-evidence',
      label: '最近一次真实演示',
      state: 'not-run',
      detail: '本命令没有执行任何演示，因此没有任何闭环证据。',
      hint: '要拿到"演示通过"必须按证据阶梯走完四级（accepted → completed → 候选交付 → 核验通过）。',
    });

    const workspaceEvidence = await collectWorkspaceEvidence({
      cwd, sessionId: callerSessionId, identityVerified: trusted?.ok === true,
      harnessHome: ctx.harnessHome.path, sessionsRoot: ctx.sessionsRoot.path,
      packageRoot: resolve(dirname(fileURLToPath(import.meta.url)), '..'), otherChecks: checks,
      probes: new WorkspaceProbeRegistry(), probeRequested, probeConfirmed: probeConfirmed && !dryRun, probeId,
    });
    if (workspaceEvidence.invalidArgs !== undefined) { console.error(workspaceEvidence.invalidArgs); return 2; }
    checks.splice(0, checks.length, ...mergeWorkspaceChecks(checks, workspaceEvidence));
    const verdict = judgePreflight(checks);
    if (json) {
      console.log(JSON.stringify({
        schema: 'swarmops.firstrun/1',
        version: SWARMOPS_VERSION,
        cwd: resolve(cwd),
        sessionId: callerSessionId ?? null,
        taskProfile,
        workspaceProbe: workspaceEvidence.probePlan === null ? null : {
          id: workspaceEvidence.probePlan.id, path: workspaceEvidence.probePlan.path,
          bytes: workspaceEvidence.probePlan.bytes, writeSet: [workspaceEvidence.probePlan.path],
          executed: workspaceEvidence.probeExecuted, receipt: workspaceEvidence.probeReceipt,
          retention: '保留专用探针，不自动删除；CLI 每次新进程不复用旧回执',
        },
        notes: workspaceEvidence.notes,
        workspaceEmpty,
        checks,
        verdict,
        launcher: { executable: launcher.executable, env: launcher.env, argv: launcher.argv, shell: launcher.shell, shellRequirement: launcher.shellRequirement, cliJs: launcher.cliJs, watchPrefix: launcher.watchPrefix, watchSuffix: launcher.watchSuffix },
      }, null, 2));
      return verdict.mayOpenWindow ? 0 : 1;
    }
    console.log(`SwarmOps 首次运行前置检查（v${SWARMOPS_VERSION}，${workspaceEvidence.probeExecuted ? '已确认探针' : '只读'}，档位 ${taskProfile}）`);
    console.log('');
    console.log(renderPreflightChecks(checks));
    console.log('');
    console.log(`结论：${verdict.summary}`);
    if (!verdict.mayOpenWindow) {
      console.log('');
      console.log(renderRecovery('unmet-prerequisite'));
    }
    console.log('');
    console.log(workspaceEvidence.probeExecuted
      ? '提示：仅按确认计划写入并回读专用探针；不覆盖、不删除，不开窗、不改宿主，不猜模型。'
      : '提示：本次只读——不建目录、不写文件、不开窗、不改宿主；也不从任何列表首条猜模型。');
    if (workspaceEvidence.probePlan !== null) console.log(`探针计划：--probe-id ${workspaceEvidence.probePlan.id}；写入 ${workspaceEvidence.probePlan.path}（${workspaceEvidence.probePlan.bytes} 字节）`);
    for (const note of workspaceEvidence.notes) console.log(note);
    return verdict.mayOpenWindow ? 0 : 1;
  }

  if (!planned.ok) {
    console.error(`firstrun ${sub}：${planned.reason}`);
    return 2;
  }
  const plan = planned.plan;

  if (sub === 'plan') {
    const payload = {
      schema: 'swarmops.demo-plan/1',
      plan,
      exposure,
      workspaceEmpty,
      contentSha256: sha256OfText(plan.content),
      notes: [
        'runId 由系统时钟 + 随机段生成，不接受模型起名。',
        '目录/交接档已存在时会自动换新 runId；绝不覆盖、绝不删除既有文件。',
        '不执行 init、不改既有 AGENTS.md、不复制用户级 skill、不 stage Git、不改忽略规则。',
      ],
    };
    if (json) {
      console.log(JSON.stringify(payload, null, 2));
      return 0;
    }
    console.log('SwarmOps 演示落点计划（只读：本命令不创建任何目录/文件）');
    console.log('');
    console.log(`runId    ${plan.runId}`);
    console.log(`工作区   ${plan.cwd}`);
    console.log(`产物     ${plan.filePath}`);
    console.log(`内容     ${JSON.stringify(plan.content)}（sha256=${sha256OfText(plan.content)}）`);
    console.log(`交接档   ${plan.handoffPath}`);
    console.log(`写入集   ${plan.writeSet.length} 个文件（除此之外不写任何文件）`);
    console.log('');
    console.log(`版本控制 ${exposure.reason}`);
    if (workspaceEmpty !== null) console.log(`空工作区 ${workspaceEmpty ? '是（推荐）' : '否'}`);
    console.log('');
    console.log('下一步：swarmops firstrun brief（打印一次性授权说明）；真正写入要等用户确认。');
    return 0;
  }

  if (sub === 'brief') {
    if (modelRoute === null) {
      console.error('firstrun brief：需要 --provider/--model/--effort（不接受猜默认值）与 --model-source');
      return 2;
    }
    if (launcherCommand === null) {
      console.error('firstrun brief：需要 --launcher（看守启动命令）；缺它属于"无法核实"，不会带着开窗');
      return 2;
    }
    const briefing = buildAuthorizationBriefing({
      plan,
      modelRoute,
      watcherLauncher: launcherCommand,
      repoExposure: exposure,
      workspaceEmpty,
    });
    if (json) {
      console.log(JSON.stringify({ schema: 'swarmops.demo-brief/1', plan, briefing }, null, 2));
      return 0;
    }
    console.log(briefing);
    return 0;
  }

  console.error(`firstrun：未知子命令 "${sub}"（可用：check|plan|brief|templates|recovery|intent）`);
  return 2;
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
    case 'doctor':
      return await cmdDoctor(argv.slice(1));
    case 'launcher':
      return cmdLauncher(argv.slice(1));
    case 'firstrun':
      return await cmdFirstRun(argv.slice(1));
    case 'watch':
      return await cmdWatch(argv.slice(1));
    case 'register':
      return await cmdRegister(argv.slice(1));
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
