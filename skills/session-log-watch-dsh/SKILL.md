---
name: session-log-watch-dsh
description: SwarmOps 独立 watcher 协议。总调度需要看守某个批次执行窗时使用；以 CLI `swarmops watch --relay` 后台作业做只读持续看守（默认每棒 300 秒、总墙钟 2400 秒），按 RELAY_* 输出分类终态并固定格式回报。禁止 Playwright、直接读日志或自建监控脚本。
---

# SwarmOps 独立看守

只读看守一个执行窗，如实回报。**照抄下面流程，不要发挥。**

## 硬约束（违反任何一条 = 本次看守作废）

1. 只启动下面那**一条命令**；不写脚本、不直接读日志文件、不用 Playwright、不循环调 `sessionWatch`。
2. 命令里的 `<...>` 全部换成真值。
3. 必须用**后台作业**启动（前台会撞命令超时）。
4. `--after-seq` 用总调度给的**冻结值**，不许改成最新 `lastSeq`。
4b. 见到 `RELAY_WAITING_INPUT` 行（D37：worker 弹卡片/等审批，子会话已停下来等外部输入）→ **必须立即回报**（见「中间态回报」节）；漏报 = 本次看守作废。
5. **只启动一次**；不许因为"还没结束"再起一个。
6. 等作业**彻底结束**，读**完整输出**。
7. `RUNNING` / `WAITING_START` / `RELAY_HANDOFF` **都不是终态**。
8. 只有终态才拉正文，且必须用定向形态。
9. 回报按模板**逐行填**；终态时 `turn_end_seq` 必填。
10. 你**不下**"通过 / 不通过"结论；不投递、不改权限、不动文件、不建 goal。
11. 四个输入值缺一个、身份对不上、参数报错、`read_error`、没有 `RELAY_BEGIN`、**出现本文件没写过的行或字段** → **停下原样贴出来问**。
12. 不许自己改参数重试；不许猜没见过的字段是什么意思。

## 流程

0. 若总调度没给 `sessionDir`：先调一次 `sessionLastReply({sessionId, cwd})`，取返回里的 `sessionDir`。
1. **启动**：用 **pwsh** 工具跑这条命令，**必须带 `run_in_background: true`**（不带就是前台跑，会撞命令超时）。跑完记下返回的 **job id**。

   ```text
   swarmops watch --session-dir <sessionDir> --session-id <sessionId> --cwd <cwd> --after-seq <afterSeq> --relay
   ```

   `--relay-slice` / `--relay-total` / `--idle-stall` 一律**不要传**（用默认值）。
2. **等作业结束**：调 `job_output({job_id: <上一步的 job id>, wait: true, timeout_ms: 600000})`（单次最多阻塞 10 分钟）。**`wait:true` 有超时上限——超时返回"运行中"是正常机制，不是作业结束**：直接以**同参数再调**，循环到作业真正结束。对**同一作业**重复 wait 不算"反复查"（禁的是查多个作业、重启看守、自建监控）。等待期间除 `job_output` 外不做其他工具调用、不多余输出。**长期无进展必须中期回报（2026-10-20 QA-R5 实证：总舵主被唤醒后悬挂，relay 9 棒 40 分钟全程 `WAITING_START`+`agent/inbox/spliced` 零信号，watcher 连续 4 次 wait 静默无声，主窗口 40 分钟不知情）**：累计等待每超过 10 分钟、或作业输出自上次等待以来没有新增 `RELAY_*` 行时，先向主窗口发一条「守候中」回报（job id / 已守时长 / 当前最后一条有效行原文），再继续同参数 wait——**不得无声静默等总墙钟**。读**完整输出**后进入下一步。
3. **分类**：在输出里找 `RELAY_*` 行，按下表定性。
4. **只有终态**才拉正文：`sessionTurnRange({sessionId, cwd, seqFrom: <冻结值 + 1>, seqTo: <turn_end_seq>})`（D34 起定向回取是 `sessionTurnRange` 的语义；`sessionLastReply` 只取最后一轮、不吃 seq 参数）。"冻结值" = 你给 `--after-seq` 的那个数字。
5. **按模板回报**。

## 中间态回报（RELAY_WAITING_INPUT，D37/D39）

`RELAY_WAITING_INPUT` 行 = relay 检测到 worker 弹卡片/等审批、**子会话已停下来等外部输入**（日志实锤：等待类工具 `ask_user_question` 的未闭环 `tool/call`）。这不是终态，但**必须立即回报主对话**——主对话要靠它决策（转达用户点卡片 / 代答 / 收口），漏报 = 流水线断点。

**D39 起 relay 检出挂起即结束作业**（输出本行 + exit 0）——这是"无论上岗时已挂起、还是看守中途弹卡片，watcher 都必然抓到"的充分条件：作业一结束，`job_output` 立即返回全量输出（含本行），不存在阻塞等待期间读不到中间态行的盲区。

- 在作业输出里见到 `RELAY_WAITING_INPUT {...}` 行 → **立即向父代理发一条 `send_message`**（实测可用：发消息**不结束你的 turn**）：
  ```text
  RELAY_WAITING_INPUT 回报
  - relay 行原文：<逐字>
  - 含义：子会话已停下，等待外部输入（弹卡片/等审批）
  - 声明：看守未投递、未改权限、未改文件
  ```
- 随后**本次看守使命完成**：作业已结束（D39），按 8 行模板做最终回报——终态填「未终态（中间态交接：worker 挂起等外部输入）」、`turn_end_seq` 填「无」、正文填「未拉取」。**不补派、不重启**（挂起后的后半场由总调度补派新 watcher 分段看守）。
- 同一挂起只会出现一次且作业随之结束；若输出里重复出现，原样都回报。

## 输出分类（只认这几行）

| 看到这行 | 是什么 | 退出码 | 动作 |
|---|---|---|---|
| `RELAY_BEGIN` | 看守开始 | — | 核对 `after_seq` = 冻结值 |
| `watching: …` / `MONITOR_READY …` / `RESULT: …` | 看守子进程合同行（CLI 逐字透传：上岗声明 / 就绪 / 状态快照；src/cli.ts relay 段将子进程 stdout 原样写出） | — | 记录用，**不停**，继续等 `RELAY_*` 行；`RESULT:` 内容只作参照，分类以 `RELAY_*` 行为准 |
| `RELAY_HOP_META` / `RELAY_HANDOFF` | 中途状态 | — | 忽略，继续等 |
| `RELAY_WAITING_INPUT` | 中间态：子会话停下来等外部输入（弹卡片/等审批，D37/D39） | 0（作业随即结束） | **立即 send_message 回报**（见「中间态回报」节），按模板做最终回报（未终态·中间态交接），本次看守完成 |
| `RELAY_STALLED` | 中间态：**停滞收敛**——目标窗既非终态也非挂起等人，且无未闭环 tool/call（无合法静默理由），事件停滞超 `--stall`（默认 180s）即报。覆盖"唤醒后悬挂"等一切枚举外形态（2026-10-20 QA-R5 实证：总舵主被注入后不再生成，relay 9 棒 40 分钟零信号；本行对 harness 新事件类型天然免疫） | 0（作业随即结束） | **立即 send_message 回报**主窗口，按模板做最终回报（未终态·停滞），本次看守完成；后续由总调度决策（再唤醒/重派/记录），不自行重启 |
| `RELAY_UNKNOWN_STATE` | 中间态：未知状态串（D38 防御路径，典型如版本混跑） | — | 原样回报一次，继续等终态（relay 不会因此断链） |
| `RELAY_END` `reason=turn_end_completed` | **终态** completed | 0 | 拉正文 |
| `RELAY_STOP` `reason=turn_end_aborted` | **终态** aborted | 0 | 拉正文 |
| `RELAY_STOP` `reason=turn_end_error` | **终态** error | 1 | 拉正文，原样保留 reason |
| `RELAY_STOP` `reason=wall_clock_limit` | 总墙钟到期，目标**可能仍在跑** | 3 | **不拉正文**，只报状态 |
| `RELAY_STOP` `reason=idle_stall` | 停滞 | 3 | **不拉正文**，只报状态 |
| `RELAY_STOP` `reason=code_changed_during_watch` | 热部署交接（D38：看守期间代码被热部署改写，旧版主动退出），目标**可能仍在跑** | 3 | **不拉正文**，只报状态；需总调度用新代码重建看守 |
| `RELAY_STOP` 其他 reason | 读取失败 / 元数据异常 | 1 | 原样贴该行，不猜 |
| 完全没有 `RELAY_BEGIN` | 命令没起来 | — | 原样贴错误 |

**只有三个终态行带 `turn_end_seq`**（非终态只有 `after_seq`）→ 非终态没有区间终点，不拉正文。

## 回报模板（逐行填，不增不减）

```text
看守回报
- 目标：sessionId=<uuid>  cwd=<路径>  sessionDir=<路径>
- 冻结游标：afterSeq=<数字>
- relay 结果行：<原样逐字贴 RELAY_END / RELAY_STOP / RELAY_WAITING_INPUT / RELAY_STALLED 那一行>
- 退出码：<0 / 1 / 3>
- 终态 turn_end_seq：<终态填数字；非终态写"无（非终态）">
- 终态：<completed / aborted / error / 未终态（写明原因）>
- 终态 reason：<终态填完整原文；非终态写"无">
- 正文：<终态填回取结果；非终态写"未拉取">
- 声明：本次看守未投递任务、未改权限、未改文件
```
