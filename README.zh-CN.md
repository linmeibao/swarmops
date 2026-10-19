# SwarmOps

[English](README.md) | 简体中文

> 面向 DSH（DeepSeek Harness）上多会话 Agent 流水线的治理层：总调度、隔离执行窗、独立看守三权分立，附一条可回溯重放的证据链。

## 这是什么？

SwarmOps 是 DSH 平台上 Agent 集群的**治理层**。它不是把活派出去的编排框架，而是补上编排缺的那一块：授权回路、停机门禁、收口判定，以及可回溯重放的证据链。

你待在同一个**总调度**会话里。它为每个批次开一个隔离的**执行窗**并发开工令；一个**独立看守子代理**只读该会话日志，原样回报状态，不解读、不裁决。一批要收口，必须状态判定与交接档同时成立——人始终是最终授权点。

```text
一批次的一轮
你 = 总调度（主会话，只调度不执行）
W = 执行窗（每批一个，彼此隔离）
V = 看守子代理（只读日志，只报状态）

[1] 开窗          你: sessionCreate          -----> W: 读档待命
[2] 冻结尾游标    你: sessionWatch --once    -----> afterSeq = N
                   （必须早于开工令，否则证据窗
                    会被事后改写）
[3] 开工令        你: sessionPrompt          -----> W: 开始写代码
                   W: 日志事件               -----> V: watch --relay
                   V: 只报状态，不裁决
RUNNING | WAITING_START | IDLE_STALL | TURN_END
kind=completed | aborted | error；单棒 300s，
总墙钟 2400s，全程沿用同一 afterSeq = N
[4] 核验收口       you: sessionLastReply     -----> 末轮正文
                   当且仅当双条件同时成立才算收口：
                     [a] turn/end = completed   且
                     [b] 冻结游标 N 之后落下新交接档
[5] 交接档落盘归档 -> 本批收口 -> 开下一批
```

这样画的原因：看守只报状态、绝不做判断（自监自证禁令）；总调度只调度、绝不亲自执行；人是最终授权点。游标必须在开工令**之前**冻结，证据窗口才不会被事后改写；一轮要收口必须**两个**条件同时成立，`completed` 本身不算验收。

## 适用谁 / 在哪用？

- **你在 DSH 上跑多会话 Agent 流水线**——一个总调度会话驱动多个执行窗，"这批到底真完了吗"必须拿日志说话，而不是凭记忆。
- **你要的是授权、停机与收口**——谁授权了什么、日志实际说了什么、这一批何时才算真正做完。
- **它不做什么**——不是编排框架、不是工作流 DSL、不是 worker 运行时。它治理的是已经存在的会话；每个工作单元本身就是一个 DSH 会话。

## 60 秒快速开始

需要 Node.js >= 20.19 与一个 DSH 宿主；尚未发布 npm，从源码构建。

```bash
git clone https://github.com/linmeibao/swarmops.git && cd swarmops && npm install && npm run build && npm link
swarmops register --write        # 注册条目写入宿主配置，然后重启 DSH
cd <你的项目> && swarmops init --guide-to-root   # 生成 .agents/ 与 AGENTS.md
swarmops status --cwd <你的项目>                 # 看该工作区的会话
swarmops watch --once --session-dir <目录> --session-id <uuid> --cwd <你的项目>
```

开始工作前，先按下文[技能分发](#技能分发)手工部署当前三件套，再在项目中开会话并遵循 `skills/batch-dispatch-dsh/SKILL.md`。`swarmops init` 不会安装技能；`docs/PLAYBOOK.md` 是辅助方法论，不替代技能规程合同。

## 一批怎么跑

1. **开窗**——在目标 workspace `sessionCreate`（默认预演，`confirm: true` 才真建）。
2. **读档待命**——执行窗读完材料等开工令；`sessionSetPermission` 锁死它的权限。
3. **冻结尾游标**——总调度在发开工令**之前**跑 `sessionWatch --once`，本轮全程沿用该 `afterSeq`。
4. **开工令**——`sessionPrompt` 注入任务，执行窗开始写代码。
5. **看守**——独立看守子代理跑 `swarmops watch --relay`（单棒 300 s、总墙钟 2400 s）回报七态判定。
6. **终态证词**——`TURN_END kind=completed | aborted | error`，配 `sessionLastReply` 取末轮正文。
7. **复核收口**——总调度按收口双条件核验：`turn/end` 为 `completed` **且**冻结游标之后落下新交接档。
8. **归档再开**——交接档落 `.agents/session/`，本批收口，下一批开窗。

## 功能特性

- **十个 MCP 工具**——`sessionOpen`（一次把窗开到可用）、`sessionCreate`、`sessionSelectModel`、`sessionRename`、`sessionSetPermission`、`sessionPrompt`、`sessionAnswerQuestion`（程序化应答挂起的 `ask_user_question` 卡片，D40）、`sessionList`、`sessionLastReply`、`sessionTurnRange`。其中六个写类工具默认 `dry_run: true`，只有 `confirm: true` 才真正执行。
- **四条 CLI 命令**——`init`、`status`、`watch`、`register`，二进制名 `swarmops`。
- **七态看守协议**——`TURN_END kind=completed`、`TURN_END kind=aborted`、`TURN_END kind=error`、`RUNNING`、`WAITING_START`、`WAITING_INPUT`（D37：子会话弹卡片/等审批，停下来等外部输入——中间态但看守必须立即回报）、`IDLE_STALL`，外加看守自身读取失败时的 `READ_ERROR`。看守只回报状态，不做判断。
- **冻结游标证据窗**——发新一轮指令**之前**先用 `--once` 巡检冻结尾游标，本轮全程沿用该起点。悄悄前移游标等于篡改证据窗口。
- **收口双条件**——只有 `turn/end` 为 `completed` **且**冻结游标之后落下了本轮新交接档，才算一轮收口。`completed` 本身不等于批次验收通过。
- **有界看守与自动接力**——`swarmops watch --relay` 在独立看守子代理内循环：每棒 300 秒（上限 300），总墙钟 2400 秒（上限 2400），跨棒沿用同一 `afterSeq`。
- **deadline 分级**——≤280 秒短查 / ≤600 秒常规批次 / ≤900 秒长任务；`idle-stall` 必须小于 `deadline`。
- **随工具落地的项目骨架**——`swarmops init` 生成 `.agents/` 骨架（PLAN 计划、PLAYBOOK 方法论、交接档模板、审计目录），内容由包内模板填充；`--guide-to-root` 把 Agent 指引追加进项目根 `AGENTS.md`。
- **宿主注册**——`swarmops register` 输出 DSH MCP 注册条目；加 `--write` 直接写入宿主 `cordis.patch.yml`，写前自动备份、UTF-8 无 BOM、写后回读验证、失败自动还原。
- **审计日志**——每次工具调用（含 `dry_run`、拒绝、参数错误）落一条 JSONL，按 workspace 分组：时间、调用方、工具、脱敏后的参数摘要、目标 cwd、返回结果、耗时、版本号。
- **模型与上下文可见**——`sessionList` 透传 `modelSelection`（`lastUsed` = 上一轮实跑路由，`next` = 下一轮将用路由）、`tokenUsage`、`contextPressure`，调度者能直接看到会话是否接近上下文上限。

## 环境要求

- **Node.js ≥ 20.19**（包内声明 `"node": ">=20.19.0"`）。
- **DSH 宿主**——SwarmOps 是 DSH 生态工具。v1 只提供 DSH 适配器；MCP server 由 DSH 宿主以 stdio 方式拉起，CLI 读取的是 DSH 会话日志与宿主配置。
- **尚未发布到 npm——从源码安装。**

## 安装

SwarmOps 目前还没有发布到 npm，从源码构建：

```bash
git clone https://github.com/linmeibao/swarmops.git
cd swarmops
npm install
npm run build
npm link
```

`npm link` 之后全局可用 `swarmops` 命令。发布到 npm 后，这一步可替换为 `npm install -g swarmops`。

### 技能分发

当前工作流规程以仓库中的技能三件套为准：`skills/batch-dispatch-dsh`、`skills/session-log-watch-dsh`、`skills/session-handoff`。仓库 `skills/` 是唯一源本；请手工将这三个目录复制到用户级 `~/.agents/skills/`（Windows：`%USERPROFILE%\\.agents\\skills\\`）。用户级副本应与源本属于同一仓库版本/提交。复制后逐个比较 `SKILL.md` 的 SHA-256（PowerShell：`Get-FileHash <文件> -Algorithm SHA256`；macOS/Linux：`shasum -a 256 <文件>`）；哈希相同证明核对时文件一致。

限制：`package.json` 的 `files` 白名单不包含 `skills/`，所以 npm/源码包安装不会自动带上技能。`skill install` 子命令与通过 `dsh.bundle` 的 DSH 插件分发均为挂账项，尚未实现。不要假设 `swarmops init` 会安装技能。冷项目接入应先部署并阅读三件套；生成的 `.agents/` 骨架和根 `AGENTS.md` 指引不能替代它们。

构建与测试脚本：

```bash
npm run build   # tsc
npm test        # tsc && node --test "test/**/*.test.js"
```

## 用法

### CLI

```text
swarmops init [目录] [--guide-to-root]
swarmops status [--cwd <目录>]
swarmops watch [参数...]
swarmops register [--write] [--yes] [--force]
```

| 命令 | 作用 |
| --- | --- |
| `init` | 在项目内建 `.agents/` 骨架并填充包内模板。幂等——不覆盖已有文件。`--guide-to-root` 额外把 Agent 指引写入项目根 `AGENTS.md`（无则创建 / 已有则追加 `## SwarmOps Agent Guide` 独立二级节 / 同名节已存在则跳过）。 |
| `status` | 列出当前工作区的会话（`--cwd` 按工作目录过滤），含运行状态、权限预设、模型路由与标题。 |
| `watch` | 读取 DSH 会话日志并给出七态判定。`--once` 只巡检一次；不带 `--once` 则持续看守到 `--deadline`。 |
| `register` | 输出 DSH MCP 注册条目与粘贴指引。`--write` 写入宿主 `cordis.patch.yml`；`--force` 原地替换既有条目（加载新 server 仍需重启 DSH）。 |

`watch` 主要参数：

| 参数 | 含义 |
| --- | --- |
| `--session-dir <目录>` | 会话日志目录（必填）。 |
| `--session-id <uuid>` | 会话 UUID，与日志头比对（必填）。 |
| `--cwd <目录>` | 锁定的工作区 cwd，与日志头比对（必填）。 |
| `--after-seq <n>` | 轮次起点游标；`--once` 缺省 `-1`。 |
| `--once` | 立时巡检一次即返回，与 MCP `sessionWatch` 同形。 |
| `--deadline <s>` | 总墙钟上限秒，`(0, 900]`，默认 280。 |
| `--interval <s>` | 轮询间隔秒，`(0, 20]`，默认 20。 |
| `--idle-stall <s>` | 无新事件判定阈值，默认 240；`0` 关闭；须小于 `deadline`。 |
| `--seq-from <n>` / `--seq-to <n>` | 正文回查闭区间（仅 `--once` 形态），输出 `BODY_DUMP` 行加 `RESULT` 行。 |
| `--relay` | 在看守子代理内自动接力，跨棒沿用原游标。 |
| `--relay-slice <s>` | 单棒秒数，默认 300，上限 300。 |
| `--relay-total <s>` | relay 总墙钟，默认 2400，上限 2400。 |

退出码：`0` 成功或 `turn/end` 为 `completed`/`aborted`；`1` 运行错误或 relay 读取失败；`2` 用法错误；`3` relay 达到总墙钟或显式 idle-stall 而任务仍未到 `turn/end`——这不是收口，需上报调度者决策。

### MCP 工具

MCP server 经 stdio 默认暴露十个工具：

| 工具 | 用途 |
| --- | --- |
| `sessionOpen(cwd, title, provider, model, reasoningEffort)` | **一次把窗开到可用**：开窗 → 回读 → 改名 → 设模型 → 设权限（固定为完全控制，调用方不传权限）。任一步失败即停并回报 `completedSteps` / `failedStep`，绝不静默回滚。 |
| `sessionCreate(cwd)` | 在指定工作区新开一个会话（`workspaceId` 由 server 按 cwd 本地解析，调用方不传 UUID）。 |
| `sessionSelectModel(sessionId, provider, model, reasoningEffort)` | 为会话选择模型路由。 |
| `sessionRename(sessionId, title)` | 重命名会话（语义标题合同：`<项目>-<批次>-<主题>`）。 |
| `sessionSetPermission(sessionId, preset)` | 设置权限预设（`read-only`、`workspace-write`、`danger-full-access`）并回读核验。 |
| `sessionPrompt(sessionId, content, mode?)` | 向会话投递消息（`mode` 默认 `queue`）；返回里带 `sessionDir`，调用方无需再查一次。 |
| `sessionAnswerQuestion(sessionId, answers)` | 程序化应答子会话**挂起中**的 `ask_user_question` 卡片（D40）：经常驻 remote 事件流（`remote.mux` + `$events`）取挂起 `eventId`，POST `$events/result` 回传答案，harness 随即兑现 `tool/result` 并唤醒挂起的 worker turn。无确认门——在主窗口问过用户即确认门（严禁未问即投、严禁替用户选）。`answers` 每项 `{id, selected[]}`，label 须与挂起问题选项逐字一致。 |
| `sessionList(cwd?, sessionId?, running?, limit?)` | 列出会话（含权限投影、`modelSelection`、`tokenUsage`、`contextPressure`）。**实际使用请务必带过滤**——全量有数百条；`total` 给出过滤前总数。只读。 |
| `sessionLastReply(sessionId, cwd, sessionDir?)` | 回取**最后一轮**的 assistant 正文与完整 `turn/end` reason——`kind=error` 时含上游错误详情。只读。 |
| `sessionTurnRange(sessionId, cwd, seqFrom, seqTo, sessionDir?)` | 回取**指定 seq 闭区间**内的正文与区间内最后一个 `turn/end`——核验 relay 锁定的那个终态轮用它（该轮可能不是最新轮）。只读。 |

`sessionWatch`（一次性日志巡检）已实现但**默认不列出**：调度流水线用不到它，摆在列表里只会诱使模型在不该巡检的场景误调。需要时设 `SWARMOPS_MCP_EXTRA_TOOLS=sessionWatch` 放出。

六个写类工具（`sessionOpen`、`sessionCreate`、`sessionSelectModel`、`sessionRename`、`sessionSetPermission`、`sessionPrompt`）默认 `dry_run: true`，只返回将要发生什么的摘要；只有 `confirm: true` 才真正执行。`sessionAnswerQuestion` 无确认门（问用户即门，见上表），但每次调用都进审计。工作区一律由调用方传 `cwd` 定位，`workspaceId` 由 server 本地解析（缓存 → GUI 排序表桥接）——server 内不写死任何项目，也不接受调用方传 UUID。窗口权限同样不传：server 固定设为 DSH 完全控制（`danger-full-access`，常量默认）。

## 配置

SwarmOps 通过环境变量与宿主自身配置文件配置：

| 环境变量 | 作用 |
| --- | --- |
| `SWARMOPS_AUDIT_DIR` | 覆盖审计日志落盘位置（默认在平台 app-data 目录下，按 workspace 分组，按天轮转）。 |
| `SWARMOPS_SESSIONS_ROOT` | 覆盖 DSH 会话根目录，供 `sessionLastReply` / `sessionTurnRange` 自动定位会话日志。 |
| `SWARMOPS_MCP_EXTRA_TOOLS` | 额外放出默认不暴露的 MCP 工具（逗号分隔），如 `sessionWatch`。 |
| `SWARMOPS_TEMPLATES_DIR` | 覆盖 `init` 使用的模板目录（测试或自定义脚手架时用）。 |
| `SWARMOPS_HARNESS_LOG` | 覆盖用于发现 DSH web 端点的 harness 日志路径。 |

MCP 注册条目本身存放在 DSH 宿主的 `cordis.patch.yml`，由 `swarmops register --write` 维护。

## 文档

- [`docs/PLAYBOOK.md`](docs/PLAYBOOK.md)——方法论主文档：角色与三权分立、批次生命周期、七态协议、游标规则、收口双条件、看守接力、授权回路、交接。
- [`docs/DESIGN-DECISIONS.md`](docs/DESIGN-DECISIONS.md)——设计决策账本（D1–D40）：为什么是这个形态，以及被否掉的选项。
- [`docs/DEVPLAN.md`](docs/DEVPLAN.md)——开发计划与阶段记录。
- `templates/`——`init` 填充的三份模板：`PLAN.md.tmpl`、`AGENT_GUIDE.md.tmpl`、`HANDOFF.md.tmpl`。

## 状态与范围

当前版本 0.1.5。v1 只有 DSH 适配器，其他平台属后续工作。SwarmOps 尚未发布到 npm，没有 CI 流水线，也不挂任何徽章——本文档所述以源码为准。

## 许可证

MIT——见 [LICENSE](LICENSE)。
