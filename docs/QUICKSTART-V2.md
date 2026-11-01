English | [中文](<QUICKSTART-V2.zh-CN.md>)

# Quickstart V2: Chinese Framework Draft

> Status: Chapter planning only; body text has not yet been written. This does not replace the existing quickstart document.
> Reorganize the body based on this framework without being bound by the content or order of the old version; specific steps, commands, examples, and capability descriptions remain to be verified and written.
> Complete the Chinese version first, then translate it into English after the Chinese text is finalized. No existing documents or other files are modified in this task.

## Chapter Plan

| Order | Suggested title | Purpose of this section | Proposed contents |
|---|---|---|---|
| Opening | First, find your starting point | Help different users find the right entry point | Distinguish first-time users, users who have already integrated SwarmOps, and users preparing to use it in practice; tell readers which chapter to start with. |
| 1 | Get these things ready first | Avoid discovering missing prerequisites halfway through | Required environment, accounts, and project preparation, plus points to know in advance. |
| 2 | Connect SwarmOps | Guide users through integration | Based on the actual available state, specify one recommended first-time integration route, its steps, and how to confirm integration is complete. Briefly route users to other methods without presenting multiple parallel tutorials that force newcomers to research and choose first. Do not label an unverified path as proven. |
| 3 | Check first, then start | Help users tell whether they can begin | Readiness checks, what the results mean, and what to do when prerequisites are missing. |
| 4 | Run your first small task | Provide a quick, tangible first experience | A simple task, how to start it, what users will see along the way, and when they may need to respond. A reduced version of the homepage’s representative scenario may be used; the first experience need not run a complete, complex workflow. If the demo is to write one line of text, explain that it checks integration and the delivery chain only; it does not prove complex-task hosting. Add a brief note on adjustment or stopping: where to ask, and how to confirm that the executor actually stopped. Stopping the watcher does not stop execution, and existing changes are not automatically rolled back. Verify the actual entry point; do not promise an immediate stop. |
| 5 | Where are the results, and what counts as done? | Help users obtain results, not merely see “finished” | How to view artifacts and execution conclusions, and understand different outcomes such as completed, blocked, or awaiting a decision. |
| 6 | Adapt it to your own task | Move from trying it out to everyday use | How to describe objectives, scope, and completion criteria, and how to choose tasks suitable for delegation. |
| 7 | Didn’t work? Start here | Give users a path forward when they encounter problems | Common symptoms, troubleshooting directions, necessary reminders, and where to ask for help. |
| Closing | What else can you learn next? | Offer deeper resources to those who need them | Advanced usage, technical references, and support links without interrupting the first-use path. |

## Chapter Asset Plan (Foundation)

> This table records only planned directions for future assets; it does not mean screenshots have been captured or operations verified. No images will be generated, no interface recorded, no GIF processed, and no demo run in this task.

| Chapter | Asset plan | What the image should convey |
|---|---|---|
| Opening: First, find your starting point | No image; use a routing table | Let users who have integrated and those who have not find their starting points directly; do not draw one complicated, oversized flowchart. |
| 1: Get these things ready first | No image; use a checklist | Environment, accounts, workspace, and other prerequisites can be explained in text. |
| 2: Connect SwarmOps | No screenshot planned yet | The integration entry point and body text are not finalized. First establish the actual steps, then decide whether any interface must be explained with a screenshot; do not draw an imagined installation interface in advance. |
| 3: Check first, then start | Add one “readiness check” screenshot | Show the real check entry point and readable results so users can compare and judge whether they are ready, rather than seeing only a green checkmark. |
| 4: Run your first small task | Add one “in progress” screenshot | Show the real task, the executor’s workspace, and progress information; identify which role the current view represents, not merely the window name. |
| 5: Where are the results, and what counts as done? | Add one “result delivery” screenshot | Show the main conversation’s conclusion, artifact entry point, and actual file contents; users should see where the result is, which checks were performed, and whether anything remains outstanding. |
| 6: Adapt it to your own task | No image for now; use a request template | Express the objective, scope, acceptance criteria, and how to handle issues in copyable text first. |
| 7: Didn’t work? Start here | No image for now; use a symptom comparison table | Point users to the smallest useful troubleshooting direction and feedback entry point by symptom; assess a screenshot separately only if an interface issue is genuinely hard to describe in text. |
| Closing: What else can you learn next? | No image | Use brief descriptions and text links for advanced documents and support. |

- This document plans three screenshots of real operations in total, ideally captured during the same task recording as the homepage GIF rather than scheduling three separate demos.
- Screenshots must come from an actually available path. The task, artifact, role, and check results should be readable; necessary privacy handling must not obscure all business content.
- Existing quickstart decorative illustrations are optional alternatives, not evidence of operational steps or successful installation. Do not force them in just to lengthen the page.

## Notes for Subsequent Drafting

- This draft defines chapter order, reading goals, content scope, and asset direction; it does not prefill operational steps, commands, or examples.
- The subsequent body should follow the user’s actual usage sequence and should not require readers to understand internal technical protocols first.
- Available entry points, capability boundaries, and completion criteria in the body must be verified against the actual state at that time. Do not turn framework placeholders into claims of implementation or verification.
