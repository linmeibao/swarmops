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
 * 所以走**本地桥接 + 缓存**：
 *   - 桥：`desktop-storage.json` 的 `dsh.workspace.view.v5.sessionOrderByAccount`
 *     = { workspaceId: [sessionId…] }，配上 `session/list` 的 sessionId → cwd，
 *     即可反查 cwd → workspaceId（2026-10-18 实测：6/7 个项目精确命中）。
 *     局限：纯 API 建的会话（如 swarmops 项目）不进 GUI 排序表 → 命不中。
 *   - 缓存：解析成功/人工确认过的映射写入 `harness/workspace-map.json`，
 *     之后同 cwd 直接命中，不再依赖 GUI 排序表。这就是为 API 会话兜底的那一层。
 *
 * 三条纪律：
 *   - 解析失败一律**显式报错**，不猜测、不静默取默认值（错开到别的项目比报错更坏）；
 *   - 缓存是"实证数据的桥"，不是"猜的"；写入前必须已用该 workspaceId 成功开过窗
 *     （解析来源=缓存命中或 GUI 桥接命中，两者都是实测数据；禁止把推测值写进去）；
 *   - 只读 GUI 状态文件，不修改 DSH 任何配置。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** 工作区映射缓存文件名（位于 harness 根下） */
const MAP_FILE = 'workspace-map.json';

/** 缓存结构：cwd（小写化）→ workspaceId */
export interface WorkspaceMap {
  /** 键为 cwd 的小写形式（Windows 大小写不敏感） */
  byCwd: Record<string, string>;
}

function normCwd(value: string): string {
  return value.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
}

/** 读缓存；文件缺失/损坏时返回空映射（不抛，缓存是优化不是依赖） */
export function readWorkspaceMap(harnessHome: string): WorkspaceMap {
  const file = join(harnessHome, MAP_FILE);
  if (!existsSync(file)) return { byCwd: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<WorkspaceMap>;
    return { byCwd: parsed.byCwd ?? {} };
  } catch {
    return { byCwd: {} };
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
export function rememberWorkspace(harnessHome: string, cwd: string, workspaceId: string): void {
  const map = readWorkspaceMap(harnessHome);
  map.byCwd[normCwd(cwd)] = workspaceId;
  writeWorkspaceMap(harnessHome, map);
}

/** 从缓存里按 cwd 查；没有返回 undefined */
export function lookupCachedWorkspace(harnessHome: string, cwd: string): string | undefined {
  const map = readWorkspaceMap(harnessHome);
  return map.byCwd[normCwd(cwd)];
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
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    viewRaw = raw['dsh.workspace.view.v5'];
    if (typeof viewRaw === 'string') viewRaw = JSON.parse(viewRaw);
  } catch {
    return { workspaces: [] };
  }
  const byAccount = (viewRaw as { sessionOrderByAccount?: Record<string, unknown> } | null)?.sessionOrderByAccount ?? {};
  const out: StorageBridgeResult['workspaces'] = [];
  for (const [workspaceId, sids] of Object.entries(byAccount)) {
    if (!workspaceId) continue; // 空串键是 GUI 的"未分组"，不是 workspace
    const cwds = new Set<string>();
    for (const sid of Array.isArray(sids) ? sids : []) {
      const cwd = sessionCwds.get(String(sid));
      if (cwd) cwds.add(cwd);
    }
    if (cwds.size > 0) out.push({ workspaceId, cwds: [...cwds] });
  }
  return { workspaces: out };
}

/**
 * 按 cwd 反查 workspaceId。顺序：缓存 → GUI 排序表桥接。
 * 命中返回 workspaceId；两路都没命中返回 undefined（由调用方决定报错还是要求显式传参）。
 */
export function resolveWorkspaceIdByCwd(
  harnessHome: string,
  profileDir: string,
  cwd: string,
  sessionCwds: Map<string, string>,
): string | undefined {
  const cached = lookupCachedWorkspace(harnessHome, cwd);
  if (cached !== undefined) return cached;
  const target = normCwd(cwd);
  const hit = readStorageBridge(profileDir, sessionCwds).workspaces.find((w) =>
    w.cwds.some((c) => normCwd(c) === target),
  );
  return hit?.workspaceId;
}
