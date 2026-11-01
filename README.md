<h1 align="center">SwarmOps: Let AI Do the Work, Not Make You Watch It</h1>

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

**The main conversation plans and checks, execution windows do the work, and a watcher tracks status.**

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

**Authorize → Open window → Execute → Watch → Verify → Accept**. The foreman dispatches and checks the work, the owl observes status, and the results are returned to you at the end.

![Bright six-panel workflow comic: authorization, opening a window, execution, watching, verification, and handoff; the owl only observes, the main conversation checks, and the user accepts](<docs/assets/ChatGPT 图像 2026年10月30日 16_06_20-10.png>)

<a id="demo"></a>

### 🎬 See it in action

Old real-device recordings are retained as historical records and are not used on public pages or in release packages; new demo material may be considered only after it is recreated and reviewed.

SwarmOps works through **MCP tools, a CLI, and skill procedures**. It currently orchestrates DSH sessions, with OpenCode compatibility planned for later. A short conversation that can solve the problem on its own does not need to be split into batches.

---

<a id="start"></a>

## 🚀 Ready to try it? Start here

> **[Run a small batch first → Quickstart](<docs/QUICKSTART-V2-implementation.md>)**

- **Already integrated:** Run the read-only prerequisite check first; no reinstall is needed.
- **Integrating for the first time:** Follow the source setup steps in the Quickstart.

**The current version is a v0.1.0 development candidate** and has not been released on npm, as a Release, or in a plugin marketplace. Existing validation is primarily from Windows desktop DSH. Execution windows have full-control permissions and are not sandboxes; model calls use your account and incur costs. See [Validation status](<docs/VALIDATION.md>) and [Security](<SECURITY-V2-implementation.md>) for details and limitations.

<a id="docs"></a>

## 📚 Choose a document by what you want to know

| What you want to know | Where to look |
|---|---|
| How to integrate, check prerequisites, and run your first small batch | [Quickstart](<docs/QUICKSTART-V2-implementation.md>) |
| How the main conversation, execution windows, and watcher work together | [Architecture](<docs/ARCHITECTURE-V2-implementation.md>) |
| Permissions, data protection, and which actions require your approval | [Security](<SECURITY-V2-implementation.md>) |
| What has been tested and what remains unverified | [Validation status](<docs/VALIDATION.md>) |

<a id="support"></a>

## 💬 Feedback and support

If something is hard to use, or you have a batch you’d like to hand to AI, join the conversation in **[GitHub Issues](https://github.com/linmeibao/swarmops/issues)**. See [Support](<SUPPORT.md>) for how to prepare reproduction steps and diagnostic information.

Report security issues according to [Security](<SECURITY-V2-implementation.md>); do not disclose credentials, raw logs, or exploit details publicly.

## 🤝 Contributing

[Contributing](<CONTRIBUTING.md>) · [Code of Conduct](<CODE_OF_CONDUCT.md>) · [Changelog](<CHANGELOG.md>)

---

<p align="center">
  <a href="docs/QUICKSTART-V2-implementation.md">Quickstart</a> ·
  <a href="docs/ARCHITECTURE-V2-implementation.md">Architecture</a> ·
  <a href="SECURITY-V2-implementation.md">Security</a> ·
  <a href="LICENSE">MIT License</a>
</p>

<p align="center">© 2026 linmeibao</p>
