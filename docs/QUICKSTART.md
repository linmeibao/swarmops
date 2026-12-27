English | [中文](<QUICKSTART.zh-CN.md>)

<h1 align="center">SwarmOps · Quickstart</h1>

<p align="center">Connect the tools, run a small batch, then adapt it to your own task.</p>

<p align="center">
  <a href="#setup">Setup</a> · <a href="#check">Prerequisite check</a> · <a href="#demo">Small task</a> · <a href="#results">Results</a> · <a href="#help">Troubleshooting</a>
</p>

---

## For users: install, enable, and describe the task

1. Start with DSH, a working model, and a selected workspace without important data.
2. Install the local candidate package from DSH's plugin page and enable it. It is not published on npm or a marketplace; `npx swarmops` is not the plugin installation path.
3. Say “Use SwarmOps to …”, or use `/swarmops <your task>`. Do not first learn two skills, manually wire MCP, copy skills, or install Node/Python.
4. **Authorize each workspace once.** Before its first execution, one request covers permission to write run records under `.agents/`, whether to also add `.agents/` to ignore rules, and acknowledgment of model charges and full-control execution-window permissions. Once approved, subsequent tasks in this workspace do not repeat that request; another workspace needs its own authorization. Declining workspace execution authorization falls back to read-only: no execution window, run-record writes, or ignore-rule changes. New business decisions, out-of-scope work, deletion, and publication still need separate approval.
5. **Every execution window has its own independent watcher, including medium tasks.** DSH subagents are not additional execution windows. After the watcher reports completion, the main conversation checks and brings back the results; you do not need to ask it to fetch them.

Supported optional experience: `/swarmops try`, or say the following. Bare `/swarmops` still only runs read-only `check`, never a task:

> Use SwarmOps to open a separate session and summarize top-level file types in this folder, without reading file contents or modifying originals.

This is not a mandatory Hello demo or a five-minute progress test. Workers have full-control permissions, not a file sandbox; a read-only business task still needs disclosed probe/handoff writes. Tasks requiring other software need separately explained setup and authorization, not silent installation.

**Update and readiness:** follow the host's actual installation result and uninstall instructions; do not override them or repeatedly toggle/reinstall to guess. Even a same-version update may require manually fully quitting and reopening DSH once. Run `/swarmops check` (also linked by `guide` and handoff receipts) to see the command's actual `loaded` and disk `live` generation tags (`swarmops+version+hash`) and consistency:

- `same`: version+hash agree for this command; not proof of its full dependency graph, MCP readiness, or execution.
- `different`: manually fully quit and reopen DSH once, then run the check again. The plugin never automatically restarts DSH.
- `unknown`: the real entry/home/live layout cannot be verified; do not infer a version or treat it as ready.

The command uses its real running module entry and host-injected absolute `DSH_HOME`, not a package-root override or default-directory guess. This only observes the plugin command process. Independently verify MCP's `candidateIdentity.generation` through `sessionFirstRunCheck`; command visibility does not certify MCP. The output belongs to the plugin command, not DSH's installation-success card or plugin details page. No change to those host-owned interfaces is promised. `check` and `guide` are read-only: no window, probe, permission changes, or model trial.

The unpublished version remains **0.1.0**. The first-value candidate still awaits authorized Mac retesting. No completion time in seconds, token saving, or measured-cost improvement is promised; source checks are not full-device coverage, and full-case/minimal-environment gaps remain. Cumulative cached-token counts are not a bill or a cost estimate. Only **DSH sessions** are currently orchestrated; OpenCode is not integrated.

The parent conversation does not require full control. It must still use actual sandbox and watcher-launch evidence; one successful `workspace-write` run does not prove it is sufficient everywhere. Worker windows remain fixed at `danger-full-access`. Report factual progress, not “started” merely because delivery is `accepted`; update the task board at actual phase changes, not a prescribed number of times.

---

## For maintainers: source/manual integration only

The developer and legacy troubleshooting steps below are not prerequisites for plugin users. If installed as a plugin, do not register a second MCP connection or copy shadowing user-level skills.

<a id="prepare"></a>

## 1. 🧰 Get these things ready first

- **DSH Desktop**: Running, with the target project added as a workspace.
- **Node.js and Git**: The source requires Node.js `>=20.19.0`, but this minimum version and a clean installation have not been verified yet.
- **A usable model account**: Configure model routing and an account in DSH, and confirm network access. Both the executor and watcher make model calls using your account; SwarmOps does not provide models.
- **A test project**: Do not start with a workspace containing production credentials or important data.

**The executor currently runs with full-control permissions; it is not a sandbox.** Separate conversations do not isolate files, processes, or accounts. During a trial, pay attention to what it can access.

<a id="setup"></a>

## 2. 🔌 Connect SwarmOps

This guide follows **build from source → manually integrate MCP → integrate the three skills**. If SwarmOps is already connected through a DSH bundle, skip this section and do not register it again. See the plugin integration guide for the difference between the two approaches.

First, distinguish the two directories:

- **Source directory**: The SwarmOps repository you cloned; run the commands below here.
- **Target project**: The project you want AI to work on; it must be open in DSH.

### ① Download and build the source

Open a terminal in the parent directory where you plan to store the source:

```powershell
git clone https://github.com/linmeibao/swarmops.git
cd swarmops
npm install
npm run build
```

If installation or build fails, resolve the issue before continuing; do not accidentally use an old build. Dependency installation accesses the network, and native dependencies may download binaries or require build permissions.

A global installation is not needed here. The unpublished npm package and `npx swarmops` are not installation entry points either.

### ② Preview the MCP configuration, then integrate it manually

Run this in the **SwarmOps source directory**:

```powershell
node dist/cli.js register
```

This prints a preview only; it does not write configuration. Check the **host configuration location, interpreter path, and server entry point** to confirm they point to the DSH you use and the build you just made.

Back up the host configuration file identified in the output, then follow the preview instructions to add an MCP entry: place it in the top-level `- insert:` list, using the same indentation as existing entries.

If a SwarmOps entry already exists, inspect it first. Do not add a duplicate or overwrite your configuration with the repository’s entire configuration file.

Afterward, follow DSH’s configuration-loading process to activate it. For first-time integration, use the preview and check it manually; the experimental `register --write` does not provide transactional or reliable rollback guarantees.

### ③ Integrate the three skills

Copy the following three complete directories from this source, including each skill description and accompanying files:

```text
skills/batch-dispatch-dsh/     → %USERPROFILE%\.agents\skills\batch-dispatch-dsh\
skills/session-log-watch-dsh/ → %USERPROFILE%\.agents\skills\session-log-watch-dsh\
skills/session-handoff/       → %USERPROFILE%\.agents\skills\session-handoff\
```

They handle **orchestration, watching, and handoff**, respectively. If same-named copies already exist, back them up and compare versions first; do not overwrite them directly.

A same-named user-level copy takes precedence over the bundled skill. Also confirm which copy the host actually loaded; the skill name alone is not enough.

### ④ Check whether integration is complete

In the target project in DSH, look for `sessionList`, `sessionFirstRunCheck`, and the three skills. Ask the main conversation to call the read-only `sessionList` once with the target project’s absolute path, then check the returned workspace.

Alternatively, run this read-only command in the **SwarmOps source directory**, replacing the path with the project you opened in DSH:

```powershell
node dist/cli.js status --cwd "E:\work\my-project"
```

`status` reads sessions only; it does not register tools. **Confirm separately that the CLI can read sessions, MCP is connected, and the skills loaded correctly.**

<a id="check"></a>

## 3. 🔎 Check first, then start

In the **main conversation for the DSH target workspace**, send:

```text
Check the SwarmOps prerequisites for the current workspace. Do not open a window or write files.
List anything missing or unverifiable; do not run the demo yet.
```

The main conversation will use a read-only prerequisite check to verify the session, workspace, model routing, skill source, watcher startup conditions, and demo destination.

- **All conditions are met**: Review the model, permissions, and write location, then decide whether to proceed.
- **A condition is missing or unverifiable**: Resolve the listed items first; do not force a window to open. A connected tool or existing directory is not enough.

For an explicitly requested fixed demo, the prerequisite check generates its `runId` and exact paths; ordinary tasks do not need a demo plan. Do not invent an identifier or reuse a previous directory. The coordinator must actually load `batch-dispatch-dsh`: preflight verifies the real skill-body SHA, and slash-command context neither replaces that load nor authenticates a later MCP caller. Missing facts still block opening a window.

Tools remain preview-only by default, with explicit `dry_run=true` taking precedence. With existing authorization and verified arguments, `sessionOpen`/`sessionPrompt` may go directly to `confirm=true`. Initial workspace authorization keeps dry-run/confirm; an active authorization with its original policy verified may be refreshed directly with confirm, followed by preflight rechecking. After `accepted` plus `watcherTask`, the next action is native subagent delegation of the whole task; that child loads the watcher skill, rather than loading its full text in the parent. The main conversation still independently verifies the frozen turn via `sessionTurnRange`.

<a id="demo"></a>

## 4. 🚀 Optional fixed-file demonstration (maintainer/manual path)

This explicit Hello demonstration is optional, not a prerequisite for `/swarmops try` or your own task. You may skip to section 6. If requested, it shows task dispatch, watching, and result retrieval by writing a file. It checks integration and execution flow; do not use it to judge performance on complex development tasks.

The demo opens **one full-control executor window and assigns one independent watcher**. The same watcher requirement applies to every execution window, including medium tasks; DSH subagents are not additional execution windows. Model calls are charged to your account. The main conversation explains the write location and scope; workspace authorization is requested only if it has not already been granted, rather than repeated for this demo:

```text
Run a SwarmOps demo batch: create a new demo directory in the current workspace,
have one executor write Hello from SwarmOps, assign an independent watcher,
and when it finishes, return here, verify the file, and give me a link to open the result.
Do not overwrite existing files; explain the permissions and write location before starting.
If prerequisites are missing or cannot be verified, do not open a window.
```

Watch for three things while it runs:

1. The main conversation checks the new executor window’s details before assigning the task.
2. The executor works, the watcher observes status, and the main conversation does not repeatedly poll.
3. After the watcher reports back, the main conversation retrieves the corresponding records, checks the actual result, and brings it back here without waiting for you to ask.

![Illustration of a task handoff in a bright setting: the user gives a task plan, the foreman assigns work, and the owl observes status](<assets/ChatGPT 图像 2026年10月30日 16_09_30-6.png>)

*Role illustration, not an actual operating interface. This section’s task uses one executor window.*

### What if I want to adjust or stop it?

In the main conversation, be specific. For example: “Do not schedule the next batch yet. Tell me what has been done; if this batch is still running, how can I stop it?”

To stop immediately, use the host’s executor-session stop operation, then ask the main conversation to confirm whether the executor stopped and whether it changed any files again.

**Stopping the watcher does not stop execution, and sending a stop message does not mean execution has stopped.** Existing changes are not automatically rolled back, and a stop is not guaranteed to take effect immediately.

<a id="results"></a>

## 5. 📄 Where are the results, and what counts as done?

The demo is expected to write two files; use the paths provided by this run’s prerequisite check:

```text
<target project>/.agents/demo/<runId>/hello.txt
<target project>/.agents/session/handoff-<date>-SwarmOps-demo-<runId>.md
```

Open the file link returned by the main conversation. Check that `hello.txt` contains exactly `Hello from SwarmOps`, then review which checks it performed and what remains unconfirmed.

| Status | How to interpret it |
|---|---|
| `accepted` | The prompt was accepted for delivery; this does not mean execution is complete. |
| `completed` | This turn ended; it may have delivered a result, be waiting for instructions, or be waiting for your decision. |
| Candidate delivery | There is a result to inspect; still check whether it came from this run and whether its content is correct. |
| Verified | Checks for the same executor, corresponding turn, and actual artifact are complete; file existence alone is insufficient. |

**The standard first-use experience has not yet passed four-level end-to-end verification.** The current candidate includes independent correlation-verification code, but the existence of code does not mean real-machine verification passed. Even if the file is correct, do not immediately claim “the demo passed.”

The main conversation should explain what has been confirmed and what is still missing. See verification status.

The demo and handoff materials remain on this machine. Add `.agents/` to ignore rules only if you approved that option in the workspace's one-time authorization; declining that option does not silently change the rules. Before committing, still check the actual ignore status: local records are not automatically private or safe to publish.

<a id="your-task"></a>

## 6. 🛠️ Adapt it to your own task

Choose a **small batch with an easy-to-check result** from your plan, and fill in these details:

```text
Goal for this batch: …
Allowed read and modification scope: …
Things not to do: …
Checks to perform when done: …
Results to return to me: …

Confirm the plan with me first, then work within the confirmed scope.
If an out-of-scope operation, blocker, or decision for me comes up, ask me.
After each batch, check the result before scheduling the next one; do not assume multiple windows should run in parallel.
```

It is easier to specify “what to do, where to change it, and how to check it” up front than to add requirements halfway through execution.

<a id="help"></a>

## 7. 🧯 Didn’t work? Start here

| Symptom | Where to look first |
|---|---|
| No SwarmOps tools | Check the host’s MCP startup errors and verify the absolute interpreter and server paths; do not rush to reinstall. |
| Tools are available, but the skills are wrong | Check user-level copies and bundled skills; confirm the actual loaded source. |
| The prerequisite check will not open a window | Address the missing items; do not guess the identity, model route, or workspace. |
| Delivery is `unknown`, or a rejection conflicts with later status | Check the session and existing artifacts first; do not resend the same batch. |
| Watcher read failed or it did not report back | Verify the executor’s status; do not declare it failed or open another window to repeat the work. |
| A file exists, but verification did not pass | See what evidence is missing; correct file contents do not mean the entire process has been confirmed. |

To check paths or native dependencies, run this in the **SwarmOps source directory**:

```powershell
node dist/cli.js doctor
```

Diagnostic output may include local paths; redact them before sharing. For more troubleshooting and help, see the [FAQ](<FAQ.md>) and [support information](<SUPPORT.md>).

---

## What else can you learn next?

- [Architecture](<ARCHITECTURE.md>): How the main conversation, executor, and watcher work together.
- [Operating principles](<PLAYBOOK.md>): Procedures for batch planning, observation, and result checking.
- [Security](<SECURITY.md>): Permission, data, and authorization requirements.
- Verification status: What has been tested and what remains unverified.

[Home](<../README.md>) · **Quickstart (this page)** · [Architecture](<ARCHITECTURE.md>) · [Security](<SECURITY.md>)
