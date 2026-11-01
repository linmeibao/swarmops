English | [中文](<SECURITY.zh-CN.md>)

# Security

## Development preview

SwarmOps 0.1.0 is a development candidate and has not been released. The recorded full-suite run for this candidate was **458 tests: 456 passed / 0 failed / 2 skipped, exit 0**. The two skips were caused by `EPERM` when creating symlinks. The initialization timeout's root cause has not been located. Historical test snapshots are separate records and must not be combined. An earlier authorized `npm test` (including tsc) recorded **313 pass / 0 fail / 2 symlink EPERM skips, exit 0**, independently checked from saved evidence by PUBZ. This is not all-branch or real-host acceptance. The Windows desktop DSH layout is the main evidence base; other OS/DSH versions, cold installation and the declared minimum Node.js version are not verified support promises. Publishing, deployment and host changes require separate authorization. See [Validation](<docs/VALIDATION.md>) for the historical runs and unresolved timeout root cause.

## Three risk layers, kept separate

These get conflated constantly, and conflating them produces false assurances.

| Layer | What actually happens | What it is **not** |
| --- | --- | --- |
| **Local control** | SwarmOps drives DSH sessions through the host's local session/workspace interfaces and reads local session logs. New worker windows are fixed to DSH full control (`danger-full-access`). | Not a sandbox, not filesystem/process/account isolation, not a permission boundary between your windows. |
| **Model service** | Every worker and watcher turn is a real model call on the route **you** configured, billed to **you**. | SwarmOps supplies no model, proxies none, caps none, and will not estimate a cost figure. A demo can spend real money. |
| **Install / download** | Installing a plugin or a package fetches code over the network; the native dependency (`@mongodb-js/zstd`) may fetch a prebuilt binary, and a host may require a per-package build approval. **Prebuilt binaries were checked 2026-10-25 for `win32-x64`, `darwin-x64`, `darwin-arm64`, `linux-x64` and `linux-arm64`; `win32-arm64` has none and falls back to a local `node-gyp` build.** | The local control channel being local does **not** make the whole experience offline. Nothing here is a supply-chain audit. |

No claim is made that this is risk-free. It is not.

## Trust boundary

- Intended for a trusted local user and trusted tasks, not hostile multi-tenant execution. Do not give untrusted tasks access to workspaces containing production credentials or valuable data.
- `sessionOpen` currently fixes new sessions to DSH full control (`danger-full-access`). **Full control is not a security sandbox.** A local Windows ACL workaround is not proof that every machine needs this permission; this preview does not change the default.
- Separate conversation contexts and independent watcher roles are **not filesystem, process, account or permission isolation**. Sessions may share files and processes. Prompt rules, path allowlists and role separation are procedural controls, not an OS enforcement boundary.
- `confirm`, `dry_run` and CLI `--yes` are caller-supplied controls, **not proof of human authorization**. Obtain real authorization for the exact action; a previous grant does not authorize unrelated destructive actions, host changes or publication. Pending-card answers require the user's actual choice in the main window; never invent a choice.

## Local access, audit and publication

The MCP server uses local DSH discovery/authentication and session APIs; the CLI reads host configuration and session logs. Audit records may include prompt previews, paths and error/result metadata; DSH/harness logs and session bodies may contain sensitive information. Keyword redaction is not a general secret detector. Keep credentials out of task text and manage local access/retention yourself.

**`.agents/` is local-only material, not for Git/publication.** `init` does not automatically edit the consuming project's `.gitignore`; check tracking and ignore rules manually. Do not publish raw handoffs, audit files, host configs, session dumps, tokens, cookies or login state. Review both candidate content and reachable history before publication; no complete secret/history/dependency audit or legal clearance is claimed here.

## Experimental host registration

**Prefer `swarmops register` preview and manual review. Batch-B safety code and isolated tests have limited independent static review and suite evidence (313 pass / 0 fail / 2 skips, exit 0), not all-branch or real-host acceptance or deployment.** The candidate requires stable regular files and strict UTF-8, preserves valid U+FFFD, local line endings and unchanged bytes, creates a unique `wx` backup and closes/read-checks it, then uses the same fd with explicit-position short-write loops, truncate and complete byte/identity verification. Preview/skip/refusal need no usable server; an actual write must validate the server. Suite evidence is bounded to the recorded cases, not every branch or a live host.

Only a complete write plus successful truncate, followed by an ordinary post-read error, allows one conditional restore after renewed stable checks of the same identity/metadata and complete pending bytes; compare the trusted post snapshot as well when available. Restore success still exits 1. Partial write/truncate errors, conflict, instability, disappearance or uncertain identity prohibit recovery; do not reopen or retry-close. **Not a lock, CAS, transaction, unconditional rollback or fsync/power-loss guarantee.** TOCTOU, invisible same-byte ABA and hostile ancestor/path replacement remain limitations; without a trusted post snapshot, recovery still depends on no concurrent writer. Backup checks do not protect against later backup tampering or disk damage. Do not auto-write a live shared configuration; inspect actual scene and backup after failure. See [Validation](<docs/VALIDATION.md>).

The full run preceded the documentation/ignore-only closeout; no product/test source changed and no tests or compilation were rerun afterward. The current scope is own-source GitHub publication without node_modules/dist. Missing evidence for 19 cross-platform optional packages and native embedded licenses/NOTICE is a future bundled-distribution gate, not a demonstrated current source-repository violation. Historical machine/identity footprints and old CGNAT sample provenance still need maintainer confirmation; no history acceptance or rewrite is implied.

## Lifecycle: update, disable, uninstall

Nothing here is verified on a second machine. What each action is **supposed** to leave behind:

| Action | Removed | Kept |
| --- | --- | --- |
| **Disable the plugin** | The bundled skill provider (rank 600) and the MCP tool surface | Installed package files; your session logs; `.agents/`; demo output directories; any skill copy you made yourself |
| **Update** | Nothing is auto-updated; installing a different version replaces the package | Your data as above. Version-to-version differences are **not** documented yet, because no second version exists |
| **Uninstall** | The package, the bundled skills, the MCP registration entry | Session logs, `.agents/` material, demo directories, user-made skill copies, and any local audit files |

**Not promised**: cache cleanup is not guaranteed; a user copy that shadows the bundled skills is *not* removed by uninstalling; there is no "clean uninstall" claim, because no uninstall has been executed on a clean machine.

**Do not delete** session logs, `.agents/` material or demo directories to "clean up" — they are the evidence a batch was actually run.

## Reporting security issues

**No private security reporting channel is configured yet.** First contact the maintainer to agree on a safe private channel before sending vulnerability details or sensitive material. Do not assume GitHub private vulnerability reporting is enabled. No private email, response SLA or supported-version security maintenance commitment is offered. Public issues are for sanitized functional reports only; do not include exploitable details, credentials, internal endpoints or raw logs. If credentials may have leaked, arrange revocation/rotation with their owner instead of posting their values.
