/**
 * workspaceId 动态解析（D35）。
 *
 * 动因（用户拍板，两轮纠偏后的最终形态）：
 *   ① 不能"配一次"——MCP server 是**单进程服务所有工作区**，把某个 workspaceId 写死
 *      在注册配置/env 里，其他工作区调用同一个 MCP 时就会串味；
 *   ② 也不能"加一个查询工具"——`workspace/list` 与点号变体全部 **HTTP 404 实测**，
 *      `session/list` 顶层也**只有 cwd 没有 workspaceId**（D6 挂账一锤定音），
 *      上游根本没有可查的端点。
 *
 * 所以走**缓存 + 后端权威存储 + 本地桥接**三层（顺序即优先级）：
 *   - 缓存：解析成功/人工确认过的映射写入 `harness/workspace-map.json`，
 *     之后同 cwd 直接命中，不再依赖 GUI 排序表。这就是为 API 会话兜底的那一层。
 *   - 后端存储（D48，第三来源）：`harness/storages/workspace.json` 的
 *     `tables.workspaces[<uuid>].path` —— path → workspaceId 的**直接映射**，不需要
 *     sessionId 中转。由 DSH 后端落盘，新建工作区立即可见，不依赖前端 flush。
 *     2026-10-25 实测：新建 `swarmops_demo` 后 GUI 排序表里 `swarmops_demo` 出现 0 次
 *     （前端 localStorage 未 flush），而本文件已有完整条目。
 *   - 桥：`desktop-storage.json` 的 `dsh.workspace.view.v5.sessionOrderByAccount`
 *     = { workspaceId: [sessionId…] }，配上 `session/list` 的 sessionId → cwd，
 *     即可反查 cwd → workspaceId（2026-10-18 实测：6/7 个项目精确命中）。
 *     局限：纯 API 建的会话（如 swarmops 项目）不进 GUI 排序表 → 命不中；
 *     且前端只在"存过会话顺序"时才写键 → 新工作区可能压根没有该键。
 *
 * 三条纪律：
 *   - 解析失败一律**显式报错**，不猜测、不静默取默认值（错开到别的项目比报错更坏）；
 *   - 缓存是"实证数据的桥"，不是"猜的"；写入前必须已用该 workspaceId 成功开过窗
 *     （解析来源=缓存命中或 GUI 桥接命中，两者都是实测数据；禁止把推测值写进去）；
 *   - 只读 GUI 状态文件，不修改 DSH 任何配置。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isUnderRuntimePath, normalizeRuntimePath as normCwd } from '../../core/runtime.js';

/** 工作区映射缓存文件名（位于 harness 根下） */
const MAP_FILE = 'workspace-map.json';

/** DSH 后端权威工作区存储（相对 harness 根；D48） */
const STORE_DIR = 'storages';
const STORE_FILE = 'workspace.json';
/** 该存储的 unit 名（`unit.name` 校验用；不符则整份降级为空） */
const STORE_UNIT_NAME = 'workspace';

/** 缓存结构：按本平台比较规则归一的 cwd → workspaceId */
export interface WorkspaceMap {
  /** Windows 小写反斜杠；非 Windows 保留大小写和字面反斜杠。 */
  byCwd: Record<string, string>;
}

/** JSON 只接受非数组对象；字段访问必须是自有键。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** 返回 null 表示坏结构；读取可降级，但记缓存不得借此覆盖原始证据。 */
function parseWorkspaceMap(value: unknown): WorkspaceMap | null {
  if (!isRecord(value) || !Object.hasOwn(value, 'byCwd') || !isRecord(value['byCwd'])) return null;
  const byCwd: Record<string, string> = Object.create(null);
  for (const [cwd, workspaceId] of Object.entries(value['byCwd'])) {
    if (!nonEmptyString(cwd) || !nonEmptyString(workspaceId)) return null;
    byCwd[cwd] = workspaceId;
  }
  return { byCwd };
}

/** 读缓存；文件缺失/损坏时返回空映射（不抛，缓存是优化不是依赖）。 */
export function readWorkspaceMap(harnessHome: string): WorkspaceMap {
  try {
    return parseWorkspaceMap(JSON.parse(readFileSync(join(harnessHome, MAP_FILE), 'utf8')))
      ?? { byCwd: Object.create(null) };
  } catch {
    return { byCwd: Object.create(null) };
  }
}

/** 写缓存（UTF-8 无 BOM；含中文也不会乱） */
export function writeWorkspaceMap(harnessHome: string, map: WorkspaceMap): void {
  const file = join(harnessHome, MAP_FILE);
  try {
    if (!existsSync(harnessHome)) mkdirSync(harnessHome, { recursive: true });
    writeFileSync(file, JSON.stringify(map, null, 2), 'utf8');
  } catch {
    // 缓存写失败不影响主流程（下次再解析即可）
  }
}

/** 记住一对 cwd → workspaceId（供下次省略 workspaceId 时命中） */
export function rememberWorkspace(harnessHome: string, cwd: string, workspaceId: string, platform: NodeJS.Platform = process.platform): void {
  try {
    if (!nonEmptyString(cwd) || !nonEmptyString(workspaceId)) return;
    const key = normCwd(cwd, platform);
    if (key === '') return;
    let map: WorkspaceMap | null;
    try {
      map = parseWorkspaceMap(JSON.parse(readFileSync(join(harnessHome, MAP_FILE), 'utf8')));
      if (map === null) return;
    } catch (error: unknown) {
      if (!isRecord(error) || error['code'] !== 'ENOENT') return;
      map = { byCwd: Object.create(null) };
    }
    // 不借降级读取覆盖坏缓存；本次已读见同 key 时保留其有效映射。
    if (Object.hasOwn(map.byCwd, key)) return;
    map.byCwd[key] = workspaceId;
    writeWorkspaceMap(harnessHome, map);
  } catch {
    // 缓存是辅助证据；失败不得遮盖已经创建的 sessionId。
  }
}

/** 从缓存里按 cwd 查；没有返回 undefined */
export function lookupCachedWorkspace(harnessHome: string, cwd: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const map = readWorkspaceMap(harnessHome);
  const key = normCwd(cwd, platform);
  return Object.hasOwn(map.byCwd, key) ? map.byCwd[key] : undefined;
}

export interface StorageBridgeResult {
  /** workspaceId → 该 workspace 下会话的 cwd 集合 */
  workspaces: Array<{ workspaceId: string; cwds: string[] }>;
}

/**
 * 桥接反查：desktop-storage.json（workspaceId → sessionId[]）× session/list（sessionId → cwd）。
 * desktop-storage 不存在 / 字段缺失 / JSON 坏 → 返回空数组（调用方据此走下一步）。
 */
export function readStorageBridge(profileDir: string, sessionCwds: Map<string, string>): StorageBridgeResult {
  const file = join(profileDir, 'desktop-storage.json');
  if (!existsSync(file)) return { workspaces: [] };
  let viewRaw: unknown;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isRecord(raw) || !Object.hasOwn(raw, 'dsh.workspace.view.v5')) return { workspaces: [] };
    viewRaw = raw['dsh.workspace.view.v5'];
    if (typeof viewRaw === 'string') viewRaw = JSON.parse(viewRaw);
  } catch {
    return { workspaces: [] };
  }
  if (!isRecord(viewRaw) || !Object.hasOwn(viewRaw, 'sessionOrderByAccount')) return { workspaces: [] };
  const byAccount = viewRaw['sessionOrderByAccount'];
  if (!isRecord(byAccount)) return { workspaces: [] };
  const out: StorageBridgeResult['workspaces'] = [];
  for (const [workspaceId, sids] of Object.entries(byAccount)) {
    if (!nonEmptyString(workspaceId) || !Array.isArray(sids) || !sids.every(nonEmptyString)) continue;
    const cwds = new Set<string>();
    for (const sid of sids) {
      const cwd = sessionCwds.get(sid);
      if (nonEmptyString(cwd)) cwds.add(cwd);
    }
    if (cwds.size > 0) out.push({ workspaceId, cwds: [...cwds] });
  }
  return { workspaces: out };
}

/**
 * 后端权威存储的解析结果。
 * 与 StorageBridgeResult 分开定义：这里 path 是工作区**自己的**路径（直接映射），
 * 不是"该 workspace 下会话的 cwd 集合"（间接反查），语义不同不能混用同一个字段名。
 */
export interface BackendWorkspaceStoreResult {
  /** workspaceId → 该工作区的绝对路径（来自 tables.workspaces[].path） */
  workspaces: Array<{ workspaceId: string; path: string }>;
}

/**
 * 后端权威存储解析（D48）：`harness/storages/workspace.json` 的 `tables.workspaces`。
 *
 * 该文件由 DSH 后端落盘（不是前端 localStorage），新建工作区即刻有完整条目，
 * 且 `path` 字段与 workspaceId 是**直接映射**——不需要 sessionId 中转，也不依赖 GUI 排序表。
 *
 * 防御纪律（与 readStorageBridge 同口径）：
 *   - 文件缺失 / JSON 坏 / 顶层非对象 / `tables` 缺失 / `tables.workspaces` 非对象
 *     → 返回 `{ workspaces: [] }`，**不抛**（调用方据此降级到 GUI 桥接）；
 *   - `unit.name` 存在且不等于 'workspace' → 视为别的存储单元，整份降级为空；
 *     `unit.name` 缺失（结构漂移）不因此判死——条目本身自证，交由逐条校验；
 *   - `unit.version` **不做严格校验**（上游升版不该让解析链整条瘫掉；只要条目形状对就可用）；
 *   - 条目缺 `path` / `path` 非非空字符串 / 键不是非空字符串 → **跳过该条**，不污染其他候选。
 *
 * 只读：本函数绝不写该文件（它是 DSH 的权威状态，写它等于改用户工作区）。
 */
export function readBackendWorkspaceStore(harnessHome: string): BackendWorkspaceStoreResult {
  const file = join(harnessHome, STORE_DIR, STORE_FILE);
  if (!existsSync(file)) return { workspaces: [] };
  let tablesRaw: unknown;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isRecord(raw)) return { workspaces: [] };
    // unit.name 校验：不符即别家单元；缺失（结构漂移）不判死，继续按条目自证。
    if (Object.hasOwn(raw, 'unit')) {
      const unit = raw['unit'];
      if (isRecord(unit) && Object.hasOwn(unit, 'name') && unit['name'] !== STORE_UNIT_NAME) {
        return { workspaces: [] };
      }
    }
    if (!Object.hasOwn(raw, 'tables')) return { workspaces: [] };
    const tables = raw['tables'];
    if (!isRecord(tables) || !Object.hasOwn(tables, 'workspaces')) return { workspaces: [] };
    tablesRaw = tables['workspaces'];
  } catch {
    return { workspaces: [] };
  }
  if (!isRecord(tablesRaw)) return { workspaces: [] };
  const out: BackendWorkspaceStoreResult['workspaces'] = [];
  for (const [workspaceId, entry] of Object.entries(tablesRaw)) {
    if (!nonEmptyString(workspaceId) || !isRecord(entry)) continue;
    const path = entry['path'];
    if (!nonEmptyString(path)) continue;
    out.push({ workspaceId, path });
  }
  return { workspaces: out };
}

/** 候选集里按 cwd 取唯一 workspaceId；0 个或多个不同 UUID → undefined（歧义不猜）。 */
function uniqueWorkspaceForCwd(
  sources: StorageBridgeResult['workspaces'],
  cwd: string,
  platform: NodeJS.Platform,
): string | undefined {
  const target = normCwd(cwd, platform);
  const hits = new Set(sources.filter((w) =>
    w.cwds.some((c) => normCwd(c, platform) === target),
  ).map((w) => w.workspaceId));
  return hits.size === 1 ? [...hits][0] : undefined;
}

/** 后端存储专用：每条只有单个 path，与桥接的 cwds[] 分开算，避免把直接映射读成集合。 */
function uniqueStoreWorkspaceForCwd(
  sources: BackendWorkspaceStoreResult['workspaces'],
  cwd: string,
  platform: NodeJS.Platform,
): string | undefined {
  const target = normCwd(cwd, platform);
  const hits = new Set(sources.filter((w) => normCwd(w.path, platform) === target).map((w) => w.workspaceId));
  return hits.size === 1 ? [...hits][0] : undefined;
}

/** 仅查后端权威存储（同步、不触上游）：命中唯一候选返回 workspaceId。 */
export function lookupBackendWorkspace(harnessHome: string, cwd: string, platform: NodeJS.Platform = process.platform): string | undefined {
  return uniqueStoreWorkspaceForCwd(readBackendWorkspaceStore(harnessHome).workspaces, cwd, platform);
}

/**
 * 仅查 GUI 排序表桥接：需要 sessionId → cwd 全量映射（由调用方拉 session/list 后传入）。
 * 与 lookupBackendWorkspace 拆开，是为了让上层能**分来源**报告解析结果，
 * 又不必为了报告来源而重跑整条链（重跑会在文件变动时把来源标错）。
 */
export function lookupBridgedWorkspace(
  profileDir: string,
  cwd: string,
  sessionCwds: Map<string, string>,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return uniqueWorkspaceForCwd(readStorageBridge(profileDir, sessionCwds).workspaces, cwd, platform);
}

/**
 * 按 cwd 反查 workspaceId。顺序：缓存 → 后端权威存储 → GUI 排序表桥接。
 * 有效缓存优先；无缓存时**每一路都只接受唯一候选**——该路自身歧义即视为该路未命中，
 * 继续看下一路（后端存储与 GUI 桥接是同一事实的两个来源，前者权威故优先，
 * 但前者歧义时后者仍可能唯一）；三路皆空或有歧义返回 undefined。
 */
export function resolveWorkspaceIdByCwd(
  harnessHome: string,
  profileDir: string,
  cwd: string,
  sessionCwds: Map<string, string>,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const cached = lookupCachedWorkspace(harnessHome, cwd, platform);
  if (cached !== undefined) return cached;
  const stored = lookupBackendWorkspace(harnessHome, cwd, platform);
  if (stored !== undefined) return stored;
  return lookupBridgedWorkspace(profileDir, cwd, sessionCwds, platform);
}

/** ============ 逐来源诊断（OB2.6：错误分类，不再把三种情况混成一句） ============ */

/**
 * 单路来源的解析结论。
 *
 * 为什么必须分开：原实现把「缺失 / 结构无效 / 候选有歧义」三种情况**混成一句报错**
 * （OB1 §4.4 实测 `server.ts:320-332`），用户看不出到底是"没在 GUI 加过工作区"
 * 还是"加了但实现有 bug"。分类之后，缺前置能指路，已满足前置仍失败则直接指向实现问题。
 */
export type WorkspaceSourceState =
  | 'hit'          // 唯一命中
  | 'missing'      // 文件/目录不存在（典型：GUI 从未添加过工作区）
  | 'invalid'      // 文件存在但结构无效（JSON 坏 / 字段缺失）
  | 'unit-mismatch'// 后端存储是别的单元（unit.name 不符）
  | 'ambiguous'    // 有多个不同 workspaceId 指向同一 cwd
  | 'no-match'     // 结构正常但没有该 cwd 的条目
  | 'unavailable'; // 读取本身失败（权限等）

/** 单路来源的诊断结果 */
export interface WorkspaceSourceDiagnosis {
  source: 'cache' | 'store' | 'bridge';
  /** 该路看到的文件路径（bridge 为 desktop-storage.json） */
  file: string;
  state: WorkspaceSourceState;
  /** 命中的 workspaceId（state='hit' 时） */
  workspaceId?: string;
  /** 歧义时的全部候选（state='ambiguous' 时） */
  candidates?: string[];
  /** 该路里与目标 cwd "接近"的条目（末级目录名相同 / 仅大小写或尾分隔符不同），供报错直接展示 */
  nearMatches: Array<{ workspaceId: string; path: string }>;
  /** 该路的条目总数（0 说明根本没数据，比"没命中"更可解释） */
  entryCount: number;
  /** 人类可读的一句话（进报错正文） */
  detail: string;
}

/** 归一后的"末级目录名"，用于 near-match 提示 */
function lastSegment(value: string, platform: NodeJS.Platform): string {
  return normCwd(value, platform).split(platform === 'win32' ? '\\' : '/').filter((part) => part !== '').pop() ?? '';
}

/**
 * 在候选集里找与目标 cwd "接近"的条目，供报错直接列出候选。
 *
 * 三种接近形态（都出现过在真实误用里）：
 *   1. 精确相等（只差大小写/尾分隔符）——Windows 口径下其实已命中，列出便于核对；
 *   2. **条目是目标的祖先**：用户把子目录当项目根传进来了（最常见）；
 *   3. 条目与目标**末级目录名相同**：同一项目在别的父目录下有一份（拷贝/迁移）。
 */
function collectNearMatches(
  entries: Array<{ workspaceId: string; path: string }>,
  cwd: string,
  platform: NodeJS.Platform,
): Array<{ workspaceId: string; path: string }> {
  const targetLast = lastSegment(cwd, platform);
  return entries.filter((entry) => {
    // 精确或互为祖先；共用带目录分隔边界的判断（包括 POSIX 根）。
    if (isUnderRuntimePath(cwd, entry.path, platform) || isUnderRuntimePath(entry.path, cwd, platform)) return true;
    return targetLast !== '' && lastSegment(entry.path, platform) === targetLast;
  });
}

/**
 * 后端权威存储的逐路诊断（D48 来源）。
 * 与 `lookupBackendWorkspace` 的区别：那个只回"唯一命中或 undefined"，
 * 这个把**为什么没命中**分类报出来（缺失/坏结构/别家单元/歧义/无匹配）。
 */
export function diagnoseBackendWorkspaceStore(harnessHome: string, cwd: string, platform: NodeJS.Platform = process.platform): WorkspaceSourceDiagnosis {
  const file = join(harnessHome, STORE_DIR, STORE_FILE);
  const base: WorkspaceSourceDiagnosis = {
    source: 'store',
    file,
    state: 'no-match',
    nearMatches: [],
    entryCount: 0,
    detail: '',
  };
  if (!existsSync(file)) {
    return { ...base, state: 'missing', detail: '后端工作区存储不存在（宿主从未写入过工作区）' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { ...base, state: 'invalid', detail: '后端工作区存储不是合法 JSON' };
  }
  if (!isRecord(raw)) return { ...base, state: 'invalid', detail: '后端工作区存储顶层不是对象' };
  if (Object.hasOwn(raw, 'unit')) {
    const unit = raw['unit'];
    if (isRecord(unit) && Object.hasOwn(unit, 'name') && unit['name'] !== STORE_UNIT_NAME) {
      return {
        ...base,
        state: 'unit-mismatch',
        detail: `后端工作区存储的 unit.name=${String(unit['name'])}，不是 '${STORE_UNIT_NAME}'（读到了别的存储单元）`,
      };
    }
  }
  const tables = raw['tables'];
  if (!isRecord(tables) || !Object.hasOwn(tables, 'workspaces') || !isRecord(tables['workspaces'])) {
    return { ...base, state: 'invalid', detail: '后端工作区存储缺少 tables.workspaces 对象' };
  }
  const entries = readBackendWorkspaceStore(harnessHome).workspaces;
  const target = normCwd(cwd, platform);
  const hits = [...new Set(entries.filter((entry) => normCwd(entry.path, platform) === target).map((entry) => entry.workspaceId))];
  const nearMatches = collectNearMatches(entries, cwd, platform);
  if (hits.length === 1) {
    return { ...base, state: 'hit', workspaceId: hits[0], nearMatches, entryCount: entries.length, detail: '唯一命中' };
  }
  if (hits.length > 1) {
    return {
      ...base,
      state: 'ambiguous',
      candidates: hits,
      nearMatches,
      entryCount: entries.length,
      detail: `同一路径对应 ${hits.length} 个不同 workspaceId（歧义，不猜）`,
    };
  }
  return {
    ...base,
    nearMatches,
    entryCount: entries.length,
    detail: entries.length === 0
      ? '后端工作区存储里没有任何有效条目'
      : `后端工作区存储有 ${entries.length} 个条目，但没有一个 path 等于该 cwd`,
  };
}

/** GUI 排序表桥接的逐路诊断 */
export function diagnoseStorageBridge(
  profileDir: string,
  cwd: string,
  sessionCwds: Map<string, string>,
  platform: NodeJS.Platform = process.platform,
): WorkspaceSourceDiagnosis {
  const file = join(profileDir, 'desktop-storage.json');
  const base: WorkspaceSourceDiagnosis = {
    source: 'bridge',
    file,
    state: 'no-match',
    nearMatches: [],
    entryCount: 0,
    detail: '',
  };
  if (!existsSync(file)) {
    return { ...base, state: 'missing', detail: 'GUI 排序表文件不存在（前端从未落盘过会话顺序）' };
  }
  const bridge = readStorageBridge(profileDir, sessionCwds);
  const entries: Array<{ workspaceId: string; path: string }> = [];
  for (const workspace of bridge.workspaces) {
    for (const value of workspace.cwds) entries.push({ workspaceId: workspace.workspaceId, path: value });
  }
  if (entries.length === 0) {
    return {
      ...base,
      state: 'no-match',
      detail: 'GUI 排序表里没有可用条目（纯 API 建的会话不进该表；前端只在"存过会话顺序"时才写键）',
    };
  }
  const target = normCwd(cwd, platform);
  const hits = [...new Set(entries.filter((entry) => normCwd(entry.path, platform) === target).map((entry) => entry.workspaceId))];
  const nearMatches = collectNearMatches(entries, cwd, platform);
  if (hits.length === 1) {
    return { ...base, state: 'hit', workspaceId: hits[0], nearMatches, entryCount: entries.length, detail: '唯一命中' };
  }
  if (hits.length > 1) {
    return {
      ...base,
      state: 'ambiguous',
      candidates: hits,
      nearMatches,
      entryCount: entries.length,
      detail: `桥接里同一 cwd 对应 ${hits.length} 个不同 workspaceId（歧义，不猜）`,
    };
  }
  return {
    ...base,
    nearMatches,
    entryCount: entries.length,
    detail: `桥接有 ${entries.length} 条 cwd 记录，但没有一条等于该 cwd`,
  };
}

/** 缓存层的逐路诊断（缓存是 SwarmOps 自己的产物，坏掉只影响"省一次解析"） */
export function diagnoseWorkspaceCache(harnessHome: string, cwd: string, platform: NodeJS.Platform = process.platform): WorkspaceSourceDiagnosis {
  const file = join(harnessHome, MAP_FILE);
  const base: WorkspaceSourceDiagnosis = {
    source: 'cache',
    file,
    state: 'no-match',
    nearMatches: [],
    entryCount: 0,
    detail: '',
  };
  if (!existsSync(file)) return { ...base, state: 'missing', detail: '缓存文件不存在（首次解析属正常）' };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { ...base, state: 'invalid', detail: '缓存文件不是合法 JSON（下次成功解析会重写）' };
  }
  const map = parseWorkspaceMap(raw);
  if (map === null) return { ...base, state: 'invalid', detail: '缓存结构无效（缺少 byCwd 或值不是非空字符串）' };
  const entries = Object.entries(map.byCwd).map(([key, workspaceId]) => ({ workspaceId, path: key }));
  const hit = map.byCwd[normCwd(cwd, platform)];
  const nearMatches = collectNearMatches(entries, cwd, platform);
  if (hit !== undefined) {
    return { ...base, state: 'hit', workspaceId: hit, nearMatches, entryCount: entries.length, detail: '唯一命中' };
  }
  return {
    ...base,
    nearMatches,
    entryCount: entries.length,
    detail: entries.length === 0 ? '缓存为空' : `缓存有 ${entries.length} 条记录，但没有该 cwd`,
  };
}
