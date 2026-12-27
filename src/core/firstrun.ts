/**
 * SwarmOps · 首次体验与可复用演示（OB3 合同层，纯函数 + 只读探测）
 *
 * 为什么要有这一层：OB1.6 把 demo 合同写成了文档，但**没有任何代码能算出它**——
 * runId 靠模型起名、落点靠模型拼路径、授权说明靠模型自由发挥、证据等级靠模型自称。
 * V2 §4.4/§4.5 要求的是"可判定"：唯一 runId、固定落点、一次说清、四态分层、
 * 四级证据严格累进。本文件把这五件事写成可复算的函数，MCP/CLI/文档共用同一份事实。
 *
 * 四态（V2 §4.4 硬要求，**不得合并**）：
 *   visible              看得见（工具/skill/命令出现在列表里）
 *   static-ok            静态检查通过（来源与文件可核）
 *   missing-prerequisite 缺前置（确定不可用，必须指路）
 *   unverifiable         无法核实（拿不到可信事实，不等于失败，也不等于可用）
 *   not-run              没跑过（**默认态**；不得渲染成已验证）
 *   demo-passed          最近一次真实演示通过（只有在证据阶梯到顶时才允许出现）
 *
 * 纪律：
 *   - 本文件只依赖 Node 内置模块，可被 type-stripping 直接导入（与 core/runtime.ts 同款约束）；
 *   - 除 `existsSync`/`readFileSync`/`statSync` 的只读探测外无副作用，**不建目录、不写文件**；
 *   - 不生成"看起来成功"的结论：`canClaimVerified` 只在三类证据齐备时为 true。
 */

import { createHash, randomInt } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** ============ 常量 ============ */

/** demo 产物的固定内容（不含用户名/模型自报身份——旧 demo「内容是你的名字」无法判定是谁写的） */
export const DEMO_CONTENT = 'Hello from SwarmOps';

/** demo 固定文件名（可判定，不随任务变化） */
export const DEMO_FILE_NAME = 'hello.txt';

/** demo 专用子目录（相对工作区根；不进 .agents/session/，那是交接档区） */
export const DEMO_DIR_SEGMENTS = ['.agents', 'demo'] as const;

/** 交接档目录（相对工作区根） */
export const HANDOFF_DIR_SEGMENTS = ['.agents', 'session'] as const;

/** runId 形态：`<yyyyMMdd-HHmmss>-<6 位小写字母或数字>`。**只允许本函数产出**，不接受模型起名。 */
export const RUN_ID_PATTERN = /^(\d{8})-(\d{6})-([a-z0-9]{6})$/u;

/** runId 随机段字符集（小写 + 数字：避免大小写不敏感文件系统上的歧义） */
const RUN_ID_CHARSET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** runId 碰撞时的重试上限（同一秒内最多试这么多次，仍撞则显式失败，绝不覆盖） */
const RUN_ID_MAX_ATTEMPTS = 32;

/** ============ 四态词汇（与 lib/firstrun.js 必须逐字一致；有测试断言） ============ */

/** 首次体验的状态分层（V2 §4.4） */
export type FirstRunState =
  | 'visible'
  | 'static-ok'
  | 'missing-prerequisite'
  | 'unverifiable'
  | 'not-run'
  | 'demo-passed';

/** 状态的中文标签（终端/命令输出用；不写"通过"二字，避免被读成验收结论） */
export const FIRST_RUN_STATE_LABELS: Record<FirstRunState, string> = {
  visible: '可见',
  'static-ok': '静态检查通过',
  'missing-prerequisite': '缺前置',
  unverifiable: '无法核实',
  'not-run': '未跑过',
  'demo-passed': '最近一次真实演示通过',
};

/** 阻塞级状态：出现即不得开窗（V2 §4.4「未满足前置就不开窗」） */
export const BLOCKING_STATES: readonly FirstRunState[] = ['missing-prerequisite', 'unverifiable'];

/** ============ runId 与落点 ============ */

/** 两位补零 */
function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * 按**本地系统时钟**格式化 runId 的时间段（OB1.6 §1.4 规定本地时间）。
 * 只接受 Date 对象：调用方必须先真取时钟（`Get-Date`/`new Date()`），
 * 不允许从任务文本里解析日期——日期幻觉会沿交接档全链路传播（2026-10-20 QA-R2-P2）。
 */
export function formatRunIdStamp(now: Date): string {
  return [
    String(now.getFullYear()).padStart(4, '0'),
    pad2(now.getMonth() + 1),
    pad2(now.getDate()),
  ].join('') + `-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
}

/**
 * 生成 runId 的随机段（6 位）。默认用 `crypto.randomInt`（无模偏差）。
 * @param random 测试注入：返回字符串的函数；生产不传。
 */
export function randomRunIdSuffix(random?: () => string): string {
  if (random !== undefined) {
    const value = random();
    if (typeof value !== 'string' || !/^[a-z0-9]{6}$/u.test(value)) {
      throw new TypeError(`runId 随机段必须是 6 位小写字母或数字，收到 "${String(value)}"`);
    }
    return value;
  }
  let out = '';
  for (let index = 0; index < 6; index += 1) {
    out += RUN_ID_CHARSET[randomInt(0, RUN_ID_CHARSET.length)];
  }
  return out;
}

/**
 * 生成 runId：`<yyyyMMdd-HHmmss>-<6 位随机>`。
 * **这是唯一的 runId 来源**；不接受调用方传入名字（模型生成的名字可能撞名或含误导信息）。
 */
export function generateRunId(now: Date = new Date(), random?: () => string): string {
  return `${formatRunIdStamp(now)}-${randomRunIdSuffix(random)}`;
}

/** 规范化路径比较（Windows 口径：去尾分隔符 + 统一反斜杠 + 大小写不敏感） */
function normPath(value: string): string {
  return value.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
}

/** demo 目录相对路径（`<runId>` 形态由 runId 决定，不接受外部拼装） */
export function demoRelativeDir(runId: string): string {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new TypeError(`runId 形态非法（应为 <yyyyMMdd-HHmmss>-<6位>）："${runId}"`);
  }
  return join(...DEMO_DIR_SEGMENTS, runId);
}

/** demo 产物相对路径 */
export function demoRelativeFile(runId: string): string {
  return join(demoRelativeDir(runId), DEMO_FILE_NAME);
}

/** 交接档相对路径（新建，不覆盖：文件名含 runId，天然唯一） */
export function handoffRelativePath(runId: string, now: Date): string {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new TypeError(`runId 形态非法（应为 <yyyyMMdd-HHmmss>-<6位>）："${runId}"`);
  }
  const date = `${String(now.getFullYear()).padStart(4, '0')}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  return join(...HANDOFF_DIR_SEGMENTS, `handoff-${date}-SwarmOps-demo-${runId}.md`);
}

/** 一次 demo 运行的完整落点计划（全部为绝对路径） */
export interface DemoRunPlan {
  runId: string;
  /** 工作区根（= 调用方 cwd，绝对路径） */
  cwd: string;
  /** demo 目录绝对路径（**新建**；已存在则换 runId） */
  dir: string;
  /** 产物绝对路径 */
  filePath: string;
  /** 产物内容（固定串） */
  content: string;
  /** 交接档绝对路径（新建） */
  handoffPath: string;
  /** 本次授权的**全部**写入点（除这些以外不写任何文件） */
  writeSet: string[];
  /** 生成时间（ISO；证据用） */
  createdAt: string;
}

/** planDemoRun 结果：成功给计划，失败给可读原因（不抛，便于 CLI 直接打印） */
export type DemoRunPlanResult =
  | { ok: true; plan: DemoRunPlan }
  | { ok: false; reason: string };

/**
 * 生成一次 demo 的运行计划。**只读**：只做 `existsSync` 撞名探测，不建目录、不写文件。
 * 成功只证明落点已规划；不证明 cwd 存在、可写或已由宿主添加，不证明当前身份或 skill 消费来源。
 *
 * 不覆盖规则（V2 §4.5）：目标目录已存在 ⇒ 换一个新 runId 重试；
 * 连续 {@link RUN_ID_MAX_ATTEMPTS} 次都撞 ⇒ 显式失败并说明，**绝不写入既有目录**。
 *
 * @param input.cwd 工作区根（绝对或相对，内部 resolve）
 * @param input.now 时钟（测试注入；默认 new Date()）
 * @param input.random runId 随机段来源（测试注入）
 */
export function planDemoRun(input: {
  cwd: string;
  now?: Date;
  random?: () => string;
}): DemoRunPlanResult {
  if (typeof input.cwd !== 'string' || input.cwd.trim() === '') {
    return { ok: false, reason: '缺少工作区 cwd（不接受空值；首测推荐空工作区）' };
  }
  const now = input.now ?? new Date();
  const cwd = resolve(input.cwd);
  for (let attempt = 0; attempt < RUN_ID_MAX_ATTEMPTS; attempt += 1) {
    const runId = generateRunId(now, input.random);
    const dir = join(cwd, demoRelativeDir(runId));
    const handoffPath = join(cwd, handoffRelativePath(runId, now));
    // 两个落点任一已存在都视为撞名：换下一个 runId（不覆盖、不清理）。
    if (existsSync(dir) || existsSync(handoffPath)) continue;
    const filePath = join(cwd, demoRelativeFile(runId));
    return {
      ok: true,
      plan: {
        runId,
        cwd,
        dir,
        filePath,
        content: DEMO_CONTENT,
        handoffPath,
        writeSet: [filePath, handoffPath],
        createdAt: now.toISOString(),
      },
    };
  }
  return {
    ok: false,
    reason:
      `连续 ${RUN_ID_MAX_ATTEMPTS} 次 runId 都与既有目录/交接档冲突。`
      + '这不是"稍后再试"的问题：请检查时钟是否异常，或工作区里是否已堆积大量同名 demo 目录。'
      + '本工具不会覆盖或删除任何既有目录。',
  };
}

/** 文本的 SHA-256（小写十六进制；证据用） */
export function sha256OfText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 产物核验结果（逐项可读，不做总分） */
export interface ArtifactCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface ArtifactVerdict {
  ok: boolean;
  /** 实际读到的路径（原样回显，便于与任务单对照） */
  path: string;
  sha256: string | null;
  bytes: number | null;
  mtimeMs: number | null;
  checks: ArtifactCheck[];
}

/**
 * 核验 demo 产物（**主窗从磁盘真读**，不接受 worker 自报）。
 *
 * 逐项检查（任一不满足即 ok=false，并给出具体项）：
 *   ① 路径 = 计划里那一个（禁被 worker 自报路径带偏；2026-10-19 QA-R3-P2 实证过写错位置还自报"已确认"）；
 *   ② 内容 = 固定串 `Hello from SwarmOps`；
 *   ③ 是本轮产物（mtime ≥ worker 轮次起点）——禁把旧批次残留当本批产物（2026-10-19 QA-R2 实证）；
 *   ④ 哈希与本次读到的内容一致（防"读一次报一次"两套值）。
 *
 * 能力边界（必须说清，否则就是温室验证）：本函数证明的是"这个路径上有这个内容、
 * 且时间晚于 worker 轮次起点"。它**不能**证明字节是被 worker 而非主窗写下的——
 * 那要靠看守证据与主窗纪律（主窗不得代写产物）共同保证，代码无法自证。
 */
export function verifyDemoArtifact(input: {
  plan: DemoRunPlan;
  /** 实际读取的路径（主窗应当用 plan.filePath 去读，这里再核一次） */
  actualPath: string;
  /** 实际读到的内容 */
  content: string;
  /** worker 本轮 turn/start 的时间（毫秒 epoch；拿不到就传 null ⇒ 该项记为无法核实） */
  workerTurnStartMs: number | null;
}): ArtifactVerdict {
  const checks: ArtifactCheck[] = [];
  const expectedPath = input.plan.filePath;
  const samePath = normPath(resolve(input.actualPath)) === normPath(expectedPath);
  checks.push({
    id: 'path',
    ok: samePath,
    detail: samePath
      ? `路径与计划一致：${expectedPath}`
      : `路径与计划不一致：读到 ${input.actualPath}；计划是 ${expectedPath}（禁被自报路径带偏）`,
  });

  const contentOk = input.content === DEMO_CONTENT;
  checks.push({
    id: 'content',
    ok: contentOk,
    detail: contentOk
      ? `内容为固定串 "${DEMO_CONTENT}"（${input.content.length} 字符）`
      : `内容不是固定串；实际前 80 字符：${JSON.stringify(input.content.slice(0, 80))}`,
  });

  let bytes: number | null = null;
  let mtimeMs: number | null = null;
  try {
    const stat = statSync(expectedPath);
    bytes = stat.size;
    mtimeMs = stat.mtimeMs;
  } catch {
    bytes = null;
    mtimeMs = null;
  }
  if (mtimeMs === null) {
    checks.push({ id: 'mtime', ok: false, detail: `无法 stat 产物：${expectedPath}` });
  } else if (input.workerTurnStartMs === null) {
    // 拿不到轮次起点 ⇒ 记为"无法核实"，但**不**因此判通过（ok=false 会让结论偏向保守，符合本批纪律）。
    checks.push({
      id: 'mtime',
      ok: false,
      detail: `产物 mtime=${new Date(mtimeMs).toISOString()}，但没拿到 worker 轮次起点，无法判定是本轮产物`,
    });
  } else {
    const fresh = mtimeMs >= input.workerTurnStartMs;
    checks.push({
      id: 'mtime',
      ok: fresh,
      detail: fresh
        ? `产物 mtime=${new Date(mtimeMs).toISOString()} 晚于 worker 轮次起点（本轮产物）`
        : `产物 mtime=${new Date(mtimeMs).toISOString()} 早于 worker 轮次起点 ${new Date(input.workerTurnStartMs).toISOString()}（疑似旧残留）`,
    });
  }

  const sha256 = sha256OfText(input.content);
  checks.push({
    id: 'sha256',
    ok: sha256 === sha256OfText(DEMO_CONTENT),
    detail: `sha256=${sha256}`,
  });

  return {
    ok: checks.every((check) => check.ok),
    path: input.actualPath,
    sha256,
    bytes,
    mtimeMs,
    checks,
  };
}

/** ============ 可信当前上下文（OB3.2） ============ */

/** 会话投影里本函数用得到的最小形状（避免把 SessionInfo 整个依赖进来） */
export interface TrustedSessionCandidate {
  sessionId: string;
  cwd?: string | null;
  modelSelection?: {
    lastUsed?: { provider?: string; model?: string; reasoningEffort?: string } | null;
    next?: { provider?: string; model?: string; reasoningEffort?: string } | null;
  } | null;
}

/** 可信上下文解析结果 */
export type TrustedContextResult =
  | {
    ok: true;
    sessionId: string;
    cwd: string;
    model: { provider: string; model: string; reasoningEffort: string; source: string } | null;
    /** 模型拿不到时的原因（ok 仍为 true：会话本身是可信的，只是没有路由事实） */
    modelGap: string | null;
    notes: string[];
  }
  | { ok: false; code: 'NO_IDENTITY' | 'SESSION_NOT_FOUND' | 'CWD_MISMATCH' | 'AMBIGUOUS'; message: string; hint: string };

/** 会话 id 双形态等价（主会话 `session-<uuid>` / 子代理裸 `<uuid>`，EN04 实测两种并存） */
function sessionIdMatches(listed: string, asked: string): boolean {
  return listed === asked || listed === `session-${asked}` || `session-${listed}` === asked;
}

/**
 * 从**正式会话投影**解析"当前会话 + 工作区 + 模型路由"（OB3.2 的可信取值路径）。
 *
 * 为什么不取 `session/list` 首条：首条是"最近更新的会话"，不是"主会话"。
 * 2026-10-19 QA-R3-P1 实证过这条坑——总调度误用首条（恰是观察者会话的
 * `modelreply/step-5-preview/max`），开出四窗连踩四轮阻塞。
 *
 * 为什么不用 `DSH_SESSION_ID`：它是**启动 MCP 进程**的那个会话（OB1 §4.2 前提 2），
 * MCP 服务所有工作区，用户在另一个窗口调工具时它会答错。故本函数**只**接受显式
 * 传入的 sessionId，并到 `session/list` 里逐项校验存在性与 cwd 一致性。
 *
 * 模型事实只认完整的 `modelSelection.lastUsed`（上一轮**实际**路由）。
 * `next` 仅为下一轮配置意图，不回退为实跑路由；历史 lastUsed 也不证明当前可达。
 *
 * @param input.sessions `session/list` 的条目（调用方拉取后传入，本函数不联网）
 * @param input.sessionId 调用方声明的会话 id；**不传就明确失败**，不回退到首条
 * @param input.cwd 调用方声明的工作区；与会话投影 cwd 必须一致
 */
export function resolveTrustedSessionContext(input: {
  sessions: readonly TrustedSessionCandidate[];
  sessionId?: string | null;
  cwd: string;
  /** Explicit opening-policy choice. next-config is configuration intent, never execution proof. */
  routePreference?: 'last-used' | 'next-config';
}): TrustedContextResult {
  const askedId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  if (askedId === '') {
    return {
      ok: false,
      code: 'NO_IDENTITY',
      message: '没有提供当前会话 id：本工具不会从 session/list 首条或任何近似条目猜"我是谁"。',
      hint:
        '由调用方（主窗）显式传本会话的 sessionId；它必须能在 session/list 里找到，且 cwd 与本次工作区一致。'
        + '宿主侧 `/swarmops check` 走的是另一条更可靠的路径（进程内 invocation.agent.session）。',
    };
  }
  const cwd = resolve(input.cwd);
  const hits = input.sessions.filter((item) => sessionIdMatches(item.sessionId, askedId));
  if (hits.length === 0) {
    return {
      ok: false,
      code: 'SESSION_NOT_FOUND',
      message: `session/list 里找不到会话 ${askedId}（共 ${input.sessions.length} 条）。`,
      hint: '确认 id 形态（主会话 session-<uuid> / 子代理裸 <uuid>）；本工具不猜、不改 id。',
    };
  }
  if (hits.length > 1) {
    return {
      ok: false,
      code: 'AMBIGUOUS',
      message: `会话 ${askedId} 在 session/list 里命中 ${hits.length} 条：${hits.map((item) => item.sessionId).join(', ')}。`,
      hint: '两种 id 形态同时存在时不自动选边；请传完整形态（session-<uuid>）。',
    };
  }
  const session = hits[0];
  const sessionCwd = typeof session.cwd === 'string' && session.cwd !== '' ? session.cwd : null;
  if (sessionCwd === null) {
    return {
      ok: false,
      code: 'CWD_MISMATCH',
      message: `会话 ${session.sessionId} 的投影里没有 cwd：无法证明它与本次工作区是同一个。`,
      hint: '不要用"大概是它"继续；换个有 cwd 投影的会话，或先在该会话里发一轮消息让投影落地。',
    };
  }
  if (normPath(sessionCwd) !== normPath(cwd)) {
    return {
      ok: false,
      code: 'CWD_MISMATCH',
      message: `会话 ${session.sessionId} 的 cwd=${sessionCwd}，与本次工作区 ${cwd} 不一致。`,
      hint: '这通常意味着传错了会话（例如把别的窗口当成了自己）。停下核对，不要继续开窗。',
    };
  }

  const notes: string[] = [
    `会话身份来自 session/list 投影（显式 id + cwd 一致），不是列表首条。`,
  ];
  const lastUsed = session.modelSelection?.lastUsed ?? null;
  const next = session.modelSelection?.next ?? null;
  const pick = (route: NonNullable<typeof lastUsed>, source: string) => {
    const provider = typeof route.provider === 'string' ? route.provider : '';
    const model = typeof route.model === 'string' ? route.model : '';
    const effort = typeof route.reasoningEffort === 'string' ? route.reasoningEffort : '';
    if (provider.trim() === '' || model.trim() === '' || effort.trim() === '') return null;
    return { provider, model, reasoningEffort: effort, source };
  };
  const useNext = input.routePreference === 'next-config' && next !== null;
  const selected = useNext ? next : lastUsed;
  const model = selected === null ? null : pick(selected, useNext
    ? 'session/list modelSelection.next（下一轮配置意图，仅用于选窗，不是实跑或可达性证明）'
    : 'session/list modelSelection.lastUsed（上一轮真实路由，非当前可达性证明）');
  const modelGap = model === null
    ? useNext
      ? '下一轮配置 next 不完整（provider/model/reasoningEffort）：不回退到用户可能已切走的 lastUsed；请明确模型。'
      : '缺完整 lastUsed（provider/model/reasoningEffort）：next 仅是配置意图，不能当实跑路由；请由用户点名，不猜默认值。'
    : null;
  if (next !== null) notes.push('modelSelection.next 只作配置意图；开窗可按显式 next-config 政策选用，执行事实仍须核 lastUsed。');
  return { ok: true, sessionId: session.sessionId, cwd: sessionCwd, model, modelGap, notes };
}

/** ============ Git / 隐私暴露（只读探测） ============ */

/** 仓库暴露面：是否在 Git 仓库内、`.agents/` 是否被忽略 */
export interface RepoExposure {
  /** null means ancestry could not be fully checked; never treat it as a verified non-repository. */
  isRepo: boolean | null;
  gitRoot: string | null;
  /** 'yes'=明确被忽略；'no'=明确没被忽略；'unknown'=无法判定（含 negate 规则） */
  agentsIgnored: 'yes' | 'no' | 'unknown';
  reason: string;
}

/** 从 cwd 向上找 `.git`（目录或文件都算：worktree 的 `.git` 是文件） */
function findGitRoot(start: string): string | null | undefined {
  let current = resolve(start);
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const metadata = statSync(join(current, '.git'));
      return metadata.isDirectory() || metadata.isFile() ? current : undefined;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return undefined;
}

/** 判断一行 .gitignore 是否忽略 `.agents`（只认最常见的几种写法，其余记 unknown） */
export function classifyIgnoreLine(line: string): 'yes' | 'no' | 'unknown' {
  const raw = line.trim();
  if (raw === '' || raw.startsWith('#')) return 'no';
  // negate 规则会让"被忽略"变得不可静态判定（父规则 + 子规则叠加），一律记 unknown，不猜。
  if (raw.startsWith('!')) return /(^|\/)\.agents(\/|$|\*)/u.test(raw) ? 'unknown' : 'no';
  const bare = raw.replace(/^\/+/u, '').replace(/\/+$/u, '');
  if (bare === '.agents' || bare === '**/.agents' || bare === '.agents/**' || bare === '**/.agents/**') return 'yes';
  if (bare === '*') return 'unknown';
  return 'no';
}

/**
 * 探测当前工作区的 Git/隐私暴露面（**只读**）。
 *
 * 为什么必须探测：V2 §4.5 要求"若接入真实仓库发现私有交接未被忽略，说明风险并另取
 * 相应配置写入授权，不偷偷改忽略规则"。本函数只**报告**，不写 `.gitignore`、不 stage。
 *
 * 能力边界：只看仓库根的一个 `.gitignore`，不处理子目录 `.gitignore`、全局 ignore、
 * `.git/info/exclude`。因此 'no' 也不等于"一定会被提交"，'unknown' 也不是错误——
 * 三者都只是"静态能看到的程度"。
 *
 * @param options.gitRoot 显式指定仓库根（**仅测试/嵌入方**用：默认从 cwd 向上探测）。
 *   `null` 表示"按不在仓库内处理"。生产调用不传。
 */
export function detectRepoExposure(cwd: string, options: { gitRoot?: string | null } = {}): RepoExposure {
  const gitRoot = options.gitRoot !== undefined ? options.gitRoot : findGitRoot(cwd);
  if (gitRoot === undefined) {
    return {
      isRepo: null,
      gitRoot: null,
      agentsIgnored: 'unknown',
      reason: 'Git 祖先探测达到只读上溯上限，或目录元信息无法读取：无法核实版本控制暴露面，不能按非仓库放行。',
    };
  }
  if (gitRoot === null) {
    return {
      isRepo: false,
      gitRoot: null,
      agentsIgnored: 'unknown',
      reason: '当前工作区不在 Git 仓库内（向上未找到 .git）：本次写入不会进入版本控制。',
    };
  }
  const ignorePath = join(gitRoot, '.gitignore');
  if (!existsSync(ignorePath)) {
    return {
      isRepo: true,
      gitRoot,
      agentsIgnored: 'no',
      reason: `仓库根 ${gitRoot} 没有 .gitignore：.agents/ 下的 demo 与交接档会出现在 git status 里（未被忽略）。`,
    };
  }
  let text: string;
  try {
    text = readFileSync(ignorePath, 'utf8');
  } catch (error: unknown) {
    return {
      isRepo: true,
      gitRoot,
      agentsIgnored: 'unknown',
      reason: `.gitignore 不可读（${error instanceof Error ? error.message : String(error)}）：无法判断 .agents/ 是否被忽略。`,
    };
  }
  let verdict: 'yes' | 'no' | 'unknown' = 'no';
  const hitLines: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const state = classifyIgnoreLine(line);
    if (state === 'yes') {
      verdict = 'yes';
      hitLines.push(line.trim());
    } else if (state === 'unknown') {
      verdict = 'unknown';
      hitLines.push(line.trim());
    }
  }
  if (verdict === 'yes') {
    return {
      isRepo: true,
      gitRoot,
      agentsIgnored: 'yes',
      reason: `仓库根 .gitignore 已忽略 .agents/（命中：${hitLines.join(' / ')}）。`,
    };
  }
  if (verdict === 'unknown') {
    return {
      isRepo: true,
      gitRoot,
      agentsIgnored: 'unknown',
      reason: `.gitignore 里有无法静态判定的规则（${hitLines.join(' / ')}）：不猜结论，请自行确认 .agents/ 是否会被提交。`,
    };
  }
  return {
    isRepo: true,
    gitRoot,
    agentsIgnored: 'no',
    reason: `仓库根 .gitignore 没有忽略 .agents/：demo 产物与交接档会出现在 git status 里（本工具不会替你改忽略规则）。`,
  };
}

/** ============ 前置检查与四态判定 ============ */

/** 一条前置检查项（id 供程序判定，label/detail 给人看） */
export interface FirstRunCheck {
  id: string;
  label: string;
  state: FirstRunState;
  detail: string;
  hint?: string;
}

/** 规划、目录观察与未证权限/宿主归属分开；只 stat，不写探针、不添加工作区。 */
export function buildWorkspacePreflightChecks(cwd: string, planned: DemoRunPlanResult): FirstRunCheck[] {
  let directory: FirstRunCheck;
  try {
    const isDirectory = statSync(resolve(cwd)).isDirectory();
    directory = {
      id: 'workspace-directory', label: '工作区目录存在性',
      state: isDirectory ? 'static-ok' : 'missing-prerequisite',
      detail: isDirectory ? `只读 stat 已见目录：${resolve(cwd)}；不证明可写或宿主已添加。` : 'cwd 指向非目录。',
    };
  } catch (error: unknown) {
    const code = (error as { code?: string }).code;
    directory = {
      id: 'workspace-directory', label: '工作区目录存在性',
      state: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing-prerequisite' : 'unverifiable',
      detail: `只读 stat 未能确认目录（${code ?? 'unknown'}）；不创建或修复。`,
    };
  }
  return [
    {
      id: 'workspace-plan', label: '落点规划（仅撞名检查）',
      state: planned.ok ? 'static-ok' : 'missing-prerequisite',
      detail: planned.ok ? `计划落点：${planned.plan.dir}；尚未创建，不代表可用。` : planned.reason,
    },
    directory,
    {
      id: 'workspace', label: '工作区可写性', state: 'unverifiable',
      detail: '未做写探针；落点规划或目录存在不证明当前权限可写。',
    },
    {
      id: 'workspace-registration', label: '宿主已添加真实根工作区', state: 'unverifiable',
      detail: '未核宿主工作区归属；cwd 或会话投影一致不等于宿主已添加真实项目根。不得自动添加或复制配置。',
    },
    {
      id: 'bundled-skill-consumption', label: '当前 agent 的 bundled skill 消费来源', state: 'unverifiable',
      detail: '包内文件可读、provider 注册或同名 skill 可见均不证明当前消费 bundled 版本；未取得当前消费来源，不同步用户副本。',
    },
  ];
}

/** 前置检查结论 */
export interface PreflightVerdict {
  /** ready=可以开窗；blocked=缺前置；unknown=有无法核实的项 */
  verdict: 'ready' | 'blocked' | 'unknown';
  /** 是否允许开窗（只有 ready 才为 true） */
  mayOpenWindow: boolean;
  /** 兼容旧返回字段；事实核验不能由用户授权覆盖，因此恒为 false。 */
  requiresUserOverride: boolean;
  /** 存在缺前置或无法核实项时为 true：补齐真实证据后必须重新检查。 */
  requiresEvidence: boolean;
  blockers: FirstRunCheck[];
  unknowns: FirstRunCheck[];
  /** 一句话结论（终端直出用） */
  summary: string;
}

/**
 * 判定前置是否齐备（V2 §4.4「未满足前置就不开窗」）。
 *
 * 规则（刻意保守）：
 *   - 任一 `missing-prerequisite` ⇒ blocked，不得开窗；
 *   - 任一 `unverifiable` ⇒ unknown，同样**不开窗**；必须补齐证据重新检查，用户授权不覆盖事实；
 *   - `not-run` 是首跑前的正常态，**不阻塞**（它只是"这个闭环还没跑过"，不是缺前置）；
 *   - `visible` / `static-ok` / `demo-passed` 不阻塞。
 */
export function judgePreflight(checks: readonly FirstRunCheck[]): PreflightVerdict {
  const blockers = checks.filter((check) => check.state === 'missing-prerequisite');
  const unknowns = checks.filter((check) => check.state === 'unverifiable');
  const mayOpenWindow = blockers.length === 0 && unknowns.length === 0;
  const verdict: PreflightVerdict['verdict'] = blockers.length > 0
    ? 'blocked'
    : unknowns.length > 0 ? 'unknown' : 'ready';
  const parts: string[] = [];
  if (blockers.length > 0) {
    parts.push(`缺前置 ${blockers.length} 项：${blockers.map((item) => item.label).join('、')}——本次不开窗`);
  }
  if (unknowns.length > 0) {
    parts.push(`无法核实 ${unknowns.length} 项：${unknowns.map((item) => item.label).join('、')}——本次不开窗；补齐证据后重新检查，授权不能替代核验`);
  }
  if (parts.length === 0) {
    parts.push('前置齐备：可以进入一次性授权说明，用户确认后再开窗');
  }
  return {
    verdict,
    mayOpenWindow,
    requiresUserOverride: false,
    requiresEvidence: blockers.length > 0 || unknowns.length > 0,
    blockers,
    unknowns,
    summary: parts.join('；'),
  };
}

/** ============ 一次性授权说明（V2 §4.4） ============ */

/** 授权说明的输入事实（全部来自调用方已核实的事实，不接受模型编造） */
export interface AuthorizationBriefingInput {
  plan: DemoRunPlan;
  /** 模型路由：provider/model/effort + **来源说明**（必须写清是"用户点名"还是"主会话 lastUsed"） */
  modelRoute: {
    provider: string;
    model: string;
    reasoningEffort: string;
    source: string;
  };
  /** 看守启动命令（launcher 输出；null 表示还拿不到，必须显式说"未取到"） */
  watcherLauncher: string | null;
  repoExposure: RepoExposure;
  /** 工作区是否为空目录（初测推荐空工作区；null=未探测） */
  workspaceEmpty: boolean | null;
}

/**
 * 生成"首次写入前的一次性说明"（V2 §4.4 五件事 + 不做清单）。
 *
 * 纪律：本函数**只产出文本**，不判断用户是否同意；授权到手后按既有 dry-run/confirm
 * 合同执行，**不把每个工具调用都变成人工问答**。
 */
export function buildAuthorizationBriefing(input: AuthorizationBriefingInput): string {
  const { plan, modelRoute, watcherLauncher, repoExposure, workspaceEmpty } = input;
  const lines: string[] = [];
  lines.push('SwarmOps 首次运行 · 一次性说明（只问这一次，之后不再逐步追问）');
  lines.push('');
  lines.push('1) 会开几个会话');
  lines.push('   - 1 个执行窗（worker）：真正干活的会话，任务完成后你可以直接打开看。');
  lines.push('   - 1 个独立看守（watcher）：只读跟踪，不评分、不代写产物、不改权限。');
  lines.push('   - 主窗（就是这里）只做投递、收口核验与汇报，不代写产物。');
  lines.push('');
  lines.push('2) 会写哪些本地文件（除此之外不写任何文件）');
  for (const target of plan.writeSet) lines.push(`   - ${target}`);
  lines.push(`   - 产物内容固定为 "${DEMO_CONTENT}"，落在**新建**目录 ${plan.dir}`);
  lines.push('   - 目标目录/交接档已存在时会自动换一个新的 runId，绝不覆盖、绝不删除既有文件。');
  lines.push('');
  lines.push('3) 用哪条模型路由、可能产生费用');
  lines.push(`   - provider=${modelRoute.provider} / model=${modelRoute.model} / reasoningEffort=${modelRoute.reasoningEffort}`);
  lines.push(`   - 来源：${modelRoute.source}`);
  lines.push('   - 费用：取决于该模型与你账户的计费方式，本次不预估金额（不编造数字）；');
  lines.push('     演示只有一轮极短任务，用量很小，但仍是真实计费调用。');
  lines.push('');
  lines.push('4) 执行窗权限与真实风险');
  lines.push('   - 权限固定为 danger-full-access（DSH 完全控制），不接受本工具传入其它值。');
  lines.push('   - 这意味着：**它不是文件系统沙箱**。执行窗在本机拥有与你相同的文件读写能力，');
  lines.push('     上下文隔离不等于文件/进程隔离。演示任务被限定在新建目录内，但越界在技术上不受限。');
  lines.push('   - 已知取舍：workspace-write 在 Windows 桌面 DSH 上会让 pwsh 通道全瘫（D36 实测），');
  lines.push('     所以本版不提供更窄的默认值；要更窄的权限需另行设计并单独授权。');
  lines.push('');
  lines.push('5) 看守怎么启动');
  if (watcherLauncher === null) {
    lines.push('   - 未取到启动命令（launcher 不可用）⇒ 这是**无法核实**项，不会带着它开窗。');
  } else {
    lines.push(`   - ${watcherLauncher}`);
  }
  lines.push('');
  lines.push('6) 本次明确不做的事');
  lines.push('   - 不执行 init、不修改既有 AGENTS.md、不复制用户级 skill、不 stage Git、不改忽略规则。');
  lines.push('   - 不删除任何文件；不覆盖任何既有文件；不动宿主配置。');
  lines.push('');
  lines.push('7) 版本控制与隐私');
  lines.push(`   - ${repoExposure.reason}`);
  if (repoExposure.isRepo) {
    lines.push('   - 若你希望这些文件不进版本控制，请自行决定并单独授权改忽略规则（本工具不会偷偷改）。');
  }
  if (workspaceEmpty !== null) {
    lines.push(`   - 工作区是否为空：${workspaceEmpty ? '是（推荐，首测用空工作区）' : '否（含既有内容；演示仍只写上面两个新文件）'}`);
  }
  lines.push('');
  lines.push('确认后我会：开 1 个执行窗 → 投递演示任务 → 派 1 个独立看守 → 回到这里从磁盘回读核验。');
  return lines.join('\n');
}

/** ============ 证据阶梯（V2 §4.5：不跳级、不冒充） ============ */

/** 一次 demo 运行的证据记录（缺项一律按"没到那一级"处理） */
export interface DemoEvidenceRecord {
  runId: string;
  cwd: string;
  /** worker 会话 id（没开成窗为 null） */
  workerSessionId: string | null;
  /** 看守后台作业 id（没派为 null） */
  watcherJobId: string | null;
  /** 投递时冻结的游标 */
  frozenAfterSeq: number | null;
  /** 看守报出的终态 seq（非终态为 null） */
  turnEndSeq: number | null;
  /** 终态 kind（aborted/error 也算有终态，但**不是**交付通过） */
  turnEndKind: 'completed' | 'aborted' | 'error' | null;
  /** 投递状态：accepted 只表示上游受理 */
  deliveryState: 'accepted' | 'unknown' | 'rejected' | null;
  /** 产物核验是否通过（verifyDemoArtifact().ok） */
  artifactVerified: boolean;
  /** 主窗是否**从磁盘**回读过产物 */
  mainWindowReadBack: boolean;
  /** MCP 内存签发计划、accepted 请求、worker 真实日志和原冻结区间的独立关联。 */
  independentCorrelation?: {
    source: 'independent-readback';
    runId: string;
    cwd: string;
    workerSessionId: string;
    /** 兼容既有可信适配层的完整关联结构；缺此项时仅是 worker 子证据。 */
    watcherJobId?: string;
    frozenAfterSeq: number;
    turnEndSeq: number;
    turnEndKind: 'completed' | 'aborted' | 'error';
    firstTurnEndAfterFreeze: boolean;
  } | null;
  /** 独立 watcher 的关联；调用方自报 job id 不得填入此字段。 */
  independentWatcherCorrelation?: {
    source: 'independent-readback';
    runId: string;
    cwd: string;
    workerSessionId: string;
    watcherJobId: string;
    frozenAfterSeq: number;
    turnEndSeq: number;
    turnEndKind: 'completed' | 'aborted' | 'error';
    firstTurnEndAfterFreeze: boolean;
  } | null;
}

/** 阶梯的一级 */
export interface EvidenceStep {
  id: 'accepted' | 'completed' | 'candidate-delivery' | 'verified-pass';
  label: string;
  reached: boolean;
  note: string;
}

/** 阶梯结论 */
export interface EvidenceLadder {
  steps: EvidenceStep[];
  /** 目前**可以**声称到哪一级（none = 一级都不到） */
  claimable: 'none' | 'accepted' | 'completed' | 'candidate-delivery' | 'verified-pass';
  /** 只有到顶才为 true：任何其它情况都不许写"已验证通过" */
  canClaimVerified: boolean;
  /** 原合同：worker + watcher + 原冻结区间完整关联；单个子证据不补全链。 */
  correlationState: 'verified' | 'unverifiable';
  workerCorrelationState: 'verified' | 'unverifiable';
  /** watcher 关联独立状态；调用方自报 id 不能使其 verified。 */
  watcherCorrelationState: 'verified' | 'unverifiable';
  /** 需要显式说明的警示（unknown 不重投、aborted/error 不自动恢复等） */
  warnings: string[];
}

/**
 * 把证据记录映射成四级阶梯。
 *
 * 为什么必须分级：`turn/end completed` 只是轮次结束，不是验收通过（调度 skill 硬约束 6）；
 * `accepted` 只是上游受理（不是已唤醒/已完成）；看守只报不判。四级缺一不可：
 *   accepted（上游受理）→ completed（轮次终态）→ candidate-delivery（产物核验）
 *   → verified-pass（主窗回读 + 游标对齐）
 */
export function buildEvidenceLadder(record: DemoEvidenceRecord): EvidenceLadder {
  const warnings: string[] = [];

  const accepted = record.deliveryState === 'accepted';
  const hasEndReport = record.turnEndSeq !== null || record.turnEndKind !== null;
  if (record.deliveryState === 'unknown' || record.deliveryState === null) {
    warnings.push(`投递状态 ${record.deliveryState === null ? 'null（缺失）' : 'unknown'}：受理待核，不升级；不证明已发出或未投递，**禁止据此自动重发**。`);
  }
  if (record.deliveryState === 'rejected') {
    warnings.push(hasEndReport
      ? '投递 rejected 与后续终态报告冲突：降级待核，不推断本轮未开始，禁止自动重投；后续证据不自动补 accepted。'
      : '投递 rejected：未取得 accepted，不能推断现场必未执行；先核拒绝原因与现场，禁止自动重投。');
  }
  if (record.turnEndKind === 'aborted') {
    warnings.push('轮次终态 aborted（用户/上游中止）：原样回报，不是交付通过，不自动恢复。');
  }
  if (record.turnEndKind === 'error') {
    warnings.push('轮次终态 error：按上游错误详情原样回报，不自动重试。');
  }

  const nonempty = (value: string | null) => typeof value === 'string' && value.trim() !== '';
  const workerPresent = nonempty(record.workerSessionId);
  const watcherPresent = nonempty(record.watcherJobId);
  const cursorAligned = record.frozenAfterSeq !== null && Number.isSafeInteger(record.frozenAfterSeq)
    && record.frozenAfterSeq >= -1
    && record.turnEndSeq !== null && Number.isSafeInteger(record.turnEndSeq)
    && record.turnEndSeq >= 0 && record.turnEndSeq > record.frozenAfterSeq;
  const link = record.independentCorrelation;
  const workerCorrelated = workerPresent && cursorAligned && link !== null && link !== undefined
    && link.source === 'independent-readback'
    && link.runId === record.runId && nonempty(record.runId) && nonempty(record.cwd)
    && normPath(link.cwd) === normPath(record.cwd)
    && link.workerSessionId === record.workerSessionId
    && link.frozenAfterSeq === record.frozenAfterSeq && link.turnEndSeq === record.turnEndSeq
    && link.turnEndKind === record.turnEndKind && link.firstTurnEndAfterFreeze === true;
  // Legacy trusted adapters used one combined link; do not mistake a worker-only link for that contract.
  const watcherLink = record.independentWatcherCorrelation === undefined
    ? link?.watcherJobId === undefined ? null : { ...link, watcherJobId: link.watcherJobId }
    : record.independentWatcherCorrelation;
  const watcherCorrelated = workerCorrelated && watcherPresent && watcherLink !== null && watcherLink !== undefined
    && watcherLink.source === 'independent-readback'
    && watcherLink.runId === record.runId && normPath(watcherLink.cwd) === normPath(record.cwd)
    && watcherLink.workerSessionId === record.workerSessionId && watcherLink.watcherJobId === record.watcherJobId
    && watcherLink.frozenAfterSeq === record.frozenAfterSeq && watcherLink.turnEndSeq === record.turnEndSeq
    && watcherLink.turnEndKind === record.turnEndKind && watcherLink.firstTurnEndAfterFreeze === true;
  if (!workerPresent) warnings.push('没有 worker 会话 id：worker 关联 unverifiable，不升级到 completed。');
  if (!watcherPresent) warnings.push('没有看守作业 id：完整关联缺证，不升级到 completed。');
  else if (!watcherCorrelated) warnings.push('watcher id 虽有报告，但没有独立关联的 watcher 终态回执；不得升级到 completed 或 verified-pass。');
  if (!cursorAligned && hasEndReport) {
    warnings.push('终态 seq 没有落在冻结游标之后，或游标不是合法安全整数：原冻结区间无法对齐，不升级。');
  }
  if (!workerCorrelated) {
    warnings.push('worker/request 关联 unverifiable：需同一进程计划、accepted request、精确日志正文及冻结游标之后的首个终态；调用方自报与较大 seq 不补证。不得猜 request 归属。');
  }
  const correlated = workerCorrelated && watcherCorrelated;
  if (!correlated) warnings.push('独立关联 unverifiable：调用方自报、非空身份和 seq 较大均不是独立证明；不补 accepted，不自动重投。');
  // 保留原严格累进合同：worker 与 watcher 的完整关联缺一，不升级 completed。
  const completed = accepted && correlated && record.turnEndKind === 'completed';
  const candidate = completed && record.artifactVerified;
  const passed = candidate && record.mainWindowReadBack && watcherCorrelated;
  if (candidate && !record.mainWindowReadBack) {
    warnings.push('产物核验过了，但主窗还没从磁盘回读：不许把"worker 自报"当验收，先自己读一遍。');
  }

  const steps: EvidenceStep[] = [
    {
      id: 'accepted',
      label: '上游已受理（accepted）',
      reached: accepted,
      note: accepted
        ? '投递已被上游受理；这只说明"消息进去了"，不代表开始执行、更不代表完成。'
        : '没有明确 accepted：unknown/null 或 rejected 保留待核，全部后级不可 reached；禁止自动重投。',
    },
    {
      id: 'completed',
      label: '轮次终态 completed',
      reached: completed,
      note: completed
        ? `turn/end kind=completed @seq ${String(record.turnEndSeq)}；轮次结束 ≠ 交付通过。`
        : `没有可升级的 completed 证据：缺 server-recorded accepted、worker 精确日志关联、合法冻结区间或没有 completed 终态（报告 kind=${String(record.turnEndKind)}）；现场待核。`,
    },
    {
      id: 'candidate-delivery',
      label: '候选交付（产物核验通过）',
      reached: candidate,
      note: candidate
        ? '产物路径/内容/时间/哈希四项核验通过：可以称为"候选交付"。'
        : completed ? '产物尚未通过四项核验：不构成候选交付。' : '前级 completed 未满足；即使文件核验通过也不得跳级为候选交付。',
    },
    {
      id: 'verified-pass',
      label: '核验通过（主窗回读 + 游标对齐 + 有看守）',
      reached: passed,
      note: passed
        ? '三类证据（轮次/文件动作/内容）齐备且主窗已独立回读：可以说"本次演示通过"。'
        : '尚未齐备：还须独立关联 watcher 的实际 relay 终态；调用方自报 job id、worker 终态或产物回读均不能代替看守回执。',
    },
  ];

  const claimable: EvidenceLadder['claimable'] = passed
    ? 'verified-pass'
    : candidate ? 'candidate-delivery' : completed ? 'completed' : accepted ? 'accepted' : 'none';

  return {
    steps,
    claimable,
    canClaimVerified: claimable === 'verified-pass',
    correlationState: correlated ? 'verified' : 'unverifiable',
    workerCorrelationState: workerCorrelated ? 'verified' : 'unverifiable',
    watcherCorrelationState: watcherCorrelated ? 'verified' : 'unverifiable',
    warnings,
  };
}

/** ============ 失败/挂起/停止后的提示（OB3.6） ============ */

/** 需要给提示的场景（每一条都对应 V2 §4.6 的一行） */
export type RecoveryScenario =
  | 'waiting-input'
  | 'rejected'
  | 'failed'
  | 'delivery-unknown'
  | 'no-progress'
  | 'watch-stopped'
  | 'watch-failed'
  | 'unmet-prerequisite';

/** 一个场景的提示卡 */
export interface RecoveryCard {
  scenario: RecoveryScenario;
  /** 一句话状态（给用户看的第一行） */
  headline: string;
  /** 现在能做什么 */
  next: string[];
  /** 明确禁止的事（防冒充/防误动作） */
  forbidden: string[];
  /** 主窗是否仍可交互（true = 用户随时能插话） */
  mainWindowInteractive: boolean;
}

/** 场景提示表（纯数据；renderRecovery 负责拼文本） */
export const RECOVERY_CARDS: Record<RecoveryScenario, RecoveryCard> = {
  'waiting-input': {
    scenario: 'waiting-input',
    headline: '执行窗挂起了，在等外部输入（不是失败，也不是完成）',
    next: [
      '把 worker 的**原问题与选项**逐字转达给用户，拿到明确选择后再回投。',
      '弹卡片走 sessionAnswerQuestion（label 原文）；文字选项走 sessionPrompt。',
      '回投后不改冻结游标（同一轮），以看守的新事件确认唤醒。',
    ],
    forbidden: [
      '不替用户选、不在没问过用户时回投。',
      '不把挂起当整轮失败；不因为"没等到完成"重开一扇窗。',
      '不用 sessionPrompt 投文本来代替答卡（不兑现挂起的 tool/call）。',
    ],
    mainWindowInteractive: true,
  },
  rejected: {
    scenario: 'rejected',
    headline: '动作报告被拒绝（rejected；不是失败，执行现场仍待核）',
    next: [
      '保留拒绝原因；核参数、前置、授权与现场，不推断本轮必未开始。',
      '若同时有后续终态，按冲突待核；保持原 worker 与原冻结区间，不自动重新冻结再投。',
    ],
    forbidden: ['禁止自动重投；不把后续终态自动补成 accepted。', '不绕过确认门，不凭 rejected 声称本轮必未执行。'],
    mainWindowInteractive: true,
  },
  failed: {
    scenario: 'failed',
    headline: '本轮失败（aborted / error / 读取失败）',
    next: [
      'aborted、error、读取失败是三种不同状态，原样回报，不合并。',
      'error 要带上游错误详情；aborted 说明是谁中止的（用户/上游）。',
      '需要继续时重新冻结游标再投新一轮，不复用旧游标。',
    ],
    forbidden: [
      '不自动重试、不自动重发。',
      '不把"看守读取失败"说成"worker 失败"——看守失败不等于业务失败。',
    ],
    mainWindowInteractive: true,
  },
  'delivery-unknown': {
    scenario: 'delivery-unknown',
    headline: '投递状态未知（不证明已发出，也不证明没发出）',
    next: [
      '先核现场：看目标窗是否有新事件（看守的 --once 巡检或 sessionList 的 running/updatedAt）。',
      '确认确实没进去，才重新冻结游标再投一次；确认进去了就按进行中处理。',
    ],
    forbidden: ['不据 unknown 自动重投（会双投）。', '不把 unknown 写成 accepted 或 failed。'],
    mainWindowInteractive: true,
  },
  'no-progress': {
    scenario: 'no-progress',
    headline: '长时间没有进展（不是完成，也不是失败）',
    next: [
      '核实产物：主窗直接读磁盘看目标路径有没有新东西。',
      '看是否有挂起/唤醒失效迹象（running=true 但长时间零新事件）。',
      '把待决问题转达用户，不要无限干等下一次唤醒。',
    ],
    forbidden: ['不用"还在等"反复刷状态轮次。', '不因为无进展就宣称完成。'],
    mainWindowInteractive: true,
  },
  'watch-stopped': {
    scenario: 'watch-stopped',
    headline: '看守已停止（**业务可能还在跑**）',
    next: [
      '说清楚：停的是看守，不是执行窗。',
      '要看后续，用**同一个冻结游标**重新派一个只读看守（不前移、不重新冻结）。',
    ],
    forbidden: [
      '不以"杀了看守"声称任务已停止或已完成。',
      '不顺手删会话、删产物、删审计。',
    ],
    mainWindowInteractive: true,
  },
  'watch-failed': {
    scenario: 'watch-failed',
    headline: '看守自身读取失败（会话终态未知）',
    next: [
      '原样贴出看守诊断行（read_error / boundary_read_error / missing_hop_metadata 等）。',
      '仅在"日志读取期间持续变化"这一类诊断下，可用同一冻结游标重挂一次；再次失败即停。',
    ],
    forbidden: [
      '不据此判 worker 完成或失败。',
      '身份不符、日志损坏、日志代/游标变化、超时或诊断不明时不套用重挂例外。',
    ],
    mainWindowInteractive: true,
  },
  'unmet-prerequisite': {
    scenario: 'unmet-prerequisite',
    headline: '前置未满足：本次不开窗',
    next: [
      '按「缺前置」项逐条指路（GUI 添加工作区、模型路由、依赖批准等）。',
      '修好后重跑一次检查；检查通过才进入授权说明。',
    ],
    forbidden: [
      '不带着缺前置开窗（会开出一批空窗）。',
      '不让用户手改 UUID / 手改映射文件。',
    ],
    mainWindowInteractive: true,
  },
};

/** 渲染一张场景提示卡（终端/回复正文直接可用） */
export function renderRecovery(scenario: RecoveryScenario): string {
  const card = RECOVERY_CARDS[scenario];
  const lines: string[] = [];
  lines.push(`[${card.scenario}] ${card.headline}`);
  lines.push('');
  lines.push('现在可以做的事：');
  for (const item of card.next) lines.push(`  - ${item}`);
  lines.push('');
  lines.push('明确不要做的事：');
  for (const item of card.forbidden) lines.push(`  - ${item}`);
  lines.push('');
  lines.push(card.mainWindowInteractive
    ? '主窗保持可交互：你随时可以插话、改要求或叫停。'
    : '主窗当前不可交互（异常状态）。');
  return lines.join('\n');
}

/** ============ 换成我的任务（OB3.7） ============ */

/** 一个低风险示例任务 */
export interface TaskTemplate {
  id: 'doc-tidy' | 'read-only-review' | 'ordered-small-tasks';
  title: string;
  /** 一句话用途 */
  intent: string;
  /** 路径白名单（相对工作区；`<目录>` 为待替换占位） */
  allowedPaths: string[];
  /** 投递给 worker 的任务正文模板 */
  prompt: string;
  /** 可判定的验收标准 */
  acceptance: string[];
  /** 风险提示 */
  risk: string;
}

/** 三个低风险模板（都能在一个执行窗内跑完，不默认并行） */
export const TASK_TEMPLATES: readonly TaskTemplate[] = [
  {
    id: 'doc-tidy',
    title: '限定目录的文档整理',
    intent: '把一个指定目录里的说明文档按统一小标题重排，不改内容含义。',
    allowedPaths: ['<目录>/ 下的 *.md'],
    prompt:
      '你只处理目录 `<目录>` 下的 Markdown 文件，不碰任何其它路径。\n'
      + '任务：为每个文件补一个一级标题与固定的三节（用途 / 输入 / 输出），不改原有正文句子。\n'
      + '约束：只改 `<目录>` 内文件；不要新建目录；不要动版本控制；遇到内容含义不清的地方停下提问，不要猜。\n'
      + '验收：每个被改文件都有那三节，且原有句子逐字保留。',
    acceptance: [
      '每个被改文件都有「用途 / 输入 / 输出」三节',
      '原有正文句子逐字保留（可用 diff 核对）',
      '改动路径全部落在白名单目录内',
    ],
    risk: '低：只改文档，可 diff 回滚。仍建议在副本目录先跑一次。',
  },
  {
    id: 'read-only-review',
    title: '代码只读审查',
    intent: '对指定目录做只读审查，产出问题清单，不改任何代码。',
    allowedPaths: ['只读：<目录>/；唯一写入点：<产物路径>'],
    prompt:
      '你只做只读审查：可以读 `<目录>` 下的源码，**不得修改任何源码文件**。\n'
      + '任务：找出 3–5 个具体问题（带文件路径与行号），按严重度排序，写进 `<产物路径>`（一个 Markdown 文件）。\n'
      + '约束：唯一写入点是 `<产物路径>`；不要执行构建/安装/部署；不要动版本控制。\n'
      + '验收：产物里有 3–5 条，每条都有路径+行号+一句可执行建议。',
    acceptance: [
      '产物存在且条目数在 3–5 之间',
      '每条都有文件路径与行号',
      '被审查目录内的源码 mtime 未变（只读证明）',
    ],
    risk: '低：只读 + 单一产物文件。注意别把含凭据的目录当审查对象。',
  },
  {
    id: 'ordered-small-tasks',
    title: '有序小任务（串行三步）',
    intent: '把三件小事按固定顺序做完，每步都要留可核对的落点。',
    allowedPaths: ['<目录>/ 下的三个指定文件'],
    prompt:
      '按顺序做三件事，每件做完才做下一件：\n'
      + '1) 建 `<目录>/step1.txt`，内容固定为 `step-1 ok`；\n'
      + '2) 建 `<目录>/step2.txt`，内容固定为 `step-2 ok`；\n'
      + '3) 建 `<目录>/step3.txt`，内容固定为 `step-3 ok`。\n'
      + '约束：只写这三个文件；不要覆盖既有文件；不要并行、不要跳过。\n'
      + '验收：三个文件都存在且内容逐字匹配，写入顺序与编号一致。',
    acceptance: [
      '三个文件都存在且内容逐字匹配',
      '三个文件的 mtime 递增（顺序证据）',
      '没有第四个文件被创建',
    ],
    risk: '低：纯新建，不覆盖。适合验证"有序执行"是否被遵守。',
  },
];

/** 渲染一个模板（把占位符换成真值；未替换的占位符会被显式点名） */
export function renderTaskTemplate(
  id: TaskTemplate['id'],
  values: Record<string, string> = {},
): { ok: true; text: string; unresolved: string[] } | { ok: false; reason: string } {
  const template = TASK_TEMPLATES.find((item) => item.id === id);
  if (template === undefined) {
    return { ok: false, reason: `未知模板 "${String(id)}"；可用：${TASK_TEMPLATES.map((item) => item.id).join(' / ')}` };
  }
  let text = template.prompt;
  for (const [key, value] of Object.entries(values)) {
    text = text.split(`<${key}>`).join(value);
  }
  const unresolved = [...new Set([...text.matchAll(/<([^<>]+)>/gu)].map((match) => match[1]))];
  return { ok: true, text, unresolved };
}

/** 二次运行合同（文字，写进回复/文档；不靠模型记忆） */
export const SECOND_RUN_CONTRACT = [
  '第二次运行 = 新 runId + 新目录；旧成果不覆盖、不删除、不清空。',
  '第二次仍然走同一套前置检查与一次性授权说明；不因为"上次跑过"就跳过。',
  '不默认开多窗并行：并行要用户明示授权，且每窗独立看守。',
  '换成自己的任务时，路径白名单与验收标准可以改——但必须**先写清**再投递，不能边跑边放宽。',
  '上次的交接档保持原样；本次另写一份（文件名含新 runId）。',
].join('\n');

/** ============ 自然语言入口（OB3.2） ============ */

/** 意图类别：演示 / 批次 / 只看守 */
export type DemoIntentKind = 'demo' | 'batch' | 'watch';

/** 触发词表（中英文各一组；命中的短语原样回显，便于用户核对"是不是听懂了"） */
const INTENT_PATTERNS: ReadonlyArray<{ kind: DemoIntentKind; patterns: readonly RegExp[] }> = [
  {
    kind: 'demo',
    patterns: [
      /演示/u,
      /示范/u,
      /试跑/u,
      /跑(?:个|一个)?演示/u,
      /\bdemo\b/iu,
      /\btry\s+(?:it|swarmops)\b/iu,
      /\bshow\s*me\s+(?:a\s+)?demo\b/iu,
    ],
  },
  {
    kind: 'batch',
    patterns: [
      /跑(?:一|个)?批/u,
      /开(?:一|个)?批/u,
      /派(?:一|个)?批/u,
      /批量(?:跑|派|执行)/u,
      /一批任务/u,
      /\brun\s+(?:a\s+)?batch\b/iu,
      /\bdispatch\s+(?:a\s+)?batch\b/iu,
    ],
  },
  {
    kind: 'watch',
    patterns: [
      /帮我看守/u,
      /看守(?:一下|它|这)/u,
      /盯(?:一下|住)/u,
      /看住/u,
      /\bwatch\s+(?:it|for\s+me)\b/iu,
      /\bkeep\s+an\s+eye\b/iu,
    ],
  },
];

/** 意图识别结果 */
export interface DemoIntent {
  matched: boolean;
  /** 命中的类别（优先级 demo > batch > watch；演示请求本身包含看守与批次动作） */
  kind: DemoIntentKind | null;
  /** 命中的原文短语（去重、保序） */
  phrases: string[];
  /** 一句话回应（告诉用户"听懂了什么、下一步会做什么"） */
  acknowledgement: string;
}

/**
 * 识别"用户是不是在要求跑演示/跑一批/看守"，并给出同一流程的入口。
 *
 * 为什么要有它：V2 §4.4 要求"自然语言是同等的一等入口，不要求用户记命令"，
 * 且中英文常见说法必须进**同一条**流程。这里只做识别与回执，不执行任何动作。
 */
export function matchDemoIntent(text: string): DemoIntent {
  const input = typeof text === 'string' ? text : '';
  const hits: Array<{ kind: DemoIntentKind; phrase: string }> = [];
  for (const group of INTENT_PATTERNS) {
    for (const pattern of group.patterns) {
      const match = pattern.exec(input);
      if (match !== null) hits.push({ kind: group.kind, phrase: match[0] });
    }
  }
  if (hits.length === 0) {
    return {
      matched: false,
      kind: null,
      phrases: [],
      acknowledgement:
        '没有识别到演示/批次/看守的说法。可以直接说：「用 SwarmOps 跑一个演示批次」或「帮我看守这个批次」。',
    };
  }
  const order: DemoIntentKind[] = ['demo', 'batch', 'watch'];
  const kind = order.find((candidate) => hits.some((hit) => hit.kind === candidate)) ?? null;
  const phrases = [...new Set(hits.map((hit) => hit.phrase))];
  const acknowledgement = kind === 'demo'
    ? '听懂了：要跑一个演示批次。先做前置检查，再把一次性授权说明给你，确认后才开窗。'
    : kind === 'batch'
      ? '听懂了：要跑一批任务。先做前置检查并确认模型路由与写入范围，再开窗。'
      : '听懂了：要看守。看守只读、只报不判；先确认要守哪个会话与冻结游标。';
  return { matched: true, kind, phrases, acknowledgement };
}

/** ============ 渲染辅助（CLI / 回复正文共用） ============ */

/** 渲染一组前置检查（四态并列，不合并成"通过/失败"） */
export function renderPreflightChecks(checks: readonly FirstRunCheck[]): string {
  const lines: string[] = [];
  for (const check of checks) {
    lines.push(`[${FIRST_RUN_STATE_LABELS[check.state]}] ${check.label}`);
    lines.push(`    ${check.detail}`);
    if (check.hint !== undefined) lines.push(`    → ${check.hint}`);
  }
  return lines.join('\n');
}

/** 渲染证据阶梯（逐级 reached/未达，附警示） */
export function renderEvidenceLadder(ladder: EvidenceLadder): string {
  const lines: string[] = [];
  for (const [index, step] of ladder.steps.entries()) {
    lines.push(`${step.reached ? '[已到]' : '[未到]'} ${index + 1}. ${step.label}`);
    lines.push(`    ${step.note}`);
  }
  lines.push('');
  lines.push(ladder.canClaimVerified
    ? '结论：本次演示通过（四级严格累进，worker 与 watcher 独立关联、主窗回读均齐备）。'
    : `结论：目前只能声称到「${ladder.claimable}」，**不得**写成"已验证通过"。`);
  if (ladder.warnings.length > 0) {
    lines.push('');
    lines.push('需要注意：');
    for (const warning of ladder.warnings) lines.push(`  - ${warning}`);
  }
  return lines.join('\n');
}
