# SwarmOps FAQ / 常见问题

> Answers reflect the documented v0.1.0 (candidate) source-preview scope; they are not installation or runtime support promises. / 回答以 v0.1.0（候选）文档化源码预览范围为准，不构成安装或运行支持承诺。
>
> **The standard first-run demo has not passed its four-level end-to-end verification.** / **标准首次体验尚未通过四级端到端核验。** Limited real-host records exist for a micro-task, `check`/`guide`/empty-argument entries, direct-MCP cases, and a medium single-window write; these do not prove the full GUI slash chain or standard demo.

## English

### Is there a one-sentence first experience?

The documented demo request describes a read-only preflight, one worker window, one independent watcher, and artifact readback. `/swarmops check` and `/swarmops guide` are separate read-only command paths; they create nothing and do not run the demo.

Two limits: the standard demo has **not passed the four-level independent verification**, and the full GUI slash handoff→worker→watcher→readback chain remains unverified. `check`, `guide` and empty-argument command paths have real-host records; separate direct-MCP runs do not count as GUI command execution. Do not read these partial results as a verified standard demo.

### Will it open windows without asking?

No. The first run does a read-only preflight and then states, **once**, everything that will happen: 1 worker window, 1 independent watcher, the exact files that will be written, the model route and possible cost, and the fact that the worker runs with full control. **If a prerequisite is missing, or a fact cannot be verified, it does not open a window** — it names the gap instead.

### Why does it say "not run" instead of "passed"?

Because the states are kept separate on purpose: *visible* / *static check passed* / *missing prerequisite* / *unverifiable* / *not run* / *last real demo passed*. The standard first-run demo has not passed its four-level verification; partial real-host exercises are not shown as that demo passing. `completed` is a turn ending, not acceptance; `accepted` only means the delivery was admitted upstream; a watcher reports, it does not judge.

### Do I need DSH to use SwarmOps?

Yes, for its intended session orchestration. SwarmOps coordinates DSH sessions and uses the host's local session/workspace interfaces; it is not a standalone worker runtime. The only evidence base is Windows desktop DSH. Other operating systems and DSH versions are not verified.

### How is this different from simply opening several windows?

Opening windows creates separate conversations, but does not by itself provide scope gates, a frozen round cursor, an independent read-only watcher, terminal-round retrieval, or candidate-delivery review. SwarmOps documents that coordination and evidence process. Separate conversations are not filesystem, process, account, or permission isolation, and full control is not a security sandbox.

### Is it on npm or in a plugin market?

No. Nothing is published and no market entry has been submitted, so there is no installable listing to point at. The intended primary path is a DSH plugin (one step: MCP server plus the three skills, no manual wiring); the path that works today is source plus manual wiring. There is no `npm install -g swarmops`, no `npx swarmops`, and no `skill install` command — do not assume any of them work. Clean-machine installation and the declared minimum Node.js version are not verified.

### Why do the docs mention commands I cannot run?

A compiled artifact can differ from source, so check which checkout and revision supplied the running package before diagnosing missing commands. The current candidate has been compiled and the host process reloaded, but this does not prove a clean install or GUI end-to-end acceptance. Rebuilding remains a separate authorized step; see [VALIDATION](<VALIDATION.md>) for the evidence layers.

### What does it cost?

Whatever your own model route charges. Every worker and watcher turn is a real model call on your account. SwarmOps supplies no model, proxies none, and will not invent a cost figure.

### Do data or logs leave my machine?

This preview is designed around local DSH session interfaces and local audit/log paths; that is not a blanket guarantee that all data stays local. Audit entries and session/log content can contain sensitive prompts, paths, results, and metadata. Installing a plugin or a package **does** download code over the network, and the native dependency may fetch a prebuilt binary. Keep credentials out of task text, control local access and retention, and do not publish raw handoffs, audits, host configuration, or session dumps. See [SECURITY.md](<../SECURITY.md>).

### What should I check first when something goes wrong?

First identify whether the problem is in the target session or in the watcher/read path. Read the watcher's exact `RELAY_*` outcome and terminal sequence; a read error means "watch failed, target terminal state unknown," not worker failure. For a terminal round, retrieve the relay-locked sequence range with `sessionTurnRange`, not the latest-only `sessionLastReply`. For delivery uncertainty, inspect session state, the frozen cursor, logs, and existing artifacts before any retry; do not blindly resend. See the [delivery contract](<SESSION-PROMPT-DELIVERY.md>) and [PLAYBOOK](<PLAYBOOK.md>).

### The three skills look like mine, not the plugin's. Is the plugin broken?

Probably not. A user copy in `%USERPROFILE%\.agents\skills\` sits at rank 500 and outranks a bundled copy at rank 600 — your copy wins by design, and this repository never overwrites it. Seeing three skills in a list therefore proves nothing about the plugin; the reliable check is the provider's own `readable N/3` line on stderr, which reports the real per-file locator.

### Does a green test run mean the host setup is accepted?

No. The 2026-10-31 full `npm test` (including TypeScript compilation) was **456 tests = 452 pass / 2 fail / 2 skip, exit 1**. After correcting stale assertions, only the associated tests were rerun: **30/30 pass, exit 0**; that is not a new full run and must not be added to 456. The two skips were terminal-file symlink cases blocked by `EPERM`; see [VALIDATION](<VALIDATION.md>) for historic failures and limits.

### Is `register --write` safe to run automatically?

Treat registration as experimental. Prefer the `swarmops register` preview and manual review. `--write`/`--force` require explicit authorization and are not a general YAML transaction or lock. A permitted conditional recovery can still exit 1; do not reopen or retry-close, and inspect the actual file and backup after a failure. See [SECURITY.md](<../SECURITY.md#experimental-host-registration--实验性宿主注册>).

### What survives uninstalling?

Removing the plugin removes the bundled skills and the MCP registration. It does not delete your session logs, your `.agents/` material, the demo directories a run created, or any skill copy you made yourself.

## 简体中文

### 有没有"一句话"的首次体验？

文档定义了演示请求：先做只读前置检查，再说明将开一个执行窗、派一个独立看守并回读产物。`/swarmops check` 与 `/swarmops guide` 是独立的只读命令入口，不创建内容，也不运行演示。

两条局限：标准演示尚未通过**四级独立核验**；GUI slash 的 handoff→开窗→看守→回读完整链仍未验证。微任务、`check`/`guide`/空参数入口有真机记录；另有直接 MCP 案例，但不算 GUI 命令执行。较早一次中任务被前置门阻断；之后另有 medium 单窗写入回读记录、无 watcher，不是前述任务的续跑或闭环。不要把这些局部记录读成标准演示已验证。

### 它会不问就开窗吗？

不会。首次运行先做只读前置检查，然后把要发生的事**一次**说清：开 1 个执行窗、派 1 个独立看守、会写哪两个文件、用哪条模型路由及可能费用、以及执行窗跑在完全控制下。**缺前置、或有事实无法核实，就不开窗**，只点名缺口。

### 为什么写"未跑过"而不是"通过"？

因为状态是刻意分开的：*可见* / *静态检查通过* / *缺前置* / *无法核实* / *未跑过* / *最近一次真实演示通过*。标准首次体验尚未通过四级核验；局部真机记录不显示成标准演示已通过。`completed` 只是轮次结束，不是验收；`accepted` 只表示上游受理；看守只报不判。

### 使用 SwarmOps 必须有 DSH 吗？

按其预期用途，是的。SwarmOps 协调 DSH 会话并使用宿主的本机会话/工作区接口；它不是独立 worker 运行时。当前唯一证据基线是 Windows 桌面 DSH，其他操作系统和 DSH 版本尚未验证。

### 它和直接开几个窗口有什么区别？

直接开窗只得到多个对话上下文，不会自动提供范围授权门、冻结轮次游标、独立只读看守、终态轮定向回取或候选交付复核。SwarmOps 文档化的是这套协调与证据流程。对话分开不等于文件、进程、账户或权限隔离；完全控制也不是安全沙箱。

### 在 npm 上吗？在插件市场里吗？

都不在。没有发布、没有投稿，所以没有可指的安装入口。设计上的主路径是 DSH 插件（一步装好 MCP server 与三件套，不需要手工接线）；今天能走通的是源码 + 手工接线。没有 `npm install -g swarmops`，没有 `npx swarmops`，也没有 `skill install` 命令 —— 一个都别假设能用。干净机器安装与声明的最低 Node.js 版本均未验证。

### 文档里提到的命令我跑不了，为什么？

先确认运行中的插件来自哪个检出与修订，再核 CLI 帮助、MCP 工具和宿主命令入口。当前候选已编译并受控重载，但这不证明干净安装或 GUI slash 完整链通过。

如果拿到的是**更早的检出**，可能存在旧 `dist/`；从源码重新构建属于单独授权动作。不要用当前候选的编译记录替代目标安装的核对。

### 要花多少钱？

你自己的模型路由收多少就是多少。每个 worker、看守的轮次都是你账上的真实模型调用。SwarmOps 不提供模型、不代理模型，也不编造费用数字。

### 数据或日志会离开本机吗？

本预览围绕 DSH 本地会话接口和本地审计/日志路径设计，但这不是"所有数据绝不离开本机"的全面保证。审计记录、会话或日志可能包含敏感正文、路径、结果和元数据。装插件或装包**会**联网下载代码，原生依赖还可能拉取预编译二进制。不要把凭据放进任务正文；自行管理本机访问与保留期；不要公开原始交接、审计、宿主配置或会话转储。见[安全说明](<../SECURITY.md>)。

### 出错时应该先看哪里？

先区分问题发生在目标会话，还是看守/读取链路。查看看守输出的原始 `RELAY_*` 结果和终态序号；读取错误应报告"看守失败、目标会话终态未知"，不能当作 worker 失败。若已有终态，使用 `sessionTurnRange` 定向回取 relay 锁定轮，不用只取最新轮的 `sessionLastReply` 替代。若投递结果不确定，先核对会话状态、冻结游标、日志和现有产物，再决定后续；不得盲目重投。见[投递合同](<SESSION-PROMPT-DELIVERY.md>)与[PLAYBOOK](<PLAYBOOK.md>)。

### 三件套看着像我自己那份，是插件坏了吗？

大概率没坏。`%USERPROFILE%\.agents\skills\` 里的副本是 rank 500，插件随包的是 rank 600 —— 你那份按设计赢，本仓库不会覆盖它。所以"列表里看到三件套"证明不了插件生效；可靠的判据是 provider 自己在 stderr 打的 `readable N/3` 逐份 locator。

### 测试全绿就代表宿主接入验收通过吗？

不代表。2026-10-31 全量 `npm test`（含 TypeScript 编译）为 **456 项 = 452 pass / 2 fail / 2 skip，exit 1**。修正旧断言后，只复测关联用例 **30/30 通过，exit 0**；不能把定向结果累加成新全量。2 项 skip 是末级文件 symlink 遇 `EPERM`；历史失败与超时边界仍按[验证摘要](<VALIDATION.md>)保留。

### `register --write` 可以自动执行吗？

应按实验性注册处理。优先运行 `swarmops register` 预览并人工检查。`--write`/`--force` 需要明确授权，且不是通用 YAML 事务或锁。即使满足有限条件执行恢复，退出码仍可能为 1；失败后检查真实文件与备份，不补关重开。见[安全说明](<../SECURITY.md#experimental-host-registration--实验性宿主注册>)。

### 卸载之后什么会留下？

卸插件会移除随包技能与 MCP 注册；不会删你的会话日志、`.agents/` 材料、演示运行创建的目录，也不会删你自己做的技能副本。

## Related docs / 相关文档

[README](<../README.md>) · [快速开始](<QUICKSTART.md>) · [架构](<ARCHITECTURE.md>) · [术语表](<GLOSSARY.md>) · [验证摘要](<VALIDATION.md>) · [安全说明](<../SECURITY.md>)
