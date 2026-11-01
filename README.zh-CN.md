# 别再当 AI 的 Yes 工程师。

[English](<README.md>) | 简体中文

任务交出去，注意力拿回来。

你已经在用主对话＋子代理。多批次串起来时，却还可能需要自己催“继续”、搬消息、对齐成果；状态没更新，又要分辨执行受阻、看守断了，还是有决定在等你。这里的“Yes 工程师”指这些多余协调，不是取消必要的人类控制。

![漫画横幅：猫头鹰举着望远镜盯梢，三个 worker 机器人在桌前干活，人把卷轴交给戴橙色安全帽的工头机器人](<docs/assets/banner-hero-v3.opt.jpg>)

SwarmOps 为 **DSH 多会话组织批次调度**：主会话明确范围和依赖，执行窗干活，独立只读看守报状态，主会话回读对应轮次与成果。

**过程能追溯，随时能介入，完成有证据。**
在主对话提出调整，按宿主实际消息与停止边界生效，不是瞬时抢占或撤销已有动作；核验限明确检查范围，不替业务签字。

**完成的有证据，受阻的有原因，等你决定的单独列出。**
原因限已观察到的事实或错误，未知保留未知。减少多余协调是目标，不是已测效率、费用或成功率收益；聚焦易验的小任务继续用一个对话即可。

## 从这里开始

**v0.1.0 源码候选，尚未公开发布；未上 npm、Release 或插件市场。**

- **已经接好？** 不重复安装，先做[首次体验只读前置检查](<docs/QUICKSTART.zh-CN.md#1-first-run-path-a--首次体验路径-a>)。
- **从源码接入？** 按[构建与 MCP 接线步骤](<docs/QUICKSTART.zh-CN.md#3-path-c-build-from-source--路径-c从源码构建>)操作。现有 DSH bundle 已实现宿主技能 provider 与 MCP client 两处接线，也可手工接入。
- **使用其他 MCP 客户端？** 见 [stdio 连接字段](<docs/QUICKSTART.zh-CN.md#mcp-client>)。客户端是控制入口；当前调度对象仍是 **DSH 会话**，不是原生 OpenCode 会话。
- **想贡献？** 从[贡献指南](<CONTRIBUTING.md>)与[工作原理](<docs/PLAYBOOK.zh-CN.md>)开始。

**当前限制：** 开发候选，见[当前验证状态](<docs/VALIDATION.zh-CN.md>)。干净冷安装、声明的最低 Node.js、其他 OS/DSH 组合与固定 `runId` 首次体验仍未验证；不保证跨机、持续运行或即时介入。

## 更多文档

- [架构与流程](<docs/ARCHITECTURE.zh-CN.md>) · [工作原理](<docs/PLAYBOOK.zh-CN.md>)
- [插件接入说明](<docs/PLUGIN-PACKAGING.zh-CN.md>) · [任务投递合同](<docs/SESSION-PROMPT-DELIVERY.zh-CN.md>)
- [常见问题](<docs/FAQ.zh-CN.md>) · [术语表](<docs/GLOSSARY.zh-CN.md>)

## 一个批次的全貌

![SwarmOps 批次流程图：人授权范围，总调度一批一窗，执行窗到达终态，只读看守报告 RELAY_* 终态行，总调度定向回取锁定区间，然后分态为读档待命、需人拍板、或候选交付加独立文件核对，最后本机归档进入下一批](<docs/assets/flow-batch-round.zh.png>)

*总调度协调，执行窗在范围内写入，看守只报状态不打分，主会话核对成果。英文标注版：[flow-batch-round.en.png](<docs/assets/flow-batch-round.en.png>)。*
三个分支就是真正重要的三种结局 —— **读档待命**（还没有可交付的东西）、**需人拍板**、**候选交付**（再走交接档 + 独立文件核对）。

**一轮会在哪里停下来。** 轮次以 `aborted` 或 `error` 结束、或者还没有终态时，**不会**进入候选交付分支：原样上报并停在原地。看守读取失败意味着"终态未知"，不等于"worker 失败"；停看守不等于停 worker。同一轮在[架构](<docs/ARCHITECTURE.zh-CN.md>)里还给出了组件边界。

同一轮还有六格漫画版 —— 面向人的概括，不是连线图：[numbered zh](<docs/assets/batch-round-strip.numbered.zh.jpg>) · [numbered en](<docs/assets/batch-round-strip.numbered.en.jpg>)。

<details>
<summary>同一轮的文本版（github.com 上可渲染，图看不了时也能读）</summary>

```mermaid
flowchart LR
  H["人<br>授权范围"] --> D["总调度<br>一批一窗"]
  D -->|"sessionOpen：预演 → 确认 → 逐值回读<br>再冻结轮次边界并投递"| W["执行窗<br>DSH 完全控制，走你自己的模型路由"]
  D -->|"派发，只读"| S["独立看守<br>watch --relay"]
  W --> T["轮次终态<br>completed / aborted / error"]
  S -->|"RELAY_* 终态行"| T
  T --> R["定向回取<br>对应冻结轮次区间"]
  R --> C{"分态"}
  C -->|"读档待命"| W2["等待指令"]
  C -->|"需人拍板"| H2["人来决定"]
  C -->|"候选交付"| V["交接档 + 独立文件核对"]
  V --> A["本机归档<br>不提交"]
  A --> N["下一批"]
```

</details>

## 排错

工具不见了，先核宿主是否加载 MCP，不急着重装。用户同名技能副本优先于随包副本；看到技能不证明实际消费来源。看守读取失败表示执行窗终态未知，停看守不等于停执行窗。投递 `unknown` 时先核现场，不能盲目重投。见[快速开始](<docs/QUICKSTART.zh-CN.md>)、[FAQ](<docs/FAQ.zh-CN.md>)与[投递合同](<docs/SESSION-PROMPT-DELIVERY.zh-CN.md>)。

## 权限、网络与费用

- 新执行窗固定 DSH 完全控制（`danger-full-access`），**不是沙箱**。上下文分开不隔离共享文件、进程或账户；写入面须单写者或不重叠。
- worker 与看守都用**你的模型路由和账户**。额外会话、看守和复核增加 token 与协调成本，SwarmOps 不提供模型；下载和模型调用需要网络。
- 只在用户授权范围内推进，范围外的发布、删除、付费或扩权不是普通技术选择。`confirm`、`dry_run`、`--yes` 是调用方参数，不证明真实授权。见[安全说明](<SECURITY.md>)。

## 组件与下一步

- **MCP server：** DSH 开窗设置、投递、转答问题、列会话、定向回取正文及只读首次检查。持续观察走 CLI，不反复轮询 MCP。
- **CLI：** `init`、`status`、`watch`、`register`、`doctor`、`launcher`、`firstrun`。源码构建后用 `node dist/cli.js --help` 查看参数。
- **技能：** [总调度](<skills/batch-dispatch-dsh/SKILL.md>)、[看守](<skills/session-log-watch-dsh/SKILL.md>)、[交接](<skills/session-handoff/SKILL.md>)定义执行规程；[PLAYBOOK](<docs/PLAYBOOK.zh-CN.md>)解释原理。
- **参考：** [架构](<docs/ARCHITECTURE.zh-CN.md>)、[术语表](<docs/GLOSSARY.zh-CN.md>)、[验证记录](<docs/VALIDATION.zh-CN.md>)。

不另做工作流 DSL、worker 运行时、调度常驻进程、仪表盘或 CI 流水线。本机 `.agents/` 报告与原始会话日志不作为公开贡献材料。

## 参与贡献

贡献遵循 [CONTRIBUTING](<CONTRIBUTING.md>) 与[行为公约](<CODE_OF_CONDUCT.md>)；使用问题与已知限制见 [SUPPORT](<SUPPORT.md>)；变更记录见 [CHANGELOG](<CHANGELOG.md>)；安全报告边界见[安全说明](<SECURITY.md>)。

<details>
<summary>保留的媒体引用</summary>

[图标候选](<docs/assets/market/icon-180.png>)不表示市场上架或公开放行。
旧模拟动图已移除；新的演示素材待录制、审定后补充，不以旧模拟素材作为真实验收证据。

</details>

## 许可证

MIT —— 见 [LICENSE](<LICENSE>)，2026 linmeibao。
