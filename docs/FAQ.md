English | [中文](<FAQ.zh-CN.md>)

# SwarmOps FAQ

> Answers reflect the documented v0.1.0 (candidate) source-preview scope; they are not installation or runtime support promises.
>
> **The standard first-run demo has not passed its four-level end-to-end verification.** Limited real-host records exist for a micro-task, `check`/`guide`/empty-argument entries, direct-MCP cases, and a medium single-window write; these do not prove the full GUI slash chain or standard demo.

## Is there a one-sentence first experience?

The documented demo request describes a read-only preflight, one worker window, one independent watcher, and artifact readback. `/swarmops check` and `/swarmops guide` are separate read-only command paths; they create nothing and do not run the demo.

Two limits: the standard demo has **not passed the four-level independent verification**, and the full GUI slash handoff→worker→watcher→readback chain remains unverified. `check`, `guide` and empty-argument command paths have real-host records; separate direct-MCP runs do not count as GUI command execution. Do not read these partial results as a verified standard demo.

## Will it open windows without asking?

No. The first run does a read-only preflight and then states, **once**, everything that will happen: 1 worker window, 1 independent watcher, the exact files that will be written, the model route and possible cost, and the fact that the worker runs with full control. **If a prerequisite is missing, or a fact cannot be verified, it does not open a window**—it names the gap instead.

## Why does it say “not run” instead of “passed”?

Because the states are kept separate on purpose: *visible* / *static check passed* / *missing prerequisite* / *unverifiable* / *not run* / *last real demo passed*. The standard first-run demo has not passed its four-level verification; partial real-host exercises are not shown as that demo passing. `completed` is a turn ending, not acceptance; `accepted` only means the delivery was admitted upstream; a watcher reports, it does not judge.

## Do I need DSH to use SwarmOps?

Yes, for its intended session orchestration. SwarmOps coordinates DSH sessions and uses the host's local session/workspace interfaces; it is not a standalone worker runtime. The only evidence base is Windows desktop DSH. Other operating systems and DSH versions are not verified.

## How is this different from simply opening several windows?

Opening windows creates separate conversations, but does not by itself provide scope gates, a frozen round cursor, an independent read-only watcher, terminal-round retrieval, or candidate-delivery review. SwarmOps documents that coordination and evidence process. Separate conversations are not filesystem, process, account, or permission isolation, and full control is not a security sandbox.

## Is it on npm or in a plugin market?

No. Nothing is published and no market entry has been submitted, so there is no installable listing to point at. The intended primary path is a DSH plugin (one step: MCP server plus the three skills, no manual wiring); the path that works today is source plus manual wiring. There is no `npm install -g swarmops`, no `npx swarmops`, and no `skill install` command—do not assume any of them work. Clean-machine installation and the declared minimum Node.js version are not verified.

## Why do the docs mention commands I cannot run?

A compiled artifact can differ from source, so check which checkout and revision supplied the running package before diagnosing missing commands. The current candidate has been compiled and the host process reloaded, but this does not prove a clean install or GUI end-to-end acceptance. Rebuilding remains a separate authorized step; see [VALIDATION](<VALIDATION.md>) for the evidence layers.

## What does it cost?

Whatever your own model route charges. Every worker and watcher turn is a real model call on your account. SwarmOps supplies no model, proxies none, and will not invent a cost figure.

## Do data or logs leave my machine?

This preview is designed around local DSH session interfaces and local audit/log paths; that is not a blanket guarantee that all data stays local. Audit entries and session/log content can contain sensitive prompts, paths, results, and metadata. Installing a plugin or a package **does** download code over the network, and the native dependency may fetch a prebuilt binary. Keep credentials out of task text, control local access and retention, and do not publish raw handoffs, audits, host configuration, or session dumps. See [SECURITY.md](<../SECURITY.md>).

## What should I check first when something goes wrong?

First identify whether the problem is in the target session or in the watcher/read path. Read the watcher's exact `RELAY_*` outcome and terminal sequence; a read error means “watch failed, target terminal state unknown,” not worker failure. For a terminal round, retrieve the relay-locked sequence range with `sessionTurnRange`, not the latest-only `sessionLastReply`. For delivery uncertainty, inspect session state, the frozen cursor, logs, and existing artifacts before any retry; do not blindly resend. See the [delivery contract](<SESSION-PROMPT-DELIVERY.md>) and [PLAYBOOK](<PLAYBOOK.md>).

## The three skills look like mine, not the plugin's. Is the plugin broken?

Probably not. A user copy in `%USERPROFILE%\.agents\skills\` sits at rank 500 and outranks a bundled copy at rank 600—your copy wins by design, and this repository never overwrites it. Seeing three skills in a list therefore proves nothing about the plugin; the reliable check is the provider's own `readable N/3` line on stderr, which reports the real per-file locator.

## Does a green test run mean the host setup is accepted?

No. The latest full run was **458 tests = 456 pass / 0 fail / 2 skip, exit 0**. The two skips were terminal-file symlink cases blocked by `EPERM`; the initialization timeout root cause remains unidentified. Historical snapshots—459, 456, and 405 tests—are separate runs and must not be merged or substituted for one another. See [VALIDATION](<VALIDATION.md>) for the separately recorded snapshots and limits.

## Is `register --write` safe to run automatically?

Treat registration as experimental. Prefer the `swarmops register` preview and manual review. `--write`/`--force` require explicit authorization and are not a general YAML transaction or lock. A permitted conditional recovery can still exit 1; do not reopen or retry-close, and inspect the actual file and backup after a failure. See [SECURITY.md](<../SECURITY.md#experimental-host-registration--实验性宿主注册>).

## What survives uninstalling?

Removing the plugin removes the bundled skills and the MCP registration. It does not delete your session logs, your `.agents/` material, the demo directories a run created, or any skill copy you made yourself.

## Related docs

[README](<../README.md>) · [Quick start](<QUICKSTART.md>) · [Architecture](<ARCHITECTURE.md>) · [Glossary](<GLOSSARY.md>) · [Validation](<VALIDATION.md>) · [Security](<../SECURITY.md>)
