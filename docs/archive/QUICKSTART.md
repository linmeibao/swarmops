English | [中文](<QUICKSTART.zh-CN.md>)

# SwarmOps quick start

Development candidate v0.1.0, not publicly released; see [current validation status](<../VALIDATION.md>).

## 0. Which path are you on?

| Situation | Next step |
| --- | --- |
| DSH bundle or MCP + three skills already wired | Do not reinstall; start with §1 preflight |
| Installing or contributing from source | Read prerequisites (§2), then build and wire (§3–6) |
| Waiting for a published plugin | No npm, Release or market entry yet |

MCP connection and DSH session control are separate: another client can connect to the stdio server, but the backend still requires DSH. This is not native OpenCode scheduling, nor proof of loading inside an OpenCode instance.

## 1. First run (path A)

**For an already wired installation only.** Start with a read-only preflight: “Check SwarmOps prerequisites in this workspace; open no window and write no file.” If ready, use the demo request below.

```text
Run a SwarmOps demo batch in this workspace: create a new demo directory,
have one worker window write "Hello from SwarmOps", dispatch an independent
watcher to follow it, then come back here, verify the file and give me a link
to the result. Do not overwrite anything; state permissions and write targets first.
```

In DSH, `/swarmops check` inspects and `/swarmops guide` explains without writing or opening windows; these paths have real-host records, as does the empty-argument entry. The full GUI slash handoff→worker→watcher→readback chain remains unverified. The MCP alternative is `sessionFirstRunCheck`.

What happens next:

1. **Preflight, read-only** — session, workspace, model route, bundled skills, where the demo would land, and whether Git would see it. Missing prerequisite or unverifiable fact ⇒ **no window is opened**; you get the specific gap.
2. **One briefing** — 1 worker window, 1 independent watcher, the exact files written, the model route and its cost, and that the worker runs with full control. After that, it does not ask at every step.
3. **Execute + independent watch**, then the main window reads the artifact back from disk.
4. **Four-level evidence ladder** — `accepted` → `completed` → candidate delivery → verified. Only level 4 may be called “this demo passed.”

Where it lands:

```text
<cwd>\.agents\demo\<runId>\hello.txt          content is exactly "Hello from SwarmOps"
<cwd>\.agents\session\handoff-<date>-SwarmOps-demo-<runId>.md
```

The preflight generates `runId` and exact paths. Reuse neither an existing directory nor an invented identifier. The demo does not overwrite, delete, initialize the project, edit root instructions, copy skills or change Git tracking.

**Verification boundary:** this standard fixed-`runId` demo has not passed real four-level end-to-end verification. The current candidate contains independent correlation code, but code presence is not real-host verification. Each upgrade requires explicit `accepted` plus complete evidence for the same worker and frozen turn range. `unknown`/`null` stay pending; a `rejected`/terminal-state conflict requires investigation, never automatic resending.

For another small task, print the built-in documentation tidy-up, read-only review or serial-task templates, including scope and acceptance rules:

```bash
node dist/cli.js firstrun templates
node dist/cli.js firstrun plan --cwd .   # plan only; no writes
```

A later demo uses a new `runId` and directory. Parallel windows are not the default.

---

## 2. Before you start

- Windows DSH Desktop; other OS/DSH combinations are unverified.
- Node.js declares `>=20.19.0`; that minimum is not verified.
- A writable project recognized by DSH as a workspace.
- A working model route and paying account in DSH.
- Network access for downloads and model calls.

## 3. Path C: build from source

**Source path**

```bash
git clone https://github.com/linmeibao/swarmops.git
cd swarmops
npm install
npm run build        # tsc → dist/
```

Use `node dist/cli.js <args>` from this repository; no global install is needed. Do not assume the unpublished `npm install -g swarmops` or `npx swarmops` works.

## 4. Registration preview (zero write)

The commands below run from the source repository after building. Use the matching build, not an old installed artifact.

```bash
node dist/cli.js register
```

Preview does not write host configuration. Check the absolute interpreter/server paths and target DSH profile, then apply the entry through the host's configuration workflow. Experimental `--write` is not a transaction, lock or reliable rollback; avoid concurrent config edits and inspect the file and backup on failure.

### DSH bundle

The existing bundle wires `swarmops/dsh` (host skill provider) and `@deepseek-ai/dsh-mcp-client` (stdio client) separately. Do not duplicate the manual MCP entry when using it; tools appearing does not prove skills loaded. See [packaging](<../PLUGIN-PACKAGING.md>).

<a id="mcp-client"></a>

### Other MCP clients

Use the client's existing **local stdio server** configuration, mapping these fields into its own schema; this is not a client-specific configuration file.

| Field | Value |
| --- | --- |
| `command` | Absolute path to your Node.js executable |
| `args` | One argument: the absolute path to `dist/mcp/server.js` under this source build |
| `env.DSH_HOME` | The target DSH harness root |
| `env.DSH_PROFILE_DIR` | The target DSH profile directory |
| `env.DSH_PROFILE` | The matching profile name |

Keep paths with spaces as single arguments. Use no credentials in these fields. Node needs no `ELECTRON_RUN_AS_NODE`; the Desktop-executable path needs `1`, as set by the bundle.

After loading, locate `sessionList` and `sessionFirstRunCheck` in **that client's** tool list. Make a read-only `sessionList` call with your DSH workspace `cwd` and check the reply. A standalone handshake or tool list does not prove in-client integration.

DSH must be running, recognize the workspace and supply the model route. The controlled sessions remain DSH sessions, not native OpenCode sessions.

## 5. Verify the CLI against a recognized workspace

```bash
node dist/cli.js status --cwd <project-root>   # lists sessions filtered by that cwd
```

`status` is read-only; it does not register anything.

## 6. Manual wiring of the three skills

This step is for manual wiring only. The DSH bundle provider instead reads the three skills from its installed package, without copying into your user directory. Copy the three skill directories, keeping the same revision:

```text
skills/batch-dispatch-dsh/      →  %USERPROFILE%\.agents\skills\batch-dispatch-dsh\
skills/session-log-watch-dsh/   →  %USERPROFILE%\.agents\skills\session-log-watch-dsh\
skills/session-handoff/         →  %USERPROFILE%\.agents\skills\session-handoff\
```

Check each copied skill against the same repository revision, then confirm actual host loading. Matching `Get-FileHash <SKILL.md> -Algorithm SHA256` values prove equality, not loading. User copies override bundled copies; installing the bundle does not update your manual copies.

![Decorative comic strip: several foreman robots along a path with a magnifying glass, a document, check-marked blocks and scaffolding, while the owl watcher stands at the right with binoculars](<assets/quickstart-step-strip.opt.jpg>)

*Manual-path illustration only, not an installation result or a numbered procedure.*

## 7. Scaffold a target project

```bash
node dist/cli.js init <project-root> --guide-to-root
```

- `init` fills bundled templates, keeps unknown business placeholders for manual editing, and never overwrites existing files (re-entry fills gaps only).
- It installs no skills and registers no MCP server; **it does not modify the project's `.gitignore`** — check tracking/ignore policy yourself. `.agents/` material stays local.

## 8. First watch (optional diagnostic)

```bash
node dist/cli.js watch --session-dir <session-dir> --session-id <session-id> --cwd <project-root> --after-seq -1 --once
```

`--once` is a single read-only diagnostic. Persistent pipeline watching belongs to an **independent watcher** running `--relay` (per the `session-log-watch-dsh` skill), not to your main conversation.

For a continuous watcher, obtain an absolute-path launcher rather than relying on a globally installed command:

```bash
node dist/cli.js launcher --session-dir <session-dir> --session-id <session-id> --cwd <project-root> --after-seq <frozen-cursor>
```

This prints, but does not execute, the command for the independent watcher. Missing session identity or frozen boundary means stop, not guess. Read the returned status, not just the exit code; see [PLAYBOOK](<../PLAYBOOK.md#3-state-model>).

## 9. Limits and troubleshooting

- **Not verified:** clean installation, minimum Node.js, other OS/DSH versions and cross-machine operation. Development candidate; see [current validation status](<../VALIDATION.md>).
- **Missing tools:** inspect start errors, interpreter and server paths. Protocol is on stdout, diagnostics on stderr. `node dist/cli.js doctor` reports path sources and native dependency availability; keep raw output private.
- **Unknown state:** a watcher read failure does not prove worker failure; an unknown delivery must not be blindly resent.
- **Update/remove:** change the connection you actually configured; no auto-update channel. Logs, local `.agents/` material and manual skill copies remain separate from the bundle.

### Permissions and cost

Workers currently run with DSH full control (`danger-full-access`), not a sandbox. Separate contexts do not isolate files, processes or accounts: use trusted tasks and non-overlapping write scopes. Worker and watcher model calls use your route and account; SwarmOps supplies no model. Downloads and model calls require network access.

Stay within authorized scope; caller flags (`confirm`, `dry_run`, `--yes`) are not human authorization. See [SECURITY](<../SECURITY.md>) for registration and reporting boundaries, [FAQ](<../FAQ.md>) for help, and [CONTRIBUTING](<../CONTRIBUTING.md>) for contribution steps.

![Decorative divider: three worker robots carrying panels toward a foreman robot holding a green panel, with the owl watcher on a stand holding up a status readout](<assets/divider-grid.opt.jpg>)

*Decorative only — it carries no step. The watcher's sign is a status readout, not an approval mark: the watcher reports state, it does not grade the work.*
