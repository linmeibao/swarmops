# Security / 安全说明

## Development preview / 开发预览

SwarmOps 0.1.0 (candidate) is prepared only as a GitHub source development preview, not an accepted stable or production release. The second authorized `npm test` (including tsc) recorded **313 pass / 0 fail / 2 symlink EPERM skips, exit 0**, independently checked from saved evidence by PUBZ. This is not all-branch or real-host acceptance. The Windows desktop DSH layout is the main evidence base; other OS/DSH versions, cold installation and the declared minimum Node.js version are not verified support promises. Publishing, deployment and host changes require separate authorization. See [Validation](<docs/VALIDATION.md>) for the original failed run and unknown timeout root cause.

SwarmOps 0.1.0（候选）仅作 GitHub 源码开发预览准备，不是已验收的稳定版或生产版本。第二次获准 `npm test`（含 tsc）为 **313 pass / 0 fail / 2 symlink EPERM skip，exit 0**，PUBZ 已独立核对留存证据，不是全分支或真实宿主验收。当前主要依据 Windows 桌面 DSH 布局；其他 OS/DSH 版本、冷安装与包声明的最低 Node.js 版本均未验证，不构成支持承诺。公开、部署和宿主改动分别另取授权。原失败历史与超时根因未知见[公共验证摘要](<docs/VALIDATION.md>)。

## Three risk layers, kept separate / 三层风险，分开说

These get conflated constantly, and conflating them produces false assurances. / 这三层经常被混为一谈，混起来就会给出假的安心感。

| Layer / 层 | What actually happens / 实际发生什么 | What it is **not** / 它**不是** |
| --- | --- | --- |
| **Local control / 本机控制** | SwarmOps drives DSH sessions through the host's local session/workspace interfaces and reads local session logs. New worker windows are fixed to DSH full control (`danger-full-access`). / SwarmOps 通过宿主的本地会话/工作区接口驱动会话、读本地会话日志；新执行窗固定 DSH 完全控制。 | Not a sandbox, not filesystem/process/account isolation, not a permission boundary between your windows. / 不是沙箱，不是文件/进程/账户隔离，不是你各窗口之间的权限边界。 |
| **Model service / 模型服务** | Every worker and watcher turn is a real model call on the route **you** configured, billed to **you**. / 每个 worker、看守轮次都是**你**配置的那条路由上的真实调用，记在**你**账上。 | SwarmOps supplies no model, proxies none, caps none, and will not estimate a cost figure. A demo can spend real money. / SwarmOps 不提供模型、不代理、不限额，也不估算费用数字。一次演示可能真花钱。 |
| **Install / download / 安装下载** | Installing a plugin or a package fetches code over the network; the native dependency (`@mongodb-js/zstd`) may fetch a prebuilt binary, and a host may require a per-package build approval. **Prebuilt binaries were checked 2026-10-25 for `win32-x64`, `darwin-x64`, `darwin-arm64`, `linux-x64` and `linux-arm64`; `win32-arm64` has none and falls back to a local `node-gyp` build.** / 装插件或包会联网拉代码；原生依赖可能拉预编译二进制；宿主可能要求逐包构建批准。**2026-10-25 实测预编译资产覆盖 `win32-x64`、`darwin-x64`、`darwin-arm64`、`linux-x64`、`linux-arm64`；`win32-arm64` 没有，会退回本地 `node-gyp` 编译。** | The local control channel being local does **not** make the whole experience offline. Nothing here is a supply-chain audit. / 本机控制通道是本地的，**不**代表整个体验离线。这里也没有任何供应链审计。 |

No claim is made that this is risk-free. It is not. / 本说明不宣称"没有风险"。它有风险。

## Trust boundary / 信任边界

- Intended for a trusted local user and trusted tasks, not hostile multi-tenant execution. Do not give untrusted tasks access to workspaces containing production credentials or valuable data.
- `sessionOpen` currently fixes new sessions to DSH full control (`danger-full-access`). **Full control is not a security sandbox.** A local Windows ACL workaround is not proof that every machine needs this permission; this preview does not change the default.
- Separate conversation contexts and independent watcher roles are **not filesystem, process, account or permission isolation**. Sessions may share files and processes. Prompt rules, path allowlists and role separation are procedural controls, not an OS enforcement boundary.
- `confirm`, `dry_run` and CLI `--yes` are caller-supplied controls, **not proof of human authorization**. Obtain real authorization for the exact action; a previous grant does not authorize unrelated destructive actions, host changes or publication. Pending-card answers require the user's actual choice in the main window; never invent a choice.

- 面向可信本地单用户和可信任务，不是多租户安全执行环境；不要让不可信任务接触生产凭据或重要数据工作区。
- 新窗当前固定完全控制；**完全控制不是安全沙箱**。上下文独立、独立看守不等于文件/进程/账户/权限隔离，共享文件和进程仍可能被影响。
- 提示词、路径白名单及角色纪律主要是规程约束。`confirm`、`dry_run`、`--yes` 不证明人类授权；必须取得对应动作的真实授权，挂起卡片不能由代理猜选。

## Local access, audit and publication / 本机访问、审计与公开

The MCP server uses local DSH discovery/authentication and session APIs; the CLI reads host configuration and session logs. Audit records may include prompt previews, paths and error/result metadata; DSH/harness logs and session bodies may contain sensitive information. Keyword redaction is not a general secret detector. Keep credentials out of task text and manage local access/retention yourself.

MCP 会使用本机 DSH 发现/认证及会话 API；CLI 会读取宿主配置和会话日志。审计记录可能包含正文预览、路径与错误/结果元数据，DSH/harness 日志和会话正文也可能含敏感信息。关键字脱敏不是通用秘密检测器；不要把凭据塞进任务正文，本机访问权限与保留期由使用者管理。

**`.agents/` is local-only material, not for Git/publication.** `init` does not automatically edit the consuming project's `.gitignore`; check tracking and ignore rules manually. Do not publish raw handoffs, audit files, host configs, session dumps, tokens, cookies or login state. Review both candidate content and reachable history before publication; no complete secret/history/dependency audit or legal clearance is claimed here.

**`.agents/` 默认本机留存、不入库。** `init` 不会自动修改接入项目的 `.gitignore`，使用者须人工核对跟踪与忽略策略。真实交接/审计/宿主配置/会话原文、token、cookie、登录态不得贴到公开 issue 或公开仓库。本说明不宣称全量秘密/历史/依赖审计或法律审查已完成。仓库沿用 MIT、2026 linmeibao 署名；贡献授权来源由维护者确认，第三方许可义务另行核查。

## Experimental host registration / 实验性宿主注册

**Prefer `swarmops register` preview and manual review. Batch-B safety code and isolated tests have limited independent static review and suite evidence (313 pass / 0 fail / 2 skips, exit 0), not all-branch or real-host acceptance or deployment.** The candidate requires stable regular files and strict UTF-8, preserves valid U+FFFD, local line endings and unchanged bytes, creates a unique `wx` backup and closes/read-checks it, then uses the same fd with explicit-position short-write loops, truncate and complete byte/identity verification. Preview/skip/refusal need no usable server; an actual write must validate the server. Suite evidence is bounded to the recorded cases, not every branch or a live host.

**优先预览、人工核对；B 安全源码与隔离测试候选已写，已有限定独立静态审查及全量证据（313 pass / 0 fail / 2 skip，exit 0），不是全分支或真实宿主验收，未部署生效。** 候选要求稳定普通文件与严格 UTF-8，保留合法 U+FFFD、局部换行及未改区字节，唯一 `wx` 备份并关闭回读；同 fd 显式位置短写循环、truncate 和完整字节/身份核验。预览/skip/拒绝无写不要求 server 可用，真正需写时必须校验 server。全量证据仅限已记录用例，不等于每个分支或真实宿主获证。

Only a complete write plus successful truncate, followed by an ordinary post-read error, allows one conditional restore after renewed stable checks of the same identity/metadata and complete pending bytes; compare the trusted post snapshot as well when available. Restore success still exits 1. Partial write/truncate errors, conflict, instability, disappearance or uncertain identity prohibit recovery; do not reopen or retry-close. **Not a lock, CAS, transaction, unconditional rollback or fsync/power-loss guarantee.** TOCTOU, invisible same-byte ABA and hostile ancestor/path replacement remain limitations; without a trusted post snapshot, recovery still depends on no concurrent writer. Backup checks do not protect against later backup tampering or disk damage. Do not auto-write a live shared configuration; inspect actual scene and backup after failure. See [Validation](<docs/VALIDATION.md>).

仅完整写入且 truncate 成功、普通后验读失败，续核稳定同身份/元信息及当前完整 pending（有可信 post 还比 post）后，才允许一次条件恢复；恢复成功仍 exit 1。部分写/截断异常、冲突/不稳/消失/身份不明均不恢复，不补关重开。**不是锁、CAS、事务、无条件回滚或 fsync/断电保证。** TOCTOU、不可见同字节 ABA、恶意祖先/路径换链仍有局限；无可信 post 基线时恢复仍依赖无并发写前提。备份核验不防备份后续篡改或磁损；不在共享写入的真实配置上依赖自动注册，失败先核现场与备份。见[公共验证摘要](<docs/VALIDATION.md>)。配置预览、技能手工部署、DSH 工作区识别、注册写入与宿主加载是分立步骤，前一步不证明后一步。

The full run preceded the documentation/ignore-only closeout; no product/test source changed and no tests or compilation were rerun afterward. The current scope is own-source GitHub publication without node_modules/dist. Missing evidence for 19 cross-platform optional packages and native embedded licenses/NOTICE is a future bundled-distribution gate, not a demonstrated current source-repository violation. Historical machine/identity footprints and old CGNAT sample provenance still need maintainer confirmation; no history acceptance or rewrite is implied.

全量发生于文档/忽略规则收口前，之后产品/测试未动、未再测试或编译。当前仅自有GitHub源码，不捆绑node_modules/dist；19个跨平台可选包及native嵌入许可/NOTICE补证是未来捆绑分发门，不据缺证断言当前源仓确定违法。历史机器/身份足迹与旧CGNAT样本来源仍待维护者确认，不代接受或改写历史。

## Lifecycle: update, disable, uninstall / 生命周期：更新、停用、卸载

Nothing here is verified on a second machine. What each action is **supposed** to leave behind: / 以下均未在第二台机器验证。各动作**应当**留下什么：

| Action / 动作 | Removed / 移除 | Kept / 保留 |
| --- | --- | --- |
| **Disable the plugin / 停用插件** | The bundled skill provider (rank 600) and the MCP tool surface / 随包 skill provider 与 MCP 工具面 | Installed package files; your session logs; `.agents/`; demo output directories; any skill copy you made yourself / 已安装的包文件、会话日志、`.agents/`、演示产物目录、你自己做的技能副本 |
| **Update / 更新** | Nothing is auto-updated; installing a different version replaces the package / 没有自动更新；装另一个版本就是替换包 | Your data as above. Version-to-version differences are **not** documented yet, because no second version exists / 同上；**版本间差异尚未成文**，因为还不存在第二个版本 |
| **Uninstall / 卸载** | The package, the bundled skills, the MCP registration entry / 包、随包技能、MCP 注册条目 | Session logs, `.agents/` material, demo directories, user-made skill copies, and any local audit files / 会话日志、`.agents/` 材料、演示目录、用户自制技能副本、本地审计文件 |

**Not promised / 不作承诺**：cache cleanup is not guaranteed; a user copy that shadows the bundled skills is *not* removed by uninstalling; there is no "clean uninstall" claim, because no uninstall has been executed on a clean machine. / 不保证清缓存；遮蔽 bundled 的用户副本**不会**因卸载被删；不宣称"干净卸载"，因为在干净机器上从未执行过卸载。

**Do not delete** session logs, `.agents/` material or demo directories to "clean up" — they are the evidence a batch was actually run. / **不要**为了"清理"而删会话日志、`.agents/` 材料或演示目录 —— 那是"这一批真的跑过"的证据。

## Reporting / 报告安全问题

**No private security reporting channel is configured yet.** First contact the maintainer to agree on a safe private channel before sending vulnerability details or sensitive material. Do not assume GitHub private vulnerability reporting is enabled. No private email, response SLA or supported-version security maintenance commitment is offered. Public issues are for sanitized functional reports only; do not include exploitable details, credentials, internal endpoints or raw logs. If credentials may have leaked, arrange revocation/rotation with their owner instead of posting their values.

**私密安全报告渠道暂未配置。** 请先联系维护者确认可用的安全渠道，再发送漏洞细节或敏感材料；不要假定 GitHub 私密漏洞报告功能已开启。本项目不在此编造邮箱、响应 SLA 或版本安全维护承诺。公开 issue 仅限脱敏功能问题，不贴可利用细节、凭据、内网端点或原始日志；疑似凭据泄漏应联系所有者撤销/轮换，不公开凭据值。
