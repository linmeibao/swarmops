# SwarmOps

English | [简体中文](README.zh-CN.md)

> Operations & governance for your agent sessions — schedule, watch, verify, gatekeep multi-session agent pipelines.

SwarmOps is the **governance layer** for multi-session agent pipelines on the DSH (DeepSeek Harness) platform. It does not compete with orchestration frameworks that move work around; it adds the part they leave out: an authorization loop, stop-the-line gates, a completion gate, and an evidence trail you can replay.

The core idea is separation of powers. A **dispatcher** plans batches and issues work orders. Each batch runs in its own isolated **execution session**. An **independent watcher** reads the session log and reports boundaries without interpreting them. The **human** is the final authorization point. No component can substitute for another — a watcher that also decides is no longer a third-party witness, and a dispatcher that also executes is no longer a control point.

SwarmOps manages the swarm; each worker is a session.

## Features

- **Eight MCP tools** — `sessionCreate`, `sessionSelectModel`, `sessionRename`, `sessionSetPermission`, `sessionPrompt`, `sessionList`, `sessionLastReply`, `sessionWatch`. Five write tools default to `dry_run: true` and only execute with `confirm: true`.
- **Four CLI commands** — `init`, `status`, `watch`, `register`, with a `swarmops` binary.
- **Six-state watch protocol** — `TURN_END kind=completed`, `TURN_END kind=aborted`, `TURN_END kind=error`, `RUNNING`, `WAITING_START`, `IDLE_STALL`, plus `READ_ERROR` for the watcher's own read failures. Watchers report state; they do not decide.
- **Frozen-cursor evidence windows** — freeze the tail cursor with an `--once` check *before* sending a new work order, then keep that cursor for the whole round. Advancing it silently would rewrite the evidence window.
- **Completion twin gate** — a round counts as closed only when `turn/end` is `completed` **and** a new handoff document landed after the frozen cursor. `completed` alone is not batch acceptance.
- **Bounded watch with relay** — `swarmops watch --relay` loops inside an independent watcher subagent: 300 s per hop (max 300), 2400 s wall clock (max 2400), same `afterSeq` across hops.
- **Deadline tiers** — ≤ 280 s for quick checks, ≤ 600 s for regular batches, ≤ 900 s for long tasks; `idle-stall` must stay below `deadline`.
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
git clone <repository-url>
cd swarmops
npm install
npm run build
npm link
```

`npm link` puts `swarmops` on your PATH. Once the package is published, `npm install -g swarmops` will replace this step.

Build and test scripts:

```bash
npm run build   # tsc
npm test        # tsc && node --test "test/**/*.test.js"
```

## Quick Start

Four steps on a new machine. The goal: after installing, a single `init` command and a new session picks up the project's "brain" with zero instructions.

1. **Install Node.js ≥ 20.19** (bundled npm included) and verify with `node -v`.

2. **Install the package** (pre-release form):

   ```bash
   git clone <repository-url>
   cd swarmops
   npm install
   npm run build
   npm link
   ```

3. **Register the MCP server with the DSH host**:

   ```bash
   swarmops register            # print the entry and paste it yourself
   swarmops register --write    # or write it directly (asks for confirmation)
   ```

   `--write` backs up the host file, writes UTF-8 without BOM, reads back to verify, and restores the original if anything fails. The entry lives in the host's `cordis.patch.yml`; restart DSH afterwards so the patch layer reloads.

4. **Wire up a project and start a pipeline**:

   ```bash
   cd <your-project>
   swarmops init --guide-to-root
   ```

   This creates `.agents/` (PLAN, PLAYBOOK, handoff directory, audit directory) and appends the agent guide to the project's root `AGENTS.md`. `init` is idempotent: existing files are never overwritten, and the guide section is skipped if already present. Then tell the agent in a new session:

   > Start the pipeline.

   The pipeline then follows: read-and-hold → work order → execution → watch → completion review → handoff archived (see `docs/PLAYBOOK.md`).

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
| `watch` | Reads a DSH session log and reports the six-state verdict. `--once` performs a single check; without it the command watches until `--deadline`. |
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

The MCP server exposes eight tools over stdio:

| Tool | Purpose |
| --- | --- |
| `sessionCreate(workspaceId)` | Open a new session in a workspace. |
| `sessionSelectModel(sessionId, provider, model, reasoningEffort)` | Select the model route for a session. |
| `sessionRename(sessionId, title)` | Rename a session (semantic title contract: `<project>-<batch>-<topic>`). |
| `sessionSetPermission(sessionId, preset)` | Set the permission preset (`read-only`, `workspace-write`, `danger-full-access`) and read it back. |
| `sessionPrompt(sessionId, content, mode?)` | Deliver a message into a session (`mode` defaults to `queue`). |
| `sessionList()` | List all sessions with permission, `modelSelection`, `tokenUsage`, and `contextPressure`. Read-only. |
| `sessionLastReply(sessionId, cwd, sessionDir?)` | Return the last round's assistant bodies and the full `turn/end` reason — including upstream error detail when `kind=error`. Read-only. |
| `sessionWatch(sessionDir, sessionId, cwd, afterSeq?, seqFrom?, seqTo?)` | One-shot log inspection returning the six-state verdict; optional closed range for body retrieval. |

The five write tools (`sessionCreate`, `sessionSelectModel`, `sessionRename`, `sessionSetPermission`, `sessionPrompt`) default to `dry_run: true`, returning a summary of what would happen; only `confirm: true` performs the action. `workspaceId` is always passed in by the caller — the server hard-codes no project.

## Configuration

SwarmOps is configured through environment variables and the host's own config file:

| Variable | Effect |
| --- | --- |
| `SWARMOPS_AUDIT_DIR` | Overrides where audit logs are written (default: under the platform app-data directory, grouped by workspace, rotated daily). |
| `SWARMOPS_SESSIONS_ROOT` | Overrides the DSH sessions root used by `sessionLastReply` to locate a session log automatically. |
| `SWARMOPS_TEMPLATES_DIR` | Overrides the template directory used by `init` (useful for tests or custom scaffolding). |
| `SWARMOPS_HARNESS_LOG` | Overrides the harness log path used to discover the DSH web endpoint. |

The MCP registration entry itself lives in the DSH host's `cordis.patch.yml`; `swarmops register --write` maintains it.

## Docs

- [`docs/PLAYBOOK.md`](docs/PLAYBOOK.md) — the methodology: roles, batch lifecycle, six-state protocol, cursor rules, completion twin gate, watch relay, authorization loop, handoff.
- [`docs/DESIGN-DECISIONS.md`](docs/DESIGN-DECISIONS.md) — the decision ledger (D1–D32): why the package is shaped the way it is, including rejected alternatives.
- [`docs/DEVPLAN.md`](docs/DEVPLAN.md) — development plan and stage history.
- `templates/` — the three templates `init` fills: `PLAN.md.tmpl`, `AGENT_GUIDE.md.tmpl`, `HANDOFF.md.tmpl`.

## Status and scope

Version 0.1.5. The DSH adapter is the only adapter in v1; other platforms are future work. SwarmOps is not published to npm yet, has no CI pipeline, and ships no badges — what you see here is the source of truth.

## License

MIT — see [LICENSE](LICENSE).
