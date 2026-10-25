# SwarmOps FAQ / 常见问题

> Answers reflect the documented v0.2.0 (candidate) source-preview scope; they are not installation or runtime support promises. / 回答以 v0.2.0（候选）文档化源码预览范围为准，不构成安装或运行支持承诺。
>
> **The first-run answers below describe a candidate that has not been executed end to end.** / **下面关于首次体验的回答描述的是尚未端到端执行过的候选**：已实现并有定向测试，**没有真实 LLM 闭环**，也**没有在真实宿主里点到过 `/swarmops`**。

## English

### Is there a one-sentence first experience?

Yes, as a specified contract: say "run a SwarmOps demo batch…" in a workspace you can write to. It does a read-only preflight, states everything once, opens one worker window, dispatches one independent watcher, then reads the artifact back from disk. `/swarmops check` and `/swarmops guide` are the same flow behind a command and create nothing.

Two honest limits: the end-to-end loop **has never been run**, and the command has **never been exercised in a real host** — with the current tree's `dist/` it registers in degraded form and returns an explanation. Do not read this as "verified working".

### Will it open windows without asking?

No. The first run does a read-only preflight and then states, **once**, everything that will happen: 1 worker window, 1 independent watcher, the exact files that will be written, the model route and possible cost, and the fact that the worker runs with full control. **If a prerequisite is missing, or a fact cannot be verified, it does not open a window** — it names the gap instead.

### Why does it say "not run" instead of "passed"?

Because the states are kept separate on purpose: *visible* / *static check passed* / *missing prerequisite* / *unverifiable* / *not run* / *last real demo passed*. A loop that has never been executed is never displayed as verified. `completed` is a turn ending, not acceptance; `accepted` only means the delivery was admitted upstream; a watcher reports, it does not judge.

### Do I need DSH to use SwarmOps?

Yes, for its intended session orchestration. SwarmOps coordinates DSH sessions and uses the host's local session/workspace interfaces; it is not a standalone worker runtime. The only evidence base is Windows desktop DSH. Other operating systems and DSH versions are not verified.

### How is this different from simply opening several windows?

Opening windows creates separate conversations, but does not by itself provide scope gates, a frozen round cursor, an independent read-only watcher, terminal-round retrieval, or candidate-delivery review. SwarmOps documents that coordination and evidence process. Separate conversations are not filesystem, process, account, or permission isolation, and full control is not a security sandbox.

### Is it on npm or in a plugin market?

No. Nothing is published and no market entry has been submitted, so there is no installable listing to point at. The intended primary path is a DSH plugin (one step: MCP server plus the three skills, no manual wiring); the path that works today is source plus manual wiring. There is no `npm install -g swarmops`, no `npx swarmops`, and no `skill install` command — do not assume any of them work. Clean-machine installation and the declared minimum Node.js version are not verified.

### Why do the docs mention commands I cannot run?

Because the compiled artifact in this checkout is older than the source. `doctor`, `launcher` and `firstrun` exist in `src/cli.ts` and not in `dist/cli.js`; `sessionFirstRunCheck` and `sessionDemoVerify` exist in `src/mcp/server.ts` and not in `dist/mcp/server.js`; `/swarmops` needs `dist/host/commands.js`, which is not built at all. A run from the current tree therefore behaves like the previous version plus a degraded command. Rebuilding is a separate, authorized step.

### What does it cost?

Whatever your own model route charges. Every worker and watcher turn is a real model call on your account. SwarmOps supplies no model, proxies none, and will not invent a cost figure.

### Do data or logs leave my machine?

This preview is designed around local DSH session interfaces and local audit/log paths; that is not a blanket guarantee that all data stays local. Audit entries and session/log content can contain sensitive prompts, paths, results, and metadata. Installing a plugin or a package **does** download code over the network, and the native dependency may fetch a prebuilt binary. Keep credentials out of task text, control local access and retention, and do not publish raw handoffs, audits, host configuration, or session dumps. See [SECURITY.md](<../SECURITY.md>).

### What should I check first when something goes wrong?

First identify whether the problem is in the target session or in the watcher/read path. Read the watcher's exact `RELAY_*` outcome and terminal sequence; a read error means "watch failed, target terminal state unknown," not worker failure. For a terminal round, retrieve the relay-locked sequence range with `sessionTurnRange`, not the latest-only `sessionLastReply`. For delivery uncertainty, inspect session state, the frozen cursor, logs, and existing artifacts before any retry; do not blindly resend. See the [delivery contract](<SESSION-PROMPT-DELIVERY.md>) and [PLAYBOOK](<PLAYBOOK.md>).

### The three skills look like mine, not the plugin's. Is the plugin broken?

Probably not. A user copy in `%USERPROFILE%\.agents\skills\` sits at rank 500 and outranks a bundled copy at rank 600 — your copy wins by design, and this repository never overwrites it. Seeing three skills in a list therefore proves nothing about the plugin; the reliable check is the provider's own `readable N/3` line on stderr, which reports the real per-file locator.

### Does a green test run mean the host setup is accepted?

No. The current recorded full run (2026-10-25, this candidate) was **405 tests = 403 pass / 0 fail / 2 symlink EPERM skips, exit 0**, including TypeScript compilation; it is not all-branch, cold-install, or real-host acceptance. The earlier 2026-10-24 run recorded 315 = 313 pass before this candidate's tests existed, and the original 283-test run (280 pass / 1 fail / 2 skips, exit 1) remains historical with an unknown timeout root cause. See [VALIDATION](<VALIDATION.md>).

### Is `register --write` safe to run automatically?

Treat registration as experimental. Prefer the `swarmops register` preview and manual review. `--write`/`--force` require explicit authorization and are not a general YAML transaction or lock. A permitted conditional recovery can still exit 1; do not reopen or retry-close, and inspect the actual file and backup after a failure. See [SECURITY.md](<../SECURITY.md#experimental-host-registration--实验性宿主注册>).

### What survives uninstalling?

Removing the plugin removes the bundled skills and the MCP registration. It does not delete your session logs, your `.agents/` material, the demo directories a run created, or any skill copy you made yourself.

## 简体中文

### 有没有"一句话"的首次体验？

有，作为**写定的合同**：在你有写权限的工作区里说"用 SwarmOps 跑一个演示批次……"。它先做只读前置检查，把要发生的事一次说清，然后开一个执行窗、派一个独立看守，再从磁盘回读产物。`/swarmops check` 与 `/swarmops guide` 是同一流程的命令形态，不创建任何东西。

两条必须一起说的局限：端到端闭环**从未跑过**，命令**从未在真实宿主里被点到过** —— 用当前源码树的 `dist/` 跑，它只会以降级形态注册并返回说明。别读成"已验证可用"。

### 它会不问就开窗吗？

不会。首次运行先做只读前置检查，然后把要发生的事**一次**说清：开 1 个执行窗、派 1 个独立看守、会写哪两个文件、用哪条模型路由及可能费用、以及执行窗跑在完全控制下。**缺前置、或有事实无法核实，就不开窗**，只点名缺口。

### 为什么写"未跑过"而不是"通过"？

因为状态是刻意分开的：*可见* / *静态检查通过* / *缺前置* / *无法核实* / *未跑过* / *最近一次真实演示通过*。从没跑过的闭环，绝不显示成已验证。`completed` 只是轮次结束，不是验收；`accepted` 只表示上游受理；看守只报不判。

### 使用 SwarmOps 必须有 DSH 吗？

按其预期用途，是的。SwarmOps 协调 DSH 会话并使用宿主的本机会话/工作区接口；它不是独立 worker 运行时。当前唯一证据基线是 Windows 桌面 DSH，其他操作系统和 DSH 版本尚未验证。

### 它和直接开几个窗口有什么区别？

直接开窗只得到多个对话上下文，不会自动提供范围授权门、冻结轮次游标、独立只读看守、终态轮定向回取或候选交付复核。SwarmOps 文档化的是这套协调与证据流程。对话分开不等于文件、进程、账户或权限隔离；完全控制也不是安全沙箱。

### 在 npm 上吗？在插件市场里吗？

都不在。没有发布、没有投稿，所以没有可指的安装入口。设计上的主路径是 DSH 插件（一步装好 MCP server 与三件套，不需要手工接线）；今天能走通的是源码 + 手工接线。没有 `npm install -g swarmops`，没有 `npx swarmops`，也没有 `skill install` 命令 —— 一个都别假设能用。干净机器安装与声明的最低 Node.js 版本均未验证。

### 文档里提到的命令我跑不了，为什么？

先跑 `swarmops doctor` 看它报什么。**当前检出的 `dist/` 与 `src/` 是同步的**（2026-10-25 构建）：`doctor`、`launcher`、`firstrun` 都已编译进 `dist/cli.js`，`sessionFirstRunCheck` 与 `sessionDemoVerify` 都在 `dist/mcp/server.js` 里，`dist/host/commands.js` 也存在，`/swarmops` 有实现。

如果你拿到的是**更早的检出**，那可能是旧 `dist/` —— 那种情况下这些命令确实不存在，需要从源码重新构建（属单独授权动作）。判断办法：`swarmops --help` 是否列出这 7 条命令。

### 要花多少钱？

你自己的模型路由收多少就是多少。每个 worker、看守的轮次都是你账上的真实模型调用。SwarmOps 不提供模型、不代理模型，也不编造费用数字。

### 数据或日志会离开本机吗？

本预览围绕 DSH 本地会话接口和本地审计/日志路径设计，但这不是"所有数据绝不离开本机"的全面保证。审计记录、会话或日志可能包含敏感正文、路径、结果和元数据。装插件或装包**会**联网下载代码，原生依赖还可能拉取预编译二进制。不要把凭据放进任务正文；自行管理本机访问与保留期；不要公开原始交接、审计、宿主配置或会话转储。见[安全说明](<../SECURITY.md>)。

### 出错时应该先看哪里？

先区分问题发生在目标会话，还是看守/读取链路。查看看守输出的原始 `RELAY_*` 结果和终态序号；读取错误应报告"看守失败、目标会话终态未知"，不能当作 worker 失败。若已有终态，使用 `sessionTurnRange` 定向回取 relay 锁定轮，不用只取最新轮的 `sessionLastReply` 替代。若投递结果不确定，先核对会话状态、冻结游标、日志和现有产物，再决定后续；不得盲目重投。见[投递合同](<SESSION-PROMPT-DELIVERY.md>)与[PLAYBOOK](<PLAYBOOK.md>)。

### 三件套看着像我自己那份，是插件坏了吗？

大概率没坏。`%USERPROFILE%\.agents\skills\` 里的副本是 rank 500，插件随包的是 rank 600 —— 你那份按设计赢，本仓库不会覆盖它。所以"列表里看到三件套"证明不了插件生效；可靠的判据是 provider 自己在 stderr 打的 `readable N/3` 逐份 locator。

### 测试全绿就代表宿主接入验收通过吗？

不代表。当前留档的全量（2026-10-25，本候选）为 **405 项 = 403 pass / 0 fail / 2 symlink EPERM skip，exit 0**，含 TypeScript 编译；它不是全分支、冷安装或真实宿主验收。更早的 2026-10-24 那次在本候选测试加入前记的是 315 = 313 pass；原 283 项全量（280 pass / 1 fail / 2 skip，exit 1）仍是历史事实，超时根因未知。见[验证摘要](<VALIDATION.md>)。

### `register --write` 可以自动执行吗？

应按实验性注册处理。优先运行 `swarmops register` 预览并人工检查。`--write`/`--force` 需要明确授权，且不是通用 YAML 事务或锁。即使满足有限条件执行恢复，退出码仍可能为 1；失败后检查真实文件与备份，不补关重开。见[安全说明](<../SECURITY.md#experimental-host-registration--实验性宿主注册>)。

### 卸载之后什么会留下？

卸插件会移除随包技能与 MCP 注册；不会删你的会话日志、`.agents/` 材料、演示运行创建的目录，也不会删你自己做的技能副本。

## Related docs / 相关文档

[README](<../README.md>) · [快速开始](<QUICKSTART.md>) · [架构](<ARCHITECTURE.md>) · [术语表](<GLOSSARY.md>) · [验证摘要](<VALIDATION.md>) · [安全说明](<../SECURITY.md>)
