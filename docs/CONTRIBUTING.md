# Contributing

English | [中文](<CONTRIBUTING.zh-CN.md>)

> Adopted 2026-10-24 as the project's official contribution guide.

## Ways to contribute

- Start with a GitHub Issue to describe a bug, proposal, or question. For substantial changes, discuss the scope and acceptance criteria before implementation.
- Fork the repository, create a focused branch from the appropriate base, and keep the change limited to its stated purpose.
- Make the change, add or update relevant documentation and tests where appropriate, then open a pull request (PR) describing the motivation, scope, risks, and evidence.
- Do not include unrelated files, generated artifacts, private handoffs, audit records, host configuration, session dumps, credentials, cookies, or login state.

## Commit messages

Use the project Conventional Commits style:

```text
<type>(<scope>): <English phrase>（中文描述）
```

Use a standard type such as `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `perf`, `build`, or `ci`; use a lowercase English scope such as `mcp`, `cli`, `docs`, `adapters`, `skill`, or `project`. Keep the English phrase concise. Put batch identifiers and verified test counts, if any, in the Chinese description and identify the evidence layer. Never report an unrun test as passing. Keep body bullets concise, one item per line.

The project commit identity uses **Alfred <getanny@163.com>**. Commit-message files must be UTF-8 without BOM; use `git commit -F <message-file>` where applicable. This specifies project style; it does not authorize anyone to commit or push on another person's behalf.

## Local development

The package declares Node.js `>=20.19.0`; that minimum version and cross-platform support have not been independently established. From a clean checkout, the expected contributor commands are:

```bash
npm install
npm run build
npm test
```

`npm run build` runs TypeScript compilation. `npm test` also compiles before running `node:test`. These commands are guidance, not evidence that they have been run for a particular change. Report the exact command, environment, exit status, and result; distinguish static inspection, compilation, automated tests, and real-host checks. Do not imply that a successful local test proves deployment or host acceptance.

## Known source/artifact gap (check before you debug)

`dist/` in the repository is **older than `src/`** and `.gitignore` excludes `dist/`, so a fresh clone has no compiled output at all until you run `npm run build`. Concretely, as of this writing the compiled tree is missing:

| Missing from the compiled tree | Present in `src/` |
| --- | --- |
| `dist/host/commands.js` | `src/host/commands.ts` — the `/swarmops check|guide` command |
| `firstrun`, `doctor`, `launcher` CLI subcommands | `src/cli.ts` |
| `sessionFirstRunCheck`, `sessionDemoVerify` tools | `src/mcp/server.ts` |

If a feature "does nothing" on a tree you did not build, check whether you built it before assuming a bug. Do not report a behavioural finding from a stale `dist/`.

## Testing discipline

- Run the targeted test file for the area you changed before asking anyone to look at it; a full-suite run is a separate, explicitly authorized step in this project.
- Never present a passing count from a different run, and never merge counts from different runs into one number.
- A skipped test is not a pass. `EPERM` symlink skips are reported as skips.
- If a change touches `src/`, the compiled artifact is now stale — say so in the PR rather than implying the change is live.

## Documentation and images

- Do not delete image sources. If an asset needs different framing, add a derivative next to the original with a clear suffix (`.opt.jpg`, `.numbered.zh.jpg`) and reference the derivative; the original stays.
- Every image needs alt text describing what is actually in it, plus a text equivalent for anything the image carries as information. A reader without images must be able to complete the same steps.
- Never present a mockup or a simulated panel as real UI. If a recording is simulated, label it at the point of use, not in a footnote.
- Market screenshots are declared in `screenshots.json` so the order is fixed; keep the paths relative and inside the repository, and redact session ids, local paths and model routes before adding one.

## Pull-request expectations

A PR should include:

- A concise problem statement, proposed change, and scope/compatibility notes.
- Tests or documentation updated where relevant, with exact commands and results.
- An explicit evidence layer for each claim (for example: authored, static review, build/type-check, automated test, or real-host observation). Give counts only when actually produced by the stated run; disclose skips and failures.
- Any remaining limitations, untested paths, or manual follow-up. Do not inflate pass counts, merge evidence from different runs, or claim root-cause repair without evidence.

## Safety and privacy boundaries

- Do not make unauthorized writes to host configuration, live/shared configuration, or another user's environment. Preview and inspect proposed configuration changes; obtain explicit authorization for any actual write.
- Do not publish sensitive logs, raw session bodies, private handoffs, audit files, host configuration, credentials, tokens, cookies, login state, internal endpoints, or exploitable vulnerability details.
- If a report may contain sensitive security details, follow [SECURITY.md](<SECURITY.md>) and first contact the maintainer to agree on a private channel. Do not assume a private reporting feature is enabled.
- Be candid about limitations and stop when authorization or evidence is missing.
