---
name: session-log-watch-dsh
description: SwarmOps 内部独立 watcher，由总调度按需加载，不要求用户先学两个 skill；用户只说「用SwarmOps…」先走总调度自然入口。已获真实目标/游标/完整命令后，以后台 CLI watch --relay 只读看守冻结后的首终态（默认每棒 300 秒、总墙钟 2400 秒），按 RELAY_* 与原生作业证据回报。禁止 Playwright、直接读日志或自建监控脚本。
---

# SwarmOps 独立看守

只读看守一个执行窗，如实回报。由看守子代理自行加载本 skill，父会话不需先加载全文。服务端 `watcherTask` 只是任务单，不证明已派发或原生作业已启动；加载后按同回包的冻结值、shell 与原样命令执行。**照抄下面流程，不要发挥。**

## 硬约束（违反任何一条 = 本次看守作废）

1. 只启动下面那**一条命令**；不写脚本、不直接读日志文件、不用 Playwright、不循环调 `sessionWatch`。
2. 命令里的 `<...>` 全部换成真值；**`<launcher>` 必须用总调度给的那一串**，不许自己拼路径、不许改成裸 `swarmops`。
3. 必须用**后台作业**启动（前台会撞命令超时）。
4. `--after-seq` 用总调度给的**冻结值**，不许改成最新 `lastSeq`。
4b. 见到 `RELAY_WAITING_INPUT` 行（D37：worker 弹卡片/等审批，子会话已停下来等外部输入）→ **必须立即回报**（见「中间态回报」节）；漏报 = 本次看守作废。
5. **只启动一次**；不许因为"还没结束"再起一个。
6. 等作业**彻底结束**，读**完整输出**；不妨碍每次 `job_output` 返回时按下文回报已可见的中间态。
7. `RUNNING` / `WAITING_START` / `RELAY_HANDOFF` **都不是终态**。
8. 只有终态才拉正文，且必须用定向形态。
9. 回报按模板**逐行填**；终态时 `turn_end_seq` 必填。
10. 你**不下**"通过 / 不通过"结论；不投递、不改权限、不动文件、不建 goal。
11. 四个输入值缺一个、身份对不上、参数报错、`read_error`、没有 `RELAY_BEGIN`、**出现本文件没写过的行或字段** → **停下原样贴出来向总调度报告并请示**，不自行解释或恢复；下文精确定义的 stderr 诊断和 `RELAY_UNKNOWN_STATE` 各按其合同处理，不属未定义协议。其他未知协议行/异常仍须显性报告，不得泛化豁免。
12. 不许自己改参数重试；不许猜没见过的字段是什么意思。

## 流程

**支持边界**：worker 的完全控制不证明 watcher 的权限同样可用。遇 `grantWrite` / Win32 5 / sandbox 或管道拒绝，保留错误并停止，禁止自行提权、修 ACL、换通道绕过或静默免除看守；只读回取不是独立看守。当前尚未重新验证受限权限组合，不能称根因已修。

`RELAY_BEGIN` 新增 `started_at_ms`（同机毫秒时间戳）是已定义字段：独立核验用它拒绝 worker 终态后的回放冒充事前看守。旧版本无此字段仍可观察状态，但不能据此通过新版完整演示核验。

**完整命令**：优先使用 `sessionPrompt.watcherCommand` 和同一结果的 `watcherShell`，否则使用同一安装的 `swarmops launcher --json` 返回的 `command` 与 `shell`。这是**整条后台命令**，已经含 `watch`、全部参数及所属 shell 所需的等待/退出处理；不得再追加 `watch`、参数或漏掉结尾。必须在总调度的子代理任务单中逐字给出，供独立关联核对。`shell=powershell` 用原生 `pwsh`，`shell=posix-sh` 用原生 `bash`；不能把 POSIX 命令交给 PowerShell，也不能要求用户另外安装 PowerShell。shell 或对应原生工具无法核实时，停报缺项，不猜工具或自建替代脚本。

0. 若总调度没给 `sessionDir`：先调一次 `sessionLastReply({sessionId, cwd})`，取返回里的 `sessionDir`。
1. **启动**：按上述可信 shell 用 **pwsh 或 bash** 工具跑这条命令，调用形状均为 `{command: <整条命令>, run_in_background: true}`，只传业务参数。**必须带 `run_in_background: true`**（不带就是前台跑，会撞命令超时）。记下工具真实返回的 **job id**（Windows 示例 `pwsh-42`，Mac 示例 `bash-02e816ab80424a10`）；不能自己拼 ID，不能拿 watcher 会话 UUID 代替。

   ```text
   <watchCommand：插件输出的整条后台命令，原样执行>
   ```

   **`<launcher>` 由总调度在任务单里给出，不许自己拼**（OB2.3/OB2.4）。它形如
   `"<宿主可执行文件>" "<包内 dist/cli.js>"`，通常还带 `ELECTRON_RUN_AS_NODE=1` 与宿主定位变量前缀。
   原因：本机可用的裸 `swarmops` 依赖开发机装了全局命令并把目录放进 PATH；用户把插件装进
   profile 后，**任意工作区并不保证 PATH 上有 `swarmops`**，裸命令会直接找不到。插件侧用
   `swarmops doctor` / `swarmops launcher` 算出这条带引号的绝对路径命令，交给 watcher 原样使用。
   裸 `swarmops watch ...` 只在"总调度明确说明该环境已确认有全局命令"时才用；任务单没给
   `<launcher>` 也**不要猜路径**——按硬约束 11 停下报告。

   `--relay-slice` / `--relay-total` / `--idle-stall` 一律**不要传**（用默认值）。
2. **等作业结束**：调 `job_output({job_id: <上一步的 job id>, wait: true, timeout_ms: 600000})`（单次最多阻塞 10 分钟）。**`wait:true` 有超时上限——超时返回"运行中"是正常机制，不是作业结束**：直接以**同参数再调**，循环到作业真正结束。对**同一作业**重复 wait 不算"反复查"（禁的是查多个作业、重启看守、自建监控）。等待期间只调同一作业的 `job_output`；**例外仅限本规程要求的 `send_message` 中间态/异常/守候中回报**，发完继续等原 job，不多余输出、不做其他操作。每次 `job_output` 返回（含超时仍运行中）先检查可见输出：若见到已定义的 `RELAY_UNKNOWN_STATE` 行，按原文向主窗口 `send_message` 回报一次，再以同参数等原 job；同一行在后续累计输出中重现不重复通知，不同原文分别保留。若直到作业结束才可见，则附终报，不补称已提前通知。**只承诺返回时可见即报，不承诺实时可见**；不为提前发现而缩短 wait、短轮询、增设第二作业或读取日志。**长期无进展必须中期回报（2026-10-20 QA-R5 实证：总舵主被唤醒后悬挂，relay 9 棒 40 分钟全程 `WAITING_START`+`agent/inbox/spliced` 零信号，watcher 连续 4 次 wait 静默无声，主窗口 40 分钟不知情）**：累计等待每超过 10 分钟、或作业输出自上次等待以来没有新增 `RELAY_*` 行时，先向主窗口发一条「守候中」回报（job id / 已守时长 / 当前最后一条有效行原文），再继续同参数 wait——**不得无声静默等总墙钟**。读**完整输出**后进入下一步。
3. **结束后完整分类**：按下文区分协议行、stderr 诊断与未知异常，再按表中 `RELAY_*` 行定性；不取代第 2 步每次返回时的可见中间态回报。
4. **只有终态**才拉正文：`sessionTurnRange({sessionId, cwd, seqFrom: <冻结值 + 1>, seqTo: <turn_end_seq>})`（D34 起定向回取是 `sessionTurnRange` 的语义；`sessionLastReply` 只取最后一轮、不吃 seq 参数）。"冻结值" = 你给 `--after-seq` 的那个数字。
5. **按模板回报**。终报注明真实原生 job id（不是 watcherSessionId）；向原生父代理通道回报，不猜父 ID。父会话仍须独立 `sessionTurnRange` 验收，看守回取正文不代替主窗核验。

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

## 首次演示的看守（OB3.5，2026-10-25 立）

演示批次与普通批次**同一条看守命令、同一套分类**，只有两点补充：

1. **产物不是你的事**：worker 写不写 `hello.txt`、内容对不对，由主窗用 `sessionDemoVerify`
   从磁盘核；你**不**读产物、不判断成败、不在回报里写"通过/不通过"（硬约束 10 照旧）。
2. **你的回报要能被对进证据阶梯**：终态时除 8 行模板外，`turn_end_seq` 就是主窗
   `sessionDemoVerify({turnEndSeq, turnEndKind})` 的入参，所以**必须填准**
   （终态填数字，非终态写"无（非终态）"）。填错会让主窗核到上一轮或核不成。

**停看守 ≠ 停业务**：本作业结束（墙钟到期/停滞/被叫停）只说明**看守**停了，
目标会话可能仍在跑。回报里必须照实写"目标可能仍在跑"，不许写成"任务已停止/已完成"；
主窗要用**同一冻结游标**补派新看守时，游标不前移、不重新冻结。

**watcher 进程自身失联同样适用"看守失败 ≠ 会话终态"（2026-10-26 A02 实证）**：watcher 中途死掉、未留终报时，总调度应以 `sessionLastReply` / `sessionTurnRange` 直核目标窗终态并验收磁盘产物；轮已终态的**不为它重挂看守**，未终态的按未终态流程处理。实证：看守死后目标窗实际已 completed 且交付完好，主窗直核兜底未受影响。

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

## stderr 诊断（不属 RELAY_* 协议行）

**边界来源：用户 2026-10-22 纠正 R7 误判**（已知非致命诊断 ≠ 需用户拍板）。watcher 侧只负责如实记录；调度侧「授权内常规运行判断自行处理、不新增人工审批」的分流口径见 `batch-dispatch-dsh` skill 的「主窗口决策转问」节首段，此处引用不复述。

Mac 原生 bash 工具已观察到的单行诊断：`bash: warning: setlocale: LC_ALL: cannot change locale (C.UTF-8): No such file or directory`。只对这一行逐字匹配时，保留原文、继续等同一作业，不自行改 locale/环境或重启；仍必须由原生 job 退出状态及 RELAY 行核对结果，不以该警告覆盖非零退出或协议错误。其他 locale 警告（包括 Perl 多行诊断）不自动套用。

另只认下列 UNDICI 两行——**逐字**，且必须成对紧邻出现（警告行 + 紧随其后的 trace-warnings 提示行）：

```text
(node:<pid>) [UNDICI-EHPA] Warning: EnvHttpProxyAgent is experimental, expect them to change at any time.
(Use `<可执行名> --trace-warnings ...` to show where the warning was created)
```

提示行的可执行名随 argv0 变化（实测 relay 子进程为 `node`、harness 进程内为 `DSH Desktop`）：按实际输出识别，只要 `--trace-warnings ...` 与 `to show where the warning was created` 部分一致即为同一条已知提示，**不因可执行名不同就判为未知变体**；警告行本身仍须逐字一致。

1. **只记录、继续原作业**：原样保留该两行在输出里，继续等原 job；不重启看守、不改任何命令参数、不抑制/重定向/过滤 stderr、不因此结束或另起作业。
2. **不改变分类与退出码**：它不是 `RELAY_*` 协议行，不是 RELAY 终态，不改变退出码含义；**不得**用它解释、覆盖或洗白真实非零退出、`error` / `aborted` 终态、`RELAY_STALLED` 停滞或任何其他异常。
3. **其他 stderr 不在此列**：堆栈、真实错误、未见过的警告、`<pid>` 形态之外的变体、只有警告行而缺紧邻 trace 提示行 —— 都不适用本节，一律回到硬约束第 11 条**原样显性报告并请示**。**唯一兜底**：Node 的 trace 提示行每进程只打印一次，故同一进程第二次发同警告时合法地没有提示行——若**同一输出块**（同一次 `job_output` 返回的完整输出）**此前已出现过**该逐字警告行 + 紧邻 trace 提示行，则随后同一警告即便缺提示行，也按同一已知诊断仅记录、继续原作业，不再请示。该兜底以块内既有成对实证为唯一前提，**不得**扩展到其他警告、其他 pid 形态或其他异常。
4. **不扩权**：本节只加"已知行仅记录"这一条，**不新增其他豁免、不放宽任何既有硬约束**（第 5 条只启动一次、第 11 条停下报告、第 12 条不改参数重试等照旧）。

## 回报模板（逐行填，不增不减）

```text
看守回报
- 目标：sessionId=<uuid>  cwd=<路径>  sessionDir=<路径>
- 冻结游标：afterSeq=<数字>
- 原生作业：job id=<工具真实返回值>；不是 watcherSessionId
- relay 结果行：<原样逐字贴 RELAY_END / RELAY_STOP / RELAY_WAITING_INPUT / RELAY_STALLED 那一行>
- 退出码：<0 / 1 / 3>
- 终态 turn_end_seq：<终态填数字；非终态写"无（非终态）">
- 终态：<completed / aborted / error / 未终态（写明原因）>
- 终态 reason：<终态填完整原文；非终态写"无">
- 正文：<终态填回取结果；非终态写"未拉取">
- 声明：本次看守未投递任务、未改权限、未改文件
```
