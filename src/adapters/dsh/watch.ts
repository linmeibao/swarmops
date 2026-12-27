/**
 * SwarmOps · DSH 适配器 · 日志看守（阶段 2 实现）
 *
 * 公共合同：解析 DSH 会话日志、判定状态并维护冻结游标；边界见 docs/PLAYBOOK.md 与 docs/DESIGN-DECISIONS.md（D25–D27、D37）。
 * 本文件包含历史原型移植；后续原型行号注释仅作历史线索，不要求获取私有原型。职责：
 * 1. 解析 <DSH_HOME>\harness\sessions\--<cwd化名>--\session-<id>\session.v4.jsonl.zstd（v3 兼容可选保留）；
 * 2. 七态判定：TURN_END completed/aborted、RUNNING、WAITING_START、WAITING_INPUT（D37 挂起等外部输入）、IDLE_STALL(240s)、READ_ERROR；
 *    附加收敛底盘（2026-10-20 QA-R5 实证修复）：STALLED——非终态、非挂起等人（WAITING_INPUT）且无任何未闭环 tool/call（= 无合法静默理由）时，事件停滞超 --stall（默认 180s）即收敛。不依赖事件类型枚举，对 harness 新增事件类型天然免疫；语义七态降级为诊断信息。
 * 3. 游标协议：after_seq 冻结/沿用（同轮接力不前移）、last_seq、cursor_kind='seq'|'ordinal'；
 * 4. 竞态处理：fingerprint 前后比对 + 最多一次有界重读（EN04 实测执行窗高频写日志会撞读取竞态）；
 * 5. 输出合同：`watching: …` → `MONITOR_READY {…JSON…}` → `RESULT: waited=…s …`，与 Python 逐字对齐。
 *
 * 3.5b deadline 分级扩展（对 Python 原型校验域的有意放宽，默认值不变）：
 * - deadline 校验域 (0,280] → (0,900]，默认仍 280；分级口径（CLI usage 与 MCP sessionWatch 描述同步文档化）：
 *   ≤280 短查 / ≤600 常规批次 / ≤900 长任务；>280 的取值仅建议用于长任务看守且须压低 interval；
 * - idle_stall 校验域从「仅 ≥0」收紧为：0=关闭 或 (0,870] 且必须 < deadline（闲置判定早于总时限收敛，
 *   避免 deadline 到期与 idle 判定在同一时刻竞争出口）；默认仍 240（280 短查档内自洽）。
 * - D7 参数只增不改名：--deadline/--idle-stall 名称与默认值均未变，仅校验域变化。
 *
 * zstd 解压选型（阶段 2 第一项实测，2026-10-18，样本=真实 session.v4.jsonl.zstd）：
 * - DSH 日志是【多帧 zstd 拼接】（追加式写入，每批一帧；实测 39KB 样本 7 帧、161KB 样本 68 帧）；
 * - Node 内置 zlib zstd（v22.15+/v24，zstdDecompressSync/zstdDecompress/createZstdDecompress）
 *   实测【只解第一帧】（7 帧文件仅出 207 字节会话头），不满足合同，排除；
 * - 定案 @mongodb-js/zstd 7.0.0（N-API 整块异步）：跨帧全量解压与 Python
 *   zstandard 0.25.0 stream_reader.read() 输出 sha256 逐字节一致；39KB 样本 median 0.56ms、
 *   227KB/68帧 样本均值 2.7ms；整块内存形态与 Python 原型 stream_reader.read() 等价；
 *   engines node>=20.19.0；MongoDB 官方维护、Apache-2.0。发行内含官方 N-API 9 预构建，
 *   仅 Windows x64 / Intel Mac x64；lib/index.cjs 为官方 JS 原样改后缀，本包自有最小 TS 接口。
 * - 固定从包内 vendor/zstd 加载；不执行安装脚本，不回退系统库或祖先 node_modules。
 *
 * 安全约束（对齐 Python L86-103 docstring）：只有安全元数据（type/seq/time/createdAt）进入
 * 缓存与 stdout，事件正文绝不回显；错误消息不含事件正文与敏感值。
 * 已知坑（EN04 实战实录）：执行窗高频写日志时读取撞竞态 → read_state 的 fingerprint
 * 前后比对 + 有界重读闭环；.venv 无 zstandard 的环境问题在 Node 侧不存在（依赖随包分发）。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, posix, win32 } from 'node:path';
import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';

import { NativeDependencyError, probeZstd, requireZstd } from './native.js';
import type { NativeDependencyStatus } from './native.js';

import { DshError } from '../../core/types.js';

/** ============ 类型 ============ */

/** 日志事件（JSON 解析后的原始对象；字段收窄在各函数内做，unknown 不外泄） */
type RawEvent = Record<string, unknown>;

/** 游标口径：'seq'=正文显式 seq 字段；'ordinal'=行顺序隐式游标（Python L116 kind） */
export type WatchCursorKind = 'seq' | 'ordinal';

/** 状态串：Python classify 返回 'RUNNING'/'WAITING_START'/'TURN_END kind=…' 字符串（L148-149）。
 * kind=error 为 SwarmOps 扩展（Python 原型枚举缺此形态）：2026-10-17 实测 DSH 会话存在
 * turn/end reason={kind:"error",error:{code:"PI_AI_ERROR",…}}（模型输出 JSON 坏致轮失败），
 * 原型枚举不含 error 会抛 WatchReadError，导致看守对失败轮盲区——按同语义纳入。
 * WAITING_INPUT 为 D37 扩展（2026-10-19）：轮次进行中但停在"等待类工具的未闭环 tool/call"
 * ——worker 弹卡片问用户/等审批等外部输入，挂起期间不产新事件。B4 实战盲区实锤：此形态
 * 原被判 RUNNING，主对话对"子会话已停下来等决策"零可见性。 */
export type WatchStatus =
  | 'RUNNING'
  | 'WAITING_START'
  | 'WAITING_INPUT'
  | `TURN_END kind=${'completed' | 'aborted' | 'error'}`;

/** 边界元数据：只保留 type/seq/time/kind，绝不让监控缓存持有正文（Python L137 注释） */
export interface WatchBoundaryMeta {
  type: 'turn/start' | 'turn/end';
  seq: number;
  /** 事件 time（毫秒 epoch）；缺失为 null（对齐 Python event.get('time') → None） */
  time: number | null;
  /** turn/end 时的结束原因（L144 boundary['kind']）；error=轮次异常终止（SwarmOps 扩展） */
  kind?: 'completed' | 'aborted' | 'error';
}

/**
 * 日志文件指纹（Python L35-38 fingerprint）：路径 + stat 五元组。
 * mtimeNs/ctimeNs 用 bigint 统计（fs statSync bigint:true），纳秒精度对齐 Python st_*_ns。
 */
export interface WatchFingerprint {
  path: string;
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}

/**
 * 单次看守状态快照（Python L170-178 state dict，键序逐一对齐，驼峰化）。
 * lastTime 的取值链见 readState：last.time ?? header.createdAt ?? 0（Python L176）。
 */
export interface WatchState {
  fingerprint: WatchFingerprint;
  path: string;
  /** 日志代（会话头 version，3 或 4） */
  format: number;
  cursorKind: WatchCursorKind;
  afterSeq: number;
  sessionId: string;
  cwd: string;
  lastSeq: number;
  lastType: string;
  lastTime: unknown;
  status: WatchStatus;
  boundary: WatchBoundaryMeta | null;
  /** afterSeq 之后是否存在任何工具的未闭环 tool/call（2026-10-20 QA-R5 停滞底盘：
   *  有 = 有合法静默理由（长命令执行中/挂起等人），停滞收敛对其豁免；无 = 集合外停滞按 --stall 收敛） */
  anyPendingCall: boolean;
}

/** watchSession 参数（对齐 Python argparse L251-258 + main 校验后的最终形态） */
export interface WatchArgs {
  /** 会话日志目录（…\sessions\--<cwd化名>--\session-<id>\） */
  sessionDir: string;
  /** 会话 UUID（与日志头 id 逐一比对） */
  sessionId: string;
  /** 锁定工作区 cwd（与日志头 cwd 按本平台路径规则比较） */
  cwd: string;
  /** 轮次起点游标（发送本轮指令前冻结；--once 未提供时为 -1） */
  afterSeq: number;
  /** 总时长上限秒（3.5b 校验域 (0,900]，默认 280；分级：≤280 短查 / ≤600 常规 / ≤900 长任务） */
  deadline: number;
  /** 轮询间隔秒（校验域 (0,20]，默认 20） */
  interval: number;
  /** 无新事件判定阈值秒（3.5b：默认 240；0=关闭；否则须 ∈(0,870] 且 < deadline） */
  idleStall: number;
  /** 通用停滞收敛阈值秒（2026-10-20 QA-R5 实证修复：非终态非挂起等人且无未闭环 tool/call 时，
   *  事件停滞超该值即收敛为 STALLED；默认 180；0=关闭。不认事件类型——对 harness 新事件天然免疫） */
  stall: number;
  /** 单次巡检形态（立时返回当前状态） */
  once: boolean;
  /** 正文回查闭区间起点（S1 反哺；undefined=不启用；仅 --once 形态合法，watchSession 不消费） */
  seqFrom?: number;
  /** 正文回查闭区间终点（S1 反哺；须 ≥ seqFrom；仅 --once 形态合法，watchSession 不消费） */
  seqTo?: number;
  /** 自动接力模式（CLI-only）：每 relaySlice 秒一棒，最长 relayTotal 秒；watchSession 不消费 */
  relay: boolean;
  /** relay 父进程的内部单棒子进程标记（不公开在 usage）；watchSession 不消费 */
  relayHop: boolean;
  /** 接力单棒秒数（默认 300=5分钟；最大 300） */
  relaySlice: number;
  /** 总墙钟上限秒（默认 2400=40分钟；最大 2400） */
  relayTotal: number;
}

/** parseWatchArgs 结果：解析失败时 error 为对齐 argparse 校验语序的文案 */
export type ParsedWatchArgs = { ok: true; args: WatchArgs } | { ok: false; error: string };

/** ============ 错误 ============ */

/**
 * 可安全回报的结构/身份错误（Python L17-18 WatchReadError(ValueError)）；
 * 消息只描述结构与身份问题，不携带事件正文。其余异常在 watchSession 出口统一脱敏。
 */
export class WatchReadError extends DshError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WatchReadError';
  }
}

/** ============ 路径与指纹（Python L21-38） ============ */

/**
 * 路径等价比较（Python L21-22 same_path = normcase∘normpath 后比对）：
 * 按目标平台 normalize 消化 ./..；去尾分隔但保留根。
 * 仅 Windows 转小写；非 Windows 保留大小写与字面反斜杠（不猜测卷的大小写策略）。
 */
export function samePath(left: string, right: string, platform: NodeJS.Platform = process.platform): boolean {
  return normCasePath(left, platform) === normCasePath(right, platform);
}

function normCasePath(p: string, platform: NodeJS.Platform): string {
  const path = platform === 'win32' ? win32 : posix;
  let normalized = path.normalize(p);
  // Windows 保持原有裁尾阈值；POSIX 按实际根长裁尾，避免 /a/ 或 / 被误处理。
  const minimumLength = platform === 'win32' ? 3 : path.parse(normalized).root.length;
  while (normalized.length > minimumLength && normalized.endsWith(path.sep)) {
    normalized = normalized.slice(0, -1);
  }
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/**
 * 锁定目录内按优先级选代（Python L25-32 select_log）：
 * v4.zstd > v4.jsonl > v3.zstd > v3.jsonl；只在已锁定目录内选，不按标题/mtime/全库搜索换目标。
 */
const LOG_CANDIDATES = [
  'session.v4.jsonl.zstd',
  'session.v4.jsonl',
  'session.v3.jsonl.zstd',
  'session.v3.jsonl',
] as const;

export function selectLog(directory: string): string {
  for (const name of LOG_CANDIDATES) {
    const target = join(directory, name);
    // Python Path.is_file()：不存在/非普通文件一律 False，异常同样不冒出
    try {
      if (statSync(target, { throwIfNoEntry: false })?.isFile()) return target;
    } catch {
      // 权限等 stat 异常按"不可用"处理，继续下一候选（对齐 is_file() 的 False 语义）
    }
  }
  throw new WatchReadError('锁定目录内无支持的日志');
}

/** 文件指纹（Python L35-38；bigint 纳秒精度，比较用 fingerprintEquals） */
export function fingerprint(target: string): WatchFingerprint {
  const stat = statSync(target, { bigint: true });
  return {
    path: target,
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeNs: stat.mtimeNs,
    ctimeNs: stat.ctimeNs,
  };
}

/** 指纹等价（Python 元组 == 的逐字段等价） */
function fingerprintEquals(a: WatchFingerprint, b: WatchFingerprint): boolean {
  return (
    a.path === b.path &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

/** ============ 读取与解码（Python L41-83 read_events） ============ */

/**
 * 读取并解析会话日志：选代 → 读字节 → 按 .zstd 后缀解压 → UTF-8 解码 → 逐行 JSON。
 * 校验会话头 id/cwd 与锁定目标一致后返回（Python L41-83）。
 */
export async function readEvents(
  directory: string,
  sessionId: string,
  cwd: string,
): Promise<{ target: string; events: RawEvent[] }> {
  const target = selectLog(directory);
  // 显式注解 Buffer（默认 ArrayBufferLike）：readFileSync 返回 NonSharedBuffer、
  // zstd decompress 返回 Buffer，二者赋给同一变量需宽泛形态（@types/node Buffer 泛型化）
  let raw: Buffer = readFileSync(target);
  if (target.endsWith('.zstd')) {
    // 包内官方 @mongodb-js/zstd decompress：跨帧全量解压（见文件头），
    // 启动探针另验同运行时往返与拼接多帧，绝不替换为 Node 内置首帧解压。
    // 惰性获取——资产缺失/损坏/平台不支持时抛 NativeDependencyError（修复插件指引），
    // 而不是让整个 MCP server 在模块顶层 import 阶段就崩掉、工具静默消失。
    const zstd = await requireZstd();
    raw = await zstd.decompress(raw);
  }
  const { text, allowPartialJsonTail } = decodeLogRaw(raw);

  const lines = text.split('\n');
  const events: RawEvent[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.trim() === '') continue; // Python L64 空白行跳过
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      // Python L68-72：仅允许正在追加的最后半行（allowPartialJsonTail），禁止静默忽略中间损坏
      if (index === lines.length - 1 && allowPartialJsonTail) break;
      throw new WatchReadError('日志存在完整行或中间JSON损坏');
    }
    if (typeof event !== 'object' || event === null || Array.isArray(event)) {
      throw new WatchReadError('日志事件不是对象'); // Python L73-74
    }
    events.push(event as RawEvent);
  }
  if (events.length === 0) {
    throw new WatchReadError('日志为空或缺少会话头'); // Python L76-77
  }
  const header = events[0];
  if (header['type'] !== 'session' || header['id'] !== sessionId) {
    throw new WatchReadError('会话 UUID 与锁定目标不符'); // Python L79-80
  }
  // Python L81 str(header.get('cwd', ''))：cwd 只可能是字符串，非串形态同样落到比较失败分支
  const headerCwd = header['cwd'];
  if (!samePath(typeof headerCwd === 'string' ? headerCwd : String(headerCwd ?? ''), cwd)) {
    throw new WatchReadError('会话 cwd 与锁定工作区不符'); // Python L81-82
  }
  return { target, events };
}

/**
 * 反哺批次 S1（2026-10-18，EN06 纯净验收暴露的缺口）：轮次正文回查（body dump）。
 *
 * 背景：看守协议（D8/D14）的七态+边界输出不含正文（L29-30 安全缓存合同），
 * 总调度按 seq 回查执行窗复述时只能各写临时解压脚本——两层重复造轮子。
 * 定案：正文回查成为包内一等能力（readBodies），zstd/v4 解析封死在包内，
 * 调用方（主对话 MCP sessionWatch / 看守子代理 CLI）只传 seq 区间。
 *
 * 与"边界不持正文"合同的关系：该合同约束的是【持续看守的缓存与七态输出】
 * （监控证词不持正文，防自监自证）；body 回查是【显式拉取通道】——调用方主动
 * 指定 seq 区间索要正文，属调度者核验职能（D9），不进看守证词流。二者并存。
 *
 * 提取口径：assistant/message 事件的 data.message.content[] 中 type='text' 的
 * text 拼接（执行窗的"发言"；user/message 是总调度投递的指令流，不属复述）。
 * 结构漂移防御：message/content 形态不符时 text=''（best-effort，不炸），
 * chars=0 即结构异常信号；工具调用序列不在 body 通道（第一版聚焦复述核验）。
 *
 * 竞态注记：body 回查与状态巡检是两次独立读取（readBodies 与 readState 各自
 * readEvents），两次读取之间日志可能追加——回查是读取快照而非强一致事务，
 * 状态以 RESULT 行的 readState 快照为准。
 */

/** 单条轮次正文（assistant/message 提取物；seq 为事件显式游标） */
export interface LogBody {
  seq: number;
  /** 所属轮次（data.turn；缺失为 null） */
  turn: number | null;
  /** 所属步骤（data.step；缺失为 null） */
  step: number | null;
  /** 提取正文长度（chars=0 通常意味着结构漂移或空文本轮） */
  chars: number;
  /** 正文全文（content[] 内 type='text' 块按序拼接；不截断） */
  text: string;
}

/**
 * 按 seq 区间回查轮次正文（闭区间 [seqFrom, seqTo]）。
 * 内部走 readEvents + eventCursors（与生产同一代码路径），游标对齐规则
 * 与 classify 一致：events[i] 的显式 seq = cursors[i-1]（头不占游标）。
 *
 * 平台边界（D26，2026-10-18 用户提醒后的显式化）：
 * - 本函数属【DSH 适配器】：assistant/message / content[].type=text 是 DSH v4
 *   实探得来的专属语义，不进 core；未来 claude-code / zcode 适配器按各自日志
 *   形态实现同签名 readBodies（core 只定义"区间过滤→正文数组"合同骨架）。
 * - 提取按事件 type 索引，不按位置/序号——DSH v5 若改形态，text='' 防御兜底
 *   （chars=0 即异常信号），不炸不误报。
 * - 行尾：JSONL 主形态 '\n'；若平台写 '\r\n'，JSON.parse 按 ECMA 空白集容忍
 *   尾部 \r，不炸（split('\n') 残留的 \r 由解析层消化）。
 * - 路径：参数由调用方传入本机路径；samePath 按本平台归一，只有 Windows 忽略大小写。
 *   跨平台远程看守仍是 D5 后续适配器课题，本机路径适配不证明远程能力。
 * - zstd 使用随发行包携带的官方 N-API 9 二进制，仅提供 win32-x64 / darwin-x64；
 *   不在用户机器下载/编译，不由上游平台矩阵扩大本包支持声明。
 */
export async function readBodies(
  directory: string,
  sessionId: string,
  cwd: string,
  seqFrom: number,
  seqTo: number,
): Promise<LogBody[]> {
  for (const value of [seqFrom, seqTo]) {
    if (!Number.isInteger(value) || value < 0) {
      throw new WatchReadError('正文回查的seq区间必须为非负整数');
    }
  }
  if (seqTo < seqFrom) {
    throw new WatchReadError('正文回查的seqTo必须大于等于seqFrom');
  }
  const { events } = await readEvents(directory, sessionId, cwd);
  const { cursors } = eventCursors(events);
  const bodies: LogBody[] = [];
  for (let i = 1; i < events.length; i++) {
    const seq = cursors[i - 1];
    if (seq < seqFrom || seq > seqTo) continue;
    const event = events[i];
    if (event['type'] !== 'assistant/message') continue;
    const data = typeof event['data'] === 'object' && event['data'] !== null ? (event['data'] as RawEvent) : undefined;
    const message = typeof data?.['message'] === 'object' && data['message'] !== null ? (data['message'] as RawEvent) : undefined;
    const content = Array.isArray(message?.['content']) ? (message?.['content'] as unknown[]) : undefined;
    let text = '';
    if (content !== undefined) {
      const parts: string[] = [];
      for (const block of content) {
        if (typeof block === 'object' && block !== null && (block as RawEvent)['type'] === 'text') {
          const value = (block as RawEvent)['text'];
          if (typeof value === 'string') parts.push(value);
        }
      }
      text = parts.join('\n');
    }
    const turn = typeof data?.['turn'] === 'number' ? data['turn'] : null;
    const step = typeof data?.['step'] === 'number' ? data['step'] : null;
    bodies.push({ seq, turn, step, chars: text.length, text });
  }
  return bodies;
}

/**
 * S5（2026-10-18，EN06/EN07 调度实战的第二缺口）：最后一轮正文一键回取。
 *
 * 背景：总调度核 worker 证词时只能手工拼 sessionDir + 猜 seq 区间调 readBodies——
 * 每轮复核都是两层手工定位。本函数把"最后一轮"作为一等查询：定位最后一个
 * turn/start 到末事件的区间，复用 readBodies 同一提取路径，并顺带给出该区间内
 * 最后一个 turn/end 的完整 reason（kind=error 时含上游错误详情，如 PI_AI_ERROR
 * 形态的 code/message——调度者不再需要截图补盲）。
 *
 * 提取口径与 readBodies 完全一致（assistant/message 的 text 块拼接、结构漂移
 * text='' 防御）； RUNNING 中的会话 lastTurnEnd=null（本轮尚无终态），正文照常
 * 回取（进度中轮次的阶段性发言同样可核）。竞态语义同 readBodies docstring：
 * 读取快照，状态以 RESULT 行 readState 为准。
 */
export interface LastTurnEnd {
  seq: number;
  kind: string;
  /** turn/end 的完整 data.reason（调度者按需取 error.code/message 等详情） */
  reason: unknown;
}

export interface LastTurnResult {
  /** 日志头 cwd（与传入 cwd 已按 samePath 校验一致） */
  cwd: string;
  /** 最后一轮起点游标（最后一个 turn/start 的显式 seq） */
  seqFrom: number;
  /** 末事件游标（与 lastSeq 同值，冗余给出便于与 sessionWatch 对账） */
  seqTo: number;
  lastSeq: number;
  /** 最后一轮 assistant 正文（readBodies 同一提取路径） */
  bodies: LogBody[];
  /** 最后一轮区间内的 turn/end（RUNNING 中为 null） */
  lastTurnEnd: LastTurnEnd | null;
}

export async function readLastTurn(
  directory: string,
  sessionId: string,
  cwd: string,
): Promise<LastTurnResult> {
  // sessionId 双形态容错（S5，EN04 实战坑入包）：日志头 id 可能是 session-<uuid>（主会话）
  // 或裸 <uuid>（子代理），调用方传任一形态——首读按原样，UUID 不符时自动用变体重试一次，
  // 仍失败原样抛（不吞真错误）。与 locateSessionDir 的双形态目录定位配套。
  // 注意：后续 readBodies 内部会再次 readEvents，必须用「实际命中的 id」，否则裸 uuid 二次炸。
  let usedId = sessionId;
  let events: RawEvent[];
  try {
    events = (await readEvents(directory, sessionId, cwd)).events;
  } catch (err) {
    const alt = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : `session-${sessionId}`;
    if (err instanceof WatchReadError && err.message.includes('UUID 与锁定目标不符') && alt !== sessionId) {
      usedId = alt;
      events = (await readEvents(directory, alt, cwd)).events;
    } else {
      throw err;
    }
  }
  const { cursors } = eventCursors(events);
  let seqFrom: number | null = null;
  let lastTurnEnd: LastTurnEnd | null = null;
  for (let i = 1; i < events.length; i++) {
    const seq = cursors[i - 1];
    if (events[i]['type'] === 'turn/start') {
      seqFrom = seq;
      lastTurnEnd = null;
    }
    if (events[i]['type'] === 'turn/end' && seqFrom !== null && seq >= seqFrom) {
      const data = typeof events[i]['data'] === 'object' && events[i]['data'] !== null ? (events[i]['data'] as RawEvent) : undefined;
      const reason = data?.['reason'] ?? null;
      const kind = typeof reason === 'object' && reason !== null && typeof (reason as RawEvent)['kind'] === 'string'
        ? (reason as RawEvent)['kind'] as string
        : 'unknown';
      lastTurnEnd = { seq, kind, reason };
    }
  }
  if (seqFrom === null) {
    throw new WatchReadError('日志中尚无 turn/start 轮次，无可回取正文');
  }
  const lastSeq = cursors[cursors.length - 1] ?? seqFrom;
  const bodies = await readBodies(directory, usedId, cwd, seqFrom, lastSeq);
  const headerCwd = events[0]['cwd'];
  return {
    cwd: typeof headerCwd === 'string' ? headerCwd : String(headerCwd ?? ''),
    seqFrom,
    seqTo: lastSeq,
    lastSeq,
    bodies,
    lastTurnEnd,
  };
}

/**
 * S1 定向回取（§2.4 接口张力收口）：按显式 seq 闭区间取正文与该区间内的轮次终态。
 *
 * 张力：relay 把终态锁定在「冻结游标之后的**第一个** turn/end」，而 readLastTurn 恒取
 * 「最后一个 turn/start 起」的**最新**轮。长任务里两者会分叉——relay 早已报出 completed，
 * 会话随后又开了新轮，调度者拿 lastTurn 的 seq 对不上 relay 报的 turn_end_seq，核验不了。
 * 本函数让调用方直接按 relay 报出的区间回取，双方口径合一，不再靠"区间应该覆盖得到"侥幸。
 *
 * 口径：正文提取与 readBodies 逐字一致；turnEnd 取区间内**最后一个** turn/end
 * （relay 锁的是区间内第一个终态；区间内仅一个终态时两者同值，多终态时按 seq 对齐判断）。
 * sessionId 双形态容错同 readLastTurn（主会话 session-<uuid> / 子代理裸 uuid）。
 * 竞态语义同 readBodies：读的是调用时刻的日志快照。
 */
export interface TurnRangeResult {
  /** 日志头 cwd（与传入 cwd 已按 samePath 校验一致） */
  cwd: string;
  /** 回取的闭区间起点（原样回显，便于与 relay 报文对账） */
  seqFrom: number;
  /** 回取的闭区间终点（原样回显） */
  seqTo: number;
  /** 日志末事件游标（与 lastSeq 同义，便于与 sessionWatch 对账） */
  lastSeq: number;
  /** 区间内 assistant 正文（readBodies 同一提取路径） */
  bodies: LogBody[];
  /** 区间内最后一个 turn/end（区间内无终态时为 null，例如窗口到期时的进行中轮） */
  turnEnd: LastTurnEnd | null;
}

export async function readTurnRange(
  directory: string,
  sessionId: string,
  cwd: string,
  seqFrom: number,
  seqTo: number,
): Promise<TurnRangeResult> {
  for (const value of [seqFrom, seqTo]) {
    if (!Number.isInteger(value) || value < 0) {
      throw new WatchReadError('定向回取的seq区间必须为非负整数');
    }
  }
  if (seqTo < seqFrom) {
    throw new WatchReadError('定向回取的seqTo必须大于等于seqFrom');
  }
  // 双形态容错（同 readLastTurn）：命中哪个 id 就用哪个 id 做后续 readBodies，否则裸 uuid 二次炸
  let usedId = sessionId;
  let events: RawEvent[];
  try {
    events = (await readEvents(directory, sessionId, cwd)).events;
  } catch (err) {
    const alt = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : `session-${sessionId}`;
    if (err instanceof WatchReadError && err.message.includes('UUID 与锁定目标不符') && alt !== sessionId) {
      usedId = alt;
      events = (await readEvents(directory, alt, cwd)).events;
    } else {
      throw err;
    }
  }
  const { cursors } = eventCursors(events);
  let turnEnd: LastTurnEnd | null = null;
  for (let i = 1; i < events.length; i++) {
    const seq = cursors[i - 1];
    if (seq < seqFrom || seq > seqTo) continue;
    if (events[i]['type'] !== 'turn/end') continue;
    const data = typeof events[i]['data'] === 'object' && events[i]['data'] !== null ? (events[i]['data'] as RawEvent) : undefined;
    const reason = data?.['reason'] ?? null;
    const kind = typeof reason === 'object' && reason !== null && typeof (reason as RawEvent)['kind'] === 'string'
      ? (reason as RawEvent)['kind'] as string
      : 'unknown';
    turnEnd = { seq, kind, reason };
  }
  const bodies = await readBodies(directory, usedId, cwd, seqFrom, seqTo);
  const headerCwd = events[0]['cwd'];
  return {
    cwd: typeof headerCwd === 'string' ? headerCwd : String(headerCwd ?? ''),
    seqFrom,
    seqTo,
    lastSeq: cursors[cursors.length - 1] ?? seqTo,
    bodies,
    turnEnd,
  };
}

/**
 * S5 配套：按 sessionId 在 sessions 根下自动定位日志目录（免调用方手工拼
 * `<DSH_HOME>\sessions\--<cwd化名>--\session-<id>\` 路径）。
 *
 * 定位策略：遍历根下工作区目录（--<cwd化名>--），对每个检查 session-<id>（主会话
 * 全形态）与裸 <id>（子代理形态）两种子目录名——uuid 全局唯一，命中即唯一。
 * 不做 cwd→化名规则推导（未实测映射规则，不猜）；cwd 一致性仍由 readEvents
 * 日志头校验兜底（传错 cwd 会显式报错而非静默错配）。
 */
export function locateSessionDir(sessionsRoot: string, sessionId: string): string {
  let workspaces: string[];
  try {
    workspaces = readdirSync(sessionsRoot);
  } catch {
    throw new WatchReadError(`sessions 根目录不可读：${sessionsRoot}`);
  }
  const bare = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId;
  const names = [...new Set([sessionId, `session-${sessionId}`, bare, `session-${bare}`])];
  for (const workspace of workspaces) {
    for (const name of names) {
      const dir = join(sessionsRoot, workspace, name);
      if (existsSync(dir)) return dir;
    }
  }
  throw new WatchReadError(
    `sessions 根下未找到会话日志目录（sessionId=${sessionId}；已扫描 ${workspaces.length} 个工作区目录）`,
  );
}

/**
 * 原生依赖探针（OB2.7）：转发给 `native.ts`，让 MCP/CLI/doctor 有统一出口。
 * 返回结论即可，不抛错——启动探针失败不该让 server 起不来。
 */
export async function probeNativeZstd(): Promise<NativeDependencyStatus> {
  return await probeZstd();
}

export { NativeDependencyError };

/**
 * UTF-8 解码（Python L49-60 语义）：
 * - 全文可解码：allowPartialJsonTail = 原始字节不以 \n 结尾（正在追加的最后半行可容忍 JSON 不完整）；
 * - 全文失败：仅当"最后一个未换行记录被截在 UTF-8 字符中间"（CPython unexpected end of data）
 *   才丢弃整个半行且 allowPartialJsonTail=False；任何坏字节/中间损坏一律报错。
 * 实测依据（tmp/probe_textdecoder.mjs）：TextDecoder fatal 模式下，stream 解码阶段抛 =
 * 坏字节（对齐 CPython invalid start/continuation byte、surrogate/overlong 前缀报错），
 * flush 阶段才抛 = 尾部截断（对齐 CPython unexpected end of data），两阶段法与 CPython
 * 错误分类逐场景一致，无需手写字节扫描。
 */
function decodeLogRaw(raw: Buffer): { text: string; allowPartialJsonTail: boolean } {
  const full = new TextDecoder('utf-8', { fatal: true });
  try {
    return { text: full.decode(raw), allowPartialJsonTail: raw[raw.length - 1] !== 0x0a };
  } catch {
    // 继续走尾部截断判定
  }
  if (raw[raw.length - 1] === 0x0a) {
    // Python L55 条件含 not raw.endswith(b'\n')：以换行结尾的完整行损坏直接报错
    throw new WatchReadError('日志存在非尾部截断的UTF-8错误');
  }
  const lastNewline = raw.lastIndexOf(0x0a);
  let headText: string;
  try {
    // 头部（含最后一个换行）必须完整合法：失败即错误位置在半行之前（Python exc.start > last_newline 不成立）
    headText = new TextDecoder('utf-8', { fatal: true }).decode(raw.subarray(0, lastNewline + 1));
  } catch {
    throw new WatchReadError('日志存在非尾部截断的UTF-8错误');
  }
  const tail = raw.subarray(lastNewline + 1);
  const tailDecoder = new TextDecoder('utf-8', { fatal: true });
  try {
    tailDecoder.decode(tail, { stream: true });
  } catch {
    // 半行内坏字节：第一个错误不是末尾截断（Python reason != 'unexpected end of data'）
    throw new WatchReadError('日志存在非尾部截断的UTF-8错误');
  }
  try {
    tailDecoder.decode(); // flush：缓冲的不完整序列在此暴露 → 尾部截断实锤
  } catch {
    return { text: headText, allowPartialJsonTail: false }; // Python L57-58：丢弃半行且 allow=False
  }
  // 全文失败但头/尾分段均合法：UTF-8 解码不存在此形态，防御性报错
  throw new WatchReadError('日志存在非尾部截断的UTF-8错误');
}

/** ============ 安全元数据校验（Python L86-103 validate_metadata） ============ */

/** 安全事件名：1~128 字符 ASCII（Python L95 正则 fullmatch 语义，^$ 锚定等价） */
const SAFE_EVENT_TYPE_RE = /^[A-Za-z][A-Za-z0-9_./:-]{0,127}$/;

/**
 * 仅允许安全元数据进入缓存/stdout（Python L86-92 docstring）：
 * type 须为安全事件名；time/头 createdAt 显式提供时必须为有限非负数字（bool/null 均拒）。
 * 缺少 time 时边界为 None，idle 取头 createdAt；头 createdAt 缺省取 0，不据此估算 idle。
 */
export function validateMetadata(events: readonly RawEvent[]): void {
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    const name = event['type'];
    if (typeof name !== 'string' || !SAFE_EVENT_TYPE_RE.test(name)) {
      throw new WatchReadError('日志事件type不是安全事件名'); // Python L96
    }
    // 头（index 0）查 time+createdAt，其余只查 time（Python L97）
    const fields = index === 0 ? ['time', 'createdAt'] : ['time'];
    for (const field of fields) {
      if (!(field in event)) continue; // Python L98-99：显式提供才校验
      const value = event[field];
      // Python L101-102 的 isinstance(bool) 拒绝在 JS 由 typeof!=='number' 自然涵盖
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new WatchReadError('日志时间元数据必须为有限非负数字');
      }
    }
  }
}

/** ============ 游标协议（Python L106-125 event_cursors） ============ */

/**
 * 明确 seq/顺序游标口径；头不占业务事件游标（Python L107 docstring）：
 * - v4 正文必须全显式 seq；混合显式/隐式一律报错；
 * - 游标必须为非负整数且严格递增（首次 > -1）。
 */
export function eventCursors(events: readonly RawEvent[]): { kind: WatchCursorKind; cursors: number[] } {
  validateMetadata(events);
  const body = events.slice(1);
  const explicit = body.map((event) => 'seq' in event);
  const version = events[0]['version'];
  if (version === 4 && !explicit.every(Boolean)) {
    throw new WatchReadError('v4日志正文缺少显式seq'); // Python L112-113
  }
  if (explicit.length > 0 && explicit.some(Boolean) && !explicit.every(Boolean)) {
    throw new WatchReadError('日志混合显式seq与顺序游标，须重新核实'); // Python L114-115
  }
  // Python L116：body 空 → version==4 定 seq；非空 → 全显式定 seq
  const kind: WatchCursorKind =
    explicit.length > 0 ? (explicit.every(Boolean) ? 'seq' : 'ordinal') : version === 4 ? 'seq' : 'ordinal';
  let previous = -1;
  const cursors: number[] = [];
  for (let index = 1; index <= body.length; index++) {
    const event = body[index - 1];
    const seq = 'seq' in event ? event['seq'] : index; // Python L120：隐式游标=body 内序号（从 1 起）
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0 || seq <= previous) {
      throw new WatchReadError('日志游标无效或不递增'); // Python L121-122
    }
    previous = seq;
    cursors.push(seq);
  }
  return { kind, cursors };
}

/** 单条 turn/end 安全边界（不含错误正文），供 relay 准确识别轮次结束 */
export interface WatchTurnEnd {
  seq: number;
  kind: 'completed' | 'aborted' | 'error';
}

/**
 * 读取冻结游标之后的全部 turn/end 边界，而不是仅返回最新边界。
 * relay 用它防止一次采样跨过「旧轮 turn/end + 新轮 turn/start」时误把新轮当成本轮继续监控。
 * 返回只含 seq/kind 元数据，不含 reason/error 正文。
 */
export async function readTurnEnds(
  directory: string,
  sessionId: string,
  cwd: string,
  afterSeq: number,
): Promise<WatchTurnEnd[]> {
  if (!Number.isInteger(afterSeq) || afterSeq < -1) {
    throw new WatchReadError('turn/end 回查的 afterSeq 必须为大于等于 -1 的整数');
  }
  // 对齐 readState 的指纹护栏：日志追加/换代时最多一次有界重读，避免把写入竞态误报为损坏。
  for (let attempt = 0; attempt < 2; attempt++) {
    const target = selectLog(directory);
    const before = fingerprint(target);
    let events: RawEvent[];
    let cursors: number[];
    try {
      const loaded = await readEvents(directory, sessionId, cwd);
      if (loaded.target !== target) throw new WatchReadError('日志代在 turn/end 回查期间变化');
      events = loaded.events;
      cursors = eventCursors(events).cursors;
    } catch (err: unknown) {
      let changed: boolean;
      try {
        changed = selectLog(directory) !== target || !fingerprintEquals(fingerprint(target), before);
      } catch {
        changed = true;
      }
      if (changed && attempt === 0) continue;
      if (changed) throw new WatchReadError('turn/end 回查期间日志持续变化，须重新核实');
      throw err;
    }

    let stable: boolean;
    try {
      stable = selectLog(directory) === target && fingerprintEquals(fingerprint(target), before);
    } catch {
      stable = false;
    }
    if (!stable) {
      if (attempt === 0) continue;
      throw new WatchReadError('turn/end 回查期间日志持续变化，须重新核实');
    }

    const ends: WatchTurnEnd[] = [];
    for (let i = 1; i < events.length; i++) {
      const event = events[i];
      const seq = cursors[i - 1];
      if (seq <= afterSeq || event['type'] !== 'turn/end') continue;
      const data = event['data'];
      const reason = typeof data === 'object' && data !== null ? (data as RawEvent)['reason'] : undefined;
      const kind = typeof reason === 'object' && reason !== null ? (reason as RawEvent)['kind'] : undefined;
      if (kind !== 'completed' && kind !== 'aborted' && kind !== 'error') {
        throw new WatchReadError('未知 turn/end reason.kind');
      }
      ends.push({ seq, kind });
    }
    return ends;
  }
  throw new WatchReadError('无法取得稳定的 turn/end 回查快照');
}

/** ============ 七态判定（Python L128-149 classify + D37 WAITING_INPUT 扩展） ============ */

/**
 * 等待类工具白名单（D37）：这些工具的 tool/call 之后必然挂起等外部输入
 * （ask_user_question=问用户决策；审批类工具待实测后同语义加入）。
 * 非白名单工具（pwsh 等）的未闭环 tool/call 可能是长命令执行中（B4 实测 5 分钟
 * pwsh 命令期间日志零事件），不能误判挂起——故白名单制而非"任何未闭环即挂起"。
 */
const WAITING_INPUT_TOOLS: readonly string[] = ['ask_user_question'];

/**
 * 检测 afterSeq 之后是否存在"等待类工具的未闭环 tool/call"（D37）：
 * 扫 afterSeq 之后事件，白名单工具的 tool/call 入待闭环集合，对应 tool/result
 * （callId 闭环）出集；集合非空 = 挂起等外部输入。
 */
function hasPendingWaitCall(events: readonly RawEvent[], afterSeq: number): boolean {
  const { cursors } = eventCursors(events);
  const pending = new Set<string>();
  for (let i = 1; i < events.length; i++) {
    const seq = cursors[i - 1];
    if (seq <= afterSeq) continue;
    const event = events[i];
    const data = event['data'];
    if (typeof data !== 'object' || data === null) continue;
    const record = data as RawEvent;
    if (event['type'] === 'tool/call') {
      const name = record['name'];
      const callId = record['callId'];
      if (typeof name === 'string' && WAITING_INPUT_TOOLS.includes(name) && typeof callId === 'string' && callId !== '') {
        pending.add(callId);
      }
    } else if (event['type'] === 'tool/result') {
      // tool/result 的 callId 在 data.message.source.callId，次选 data.toolCallId（B4 实测两路径同值）
      const message = record['message'];
      const source = typeof message === 'object' && message !== null ? (message as RawEvent)['source'] : undefined;
      const nested = typeof source === 'object' && source !== null ? (source as RawEvent)['callId'] : undefined;
      const callId = typeof nested === 'string' ? nested : record['toolCallId'];
      if (typeof callId === 'string') pending.delete(callId);
    }
  }
  return pending.size > 0;
}

/**
 * 检测 afterSeq 之后是否存在"任何工具的未闭环 tool/call"（2026-10-20 QA-R5 停滞底盘）：
 * 与 hasPendingWaitCall 的区别是不设白名单——任何未闭环 tool/call 都意味着"有合法静默理由"
 * （白名单外长命令执行中，B4 实证 5 分钟零事件；或等待类工具挂起等人）。停滞收敛对这类形态豁免；
 * 封闭集合之外的停滞（含 harness 未来新增事件类型，如 agent/inbox/spliced 注入后不再生成）
 * 没有豁免理由，按 --stall 收敛——不枚举事件类型是该出口对新类型天然免疫的原因。
 */
function hasAnyPendingCall(events: readonly RawEvent[], afterSeq: number): boolean {
  const { cursors } = eventCursors(events);
  const pending = new Set<string>();
  for (let i = 1; i < events.length; i++) {
    const seq = cursors[i - 1];
    if (seq <= afterSeq) continue;
    const event = events[i];
    const data = event['data'];
    if (typeof data !== 'object' || data === null) continue;
    const record = data as RawEvent;
    if (event['type'] === 'tool/call') {
      const callId = record['callId'];
      if (typeof callId === 'string' && callId !== '') pending.add(callId);
    } else if (event['type'] === 'tool/result') {
      const message = record['message'];
      const source = typeof message === 'object' && message !== null ? (message as RawEvent)['source'] : undefined;
      const nested = typeof source === 'object' && source !== null ? (source as RawEvent)['callId'] : undefined;
      const callId = typeof nested === 'string' ? nested : record['toolCallId'];
      if (typeof callId === 'string') pending.delete(callId);
    }
  }
  return pending.size > 0;
}

/**
 * 按 after_seq 之后的最后一个边界事件判定状态（Python L129 注释：同毫秒 start/end
 * 用日志顺序判定，旧轮结束不能误判成新轮结束）。boundary 只存元数据不存正文。
 */
export function classify(
  events: readonly RawEvent[],
  afterSeq: number,
): { status: WatchStatus; boundary: WatchBoundaryMeta | null } {
  if (typeof afterSeq !== 'number' || !Number.isInteger(afterSeq) || afterSeq < -1) {
    throw new WatchReadError('after-seq必须为大于等于-1的整数'); // Python L130-131
  }
  const { cursors } = eventCursors(events);
  let boundary: WatchBoundaryMeta | null = null;
  for (let i = 1; i < events.length; i++) {
    const event = events[i];
    const seq = cursors[i - 1];
    const type = event['type'];
    if (seq > afterSeq && (type === 'turn/start' || type === 'turn/end')) {
      // Python L137：只保留边界元数据
      boundary = {
        type,
        seq,
        time: typeof event['time'] === 'number' ? event['time'] : null,
      };
      if (type === 'turn/end') {
        // Python L139-143：data.reason.kind 枚举 completed/aborted；
        // SwarmOps 扩展：error=轮次异常终止（2026-10-17 PI_AI_ERROR 实测形态），同语义纳入不再抛。
        // error 详情（message/code）属事件正文，按"边界不持正文"合同不进 boundary，调度者按 seq 回查。
        const data = event['data'];
        const reason = typeof data === 'object' && data !== null ? (data as RawEvent)['reason'] : undefined;
        const kind = typeof reason === 'object' && reason !== null ? (reason as RawEvent)['kind'] : undefined;
        if (kind !== 'completed' && kind !== 'aborted' && kind !== 'error') {
          throw new WatchReadError('未知 turn/end reason.kind');
        }
        boundary.kind = kind;
      }
    }
  }
  if (boundary === null) {
    // 2026-10-20 QA-R1-P1 实证修复：分段看守典型形态是 mid-term 派守——回答卡片后立即
    // 补派，afterSeq 晚于本轮 turn/start，afterSeq 之后没有任何边界事件 → boundary=null。
    // 此前挂起检测整体门在下方 turn/start 分支里，此类派守下卡片挂起对检测完全隐身、
    // 直到轮末才报 TURN_END（实证：afterSeq=37 的看守正常命中 vs afterSeq=141/154 的
    // 两个看守双双漏报挂起，分界线正是"afterSeq 之后有无 turn/start 边界"）。
    // 无边界 + 未闭环等待类 tool/call = 同样挂起等外部输入；终态优先语义不变（有边界走下方分支）。
    if (hasPendingWaitCall(events, afterSeq)) return { status: 'WAITING_INPUT', boundary };
    return { status: 'WAITING_START', boundary: null }; // Python L145-146
  }
  if (boundary.type === 'turn/start') {
    // D37：轮次进行中 + 等待类工具未闭环 → WAITING_INPUT（弹卡片/等审批挂起，B4 实测盲区）
    if (hasPendingWaitCall(events, afterSeq)) return { status: 'WAITING_INPUT', boundary };
    return { status: 'RUNNING', boundary }; // Python L147-148
  }
  // kind 已由上方守护保证为 completed/aborted/error（类型层面收窄可选项）
  const endKind = boundary.kind as 'completed' | 'aborted' | 'error';
  return { status: `TURN_END kind=${endKind}`, boundary }; // Python L149
}

/** ============ 状态快照与竞态重读（Python L152-208 read_state） ============ */

/**
 * 读取本轮看守状态：未变文件复用安全元数据缓存（fingerprint+参数全吻合才命中）；
 * 变更后整读，不对 zstd 任意 offset 尾读（Python L153 docstring）。
 * 竞态闭环：读取前后 fingerprint 比对，仅在"文件确实在读取期间变化"时允许一次有界重读；
 * 跨轮缓存的一致性护栏（日志代/游标口径/游标倒退）逐条对齐 Python L200-206。
 */
export async function readState(
  directory: string,
  sessionId: string,
  cwd: string,
  afterSeq: number,
  cached?: WatchState | null,
): Promise<WatchState> {
  for (let attempt = 0; attempt < 2; attempt++) {
    // Python L155-156：选代与指纹在 try 外——文件缺失/不可 stat 属外部错误直接浮出
    const target = selectLog(directory);
    const before = fingerprint(target);
    if (
      cached !== undefined &&
      cached !== null &&
      fingerprintEquals(cached.fingerprint, before) &&
      cached.afterSeq === afterSeq &&
      cached.sessionId === sessionId &&
      samePath(cached.cwd, cwd)
    ) {
      return cached; // Python L157-161：缓存命中零解压
    }
    let state: WatchState;
    try {
      const { target: actual, events } = await readEvents(directory, sessionId, cwd);
      const { kind: cursorKind, cursors } = eventCursors(events);
      const { status, boundary } = classify(events, afterSeq);
      const anyPendingCall = hasAnyPendingCall(events, afterSeq);
      const version = events[0]['version'];
      if (
        typeof version !== 'number' ||
        (version !== 3 && version !== 4) ||
        !basename(actual).includes(`.v${version}.`)
      ) {
        throw new WatchReadError('日志代与会话头版本不符'); // Python L167-168
      }
      const last = events[events.length - 1];
      state = {
        fingerprint: before,
        path: actual,
        format: version,
        cursorKind,
        afterSeq,
        sessionId,
        cwd,
        lastSeq: cursors.length > 0 ? cursors[cursors.length - 1] : -1, // Python L174
        lastType: last['type'] as string, // validateMetadata 已保证 type 为安全事件名
        // Python L176：last.time 优先，头 createdAt 次之，均缺省 0
        lastTime: 'time' in last ? last['time'] : 'createdAt' in events[0] ? events[0]['createdAt'] : 0,
        status,
        boundary,
        anyPendingCall,
      };
    } catch (err: unknown) {
      // Python L179-189：仅文件确实在读取期间变化，才允许一次有界重读
      let changed: boolean;
      try {
        changed = selectLog(directory) !== target || !fingerprintEquals(fingerprint(target), before);
      } catch {
        changed = true; // Python L183-184：stat 异常按"在变化"处理
      }
      if (changed && attempt === 0) continue;
      if (changed) throw new WatchReadError('日志读取期间持续变化，须重新核实');
      throw err;
    }
    // Python L190-191：读取完成后复核文件稳定（读到的日志未换、选代未换、指纹未变）
    let stable: boolean;
    try {
      stable = state.path === target && selectLog(directory) === target && fingerprintEquals(fingerprint(target), before);
    } catch {
      stable = false;
    }
    if (!stable) {
      if (attempt === 0) continue;
      throw new WatchReadError('日志读取期间持续变化，须重新核实');
    }
    if (state.lastSeq < afterSeq) {
      throw new WatchReadError('日志尾游标低于本轮起点，须由总调度重新核实'); // Python L198-199
    }
    if (cached !== undefined && cached !== null) {
      if (cached.format !== state.format) {
        throw new WatchReadError('日志代已变化，原轮次游标须由总调度重新核实'); // Python L201-202
      }
      if (cached.lastSeq >= 0 && cached.cursorKind !== state.cursorKind) {
        throw new WatchReadError('日志游标口径已变化，须由总调度重新核实'); // Python L203-204
      }
      if (state.lastSeq < cached.lastSeq) {
        throw new WatchReadError('日志游标倒退，须由总调度重新核实'); // Python L205-206
      }
    }
    return state;
  }
  throw new WatchReadError('无法取得稳定日志快照'); // Python L208
}

/** ============ 看守主循环与输出合同（Python L211-246 watch） ============ */

/** 单行 stdout 输出（Python print(flush=True) 等价；合同行不做任何本地日志前缀） */
function emitLine(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** 等价 Python f'{value}' 的标量格式化：None→'None'，数字整值→无小数点 */
function fmtScalar(value: unknown): string {
  if (value === null || value === undefined) return 'None';
  return String(value);
}

/** 等价 Python f'{x:.3f}' */
function fmtSeconds(seconds: number): string {
  return seconds.toFixed(3);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 看守主循环（Python L211-246 watch）：输出 watching → MONITOR_READY（仅一次）→
 * 按七态出口返回 RESULT 行。所有出口均在 I/O 之后取真实时长（Python L229 注释：
 * 缓存命中也重算 deadline 与 idle）。
 */
export async function watchSession(args: WatchArgs): Promise<string> {
  const started = performance.now();
  emitLine(`watching: ${args.sessionId} pid=${process.pid} after_seq=${args.afterSeq}`); // Python L213
  let announced = false;
  let cached: WatchState | null = null;
  for (;;) {
    try {
      cached = await readState(args.sessionDir, args.sessionId, args.cwd, args.afterSeq, cached);
      const { status, boundary } = cached;
      if (!announced) {
        // Python L221-227：MONITOR_READY JSON，键序逐一对齐（Node 紧凑分隔与
        // Python json.dumps 默认 ', '/': ' 的差异见收口报告，字段名/序/值全等）
        emitLine(
          'MONITOR_READY ' +
            JSON.stringify({
              session_id: args.sessionId,
              cwd: cached.cwd,
              format: cached.format,
              path: cached.path,
              pid: process.pid,
              last_seq: cached.lastSeq,
              after_seq: args.afterSeq,
              cursor_kind: cached.cursorKind,
              deadline: args.deadline,
              interval: args.interval,
            }),
        );
        announced = true;
      }
      const waited = (performance.now() - started) / 1000;
      if (status.startsWith('TURN_END')) {
        // Python L231-232：RESULT: waited=…s TURN_END kind=… at=… seq=…
        return `RESULT: waited=${fmtSeconds(waited)}s ${status} at=${fmtScalar(boundary?.time ?? null)} seq=${boundary?.seq ?? 'None'}`;
      }
      if (status === 'WAITING_INPUT') {
        // D37：挂起等外部输入即时出口（不等 deadline）——单棒子进程在 interval 内回报此态，
        // relay 父进程据此输出 RELAY_WAITING_INPUT，看守立即上报主对话（B4 盲区修复）
        return `RESULT: waited=${fmtSeconds(waited)}s ${status} last=${fmtScalar(cached.lastType)} at=${fmtScalar(cached.lastTime)} seq=${cached.lastSeq}`;
      }
      // 2026-10-20 QA-R5 实证修复：停滞收敛底盘（不依赖事件类型枚举）。
      // 能走到这里的状态必然不是 TURN_END（上方优先返回）、也不是 WAITING_INPUT
      // （挂起等人，有 ask_user_question 未闭环 tool/call 撑着，合法长等）。此时若事件
      // 停滞超 --stall 且无任何未闭环 tool/call（没有合法静默理由——不是长命令执行中、
      // 不是挂起等人），即判 STALLED 收敛。R5 实证：总舵主被唤醒后注入 agent/inbox/spliced
      // 却不再生成，语义分类只看得见 WAITING_START，9 棒 40 分钟零信号；本出口对 harness
      // 未来新增的任何事件类型天然免疫——不认识没关系，只要它之后日志不再动且无 call 撑着，就报。
      if (args.stall && !cached.anyPendingCall) {
        const lastTime = cached.lastTime;
        const stallIdle = lastTime ? Date.now() / 1000 - Number(lastTime) / 1000 : 0;
        if (stallIdle > args.stall) {
          return `RESULT: waited=${fmtSeconds(waited)}s STALLED state=${status} last=${fmtScalar(cached.lastType)} at=${fmtScalar(lastTime)} seq=${cached.lastSeq}`;
        }
      }
      if (args.once) {
        // Python L233-234：--once 立时巡检出口
        return `RESULT: waited=${fmtSeconds(waited)}s ${status} last=${fmtScalar(cached.lastType)} at=${fmtScalar(cached.lastTime)} seq=${cached.lastSeq}`;
      }
      const eventTime = cached.lastTime;
      // Python L236：event_time 毫秒 epoch → 秒比差；缺省/0 值不估 idle
      const idle = eventTime ? Date.now() / 1000 - Number(eventTime) / 1000 : 0;
      if (args.idleStall && idle > args.idleStall) {
        // Python L237-238：IDLE_STALL 出口
        return `RESULT: waited=${fmtSeconds(waited)}s IDLE_STALL state=${status} last=${fmtScalar(cached.lastType)} at=${fmtScalar(eventTime)} seq=${cached.lastSeq}`;
      }
      if (waited >= args.deadline) {
        // Python L239-240：deadline 到期出口
        return `RESULT: waited=${fmtSeconds(waited)}s ${status} last=${fmtScalar(cached.lastType)} at=${fmtScalar(eventTime)} seq=${cached.lastSeq}`;
      }
    } catch (err: unknown) {
      const waited = (performance.now() - started) / 1000;
      // Python L243-245：外部解压/IO 异常只报类型，不复制可能含敏感正文的异常细节
      const detail = err instanceof WatchReadError ? err.message : '日志读取失败，未回显正文';
      const errName = err instanceof Error ? err.name : String(err);
      return `RESULT: waited=${fmtSeconds(waited)}s READ_ERROR: ${errName}: ${detail}`;
    }
    // Python L246：睡 min(interval, 剩余 deadline)，睡满回环重读
    const elapsed = (performance.now() - started) / 1000;
    await delay(Math.min(args.interval, Math.max(0, args.deadline - elapsed)) * 1000);
  }
}

/** ============ --once 结果行格式化（MCP sessionWatch 与 CLI 共用，S1 从 server.ts 上收消重） ============ */

/** 等价 Python f'{value}' 的标量格式化：None→'None'，数字整值→无小数点 */
export function fmtScalarPublic(value: unknown): string {
  return fmtScalar(value);
}

/** 与 CLI `swarmops watch --once` 的 RESULT 行逐字同构（waitedMs 为本次 readState 实际耗时） */
export function formatOnceResultLine(waitedMs: number, state: WatchState): string {
  const waited = (waitedMs / 1000).toFixed(3);
  if (state.status.startsWith('TURN_END')) {
    return `RESULT: waited=${waited}s ${state.status} at=${fmtScalar(state.boundary?.time ?? null)} seq=${state.boundary?.seq ?? 'None'}`;
  }
  return `RESULT: waited=${waited}s ${state.status} last=${fmtScalar(state.lastType)} at=${fmtScalar(state.lastTime)} seq=${state.lastSeq}`;
}

/** ============ 参数解析（Python L249-270 main） ============ */

/**
 * CLI 参数解析与校验（对齐 argparse L251-267 的规则与语序）：
 * 必填 session-dir/session-id/cwd；3.5b 分级域：deadline∈(0,900]、interval∈(0,20]、
 * idle-stall 为 0（关闭）或 ∈(0,870] 且 < deadline；持续监控必须显式提供冻结的 after-seq，
 * --once 缺省 -1。
 */
export function parseWatchArgs(argv: readonly string[]): ParsedWatchArgs {
  let sessionDir: string | undefined;
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let afterSeq: number | undefined;
  let deadline = 280;
  let interval = 20;
  let idleStall = 240;
  let stall = 180;
  let stallProvided = false;
  let once = false;
  let relayHop = false;
  let seqFrom: number | undefined;
  let seqTo: number | undefined;
  let relay = false;
  let relaySlice = 300;
  let relayTotal = 2400;
  let deadlineProvided = false;
  let idleStallProvided = false;
  let relaySliceProvided = false;
  let relayTotalProvided = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (): string => {
      i += 1;
      if (i >= argv.length) {
        throw new Error(`argument ${arg}: expected one argument`);
      }
      return argv[i];
    };
    try {
      switch (arg) {
        case '--session-dir':
          sessionDir = value();
          break;
        case '--session-id':
          sessionId = value();
          break;
        case '--cwd':
          cwd = value();
          break;
        case '--after-seq': {
          const raw = value();
          // Python argparse type=int 对 ''/非整数文本抛 argparse error，等价防御
          const n = raw === '' ? NaN : Number(raw);
          if (!Number.isInteger(n)) throw new Error(`argument --after-seq: invalid int value`);
          afterSeq = n;
          break;
        }
        case '--deadline': {
          const n = Number(value());
          if (!Number.isFinite(n)) throw new Error(`argument --deadline: invalid float value`);
          deadline = n;
          deadlineProvided = true;
          break;
        }
        case '--interval': {
          const n = Number(value());
          if (!Number.isFinite(n)) throw new Error(`argument --interval: invalid float value`);
          interval = n;
          break;
        }
        case '--idle-stall': {
          const n = Number(value());
          if (!Number.isFinite(n)) throw new Error(`argument --idle-stall: invalid float value`);
          idleStall = n;
          idleStallProvided = true;
          break;
        }
        case '--stall': {
          const n = Number(value());
          if (!Number.isFinite(n)) throw new Error(`argument --stall: invalid float value`);
          stall = n;
          stallProvided = true;
          break;
        }
        case '--once':
          once = true;
          break;
        case '--seq-from': {
          const raw = value();
          const n = raw === '' ? NaN : Number(raw);
          if (!Number.isInteger(n) || n < 0) throw new Error(`argument --seq-from: 非负整数要求`);
          seqFrom = n;
          break;
        }
        case '--seq-to': {
          const raw = value();
          const n = raw === '' ? NaN : Number(raw);
          if (!Number.isInteger(n) || n < 0) throw new Error(`argument --seq-to: 非负整数要求`);
          seqTo = n;
          break;
        }
        case '--relay':
          relay = true;
          break;
        case '--relay-hop':
          relayHop = true;
          break;
        case '--relay-slice': {
          const n = Number(value());
          if (!Number.isFinite(n)) throw new Error('argument --relay-slice: invalid number');
          relaySlice = n;
          relaySliceProvided = true;
          break;
        }
        case '--relay-total': {
          const n = Number(value());
          if (!Number.isFinite(n)) throw new Error('argument --relay-total: invalid number');
          relayTotal = n;
          relayTotalProvided = true;
          break;
        }
        default:
          throw new Error(`unrecognized argument: ${arg}`);
      }
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  if (relayHop && (relay || once || seqFrom !== undefined || seqTo !== undefined)) {
    return { ok: false, error: '--relay-hop 是内部单棒模式，不与 --relay/--once/正文回查组合' };
  }
  // Relay 以 5 分钟棒界为接力条件；默认关闭较短的 idle-stall，避免静默但仍运行的长任务在第4分钟被提前截断。
  // 如需提前标记停滞，可显式传 --idle-stall <秒>（须小于单棒时长）。
  if (relay && !idleStallProvided) idleStall = 0;

  // D14 / S3：普通看守 deadline∈(0,900]；relay 持续接力由 5 分钟单棒×最多 40 分钟总墙钟控制。
  if (!(0 < interval && interval <= 20)) {
    return { ok: false, error: 'interval须在(0,20]' };
  }
  if (relay) {
    if (once) return { ok: false, error: '--relay 与 --once 不兼容（relay 是持续看守模式）' };
    if (deadlineProvided) return { ok: false, error: '--relay 使用 --relay-slice/--relay-total，不可同时指定 --deadline' };
    if (relaySliceProvided && (!Number.isInteger(relaySlice) || relaySlice < 1 || relaySlice > 300)) {
      return { ok: false, error: 'relay-slice须为(0,300]内整数秒（单棒最多5分钟）' };
    }
    if (relayTotalProvided && (!Number.isInteger(relayTotal) || relayTotal < 1 || relayTotal > 2400)) {
      return { ok: false, error: 'relay-total须为(0,2400]内整数秒（总墙钟最多40分钟）' };
    }
    if (relayTotal < relaySlice) {
      return { ok: false, error: 'relay-total须大于等于relay-slice' };
    }
    if (idleStall < 0 || idleStall > 870 || (idleStall > 0 && idleStall >= relaySlice)) {
      return { ok: false, error: 'relay 模式 idle-stall 须为0（关闭）或小于 relay-slice' };
    }
  } else {
    if (relaySliceProvided || relayTotalProvided) {
      return { ok: false, error: '--relay-slice/--relay-total 只能与 --relay 一起使用' };
    }
    // 3.5b：deadline (0,900]；idle-stall 0=关闭，否则 (0,870] 且须早于 deadline
    if (!(0 < deadline && deadline <= 900)) {
      return { ok: false, error: 'deadline须在(0,900]' };
    }
    if (idleStall < 0 || idleStall > 870 || (idleStall > 0 && idleStall >= deadline)) {
      return { ok: false, error: 'idle-stall须为0（关闭）或(0,870]内且小于deadline' };
    }
  }
  // Python L262-267：after-seq 缺省逻辑（持续监控必须显式冻结）
  // 2026-10-20 QA-R5：stall 域校验（0=关闭 或 (0,870]；relay 模式同样默认开启——
  // 与 idle-stall 不同，stall 只对"无未闭环 tool/call"的形态生效，不会误截静默长任务）
  if (stall < 0 || stall > 870) {
    return { ok: false, error: 'stall须为0（关闭）或(0,870]' };
  }
  // Python L262-267：after-seq 缺省逻辑（持续监控必须显式冻结）
  if (afterSeq === undefined) {
    if (!once) {
      return { ok: false, error: '持续监控必须显式提供发送本轮指令前冻结的 --after-seq' };
    }
    afterSeq = -1;
  }
  if (afterSeq < -1) {
    return { ok: false, error: 'after-seq必须大于等于-1' };
  }
  // S1 正文回查参数校验：成对语义（给一端即须给另一端）、to>=from、仅 --once 形态
  if (seqFrom !== undefined || seqTo !== undefined) {
    if (seqFrom === undefined || seqTo === undefined) {
      return { ok: false, error: '正文回查须同时提供 --seq-from 与 --seq-to（闭区间）' };
    }
    if (seqTo < seqFrom) {
      return { ok: false, error: '正文回查的 --seq-to 必须大于等于 --seq-from' };
    }
    if (!once) {
      return { ok: false, error: '正文回查仅在 --once 巡检形态可用（持续看守的证词流不含正文）' };
    }
  }
  if (sessionDir === undefined || sessionId === undefined || cwd === undefined) {
    return { ok: false, error: 'the following arguments are required: --session-dir, --session-id, --cwd' };
  }
  return {
    ok: true,
    args: {
      sessionDir,
      sessionId,
      cwd,
      afterSeq,
      deadline,
      interval,
      idleStall,
      stall,
      once,
      seqFrom,
      seqTo,
      relay,
      relayHop,
      relaySlice,
      relayTotal,
    },
  };
}
