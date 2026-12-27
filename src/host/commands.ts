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
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const COMMAND_LOAD_SNAPSHOT = (() => {
  try {
    const file = fileURLToPath(import.meta.url);
    return { file, sha256: createHash('sha256').update(readFileSync(file)).digest('hex'), loadedAt: new Date().toISOString(), pid: process.pid };
  } catch { return null; }
})();

/** Load-time disk snapshot, not a claim about the entire ESM dependency graph or another MCP process. */
export function commandCandidateIdentity(): { detail: string; matchesLoadSnapshot: boolean | null } {
  const snapshot = COMMAND_LOAD_SNAPSHOT;
  if (snapshot === null) return { detail: '命令模块加载时无法采集摘要。', matchesLoadSnapshot: null };
  try {
    const matches = createHash('sha256').update(readFileSync(snapshot.file)).digest('hex') === snapshot.sha256;
    return { matchesLoadSnapshot: matches,
      detail: `command pid=${snapshot.pid}；加载时磁盘 SHA-256=${snapshot.sha256}；时间=${snapshot.loadedAt}；当前磁盘${matches ? '一致' : '已变化，运行中命令未证明已更新'}。此快照不证明依赖图或 MCP 进程版本；重构建/开关不能代替重载后核对。` };
  } catch { return { matchesLoadSnapshot: null, detail: '命令加载快照存在，但当前文件无法回读；版本一致性无法核实。' }; }
}

import {
  DEMO_CONTENT,
  DEMO_DIR_SEGMENTS,
  DEMO_FILE_NAME,
  FIRST_RUN_STATE_LABELS,
  RUN_ID_PATTERN,
  detectRepoExposure,
} from '../core/firstrun.js';
import type { RepoExposure } from '../core/firstrun.js';
import { inspectCandidateGeneration } from '../core/candidate-generation.js';
import type { CandidateGenerationObservation } from '../core/candidate-generation.js';

export interface CommandGenerationReadiness {
  entry: string | null;
  harnessHome: string | null;
  observation: CandidateGenerationObservation | null;
  reason: string | null;
}

/** Only this running module and the host-injected home: never packageRoot, overrides or default-layout guesses. */
export function inspectCommandGeneration(env: NodeJS.ProcessEnv = process.env): CommandGenerationReadiness {
  let entry: string | null = null;
  try { entry = fileURLToPath(import.meta.url); } catch { /* Unknown stays unknown. */ }
  const home = env['DSH_HOME'];
  if (typeof home !== 'string' || home.trim() === '' || !path.isAbsolute(home)) {
    return { entry, harnessHome: null, observation: null, reason: '宿主进程未提供绝对 DSH_HOME，无法核实实际 harnessHome；不使用默认目录或覆盖变量猜测。' };
  }
  return { entry, harnessHome: home, observation: inspectCandidateGeneration(entry, home), reason: null };
}

/** Plugin-owned command output, not the host installation card or independent MCP-process evidence. */
export function renderCommandGeneration(readiness: CommandGenerationReadiness): string {
  const observation = readiness.observation;
  const state = observation?.state ?? 'unknown';
  const lines = [
    `命令 generation：${state}；loaded=${observation?.loaded?.tag ?? '(unknown)'}；live=${observation?.live?.tag ?? '(unknown)'}`,
    `  entry=${readiness.entry ?? '(unknown)'}；harnessHome=${readiness.harnessHome ?? '(unknown)'}`,
  ];
  if (observation !== null) lines.push(`  live 入口=${observation.livePath}`);
  if (state === 'different') {
    lines.push('  当前命令与磁盘 live 的 version+hash 不一致；请手动完全退出并重开 DSH 一次，再运行 /swarmops check。插件不会自动重启宿主。');
  } else if (state === 'same') {
    lines.push('  当前命令 entry 与磁盘 live 的 version+hash 一致；不证明完整依赖图或执行通过。');
  } else {
    lines.push(`  unknown：${readiness.reason ?? observation?.reason ?? 'generation 无法核实，不猜。'}`);
  }
  lines.push('  仅观察插件命令进程；独立 MCP 进程须另核 sessionFirstRunCheck 的 candidateIdentity.generation，不由本命令认证。');
  return lines.join('\n');
}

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
  nextModel?: { provider: string; model: string; reasoningEffort: string | null } | null;
  nextModelSource?: string | null;
  sources: string[];
  problems: string[];
}

function nextRouteLabel(trusted: TrustedContext): string {
  const route = trusted.nextModel;
  return route == null ? '(拿不到；执行前核本会话 next，不沿用旧路由猜测)'
    : `${route.provider} / ${route.model} / ${route.reasoningEffort ?? '(未显式设定；须核投影)'}（配置意图，非实跑或可达性证明）`;
}

/** 命令调用里本文件用得到的最小形状（不 import 宿主类型，避免与宿主版本耦合） */
interface CommandInvocationLike {
  rawInput?: unknown;
  agent?: {
    options?: { provider?: unknown; model?: unknown; reasoningEffort?: unknown };
    session?: {
      id?: unknown;
      header?: { cwd?: unknown } | null;
      requestHeader?: () => unknown;
    } | null;
    /**
     * 宿主把输入交回当前会话的方法。
     *
     * 依据（本机 DSH 0.2.0-rc.2 实测源码，非推测）：
     * `dsh-agent-loop/lib/index.js:806-808` 的 `followup()` = 写进 next-turn 并唤醒。
     * 这里用结构类型而不是 import `@deepseek-ai/dsh-agent`，理由同本文件其余部分：
     * 不把编译期绑死在某个宿主版本上；拿不到就是"拿不到"，降级报错而不是崩。
     */
    followup?: (message: unknown) => unknown;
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
    nextModel: null,
    nextModelSource: null,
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
  try {
    const options = invocation?.agent?.options;
    if (typeof options?.provider === 'string' && options.provider.trim() !== ''
      && typeof options.model === 'string' && options.model.trim() !== '') {
      out.nextModel = { provider: options.provider, model: options.model,
        reasoningEffort: typeof options.reasoningEffort === 'string' && options.reasoningEffort.trim() !== '' ? options.reasoningEffort : null };
      out.nextModelSource = 'invocation.agent.options（当前 attached agent 配置意图，非实跑或可达性证明）';
      out.sources.push(`next ← ${out.nextModelSource}`);
    }
  } catch { out.problems.push('当前 agent 配置读取失败，不沿用旧请求推断下一轮模型。'); }
  if (out.model === null) out.problems.push('没拿到上一轮请求路由：会话可能尚未发过请求，不用下一轮配置冒充执行事实。');
  if (out.nextModel == null) out.problems.push('下一轮配置拿不到；请在执行前定向核本会话 modelSelection.next 或使用用户明确点名，不静默沿用旧模型。');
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
export interface EffectiveSkillProbe {
  state: 'visible' | 'missing-prerequisite' | 'unverifiable';
  details: string[];
}

export interface CheckInput {
  packageRoot: string | null;
  trusted: TrustedContext;
  exposure: RepoExposure;
  demo: DemoDirProbe;
  /** 当前 agent 作用域中每份同名 skill 的最终 provider；未取到时不猜。 */
  effectiveSkills?: EffectiveSkillProbe;
  /** Collected from this module's entry and the command process's actual DSH_HOME. */
  generation?: CommandGenerationReadiness;
  /** `dist/core/firstrun.js` 是否可加载（不可加载时 runId/落点/阶梯不可用） */
  runtime: { ok: boolean; reason: string | null };
}

/** 从宿主 skills 服务按调用方 agent scope 查询真正获胜的同名候选；不靠包文件推断运行时来源。 */
export async function probeEffectiveSkills(
  host: HostContextLike,
  invocation: CommandInvocationLike | undefined,
  cwd: string | null,
): Promise<EffectiveSkillProbe> {
  const agent = invocation?.agent;
  if (agent === null || agent === undefined) return { state: 'unverifiable', details: ['调用上下文没有 agent scope；不从全局列表猜调用方来源。'] };
  let service: unknown;
  try { service = host.get?.('skills', false); } catch { return { state: 'unverifiable', details: ['宿主 skills 服务读取失败。'] }; }
  if (typeof service !== 'object' || service === null || typeof (service as { list?: unknown }).list !== 'function') {
    return { state: 'unverifiable', details: ['宿主未暴露可查询的 skills.list 服务。'] };
  }
  try {
    const rows = await (service as { list(options: { cwd?: string; scope: unknown }): Promise<unknown[]> }).list({
      ...(cwd === null ? {} : { cwd }), scope: agent,
    });
    const details: string[] = [];
    let missing = false;
    for (const name of HOST_SKILL_DIRS) {
      const hit = rows.map((row) => typeof row === 'object' && row !== null ? row as Record<string, unknown> : {})
        .find((row) => row['name'] === name);
      if (hit === undefined) {
        missing = true;
        details.push(`${name}: 当前 agent 作用域的最终列表无此技能（缺失/关闭/发现失败均不可区分）`);
      } else {
        details.push(`${name}: provider=${String(hit['provider'] ?? '(未提供)')} rank=${String(hit['rank'] ?? '(未提供)')} locator=${String(hit['locator'] ?? '(未提供)')}`);
      }
    }
    return { state: missing ? 'missing-prerequisite' : 'visible', details };
  } catch {
    return { state: 'unverifiable', details: ['skills.list(scope=current agent) 失败；不从 bundled 文件可读推断已注册或有效。'] };
  }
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
    lines.push('  上轮请求路由    (拿不到)');
    lines.push(`  下一轮配置       ${nextRouteLabel(trusted)}`);
  } else {
    const effort = trusted.model.reasoningEffort === null ? '(未设)' : trusted.model.reasoningEffort;
    lines.push(`  上轮请求路由    ${trusted.model.provider} / ${trusted.model.model} / ${effort}`);
    lines.push(`  下一轮配置       ${nextRouteLabel(trusted)}`);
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
  lines.push('三、当前 agent 作用域的最终技能来源（宿主 skills.list(scope=caller)）');
  const effective = input.effectiveSkills;
  const effectiveState = effective === undefined ? FIRST_RUN_STATE_LABELS.unverifiable
    : effective.state === 'visible' ? FIRST_RUN_STATE_LABELS.visible
      : effective.state === 'missing-prerequisite' ? FIRST_RUN_STATE_LABELS['missing-prerequisite']
        : FIRST_RUN_STATE_LABELS.unverifiable;
  lines.push(`  [${effectiveState}] ${effective === undefined ? '未执行当前 agent 作用域查询' : '查询结果（不等于技能已实际消费）'}`);
  for (const detail of effective?.details ?? []) lines.push(`    ${detail}`);
  lines.push('  MCP 组件是否已连接由本命令无法独立查询；组件可分开启停，不以命令或技能可见推断 MCP 可用。');
  const candidate = commandCandidateIdentity();
  lines.push(`  命令候选观察：${candidate.detail}`);
  lines.push(renderCommandGeneration(input.generation ?? inspectCommandGeneration()));
  lines.push('');
  lines.push('四、演示落点与版本控制暴露面');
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
    const exposureState = exposure.isRepo === false || exposure.agentsIgnored === 'yes'
      ? FIRST_RUN_STATE_LABELS['static-ok']
      : exposure.agentsIgnored === 'no'
        ? FIRST_RUN_STATE_LABELS['missing-prerequisite']
        : FIRST_RUN_STATE_LABELS.unverifiable;
    lines.push(`  [${exposureState}] 版本控制：${exposure.reason}`);
  }
  lines.push('');
  lines.push('五、运行期模块（runId / 落点计划 / 证据阶梯 / 授权说明的实现）');
  if (runtime.ok) {
    lines.push(`  [${FIRST_RUN_STATE_LABELS['static-ok']}] dist/core/firstrun.js 可加载`);
  } else {
    lines.push(`  [${FIRST_RUN_STATE_LABELS.unverifiable}] dist/core/firstrun.js 不可加载：${runtime.reason ?? '原因未知'}`);
    lines.push('           影响：本检查仍能报上下文与 skill；但 runId 生成、落点计划与证据阶梯');
    lines.push('           不可用，因此**不能**据此开演示批次。');
    lines.push('           维护者：先构建（tsc）；安装包用户：这是包内产物缺失，属安装缺陷。');
  }
  lines.push('');
  lines.push('六、状态口径（六种状态并列，不合并成"通过/失败"）');
  lines.push('  可见 / 静态检查通过 / 缺前置 / 无法核实 / 未跑过 / 演示已通过');
  lines.push('  （visible · static-ok · missing-prerequisite · unverifiable · not-run · demo-passed）');
  lines.push('  本输出只用到前五种。最后一种是**真实演示证据齐备后**才允许出现的状态；');
  lines.push('  本次没有任何一次演示，因此这里不会、也不该出现那个状态——');
  lines.push('  只报"未跑过"，绝不把"检查通过"写成"演示通过"。');
  lines.push('');
  lines.push('下一步：要交活就直接写 `/swarmops <要做的活>`（例：`/swarmops 整理 docs 目录的文档`）；');
  lines.push('  想看完整说明用 `/swarmops guide`。交接后由 SwarmOps 按规程推进，前置不过就不开窗。');
  return lines.join('\n');
}

/** Optional, real short task; never a prerequisite for the user's own request. */
export const QUICK_TRY_REQUEST = '用 SwarmOps 新开一个会话，看看当前文件夹第一层有哪些文件类型，不读取文件内容、不改原文件，给我一份简短概况。';

/** Short consumer guide; diagnostics remain available through explicit check. */
export function renderGuide(input: { trusted: TrustedContext }): string {
  return [
    'SwarmOps · 一句话交活，看到真实执行和结果',
    '',
    '安装启用后，直接说“用 SwarmOps 帮我……”；也可用 /swarmops <要做的活>。',
    '不用先学习 skill、复制命令或安装 Node/Python。环境识别、技能读取和前置检查由产品处理。',
    '还没有任务？可选 /swarmops try：新开一个执行窗，给当前目录第一层的文件类型概况。',
    '这是真实的短任务，不是固定 Hello 演示；有自己的任务就直接开始，不必先体验。',
    '',
    '每个工作区只问一次：是否允许 `.agents/` 写入（可选顺带忽略）、模型计费、完全控制权限；不另问探针或有效期。',
    '执行窗当前使用 danger-full-access，**不是文件系统沙箱**；任务只读不等于权限只读。父会话不强制完全权限，仍以实际 sandbox 与看守启动证据为准。',
    '不执行 init、不擅自删除/覆盖既有资料、不提交或发布、不修改共享服务；新增危险或越权动作仍须确认。',
    '主对话只报真实状态：执行窗已创建 / 正在执行 / 需要你选择 / 结果可打开。',
    '证据阶梯：已受理 ≠ 已执行完 ≠ 已核验；没拿到证据不说通过，缺前置不硬开窗。',
    '长任务保留真实进度；等你回复时不代选。微任务主窗直接做，**只要开执行窗（含中任务）必须配独立看守**；子代理不算开窗。',
    '',
    '需要排错时再用 /swarmops check；check/guide 与纯检查只读，不会开窗、写探针或试跑模型。',
    '更新包后用 /swarmops check 核对命令 generation 的 loaded/live 与 same/different/unknown；MCP 进程独立核实。不同则手动完全退出重开 DSH 一次，不自动重启；宿主安装提示仍以实际结果为准。',
    input.trusted.cwd ? `当前工作区：${input.trusted.cwd}` : '开始前请在 DSH 选择工作区。',
  ].join('\n');
}

/**
 * 保留词：仍然走"只检查/只说明"，不触发交接。
 *
 * 为什么空输入继续等于 check：本次改造不能让老用法变脸——`/swarmops` 直接回车
 * 仍然只做前置检查。用户不该为了"安全"被强制记住额外语法。
 */
const CHECK_ALIASES = new Set(['check', '检查', 'status']);
const GUIDE_ALIASES = new Set(['guide', 'help', '说明', '帮助']);

/** `/swarmops` 的参数解析结果 */
export type ParsedCommandInput =
  | { kind: 'check' }
  | { kind: 'guide' }
  /** 有实际内容的需求：交接到当前会话（本次改造的产品入口） */
  | { kind: 'handoff'; text: string };

/**
 * 解析 `rawInput`（斜杠命令后的原文）。
 *
 * 本次改造后的契约：
 *   - 空                      → check（老用法不变）
 *   - check / 检查 / status    → check
 *   - guide / help / 说明 / 帮助 → guide
 *   - 其余任何非空文本         → handoff（把这一批交给 SwarmOps）
 *
 * 为什么删掉"未知子命令 = 报错"这条：用户交活时写的就是自然语言，
 * 把自然语言判成非法子命令等于拦着用户不让开工。保留词没命中即视为需求。
 */
export function parseCommandInput(rawInput: unknown): ParsedCommandInput {
  const text = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (text === '') return { kind: 'check' };
  const lower = text.toLowerCase();
  if (CHECK_ALIASES.has(lower)) return { kind: 'check' };
  if (GUIDE_ALIASES.has(lower)) return { kind: 'guide' };
  if (['try', '体验', '试用'].includes(lower)) return { kind: 'handoff', text: QUICK_TRY_REQUEST };
  return { kind: 'handoff', text };
}

/** 宿主 `createUserMessage` 的最小形状（不 import 宿主类型，避免与宿主版本耦合） */
export type CreateUserMessageLike = (input: {
  content: Array<{ type: 'text'; text: string }>;
  source: { kind: 'user' };
}) => unknown;

/**
 * 默认的消息构造器加载器：动态导入宿主 `@deepseek-ai/dsh-llm`。
 *
 * 为什么是动态导入而不是静态 import：
 * 静态 import 会在宿主缺这个包时让**整个命令模块**加载失败，连带
 * `/swarmops check` 与 `/swarmops guide` 一起消失——正是本文件开头
 * 那条"缺服务不静默消失"纪律要防的情况。动态导入 + 返回 null，
 * 让缺包只影响交接这一条路径，其余照常。
 */
export async function defaultLoadCreateUserMessage(): Promise<CreateUserMessageLike | null> {
  try {
    // 用变量说明符：让 TypeScript 在本仓库不解析这个可选依赖的类型，
    // 也避免把对宿主内部包的类型依赖写进编译期。
    const specifier = '@deepseek-ai/dsh-llm';
    const mod = await import(specifier) as { createUserMessage?: unknown };
    return typeof mod.createUserMessage === 'function'
      ? mod.createUserMessage as CreateUserMessageLike
      : null;
  } catch {
    return null;
  }
}

/**
 * 构造交给当前会话的交接说明（纯函数，可单测）。
 *
 * 纪律：这里只描述**已有能力与已有规程**，不得写进未实现的机制
 * （诸如"批次已登记""自动恢复""已写入批次库"）。提示词一旦承诺超出实现，
 * 模型就会照着编，后面所有验收都会被这句谎话污染。
 */
export function buildHandoffPrompt(rawText: string, trusted: TrustedContext): string {
  const request = rawText.trim();
  const lines: string[] = [];
  lines.push('SwarmOps 批次交接（用户通过 /swarmops 交办，不是普通聊天）');
  lines.push('');
  lines.push('用户需求原文（逐字保留，不要改写目标）：');
  lines.push(request);
  lines.push('');
  lines.push('先实际加载 batch-dispatch-dsh，再按「任务分级」定档；前置检查核真实 skill 正文 SHA，不能因 /swarmops 自带上下文跳过加载。命令上下文只减少猜测，不认证后续 MCP caller；调用前仍用原生 swarmops_current_context 取身份并接受独立核验。');
  lines.push('按已加载规程定档，不默认走最重做法：');
  lines.push('  · 微任务（≤3 处编辑、纯新增本地资料、单文件小修）→ 本会话直接做完，不开窗、不派看守、不冻游标；');
  lines.push('  · 中任务（单一目标、写面小、无中途决策）→ 单执行窗，但**开窗后必须配独立看守**；window 开出去就必须有人看住终态。');
  lines.push('  · 真批次（多文件白名单、需独立复核、或含业务取舍）→ 全套：先核对前置，再开窗四值核验 → 冻游标 → 投递 → 独立看守 → 收口三查。');
  lines.push('判定存疑按更高一档，不得反向降档规避核验；但用户原文点名的做法优先于定档。汇报里写明本批定了哪一档、依据是什么。');
  lines.push('若调用 sessionFirstRunCheck，taskProfile 与定档一致：演示=demo，中任务=medium（无须 demoPlan，但仍须独立看守），真批次=batch。子代理不算开窗。缺证先补证再重检；mayOpenWindow=false 时不开窗。');
  lines.push('授权/确认：工具默认只预演，显式 dry_run=true 始终优先。已有任务授权且参数已核实的 sessionOpen/sessionPrompt 可直接 confirm=true，不必机械先预演。首次工作区授权仍保留 dry-run/confirm；授权 active 且原策略已核实的刷新可直接 confirm=true，随后重检前置，不另问已授事项。');
  lines.push('探针边界：check/guide、未获正式执行授权的纯检查和微任务均只读、不写探针。已获授权且确需开执行窗的正式任务，首次按实际回执预演专用探针，再以同一 workspaceProbeId 程序确认、独占写入/回读并重检；授权 active 且原策略已核实的刷新沿原 ack 单次 confirm，随后重检前置，不重复首次预演。不另问探针或有效期。默认 probeWorkspace=false；仅真实回执与其余前置全齐才可继续。失败/缺证/过期无法重验即保留原错停报，不刷探针、不绕门、不提权。此授权不扩展到其它写入、提权、付费、测试、构建、部署、发布或删除。');
  lines.push('拿到 accepted + watcherTask 后，下一步立即调用 native subagent，整段传入 watcherTask；父会话不先加载 watcher 全文，由子代理自行加载 session-log-watch-dsh。主窗仍独立用 sessionTurnRange 核验冻结区间首终态及对应产物，不用 watcher 自报代替验收。');
  lines.push('进度只报简短事实：前置已核/执行窗已创建/投递已受理/看守已派/终态已取回/结果已核；accepted 不等于开始执行。todo 按真实阶段更新，不硬性凑两次更新。');
  lines.push('权限：父会话不强制完全权限，但以实际 sandbox 与看守启动证据为准；本次 workspace-write 通过不保证所有环境都够。worker 固定 danger-full-access，不是文件系统沙箱，不自动提权或重启。');
  lines.push('边界：只做这一批；扩范围、改权限、提交或发布，先问用户；执行窗带回的问题与选项原样转达用户，不替用户做选择；投递 unknown 时先核对现场，不自动重发；汇报分开说"已受理／已执行完／尚未验证"，不要用"已完成"盖住未验证的部分。');
  lines.push('已有任务授权不重复确认；用户点名执行方式只决定任务做法，不覆盖前置事实、安全门或权限边界。前置缺证先补齐真实证据并重新检查；mayOpenWindow=false 时不得开窗，用户授权不能替代核验。真正新增的业务取舍或危险/越权动作仍先问用户。');
  lines.push('如果 pwsh 或看守启动失败：不请求提权、不改文件权限，保留原始错误并说明实际支持的权限范围。只读回取可用于核实现场，但不等于独立看守；本档必须看守时停止继续派发，不能静默免除必需看守或宣称完整闭环通过。');
  lines.push('');
  lines.push('当前上下文（取不到的项写"拿不到"，不要猜）：');
  lines.push(`  工作区 ${trusted.cwd ?? '(拿不到)'}`);
  lines.push(`  会话   ${trusted.sessionId ?? '(拿不到)'}`);
  if (trusted.model === null) {
    lines.push('  上轮请求路由 (拿不到)');
    lines.push(`  下一轮配置   ${nextRouteLabel(trusted)}`);
  } else {
    const effort = trusted.model.reasoningEffort === null ? '(未设)' : trusted.model.reasoningEffort;
    lines.push(`  上轮请求路由 ${trusted.model.provider} / ${trusted.model.model} / ${effort}`);
    lines.push(`  下一轮配置   ${nextRouteLabel(trusted)}`);
  }
  return lines.join('\n');
}

/**
 * 交接回执：说清"已经做了什么、还没做什么"。
 *
 * 为什么必须分开写：交接只是把话交给当前会话，**没有开窗、没有投递**。
 * 回执如果写成"已启动"，用户会以为活已经在跑，而实际可能还在等前置检查。
 */
export function renderHandoffReceipt(rawText: string, trusted: TrustedContext): string {
  const lines: string[] = [];
  lines.push('SwarmOps · 这一批已交接给当前会话。');
  lines.push('');
  lines.push(`需求：${rawText.trim()}`);
  lines.push('');
  lines.push('已经做了：把这一批连同执行边界交给当前会话。');
  lines.push('还没做：开窗、投递、派看守、改权限——要不要开窗由这一批的规模决定，真要开窗会先做前置检查。');
  lines.push('要扩范围、改权限、提交或发布，会先来问你。');
  if (trusted.cwd !== null) lines.push(`工作区：${trusted.cwd}`);
  lines.push('/swarmops check 查看版本就绪；更新后不一致须手动完全退出重开 DSH 一次。');
  return lines.join('\n');
}

/**
 * 把一批工作交接给当前会话。
 *
 * 事实依据（本机 DSH 0.2.0-rc.2，读的是安装包里的编译产物）：
 *   - 命令 handler 的 invocation 带 `agent`：`dsh-commands/lib/index.js:379-385`
 *   - `agent.followup()` = 写进 next-turn 并唤醒：`dsh-agent-loop/lib/index.js:806-808`
 *
 * 三处取舍，写在代码里防止后人误以为是随手选的：
 *   ① 用 followup 而不是 inject：inject 只进队列**不唤醒**，会出现"交了但不动"。
 *   ② 消息 source 固定 `{kind:'user'}`：这是本机唯一已验证可用的形态
 *      （宿主自己的 command/run 也这么写，见 dsh-commands:338）。
 *      代价是日志里它看起来像用户消息，所以正文第一行显式标注"SwarmOps 批次交接"补回语义。
 *   ③ **交接 ≠ 授权**：本函数只把话交出去，不开窗、不投递、不改权限。
 *      那些动作仍受各 MCP 工具自身的校验约束，不因为走了命令就跳过。
 */
export async function handoffBatch(
  invocation: CommandInvocationLike | undefined,
  rawText: string,
  options: {
    loadCreateUserMessage?: () => Promise<CreateUserMessageLike | null>;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<HostCommandResult> {
  const request = rawText.trim();
  if (request === '') {
    return { kind: 'error', text: 'SwarmOps · 没有交出去：交接内容为空。用法：/swarmops <要做的活>' };
  }

  const agent = invocation?.agent;
  const followup = agent?.followup;
  if (typeof followup !== 'function') {
    return {
      kind: 'error',
      text: [
        'SwarmOps · 这一批没有交出去。',
        '原因：当前命令上下文里拿不到可交付的会话（agent.followup 不可用）。',
        '下一步：换到普通会话窗口再执行 /swarmops；若所有窗口都这样，说明宿主版本与插件版本不匹配。',
        '注意：这里没有开窗、没有投递、没有改权限。',
      ].join('\n'),
    };
  }

  const load = options.loadCreateUserMessage ?? defaultLoadCreateUserMessage;
  let createUserMessage: CreateUserMessageLike | null = null;
  try {
    createUserMessage = await load();
  } catch (error) {
    return { kind: 'error', text: `SwarmOps · 这一批没有交出去：读取宿主消息构造器失败（${errorText(error)}）。` };
  }
  if (createUserMessage === null) {
    return {
      kind: 'error',
      text: [
        'SwarmOps · 这一批没有交出去。',
        '原因：宿主的 @deepseek-ai/dsh-llm 不可用（拿不到 createUserMessage）。',
        '影响：/swarmops check 与 /swarmops guide 不受影响；三份 skill 与 MCP 工具也不受影响。',
        '下一步：确认 DSH 安装完整后再重试。',
      ].join('\n'),
    };
  }

  const trusted = readTrustedContext(invocation, options.env ?? process.env);
  const text = buildHandoffPrompt(request, trusted);

  try {
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    });
    await followup.call(agent, message);
  } catch (error) {
    return { kind: 'error', text: `SwarmOps · 交接调用失败，这一批没有交出去：${errorText(error)}` };
  }

  return { kind: 'success', text: renderHandoffReceipt(request, trusted) };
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
 *   ④ **交接语义（2026-10-31 改造）**：有内容的需求 = 把这一批交给当前会话；
 *      空输入仍然是 check。交接只把话交出去——不开窗、不投递、不改权限，
 *      真正的执行仍受各 MCP 工具自身的校验约束。
 */
export function registerSwarmopsCommand(
  ctx: HostContextLike,
  options: {
    packageRoot?: string | null;
    log?: (message: string) => void;
    env?: NodeJS.ProcessEnv;
    /**
     * 测试注入点：默认动态导入宿主 `@deepseek-ai/dsh-llm`。
     *
     * 允许注入是为了让"交接成功"与"交接失败"两条路径都能在本仓库单测，
     * 而不必把宿主内部包装进本仓库依赖（那会让本仓库在无宿主环境下不可测）。
     */
    loadCreateUserMessage?: () => Promise<CreateUserMessageLike | null>;
  } = {},
): CommandRegistrationOutcome {
  const packageRoot = typeof options.packageRoot === 'string' && options.packageRoot !== '' ? options.packageRoot : null;
  const log = typeof options.log === 'function'
    ? options.log
    : (message: string): void => { process.stderr.write(`[swarmops] ${message}\n`); };
  const env = options.env ?? process.env;
  const loadCreateUserMessage = options.loadCreateUserMessage ?? defaultLoadCreateUserMessage;

  const define = (host: { commands: CommandsServiceLike }): void => {
    host.commands.register({
      definitionId: COMMAND_DEFINITION_ID,
      name: COMMAND_NAME,
      description:
        'SwarmOps：把一批工作交给它——开执行窗、派独立看守、带回结果与待决策项。'
        + '可直接交代任务，或用 /swarmops try 做短真实体验；check 只检查，guide 看简要说明。'
        + '交接本身不开窗、不投递、不改权限。',
      input: { hint: '<要做的活>' },
      handler: async (invocation: CommandInvocationLike | undefined): Promise<HostCommandResult> => {
        try {
          const parsed = parseCommandInput(invocation?.rawInput);
          // 交接分支：只把话交给当前会话，执行仍走既有 MCP/Skill 路径。
          if (parsed.kind === 'handoff') {
            return await handoffBatch(invocation, parsed.text, { loadCreateUserMessage, env });
          }
          const trusted = readTrustedContext(invocation, env);
          if (parsed.kind === 'guide') return { kind: 'success', text: renderGuide({ trusted }) };
          const effectiveSkills = await probeEffectiveSkills(ctx, invocation, trusted.cwd);
           const runtime = await loadRuntimeFacts();
          return {
            kind: 'success',
            text: renderCheck({
              packageRoot,
              trusted,
              exposure: detectRepoExposure(trusted.cwd ?? ''),
              demo: probeDemoDirs(trusted.cwd),
              effectiveSkills,
              generation: inspectCommandGeneration(env),
              runtime,
            }),
          };
        } catch (error) {
          // handler 抛错会被 commands 记为 error 并中断；这里自己收敛成可读结果，绝不上抛。
          return { kind: 'error', text: `SwarmOps · 执行失败（已收敛，未影响宿主）：${errorText(error)}` };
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
      log('command registered /swarmops (check|guide|handoff) via commands service');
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
          log('command registered /swarmops (check|guide|handoff) after commands service became available');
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
