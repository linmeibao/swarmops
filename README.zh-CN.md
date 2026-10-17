# SwarmOps

[English](README.md) | 简体中文

> 为你的 Agent 会话提供运维与治理——调度、看守、验证、把关多会话 Agent 流水线。

**一句话**：给多会话 Agent 流水线装上治理层——调度者 / 执行单元 / 独立看守三权分立，授权门 + 停机门禁 + 收口双条件，全程证据可回溯。

SwarmOps 是 DSH（DeepSeek Harness）平台上的多会话 Agent 流水线**治理层**。它不与那些"把活派出去"的编排框架竞争，而是补上它们缺的那一块：授权回路、停机门禁、收口判定与可回溯的证据链。

核心是分权。**调度者**拆批次、发开工令；每个批次跑在独立的**执行窗**（隔离会话）里；**独立看守**只读会话日志、原样回报边界，不解读、不决策；**人**是最终授权点。任何一方都不能替代另一方——既当看守又做决策就不再是第三方证词，既当调度又亲自执行就不再是控制点。

SwarmOps 管的是集群（swarm），每个工作单元是一个会话（session）。

## 功能特性

- **八个 MCP 工具**——`sessionCreate`、`sessionSelectModel`、`sessionRename`、`sessionSetPermission`、`sessionPrompt`、`sessionList`、`sessionLastReply`、`sessionWatch`。其中五个写类工具默认 `dry_run: true`，只有 `confirm: true` 才真正执行。
- **四条 CLI 命令**——`init`、`status`、`watch`、`register`，二进制名 `swarmops`。
- **六态看守协议**——`TURN_END kind=completed`、`TURN_END kind=aborted`、`TURN_END kind=error`、`RUNNING`、`WAITING_START`、`IDLE_STALL`，外加看守自身读取失败时的 `READ_ERROR`。看守只回报状态，不做判断。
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
- **DSH 宿主**——SwarmOps 是 DSH 生态工具。v1 只提供 DSH 适配器；MCP server 由 DSH 宿主以 stdio 方式拉起，CLI 读取的是 DSH 的会话日志与宿主配置。
- **尚未发布到 npm——从源码安装。**

## 安装

SwarmOps 目前还没有发布到 npm，从源码构建：

```bash
git clone <仓库地址>
cd swarmops
npm install
npm run build
npm link
```

`npm link` 之后全局可用 `swarmops` 命令。发布到 npm 后，这一步可替换为 `npm install -g swarmops`。

构建与测试脚本：

```bash
npm run build   # tsc
npm test        # tsc && node --test "test/**/*.test.js"
```

## 快速开始

新机器四步。目标：装完包后 `init` 一条命令，新会话零指令自动加载项目的"脑"。

1. **装 Node.js ≥ 20.19**（自带 npm），用 `node -v` 验证。

2. **装包（发布前形态）**：

   ```bash
   git clone <仓库地址>
   cd swarmops
   npm install
   npm run build
   npm link
   ```

3. **把 MCP server 注册进 DSH 宿主**：

   ```bash
   swarmops register            # 只输出条目，自己粘贴
   swarmops register --write    # 或直接写入（写前有确认）
   ```

   `--write` 会备份宿主文件、UTF-8 无 BOM 写入、写后回读验证，任一步失败自动还原原文件。条目落在宿主的 `cordis.patch.yml`，写完后需重启 DSH 让 patch 层重新加载。

4. **给项目接线并开跑**：

   ```bash
   cd <你的项目目录>
   swarmops init --guide-to-root
   ```

   这会建出 `.agents/`（PLAN 计划、PLAYBOOK 方法论、交接档目录、审计目录），并把 Agent 指引追加到项目根 `AGENTS.md`。`init` 是幂等的：已存在的文件一律不覆盖，同名指引节已存在则跳过不重复写。然后在新会话里对 Agent 说：

   > 启动流水线。

   之后流水线自动走：读档待命 → 开工令 → 执行 → 看守 → 收口复核 → 交接档落盘（方法论细则见 `docs/PLAYBOOK.md`）。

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
| `watch` | 读取 DSH 会话日志并给出六态判定。`--once` 只巡检一次；不带 `--once` 则持续看守到 `--deadline`。 |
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

MCP server 经 stdio 暴露八个工具：

| 工具 | 用途 |
| --- | --- |
| `sessionCreate(workspaceId)` | 在指定 workspace 新开一个会话。 |
| `sessionSelectModel(sessionId, provider, model, reasoningEffort)` | 为会话选择模型路由。 |
| `sessionRename(sessionId, title)` | 重命名会话（语义标题合同：`<项目>-<批次>-<主题>`）。 |
| `sessionSetPermission(sessionId, preset)` | 设置权限预设（`read-only`、`workspace-write`、`danger-full-access`）并回读核验。 |
| `sessionPrompt(sessionId, content, mode?)` | 向会话投递消息（`mode` 默认 `queue`）。 |
| `sessionList()` | 列出全部会话，含权限投影、`modelSelection`、`tokenUsage`、`contextPressure`。只读。 |
| `sessionLastReply(sessionId, cwd, sessionDir?)` | 回取会话最后一轮的 assistant 正文与完整 `turn/end` reason——`kind=error` 时含上游错误详情。只读。 |
| `sessionWatch(sessionDir, sessionId, cwd, afterSeq?, seqFrom?, seqTo?)` | 一次性日志巡检，返回六态判定；可选闭区间正文回查。 |

五个写类工具（`sessionCreate`、`sessionSelectModel`、`sessionRename`、`sessionSetPermission`、`sessionPrompt`）默认 `dry_run: true`，只返回将要发生什么的摘要；只有 `confirm: true` 才真正执行。`workspaceId` 一律由调用方传入——server 内不写死任何项目。

## 配置

SwarmOps 通过环境变量与宿主自身配置文件配置：

| 环境变量 | 作用 |
| --- | --- |
| `SWARMOPS_AUDIT_DIR` | 覆盖审计日志落盘位置（默认在平台 app-data 目录下，按 workspace 分组，按天轮转）。 |
| `SWARMOPS_SESSIONS_ROOT` | 覆盖 DSH 会话根目录，供 `sessionLastReply` 自动定位会话日志。 |
| `SWARMOPS_TEMPLATES_DIR` | 覆盖 `init` 使用的模板目录（测试或自定义脚手架时用）。 |
| `SWARMOPS_HARNESS_LOG` | 覆盖用于发现 DSH web 端点的 harness 日志路径。 |

MCP 注册条目本身存放在 DSH 宿主的 `cordis.patch.yml`，由 `swarmops register --write` 维护。

## 文档

- [`docs/PLAYBOOK.md`](docs/PLAYBOOK.md)——方法论主文档：角色与三权分立、批次生命周期、六态协议、游标规则、收口双条件、看守接力、授权回路、交接。
- [`docs/DESIGN-DECISIONS.md`](docs/DESIGN-DECISIONS.md)——设计决策账本（D1–D32）：为什么是这个形态，以及被否掉的选项。
- [`docs/DEVPLAN.md`](docs/DEVPLAN.md)——开发计划与阶段记录。
- `templates/`——`init` 填充的三份模板：`PLAN.md.tmpl`、`AGENT_GUIDE.md.tmpl`、`HANDOFF.md.tmpl`。

## 状态与范围

当前版本 0.1.5。v1 只有 DSH 适配器，其他平台属后续工作。SwarmOps 尚未发布到 npm，没有 CI 流水线，也不挂任何徽章——本文档所述以源码为准。

## 许可证

MIT——见 [LICENSE](LICENSE)。
