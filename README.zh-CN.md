# SwarmOps

[English](<README.md>) | 简体中文

**面向 DSH（DeepSeek Harness）多会话的批次调度。** 总调度开一个执行窗，把任务单锚在冻结的轮次游标上投递进去；一个**独立的只读看守**报告那一轮的终态；总调度从磁盘回读产物，才算交付。看守只报，不裁决。

![漫画横幅：猫头鹰举着望远镜盯梢，三个 worker 机器人在桌前干活，人把卷轴交给戴橙色安全帽的工头机器人](<docs/assets/banner-hero-v3.opt.jpg>)

**状态：源码开发预览，v0.2.0 候选。未上 npm、未进任何插件市场、无 Release tag。**

确实获证的部分，只限本机：

- **Windows 桌面 DSH，2026-10-25 留存记录** —— `tsc` 加全量：**405 项 = 403 pass / 0 fail / 2 symlink-EPERM skip，exit 0**（45.25 秒）。两项 skip 是环境不支持创建符号链接，不是通过。更早的 2026-10-24 那次在候选测试加入前记的是 315 项 = 313 pass；以新的为准。
- **2026-10-25 宿主日志** —— 插件的 host 半侧能在宿主里加载，并走到 skill provider 注册。但那行日志来自**旧**代码路径，只证明调用发生了：不证明三份文件可读，也不证明 agent 选中的是哪一份。替换后的 `readable N/3` 逐份 locator 日志**尚未在真实宿主里出现过**。
- **只有定向测试** —— 首次体验流程、证据阶梯、恢复卡片。

**没有**获证、不能从上面读出来的：

- **端到端闭环只跑过唯一一次，在作者本机，记录于 2026-10-25** —— worker + 看守 + 主窗回读，即下面那段录屏。一次、一台机器，不等于可复现结果，更不等于跨机结果。
- 干净机器冷安装；包内声明的最低 Node.js 版本；任何其他 OS 或 DSH 版本。
- npm/registry 安装、市场上架、市场审核通过。

这里没有跨平台或稳定版承诺。保留的失败历史见[公共验证摘要](<docs/VALIDATION.md>)。

## 已经装好了？从这里开始

如果 SwarmOps 已经在你的 DSH 里 —— 插件装好了，或者 MCP server 加三件套已经手工接好 —— 那么**不需要 clone、不需要 build、不需要注册、不需要复制技能**。打开一个你有写权限的工作区，说一句话：

```text
用 SwarmOps 跑一个演示批次：在当前工作区创建一个新的演示目录，
让一个执行窗写入 Hello from SwarmOps，派独立看守跟踪，
结束后回到这里核验文件并给我打开结果的链接。
不要覆盖已有文件；开始前说明权限和会写入的位置。
```

英文同样有效：

```text
Run a SwarmOps demo batch in this workspace: create a new demo directory,
have one worker window write "Hello from SwarmOps", dispatch an independent
watcher to follow it, then come back here, verify the file and give me a link
to the result. Do not overwrite anything; state permissions and write targets first.
```

接下来会发生什么：

1. **只读前置检查。** 会话、工作区、模型路由、随包技能、演示会落在哪里、Git 会不会看到它。缺前置 —— 或者有事实无法核实 —— **就不开窗**，只告诉你缺哪一项。
2. **一次说明，不是逐问。** 会开 1 个执行窗、派 1 个独立看守、会写哪两个文件、用哪条模型路由以及它要花钱、执行窗跑在 DSH 完全控制下。之后不再每步一问。
3. **执行 + 独立看守**，然后主窗从磁盘回读产物。
4. **四级证据阶梯**：`accepted` → `completed` → 候选交付 → 核验通过。只有第四级才可以说"本次演示通过"。单有 `completed` 不算验收。

产物落点：

```text
<cwd>\.agents\demo\<runId>\hello.txt           内容固定为 "Hello from SwarmOps"
<cwd>\.agents\session\handoff-<日期>-SwarmOps-demo-<runId>.md
```

`runId` = `<yyyyMMdd-HHmmss>-<6位随机>`，由代码按本地时钟生成 —— 绝不用模型起的名字。目录已存在就换新 `runId`：不覆盖、不删除。这一轮不会 `init` 你的项目、不改既有 `AGENTS.md`、不往你的用户目录复制技能、不 stage Git、不改忽略规则。

**这套合同已经写定并有单元测试；闭环在作者本机跑通过唯一一次（2026-10-25，见下方录屏）。** 一次单机运行不等于"已验证可用"，也不等于跨机可用；本 README 不会把单次运行写成稳定性承诺。

`/swarmops check` 与 `/swarmops guide` 就是为这条首次体验流程实现的，有定向测试覆盖，但该命令**尚未在真实宿主里被点到**，且当前检出的 `dist/` 里没有编译产物 —— 所以从当前源码树跑起来时，命令会以降级形态注册并返回一段说明。上面那条自然语言路径才是写定的入口；斜杠命令请当候选看待。

## 还没装？两条路，顺序很重要

1. **插件（设计上的主路径 —— 目前不可用）。** 市场条目还没投稿、包也还没发布，所以今天没有可指过去的列表项。等它存在时，会一步装好 MCP server 与三件套技能，不需要手工接线。
2. **源码 + 手工接线（今天可用，属进阶）。** clone、构建、预览注册条目、手工复制三个技能目录。这是**现在**能走通的路，也是开发者路径，不是首次体验路径：[QUICKSTART](<docs/QUICKSTART.md>) 从零走完，[插件打包方案](<docs/PLUGIN-PACKAGING.md>) 讲清插件 bundle 到底做了什么。

没有 `npm install -g swarmops`，没有 `npx swarmops`，也没有 `skill install` 命令。一个都别假设能用。

## 一次真机运行，录下来了

![真机 DSH 录屏：总调度回读开窗结果、权限与冻结游标；看守子代理报告 RELAY_WAITING_INPUT；主窗弹出决策卡并在应答后核验](<docs/assets/demo-real-s2.gif>)

*真机 DSH 界面录制，非仿制 —— 200 帧、25 秒，6 倍速播放。*

- **总调度**（主区域）—— 解析工作区、开执行窗、回读四个值（`sessionId`、`cwd`、权限 `danger-full-access`、模型路由）、冻结 `afterSeq=-1`、投递任务单，然后派一个看守子代理跑 `swarmops watch --relay`。
- **看守**（子代理下拉）—— 只读执行窗的日志，报 `RELAY_WAITING_INPUT`（`seq=60`）。它报状态，不给产物打分。
- **执行窗 worker**（子会话，在侧边栏列出）—— 挂在决策卡上。主窗去问人，再把选中的答案回投；这时 worker 才落盘。
- **结果** —— 总调的核验表：卡片挂起 → 已应答 → `answered: true` → 文件存在且内容对，未选中的那条路径不存在。

这段片子有两条必须说清的局限：**录屏没有切到 worker 的主区域** —— worker 只以侧边栏会话和看守报告的形式出现，没有整屏镜头（保留记录见[演示录屏](<docs/DEMO-RECORDING.md>)）；**画面里也没有烧进角色标签**。带角色标签、结果帧可读的替换片，排在取得跨机证据之后。每一步的文字版都在上面，所以这里没有任何一步需要靠看动图才能理解。

## 怎么确认跑成了，怎么换成自己的任务

成功是四件事，不是一件：执行窗真的动了、看守报出终态并给出 `turn_end_seq`、冻结游标与该序号对齐、主窗从预期路径读回预期字节。`accepted` 只表示投递被受理；`completed` 只表示这一轮结束了；看守的报告不是裁决。

演示走通之后，换成你的任务 —— 保持一个窗、一个目录：

| 模板 | 范围 | 验收 |
| --- | --- | --- |
| 文档整理 | 指定目录下的 `*.md` | 三节齐、原句逐字保留、每个被改路径都在白名单内 |
| 代码只读审查 | 只读 `<目录>/`；只写一个报告文件 | 3–5 条结论，每条带路径与行号，源码文件 `mtime` 未变 |
| 有序小任务（串行） | 一个目录下三个指定文件 | 内容逐字匹配、`mtime` 递增、不出现第四个文件 |

`swarmops firstrun templates` 会把三个模板连同白名单与验收一起打印出来。第二次运行永远用新 `runId`、新目录；旧成果不动，前置检查与一次性说明照旧；多窗并行从来不是默认。

## 一个批次的全貌

![SwarmOps 批次流程图：人授权范围，总调度一批一窗，执行窗到达终态，只读看守报告 RELAY_* 终态行，总调度定向回取锁定区间，然后分态为读档待命、需人拍板、或候选交付加独立文件核对，最后本机归档进入下一批](<docs/assets/flow-batch-round.zh.png>)

*一个批次的一轮全貌。总调度是唯一的写入方；看守只报告，不给交付物打分；人掌握两端的授权。英文标注版：[flow-batch-round.en.png](<docs/assets/flow-batch-round.en.png>)。*

三个分支就是真正重要的三种结局 —— **读档待命**（还没有可交付的东西）、**需人拍板**、**候选交付**（再走交接档 + 独立文件核对）。

**一轮会在哪里停下来。** 轮次以 `aborted` 或 `error` 结束、或者还没有终态时，**不会**进入候选交付分支：原样上报并停在原地。看守读取失败意味着"终态未知"，不等于"worker 失败"；停看守不等于停 worker。同一轮在[架构](<docs/ARCHITECTURE.md>)里还给出了组件边界。

同一轮还有六格漫画版 —— 面向人的概括，不是连线图：[numbered zh](<docs/assets/batch-round-strip.numbered.zh.jpg>) · [numbered en](<docs/assets/batch-round-strip.numbered.en.jpg>)。

<details>
<summary>同一轮的文本版（github.com 上可渲染，图看不了时也能读）</summary>

```mermaid
flowchart LR
  H["人<br>授权范围"] --> D["总调度<br>一批一窗"]
  D -->|"sessionOpen：预演 → 确认 → 逐值回读<br>再冻结 afterSeq 并投递"| W["执行窗<br>DSH 完全控制，走你自己的模型路由"]
  D -->|"派发，只读"| S["独立看守<br>watch --relay"]
  W --> T["轮次终态<br>completed / aborted / error"]
  S -->|"RELAY_* 终态行"| T
  T --> R["定向回取<br>冻结值+1 → turn_end_seq"]
  R --> C{"分态"}
  C -->|"读档待命"| W2["等待指令"]
  C -->|"需人拍板"| H2["人来决定"]
  C -->|"候选交付"| V["交接档 + 独立文件核对"]
  V --> A["本机归档<br>不提交"]
  A --> N["下一批"]
```

</details>

图渲染不出来时，下面是纯文字等价版：

```text
人授权范围
  → 总调度开一个执行窗（预演、确认、逐值回读）
  → 冻结 afterSeq，投递任务单
  → 独立看守跑 watch --relay，只读
  → 轮次终态：completed | aborted | error
       completed  → 回取 [冻结值+1, turn_end_seq] → 候选交付 → 人工审阅
       aborted    → 如实报 aborted，不当作工具失败
       error      → 如实报错，不自动重试
       尚无终态   → 继续等；绝不报一个你还没拿到的结果
  → 看守读取失败 ≠ worker 失败：报"看守失败，终态未知"
  → 停看守不等于停 worker
```

*一个批次的一轮全貌：看守只读，总调度核验，人做授权。`aborted`、`error` 或尚无终态的轮次**不会**进入候选交付分支：原样上报并停在原地。上面的 mermaid 图是等价说明，这张漫画不新增任何步骤。*

## 排错、更新、卸载

- **工具不见了。** 先看宿主有没有真的把 MCP server 起起来；启动失败常常只有一行 warn，工具就静静地不存在了。见 [FAQ](<docs/FAQ.md>)。
- **技能看起来和本仓库不一样。** 你自己技能目录里的同名副本优先级更高，这是设计。你那份赢；本仓库不会覆盖它。
- **看守失败了。** 那表示终态未知，不表示 worker 失败。先看原始 `RELAY_*` 那一行再下结论。
- **投递是 `unknown`。** 先核对会话状态、冻结游标和现有产物。绝不盲目重投。
- **更新。** 你装的哪个版本就跑哪个版本；目前没有自动更新，也没有稳定版通道。
- **卸载。** 卸掉插件会移除随包技能与 MCP 注册。它**不会**删除你的会话日志、`.agents/` 材料、演示运行创建的目录，也不会删你自己做的技能副本。

## 权限、网络与费用

三层，经常被混为一谈：

- **本机控制。** SwarmOps 通过宿主的本地接口驱动 DSH 会话、读本地会话日志。新建的执行窗当前固定跑在 DSH 完全控制（`danger-full-access`）下。**完全控制不是沙箱** —— 对话分开不等于文件、进程、账户或权限隔离。请在你有把握被改动的可信工作区、用可信任务。
- **模型服务。** 每一次 worker、看守的轮次都是**你的**路由上的真实模型调用，记在**你的**账上。SwarmOps 不提供也不代理模型，也不编造费用数字。
- **安装 / 下载。** 装插件或装包会下载代码，原生依赖还可能下载预编译二进制。这需要网络。本机控制通道是本地的，不代表整个体验离线。

`confirm`、`dry_run`、`--yes` 都是调用方参数，不证明人类批准过什么。细节与报告边界见[安全说明](<SECURITY.md>)。

## 现在有什么（v0.2.0 候选，源码预览）

**MCP 工具** —— 编译产物 `dist/` 里**默认暴露 12 个**：`sessionCreate`、`sessionOpen`、`sessionSelectModel`、`sessionRename`、`sessionSetPermission`、`sessionPrompt`、`sessionAnswerQuestion`、`sessionList`、`sessionLastReply`、`sessionTurnRange`，以及两个只读的 `sessionFirstRunCheck`、`sessionDemoVerify`。**另有 2 个默认隐藏**，需设 `SWARMOPS_MCP_EXTRA_TOOLS` 才放出：`sessionWatch`（`--once` 单次巡检；持续看守走 CLI）与 `sessionDoctor`（只读环境诊断 —— CLI 的 `swarmops doctor` 覆盖同样内容，不必开这个环境变量）。

**CLI** —— **7 条命令，编译产物 `dist/` 里全部齐备**：`init`、`status`、`watch`、`register`、`doctor`、`launcher`、`firstrun`。`swarmops --help` 会列出它们及参数。

**技能**（源本）—— [batch-dispatch-dsh](<skills/batch-dispatch-dsh/SKILL.md>) · [session-log-watch-dsh](<skills/session-log-watch-dsh/SKILL.md>) · [session-handoff](<skills/session-handoff/SKILL.md>)；同样三份随包。

**文档** —— [快速开始](<docs/QUICKSTART.md>) · [FAQ](<docs/FAQ.md>) · [架构](<docs/ARCHITECTURE.md>) · [PLAYBOOK](<docs/PLAYBOOK.md>) · [投递合同](<docs/SESSION-PROMPT-DELIVERY.md>) · [术语表](<docs/GLOSSARY.md>) · [验证摘要](<docs/VALIDATION.md>) · [安全说明](<SECURITY.md>)。

`sessionWatch` 默认隐藏，只有 `SWARMOPS_MCP_EXTRA_TOOLS=sessionWatch` 才放出；看守角色走 CLI，不走那个工具。上面那些编译产物的数量才是从当前源码树跑起来时**实际会执行**的东西，`dist/` 比 `src/` 旧 —— 这个落差是待办，不是细节。

## 明确不做

不做工作流 DSL、不做 worker 运行时、不做调度常驻进程、不做仪表盘、不做 CI 流水线、不承诺跨平台、不保证稳定版。`.agents/` 材料只留本机、不入仓库。

## 参与贡献

贡献遵循 [CONTRIBUTING](<CONTRIBUTING.md>) 与[行为公约](<CODE_OF_CONDUCT.md>)；使用问题与已知限制见 [SUPPORT](<SUPPORT.md>)；变更记录见 [CHANGELOG](<CHANGELOG.md>)；安全报告边界见[安全说明](<SECURITY.md>)。

<details>
<summary>维护者备注：市场投稿与模拟演示</summary>

市场截图在仓库根的 `screenshots.json` 里声明 —— 那是仓库级投稿材料，**有意不随 npm 包分发** —— 让市场按固定顺序展示真实 UI，而不是从本 README 里随机抽图：总调度回读、看守报告 + 决策卡、核验表。三张都是上面那段录屏的裁切，会话 id、本机路径、模型路由已打码；列出本地工作区名的侧边栏整块被裁掉。图标候选：[`docs/assets/market/icon-180.png`](<docs/assets/market/icon-180.png>)。投稿动作本身没有做。

下面两段动图是**模拟**，不是真实 DSH 界面，绝不能当证据展示：

- [`demo-card-answer.gif`](<docs/assets/demo-card-answer.gif>) —— 手工搭的面板，演示决策卡被应答。
- [`demo-cli-watch.gif`](<docs/assets/demo-cli-watch.gif>) —— `swarmops watch --once` 的输出节奏，数据是编的。

</details>

## 许可证

MIT —— 见 [LICENSE](<LICENSE>)，2026 linmeibao。
