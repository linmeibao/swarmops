English | [中文](<README.zh-CN.md>)

# SwarmOps: Let AI do the work—not make you watch it work

**Connect task planning, progress tracking, and result checks for AI-assisted development—with fewer nudges and less message shuffling.**

![A developer rests with a cat in a night-time studio while a robot works at a computer and an owl watches its status](<docs/assets/readme-v2-hero-night.jpg>)

*Illustrative scenario; it does not represent validated overnight, unattended operation.*

## 😵 You handed the task to AI. Why are you still busy?

The plan is ready, and the work has been split into batches. You hand the plan to AI, thinking it can now keep going on its own.

When you come back, it has only finished the first batch.

Then you have to stay nearby again:

- ⏭️ **Nudge the next batch.** “This batch is done? Then move on to the next one.”
- 🔍 **Check the last batch.** “It says it’s done—what files changed? Were they checked?”
- 🧠 **Fill in the context.** Switch sessions and you have to explain again what’s done and what must not be touched.

> **The plan is for AI, but you still have to watch the progress.**

![A developer faces a batch plan marked for checking, continuation, and not started, still having to nudge progress and inspect results](<docs/assets/readme-v2-pain-coordination.zh-CN.png>)

## 🧑‍🔧 A different way to hand off the work

Give the batch plan to SwarmOps, with fewer progress nudges and less back-and-forth.

> Execute this plan in batches. First confirm the order, scope, and what to check for each batch with me.
>
> Schedule execution within the agreed scope; after each batch, check the results and tell me what was done and what remains. Bring back anything that needs my decision.

**The main conversation coordinates and checks; execution sessions do the work; a watcher tracks status.**

## 🔄 How batches run and how to review the results

### 🧭 Start with the flow

From defining the scope, to the main conversation assigning work, execution sessions doing it, and a watcher reporting back—then the main conversation checks the results.

![Comic-style workflow: user authorizes, orchestrator schedules execution sessions, independent watcher reports, and main conversation retrieves results to distinguish standby, decisions needed, and candidate deliverables](<docs/assets/flow-comic-round.png>)

*Workflow illustration: stop and report exceptions or unknown states; do not advance them to candidate delivery. The watcher reports status, the main conversation checks, and you make the final acceptance decision.*

For each returned batch, focus on three things: **what was done, what was checked, and what remains unresolved.** Don’t keep moving based on “done” alone.

### 👷 One batch round, six steps

**Authorize → Open session → Execute → Watch → Verify → Accept.** The foreman coordinates and checks, the owl watches status, and the result comes back to you for acceptance.

![Six-panel comic of one batch round: user authorization, foreman opening a session, robot execution, owl watching, foreman verification, and user acceptance](<docs/assets/batch-round-strip.numbered.zh.jpg>)

### 🎬 See a run in action

This recording highlights two things: how the main conversation dispatches a task and how the watcher reports status.

![Historical SwarmOps real-device demo: opening a session, delivering a task, and watcher operations in the main conversation](<docs/assets/demo-real-s2.gif>)

*Historical recording, about 6× speed, with human intervention; it is not a complete acceptance demo for the current version. The old real-device recording is not used on public pages or in packages.*

SwarmOps combines **MCP tools, a CLI, and skill procedures**. It currently schedules DSH sessions, with OpenCode compatibility planned for later. If a short conversation can solve the problem, there’s no need to split it into batches.

## 🚀 Want to try it? Start here

**[Run a small batch first → Quickstart](<docs/QUICKSTART.md>)**

Existing users should start with the read-only prerequisites check; for a first-time setup, follow the source-based steps in the guide.

- **📦 Current status:** v0.1.0 development candidate; not yet published to npm, as a Release, or in a plugin marketplace. Existing validation is primarily from Windows desktop DSH.
- **🔐 Know before using:** Execution sessions have full-control permissions; they are not sandboxes. Model calls use your account and incur charges. See the Quickstart and [validation status](<docs/VALIDATION.md>) for prerequisites and limitations.

## 📚 More documentation

- **[Architecture](<docs/ARCHITECTURE.md>):** How the parts work together, what they can do, and what they cannot guarantee.
- **[Security](<SECURITY.md>):** Permissions, data, and operational authorization.
- **[Validation status](<docs/VALIDATION.md>):** What has been tested and what remains unverified.

## 💬 Feedback and contact

If something doesn’t work well—or you have a batch you’d like to hand to AI—join the conversation in **[GitHub Issues](https://github.com/linmeibao/swarmops/issues)**. See [Support](<SUPPORT.md>) for what to include in a report.

Report security issues through [Security](<SECURITY.md#reporting>); do not disclose credentials, raw logs, or exploit details publicly.

## 🤝 Contributing · License

[Contributing](<CONTRIBUTING.md>) · [Code of Conduct](<CODE_OF_CONDUCT.md>) · [Changelog](<CHANGELOG.md>)

[MIT License](<LICENSE>) · © 2026 linmeibao.
