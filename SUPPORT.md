# Support / 支持

## English

### Questions and product issues

Use [GitHub Issues](https://github.com/linmeibao/swarmops/issues) as the primary channel for usage questions, reproducible bugs, and feature proposals. Before filing, search existing issues and provide a concise description, relevant version/environment, reproduction steps, and sanitized output where useful.

Do not post credentials, tokens, cookies, login state, raw session logs, private handoffs, host configuration, internal endpoints, or other sensitive data. Redact paths and identifiers when they are not necessary.

### Security concerns

Do not report exploitable vulnerability details in a public issue. The project has not configured a dedicated private security reporting channel. First contact the maintainer to agree on a safe private channel before sharing sensitive details. Do not assume GitHub private vulnerability reporting is enabled. See [SECURITY.md](<SECURITY.md>) for current guidance.

### Response expectations

There is no guaranteed response or resolution time. Issue triage and support depend on maintainer availability. A report is not a promise of a fix, backport, or support for a particular version or environment.

There is no paid support tier, no SLA, no private support inbox and no support chat channel. Do not invent one, and do not assume a private channel exists because a document mentions the maintainer.

## 简体中文

### 使用问题与功能缺陷

GitHub Issues（[问题跟踪页](https://github.com/linmeibao/swarmops/issues)）是使用问题、可复现缺陷和功能建议的主要渠道。提交前请搜索已有 issue，并尽量提供简洁描述、相关版本/环境、复现步骤，以及必要且已脱敏的输出。

不要提交凭据、token、cookie、登录态、原始会话日志、本机交接材料、宿主配置、内网端点或其他敏感数据；无必要时应对路径和标识符脱敏。

### 安全问题

不要在公开 issue 中提交可利用的漏洞细节。项目尚未配置专用私密安全报告渠道。分享敏感细节前，请先联系维护者确认可用的安全私密渠道；不要假设 GitHub 私密漏洞报告功能已启用。现行指引见 [SECURITY.md](<SECURITY.md>)。

### 响应预期

不承诺响应或解决时限。Issue 分诊与支持取决于维护者可用时间。提交报告不代表承诺修复、回移植或支持特定版本/环境。

没有付费支持档位、没有 SLA、没有私密支持邮箱、没有支持群。不要凭空造一个，也不要因为某份文档提到维护者就假定私密渠道已存在。

## What to include in a report / 报告里放什么

| Useful | Not useful (and unsafe) |
| --- | --- |
| SwarmOps version, DSH desktop version, Windows build | Screenshots of an entire desktop |
| The exact command or sentence you sent, and the exact `RELAY_*` / error line | Raw session logs or full handoff files |
| Which layer you think failed: host load, MCP tools, skills, CLI, or the model route | Credentials, tokens, cookies, login state |
| What you already checked (preflight output, `swarmops doctor` if it runs in your build) | A single line saying "it doesn't work" with no version |

| 有用 | 无用（且不安全） |
| --- | --- |
| SwarmOps 版本、DSH 桌面版本、Windows 构建号 | 整屏桌面截图 |
| 你发出去的确切命令或那句话，以及确切的 `RELAY_*` / 报错行 | 原始会话日志、完整交接档 |
| 你判断是哪一层出的问题：宿主加载、MCP 工具、技能、CLI、还是模型路由 | 凭据、token、cookie、登录态 |
| 你已经查过什么（前置检查输出、`swarmops doctor` 若你的构建里有） | 只有一句"用不了"、没有版本 |

**Note on `swarmops doctor`**: it exists in `src/cli.ts` and is **not** in the currently compiled `dist/cli.js`, so it only runs after you build from source. / **关于 `swarmops doctor`**：它在 `src/cli.ts` 里，**当前编译产物 `dist/cli.js` 里没有**，只有你从源码构建后才能跑。
