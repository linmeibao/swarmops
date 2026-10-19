# SwarmOps

English | [简体中文](README.zh-CN.md)

> Governance for multi-session agent pipelines on DSH (DeepSeek Harness): a dispatcher, isolated execution sessions, and an independent watcher with separated powers — plus an evidence trail you can replay.

## Current execution entry

The executable contract is the three-skill set in `skills/`: `batch-dispatch-dsh` (dispatcher), `session-log-watch-dsh` (watcher), and `session-handoff` (handoff). `sessionWatch` is not the default main workflow; continuous watching uses `swarmops watch --relay`.

## What is this?

SwarmOps is the **governance layer** for agent swarms on the DSH platform. Not an orchestration framework that moves work around — it adds what they leave out: an authorization loop, stop-the-line gates, a completion gate, and evidence you can replay.

You stay in one **dispatcher** session. It opens an isolated **execution session** per batch and sends work orders; an **independent watcher subagent** reads that log and reports state without judging it. A batch closes only when the verdict and a handoff document agree — and you remain the final authorization point.

```text
ONE ROUND OF A BATCH
you = dispatcher (main session, never executes)
W = execution session, one per batch, isolated
V = watcher subagent, READ-ONLY, never decides

[1] open window    you: sessionCreate        -----> W: reads and holds
[2] freeze cursor  you: sessionWatch --once  -----> afterSeq = N
                  (must happen BEFORE the order:
                   the evidence window cannot be
                   rewritten after the fact)
[3] work order     you: sessionPrompt        -----> W: writes the code
                  W: log events              -----> V: watch --relay
                  V: state only, no verdict ->
RUNNING | WAITING_START | IDLE_STALL | TURN_END
kind=completed | aborted | error; 300 s per hop,
2400 s wall clock, same afterSeq = N throughout
[4] verify/close   you: sessionLastReply     -----> last bodies
                  CLOSED only if the TWIN GATE holds:
                    [a] turn/end = completed    AND
                    [b] new handoff doc after cursor N
[5] archive handoff -> batch closed -> next batch
```

Why it is drawn this way: the watcher reports state and never decides (self-witnessing is banned), the dispatcher schedules and never executes, and the human authorizes. The cursor is frozen *before* the work order so the evidence window cannot be rewritten after the fact, and a round needs **both** twin conditions — `completed` alone is never acceptance.

## Who / where is it for?

- **You run multi-session agent pipelines on DSH** — one dispatcher session driving several worker sessions, where "did that batch really finish?" must be answered from the log, not from memory.
- **You need authorization, stop-the-line, and closure** — who authorized what, what the log actually said, and when a batch was truly done.
- **It is not** an orchestration framework, a workflow DSL, or a worker runtime. It governs sessions that already exist; every worker is a DSH session.

## 60-second quick start

Requires Node.js >= 20.19 and a DSH host. Not on npm yet, so build from source.

```bash
git clone https://github.com/linmeibao/swarmops.git && cd swarmops && npm install && npm run build && npm link
swarmops register --write        # MCP entry -> host config, then restart DSH
cd <your-project> && swarmops init --guide-to-root   # .agents/ + AGENTS.md guide
swarmops status --cwd <your-project>                 # sessions in this workspace
swarmops watch --once --session-dir <dir> --session-id <uuid> --cwd <your-project>
```

Before using the workflow, manually install the current three skills as described under [Skill distribution](#skill-distribution), then open a session in that project and follow `skills/batch-dispatch-dsh/SKILL.md`. `swarmops init` does not install skills; `docs/PLAYBOOK.md` is supporting methodology, not a replacement for the skill contracts.

## How a batch is run

1. **Open a window** — `sessionCreate` in the target workspace (dry-run by default, `confirm: true` to execute).
2. **Read and hold** — the worker reads its material and waits for the work order; `sessionSetPermission` pins its permissions.
3. **Freeze the cursor** — the dispatcher runs `sessionWatch --once` *before* sending the work order, and keeps that `afterSeq` for the whole round.
4. **Work order** — `sessionPrompt` injects the task; the execution session writes the code.
5. **Watch** — an independent watcher subagent runs `swarmops watch --relay` (300 s per hop, 2400 s wall clock) and reports the seven-state verdict.
6. **Terminal testimony** — `TURN_END kind=completed | aborted | error`, plus `sessionLastReply` for the last round's bodies.
7. **Review and close** — the dispatcher applies the completion twin gate: `turn/end` completed **and** a new handoff document after the frozen cursor.
8. **Archive and repeat** — the handoff lands in `.agents/session/`, the batch is closed, the next batch opens.

## Features

- **Ten MCP tools by default** — `sessionOpen` (open a session ready to use, in one call), `sessionCreate`, `sessionSelectModel`, `sessionRename`, `sessionSetPermission`, `sessionPrompt`, `sessionAnswerQuestion` (programmatically answer a pending `ask_user_question` card, D40), `sessionList`, `sessionLastReply`, `sessionTurnRange`. Six write tools default to `dry_run: true` and only execute with `confirm: true`. `sessionWatch` ships but is **not exposed by default** — continuous watching belongs to the CLI; enable it with `SWARMOPS_MCP_EXTRA_TOOLS=sessionWatch`.
- **Four CLI commands** — `init`, `status`, `watch`, `register`, with a `swarmops` binary.
- **Six-state watch protocol** — `TURN_END kind=completed`, `TURN_END kind=aborted`, `TURN_END kind=error`, `RUNNING`, `WAITING_START`, `IDLE_STALL`, plus `READ_ERROR` for the watcher's own read failures. Watchers report state; they do not decide.
- **Frozen-cursor evidence windows** — freeze the tail cursor with an `--once` check *before* sending a new work order, then keep that cursor for the whole round. Advancing it silently would rewrite the evidence window.
- **Completion twin gate** — a round counts as closed only when `turn/end` is `completed` **and** a new handoff document landed after the frozen cursor. `completed` alone is not batch acceptance.
- **Bounded watch with relay** — `swarmops watch --relay` loops inside an independent watcher subagent: 300 s per hop (max 300), 2400 s wall clock (max 2400), same `afterSeq` across hops.
- **Watch parameter domain** — `--deadline` accepts (0, 900] seconds (default 280); `--idle-stall` is 0 (off) or (0, 870] and must stay below the segment length; relay mode uses `--relay-slice`/`--relay-total` and is mutually exclusive with `--deadline`.
- **Scaffolding that ships with the tool** — `swarmops init` writes an `.agents/` skeleton (PLAN, PLAYBOOK, handoff template, audit dir) filled from the bundled templates, and `--guide-to-root` appends the agent guide to the project's root `AGENTS.md`.
- **Host registration** — `swarmops register` prints the DSH MCP entry, or with `--write` inserts it into the host's `cordis.patch.yml` with a backup, BOM-free UTF-8, read-back verification, and automatic restore on failure.
- **Audit trail** — every tool call (including `dry_run`, rejections, and argument errors) is appended as one JSONL record grouped by workspace: timestamp, caller, tool, redacted argument summary, target cwd, result, duration, version.
- **Model and context visibility** — `sessionList` passes through `modelSelection` (`lastUsed` = last actual route, `next` = route for the next turn), `tokenUsage`, and `contextPressure`, so a dispatcher can see when a session is nearing its context limit.

## Requirements

- **Node.js ≥ 20.19** (the package declares `"node": ">=20.19.0"`).
- **A DSH host** — SwarmOps is a DSH-ecosystem tool. Version 1 ships only the DSH adapter; the MCP server is spawned by the DSH host over stdio, and the CLI reads DSH session logs and host configuration.
- **Not yet on npm — install from source.**

## Installation

SwarmOps has not been published to npm yet. Build it from source:

```bash
git clone https://github.com/linmeibao/swarmops.git
cd swarmops
npm install
npm run build
npm link
```

`npm link` puts `swarmops` on your PATH. Once the package is published, `npm install -g swarmops` will replace this step.

### Skill distribution

The current workflow contract is the repository's three-skill set: `skills/batch-dispatch-dsh`, `skills/session-log-watch-dsh`, and `skills/session-handoff`. The repository `skills/` tree is the source of truth; copy these three directories manually to your user-level `~/.agents/skills/` directory (Windows: `%USERPROFILE%\\.agents\\skills\\`). Keep the user copy on the same repository version/commit as the source. After copying, compare each `SKILL.md` SHA-256 (PowerShell: `Get-FileHash <file> -Algorithm SHA256`; macOS/Linux: `shasum -a 256 <file>`); matching hashes prove the files match at check time.

Limitations: `skills/` is not included by this package's `package.json` `files` allowlist, so npm/source package installation does not deliver the skills automatically. A `skill install` subcommand and DSH plugin distribution via `dsh.bundle` are backlog items, not implemented. Do not assume `swarmops init` installs them. For a cold project, deploy/read the three skills first; the generated `.agents/` skeleton and root `AGENTS.md` guide do not replace them.

Build and test scripts:

```bash
npm run build   # tsc
npm test        # tsc && node --test "test/**/*.test.js"
```

## Usage

### CLI

```text
swarmops init [directory] [--guide-to-root]
swarmops status [--cwd <path>]
swarmops watch [options]
swarmops register [--write] [--yes] [--force]
```

| Command | What it does |
| --- | --- |
| `init` | Creates the `.agents/` skeleton in a project and fills the bundled templates. Idempotent — never overwrites. `--guide-to-root` also writes the agent guide into the project root `AGENTS.md` (create / append as a `## SwarmOps Agent Guide` section / skip if the section already exists). |
| `status` | Lists sessions in the current workspace (`--cwd` filters by working directory) with running state, permission preset, model route, and title. |
| `watch` | Reads a DSH session log and reports the seven-state verdict. `--once` performs a single check; without it the command watches until `--deadline`. |
| `register` | Emits the DSH MCP registration entry and paste instructions. `--write` writes it into the host's `cordis.patch.yml`; `--force` replaces an existing entry in place (a DSH restart is still required to load the new server). |

Key `watch` options:

| Option | Meaning |
| --- | --- |
| `--session-dir <path>` | Session log directory (required). |
| `--session-id <uuid>` | Session UUID, checked against the log header (required). |
| `--cwd <path>` | Workspace cwd to lock onto, checked against the log header (required). |
| `--after-seq <n>` | Round start cursor; defaults to `-1` for `--once`. |
| `--once` | Single check, then return — the same shape as the MCP `sessionWatch` tool. |
| `--deadline <s>` | Wall-clock limit in seconds, `(0, 900]`, default 280. |
| `--interval <s>` | Poll interval in seconds, `(0, 20]`, default 20. |
| `--idle-stall <s>` | No-new-event threshold, default 240; `0` disables it; must be `< deadline`. |
| `--seq-from <n>` / `--seq-to <n>` | Closed range for body retrieval (`--once` only); prints a `BODY_DUMP` line plus the `RESULT` line. |
| `--relay` | Auto-relay inside a watcher subagent; keeps the original cursor across hops. |
| `--relay-slice <s>` | Seconds per relay hop, default 300, max 300. |
| `--relay-total <s>` | Total relay wall clock, default 2400, max 2400. |

Exit codes: `0` success or `turn/end` `completed`/`aborted`; `1` runtime error or relay read failure; `2` usage error; `3` relay reached its wall clock or an explicit idle-stall while the task had not yet reached `turn/end` — not a closure, escalate to the dispatcher.

### MCP tools

The MCP server exposes ten tools over stdio by default:

| Tool | Purpose |
| --- | --- |
| `sessionOpen(cwd, title, provider, model, reasoningEffort)` | Open a session **ready to use** in one call: create → read back → rename → select model → set permission (fixed to full control; the caller never passes a preset). Stops at the first failing step and reports `completedSteps` / `failedStep`; it never silently rolls back. |
| `sessionCreate(cwd)` | Open a new session in a workspace (`workspaceId` is resolved locally by the server from `cwd`; the caller never passes a UUID). |
| `sessionSelectModel(sessionId, provider, model, reasoningEffort)` | Select the model route for a session. |
| `sessionRename(sessionId, title)` | Rename a session (semantic title contract: `<project>-<batch>-<topic>`). |
| `sessionSetPermission(sessionId, preset)` | Set the permission preset (`read-only`, `workspace-write`, `danger-full-access`) and read it back. |
| `sessionPrompt(sessionId, content, mode?)` | Deliver a message into a session (`mode` defaults to `queue`). The reply carries `sessionDir`, so callers need no extra lookup. |
| `sessionAnswerQuestion(sessionId, answers)` | Programmatically answer a session's **pending** `ask_user_question` card (D40): the resident remote event stream (`remote.mux` + `$events`) holds the pending `eventId`; this tool POSTs `$events/result`, the harness settles the `tool/result` and wakes the suspended worker turn. No confirmation gate — asking the user in the main window IS the gate (never answer before asking; never choose for the user). `answers` items are `{id, selected[]}` with labels matching the pending question verbatim. |
| `sessionList(cwd?, sessionId?, running?, limit?)` | List sessions with permission, `modelSelection`, `tokenUsage`, and `contextPressure`. **Always filter in practice** — a full listing is hundreds of entries; `total` reports the unfiltered count. Read-only. |
| `sessionLastReply(sessionId, cwd, sessionDir?)` | Return the **latest** round's assistant bodies and the full `turn/end` reason — including upstream error detail when `kind=error`. Read-only. |
| `sessionTurnRange(sessionId, cwd, seqFrom, seqTo, sessionDir?)` | Return bodies and the last `turn/end` inside an explicit seq range — the tool for verifying the round a relay locked onto (which can diverge from the latest round). Read-only. |

`sessionWatch` (one-shot log inspection) is implemented but **not listed by default**: the dispatch pipeline never needs it, and leaving it visible invites calls in the wrong situation. Enable it with `SWARMOPS_MCP_EXTRA_TOOLS=sessionWatch`.

The six write tools (`sessionOpen`, `sessionCreate`, `sessionSelectModel`, `sessionRename`, `sessionSetPermission`, `sessionPrompt`) default to `dry_run: true`, returning a summary of what would happen; only `confirm: true` performs the action. The workspace is always located by the caller's `cwd`; `workspaceId` is resolved locally by the server (cache → GUI ordering-table bridge) — the server hard-codes no project and never accepts a UUID from the caller. Window permission is likewise never passed in: the server fixes it to DSH full control (`danger-full-access`, the default constant).

## Configuration

SwarmOps is configured through environment variables and the host's own config file:

| Variable | Effect |
| --- | --- |
| `SWARMOPS_AUDIT_DIR` | Overrides where audit logs are written (default: under the platform app-data directory, grouped by workspace, rotated daily). |
| `SWARMOPS_SESSIONS_ROOT` | Overrides the DSH sessions root used by `sessionLastReply` / `sessionTurnRange` to locate a session log automatically. |
| `SWARMOPS_MCP_EXTRA_TOOLS` | Exposes MCP tools that are hidden by default (comma-separated), e.g. `sessionWatch`. |
| `SWARMOPS_TEMPLATES_DIR` | Overrides the template directory used by `init` (useful for tests or custom scaffolding). |
| `SWARMOPS_HARNESS_LOG` | Overrides the harness log path used to discover the DSH web endpoint. |

The MCP registration entry itself lives in the DSH host's `cordis.patch.yml`; `swarmops register --write` maintains it.

## Docs

- [`docs/PLAYBOOK.md`](docs/PLAYBOOK.md) — the methodology: roles, batch lifecycle, seven-state protocol, cursor rules, completion twin gate, watch relay, authorization loop, handoff.
- [`docs/DESIGN-DECISIONS.md`](docs/DESIGN-DECISIONS.md) — the decision ledger (D1–D32): why the package is shaped the way it is, including rejected alternatives.
- [`docs/DEVPLAN.md`](docs/DEVPLAN.md) — development plan and stage history.
- `templates/` — the three templates `init` fills: `PLAN.md.tmpl`, `AGENT_GUIDE.md.tmpl`, `HANDOFF.md.tmpl`.

## Status and scope

Version 0.1.5. The DSH adapter is the only adapter in v1; other platforms are future work. SwarmOps is not published to npm yet, has no CI pipeline, and ships no badges — what you see here is the source of truth.

## License

MIT — see [LICENSE](LICENSE).
