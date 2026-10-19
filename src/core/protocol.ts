/**
 * SwarmOps · 平台无关协议层（骨架占位，无实现）
 *
 * 职责规划（随实现逐步充实；方法论出处=孵化项目 docs-dev/多会话流水线操作系统-概念与架构-V0.1.md）：
 * - 七态判定：completed(轮结束)/aborted(中断)/RUNNING/WAITING_START/WAITING_INPUT(D37：弹卡片/等审批，中间态但看守必须立即回报)/IDLE_STALL/READ_ERROR
 *   固定句：completed=轮次结束而非批次验收；aborted=中断；
 *           RUNNING/WAITING_START/IDLE_STALL=预期兜底或待核查信号，不报脚本异常；READ_ERROR=脚本异常
 * - 收口双条件：turn/end + 本轮新交接，二者齐备才算收口；旧交接不算本轮收口
 * - 冻结游标：新执行轮发送前 --once 冻结旧尾游标；同轮接力沿用原起点不前移
 * - 停机门禁：前置必测不过即停，引擎/授权问题升级报告，禁止带病实施
 * - 读档待命：冷启动轮只读材料+回报确认（指纹复算+规程复述），等开工令
 * - 语义标题合同：会话名 = <项目>-<批次>-<主题>
 */
export {}; // 骨架占位
