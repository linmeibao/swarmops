English | [中文](<PLAYBOOK.zh-CN.md>)

# SwarmOps Playbook: How Batch Orchestration Works

> **Purpose:** This is a reference, not an executable procedure replacing the skills. The current executable contracts are [batch-dispatch-dsh](<../skills/batch-dispatch-dsh/SKILL.md>) (dispatcher), [session-log-watch-dsh](<../skills/session-log-watch-dsh/SKILL.md>) (watcher), and [session-handoff](<../skills/session-handoff/SKILL.md>) (handoff). Each role loads its skill first. The project PLAN defines scope, gates, and acceptance criteria; it does not replace actual user authorization.
> **Companion files:** [PLAN template](<../templates/PLAN.md.tmpl>), [AGENT_GUIDE template](<../templates/AGENT_GUIDE.md.tmpl>), and [HANDOFF template](<../templates/HANDOFF.md.tmpl>). `init` places templates and a copy of this document in the project's local `.agents/`; it does not install skills, register MCP, or ensure subdirectory instructions load automatically.
> **Current scope:** v0.1.0 development candidate, not publicly released; see [current validation status](<VALIDATION.md>). Designed for DSH; it does not provide native OpenCode orchestration. See [quick start](<QUICKSTART.md>) for setup.

SwarmOps separates task execution, state observation, and delivery verification. A message being accepted, a turn ending, or a file existing does not by itself mean the task succeeded. It suits work that needs multi-batch alignment and handoff; simple, easily verified work does not need extra roles and context.

## 0. Prerequisites

- **Check MCP and skills separately.** The DSH bundle wires the host provider and MCP client separately. Manual setup registers the server, deploys the three skills from the same revision, and verifies actual loading. A project scaffold is not a completed installation.
- **Pin the target workspace.** DSH must recognize the actual project-root `cwd` and have a working model route. Do not infer the workspace from a title, recent session, or arbitrary subdirectory.
- **Project scaffolding is optional.** `init` fills gaps only; it does not install skills, register MCP, or modify `.gitignore`. Use `--guide-to-root` explicitly for a root guide; subdirectory instructions are not guaranteed to load automatically. Unknown business placeholders remain for completion; fallback does not fabricate a complete guide.
- **Keep local material private.** Keep `.agents/` handoffs, audits, and raw session content local, and check the project's ignore policy. Keep configuration, logs, and contribution material separate.

Preview registration and verify the target first. Experimental `--write` is a limited layout edit, not a general YAML transaction, lock, or reliable rollback; do not use it for concurrent config writes. After failure, inspect the state and backup rather than retrying blindly. See [quick start](<QUICKSTART.md#permissions-and-cost>) and [security](<../SECURITY.md>) for permissions, network, cost, and security boundaries.

## 1. Roles and separation of duties

### 1.1 Five roles

| Role | Responsibility | Boundary |
| --- | --- | --- |
| Dispatcher (main conversation) | Split batches, issue task orders, verify closure, coordinate authorization | Does not do the worker's implementation or make business decisions for the user |
| Execution unit (one context-independent session per batch) | Work only within the batch allowlist; report actual changes and verification | Not the dispatcher; does not open windows, dispatch watchers, or create goals independently |
| Independent watcher | Observe read-only; report state and boundaries verbatim | Does not deliver tasks, change permissions/files, or decide acceptance |
| Closure reviewer | Independently check files and authorized verification evidence | Does not rely on self-report or rerun tests beyond the authorization gate |
| Final authorizer (user) | Decide business tradeoffs and authorize risky/out-of-scope actions | `confirm` is not a substitute for actual authorization |

### 1.2 Separate actions from judgments

Tools perform actions and report facts; the dispatcher interprets and coordinates authorization. A watcher report is not an acceptance verdict. `sessionOpen` gives new windows full control (`danger-full-access`); **full control is not a security sandbox**. Separate contexts do not isolate files, processes, accounts, or permissions. Shared writes require a single writer or staggered execution; one window per batch is not a data-safety guarantee.

### 1.3 Independent watcher

An independent subagent loads the watcher skill, starts one CLI `watch --relay` background job, and reports under its contract. The main conversation does not poll, read logs directly, or substitute repeated `sessionWatch` calls. One watcher per window; after dispatch, return control to the main conversation so the user can interrupt. Parallel execution is permitted only when the user explicitly authorizes it and dependencies, write scopes, and verification resources are clear.

## 2. Batch lifecycle

### 2.1 Cold-start read-and-hold

On cold start, read only the specified materials and verify identity and responsibility; do not opportunistically implement. Recompute requested fingerprints and report any missing or mismatched critical value. End the prompt with: “After reading the handoff materials and this prompt, do not take any action yet; wait for my instruction.” The readback's last line is “Waiting for the start order.” A completed read-and-hold turn is normal; the next task message starts a new turn, and no fabricated completion handoff is required.

### 2.2 Open, freeze, and issue the start order

Use `sessionOpen`, preview first, then confirm. Require `allStepsCompleted: true` and verify the returned `sessionId` is nonempty and that `cwd`, `permission`, and `modelSelection.next` match the request. `next` is configuration intent; after execution, verify the actual route with `lastUsed`. Stop and report missing or conflicting values; do not hide them by opening another window. Any permitted recovery is performed in the same window under the skill.

A task order must include one objective, complete root-relative path allowlists and prohibited changes, verification method and authorization boundary, testable acceptance criteria, decision-question procedure, and handoff location. Title each batch `<project>-<batch>-<topic>`; verify by session ID and `cwd`, not title alone. Freeze the cursor before delivery (see §4).

### 2.3 Execute and stop the turn

Work and verify only within the task order. If tests/builds are prohibited, do not run them just because a template suggests them; clearly mark what was not run. Stop and report missing prerequisites, undefined business requirements, out-of-scope requests, or dangerous actions. Preserve new business questions, options, and impact in the reply; do not pop a card independently. For tasks that intentionally use a card, follow the skill's complete question contract.

### 2.4 Candidate delivery report

Only at candidate stage, write the current-round report and handoff. State actual changes, actual verification, untested items, and remaining work. A candidate marker on the final line is not an acceptance statement. Do not create handoffs during read-and-hold or decision-only turns.

### 2.5 Dispatcher first-hand review

After relay terminal status, retrieve the locked turn and classify a completed turn before checking files against the task order. File acceptance must sample at least one file and establish all three: (1) path matches the task order; (2) mtime is after start or there is evidence of a successful write in this round; (3) content matches the report. An old leftover is not a current-round artifact even if its contents match.

Review only within authorized scope. Do not rerun unauthorized tests/builds. Static inspection is not runtime verification; record evidence by layer. Counts, hashes, and verification layers are not interchangeable; historic pass counts are not the current baseline.

### 2.6 Local archive

Create a new `.agents/session/` handoff per the handoff skill, recording the actual date, source session, workspace, changes, verification, and next step. Archiving does not trigger commit, release, deployment, or skill sync. Check public content and reachable history for sensitive data; do not claim an audit was passed if it was not performed.

## 3. Target states, convergence, and read layers

Interpret target-session state separately from watcher results and relay-control results:

| Layer | State/result | Meaning and action |
| --- | --- | --- |
| Target terminal | `TURN_END kind=completed` | Turn ended normally; classify as read-and-hold, decision needed, or candidate delivery (§5) |
| Target terminal | `TURN_END kind=aborted` | Respect the stop; report verbatim; do not revive automatically |
| Target terminal | `TURN_END kind=error` | Abnormal termination; preserve full reason and review failure; not closure |
| Target intermediate | `RUNNING` / `WAITING_START` | Still running / waiting to start, not terminal; keep observing per watcher contract |
| Target intermediate | `WAITING_INPUT` | Waiting for external input through an unresolved tool; report to main window immediately after relay handoff |
| Stall convergence | `STALLED` / `RELAY_STALLED` | No unresolved tool/call, not terminal or input-waiting, and events stalled beyond `--stall`; report promptly, do not declare dead or restart |
| Idle threshold | `IDLE_STALL` / `idle_stall` | Explicit/ordinary idle threshold reached; nonterminal and distinct from STALLED |
| Watcher read | `READ_ERROR`, etc. | Watch failed; does not establish target success or failure. Report “target terminal state unknown.” |

### 3.1 Do not treat error as closure

A report does not make an error turn completed. Inventory artifacts, the original task, and failure reason first. Do not automatically resume `error` or `aborted`; known warnings or exit 0 do not erase a real error.

### 3.2 Read failure is not session failure

Report `read_error`, `boundary_read_error`, `invalid_hop_metadata`, `missing_hop_metadata`, and `hop_timeout_without_verified_state` explicitly; do not attribute all of them to log growth. Only under the skill's stated conditions—diagnostics explicitly show ongoing change during read, with no identity/log-generation/cursor conflict and unattended authorization already granted—may the dispatcher reattach one read-only watcher using the **original frozen values**. Stop if it fails again. Watchers do not change parameters or retry other anomalies independently.

For the precisely defined known UNDICI-EHPA stderr case, the watcher records it and continues the original job as directed by its skill. Surface other unknown protocol/diagnostic output; do not suppress stderr or change config/parameters because of it. Known nonfatal diagnostics neither create approval requirements nor excuse error, aborted, stalls, or nonzero exit.

## 4. Cursor protocol (freeze before delivery)

| Scenario | `afterSeq` source and rule |
| --- | --- |
| First turn in a new empty window | `-1` |
| New message after a text-ended turn | Previous formally obtained `lastSeq`; record it before delivery. Missing value means stop and report, never guess |
| Relay handoff in the same turn | Keep the original starting point |
| `sessionAnswerQuestion` in the same turn | No new turn; keep the frozen value. Observation may be segmented, but the acceptance range does not advance |
| Comparing across turns | Freeze and state each turn's own range; never set all turns to -1 or always use the latest sequence |

`sessionWatch --once` is optional one-time diagnosis, not a required default pipeline step. Do not replace the cursor source defined by the skill with an ad hoc inspection. Advancing the start can lose intervening events and change the evidence boundary.

Relay locks the **first** turn/end after the frozen value. Only when a terminal report supplies `turn_end_seq`, call:

```text
sessionTurnRange({ sessionId, cwd,
  seqFrom: <frozen value + 1>, seqTo: <turn_end_seq> })
```

Verify `lastTurn.seqFrom > afterSeq` and `lastTurnEnd.seq = turn_end_seq`. `sessionLastReply` retrieves only the latest turn and accepts no sequence range; it may differ from the relay-locked turn and **cannot replace targeted verification**. Intermediate states have no terminal range endpoint; do not retrieve text and fabricate terminal evidence.

## 5. Classify completed turns and close candidate work

### 5.1 Classify first; do not force an intermediate-turn handoff

| Completed turn content/stage | Action |
| --- | --- |
| Read-and-hold | Wait for the next task; no completion handoff required |
| Decision needed | Ask the real business question in the main window or route under existing authorization; no completion handoff required |
| Candidate delivery | Align terminal turn, create a new current-round handoff, and verify files and authorized acceptance |

### 5.2 Two closure conditions for candidate delivery

Candidate stage requires both a completed terminal turn for this round and a new report/handoff after the frozen cursor; an old handoff does not count. Then verify turn, terminal state, handoff, independent files, and project acceptance under the skill before declaring the batch passed. **Completed plus a handoff is still not automatic acceptance.** Read-and-hold/decision turns follow their classifications; do not pressure them into fabricated handoffs. `error`/`aborted` do not pass.

## 6. Watcher relay (bounded monitoring)

By default, an independent watcher runs `swarmops watch --relay` under the skill: 300 seconds per slice and 2400 seconds total wall time. The watcher does not change `relay-slice`, `relay-total`, or `idle-stall` parameters. The source defaults below are references, not permission to deviate from the skill.

### 6.1 Defaults and boundaries

`--relay` is mutually exclusive with `--deadline` and `--once`; non-once mode requires a frozen boundary. Default interval is 20 seconds; ordinary deadline is 280 seconds. Relay disables `idle-stall` by default, while ordinary mode defaults to 240 seconds; both enable `stall` at 180 seconds by default. An unresolved tool/call is exempt from STALLED, which does not mean the tool is healthy. Full parameter domains are in [CLI](<../src/cli.ts>) and the [watch implementation](<../src/adapters/dsh/watch.ts>); these are implementation references, not runtime evidence or authorization to change parameters.

### 6.2 Protocol lines and exit codes

| Relay line | Exit/status | Action |
| --- | --- | --- |
| `RELAY_BEGIN` / `RELAY_HOP_META` / `RELAY_HANDOFF` | Start/intermediate, not terminal | Check frozen value; continue the same job |
| `RELAY_WAITING_INPUT` / `RELAY_STALLED` | **0, nonterminal handoff** | Report immediately; body not retrieved; do not dispatch/restart independently |
| `RELAY_UNKNOWN_STATE` | Defined unknown-state diagnostic | Report original line once; continue same job |
| `RELAY_END reason=turn_end_completed` | 0, terminal | Retrieve by `turn_end_seq`, then classify |
| `RELAY_STOP reason=turn_end_aborted` | 0, terminal interruption | Retrieve targeted turn; respect stop |
| `RELAY_STOP reason=turn_end_error` | 1, terminal error | Retrieve targeted turn and preserve full reason |
| `RELAY_STOP reason=wall_clock_limit/idle_stall/code_changed_during_watch` | 3, no terminal evidence | Report status only; target may still run |
| Other STOP/read/metadata anomalies | 1, observation failure | Report verbatim; terminal state unknown; do not guess cause |

Usage errors exit 2. **Exit 0 is not business success:** it may represent aborted, input wait, or stall handoff. Ordinary/once modes are not accepted by exit code either. Classify from RELAY lines; RESULT snapshots are reference only. Only the three target-terminal lines provide `turn_end_seq`.

### 6.3 Boundaries and reporting

Read the full output after the same job has ended. On each return, report visible intermediate state and monitoring progress per the skill; do not start another job. Slice length does not change sampling interval within a slice, but slice boundaries incur startup overhead. Without quantified measurements, do not promise instant detection or a fixed completion time. Wall-clock limits, stalls, and read failures do not automatically renew the order or wake the target; the dispatcher decides under actual authorization.

## 7. User control and decisions

Make ordinary technical choices within existing authorization; do not create approvals for known nonfatal diagnostics or routine judgment. The user decides new business tradeoffs, out-of-scope publication, deletion, payment, and privilege expansion. Task orders and `confirm`, `dry_run`, or `--yes` do not substitute for authorization. Explain exact target, impact, and reversibility before dangerous actions. A shared-service status change is not permission to take control.

If a worker encounters a new business question, preserve the original question, options, and impact in its reply, then stop. The main window obtains the user's real choice before relaying it; do not choose for the user. Tasks intentionally using a question card must specify the complete question/options contract; if the original is unavailable, do not guess.

`sessionAnswerQuestion` answers only a genuinely pending card and has no dry-run/confirm gate. Check `answered: true` and the corresponding event ID; `executed` is not required, and one-time events must not be replayed. Answering a card stays in the same turn and keeps the frozen boundary; a text reply starts a new turn and needs the prior formally obtained boundary. After the answer, the dispatcher reattaches the watcher per the skill; stopping the watcher is not stopping the worker.

## 8. Handoff and review

Keep handoffs as actionable indexes: current state, actual decisions, changes, verification, unfinished work, and next step—not a full history dump. Create new files with the actual date; do not overwrite old records. Local archiving does not trigger commit, publication, deployment, or skill sync.

Review against the task allowlist, candidate files, and acceptance criteria. Distinguish static opinions, runtime evidence, and business approval. State when something was not run. Historic test counts are not the current baseline; watcher statements, author self-reports, and file existence do not independently constitute acceptance.

## 9. Failure resilience: inventory before resuming; never blindly resend

An error turn does not necessarily invalidate existing artifacts, but do not assume they are sound. Inventory actual files, previous handoff, and terminal evidence; classify work as done/partial/not started and report the first error and impact. The user or existing authorization decides whether to continue. Never automatically resend the original start order and risk duplicate writes. Respect `aborted`.

`accepted` means delivery accepted, not completed; inspect an `unknown` delivery before deciding and never resend automatically. Treat business JSON and audit-failure warnings as separate content blocks; an audit failure does not undo `accepted` or trigger a resend. See the [delivery contract](<SESSION-PROMPT-DELIVERY.md>). Do not rely on a “restored” message to override the actual state after a registration/write failure; follow [security guidance](<../SECURITY.md>) and an authorized recovery plan.

## Implementation references and limits

The three skills above govern operations; compare parameters and exit codes with the [CLI](<../src/cli.ts>) and [watch implementation](<../src/adapters/dsh/watch.ts>). See [architecture](<ARCHITECTURE.md>) for component boundaries and the [delivery contract](<SESSION-PROMPT-DELIVERY.md>) for delivery semantics.

Independence means separation of roles and contexts, not files, processes, accounts, or machines. Watchers are time-bounded and provide no guarantee of continuous business execution or automatic recovery. Intervention follows host message and stop boundaries; it does not guarantee immediate preemption or reversal. Verification covers only its defined scope and does not sign off on business outcomes. Clean installation, minimum Node.js, other OS/DSH combinations, and cross-machine operation remain unverified.
