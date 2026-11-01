English | [中文](<GLOSSARY.zh-CN.md>)

# SwarmOps glossary

> Definitions describe the current documented source-preview contract, not broader platform guarantees.

| Term | One-sentence definition | First appears in |
| --- | --- | --- |
| DSH (DeepSeek Harness) | The desktop host that provides the sessions and MCP integration SwarmOps coordinates. | [README](<../README.md>), opening summary |
| Harness | The host-side runtime and session/log environment; it is not a SwarmOps worker engine. | [ARCHITECTURE](<ARCHITECTURE.md>), Components diagram |
| MCP (Model Context Protocol) | The tool protocol through which the DSH host exposes SwarmOps operations to an assistant. | [README](<../README.md>), “What ships today” |
| CLI | The command-line interface used for local setup, status inspection, and watcher operation. | [README](<../README.md>), “What ships today” |
| cwd | The working-directory path identifying the target project/workspace; it is not a workspace UUID. | [QUICKSTART](<QUICKSTART.md>), Prerequisites |
| Dispatcher / chief | The coordinating role that opens a worker session, freezes the round cursor, delivers the task, classifies the result, and organizes review. | [README](<../README.md>), opening summary |
| Worker session | A DSH conversation context assigned to perform only the task in its authorized scope. | [README](<../README.md>), opening summary |
| Watcher | A separate read-only role that reports observed session state; it does not deliver work or accept files. | [README](<../README.md>), opening summary |
| Frozen cursor (`afterSeq`) | The sequence boundary recorded before delivery: `-1` for a new empty session, or the formally obtained `lastSeq` for a continuation. | [README](<../README.md>), flow diagram |
| Terminal turn / `turn_end_seq` | The completed, aborted, or errored turn's end marker used to bound retrieval of that specific round. | [README](<../README.md>), flow diagram |
| Targeted retrieval (`sessionTurnRange`) | A closed-range read of the relay-locked round, from frozen cursor + 1 through its terminal sequence. | [README](<../README.md>), flow diagram |
| Candidate delivery | A proposed output that still needs current-round handoff, file checks, and authorized review; “completed” alone is not acceptance. | [README](<../README.md>), “Why it exists” |
| Human authorization gate | The actual user's approval for the exact action; a caller flag such as `confirm` or `--yes` is not proof of that approval. | [README](<../README.md>), “Why it exists” |
| `dry_run` | An explicit preview-only setting that prevents execution even when a caller also supplies `confirm: true` for tools with that contract. | [ARCHITECTURE](<ARCHITECTURE.md>), State model rules |
| Handoff | A local report that records the round's status, evidence, changes, and next action for review or continuation. | [README](<../README.md>), flow diagram |
| `.agents/` local material | Project instructions and handoffs that are local-only by default and must not be assumed safe to commit or publish. | [README](<../README.md>), “Non-goals / not implemented” |

## Reading note

The three skills are the executable role contracts: [dispatcher](<../skills/batch-dispatch-dsh/SKILL.md>), [watcher](<../skills/session-log-watch-dsh/SKILL.md>), and [handoff](<../skills/session-handoff/SKILL.md>). This glossary explains vocabulary; it does not replace them.
