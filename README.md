# SwarmOps

> Operations & governance for your agent sessions — schedule, watch, verify, gatekeep multi-session agent pipelines.

**一句话**：给多会话 Agent 流水线装上治理层——调度者/执行单元/独立看守三权分立，授权门+停机门禁+收口双条件，全程证据可回溯。

## 状态：骨架期（skeleton）

孵化自 RpaPhaseTwo 项目（EN01→EN04 多会话流水线实战，2026-10-16~17），当前由孵化会话代管开发；
后续将为其建立独立 DSH 工作区。**本仓库目前只有骨架与规划注释，无实现代码。**

## 目录规划

```
src/
├── cli.ts               ← CLI：swarmops init / status / watch
├── index.ts             ← 库入口
├── mcp/server.ts        ← MCP server：七工具（session create/selectModel/rename/
│                          permission/prompt/list + watch）
├── core/                ← 平台无关协议：六态判定/冻结游标/收口双条件/门体系
└── adapters/dsh/        ← DSH 平台适配器：token 自愈/RPC 信封/会话编排/日志解析
skills/                  ← 规程三件套（调度规程/监控协议/交接归档）
templates/               ← 计划骨架/任务书/交接档/冷启动词
docs/                    ← DEVPLAN 开发计划；V0.1 概念文档在孵化项目 docs-dev/
```

## 路线（详见 docs/DEVPLAN.md）

MVP（MCP 七工具 + CLI，TypeScript）→ 孵化项目 EN05 批次全程验收 → 开源发布（GitHub + npm）。

## 定位（与现有编排工具的差异）

赛道的"管道"层（怎么派活）已拥挤（dsh-crew、pi-subagents、maestro 等）；
SwarmOps 做"**治理**"层：授权回路、停机门禁、验收矩阵、证据可回溯——有一手实战证据支撑。
