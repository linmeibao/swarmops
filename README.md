English | [中文](<README.zh-CN.md>)

<h1 align="center">SwarmOps: Let AI Do the Work, Not Make You Watch It</h1>

> [!CAUTION]
> **Archived Early Personal Research Prototype | No Stable Release | Not Recommended for Use (Discontinued / Unmaintained)**
>
> This prototype for DSH desktop session orchestration has no stable version. Maintenance and support have ended. It is preserved only as a historical record of personal research and engineering decisions. Do not use it in real projects.

<p align="center"><strong>Connect task planning, progress tracking, and result checks in AI development—spend less time nudging work forward and copying messages around.</strong></p>

<p align="center">
  <a href="#why">Why are you still busy?</a> ·
  <a href="#handoff">How do you hand off a task?</a> ·
  <a href="#flow">How do batches run?</a> ·
  <a href="#demo">See it in action</a>
</p>

<a id="why"></a>

## 😵 You handed the task to AI—why are you still busy?

The plan is ready, and the work has been split into batches. You hand it to AI and come back later, only to find that it finished the first batch and stopped.

So you have to stay nearby:

- ⏭️ **Nudge the next batch.** “This batch is done? Then move on to the next one.”
- 🔍 **Check the last batch.** “You say it’s done, but which files changed? Was it checked?”
- 🧠 **Fill in the context.** When you switch sessions, you have to explain again what’s done and what must not be touched.

> **The plan is for AI, but you still have to watch the progress.**

![Bright batch-work pain point: a developer holds their head as a robot brings back questions about checking the work and continuing to the next batch, while the plan board still has tasks not yet started](<docs/assets/ChatGPT 图像 2026年10月30日 16_06_15-7.png>)

<a id="handoff"></a>

## 🧑‍🔧 A different way to hand off the work

Give the batch plan to SwarmOps and let the main conversation take over dispatching, tracking, and checking. You could say:

> Execute this plan in batches. First, confirm the order, scope, and what needs to be checked in each batch.
>
> Arrange execution within the confirmed scope. After each batch, check the results and tell me what was done and what remains. Bring back anything that needs my decision.

**The main conversation plans and checks, execution windows do the work, and independent watchers track status.** Every execution window—including a medium task—gets its own independent watcher. A DSH subagent is not an additional execution window. When the work finishes, the main conversation brings back the results and checks; you do not need to ask again.

![In a bright studio, a developer rests with a cat while a foreman assigns tasks, a robot executes work, and an owl watches the status](<docs/assets/ChatGPT 图像 2026年10月30日 16_06_13-6.png>)

*Scenario illustration; it does not represent verified unattended capability.*

<a id="flow"></a>

## 🔄 How batches run and how to review the results

### 🧭 The workflow at a glance

You set the scope, the main conversation dispatches the work, execution windows do the work, a watcher reports back, and the main conversation retrieves the records and checks the results.

![Bright batch workflow diagram: user authorization, coordinator dispatch, watcher report, and the main conversation retrieving results and distinguishing standby, decisions needed, and candidate deliverables](<docs/assets/ChatGPT 图像 2026年10月30日 16_06_19-9.png>)

> **When reading the diagram:** Standby, decisions needed, and candidate deliverables are different states, not sequential steps.
>
> Stop and report on errors or unknown status; do not proceed to candidate delivery. The watcher reports status, the main conversation checks it, and you make the final acceptance decision.

For every returned batch, focus on three things: **what was done, what was checked, and what remains unresolved.** Don’t move on based on a single “Done.”

### 👷 One batch run, six stages

**Authorize the workspace once → Open window → Execute → Watch → Verify → Accept**. The foreman dispatches and checks the work, the owl observes status, and the main conversation brings the results back without another prompt from you.

![Bright six-panel workflow comic: authorization, opening a window, execution, watching, verification, and handoff; the owl only observes, the main conversation checks, and the user accepts](<docs/assets/ChatGPT 图像 2026年10月30日 16_06_20-10.png>)

<a id="demo"></a>

### 🎬 See it in action

Old real-device recordings are retained as historical records and are not used on public pages or in release packages; new demo material may be considered only after it is recreated and reviewed.

SwarmOps works through **MCP tools, a CLI, and skill procedures**. It currently orchestrates DSH sessions, with OpenCode compatibility planned for later. A short conversation that can solve the problem on its own does not need to be split into batches.

---

<a id="start"></a>

## 🚀 Ready to try it? Start here

> **Install and enable → Describe the task → Authorize this workspace once → See real execution and results.** [Quickstart](<docs/QUICKSTART.md>)

1. Install the local candidate package from DSH's plugin page and enable it, using your configured model and workspace.
2. Say “Use SwarmOps to …”. No skill warm-up, copied commands, or developer environment is required from the user.
3. No task yet? `/swarmops try` is a supported, optional real experience: a separate-session summary of top-level file types, without reading contents or modifying originals. It is not a mandatory demo before your own work. Bare `/swarmops` still only runs the read-only `check`; it does not start a task.

**One-time authorization per workspace:** before the first execution, one request covers permission to write run records under `.agents/`, whether to also add `.agents/` to ignore rules, and acknowledgment of model charges and full-control execution-window permissions. Once approved, subsequent tasks in this workspace do not repeat that request; another workspace needs its own authorization. Declining workspace execution authorization falls back to read-only: no execution window, run-record writes, or ignore-rule changes. New business decisions, out-of-scope work, deletion, and publication still need separate approval.

**This is a v0.1.0 development candidate**, not an npm, Release, or marketplace publication; the version remains 0.1.0 before publication. The first-value changes still await authorized Mac device retesting; target timings and source tests are not achieved performance or coverage claims. Workers use fixed `danger-full-access`, not a file sandbox. The parent conversation does not require full control, but must rely on its actual sandbox and watcher-launch evidence; one successful `workspace-write` check does not establish sufficiency in every environment. Probes and run records have disclosed write scopes, and model calls use your account and incur costs. Cumulative cached-token counts are not a bill or a cost estimate. See [Security](<docs/SECURITY.md>).

**After updating a candidate:** follow the host's actual installation result and any uninstall instructions; this plugin does not override them. An updated package may require manually fully quitting and reopening DSH once. Run `/swarmops check` to inspect the command's `loaded`/`live` generation tags (`swarmops+version+hash`) and `same`/`different`/`unknown`: `different` means fully quit and reopen once, then check again; `unknown` means unverifiable, not proof of readiness. The command uses its own running entry and actual host home, and cannot certify the independently running MCP process; check that process's `candidateIdentity.generation` through `sessionFirstRunCheck` separately. `guide` and handoff receipts point to this check. These are plugin command outputs, not a promise to change DSH's installation-success card or plugin details page; no automatic host restart is performed.

<a id="docs"></a>

## 📚 Choose a document by what you want to know

| What you want to know | Where to look |
|---|---|
| How to integrate, check prerequisites, and run your first small batch | [Quickstart](<docs/QUICKSTART.md>) |
| How the main conversation, execution windows, and watcher work together | [Architecture](<docs/ARCHITECTURE.md>) |
| Permissions, data protection, and which actions require your approval | [Security](<docs/SECURITY.md>) |
| What changed between versions | [Changelog](<docs/CHANGELOG.md>) |

<a id="support"></a>

## 💬 Feedback and support

If something is hard to use, or you have a batch you’d like to hand to AI, join the conversation in **[GitHub Issues](https://github.com/linmeibao/swarmops/issues)**. See [Support](<docs/SUPPORT.md>) for how to prepare reproduction steps and diagnostic information.

Report security issues according to [Security](<docs/SECURITY.md>); do not disclose credentials, raw logs, or exploit details publicly.

## 🤝 Contributing

[Contributing](<docs/CONTRIBUTING.md>) · [Code of Conduct](<docs/CODE_OF_CONDUCT.md>) · [Changelog](<docs/CHANGELOG.md>)

---

<p align="center">
  <a href="docs/QUICKSTART.md">Quickstart</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/SECURITY.md">Security</a> ·
  <a href="LICENSE">MIT License</a>
</p>

<p align="center">© 2026 linmeibao</p>
