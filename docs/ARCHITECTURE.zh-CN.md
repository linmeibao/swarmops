[English](<ARCHITECTURE.md>) | 中文

# SwarmOps 架构

> 图为已成文执行合同的示意，不新增任何保证。

## 1. 组件

1. **人类层：**维护者设定范围、作业务决策并最终验收。
2. **调度面：**主对话作为总调度（工头）。
3. 总调度负责开窗、冻结游标、投递任务、分态并收口。
4. **执行面：**DSH 会话承载执行窗 worker 与看守子代理。
5. worker 只做任务单内的工作。
6. 看守以只读方式运行 `swarmops watch --relay`。
7. **证据面：**会话日志由 harness 保存。
8. `.agents/` 中的报告与交接档仅留本机。
9. 运行产物使用任务指定路径；目录不提供沙箱隔离。
10. 维护者授权范围，并回应总调度的决策问题。

<details><summary>Mermaid 源码</summary>

```mermaid
flowchart TB
  subgraph HUMAN["人类层"]
    U["维护者<br>授权范围、业务决策、最终验收"]
  end
  subgraph CTRL["调度面（主对话）"]
    D["总调度（工头）<br>开窗·冻结游标·投递·分态·收口"]
  end
  subgraph EXEC["执行面（DSH 会话）"]
    W["执行窗<br>只做任务单内的活"]
    WV["看守子代理<br>只读：swarmops watch --relay"]
  end
  subgraph EVID["证据面"]
    L["会话日志（harness）"]
    F["报告与交接档（.agents/，仅本机）"]
    T["运行产物（任务指定路径）"]
  end
  U -->|"范围与授权"| D
  D -->|"sessionOpen 先预演后确认"| W
  D -->|"一窗一看守"| WV
  W --> L
  WV -->|"报告状态与边界"| D
  D -->|"sessionTurnRange [冻结值+1, turn_end_seq]"| L
  D --> F
  D --> T
  D -.->|"业务决策回问"| U
```

</details>

关键分界：**看守只读，总调度核验，人做授权。**执行窗有新问题就正文停轮，不在别窗弹卡。

![SwarmOps 角色阵容](<assets/roles-lineup.opt.jpg>)

*角色阵容：维护者、工头（核心）、worker 们与阿鸮看守——翅膀绝不碰键盘。*

![SwarmOps 章节分隔图](<assets/divider-grid.opt.jpg>)

## 2. 一批次的一轮

1. 维护者向总调度给出范围与授权。
2. 总调度通过 `sessionOpen` 开窗，先预演、再确认并逐值回读。
3. 投递前冻结 `afterSeq`（新窗=-1；续轮=`lastSeq`）。
4. 总调度用 `sessionPrompt` 向 worker 投递任务单。
5. 总调度启动一个独立只读看守，使用 `watch --relay`。
6. 总调度交还待命，不轮询。
7. 看守报告对应 `RELAY_*` 结果：终态、挂起/停滞交接、读取失败或时限；仅终态报告提供 `turn_end_seq`。
8. 总调度用 `sessionTurnRange [冻结值+1, turn_end_seq]` 回取锁定轮。
9. `completed` 候选交付需核对轮次、终态、交接，再独立核验文件。
10. 候选交人工审阅；需要决策时由总调度询问维护者。
11. `aborted`、`error` 或非终态原样上报，不自动恢复。
12. 在本机归档交接档。

<details><summary>Mermaid 源码</summary>

```mermaid
sequenceDiagram
  participant U as 维护者
  participant D as 总调度
  participant W as 执行窗
  participant WV as 看守
  participant L as 会话日志
  participant F as 本机交接
  U->>D: 授权范围
  D->>D: sessionOpen：预演→确认→逐值回读
  D->>D: 投递前冻结 afterSeq（新窗=-1 / 续轮=lastSeq）
  D->>W: sessionPrompt 投递任务单
  D->>WV: 派一个只读看守（watch --relay）
  D->>D: 交还待命（不轮询）
  WV->>L: 有界只读接力
  WV-->>D: 报告状态；终态时附区间终点
  D->>L: sessionTurnRange [冻结值+1, turn_end_seq]
  alt completed 且候选交付
    D->>D: 核对轮次、终态与交接
    D->>D: 独立文件核验（指定路径/本轮证据/内容一致）
    D->>U: 候选交人工验收
  else completed 读档待命
    D->>D: 等下一条任务，不造完成交接
  else completed 需决策
    D->>U: 主窗口问人
    U-->>D: 抉择回投
  else aborted / error / 非终态
    D->>U: 原样上报，不自动恢复
  end
  D->>F: 归档（仅本机）
```

</details>

## 3. 状态分层

1. **目标状态：**`TURN_END` 可为 `completed`、`aborted` 或 `error`。
2. `RUNNING` 表示目标仍在运行。
3. `WAITING_START` 表示等待启动。
4. `WAITING_INPUT` 表示等待输入。
5. **收敛与读取层：**`STALLED` 与 `IDLE_STALL` 收敛回总调度。
6. `READ_ERROR` 表示看守读取失败、终态未知。
7. `WAITING_INPUT` 下看守 exit 0 表示交接而非成功，回到总调度。
8. 终态轮验收须有看守报告的 `turn_end_seq`；不为中间态补造终态区间。

<details><summary>Mermaid 源码</summary>

```mermaid
flowchart LR
  subgraph TARGET["目标状态"]
    TE["TURN_END completed | aborted | error"]
    RN["RUNNING"]
    WS["WAITING_START"]
    WI["WAITING_INPUT"]
  end
  subgraph CONV["收敛与读取层"]
    ST["STALLED"]
    IS["IDLE_STALL"]
    RE["READ_ERROR"]
  end
  WI -->|"看守 exit 0 = 交接，不是业务成功"| D2((总调度))
  ST --> D2
  IS --> D2
  RE -->|"报告：看守失败、终态未知"| D2
  TE -->|"核验锁定的终态区间"| D2
```

</details>

图中固化的规则：

1. `completed` 不等于验收通过。
2. `sessionLastReply` 取最新轮；核验 relay 锁定轮必须用 `sessionTurnRange`。
3. 受确认门保护的写工具默认预演；执行时去掉 `dry_run` 并传 `confirm: true`。显式预演优先于确认仅为 `sessionPrompt` 的保证；答卡另有合同。调用方参数不等于人类授权。
4. 同轮答卡与接力不前移游标；文字停轮后的新消息才是新轮。
5. 读取失败必须报“看守失败、终态未知”，不得折算成执行窗结论。
