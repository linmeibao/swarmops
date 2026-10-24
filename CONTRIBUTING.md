# Contributing / 参与贡献

> Adopted 2026-10-24 / 本文件自 2026-10-24 起为项目正式贡献指引。

## English

### Ways to contribute

- Start with a GitHub Issue to describe a bug, proposal, or question. For substantial changes, discuss the scope and acceptance criteria before implementation.
- Fork the repository, create a focused branch from the appropriate base, and keep the change limited to its stated purpose.
- Make the change, add or update relevant documentation and tests where appropriate, then open a pull request (PR) describing the motivation, scope, risks, and evidence.
- Do not include unrelated files, generated artifacts, private handoffs, audit records, host configuration, session dumps, credentials, cookies, or login state.

### Commit messages

Use the project Conventional Commits style:

```text
<type>(<scope>): <English phrase>（中文描述）
```

Use a standard type such as `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `perf`, `build`, or `ci`; use a lowercase English scope such as `mcp`, `cli`, `docs`, `adapters`, `skill`, or `project`. Keep the English phrase concise. Put batch identifiers and verified test counts, if any, in the Chinese description and identify the evidence layer. Never report an unrun test as passing. Keep body bullets concise, one item per line.

The project commit identity uses **Alfred <getanny@163.com>**. Commit-message files must be UTF-8 without BOM; use `git commit -F <message-file>` where applicable. This specifies project style; it does not authorize anyone to commit or push on another person's behalf.

### Local development

The package declares Node.js `>=20.19.0`; that minimum version and cross-platform support have not been independently established. From a clean checkout, the expected contributor commands are:

```bash
npm install
npm run build
npm test
```

`npm run build` runs TypeScript compilation. `npm test` also compiles before running `node:test`. These commands are guidance, not evidence that they have been run for a particular change. Report the exact command, environment, exit status, and result; distinguish static inspection, compilation, automated tests, and real-host checks. Do not imply that a successful local test proves deployment or host acceptance.

### Pull-request expectations

A PR should include:

- A concise problem statement, proposed change, and scope/compatibility notes.
- Tests or documentation updated where relevant, with exact commands and results.
- An explicit evidence layer for each claim (for example: authored, static review, build/type-check, automated test, or real-host observation). Give counts only when actually produced by the stated run; disclose skips and failures.
- Any remaining limitations, untested paths, or manual follow-up. Do not inflate pass counts, merge evidence from different runs, or claim root-cause repair without evidence.

### Safety and privacy boundaries

- Do not make unauthorized writes to host configuration, live/shared configuration, or another user's environment. Preview and inspect proposed configuration changes; obtain explicit authorization for any actual write.
- Do not publish sensitive logs, raw session bodies, private handoffs, audit files, host configuration, credentials, tokens, cookies, login state, internal endpoints, or exploitable vulnerability details.
- If a report may contain sensitive security details, follow [SECURITY.md](<SECURITY.md>) and first contact the maintainer to agree on a private channel. Do not assume a private reporting feature is enabled.
- Be candid about limitations and stop when authorization or evidence is missing.

## 简体中文

### 贡献流程

- 先通过 GitHub Issue 描述缺陷、建议或疑问。较大改动应先讨论范围与验收标准，再开始实现。
- Fork 仓库，从合适的基线创建聚焦分支；分支内容应服务于明确目标。
- 完成改动，按需补充文档和测试，然后提交 PR，说明动机、范围、风险与证据。
- 不要夹带无关文件、生成物、本机交接材料、审计记录、宿主配置、会话转储、凭据、cookie 或登录态。

### 提交信息

采用项目 Conventional Commits 风格：

```text
<type>(<scope>): <English phrase>（中文描述）
```

`type` 使用 `feat`、`fix`、`docs`、`chore`、`refactor`、`test`、`perf`、`build`、`ci` 等标准类型；`scope` 使用 `mcp`、`cli`、`docs`、`adapters`、`skill`、`project` 等小写英文模块名。英文短语保持简洁。批次编号和测试数字（若有）放在中文描述中，并注明验证层；未运行的测试不得写成通过。正文 bullet 精简，每条一行。

项目提交身份邮箱为 **Alfred <getanny@163.com>**。提交信息文件须为 UTF-8 无 BOM；适用时使用 `git commit -F <message-file>`。这是项目风格说明，不构成替他人 commit 或 push 的授权。

### 本地开发环境

包元数据声明 Node.js `>=20.19.0`，但最低版本与跨平台支持尚未独立验证。从干净检出开始，预期贡献者命令为：

```bash
npm install
npm run build
npm test
```

`npm run build` 执行 TypeScript 编译；`npm test` 也会先编译，再运行 `node:test`。这些命令是操作指引，不代表某项改动已经运行。报告时写明确切命令、环境、退出状态和结果，并区分静态检查、编译、自动化测试与真实宿主观察。一次本地测试通过不等于部署或宿主验收。

### PR 期望

PR 应包含：

- 简洁的问题说明、拟议改动及范围/兼容性说明。
- 相关测试或文档更新，以及精确命令与实际结果。
- 每项结论对应的证据层级（例如：已写候选、静态审阅、构建/类型检查、自动化测试、真实宿主观察）。只有实际产生的运行结果才报告通过数，并披露跳过与失败。
- 尚存限制、未测路径或人工后续事项。不得虚增通过数、拼接不同运行的证据，也不得在缺证时宣称根因已修复。

### 安全与隐私边界

- 未获授权，不得写入宿主配置、在线/共享配置或他人环境。先预览并人工核对拟议配置；任何实际写入须取得明确授权。
- 不得公开敏感日志、原始会话正文、本机交接材料、审计文件、宿主配置、凭据、token、cookie、登录态、内网端点或可利用的漏洞细节。
- 报告可能含敏感安全细节时，遵循 [SECURITY.md](<SECURITY.md>)，先联系维护者确认私密渠道；不要假设私密报告功能已启用。
- 如实说明限制；授权或证据不足时停止，不作过度承诺。
