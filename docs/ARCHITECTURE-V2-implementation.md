English | [中文](<ARCHITECTURE-V2-implementation.zh-CN.md>)

<h1 align="center">SwarmOps · Architecture</h1>

<p align="center">You define the scope; the main conversation plans batches, the executor does the work, and the watcher reports status. Results return to the main conversation for review.</p>

<p align="center"><a href="#overview">Overview</a> · <a href="#components">Components</a> · <a href="#roles">Roles</a> · <a href="#flow">Workflow</a> · <a href="#evidence">Checking results</a> · <a href="#limits">Capability boundaries</a></p>

---

<a id="overview"></a>

## 1. 🧭 The big picture: where SwarmOps fits

**SwarmOps organizes batches; it does not create a separate programming environment.** Sessions, tools, and model calls are still provided by the host. SwarmOps currently orchestrates DSH sessions; OpenCode compatibility is planned for later.

```text
You ↔ Main conversation: plan batches, check results, ask for decisions
                         │ uses
                      SwarmOps
                         ├─ MCP tools → DSH session and workspace interfaces
                         ├─ CLI       → read host logs and track execution status
                         └─ Skill procedures → define orchestration, watching, and handoff practices

DSH host → model services configured by you
Executor → files and other artifacts under the paths specified for the task
```

The host runs the main conversation, executor, and watcher; model calls use your route and account. The separate boxes represent responsibilities, **not isolated machines or file systems**.

<a id="components"></a>

## 2. What’s inside

| Part | What it does |
|---|---|
| **MCP tools** | Open and configure windows, dispatch tasks, list sessions, retrieve the body of a specific turn, perform read-only prerequisite checks, and more. |
| **CLI** | Provides integration, checking, project preparation, and log-watcher commands; continuous observation uses `watch --relay`. |
| **Skill procedures** | The three-part set for orchestration, watching, and handoff defines how to assign tasks, report status, and check results. |

It also helps to distinguish where three kinds of things live:

- **Configuration**: Points to the target host and workspace; model routing is configured in the host.
- **Session logs**: Saved by the host for the watcher to read and the main conversation to look up.
- **Task artifacts**: Written to the locations specified for the task. Handoff materials record progress and next steps; they are not automatically committed, published, or deployed.

<a id="roles"></a>

## 3. 👥 Who does the work, and who makes the decisions?

![Bright role lineup: user, orchestrator, executor, and watcher, each labeled in Chinese and English](<assets/ChatGPT 图像 2026年10月30日 16_06_17-8.png>)

*The foreman represents the main conversation, the small robot the executor, and the owl the read-only watcher.*

| Role | Responsibility |
|---|---|
| **You** | Set goals and scope, authorize operations, make new trade-offs, and perform final acceptance. |
| **Main conversation / orchestrator** | Plan batches, assign tasks, arrange the watcher, and look up records and results; ask you when a decision is needed. |
| **Executor** | Perform this batch and report what changed, what was checked, and what remains unfinished. |
| **Independent watcher** | Observe read-only and report completion, waiting for input, lack of progress, or read errors. It does not do the executor’s work or decide acceptance. |
| **Independent reviewer** | Inspect files and evidence separately within the scope you agreed to, rather than relying only on the executor’s claim of completion. |

Independent review is not the owl’s responsibility, nor is there necessarily a continuously running review service. Whether to arrange a separate reviewer and how deeply to inspect depend on the task.

<a id="flow"></a>

## 4. 🔄 How does a task travel through the full workflow?

A plan may be long, but every batch sent to the executor must be specific: **what to do, where to change things, how to check them, and when to stop.**

1. **Confirm the scope first.** The main conversation confirms batch order and check requirements with you, then checks whether work can begin. If prerequisites are missing or a key fact cannot be established, it reports that first.
2. **Open a window and assign the task.** Verify the workspace, session, permissions, and model; record the log boundary before delivery; then send the task order.
3. **Separate execution from observation.** The executor works while the watcher reads logs through the CLI. The main conversation need not hang or poll repeatedly, and you can still communicate here.
4. **Retrieve this turn’s results.** After the watcher reports status, the main conversation retrieves the corresponding body using the terminal boundary and checks the actual files and verification records.
5. **Only then plan what comes next.** Continue to later batches only if the results and existing authorization allow it. Ask you when a new decision is needed; report exceptions, stops, or unknown status truthfully without resuming or resending on your own.

![Bright batch flow diagram: user authorization, foreman orchestration, executor work, watcher observation, and the main conversation retrieving results and handling different statuses](<assets/ChatGPT 图像 2026年10月30日 16_06_19-9.png>)

*Standby, decision required, and candidate delivery are different situations, not sequential steps. On `aborted`, `error`, or an unknown terminal state, stop and report; do not enter candidate delivery. The watcher only observes and reports.*

A normal end may still yield no result to deliver: the executor may have read the materials and be waiting for instructions, or may be waiting for you to decide an issue. A watcher read failure alone cannot be used to declare the executor failed.

<a id="evidence"></a>

## 5. How do tasks, statuses, and results line up?

**Acceptance, the end of a turn, and the existence of a file are not the same thing.**

| What you see | What it confirms | What still needs checking |
|---|---|---|
| `accepted` | The prompt was accepted for delivery. | Whether work started or finished. |
| `completed` | The turn ended normally. | Whether it delivered a result, is waiting for instructions, or is waiting for a decision. |
| Candidate artifact and handoff | There is something to inspect. | Whether it was written in this turn and whether its contents are correct. |
| Verification result | The listed scope was checked. | Scenarios not covered and whether the user accepts it. |
| User acceptance | The user accepts this delivery. | A tool cannot make this judgment on the user’s behalf. |

### Retrieve this turn, not just the latest reply

Before delivery, the main conversation must record **which executor, which workspace, and where in the log to start**. After the watcher reports a terminal state, retrieve the records up to the endpoint it provides:

```text
Same executor + workspace + start frozen before delivery + this turn’s terminal endpoint
                                      ↓
                     This turn’s body, artifacts, and check records
```

`sessionTurnRange` retrieves a specified range; `sessionLastReply` retrieves only the latest turn, which may already belong to a later task. Without a terminal endpoint, do not invent one.

Check the files too: verify the paths, evidence that they were written during this run, and whether their contents match the report. **Old files, old handoffs, and test results from another turn do not count as this batch’s results.**

### When status is unknown, investigate; do not resend

`unknown` or `null` cannot be upgraded to `accepted` merely because a file or terminal state appears later. If `rejected` conflicts with a later terminal state, investigate the cause first; do not treat it as success or automatically resend.

These are practices to follow when checking results, not guarantees that all of them are already enforced automatically by the tools. **The current candidate includes independent correlation-verification code, but that does not mean real-machine verification has passed. The standard demo has still not passed four-level end-to-end verification, and file existence alone is not a pass.** See [verification status](<VALIDATION.md>) for what has been verified so far.

<a id="limits"></a>

## 6. Capability boundaries: what it can do and what it cannot guarantee

- **Sessions are separate, but resources may be shared.** Files, processes, accounts, and permissions may still be shared. The executor currently has full-control permissions and is not a sandbox; clarify scope before multiple windows write.
- **Procedures are not enforcement barriers.** A model may not follow instructions, and parameters such as `confirm` do not prove user consent.
- **Stopping the watcher does not stop execution.** The executor may still be running after the watcher exits. Adjustments and stops take effect through host mechanisms; they are not guaranteed to be immediate and do not roll back existing changes.
- **Batches have scope; they do not run indefinitely.** There is no promise of overnight hosting, automatic recovery, a fixed success rate, or token savings. Execution, watching, and review may all add model calls and coordination costs.
- **Successful integration does not mean every environment is supported.** Existing verification is primarily from DSH Desktop on Windows. Other operating systems, minimum dependency versions, clean installations, and cross-machine setups still have unverified items. Native OpenCode orchestration remains planned.

See [security](<../SECURITY-V2-implementation.md>) for permissions and data protection, and [verification status](<VALIDATION.md>) for operational records and unverified items.

## Where to go for more detail

- [Quickstart](<QUICKSTART-V2-implementation.md>): Run a small batch first.
- [Operating principles](<PLAYBOOK.md>): Practices for orchestration, watching, and checking.
- [Plugin integration guide](<PLUGIN-PACKAGING.md>): Integration details.
- [Prompt delivery contract](<SESSION-PROMPT-DELIVERY.md>): Acceptance, unknown status, and retry requirements.

---

[Home](<../README.md>) · [Quickstart](<QUICKSTART-V2-implementation.md>) · [Architecture](<ARCHITECTURE-V2-implementation.md>) · [Security](<../SECURITY-V2-implementation.md>)
