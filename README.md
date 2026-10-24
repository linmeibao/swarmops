# SwarmOps

English | [简体中文](<README.zh-CN.md>)

![SwarmOps banner: a watchful guardian eye over glowing agent session panels](<docs/assets/banner-hero-v3.png>)

**Governance for multi-session agent pipelines on DSH (DeepSeek Harness):** a dispatcher that opens worker sessions, independent watchers that read — never judge — execution logs, and handoffs that keep the evidence of every batch traceable.

![Six-panel batch round: authorize → open window → execute → watch → verify → accept](<docs/assets/batch-round-strip.png>)

*The batch round in six panels: authorize → open window → execute → watch → verify → accept. / 六格看懂一个批次：授权→开窗→执行→看守→核验→验收。*

![Real DSH UI: a dispatcher session opens a worker window, freezes the cursor, delivers the task order, dispatches a watcher, and answers a decision card without stopping the pipeline](<docs/assets/demo-real-s2.gif>)

*Recorded from the live DSH interface, not a mockup. Three real sessions are visible at once: the **dispatcher** (main pane — resolves the workspace, opens a worker window, freezes `afterSeq=-1`, delivers the task order, dispatches a watcher), the **watcher** (the subagent dropdown — reads the execution log and reports `RELAY_WAITING_INPUT`), and the **worker** (the child session — parks on a decision card, then writes the chosen file once answered). Other project groups in the sidebar are blurred. Playback is sped up 6×. / 真机录屏，非仿制。三个真实会话同屏可见：**总调度**（主区域——解析工作区、开执行窗、冻结 `afterSeq=-1`、投递任务单、派看守）、**看守**（子代理下拉——只读执行日志并报 `RELAY_WAITING_INPUT`）、**worker**（子会话——挂在决策卡上，应答后才落盘）。侧边栏其他项目组已打码，画面 6 倍速播放。*

![One batch round as a comic flowchart: authorize → dispatch → execute → watch → classify → verify → archive → next batch](<docs/assets/flow-comic-round.png>)

*One batch round end to end. The watcher reads, the chief verifies, the human authorizes. / 一个批次的一轮全貌：看守只读，总调度核验，人做授权。*

<details><summary>mermaid source（renders on github.com）/ mermaid 源码</summary>

```mermaid
flowchart LR
  H[Human maintainer<br>authorizes scope] --> D
  D[Dispatcher<br>one batch = one window] -->|sessionOpen preview→confirm| W[Worker session]
  W -->|task + evidence| T[Turn ends<br>completed / aborted / error]
  S[Independent watcher<br>watch --relay, read-only] --> T
  T --> R[Targeted retrieval<br>sessionTurnRange frozen+1 → turn_end_seq]
  R --> C{Classify}
  C -->|read-and-hold| W2[Wait for orders]
  C -->|needs decision| H2[Human decides]
  C -->|candidate delivery| V[Handoff + file checks<br>independent review]
  V --> A[Local archive<br>not committed]
  A --> N[Next batch]
```

</details>

**0.1.5 · GitHub source development preview only.** The second authorized `npm test` (including tsc) recorded **315 tests = 313 pass / 0 fail / 2 symlink EPERM skips, exit 0**; the saved evidence was independently checked. The two skips are symlink-creation cases blocked by the environment (EPERM), not passes. Capabilities without runtime evidence in this preview are **not-run**. This is not all-branch or real-host acceptance, and no deployment has been performed. The evidence base is Windows desktop DSH; other OS/DSH versions, cold installation and the declared minimum Node.js version are not verified support promises. No npm/npx distribution is available. Publication and deployment require separate authorization. See [Validation](<docs/VALIDATION.md>).

## Why it exists

Agent swarms fail in predictable ways: a window drifts off-scope, a "completed" turn is treated as acceptance, evidence lives only in a chat log. SwarmOps is the **governance layer** that makes those failure modes explicit and checkable:

- **Authorization gates** — previews before writes; `confirm`/`--yes` flags are caller controls, never proof a human approved. A decision card can be answered programmatically without stopping the pipeline: ![Card answer demo](<docs/assets/demo-card-answer.gif>)
- **Frozen cursors** — every delivery is anchored to a round cursor so log retrieval is reproducible.
- **Independent watchers** — a separate read-only agent reports terminal state; it does not grade deliverables.
- **Stop-the-line rules** — nonterminal states, read failures and unknown deliveries halt the pipeline instead of being papered over.
- **Candidate delivery checks** — report + handoff + independent file verification before a batch counts as closed.

It is not a workflow DSL or a worker runtime. Every worker is a plain DSH session; the product is the discipline around them.

## The cast / 角色阵容

![SwarmOps cast: the maintainer, the dispatcher foreman robot (core), worker robots, and the owl watcher](<docs/assets/roles-lineup.png>)

*The maintainer authorizes, the dispatcher foreman runs the batch, workers execute in their sessions, and the owl watcher only looks — wings never touch keyboards. / 维护者授权，工头跑批次，worker 在各自会话里干活，阿鸮看守只看不动手——翅膀绝不碰键盘。*

## Quick start / 快速开始

![Six-step quick-start path: build → register → status → deploy skills → init → first watch](<docs/assets/quickstart-step-strip.png>)

*The foreman leads the six-step setup path; the owl takes the final watch. / 工头带 you 走完六步接入，最后一棒交给阿鸮看守。*

Build the source tree:

```bash
git clone https://github.com/linmeibao/swarmops.git && cd swarmops && npm install && npm run build
```

Preview the MCP registration entry; this default command writes nothing:

```bash
swarmops register
```

Read session status for a recognized workspace:

```bash
swarmops status --cwd <project-root>
```

Create the target project's guide skeleton:

```bash
swarmops init <project-root> --guide-to-root
```

Skills are manually copied as a three-directory set; see [QUICKSTART step 4](<docs/QUICKSTART.md#4-deploy-the-three-skills-manually--手工部署三件套>).

## A 30-second example / 30 秒小例子

Run a single read-only diagnostic against a session log:

```bash
swarmops watch --session-dir <dir> --session-id <id> --cwd <root> --after-seq -1 --once
```

Schematic output / 示意输出：

```text
RELAY_BEGIN
RESULT: waited=...s TURN_END kind=completed at=... seq=N
RELAY_END
```

<details><summary>▶ See it move (CLI demo) / 观看动图演示</summary>

![CLI watch demo](<docs/assets/demo-cli-watch.gif>)

*Real `swarmops watch --once` output rhythm, simulated data. / 真实 `swarmops watch --once` 的输出节奏，数据为模拟。*

</details>

## Current execution entry

The executable contracts are the three skills: [batch-dispatch-dsh](<skills/batch-dispatch-dsh/SKILL.md>) (dispatcher), [session-log-watch-dsh](<skills/session-log-watch-dsh/SKILL.md>) (watcher), and [session-handoff](<skills/session-handoff/SKILL.md>) (handoff). Load the appropriate skill for each role. [PLAYBOOK](<docs/PLAYBOOK.md>) explains principles; it is not a replacement execution contract. A project PLAN defines batch scope, not new authority to act.

## What ships today (v0.1.5, source preview)

| Surface | What you get |
| --- | --- |
| **10 MCP tools** | `sessionOpen`, `sessionCreate`, `sessionSelectModel`, `sessionRename`, `sessionSetPermission`, `sessionPrompt`, `sessionAnswerQuestion`, `sessionList`, `sessionLastReply`, `sessionTurnRange` (+ hidden `sessionWatch`) |
| **4 CLI commands** | `init`, `status`, `watch`, `register` |
| **3 skills** (source of truth) | [batch-dispatch-dsh](<skills/batch-dispatch-dsh/SKILL.md>) · [session-log-watch-dsh](<skills/session-log-watch-dsh/SKILL.md>) · [session-handoff](<skills/session-handoff/SKILL.md>) |
| **Docs** | [PLAYBOOK](<docs/PLAYBOOK.md>) principles · [delivery contract](<docs/SESSION-PROMPT-DELIVERY.md>) · [validation](<docs/VALIDATION.md>) · [security](<SECURITY.md>) · [architecture](<docs/ARCHITECTURE.md>) · [quick start](<docs/QUICKSTART.md>) · [demo recording](<docs/DEMO-RECORDING.md>) · [glossary](<docs/GLOSSARY.md>) · [FAQ](<docs/FAQ.md>) |

**Execution status:** the authorized full suite (including `tsc`) recorded **315 tests = 313 pass / 0 fail / 2 skips, exit 0**; the two skips are symlink-creation cases blocked by the environment (EPERM), not passes. Capabilities without runtime evidence in this preview are **not-run**. The registration safety candidate is authored and suite-tested but not all-branch or real-host acceptance, and no deployment has been performed: recovery, when admitted, still exits 1 and never reopens or retry-closes. An earlier 283-test run (280 pass / 1 fail / 2 skips, exit 1) remains historical evidence; its timeout root cause was never diagnosed, and the later pass does not claim to fix it. Evidence base is Windows desktop DSH — cold install, minimum Node version and other platforms are **not** verified. See [Validation](<docs/VALIDATION.md>).

## Non-goals / not implemented

No npm/npx distribution, no `skill install` command, no plugin marketplace, no CI pipeline, no stable-release guarantee. New sessions run with DSH full control; **full control is not a security sandbox** — separate contexts are not filesystem, process, account or permission isolation. `.agents/` material stays local and out of the repository.

![Divider: two lanes of agent session panels connected by glowing pipeline lines](<docs/assets/divider-grid.png>)

## Get started

See [QUICKSTART](<docs/QUICKSTART.md>) (English / 简体中文) for the source-build path, and [ARCHITECTURE](<docs/ARCHITECTURE.md>) for how dispatcher, watcher and acceptance gates fit together. Terminology is in the [glossary](<docs/GLOSSARY.md>); common questions in the [FAQ](<docs/FAQ.md>).

Contributions follow [CONTRIBUTING](<CONTRIBUTING.md>) and the [code of conduct](<CODE_OF_CONDUCT.md>). For usage questions and known issues see [SUPPORT](<SUPPORT.md>); the changelog is in [CHANGELOG](<CHANGELOG.md>).

## License

MIT — [LICENSE](<LICENSE>), 2026 linmeibao.
