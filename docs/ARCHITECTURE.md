# SwarmOps architecture / 架构

> These diagrams describe the documented execution contract; they add no new guarantees. 图为已成文执行合同的示意，不新增任何保证。

## 1. Components / 组件

1. **Human layer / 人类层:** the maintainer sets scope, makes business decisions, and gives final acceptance. / 维护者设定范围、作业务决策并最终验收。
2. **Control plane / 调度面:** the main conversation acts as dispatcher (chief). / 主对话作为总调度（工头）。
3. The dispatcher opens windows, freezes cursors, delivers tasks, classifies results, and closes batches. / 总调度负责开窗、冻结游标、投递任务、分态并收口。
4. **Execution plane / 执行面:** DSH sessions host worker windows and watcher subagents. / DSH 会话承载执行窗 worker 与看守子代理。
5. A worker performs only the work in its task order. / worker 只做任务单内的工作。
6. A watcher runs `swarmops watch --relay` read-only. / 看守以只读方式运行 `swarmops watch --relay`。
7. **Evidence plane / 证据面:** session logs are held by the harness. / 会话日志由 harness 保存。
8. Reports and handoffs in `.agents/` are local-only. / `.agents/` 中的报告与交接档仅留本机。
9. Runtime artifacts belong at the task's explicit target paths; directories do not provide sandbox isolation. / 运行产物使用任务指定路径；目录不提供沙箱隔离。
10. The maintainer authorizes scope and answers decision questions from the dispatcher. / 维护者授权范围，并回应总调度的决策问题。

<details><summary>mermaid source / mermaid 源码</summary>

```mermaid
flowchart TB
  subgraph HUMAN["Human layer / 人类层"]
    U["Maintainer<br>维护者：授权范围、业务决策、最终验收"]
  end
  subgraph CTRL["Control plane / 调度面（主对话）"]
    D["Dispatcher (chief)<br>总调度：开窗·冻结游标·投递·分态·收口"]
  end
  subgraph EXEC["Execution plane / 执行面（DSH 会话）"]
    W["Worker session<br>执行窗：只做任务单内的活"]
    WV["Watcher subagent<br>看守（只读）：swarmops watch --relay"]
  end
  subgraph EVID["Evidence plane / 证据面"]
    L["Session logs<br>会话日志（harness）"]
    F["Reports & handoffs (.agents/, local-only)<br>报告与交接档（本机留存）"]
    T["Runtime artifacts (task paths)<br>运行产物（任务指定路径）"]
  end
  U -->|"scope + authorization<br>范围与授权"| D
  D -->|"sessionOpen preview→confirm<br>先预演后确认"| W
  D -->|"spawn one watcher per window<br>一窗一看守"| WV
  W --> L
  WV -->|"RELAY_* state and boundary<br>报告状态与边界"| D
  D -->|"sessionTurnRange [frozen+1, turn_end_seq]<br>定向回取"| L
  D --> F
  D --> T
  D -.->|"decision questions<br>业务决策回问"| U
```

</details>

Key separation / 关键分界：**the watcher reads, the chief verifies, the human authorizes.** / **看守只读，总调度核验，人做授权。** A worker asking a question stops and surfaces it in its reply; it never pops a decision card in another window. / 执行窗有新问题就正文停轮，不在别窗弹卡。

![SwarmOps roles lineup](<assets/roles-lineup.opt.jpg>)

*The cast: maintainer, dispatcher foreman (core), workers, and the owl watcher — wings never touch keyboards. / 角色阵容：维护者、工头（核心）、worker 们与阿鸮看守——翅膀绝不碰键盘。*

![SwarmOps section divider](<assets/divider-grid.opt.jpg>)

## 2. One batch round / 一批次的一轮

1. The maintainer gives the dispatcher scope and authorization. / 维护者向总调度给出范围与授权。
2. The dispatcher opens a window with `sessionOpen`, previews, confirms, and reads values back. / 总调度通过 `sessionOpen` 开窗，先预演、再确认并逐值回读。
3. Before delivery, freeze `afterSeq` (new window = -1; continuation = `lastSeq`). / 投递前冻结 `afterSeq`（新窗=-1；续轮=`lastSeq`）。
4. The dispatcher sends the task order to the worker with `sessionPrompt`. / 总调度用 `sessionPrompt` 向 worker 投递任务单。
5. The dispatcher starts one independent read-only watcher using `watch --relay`. / 总调度启动一个独立只读看守，使用 `watch --relay`。
6. The dispatcher stands by without polling. / 总调度交还待命，不轮询。
7. The watcher reports the matching `RELAY_*` outcome: a terminal state, input/stall handover, read failure or time limit; only terminal reports supply `turn_end_seq`. / 看守报告对应 RELAY_* 结果：终态、挂起/停滞交接、读取失败或时限；仅终态报告提供 turn_end_seq。
8. The dispatcher retrieves the locked round with `sessionTurnRange [frozen+1, turn_end_seq]`. / 总调度用 `sessionTurnRange [frozen+1, turn_end_seq]` 回取锁定轮。
9. For completed candidate delivery, check round, terminal state, handoff, then independently verify files. / completed 候选交付需核对轮次、终态、交接，再独立核验文件。
10. Deliver candidates to the human for review; ask the human when a decision is needed. / 候选交人工审阅；需要决策时由总调度询问维护者。
11. Report aborted, error, or nonterminal outcomes verbatim; do not auto-recover. / aborted、error 或非终态原样上报，不自动恢复。
12. Archive the handoff locally. / 在本机归档交接档。

<details><summary>mermaid source / mermaid 源码</summary>

```mermaid
sequenceDiagram
  participant U as Maintainer 维护者
  participant D as Dispatcher 总调度
  participant W as Worker 执行窗
  participant WV as Watcher 看守
  participant L as Session logs 会话日志
  participant F as Local handoff 本机交接
  U->>D: scope & authorization 授权范围
  D->>D: sessionOpen preview → confirm → read back values<br>开窗：预演→确认→逐值回读
  D->>D: freeze afterSeq BEFORE delivery (new=-1 / continue=lastSeq)<br>投递前冻结游标（新窗-1 / 续轮=lastSeq）
  D->>W: sessionPrompt task order<br>投递任务单
  D->>WV: one read-only watcher (watch --relay)<br>派一个只读看守
  D->>D: stand by (no polling)<br>交还待命（不轮询）
  WV->>L: bounded read-only relay<br>有界只读接力
  WV-->>D: RELAY_* state; turn_end_seq when terminal<br>报告状态；终态时附区间终点
  D->>L: sessionTurnRange [frozen+1, turn_end_seq]<br>定向回取锁定轮
  alt completed 且候选交付
    D->>D: 3-state check: handoff + file checks<br>三查：轮次/终态/交接落地
    D->>D: independent file acceptance<br>独立文件核验（指定路径/本轮证据/内容一致）
    D->>U: deliver candidates for human review<br>候选交人工验收
  else completed 读档待命
    D->>D: wait for the next task; no delivery yet<br>等下一条任务，不造完成交接
  else completed 需决策
    D->>U: question with options (main window)<br>主窗口问人
    U-->>D: choice → relay back 抉择回投
  else aborted / error / 非终态
    D->>U: report verbatim, no auto-recovery<br>原样上报，不自动恢复
  end
  D->>F: archive handoff (local only) 归档（仅本机）
```

</details>

## 3. State model / 状态分层

1. **Target states / 目标状态:** `TURN_END` may be `completed`, `aborted`, or `error`. / `TURN_END` 可为 `completed`、`aborted` 或 `error`。
2. `RUNNING` is an active target state. / `RUNNING` 表示目标仍在运行。
3. `WAITING_START` means waiting to start. / `WAITING_START` 表示等待启动。
4. `WAITING_INPUT` means waiting for input. / `WAITING_INPUT` 表示等待输入。
5. **Convergence & read layer / 收敛与读取层:** `STALLED` and `IDLE_STALL` converge to the dispatcher. / `STALLED` 与 `IDLE_STALL` 收敛回总调度。
6. `READ_ERROR` reports that watching failed and terminal state is unknown. / `READ_ERROR` 表示看守读取失败、终态未知。
7. `WAITING_INPUT` watcher exit 0 means handover, not success; it returns to the dispatcher. / `WAITING_INPUT` 下看守 exit 0 表示交接而非成功，回到总调度。
8. Terminal-round verification requires the watcher-reported `turn_end_seq`; do not invent a terminal boundary for an intermediate state. / 终态轮验收须有看守报告的 `turn_end_seq`；不为中间态补造终态区间。

<details><summary>mermaid source / mermaid 源码</summary>

```mermaid
flowchart LR
  subgraph TARGET["Target states / 目标状态"]
    TE["TURN_END completed | aborted | error"]
    RN["RUNNING"]
    WS["WAITING_START"]
    WI["WAITING_INPUT"]
  end
  subgraph CONV["Convergence & read layer / 收敛与读取层"]
    ST["STALLED"]
    IS["IDLE_STALL"]
    RE["READ_ERROR"]
  end
  WI -->|"watcher exits 0 = handover, NOT success<br>exit 0 只是交接，不是业务成功"| D2((Dispatcher))
  ST --> D2
  IS --> D2
  RE -->|"report: watch failed, terminal state unknown<br>报看守失败，终态未知"| D2
  TE -->|"verify the locked terminal range<br>核验锁定的终态区间"| D2
```

</details>

Rules the diagrams encode / 图中固化的规则：

1. `completed` ≠ acceptance. / `completed` 不等于验收通过。
2. `sessionLastReply` returns the **latest** round; only `sessionTurnRange` verifies the relay-locked round. / `sessionLastReply` 取最新轮；核验 relay 锁定轮必须用 `sessionTurnRange`。
3. Guarded writes default to preview; remove `dry_run` before executing with `confirm: true`. Only `sessionPrompt` guarantees that explicit `dry_run: true` wins over confirm; `sessionAnswerQuestion` has its own answer contract. Caller flags are not human authorization. / 受确认门保护的写工具默认预演；执行时去掉 dry_run 并传 confirm。显式预演冲突优先仅为 sessionPrompt 的保证；答卡另有合同。参数不证明人类授权。
4. Same-turn card answers and relay hops keep the frozen cursor; a new text message starts a new round. / 同轮答卡与接力不前移游标；文字停轮后的新消息才是新轮。
5. Read failures must be reported as "watch failed, terminal state unknown" — never flattened into a worker verdict. / 读取失败必须报"看守失败、终态未知"，不得折算成执行窗结论。
