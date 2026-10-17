/**
 * SwarmOps · DSH 适配器 · RPC 信封（骨架占位，无实现）
 *
 * 职责规划（阶段 1 实现）：
 * 统一信封：POST /api/<method>
 *   body = {"type":"client-request","rpcId":"<uuid>","method":"<method>","payload":{"args":{...}}}
 *   响应 = {"type":"server-response","rpcId":"…","result":{"ok":boolean,"value":…,"error":{code,message,details}}}
 *
 * EN04 实测要点（关键，勿凭想象写）：
 * - session/list 的 args 形态是 {"_request":{}}（用 "request" 会报 missing "_request"）
 * - session/create / selectModel / rename / prompt 的 args 是 {"request":{...}}
 * - commands/execute 的 args 是 {"agentId","line","submittedAttachments":[]}
 * - 未带 Cookie = 401 unauthorized
 */
export {}; // 骨架占位
