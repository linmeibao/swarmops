# SwarmOps

[English](<README.md>) | 简体中文

![SwarmOps 横幅：守护之眼俯瞰发光的会话窗格阵列](<docs/assets/banner-hero-v3.png>)

**面向 DSH（DeepSeek Harness）多会话 Agent 流水线的治理层：** 总调度开执行窗，独立看守只读日志、不裁决验收，交接档让每一批的证据可回溯。

![六格分镜：授权→开窗→执行→看守→核验→验收](<docs/assets/batch-round-strip.png>)

*六格看懂一个批次：授权→开窗→执行→看守→核验→验收。 / The batch round in six panels: authorize → open window → execute → watch → verify → accept.*

![真机 DSH 界面：总调度会话开执行窗、冻结游标、投递任务单、派看守，并在不停流水线的前提下应答决策卡](<docs/assets/demo-real-s2.gif>)

*真机录屏，非仿制。三个真实会话同屏可见：**总调度**（主区域——解析工作区、开执行窗、冻结 `afterSeq=-1`、投递任务单、派看守）、**看守**（子代理下拉——只读执行日志并报 `RELAY_WAITING_INPUT`）、**worker**（子会话——挂在决策卡上，应答后才落盘）。侧边栏其他项目组已打码，画面 6 倍速播放。 / Recorded from the live DSH interface, not a mockup. Three real sessions are visible at once: the dispatcher (main pane), the watcher (the subagent dropdown — reads the execution log and reports `RELAY_WAITING_INPUT`), and the worker (the child session — parks on a decision card, then writes the chosen file once answered). Other project groups in the sidebar are blurred. Playback is sped up 6×.*

![一个批次的一轮漫画流程图：授权→调度→执行→看守→分态→核验→归档→下一批](<docs/assets/flow-comic-round.png>)

*一个批次的一轮全貌：看守只读，总调度核验，人做授权。 / One batch round end to end: the watcher reads, the chief verifies, the human authorizes.*

<details><summary>mermaid 源码（github.com 上可渲染）/ mermaid source</summary>

```mermaid
flowchart LR
  H[人类维护者<br>授权范围] --> D
  D[总调度<br>一批一窗] -->|sessionOpen 预演→确认| W[执行窗 worker]
  W -->|任务与证据| T[轮次终态<br>completed / aborted / error]
  S[独立看守<br>watch --relay 只读] --> T
  T --> R[定向回取<br>sessionTurnRange 冻结值+1 → turn_end_seq]
  R --> C{分态}
  C -->|读档待命| W2[等开工令]
  C -->|需决策| H2[人拍板]
  C -->|候选交付| V[交接档 + 文件核对<br>获准复核]
  V --> A[本机归档<br>不入库]
  A --> N[下一批]
```

</details>

**0.1.5 · 仅 GitHub 源码开发预览。** 第二次获准 `npm test`（含 tsc）为 **315 项 = 313 pass / 0 fail / 2 symlink EPERM skip，exit 0**，留存证据已独立核对；两项 skip 是环境不支持 symlink 创建（EPERM），不是通过。本预览中未取得运行证据的能力一律记 **not-run**。这不是全分支或真实宿主验收，也未部署。证据基线是 Windows 桌面 DSH；其他 OS/DSH 版本、冷安装与声明的最低 Node.js 版本均未验证，不构成支持承诺。尚无 npm/npx 分发可用承诺；公开和部署须另获授权。见[公共验证摘要](<docs/VALIDATION.md>)。

## 为什么需要它

Agent 集群的失败方式是可以预期的：执行窗跑偏、"completed" 被当成验收通过、证据只存在于聊天记录里。SwarmOps 把这些失败模式变成**显式可查的门**：

- **授权门** —— 写入前先预演；`confirm`/`--yes` 只是调用方参数，永远不等于人类批准。决策卡片可程序化应答，流水线不停：![卡片应答演示](<docs/assets/demo-card-answer.gif>)
- **冻结游标** —— 每次投递锚定轮次游标，日志回取可复现。
- **独立看守** —— 单独的只读代理报告终态，不给产物打分。
- **停机规则** —— 非终态、读取失败、未知投递一律停线，不做掩盖。
- **候选交付核对** —— 报告 + 交接档 + 独立文件核验齐全，一批才算收口。

它不是工作流 DSL，也不是 worker 运行时；每个工作单元就是一个普通 DSH 会话，产品本身就是这套纪律。

## 角色阵容 / The cast

![SwarmOps 角色阵容：维护者、工头机器人（核心）、worker 们与阿鸮看守](<docs/assets/roles-lineup.png>)

*维护者授权，工头跑批次，worker 在各自会话里干活，阿鸮看守只看不动手——翅膀绝不碰键盘。 / The maintainer authorizes, the dispatcher foreman runs the batch, workers execute, and the owl watcher only looks.*

## Quick start / 快速开始

![六步接入路径：构建→注册→状态→部署技能→初始化→首次看守](<docs/assets/quickstart-step-strip.png>)

*工头带你走完六步接入，最后一棒交给阿鸮看守。 / The foreman leads the six-step setup; the owl takes the final watch.*

从源码构建：

```bash
git clone https://github.com/linmeibao/swarmops.git && cd swarmops && npm install && npm run build
```

预览 MCP 注册条目；默认命令零写入：

```bash
swarmops register
```

读取已识别工作区的会话状态：

```bash
swarmops status --cwd <项目根>
```

为目标项目生成指引骨架：

```bash
swarmops init <项目根> --guide-to-root
```

三件套技能需手工复制；见 [QUICKSTART 第 4 步](<docs/QUICKSTART.md#4-deploy-the-three-skills-manually--手工部署三件套>)。

## A 30-second example / 30 秒小例子

对一个会话日志执行单次只读诊断：

```bash
swarmops watch --session-dir <dir> --session-id <id> --cwd <root> --after-seq -1 --once
```

**示意 / schematic：**

```text
RELAY_BEGIN
RESULT: waited=...s TURN_END kind=completed at=... seq=N
RELAY_END
```

<details><summary>▶ 观看动图演示 / See it move (CLI demo)</summary>

![CLI 看守演示](<docs/assets/demo-cli-watch.gif>)

*真实 `swarmops watch --once` 的输出节奏，数据为模拟。 / Real `swarmops watch --once` output rhythm, simulated data.*

</details>

## 当前执行入口

可执行合同是三件套：[batch-dispatch-dsh](<skills/batch-dispatch-dsh/SKILL.md>)（总调度）、[session-log-watch-dsh](<skills/session-log-watch-dsh/SKILL.md>)（看守）、[session-handoff](<skills/session-handoff/SKILL.md>)（交接）。各角色先加载对应技能。[PLAYBOOK](<docs/PLAYBOOK.md>) 只作原理参考，不替代技能执行合同；项目 PLAN 定义本批范围，不额外授予执行权。

## 现在有什么（v0.1.5，源码预览）

| 面 | 内容 |
| --- | --- |
| **10 个 MCP 工具** | `sessionOpen`、`sessionCreate`、`sessionSelectModel`、`sessionRename`、`sessionSetPermission`、`sessionPrompt`、`sessionAnswerQuestion`、`sessionList`、`sessionLastReply`、`sessionTurnRange`（另有默认隐藏的 `sessionWatch`） |
| **4 条 CLI 命令** | `init`、`status`、`watch`、`register` |
| **3 个 skill（源本）** | [batch-dispatch-dsh](<skills/batch-dispatch-dsh/SKILL.md>) · [session-log-watch-dsh](<skills/session-log-watch-dsh/SKILL.md>) · [session-handoff](<skills/session-handoff/SKILL.md>) |
| **文档** | [PLAYBOOK](<docs/PLAYBOOK.md>) 原理 · [投递合同](<docs/SESSION-PROMPT-DELIVERY.md>) · [验证摘要](<docs/VALIDATION.md>) · [安全说明](<SECURITY.md>) · [架构](<docs/ARCHITECTURE.md>) · [快速开始](<docs/QUICKSTART.md>) · [演示录屏](<docs/DEMO-RECORDING.md>) · [术语表](<docs/GLOSSARY.md>) · [FAQ](<docs/FAQ.md>) |

**运行状态：** 获准全量（含 `tsc`）为 **315 项 = 313 pass / 0 fail / 2 skip，exit 0**；两项 skip 是环境不支持 symlink 创建（EPERM），不是通过。本预览中未取得运行证据的能力一律记 **not-run**。注册安全候选已写入并经全量测试，但这不是全分支或真实宿主验收，也未部署：被准入的条件恢复成功后仍 exit 1，且绝不补关重开。更早的 283 项首跑（280 pass / 1 fail / 2 skip，exit 1）保留为历史证据；其超时根因从未查明，后续通过不宣称修复了它。证据基线是 Windows 桌面 DSH——冷安装、最低 Node 版本与其他平台**均未验证**。见[公共验证摘要](<docs/VALIDATION.md>)。

## 明确不做的 / 未实现

没有 npm/npx 分发、没有 `skill install` 命令、没有插件市场、没有 CI 流水线、没有稳定版保证。新窗运行在 DSH 完全控制下；**完全控制不是安全沙箱**——上下文独立不等于文件、进程、账户或权限隔离。`.agents/` 材料只留本机、不入仓库。

![分隔图：双排会话窗格由发光管线串联](<docs/assets/divider-grid.png>)

## 开始使用

源码构建路径见[快速开始](<docs/QUICKSTART.md>)（中英双语）；调度、看守与验收门如何衔接见[架构](<docs/ARCHITECTURE.md>)。术语见[术语表](<docs/GLOSSARY.md>)；常见问题见 [FAQ](<docs/FAQ.md>)。

贡献遵循 [CONTRIBUTING](<CONTRIBUTING.md>) 与[行为公约](<CODE_OF_CONDUCT.md>)；使用问题与已知限制见 [SUPPORT](<SUPPORT.md>)；变更记录见 [CHANGELOG](<CHANGELOG.md>)。

## 许可证

MIT —— 见 [LICENSE](<LICENSE>)，2026 linmeibao。
