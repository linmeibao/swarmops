# Changelog

English | [中文](<CHANGELOG.zh-CN.md>)

This file records user-facing changes; it is not a release announcement. **The current source version, 0.1.0, is a development candidate and has not been released.**

## [Unreleased]

### Added

- DSH bundle wiring: the host skill provider and stdio MCP client load separately; the three skills ship in the package, while user copies retain priority and are not automatically overwritten or synchronized.
- First-run entry points: `/swarmops check|guide`, the CLI `doctor`, `launcher`, and `firstrun` commands, and the read-only `sessionFirstRunCheck` and `sessionDemoVerify` tools.
- Path-origin diagnostics and a host-runtime startup contract to avoid guessing interpreters from PATH; the peer declaration provides a skills-service compatibility hint, but does not guarantee successful loading or use.

### Changed

- Set 0.1.0 as the first public candidate version. The previously recorded 0.2.0 and 0.1.5 were never-released source candidates; this change is not a rollback of a released version.
- Narrowed `package.files` to the minimum runtime resources and complete root specifications; ordinary explanatory documents, showcase images, and the screenshot index are not included in the package, while the README and source assets remain. This metadata change does not mean an actual package was generated or verified.
- Delivery attempts return a local `requestId` and acceptance state; explicit dry runs take precedence, unknown states do not trigger automatic retries, and audit-failure warnings remain separate from business results. See the [delivery contract](<docs/SESSION-PROMPT-DELIVERY.md>).
- Demo evidence advances strictly in stages: without explicit acceptance or independent correlation it does not advance. The current candidate includes independent-correlation verification code, but the standard four-level real-machine demo verification has not passed; the mere presence of files cannot be claimed as a successful demo.
- Simplified the entry-point explanation to problem, approach, and integration while retaining the comic. Three new marketplace images passed a limited pixel/readability review, not a full copyright or marketplace-eligibility review; the final package manifest, copyright/licensing, and marketplace have not received overall clearance. The original real-machine GIFs remain but are not used on public pages or in the package; two old simulated GIFs were deleted with user confirmation, and `README.zh-CN.md` was changed to text; a new demo will be added later. Planning drafts, old marketplace originals, and unused/unreviewed media are excluded from the package. Simulated animations must not be presented as runtime evidence. Public technical documents have had internal batch identifiers and test logs removed while retaining mechanisms and limitations.
- Enhanced only integration-test diagnostics; no fix is claimed for failures that were not reproduced. The latest tests and skips are consolidated in [validation status](<docs/VALIDATION.md>).

## [0.1.5] — Source developer-preview candidate (unreleased)

- MCP provides session creation, model/permission settings, task delivery, suspended-card replies, filtered session listing, and body retrieval.
- `sessionLastReply` reads the latest turn; `sessionTurnRange` retrieves a specified inclusive range for verifying the turn locked by a watcher.
- The CLI provides `init`, `status`, `watch`, and `register`. The relay is an independent read-only watcher; registration defaults to a preview, and writes use bounded layout edits, backups, and conditional restoration—not a general-purpose YAML transaction or unconditional rollback.
- Provides three skills for dispatch, independent watching, and handoff. `init` generates only a project skeleton; it does not install skills or register MCP.

These are source capability changes; they do not prove the current installation, real-world operation, clean installation, minimum Node.js version, cross-machine use, or support on every platform. See [validation status](<docs/VALIDATION.md>) for specific boundaries.
