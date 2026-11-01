English | [中文](<ARCHITECTURE.zh-CN.md>)

# SwarmOps architecture

> These diagrams describe the documented execution contract; they add no new guarantees.

## 1. Components

1. **Human layer:** the maintainer sets scope, makes business decisions, and gives final acceptance.
2. **Control plane:** the main conversation acts as dispatcher (chief).
3. The dispatcher opens windows, freezes cursors, delivers tasks, classifies results, and closes batches.
4. **Execution plane:** DSH sessions host worker windows and watcher subagents.
5. A worker performs only the work in its task order.
6. A watcher runs `swarmops watch --relay` read-only.
7. **Evidence plane:** session logs are held by the harness.
8. Reports and handoffs in `.agents/` are local-only.
9. Runtime artifacts belong at the task's explicit target paths; directories do not provide sandbox isolation.
10. The maintainer authorizes scope and answers decision questions from the dispatcher.

<details><summary>Mermaid source</summary>

```mermaid
flowchart TB
  subgraph HUMAN["Human layer"]
    U["Maintainer<br>scope, business decisions, final acceptance"]
  end
  subgraph CTRL["Control plane (main conversation)"]
    D["Dispatcher (chief)<br>open windows · freeze cursors · deliver · classify · close"]
  end
  subgraph EXEC["Execution plane (DSH sessions)"]
    W["Worker session<br>task-order scope only"]
    WV["Watcher subagent<br>read-only: swarmops watch --relay"]
  end
  subgraph EVID["Evidence plane"]
    L["Session logs (harness)"]
    F["Reports & handoffs (.agents/, local-only)"]
    T["Runtime artifacts (task paths)"]
  end
  U -->|"scope + authorization"| D
  D -->|"sessionOpen preview→confirm"| W
  D -->|"one watcher per window"| WV
  W --> L
  WV -->|"RELAY_* state and boundary"| D
  D -->|"sessionTurnRange [frozen+1, turn_end_seq]"| L
  D --> F
  D --> T
  D -.->|"decision questions"| U
```

</details>

Key separation: **the watcher reads, the chief verifies, the human authorizes.** A worker asking a question stops and surfaces it in its reply; it never pops a decision card in another window.

![SwarmOps roles lineup](<assets/roles-lineup.opt.jpg>)

*The cast: maintainer, dispatcher foreman (core), workers, and the owl watcher — wings never touch keyboards.*

![SwarmOps section divider](<assets/divider-grid.opt.jpg>)

## 2. One batch round

1. The maintainer gives the dispatcher scope and authorization.
2. The dispatcher opens a window with `sessionOpen`, previews, confirms, and reads values back.
3. Before delivery, freeze `afterSeq` (new window = -1; continuation = `lastSeq`).
4. The dispatcher sends the task order to the worker with `sessionPrompt`.
5. The dispatcher starts one independent read-only watcher using `watch --relay`.
6. The dispatcher stands by without polling.
7. The watcher reports the matching `RELAY_*` outcome: a terminal state, input/stall handover, read failure or time limit; only terminal reports supply `turn_end_seq`.
8. The dispatcher retrieves the locked round with `sessionTurnRange [frozen+1, turn_end_seq]`.
9. For completed candidate delivery, check round, terminal state, handoff, then independently verify files.
10. Deliver candidates to the human for review; ask the human when a decision is needed.
11. Report aborted, error, or nonterminal outcomes verbatim; do not auto-recover.
12. Archive the handoff locally.

<details><summary>Mermaid source</summary>

```mermaid
sequenceDiagram
  participant U as Maintainer
  participant D as Dispatcher
  participant W as Worker
  participant WV as Watcher
  participant L as Session logs
  participant F as Local handoff
  U->>D: scope & authorization
  D->>D: sessionOpen preview → confirm → read back values
  D->>D: freeze afterSeq BEFORE delivery (new=-1 / continue=lastSeq)
  D->>W: sessionPrompt task order
  D->>WV: one read-only watcher (watch --relay)
  D->>D: stand by (no polling)
  WV->>L: bounded read-only relay
  WV-->>D: RELAY_* state; turn_end_seq when terminal
  D->>L: sessionTurnRange [frozen+1, turn_end_seq]
  alt completed candidate delivery
    D->>D: check round, terminal state, handoff
    D->>D: independently verify files (path, current-round evidence, content)
    D->>U: deliver candidates for human review
  else completed read-and-hold
    D->>D: wait for next task; no handoff yet
  else completed; decision needed
    D->>U: question with options in main window
    U-->>D: choice → relay back
  else aborted / error / nonterminal
    D->>U: report verbatim; no auto-recovery
  end
  D->>F: archive handoff (local only)
```

</details>

## 3. State model

1. **Target states:** `TURN_END` may be `completed`, `aborted`, or `error`.
2. `RUNNING` is an active target state.
3. `WAITING_START` means waiting to start.
4. `WAITING_INPUT` means waiting for input.
5. **Convergence and read layer:** `STALLED` and `IDLE_STALL` converge to the dispatcher.
6. `READ_ERROR` reports that watching failed and terminal state is unknown.
7. A watcher exit code of 0 for `WAITING_INPUT` means handover, not success; it returns to the dispatcher.
8. Terminal-round verification requires the watcher-reported `turn_end_seq`; do not invent a terminal boundary for an intermediate state.

<details><summary>Mermaid source</summary>

```mermaid
flowchart LR
  subgraph TARGET["Target states"]
    TE["TURN_END completed | aborted | error"]
    RN["RUNNING"]
    WS["WAITING_START"]
    WI["WAITING_INPUT"]
  end
  subgraph CONV["Convergence and read layer"]
    ST["STALLED"]
    IS["IDLE_STALL"]
    RE["READ_ERROR"]
  end
  WI -->|"watcher exits 0 = handover, NOT success"| D2((Dispatcher))
  ST --> D2
  IS --> D2
  RE -->|"report: watch failed, terminal state unknown"| D2
  TE -->|"verify the locked terminal range"| D2
```

</details>

Rules the diagrams encode:

1. `completed` does not mean accepted.
2. `sessionLastReply` returns the **latest** round; only `sessionTurnRange` verifies the relay-locked round.
3. Guarded writes default to preview; remove `dry_run` before executing with `confirm: true`. Only `sessionPrompt` guarantees that explicit `dry_run: true` wins over confirm; `sessionAnswerQuestion` has its own answer contract. Caller flags are not human authorization.
4. Same-turn card answers and relay hops keep the frozen cursor; a new text message starts a new round.
5. Read failures must be reported as “watch failed, terminal state unknown”—never flattened into a worker verdict.
