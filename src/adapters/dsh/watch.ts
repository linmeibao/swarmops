/**
 * SwarmOps · DSH 适配器 · 日志看守（阶段 2 实现）
 *
 * 权威规格：Python 原型 watch_session.py（274 行，C:\Users\getan\.agents\skills\session-log-watch-dsh\），
 * 本文件逐函数对照移植，函数后注释标注 Python 对应行号。职责：
 * 1. 解析 <DSH_HOME>\harness\sessions\--<cwd化名>--\session-<id>\session.v4.jsonl.zstd（v3 兼容可选保留）；
 * 2. 六态判定：TURN_END completed/aborted、RUNNING、WAITING_START、IDLE_STALL(240s)、READ_ERROR；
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
 *   engines node>=20.19.0 兼容本包 node>=20；MongoDB 官方维护、Apache-2.0、自带 TS 类型。
 * - 本依赖是 D3 零依赖原则的唯一预期例外（DESIGN-DECISIONS.md D3 前置实测条款）。
 *
 * 安全约束（对齐 Python L86-103 docstring）：只有安全元数据（type/seq/time/createdAt）进入
 * 缓存与 stdout，事件正文绝不回显；错误消息不含事件正文与敏感值。
 * 已知坑（EN04 实战实录）：执行窗高频写日志时读取撞竞态 → read_state 的 fingerprint
 * 前后比对 + 有界重读闭环；.venv 无 zstandard 的环境问题在 Node 侧不存在（依赖随包分发）。
 */

import { readFileSync, statSync } from 'node:fs';
import { basename, join, normalize, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';

import { decompress as zstdDecompress } from '@mongodb-js/zstd';

import { DshError } from '../../core/types.js';

/** ============ 类型 ============ */

/** 日志事件（JSON 解析后的原始对象；字段收窄在各函数内做，unknown 不外泄） */
type RawEvent = Record<string, unknown>;

/** 游标口径：'seq'=正文显式 seq 字段；'ordinal'=行顺序隐式游标（Python L116 kind） */
export type WatchCursorKind = 'seq' | 'ordinal';

/** 状态串：Python classify 返回 'RUNNING'/'WAITING_START'/'TURN_END kind=…' 字符串（L148-149）。
 * kind=error 为 SwarmOps 扩展（Python 原型枚举缺此形态）：2026-10-17 实测 DSH 会话存在
 * turn/end reason={kind:"error",error:{code:"PI_AI_ERROR",…}}（模型输出 JSON 坏致轮失败），
 * 原型枚举不含 error 会抛 WatchReadError，导致看守对失败轮盲区——按同语义纳入。 */
export type WatchStatus = 'RUNNING' | 'WAITING_START' | `TURN_END kind=${'completed' | 'aborted' | 'error'}`;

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
}

/** watchSession 参数（对齐 Python argparse L251-258 + main 校验后的最终形态） */
export interface WatchArgs {
  /** 会话日志目录（…\sessions\--<cwd化名>--\session-<id>\） */
  sessionDir: string;
  /** 会话 UUID（与日志头 id 逐一比对） */
  sessionId: string;
  /** 锁定工作区 cwd（与日志头 cwd 按大小写不敏感比较） */
  cwd: string;
  /** 轮次起点游标（发送本轮指令前冻结；--once 未提供时为 -1） */
  afterSeq: number;
  /** 总时长上限秒（3.5b 校验域 (0,900]，默认 280；分级：≤280 短查 / ≤600 常规 / ≤900 长任务） */
  deadline: number;
  /** 轮询间隔秒（校验域 (0,20]，默认 20） */
  interval: number;
  /** 无新事件判定阈值秒（3.5b：默认 240；0=关闭；否则须 ∈(0,870] 且 < deadline） */
  idleStall: number;
  /** 单次巡检形态（立时返回当前状态） */
  once: boolean;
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
 * win32.normalize 转正斜杠并消化 ./..；再去除尾部斜杠（Python normpath 行为，normalize 保留之）；
 * 最后小写化（Windows normcase 语义）。仅根形态（盘根 'C:\'、UNC '\\\\host\\share'）保留尾斜杠。
 */
export function samePath(left: string, right: string): boolean {
  return normCasePath(left) === normCasePath(right);
}

function normCasePath(p: string): string {
  let normalized = normalize(p);
  // Python normpath 去尾分隔符但保留根：'C:\\'（长 3）与 UNC 共享根不去
  while (normalized.length > 3 && normalized.endsWith(sep)) {
    normalized = normalized.slice(0, -1);
  }
  return normalized.toLowerCase();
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
    // @mongodb-js/zstd decompress：跨帧全量解压（选型实测见文件头注释），
    // 输出与 Python zstandard stream_reader.read() 逐字节一致
    raw = await zstdDecompress(raw);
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

/** ============ 六态判定（Python L128-149 classify） ============ */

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
  if (boundary === null) return { status: 'WAITING_START', boundary: null }; // Python L145-146
  if (boundary.type === 'turn/start') return { status: 'RUNNING', boundary }; // Python L147-148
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
 * 按六态出口返回 RESULT 行。所有出口均在 I/O 之后取真实时长（Python L229 注释：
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
  let once = false;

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
          break;
        }
        case '--once':
          once = true;
          break;
        default:
          throw new Error(`unrecognized argument: ${arg}`);
      }
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // 3.5b 分级域校验（语序对齐：deadline → interval → idle-stall 合并为一条文案）：
  // deadline (0,900]；interval (0,20]；idle-stall 0=关闭，否则 (0,870] 且须早于 deadline 收敛
  if (!(0 < deadline && deadline <= 900) || !(0 < interval && interval <= 20)) {
    return { ok: false, error: 'deadline须在(0,900]、interval须在(0,20]' };
  }
  if (idleStall < 0 || idleStall > 870 || (idleStall > 0 && idleStall >= deadline)) {
    return { ok: false, error: 'idle-stall须为0（关闭）或(0,870]内且小于deadline' };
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
  if (sessionDir === undefined || sessionId === undefined || cwd === undefined) {
    return { ok: false, error: 'the following arguments are required: --session-dir, --session-id, --cwd' };
  }
  return {
    ok: true,
    args: { sessionDir, sessionId, cwd, afterSeq, deadline, interval, idleStall, once },
  };
}
