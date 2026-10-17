# SwarmOps

> Operations & governance for your agent sessions — schedule, watch, verify, gatekeep multi-session agent pipelines.

**一句话**：给多会话 Agent 流水线装上治理层——调度者/执行单元/独立看守三权分立，授权门+停机门禁+收口双条件，全程证据可回溯。

## 状态：骨架期（skeleton）

孵化自 RpaPhaseTwo 项目（EN01→EN04 多会话流水线实战，2026-10-16~17），当前由孵化会话代管开发；
后续将为其建立独立 DSH 工作区。**本仓库目前只有骨架与规划注释，无实现代码。**

## Quickstart：新机器五步

> 前提：本机已安装 DSH（DeepSeek Harness）并能正常开项目会话。目标：装完包后，任何一台有 DSH 的新机器，其新会话即可按 `.agents/` 规程跑流水线，全程不依赖孵化项目遗产。
> **状态说明**：本节描述目标形态；`swarmops register` 与 `swarmops init` 由**阶段 3.5b 交付**，当前版本尚未提供，请勿据此操作尚未发布的命令。

1. **装 Node ≥ 20.19**（自带 npm），以 `node -v` 验证；
2. **装包**：`npm i -g swarmops`；
3. **注册到 DSH**：`swarmops register`——把 MCP server 写入 DSH 宿主配置（**3.5b 提供**，当前版本无此命令）；
4. **重启 DSH**，新会话里确认 MCP 七工具可见；
5. **项目接入并开跑**：项目根执行 `npx swarmops init`（生成 `.agents/` 骨架：批次计划 PLAN、方法论 PLAYBOOK、交接档模板），然后对该项目的新会话 Agent 说：

   > 按 .agents/PLAN.md 跑批次 1

   之后流水线自动走：开窗读档待命 → 开工 → 看守 → 收口复核 → 交接档落盘（方法论细则见 `docs/PLAYBOOK.md`）。

## 目录规划

```
src/
├── cli.ts               ← CLI：swarmops init / status / watch
├── index.ts             ← 库入口
├── mcp/server.ts        ← MCP server：七工具（session create/selectModel/rename/
│                          permission/prompt/list + watch）
├── core/                ← 平台无关协议：六态判定/冻结游标/收口双条件/门体系
└── adapters/dsh/        ← DSH 平台适配器：token 自愈/RPC 信封/会话编排/日志解析
skills/                  ← 规程三件套（调度规程/监控协议/交接归档；待接入）
templates/               ← 模板集：PLAN 批次计划 / AGENT_GUIDE 新会话指引 / HANDOFF 交接档
docs/                    ← PLAYBOOK 方法论主文档 + DEVPLAN / DESIGN-DECISIONS；V0.1 概念文档在孵化项目 docs-dev/
```

## 路线（详见 docs/DEVPLAN.md）

MVP（MCP 七工具 + CLI，TypeScript）→ 孵化项目 EN05 批次全程验收 → 开源发布（GitHub + npm）。

## 定位（与现有编排工具的差异）

赛道的"管道"层（怎么派活）已拥挤（dsh-crew、pi-subagents、maestro 等）；
SwarmOps 做"**治理**"层：授权回路、停机门禁、验收矩阵、证据可回溯——有一手实战证据支撑。
