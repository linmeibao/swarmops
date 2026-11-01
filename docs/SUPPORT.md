# Support

English | [中文](<SUPPORT.zh-CN.md>)

## Questions and product issues

Use [GitHub Issues](https://github.com/linmeibao/swarmops/issues) as the primary channel for usage questions, reproducible bugs, and feature proposals. Before filing, search existing issues and provide a concise description, relevant version/environment, reproduction steps, and sanitized output where useful.

Do not post credentials, tokens, cookies, login state, raw session logs, private handoffs, host configuration, internal endpoints, or other sensitive data. Redact paths and identifiers when they are not necessary.

## Security concerns

Do not report exploitable vulnerability details in a public issue. The project has not configured a dedicated private security reporting channel. First contact the maintainer to agree on a safe private channel before sharing sensitive details. Do not assume GitHub private vulnerability reporting is enabled. See [SECURITY.md](<SECURITY.md>) for current guidance.

## Response expectations

There is no guaranteed response or resolution time. Issue triage and support depend on maintainer availability. A report is not a promise of a fix, backport, or support for a particular version or environment.

There is no paid support tier, no SLA, no private support inbox and no support chat channel. Do not invent one, and do not assume a private channel exists because a document mentions the maintainer.

## What to include in a report

| Useful | Not useful (and unsafe) |
| --- | --- |
| SwarmOps version, DSH desktop version, Windows build | Screenshots of an entire desktop |
| The exact command or sentence you sent, and the exact `RELAY_*` / error line | Raw session logs or full handoff files |
| Which layer you think failed: host load, MCP tools, skills, CLI, or the model route | Credentials, tokens, cookies, login state |
| What you already checked (preflight output, `swarmops doctor --json`) | A single line saying "it doesn't work" with no version |

**Note on `swarmops doctor`**: it is compiled into `dist/cli.js` — the `doctor` case is registered there — so it runs from the shipped package without building from source. It is read-only: it reports where each path came from and whether it exists, what the host injected, and whether the native dependency loads. It never deletes or rewrites anything.
