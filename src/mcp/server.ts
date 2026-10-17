/**
 * SwarmOps · MCP server（骨架占位，无实现）
 *
 * 职责规划（阶段 3 实现）：
 * - 官方 SDK：@modelcontextprotocol/sdk（stdio transport；DSH 宿主 spawn 本进程）
 * - 注册七工具：sessionCreate / sessionSelectModel / sessionRename / sessionSetPermission /
 *   sessionPrompt / sessionList / sessionWatch
 * - 护栏三层（用户拍板"护栏必须配"）：
 *   ①workspace 动态传参（不写死项目；接入控制=宿主 MCP 注册配置）
 *   ②危险动作确认门（破坏类回传待确认摘要；批次授权范围内免确认）
 *   ③审计日志（时间/调用方/工具/参数摘要/目标 cwd/返回 ok/耗时，按 workspace 分组）
 * - 签名向后兼容纪律：工具只加不删、参数只增不改名；版本号入审计
 * - 变更窗口纪律：升级避开批次运行时段
 */
export {}; // 骨架占位
