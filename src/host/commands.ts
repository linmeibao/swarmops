/**
 * SwarmOps · host 侧 `/swarmops` 斜杠命令（OB3.1 / OB3.2 / OB3.3）
 *
 * 为什么放在 `src/host/`：V2 §4.4 的实施白名单把「命令注册」明确划进 `src/`，
 * 而 host 入口 `lib/index.js` 只负责**接线**。这样做的两个直接好处：
 *   ① 与包内既有形态一致——MCP server 本身也在 `dist/` 里，由 patch 指过去；
 *   ② 单一事实源——本文件直接 import `../core/firstrun.js` 的判定函数，
 *      不再有"host 侧另抄一份 runId 规则/状态标签"的漂移风险。
 *
 * 注册失败的处理（OB3.1 明文要求「缺服务不静默消失、不崩宿主」）：
 *   - `commands` 服务在（桌面 profile 的 dsh-base 里有）⇒ 直接注册；
 *   - 不在但宿主支持 `ctx.inject` ⇒ 挂 inject，等服务出现后补注册，并写 stderr 说明；
 *   - 两者都没有 ⇒ 明确报告"本宿主上不可用"，不假装成功；
 *   - 任何异常都被接住，handler 永远返回 CommandResult（不抛）。
 *
 * 状态分层（V2 §4.4 硬要求）：可见 / 静态检查通过 / 缺前置 / 无法核实 / 未跑过 /
 * 最近一次真实演示通过。`/swarmops check` **永远不会**说"演示通过"——它没有那个证据。
 *
 * 安全：本文件不读 token/cookie，不写任何文件，只做只读探测（stat/readFile/exists）。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  DEMO_CONTENT,
  DEMO_DIR_SEGMENTS,
  DEMO_FILE_NAME,
  FIRST_RUN_STATE_LABELS,
  RUN_ID_PATTERN,
  detectRepoExposure,
} from '../core/firstrun.js';
import type { RepoExposure } from '../core/firstrun.js';

/** 本包声明的三份 skill（与 `lib/index.js` 的 SKILLS 同名同目录） */
export const HOST_SKILL_DIRS = ['batch-dispatch-dsh', 'session-log-watch-dsh', 'session-handoff'] as const;

/**
 * 显式再导出 core/firstrun 的四个"词汇常量"。
 *
 * 为什么再导出而不是让调用方各自 import：这样"命令实现用的就是这一份"**可以被断言**——
 * 测试拿本模块导出的正则/标签与 `core/firstrun` 比，任何一侧被改成"另抄一份"都会立刻红。
 * OB2 的教训：同一事实两处实现，迟早对不上（当时是路径推导，这次会是 runId 与状态词汇）。
 */
export { DEMO_CONTENT, DEMO_FILE_NAME, FIRST_RUN_STATE_LABELS, RUN_ID_PATTERN } from '../core/firstrun.js';

/**
 * 命令名。宿主 `parseCommand` 的正则是 `^\/[a-z][a-z0-9_-]*$`，
 * 因此只能用下划线/连字符，不能用点号或中文。
 */
export const COMMAND_NAME = 'swarmops';

/** 命令的 definitionId（宿主用它做定义级去重/诊断） */
export const COMMAND_DEFINITION_ID = '@swarmops/dsh-command';

/** demo 目录相对工作区根的路径（与 core/firstrun 同源） */
export const DEMO_DIR = path.join(...DEMO_DIR_SEGMENTS);

/** 一份 skill 的真实读取结果 */
export interface SkillProbe {
  name: string;
  ok: boolean;
  empty: boolean | null;
  bytes: number | null;
  locator: string;
  error: string | null;
}

/** 任意异常收敛成一行可读文本（不泄堆栈、不拼未知对象） */
function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return '<unrenderable>';
  }
}

/**
 * 真实读取三份 SKILL.md（不打印常量——OB2.5 的核心纪律）。
 * 逐份返回：是否存在、字节数、是否为空、locator。
 */
export function probeBundledSkills(packageRoot: string): SkillProbe[] {
  const results: SkillProbe[] = [];
  for (const name of HOST_SKILL_DIRS) {
    const locator = path.join(packageRoot, 'skills', name, 'SKILL.md');
    try {
      const info = statSync(locator);
      const body = readFileSync(locator, 'utf8');
      results.push({
        name,
        ok: true,
        empty: body.trim() === '',
        bytes: info.size,
        locator,
        error: null,
      });
    } catch (error) {
      results.push({ name, ok: false, empty: null, bytes: null, locator, error: errorText(error) });
    }
  }
  return results;
}

/** 从可信调用上下文取到的事实（拿不到的项一律 null，绝不猜） */
export interface TrustedContext {
  sessionId: string | null;
  cwd: string | null;
  model: { provider: string; model: string; reasoningEffort: string | null } | null;
  modelSource: string | null;
  sources: string[];
  problems: string[];
}

/** 命令调用里本文件用得到的最小形状（不 import 宿主类型，避免与宿主版本耦合） */
interface CommandInvocationLike {
  rawInput?: unknown;
  agent?: {
    session?: {
      id?: unknown;
      header?: { cwd?: unknown } | null;
      requestHeader?: () => unknown;
    } | null;
  } | null;
}

/**
 * 从**真实调用上下文**取当前会话事实（OB3.2）。
 *
 * 为什么这里比 MCP 侧可靠：命令在宿主进程内、由 `commands.execute(agent, …)` 调用，
 * `invocation.agent` 就是**发起这次输入的 agent**，其 `session` 是同一对象。
 * 这比 `DSH_SESSION_ID`（启动 MCP 进程的那个会话，不是每次调用的调用方）与
 * `session/list` 首条（"最近更新的会话"）都可靠。
 *
 * 边界（**推断（未实测）**）：这些字段名取自宿主 asar 源码（`dsh-session` 的 `get id()`、
 * `header.cwd`、`requestHeader()`），**没有在真实宿主里跑过这条命令**。因此每一项
 * 单独 try/catch：取不到就记 null 并标"无法核实"，绝不猜一个值。
 */
export function readTrustedContext(invocation: CommandInvocationLike | undefined, env: NodeJS.ProcessEnv = process.env): TrustedContext {
  const out: TrustedContext = {
    sessionId: null,
    cwd: null,
    model: null,
    modelSource: null,
    sources: [],
    problems: [],
  };
  const session = invocation?.agent?.session;
  if (session === undefined || session === null) {
    out.problems.push('命令上下文里没有 agent.session：无法取当前会话（这不是错误，只是拿不到）');
    return out;
  }
  try {
    const id = session.id;
    if (typeof id === 'string' && id !== '') {
      out.sessionId = id;
      out.sources.push('sessionId ← invocation.agent.session.id（宿主进程内真实对象）');
    }
  } catch (error) {
    out.problems.push(`读 session.id 失败：${errorText(error)}`);
  }
  try {
    const cwd = session.header?.cwd;
    if (typeof cwd === 'string' && cwd !== '') {
      out.cwd = cwd;
      out.sources.push('cwd ← session.header.cwd（会话头记录的工作目录）');
    }
  } catch (error) {
    out.problems.push(`读 session.header.cwd 失败：${errorText(error)}`);
  }
  if (out.cwd === null) {
    // 环境变量只作兜底，且**明确标注来源**——不冒充"从会话里读到的"。
    const envCwd = typeof env['DSH_CWD'] === 'string' && env['DSH_CWD'] !== '' ? env['DSH_CWD'] : null;
    if (envCwd !== null) {
      out.cwd = envCwd;
      out.sources.push('cwd ← 环境变量 DSH_CWD（兜底，不是会话头）');
    }
  }
  try {
    const header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined;
    const config = (header as { config?: Record<string, unknown> } | undefined)?.config;
    if (config !== undefined && config !== null
      && typeof config['provider'] === 'string' && typeof config['model'] === 'string') {
      out.model = {
        provider: config['provider'],
        model: config['model'],
        reasoningEffort: typeof config['reasoningEffort'] === 'string' ? config['reasoningEffort'] : null,
      };
      out.modelSource = 'session.requestHeader().config（上一轮真实请求的路由）';
      out.sources.push(`model ← ${out.modelSource}`);
    }
  } catch (error) {
    out.problems.push(`读 session.requestHeader() 失败：${errorText(error)}`);
  }
  if (out.model === null) {
    out.problems.push(
      '没拿到本轮模型路由（会话可能还没发过请求）：模型必须由用户点名，或等有 lastUsed 后再取；'
      + '**不猜、不用列表首条、不用作者默认值**。',
    );
  }
  return out;
}

/** demo 目录现状（只读；用于说明"已有几次演示"与"下一次会新建"） */
export interface DemoDirProbe {
  dir: string | null;
  existing: string[];
  readable: boolean;
}

export function probeDemoDirs(cwd: string | null): DemoDirProbe {
  if (cwd === null || cwd === '') return { dir: null, existing: [], readable: false };
  const dir = path.join(cwd, DEMO_DIR);
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    return {
      dir,
      existing: entries
        .filter((entry) => entry.isDirectory() && RUN_ID_PATTERN.test(entry.name))
        .map((entry) => entry.name),
      readable: true,
    };
  } catch {
    return { dir, existing: [], readable: false };
  }
}

/** `check` 的输入（全部由本文件在宿主进程内采集，测试可注入） */
export interface CheckInput {
  packageRoot: string | null;
  trusted: TrustedContext;
  exposure: RepoExposure;
  demo: DemoDirProbe;
  /** `dist/core/firstrun.js` 是否可加载（不可加载时 runId/落点/阶梯不可用） */
  runtime: { ok: boolean; reason: string | null };
}

/** 渲染 `/swarmops check`（纯文本；四态并列，不合并成"通过/失败"） */
export function renderCheck(input: CheckInput): string {
  const { packageRoot, trusted, exposure, demo, runtime } = input;
  const lines: string[] = [];
  lines.push('SwarmOps · 首次体验检查（/swarmops check）');
  lines.push('只检查、不执行：本命令不会开窗、不写文件、不改权限、不启动任何 LLM 批次。');
  lines.push('');
  lines.push('一、当前上下文（取自可信调用上下文，不是列表首条、不是环境变量猜的）');
  lines.push(`  会话    ${trusted.sessionId ?? '(拿不到)'}`);
  lines.push(`  工作区  ${trusted.cwd ?? '(拿不到)'}`);
  if (trusted.model === null) {
    lines.push('  模型    (拿不到)');
  } else {
    const effort = trusted.model.reasoningEffort === null ? '(未设)' : trusted.model.reasoningEffort;
    lines.push(`  模型    ${trusted.model.provider} / ${trusted.model.model} / ${effort}`);
  }
  for (const source of trusted.sources) lines.push(`          来源：${source}`);
  for (const problem of trusted.problems) lines.push(`  [${FIRST_RUN_STATE_LABELS.unverifiable}] ${problem}`);
  lines.push('');
  lines.push('二、随包 skill（真实读取，不是"注册时打印的数字"）');
  if (packageRoot === null) {
    lines.push(`  [${FIRST_RUN_STATE_LABELS.unverifiable}] 拿不到包根：无法读取随包 skill`);
  } else {
    const probe = probeBundledSkills(packageRoot);
    for (const item of probe) {
      const state = item.ok && item.empty !== true
        ? FIRST_RUN_STATE_LABELS['static-ok']
        : FIRST_RUN_STATE_LABELS['missing-prerequisite'];
      const detail = item.ok
        ? `${item.bytes} 字节${item.empty === true ? '（空文件，等于不可用）' : ''}`
        : item.error;
      lines.push(`  [${state}] ${item.name} — ${detail}`);
      lines.push(`           ${item.locator}`);
    }
    const okCount = probe.filter((item) => item.ok && item.empty !== true).length;
    lines.push(`  合计：${okCount}/${HOST_SKILL_DIRS.length} 份可读`);
    lines.push(
      '  说明：rank 600 的随包副本会被 rank 500（~/.agents/skills）与 rank 400（<DSH_HOME>/skills）'
      + '的同名副本遮蔽。列表里看得见同名 skill **不能**证明生效的是随包这份——看 provider 字段。',
    );
  }
  lines.push('');
  lines.push('三、演示落点与版本控制暴露面');
  if (trusted.cwd === null) {
    lines.push(`  [${FIRST_RUN_STATE_LABELS.unverifiable}] 拿不到工作区，无法判断落点`);
  } else {
    lines.push(`  落点    ${demo.dir}`);
    lines.push(`  产物    ${path.join(demo.dir ?? DEMO_DIR, '<runId>', DEMO_FILE_NAME)}（内容固定为 "${DEMO_CONTENT}"）`);
    if (!demo.readable) {
      lines.push('  已有演示：无（该目录还不存在）');
    } else if (demo.existing.length === 0) {
      lines.push('  已有演示：0 次');
    } else {
      lines.push(`  已有演示：${demo.existing.length} 次（最近 ${demo.existing[demo.existing.length - 1]}）`);
      lines.push('  下一次会**新建**一个 runId 目录，不覆盖、不删除、不清空既有演示。');
    }
    const exposureState = exposure.agentsIgnored === 'yes'
      ? FIRST_RUN_STATE_LABELS['static-ok']
      : exposure.agentsIgnored === 'no'
        ? FIRST_RUN_STATE_LABELS['missing-prerequisite']
        : FIRST_RUN_STATE_LABELS.unverifiable;
    lines.push(`  [${exposureState}] 版本控制：${exposure.reason}`);
  }
  lines.push('');
  lines.push('四、运行期模块（runId / 落点计划 / 证据阶梯 / 授权说明的实现）');
  if (runtime.ok) {
    lines.push(`  [${FIRST_RUN_STATE_LABELS['static-ok']}] dist/core/firstrun.js 可加载`);
  } else {
    lines.push(`  [${FIRST_RUN_STATE_LABELS.unverifiable}] dist/core/firstrun.js 不可加载：${runtime.reason ?? '原因未知'}`);
    lines.push('           影响：本检查仍能报上下文与 skill；但 runId 生成、落点计划与证据阶梯');
    lines.push('           不可用，因此**不能**据此开演示批次。');
    lines.push('           维护者：先构建（tsc）；安装包用户：这是包内产物缺失，属安装缺陷。');
  }
  lines.push('');
  lines.push('五、状态口径（六种状态并列，不合并成"通过/失败"）');
  lines.push('  可见 / 静态检查通过 / 缺前置 / 无法核实 / 未跑过 / 演示已通过');
  lines.push('  （visible · static-ok · missing-prerequisite · unverifiable · not-run · demo-passed）');
  lines.push('  本输出只用到前五种。最后一种是**真实演示证据齐备后**才允许出现的状态；');
  lines.push('  本次没有任何一次演示，因此这里不会、也不该出现那个状态——');
  lines.push('  只报"未跑过"，绝不把"检查通过"写成"演示通过"。');
  lines.push('');
  lines.push('下一步：想看完整说明用 `/swarmops guide`；想跑演示，先说一句自然语言（例：');
  lines.push('「用 SwarmOps 跑一个演示批次」），主窗会先做前置检查并给你一次性授权说明。');
  return lines.join('\n');
}

/** 渲染 `/swarmops guide`（详细说明；不执行任何动作） */
export function renderGuide(input: { trusted: TrustedContext }): string {
  const { trusted } = input;
  const lines: string[] = [];
  lines.push('SwarmOps · 首次体验说明（/swarmops guide）');
  lines.push('');
  lines.push('一、这个插件做什么');
  lines.push('  把"多会话批次"变成可运维的动作：开一个执行窗干活、派一个独立看守只读跟踪、');
  lines.push('  回到主窗按证据核验结果。它不是沙箱，也不替你判断业务对错。');
  lines.push('');
  lines.push('二、你会看到三个角色');
  lines.push('  主窗（现在这里）：检查前置、要一次授权、投递任务、收口核验、向你汇报。');
  lines.push('  执行窗（worker）：真正干活的会话，权限固定为完全控制（见第五节）。');
  lines.push('  看守（watcher）：独立只读，按固定格式回报状态；不评分、不代写产物、不改权限。');
  lines.push('');
  lines.push('三、跑一次演示会发生什么');
  lines.push('  1) 前置检查：工作区、模型路由、依赖、看守启动命令逐项核对；缺一项就不开窗。');
  lines.push('  2) 一次性授权说明：会开 1 个执行窗 + 1 个看守，会写哪两个文件，用哪条模型路由');
  lines.push('     以及可能费用，执行窗完全控制的实际风险。确认后不再逐步追问。');
  lines.push(`  3) 执行：执行窗在新建目录写 ${DEMO_FILE_NAME}，内容固定为 "${DEMO_CONTENT}"。`);
  lines.push('  4) 看守：独立后台作业只读跟踪，报状态与终态；不判断成败。');
  lines.push('  5) 收口：主窗**从磁盘回读**产物，按四级证据阶梯给出结论。');
  lines.push('');
  lines.push('四、证据阶梯（缺一级就不许往上写）');
  lines.push('  ① accepted     上游已受理（只表示消息进去了）');
  lines.push('  ② completed    轮次终态 completed（只表示这一轮结束）');
  lines.push('  ③ 候选交付      产物路径/内容/时间/哈希四项核验通过');
  lines.push('  ④ 核验通过      再加主窗独立回读 + 终态落在冻结游标之后 + 有 worker/看守证据');
  lines.push('  只有到 ④ 才允许说"本次演示通过"。只报 completed 不算，看守报"通过"也不算。');
  lines.push('');
  lines.push('五、权限与风险（必须知道）');
  lines.push('  执行窗固定 danger-full-access。**它不是文件系统沙箱**：执行窗在本机拥有与你相同的');
  lines.push('  文件读写能力，上下文隔离不等于文件/进程隔离。演示任务限定在新建目录内，但越界在');
  lines.push('  技术上不受限。已知取舍：workspace-write 在 Windows 桌面 DSH 上会让 pwsh 通道全瘫（D36 实测）。');
  lines.push('  费用：模型调用真实计费，本工具不预估金额；演示只有一轮极短任务。');
  lines.push('');
  lines.push('六、不会做的事');
  lines.push('  不执行 init、不改既有 AGENTS.md、不复制用户级 skill、不 stage Git、不改忽略规则、');
  lines.push('  不删除任何文件、不覆盖既有文件、不动宿主配置。');
  lines.push('');
  lines.push('七、换成你自己的任务');
  lines.push('  三个低风险模板（路径白名单与验收标准都可以改，但必须投递前写清）：');
  lines.push('  1) 限定目录的文档整理：只改指定目录的 md，补统一小标题，不动正文句子。');
  lines.push('  2) 代码只读审查：只读源码，产物是唯一写入点，条目要带路径+行号。');
  lines.push('  3) 有序小任务：三步串行，每步一个文件，用 mtime 递增当顺序证据。');
  lines.push('  命令行取同一份：swarmops firstrun templates');
  lines.push('');
  lines.push('八、第二次运行');
  lines.push('  新 runId + 新目录；旧成果不覆盖、不删除、不清空。');
  lines.push('  仍然走同一套前置检查与一次性授权；不因为上次跑过就跳过。');
  lines.push('  不默认开多窗并行：并行要你明示授权，且每窗配独立看守。');
  lines.push('');
  lines.push('九、挂起 / 拒绝 / 失败 / 停止时怎么表现');
  lines.push('  挂起：把问题与选项原样转达你，拿到选择再回投；不替你选。');
  lines.push('  拒绝：说明"没执行"，不写成"失败"。');
  lines.push('  失败：aborted / error / 读取失败三种分开报，不自动重试。');
  lines.push('  投递 unknown：先核现场，**不自动重发**。');
  lines.push('  停止看守：明确告诉你"停的是看守，业务可能还在跑"。');
  lines.push('  主窗全程保持可交互：你随时可以插话、改要求或叫停。');
  lines.push('');
  if (trusted.sessionId !== null || trusted.cwd !== null) {
    lines.push('当前上下文（仅供参考，本命令不据此执行任何动作）：');
    lines.push(`  会话 ${trusted.sessionId ?? '(拿不到)'} · 工作区 ${trusted.cwd ?? '(拿不到)'}`);
    lines.push('');
  }
  lines.push('想开始：直接说「用 SwarmOps 跑一个演示批次」，或先说「帮我看看守」让我只派看守。');
  return lines.join('\n');
}

/** `/swarmops` 的参数解析结果 */
export type ParsedCommandInput = { kind: 'check' } | { kind: 'guide' } | { kind: 'invalid'; text: string };

/** 解析 `rawInput`（斜杠命令后的原文）：空 = check，其余只认 check/guide 与中文别名 */
export function parseCommandInput(rawInput: unknown): ParsedCommandInput {
  const text = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (text === '') return { kind: 'check' };
  const lower = text.toLowerCase();
  if (lower === 'check' || lower === '检查') return { kind: 'check' };
  if (lower === 'guide' || lower === 'help' || lower === '说明' || lower === '帮助') return { kind: 'guide' };
  return { kind: 'invalid', text };
}

/** 宿主 CommandResult（只用到两种 kind） */
export type HostCommandResult = { kind: 'success'; text: string } | { kind: 'error'; text: string };

/** 宿主 commands 服务的最小形状 */
interface CommandsServiceLike {
  register: (definition: Record<string, unknown>) => unknown;
}

/** 注册结果（供 host 入口写诊断、供测试断言） */
export interface CommandRegistrationOutcome {
  registered: boolean;
  via: 'direct' | 'inject' | 'none';
  reason: string | null;
}

/** cordis 上下文的最小形状（不 import 宿主类型，避免与宿主版本耦合） */
interface HostContextLike {
  logger?: { info?: (message: string) => void; warn?: (message: string) => void };
  get?: (name: string, strict?: boolean) => unknown;
  inject?: (deps: string[], callback: (child: HostContextLike) => void) => unknown;
  commands?: unknown;
}

/** 运行期模块加载结果（`dist/core/firstrun.js` 是否可用） */
async function loadRuntimeFacts(): Promise<{ ok: boolean; reason: string | null }> {
  try {
    await import('../core/firstrun.js');
    return { ok: true, reason: null };
  } catch (error) {
    return { ok: false, reason: errorText(error) };
  }
}

/**
 * 注册 `/swarmops` 命令。
 *
 * 三条边界（OB3.1 明文要求）：
 *   ① **不注册到错误的 exports**：本模块由 `lib/index.js`（`exports["./dsh"]`）经 `dist/` 加载，
 *      不改 `exports` 映射、不动 `dist/index.js`（库 API）。
 *   ② **缺服务不静默消失**：拿不到 `commands` 时写 stderr，并在服务出现后经 `ctx.inject` 补注册。
 *   ③ **不崩宿主**：注册与执行都包 try/catch；handler 永远返回 CommandResult，不抛。
 */
export function registerSwarmopsCommand(
  ctx: HostContextLike,
  options: { packageRoot?: string | null; log?: (message: string) => void; env?: NodeJS.ProcessEnv } = {},
): CommandRegistrationOutcome {
  const packageRoot = typeof options.packageRoot === 'string' && options.packageRoot !== '' ? options.packageRoot : null;
  const log = typeof options.log === 'function'
    ? options.log
    : (message: string): void => { process.stderr.write(`[swarmops] ${message}\n`); };
  const env = options.env ?? process.env;

  const define = (host: { commands: CommandsServiceLike }): void => {
    host.commands.register({
      definitionId: COMMAND_DEFINITION_ID,
      name: COMMAND_NAME,
      description:
        'SwarmOps 首次体验入口：检查当前上下文/前置（默认），或看完整说明（guide）。'
        + '只检查与解释，不开窗、不写文件、不改权限。',
      input: { hint: '[check|guide]' },
      handler: async (invocation: CommandInvocationLike | undefined): Promise<HostCommandResult> => {
        try {
          const parsed = parseCommandInput(invocation?.rawInput);
          if (parsed.kind === 'invalid') {
            return { kind: 'error', text: `未知子命令 "${parsed.text}"。可用：/swarmops check（默认）· /swarmops guide` };
          }
          const trusted = readTrustedContext(invocation, env);
          if (parsed.kind === 'guide') return { kind: 'success', text: renderGuide({ trusted }) };
          const runtime = await loadRuntimeFacts();
          return {
            kind: 'success',
            text: renderCheck({
              packageRoot,
              trusted,
              exposure: detectRepoExposure(trusted.cwd ?? ''),
              demo: probeDemoDirs(trusted.cwd),
              runtime,
            }),
          };
        } catch (error) {
          // handler 抛错会被 commands 记为 error 并中断；这里自己收敛成可读结果，绝不上抛。
          return { kind: 'error', text: `/swarmops 执行失败（已收敛，未影响宿主）：${errorText(error)}` };
        }
      },
    });
  };

  // ① 直接可用
  let commands: unknown;
  try {
    commands = typeof ctx.get === 'function' ? ctx.get('commands', false) : ctx.commands;
  } catch (error) {
    return { registered: false, via: 'none', reason: `读 commands 服务失败：${errorText(error)}` };
  }
  if (commands !== undefined && commands !== null
    && typeof (commands as CommandsServiceLike).register === 'function') {
    try {
      define({ commands: commands as CommandsServiceLike });
      log('command registered /swarmops (check|guide) via commands service');
      return { registered: true, via: 'direct', reason: null };
    } catch (error) {
      const reason = `注册 /swarmops 失败：${errorText(error)}`;
      log(reason);
      return { registered: false, via: 'none', reason };
    }
  }

  // ② 服务还没就绪：挂 inject，等它出现后补注册（"不静默消失"的一半）
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['commands'], (child) => {
        try {
          const childCommands = typeof child.get === 'function' ? child.get('commands', false) : child.commands;
          if (childCommands === undefined || childCommands === null) {
            log('inject(commands) 回调里仍拿不到 commands 服务：/swarmops 未能注册（其余功能不受影响）');
            return;
          }
          define({ commands: childCommands as CommandsServiceLike });
          log('command registered /swarmops (check|guide) after commands service became available');
        } catch (error) {
          log(`注册 /swarmops 失败（inject 路径）：${errorText(error)}`);
        }
      });
      const reason = 'commands 服务尚未提供：已挂 inject，等它出现后补注册（不会静默消失）';
      log(reason);
      return { registered: false, via: 'inject', reason };
    } catch (error) {
      const reason = `inject(commands) 失败：${errorText(error)}`;
      log(reason);
      return { registered: false, via: 'none', reason };
    }
  }

  // ③ 宿主连 inject 都没有：明确报告，不假装注册成功
  const reason = '宿主上下文没有 commands 服务，也没有 ctx.inject：/swarmops 命令在本宿主上不可用（其余功能不受影响）';
  log(reason);
  return { registered: false, via: 'none', reason };
}
