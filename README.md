# SwarmOps

> Operations & governance for your agent sessions — schedule, watch, verify, gatekeep multi-session agent pipelines.

**一句话**：给多会话 Agent 流水线装上治理层——调度者/执行单元/独立看守三权分立，授权门+停机门禁+收口双条件，全程证据可回溯。

## 状态：骨架期（skeleton）

孵化自 RpaPhaseTwo 项目（EN01→EN04 多会话流水线实战，2026-10-16~17），当前由孵化会话代管开发；
后续将为其建立独立 DSH 工作区。**本仓库目前只有骨架与规划注释，无实现代码。**

## Quickstart：新机器四步

> 前提：本机已安装 DSH（DeepSeek Harness）并能正常开项目会话。目标：装完包后 `init` 一条命令，新会话零指令自动加载"脑"（项目根 AGENTS.md 的 SwarmOps Agent Guide 节），说"启动流水线"即可跑。
> **版本注记**：SwarmOps 尚未发布到 npm；发布前装法 = `git clone` + `build`（见第 2 步）。发布后 `npm i -g swarmops` 一行替代。

1. **装 Node ≥ 20.19**（自带 npm），以 `node -v` 验证；
2. **装包（发布前形态）**：
   `git clone <仓库地址> && cd swarmops && npm install && npm run build && npm link`
   （`npm link` 后全局可用 `swarmops` 命令；发布后可改为 `npm i -g swarmops`）；
3. **一条命令接入**：项目根执行 `swarmops init --guide-to-root`——生成 `.agents/` 骨架（批次计划 PLAN、方法论 PLAYBOOK、交接档模板），并把 AGENT_GUIDE 自动写入项目根 `AGENTS.md`（幂等：根无则创建、已有则追加独立二级节、已含同名节跳过不重复写）；新会话零指令自动加载"脑"。
   MCP 七工具注册：`swarmops register`——交互 TTY 下问答「检测到 DSH 配置（cordis.patch.yml），写入 SwarmOps 条目？(y/n)」，答 `y` 即写入 DSH 宿主配置（自动备份 + UTF-8 无 BOM + 写后回读验证中文，失败自动还原）；非交互场景走用户确认后 `swarmops register --write --yes`；
4. **重启 DSH 后开跑**：对该项目的新会话 Agent 说：

   > 启动流水线

   之后流水线自动走：开窗读档待命 → 开工 → 看守 → 收口复核 → 交接档落盘（方法论细则见 `docs/PLAYBOOK.md`）。

## 目录规划

```
src/
├── cli.ts               ← CLI：swarmops init（--guide-to-root）/ status / watch / register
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
