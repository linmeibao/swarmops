# SwarmOps quick start / 快速开始

Development candidate v0.1.0, not publicly released; see [current validation status](<VALIDATION.md>). / v0.1.0 开发候选，尚未公开发布；见[当前验证状态](<VALIDATION.md>)。

## 0. Which path are you on? / 你走哪条路

| Situation / 情况 | Next step / 下一步 |
| --- | --- |
| DSH bundle or MCP + three skills already wired / 已有 bundle 或 MCP＋技能三件套 | Do not reinstall; start with §1 preflight / 不重装，先做第 1 节检查 |
| Installing or contributing from source / 从源码接入或贡献 | Read prerequisites (§2), then build and wire (§3–6) / 先看前提，再构建接线 |
| Waiting for a published plugin / 只想安装已发布插件 | No npm, Release or market entry yet / 目前没有公开安装入口 |

MCP connection and DSH session control are separate: another client can connect to the stdio server, but the backend still requires DSH. This is not native OpenCode scheduling, nor proof of loading inside an OpenCode instance. / MCP 连接与 DSH 会话控制分开：其他客户端可以接 stdio server，但后端仍依赖 DSH；不是原生 OpenCode 调度，也不是 OpenCode 实例内加载已通过。

## 1. First run (path A) / 首次体验（路径 A）

**For an already wired installation only.** Start with a read-only preflight: “Check SwarmOps prerequisites in this workspace; open no window and write no file.” If ready, use the demo request below. / **仅限已经接好的安装。** 先说：“检查当前工作区的 SwarmOps 前置条件，不开窗、不写文件。” 前置齐全后再用下面的演示请求。

```text
用 SwarmOps 跑一个演示批次：在当前工作区创建一个新的演示目录，
让一个执行窗写入 Hello from SwarmOps，派独立看守跟踪，
结束后回到这里核验文件并给我打开结果的链接。
不要覆盖已有文件；开始前说明权限和会写入的位置。
```

```text
Run a SwarmOps demo batch in this workspace: create a new demo directory,
have one worker window write "Hello from SwarmOps", dispatch an independent
watcher to follow it, then come back here, verify the file and give me a link
to the result. Do not overwrite anything; state permissions and write targets first.
```

In DSH, `/swarmops check` inspects and `/swarmops guide` explains without writing or opening windows; these paths have real-host records, as does the empty-argument entry. The full GUI slash handoff→worker→watcher→readback chain remains unverified. The MCP alternative is `sessionFirstRunCheck`. / DSH 的 check 只检查、guide 只解释，不写入、不开窗；这几条及空参数入口有真机记录，但 GUI slash 完整 handoff→执行窗→看守→回读链仍未验证。也可调用 MCP 前置检查工具。

What happens next / 接下来会发生什么：

1. **Preflight, read-only** — session, workspace, model route, bundled skills, where the demo would land, whether Git would see it. Missing prerequisite or unverifiable fact ⇒ **no window is opened**; you get the specific gap. / **只读前置检查** —— 会话、工作区、模型路由、随包技能、落点、Git 暴露面。缺前置或无法核实 ⇒ **不开窗**，只点名缺口。
2. **One briefing** — 1 worker window, 1 independent watcher, the exact files written, the model route and that it costs money, and that the worker runs with full control. After that it does not ask per step. / **一次说明** —— 1 个执行窗、1 个独立看守、会写哪两个文件、模型路由与费用、执行窗完全控制。之后不再每步一问。
3. **Execute + independent watch**, then the main window reads the artifact back from disk. / **执行 + 独立看守**，然后主窗从磁盘回读产物。
4. **Four-level evidence ladder** — `accepted` → `completed` → candidate delivery → verified. Only level 4 may be called "this demo passed". / **四级证据阶梯** —— 只有第 4 级可以说"本次演示通过"。

Where it lands / 产物落点：

```text
<cwd>\.agents\demo\<runId>\hello.txt          content is exactly "Hello from SwarmOps"
<cwd>\.agents\session\handoff-<date>-SwarmOps-demo-<runId>.md
```

The preflight generates `runId` and exact paths. Reuse neither an existing directory nor an invented identifier. The demo does not overwrite, delete, initialize the project, edit root instructions, copy skills or change Git tracking. / 前置检查生成 `runId` 与精确落点；不用旧目录或自造标识。演示不覆盖、删除、初始化项目、改根指引、复制技能或改 Git 跟踪。

**Verification boundary / 核验边界:** this standard fixed-`runId` demo has not passed real four-level end-to-end verification. The current candidate contains independent correlation code, but code presence is not real-host verification. Each upgrade requires explicit `accepted` plus complete evidence for the same worker and frozen turn range. `unknown`/`null` stay pending; a `rejected`/terminal-state conflict requires investigation, never automatic resending. / 标准固定 `runId` 演示尚未通过四级端到端核验。当前候选已写入独立关联核验代码，但代码存在不等于真机核验通过。明确受理后，同一执行窗与冻结轮次区间的证据齐全才逐级升级；未知待核、拒绝与终态冲突待查，禁止自动重投。

For another small task, print the built-in documentation tidy-up, read-only review or serial-task templates, including scope and acceptance rules: / 换成小任务可打印文档整理、只读审查或串行任务模板，包含写面与验收：

```bash
node dist/cli.js firstrun templates
node dist/cli.js firstrun plan --cwd .   # plan only; no writes / 仅规划，不写入
```

A later demo uses a new `runId` and directory. Parallel windows are not the default. / 再跑演示用新标识、新目录，不默认多窗并行。

---

## 2. Before you start / 开始之前

- Windows DSH Desktop; other OS/DSH combinations are unverified. / Windows DSH 桌面宿主；其他系统组合未验证。
- Node.js declares `>=20.19.0`; that minimum is not verified. / Node.js 声明最低版本，尚未验证该下限。
- A writable project recognized by DSH as a workspace. / DSH 已识别且可写的项目工作区。
- A working model route and paying account in DSH. / DSH 内可用的模型路由和付费账户。
- Network access for downloads and model calls. / 下载与模型调用所需网络。

## 3. Path C: build from source / 路径 C：从源码构建

**[Source path / 源码路径]**

```bash
git clone https://github.com/linmeibao/swarmops.git
cd swarmops
npm install
npm run build        # tsc → dist/
```

Use `node dist/cli.js <args>` from this repository; no global install is needed. Do not assume the unpublished `npm install -g swarmops` or `npx swarmops` works. / 在本仓库直接运行 CLI，无需全局安装；不要假定未发布的 npm 全局包或 npx 可用。

## 4. Registration preview (zero write) / 注册预览（零写入）

The commands below run from the source repository after building. Use the matching build, not an old installed artifact. / 以下命令在源码仓库构建后执行，使用对应构建，不混用旧安装产物。

```bash
node dist/cli.js register
```

Preview does not write host configuration. Check the absolute interpreter/server paths and target DSH profile, then apply the entry through the host's configuration workflow. Experimental `--write` is not a transaction, lock or reliable rollback; avoid concurrent config edits and inspect the file and backup on failure. / 预览不写宿主；核对解释器、server 绝对路径与目标 profile，再按宿主配置流程应用。实验性 `--write` 不是事务、锁或可靠回滚；避免并发改配置，失败先核现场与备份。

### DSH bundle / 现有平台接线

The existing bundle wires `swarmops/dsh` (host skill provider) and `@deepseek-ai/dsh-mcp-client` (stdio client) separately. Do not duplicate the manual MCP entry when using it; tools appearing does not prove skills loaded. / 现有 bundle 分别接技能 provider 和 stdio client；使用它时不重复手工注册，工具出现不证明技能已加载。见[接线说明](<PLUGIN-PACKAGING.md>)。

<a id="mcp-client"></a>

### Other MCP clients / 其他 MCP 客户端

Use the client's existing **local stdio server** configuration, mapping these fields into its own schema; this is not a client-specific configuration file. / 使用客户端已有的**本地 stdio server**配置入口，按其 schema 填下列字段；这不是可直接粘贴的特定客户端配置文件。

| Field / 字段 | Value / 值 |
| --- | --- |
| `command` | Absolute path to your Node.js executable / 本机 Node.js 解释器绝对路径 |
| `args` | One argument: the absolute path to `dist/mcp/server.js` under this source build / 一个参数：本次构建的 server 绝对路径 |
| `env.DSH_HOME` | The target DSH harness root / 目标 DSH harness 根目录 |
| `env.DSH_PROFILE_DIR` | The target DSH profile directory / 目标 DSH profile 目录 |
| `env.DSH_PROFILE` | The matching profile name / 对应 profile 名称 |

Keep paths with spaces as single arguments. Use no credentials in these fields. Node needs no `ELECTRON_RUN_AS_NODE`; the Desktop-executable path needs `1`, as set by the bundle. / 空格路径保持单参数，不在这些字段填凭据；Node 无需该 Electron 环境变量，Desktop 可执行文件则需设为 `1`。

After loading, locate `sessionList` and `sessionFirstRunCheck` in **that client's** tool list. Make a read-only `sessionList` call with your DSH workspace `cwd` and check the reply. A standalone handshake or tool list does not prove in-client integration. / 加载后在**该客户端实例内**找工具，再按目标 DSH 工作区调用只读列表并核回包；独立握手或工具清单不能替代实例内接入。

DSH must be running, recognize the workspace and supply the model route. The controlled sessions remain DSH sessions, not native OpenCode sessions. / DSH 须运行、识别工作区并提供模型路由；调度的仍是 DSH 会话，不是原生 OpenCode 会话。

## 5. Verify the CLI against a recognized workspace / 用已识别工作区验证 CLI

```bash
node dist/cli.js status --cwd <project-root>   # lists sessions filtered by that cwd
```

`status` is read-only; it does not register anything. / `status` 只读，不注册任何东西。

## 6. Manual wiring of the three skills / 手工接线三件套

This step is for manual wiring only. The DSH bundle provider instead reads the three skills from its installed package, without copying into your user directory. / 这一步只用于手工接线；DSH bundle provider 直接读包内三件套，不向用户目录复制。
Copy the three skill directories, keeping the same revision: / 复制三个技能目录，保持同一修订：

```text
skills/batch-dispatch-dsh/      →  %USERPROFILE%\.agents\skills\batch-dispatch-dsh\
skills/session-log-watch-dsh/   →  %USERPROFILE%\.agents\skills\session-log-watch-dsh\
skills/session-handoff/         →  %USERPROFILE%\.agents\skills\session-handoff\
```

Check each copied skill against the same repository revision, then confirm actual host loading. Matching `Get-FileHash <SKILL.md> -Algorithm SHA256` values prove equality, not loading. User copies override bundled copies; installing the bundle does not update your manual copies. / 逐份核同修订副本并确认宿主实际加载；哈希相同只证文件一致。用户同名副本优先，装 bundle 不会更新手工副本。

![Decorative comic strip: several foreman robots along a path with a magnifying glass, a document, check-marked blocks and scaffolding, while the owl watcher stands at the right with binoculars](<assets/quickstart-step-strip.opt.jpg>)

*Manual-path illustration only, not an installation result or a numbered procedure. / 仅为手工路径配图，不是安装结果，也不承载步骤编号。*

## 7. Scaffold a target project / 生成目标项目骨架

```bash
node dist/cli.js init <project-root> --guide-to-root
```

- `init` fills bundled templates, keeps unknown business placeholders for manual editing, and never overwrites existing files (re-entry fills gaps only). / `init` 填充包内模板，未知业务占位保留待手填，绝不覆盖已有文件（重入只补缺）。
- It installs no skills and registers no MCP server; **it does not modify the project's `.gitignore`** — check tracking/ignore policy yourself. `.agents/` material stays local. / 它不装技能、不注册 MCP；**也不修改该项目的 `.gitignore`** —— 跟踪/忽略策略自己核对。`.agents/` 材料只留本机。

## 8. First watch (optional diagnostic) / 首次看守（可选诊断）

```bash
node dist/cli.js watch --session-dir <session-dir> --session-id <session-id> --cwd <project-root> --after-seq -1 --once
```

`--once` is a single read-only diagnostic. Persistent pipeline watching belongs to an **independent watcher** running `--relay` (per the `session-log-watch-dsh` skill), not to your main conversation.
/ `--once` 是单次只读诊断。流水线持续看守应由**独立看守**跑 `--relay`（按 `session-log-watch-dsh` 技能），不放主对话轮询。

For a continuous watcher, obtain an absolute-path launcher rather than relying on a globally installed command: / 持续看守先生成绝对路径启动命令，不依赖全局命令：

```bash
node dist/cli.js launcher --session-dir <session-dir> --session-id <session-id> --cwd <project-root> --after-seq <frozen-cursor>
```

This prints, but does not execute, the command for the independent watcher. Missing session identity or frozen boundary means stop, not guess. Read the returned status, not just the exit code; see [PLAYBOOK](<PLAYBOOK.md#3-目标状态收敛与读取分层>). / 此命令只打印、不执行，输出交给独立看守；缺会话身份或冻结边界则停下，不猜。按状态回报判断，不只看退出码。

## 9. Limits and troubleshooting / 限制与排错

- **Not verified / 未验证:** clean installation, minimum Node.js, other OS/DSH versions and cross-machine operation. Development candidate; see [current validation status](<VALIDATION.md>). / 冷装、最低版本、其他 OS/DSH 组合与跨机仍未验证；开发候选，见[当前验证状态](<VALIDATION.md>)。
- **Missing tools / 工具缺失:** inspect start errors, interpreter and server paths. Protocol is on stdout, diagnostics on stderr. `node dist/cli.js doctor` reports path sources and native dependency availability; keep raw output private. / 查启动错误与路径；stdout 走协议、stderr 走诊断，doctor 核路径来源和原生依赖，原始输出不公开。
- **Unknown state / 状态未知:** a watcher read failure does not prove worker failure; an unknown delivery must not be blindly resent. / 看守读取失败不等于执行失败，投递未知不能盲目重投。
- **Update/remove / 更新或解除:** change the connection you actually configured; no auto-update channel. Logs, local `.agents/` material and manual skill copies remain separate from the bundle. / 按实际接线处理，无自动更新；本机日志、材料与手工技能副本不随 bundle 清除。

### Permissions and cost / 权限与费用

Workers currently run with DSH full control (`danger-full-access`), not a sandbox. Separate contexts do not isolate files, processes or accounts: use trusted tasks and non-overlapping write scopes. Worker and watcher model calls use your route and account; SwarmOps supplies no model. Downloads and model calls require network access. / 执行窗固定完全控制，不是沙箱；上下文不隔离文件、进程或账户，只用于可信任务，写面不重叠。执行窗与看守调用记在你的模型账户，SwarmOps 不提供模型；下载与模型调用需要网络。

Stay within authorized scope; caller flags (`confirm`, `dry_run`, `--yes`) are not human authorization. See [SECURITY](<../SECURITY.md>) for registration and reporting boundaries, [FAQ](<FAQ.md>) for help, and [CONTRIBUTING](<../CONTRIBUTING.md>) for contribution steps. / 在授权范围内推进，调用参数不代替真实授权；安全边界、使用排错与贡献路径见上述入口。

![Decorative divider: three worker robots carrying panels toward a foreman robot holding a green panel, with the owl watcher on a stand holding up a status readout](<assets/divider-grid.opt.jpg>)

*Decorative only — it carries no step. The watcher's sign is a status readout, not an approval mark: the watcher reports state, it does not grade the work. / 纯装饰，不承载任何步骤。猫头鹰举的是状态回读，不是验收符号 —— 看守只报状态，不给产物打分。*

