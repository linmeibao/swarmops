/**
 * SwarmOps · DSH 适配器 · 会话编排七工具（骨架占位，无实现）
 *
 * 职责规划（阶段 1 实现，全部 EN04 一手实测过）：
 * 1. sessionCreate(workspaceId)                        → POST /api/session/create
 * 2. sessionSelectModel(sessionId, provider, model, effort) → POST /api/session/selectModel
 * 3. sessionRename(sessionId, title)                   → POST /api/session/rename
 * 4. sessionSetPermission(sessionId, preset)           → POST /api/commands/execute
 *      line = `/permission read-only|workspace-write|danger-full-access`
 *      权限核验：session/list 投影 permissions.currentValue 回读
 * 5. sessionPrompt(sessionId, text, mode)              → POST /api/session/prompt（mode:"queue"）
 *      content=[{type:"text",text}], clientTimeZone="Asia/Shanghai"
 * 6. sessionList()                                     → POST /api/session/list（_request:{}）
 *      返回含 sessionId/updatedAt/running/blank/cwd/projections(title/permissions/todos…)
 * 7. sessionWatch(sessionId, cwd, afterSeq)            → v4 日志看守（watch.ts）
 *
 * 本会话识别方法（EN04 实测）：session/list 中 turnOutline 的 prompt 与本对话吻合 + todos 一致 + cwd 匹配
 */
export {}; // 骨架占位
