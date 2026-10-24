# SwarmOps quick start / 快速开始

> Commands match the actual CLI of v0.1.5. Steps marked **[源码路径/Source path]** are instructions for an authorized setup — no cold-install acceptance exists yet. / 命令与 v0.1.5 实际 CLI 一致；标注 **[源码路径/Source path]** 的步骤是获准后的接入说明，尚无冷安装验收。

---

## English

![Six-step quick-start path](<assets/quickstart-step-strip.png>)

*The foreman leads the setup path; the owl watcher takes the final read-only watch. / 工头带领接入流程，最后由阿鸮看守只读盯梢。*

### 0. Prerequisites / 前置条件

- A DSH desktop host (DeepSeek Harness) on Windows — the current evidence base. Other OS/DSH versions are not verified.
- Node.js **declared** `>=20.19.0` (the declared minimum is not a tested acceptance).
- A real project directory that DSH recognizes as a workspace (its root path, `cwd`).
- Skills are distributed **manually** (step 4). There is no npm/npx package, no `skill install` command.

### 1. Build from source / **[源码路径/Source path]** 从源码构建 — the foreman leads / 工头主导

```bash
git clone https://github.com/linmeibao/swarmops.git
cd swarmops
npm install
npm run build        # tsc → dist/
```

`npm link` (optional) exposes the local build as the `swarmops` command if your PATH allows it; otherwise run `node dist/cli.js <args>` directly. Do not assume an unpublished `npm install -g swarmops` or `npx swarmops` works.

### 2. Registration preview (zero write) / 注册预览（零写入） — the foreman only looks, writes nothing / 工头只看，不写入

```bash
swarmops register          # preview only: prints the MCP entry + manual steps
```

- Default output **never writes** the host config. Review the printed entry, then locate your real `cordis.patch.yml` and edit manually, or use the experimental `--write` only with explicit authorization.
- Preview/skip/refusal need no usable server; an actual write must validate it first.

### 3. Verify the CLI against a recognized workspace / 用已识别工作区验证 CLI — the foreman checks status / 工头核对状态

```bash
swarmops status --cwd <project-root>   # lists sessions filtered by that cwd
```

`status` is read-only; it does not register anything.

### 4. Deploy the three skills manually / 手工部署三件套 — workers carry the skill set / workers 搬运技能三件套

Copy the three skill directories from the repo to the user-level skills directory, keeping the same revision:

```text
skills/batch-dispatch-dsh/      →  %USERPROFILE%\.agents\skills\batch-dispatch-dsh\
skills/session-log-watch-dsh/   →  %USERPROFILE%\.agents\skills\session-log-watch-dsh\
skills/session-handoff/         →  %USERPROFILE%\.agents\skills\session-handoff\
```

Verify each copy: `Get-FileHash <SKILL.md> -Algorithm SHA256` must match the repo file. Matching hashes prove file equality at check time — **not** that DSH loaded them.

### 5. Scaffold a target project / 生成目标项目骨架 — the foreman builds the guide skeleton / 工头搭建指引骨架

```bash
swarmops init <project-root> --guide-to-root
```

- `init` fills bundled templates, keeps unknown business placeholders for manual editing, and never overwrites existing files (re-entry fills gaps only).
- It installs no skills and registers no MCP server; **it does not modify the project's `.gitignore`** — check tracking/ignore policy yourself. `.agents/` material stays local.

### 6. First watch (optional diagnostic) / 首次看守（可选诊断） — the owl watches read-only / 阿鸮只读看守

```bash
swarmops watch --session-dir <session-dir> --session-id <session-id> --cwd <project-root> --after-seq -1 --once
```

`--once` is a single read-only diagnostic. Persistent pipeline watching belongs to an **independent watcher** running `--relay` (per the `session-log-watch-dsh` skill), not to your main conversation.

### Tested vs. not verified / 已实测与未验证

| Item | Status |
| --- | --- |
| Source build (`tsc`) + full suite on the dev machine | **Tested**: 315 tests = 313 pass / 0 fail / 2 symlink-EPERM skips, exit 0 |
| First stdio handshake (real child → mock host) | Tested in-suite; original timeout root cause remains unknown |
| Cold install, `npm link` on a clean machine, minimum Node version | **Not verified** |
| Real-host registration write (`--write`), DSH restart loading | Not performed in this batch; separate authorization required |
| Skill deployment/loading on a user host | Manual step; loading acceptance not performed |

---

![SwarmOps section divider](<assets/divider-grid.png>)

## 简体中文

![快速开始六步路径](<assets/quickstart-step-strip.png>)

*工头带领接入流程，最后由阿鸮看守只读盯梢。 / The foreman leads the setup path; the owl watcher takes the final read-only watch.*

### 0. 前置条件

- Windows 上的 DSH 桌面宿主（DeepSeek Harness）——当前唯一证据基线；其他 OS/DSH 版本未验证。
- Node.js **声明要求** `>=20.19.0`（声明值不等于已测验收）。
- 一个被 DSH 识别为工作区的真实项目目录（根路径 `cwd`）。
- 技能是**手工分发**（第 4 步）。没有 npm/npx 包，也没有 `skill install` 命令。

### 1. **[源码路径]** 从源码构建——工头主导

```bash
git clone https://github.com/linmeibao/swarmops.git
cd swarmops
npm install
npm run build        # tsc → dist/
```

`npm link`（可选）在 PATH 允许时把本地构建暴露为 `swarmops` 命令；否则直接 `node dist/cli.js <参数>`。不要假定未发布的 `npm install -g swarmops` 或 `npx swarmops` 可用。

### 2. 注册预览（零写入）——工头只看，不写入

```bash
swarmops register          # 仅预览：输出 MCP 条目 + 手工步骤
```

- 默认输出**绝不写宿主配置**。核对输出的条目后，找到真实 `cordis.patch.yml` 手工编辑；实验性 `--write` 必须另有明确授权才使用。
- 预览/skip/拒绝不要求 server 可用；真正写入前必须校验 server。

### 3. 用已识别工作区验证 CLI——工头核对状态

```bash
swarmops status --cwd <项目根>   # 按该 cwd 过滤列出会话
```

`status` 只读，不注册任何东西。

### 4. 手工部署三件套——workers 搬运技能箱

把仓库中三个技能目录复制到用户级技能目录，保持同一修订：

```text
skills/batch-dispatch-dsh/      →  %USERPROFILE%\.agents\skills\batch-dispatch-dsh\
skills/session-log-watch-dsh/   →  %USERPROFILE%\.agents\skills\session-log-watch-dsh\
skills/session-handoff/         →  %USERPROFILE%\.agents\skills\session-handoff\
```

逐份核对：`Get-FileHash <SKILL.md> -Algorithm SHA256` 应与仓库文件一致。哈希一致只证明核对时文件相同，**不**证明 DSH 已加载。

### 5. 生成目标项目骨架——工头搭建指引骨架

```bash
swarmops init <项目根> --guide-to-root
```

- `init` 填充包内模板，未知业务占位保留待手填，绝不覆盖已有文件（重入只补缺）。
- 它不装技能、不注册 MCP；**也不修改该项目的 `.gitignore`**——跟踪/忽略策略自己核对。`.agents/` 材料只留本机。

### 6. 首次看守（可选诊断）——阿鸮只读看守

```bash
swarmops watch --session-dir <会话目录> --session-id <会话id> --cwd <项目根> --after-seq -1 --once
```

`--once` 是单次只读诊断。流水线持续看守应由**独立看守**跑 `--relay`（按 `session-log-watch-dsh` 技能），不放主对话轮询。

### 已实测与未验证

| 项 | 状态 |
| --- | --- |
| 开发机源码构建（`tsc`）+ 全量 | **已实测**：315 项 = 313 pass / 0 fail / 2 symlink-EPERM skip，exit 0 |
| 首个 stdio 握手（真实子进程→mock 宿主） | 已随全量通过；原超时根因仍未查明 |
| 冷安装、干净机器 `npm link`、最低 Node 版本 | **未验证** |
| 真实宿主注册写入（`--write`）、DSH 重启加载 | 本批未执行；须另授权 |
| 用户宿主技能部署/加载 | 手工步骤；加载验收未做 |
