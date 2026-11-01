English | [中文](<ARCHITECTURE-V2.zh-CN.md>)

# Architecture V2: Chinese Framework Draft

> Status: Chapter planning only; body text has not yet been written. This does not replace the existing architecture document.
> Retain this round’s first-version chapter plan, changing only “Where are the boundaries, and what must not be assumed?” to “Capability boundaries: what it can do and what it cannot guarantee.”
> Complete the Chinese version first, then translate it into English after the Chinese text is finalized. No existing documents or other files are modified in this task.

## Chapter Plan

| Order | Suggested title | Purpose of this section | Proposed contents |
|---|---|---|---|
| Opening | What this document helps you understand | Define the scope of the reading | Explain that this document covers product components, role collaboration, task flow, and capability boundaries; link elsewhere for installation, usage, and interface details. |
| 1 | The big picture: where SwarmOps fits | Understand its relationship with the host | One overall architecture diagram showing the relationships among the user, SwarmOps, the host, and model services; clarify which capabilities the host provides and which SwarmOps organizes. |
| 2 | What’s inside | Understand each component’s role | What MCP, the CLI, and skill procedures each do and how they work together; who manages configuration, session logs, and task artifacts. Explain responsibilities first rather than listing source files one by one. |
| 3 | Who does the work, and who makes the decisions? | Understand the division of responsibilities | Responsibilities and handoffs among the user, orchestrator, executor, watcher, and reviewer; distinguish role separation from actual technical isolation. |
| 4 | How does a task travel through the full workflow? | Connect static components into an operational process | The flow from receiving a task and arranging execution through observing status, retrieving results, and checking delivery; show branches for user decisions, execution exceptions, or observation failures. Focus on “how it flows”; leave evidence criteria to the next chapter. |
| 5 | How do tasks, statuses, and results line up? | Understand why “completed” alone is not enough | The distinction among request acceptance, turn completion, artifact delivery, and verification conclusion; how tasks correspond to turns and how to avoid treating another turn’s result or an old file as this delivery. Focus on “how to confirm this is the result of this run”; do not repeat the full workflow. Collect guarantees that cannot be provided in Chapter 6. |
| 6 | Capability boundaries: what it can do and what it cannot guarantee | Avoid misunderstanding the guarantees provided by the architecture | The relationship between independent sessions and shared files, processes, and accounts; the difference between stopping a watcher and stopping a task; describe current integration capabilities separately from future directions. Link out for detailed security and verification information. |
| Closing | Where to go for more detail | Give developers clear reference points | Detailed integration, interface contracts, operating procedures, security information, and verification status; direct readers by question rather than dumping a repository-wide file list. |

## Chapter Asset Plan (Foundation)

> This table records only directions for future diagrams; it does not mean diagrams have been drawn, verified, or approved for publication. No images will be generated, edited, or enabled in this task.

| Chapter | Asset plan | What the diagram should convey |
|---|---|---|
| Opening: What this document helps you understand | No image | Explain the reading scope and links to other documents briefly in text. |
| 1: The big picture: where SwarmOps fits | Add one overall system architecture diagram | Show the relationships among the user, SwarmOps, the host, and model services; include MCP, the CLI, skill procedures, and ownership of logs and artifacts. Use a clear engineering diagram, not a comic posing as technical structure. |
| 2: What’s inside | Reuse the overview diagram from the preceding chapter; draw no additional diagram | Explain component responsibilities alongside the text; do not rearrange the same boxes and create another diagram. |
| 3: Who does the work, and who makes the decisions? | Reuse [the role lineup](<assets/roles-lineup.opt.jpg>) and add role labels | Label the user, orchestrator, executor, and watcher; explain independent review as a responsibility so readers do not think the owl approves or accepts work. |
| 4: How does a task travel through the full workflow? | Adapt the existing [batch flow diagram](<assets/flow-batch-round.zh.png>); do not add a comic on the same topic | Show task flow and branches, distinguishing standby, decision required, candidate delivery, and exceptions. Do not route every terminal state into delivery. Check it against the final actual contract. |
| 5: How do tasks, statuses, and results line up? | No additional diagram; use a comparison table | Distinguish acceptance, turn completion, artifacts, and verification; annotate the task-flow diagram where needed to avoid redundant diagrams. |
| 6: Capability boundaries: what it can do and what it cannot guarantee | Incorporate into the overview diagram; draw no additional diagram | Make shared-file and process boundaries clear; do not depict independent contexts as separate machines or security sandboxes. |
| Closing: Where to go for more detail | No image | Provide references by question; do not make a repository-wide file-tour diagram. |

- This document plans only one new overall system diagram. Reuse and label the role lineup and batch flow diagram as needed; do not expand into more decorative illustrations.
- The overview, role, and task-flow diagrams explain system composition, division of responsibility, and operation respectively; avoid repeating the same layer of information in all three.
- Role labels, technical relationships, and workflow branches must be drawn according to subsequent verification. Intent to reuse does not mean the old diagrams have passed a new technical or publication review.

## Notes for Subsequent Drafting

- Address users and developers who want to understand internal operation. Do not repeat the homepage story or write the installation tutorial again.
- Divide responsibilities with other entry points: the homepage answers “why use it,” the quickstart answers “how to get started,” and the architecture document answers “how it works internally and where the boundaries are.”
- This draft defines only chapter order, reading goals, and content scope; diagrams, interface descriptions, capabilities, and evidence remain to be verified and written.
- Describe current implementation, host-provided capabilities, future directions, and unverified items separately. Do not present a proposed direction as an existing capability or runtime guarantee.
- Whether to merge the existing operating-principles document remains undecided. Saving this framework does not automatically merge, delete, or change any other file.
