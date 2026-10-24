# SwarmOps FAQ / 常见问题

> Answers reflect the documented v0.1.5 source-preview scope; they are not installation or runtime support promises. / 回答以 v0.1.5 文档化源码预览范围为准，不构成安装或运行支持承诺。

## English

### Do I need DSH to use SwarmOps?

Yes, for its intended session orchestration. SwarmOps coordinates DSH sessions and uses the host's local session/workspace interfaces; it is not a standalone worker runtime. The current evidence base is Windows desktop DSH. Other operating systems and DSH versions are not verified.

### How is this different from simply opening several windows?

Opening windows creates separate conversations, but does not by itself provide scope gates, a frozen round cursor, an independent read-only watcher, terminal-round retrieval, or candidate-delivery review. SwarmOps documents that coordination and evidence process. Separate conversations are not filesystem, process, account, or permission isolation, and full control is not a security sandbox.

### Do data or logs leave my machine?

This preview is designed around local DSH session interfaces and local audit/log paths; this is not a blanket guarantee that all data stays local. Audit entries and session/log content can contain sensitive prompts, paths, results, and metadata. Keep credentials out of task text, control local access and retention, and do not publish raw handoffs, audits, host configuration, or session dumps. See [SECURITY.md](<../SECURITY.md>).

### Can I install it as an npm package?

No npm/npx distribution is available or promised, and there is no `skill install` command. The documented setup is a source-build path (`git clone`, `npm install`, `npm run build`, then optional `npm link` or direct `node dist/cli.js`). Clean-machine installation and the declared minimum Node.js version are not verified. See [QUICKSTART](<QUICKSTART.md>).

### What should I check first when something goes wrong?

First identify whether the problem is in the target session or in the watcher/read path. Read the watcher's exact `RELAY_*` outcome and terminal sequence; a read error means "watch failed, target terminal state unknown," not worker failure. For a terminal round, retrieve the relay-locked sequence range with `sessionTurnRange`, not the latest-only `sessionLastReply`. For delivery uncertainty, inspect session state, the frozen cursor, logs, and existing artifacts before any retry; do not blindly resend. See the [delivery contract](<SESSION-PROMPT-DELIVERY.md>) and [PLAYBOOK](<PLAYBOOK.md>).

### Does a green test run mean the host setup is accepted?

No. The recorded second full run was 313 pass / 0 fail / 2 symlink EPERM skips, exit 0, including TypeScript compilation; it is not all-branch, cold-install, or real-host acceptance. The original 283-test run (280 pass / 1 fail / 2 skips, exit 1) remains historical, and its timeout root cause is unknown. See [VALIDATION](<VALIDATION.md>).

### Is `register --write` safe to run automatically?

Treat registration as experimental. Prefer `swarmops register` preview and manual review. `--write`/`--force` require explicit authorization and are not a general YAML transaction or lock. A permitted conditional recovery can still exit 1; do not reopen or retry-close, and inspect the actual file and backup after a failure. See [SECURITY.md](<../SECURITY.md#experimental-host-registration--实验性宿主注册>).

## 简体中文

### 使用 SwarmOps 必须有 DSH 吗？

按其预期用途，是的。SwarmOps 协调 DSH 会话并使用宿主的本机会话/工作区接口；它不是独立 worker 运行时。当前证据基线是 Windows 桌面 DSH，其他操作系统和 DSH 版本尚未验证。

### 它和直接开几个窗口有什么区别？

直接开窗只得到多个对话上下文，不会自动提供范围授权门、冻结轮次游标、独立只读看守、终态轮定向回取或候选交付复核。SwarmOps 文档化的是这套协调与证据流程。对话分开不等于文件、进程、账户或权限隔离；完全控制也不是安全沙箱。

### 数据或日志会离开本机吗？

本预览围绕 DSH 本地会话接口和本地审计/日志路径设计，但这不是"所有数据绝不离开本机"的全面保证。审计记录、会话或日志可能包含敏感正文、路径、结果和元数据。不要把凭据放进任务正文；自行管理本机访问与保留期；不要公开原始交接、审计、宿主配置或会话转储。见[安全说明](<../SECURITY.md>)。

### 可以作为 npm 包安装吗？

目前没有 npm/npx 分发承诺，也没有 `skill install` 命令。文档描述的是源码构建路径（`git clone`、`npm install`、`npm run build`，之后可选 `npm link` 或直接运行 `node dist/cli.js`）。干净机器安装和声明的最低 Node.js 版本均未验证。见[快速开始](<QUICKSTART.md>)。

### 出错时应该先看哪里？

先区分问题发生在目标会话，还是看守/读取链路。查看看守输出的原始 `RELAY_*` 结果和终态序号；读取错误应报告"看守失败、目标会话终态未知"，不能当作 worker 失败。若已有终态，使用 `sessionTurnRange` 定向回取 relay 锁定轮，不用只取最新轮的 `sessionLastReply` 替代。若投递结果不确定，先核对会话状态、冻结游标、日志和现有产物，再决定后续；不得盲目重投。见[投递合同](<SESSION-PROMPT-DELIVERY.md>)与[PLAYBOOK](<PLAYBOOK.md>)。

### 测试全绿就代表宿主接入验收通过吗？

不代表。留档的第二次全量为 313 pass / 0 fail / 2 symlink EPERM skip，exit 0，含 TypeScript 编译；它不是全分支、冷安装或真实宿主验收。原 283 项全量（280 pass / 1 fail / 2 skip，exit 1）仍是历史事实，超时根因未知。见[验证摘要](<VALIDATION.md>)。

### `register --write` 可以自动执行吗？

应按实验性注册处理。优先运行 `swarmops register` 预览并人工检查。`--write`/`--force` 需要明确授权，且不是通用 YAML 事务或锁。即使满足有限条件执行恢复，退出码仍可能为 1；失败后检查真实文件与备份，不补关重开。见[安全说明](<../SECURITY.md#experimental-host-registration--实验性宿主注册>)。

## Related docs / 相关文档

[README](<../README.md>) · [架构](<ARCHITECTURE.md>) · [快速开始](<QUICKSTART.md>) · [术语表](<GLOSSARY.md>)
