---
name: batch-dispatch-dsh
description: DSH + SwarmOps MCP 多会话批次总调度。用户要求批次派发、流水线推进或继续下一批时使用；用 SwarmOps MCP 开窗、设模型权限、冻结游标、投递任务，再派独立 watcher（CLI watch --relay）看守，随后立即交还主对话待命。默认串行；用户明示授权并行时按 skill 内「并行模式」节执行。不使用 Playwright 开仓。
---

# SwarmOps 总调度

只调度，不执行。**照下面流程表从上到下做，不要发挥、不要跳步、不要自己加步骤。**

> 表里的 `sessionXxx(...)` = MCP 工具 `mcp__swarmops__sessionXxx`；`todo_write` / `subagent` = DSH 内置工具。

## 硬约束（违反任何一条 = 本批作废）

1. **默认串行**：一次只开一扇窗；收口前不开第二个会话。**例外**：用户明示授权并行时（明确要求多个批次"同时 / 并发 / 一起"跑），按下方「并行模式」节执行——并行是流水线的一等模式，不是偏离标准。授权口径存疑（只说"跑几个场景"未说同时）→ 按串行，或先问清。与 AGENTS.md 三.9 同口径（实证先例：2026-10-19 B3+B4、B5+B6、三场景 B12/B13/B14 并发）。
2. 写类工具：先 `dry_run: true` 看摘要，再 `confirm: true`；返回里没有 `executed: true` = **没执行**。**例外（F02，2026-10-19 QA-M1 修复）**：`sessionAnswerQuestion` 没有 `dry_run` / `confirm` 门，也不返回 `executed`——用户选择已在主窗口取得（授权门：严禁未问即投、严禁替用户选）后**直接调用**；成功判据 = 返回 `answered: true`（附 `eventId`），再以 watcher 后续证据确认 worker 被唤醒；**禁因未见 `executed: true` 重复回投**（`eventId` 一次性，重复回投属二次消耗/报错）。
3. 投递**之前**必须写下 `afterSeq = <数字>`；冻结后整轮不改。**游标口径（F05，2026-10-20 QA-M2 修复）**：答卡回投（`sessionAnswerQuestion`）**不改游标**——worker 被唤醒后与原轮同一 turn，续用原冻结值（同轮答卡场景下 watch 按挂起点分段时，观察起点可晚于本轮 turn/start，但验收区间不变）；文字停轮后再投新消息（`sessionPrompt`）= **新轮**，按流程表第 3 步"续轮 = 上轮 `lastSeq`"重新冻结。不统一改为最新 seq 或固定 `-1`；不得跨过未解挂起另取区间。
4. `workspaceId` **不传**：建窗只传 `cwd`（调用方所在工作区路径），UUID 由 server 按 cwd 本地解析（缓存 → GUI 排序表桥接）；解析失败 server 会显式报错并带修复指引——**停下报告**，不自己猜 UUID、不从 `sessionList`/标题/最近会话推测。
5. 一窗只派**一个** watcher；不 sleep、不轮询、不自己读日志。
6. `turn/end completed` **不是**验收通过。
7. 返回值对不上表里的"过关证据"、工具报错、或关键值拿不到 → **停下报告**；不跳步、不重投。
8. 模板里的 `<...>` 必须换成真值才能发出。
9. 不确定就问用户；不 commit / push / 删除 / 动生产。
10. 开窗**不传权限**：`sessionOpen` 无 `preset` 参数，server 固定把新窗设为完全控制（`danger-full-access`，常量默认）——2026-10-18 实测 `workspace-write` 会使沙箱 `grantWrite` ACL 授予被系统拒（Win32 5）、worker 的 pwsh 通道全瘫。确需其他权限只有用户点名，事后用零件 `sessionSetPermission` 改。
11. **你想做的事不在本流程表里** → 停下问用户，不要自己加步骤。

## 并行模式（仅用户明示授权时）

用户明示授权并行时，串行硬约束对当批解除，但必须**同时**满足以下五条（缺一条 = 回退串行或停下报告）：

1. **每窗独立 watcher**：一窗一个 subagent，各带本窗 `sessionId` / `cwd` / `sessionDir` / 冻结值，按 `session-log-watch-dsh` 执行；watcher 之间互不代理、互不合并回报。**并发水位对齐（2026-10-19 优化，源于总舵主实测：≤2 默认水位曾把第三个并行窗的 watcher 挤成等待）**：用户明示授权并行时，watcher 子代理总数随并行窗数放开，不受 AGENTS.md 三.9 默认 ≤2 水位约束——该默认水位只约束未获并行授权时的后台子代理；并行授权情形下 watcher 是例定的组成部分（三.9 例外条件本身含"每窗配独立 watcher"），不是额外并发。
2. **每窗权限独立**：`sessionOpen` 固定 `danger-full-access`（D36 常量），不因并行放宽；每窗回读核验 permission。
3. **主对话不阻塞**：watcher 全部后台作业 + `send_message` 回报；派完即交还待命，不 sleep、不轮询、不阻塞等结果。
4. **每窗独立走流程表 1–6 步**：各自预演→确认、各自冻游标（新空窗 = `-1`）、各自投递、各自派 watcher；窗口可以连开，但每窗"allStepsCompleted + sessionId + sessionDir + 冻结值"四证据齐全才算开成。
5. **铁律不因并行放宽**：决策点仍须主窗口问用户、拿到选择才回投（严禁未问即投、严禁替用户选）；生产批次 worker 禁弹卡片；收口三查逐窗做；多窗同时挂起/停下时，可一次问清用户多个选择，再分别回投。

## goal 预算估算（总对话自设，勿拍脑袋）

`create_goal` 的 `max_goal_rounds` 按链路估，不按"场景数 × 2"（2026-10-19 优化，源于总舵主实测：设 6 轮跑三场景并行，被 round-limit blocked，活干完 goal 却没收口）：

- 每个执行窗预留 **4–6 轮**：开窗 → 投递 → 挂起/停下回报 → 问用户+回投 → 唤醒后回报 → 收口（无交互的纯执行窗可压到 2–3 轮）；
- 预算 = 各窗估算之和 **+ 2 轮缓冲**（用户追问、补派 watcher、复核返工）；
- 拿不准就**不设** `max_goal_rounds`（该参数 optional）——靠 watcher 终态自然收尾；goal 是防跑飞的护栏，不是任务清单；
- 被 round-limit blocked ≠ 活干完：先 `update_goal` 修正预算或补记状态，再继续；**不得要求用户发口令关闭 goal**（实证：总舵主 seq382 让用户回复"关闭目标"才肯收尾，又多一层多余交互）。

## 流程表

| # | 动作 | 调用 | 过关证据 |
|---|---|---|---|
| 1 | 建任务面板 | `todo_write`，条目照第 2–6 步列 | 面板列出本批条目 |
| 2 | 开窗到可用 | 按下方模板调 `sessionOpen`，先 `dry_run: true` 看摘要，再同参数改 `confirm: true` | `allStepsCompleted: true`，且 `sessionId` / `cwd` / `permission` / `modelSelection.next` 四值与本次请求一致（核验口径见第 2 步模板节）；缺值或冲突 = 未验证，停下报告，不投任务 |
| 3 | 冻游标 | 写下 `afterSeq` 的数字：新空窗 = `-1`，续轮 = 上轮 `lastSeq` | 手里有这个数字 |
| 4 | 投递 | `sessionPrompt({sessionId: "<id>", content: "<任务单>", mode: "queue", confirm: true})` | `executed: true`，且返回里有 `sessionDir` |
| 5 | 派看守 | 用 **subagent** 起**一个**子代理，`prompt` 里给 `sessionId` / `cwd` / `sessionDir` / 冻结值，并要求它按 `session-log-watch-dsh` 执行 | 拿到 subagent id |
| 6 | 交还待命 | — | 本轮结束；禁止阻塞等结果 |

**第 2 步模板（逐行填，别漏参数）**——它一次做完「开窗 + 改名 + 设模型 + 设权限 + 回读核验」：

```text
sessionOpen({
  cwd: "<调用方所在工作区路径>",
  title: "<项目>-<批次>-<主题>",
  provider: "<用户点名值，或主会话（=本会话）lastUsed.provider>",
  model: "<用户点名值，或主会话（=本会话）lastUsed.model>",
  reasoningEffort: "<用户点名值，或主会话（=本会话）lastUsed.reasoningEffort>",
  dry_run: true
})
```

预演看过摘要后，把 `dry_run: true` 换成 `confirm: true`、其余参数不动，再调一次。

- `cwd` = 本会话所在工作区路径（`sessionList` 每条自带 cwd，可自查确认）；`workspaceId` 不传（server 解析）。
- 三个模型字段：**主会话 = 当前会话（你自己）**。取值路径按序：① 用户/任务已点名配置（QA 批次、复现场境）→ 直接用点名值；② 未能点名 → 从 `sessionList` 找本会话条目，取其 `modelSelection.lastUsed` 原样照抄；③ 无法确认哪条是本会话（列表无 self 标识、多条近似、`lastUsed` 为 null）→ **视为关键值拿不到，停下报告**。**严禁从 `sessionList` 首条或任何非本人会话取配置**（2026-10-19 QA-R3-P1 实证：总舵主误用列表首条——恰是 QA 观察者会话的 `modelreply/step-5-preview/max`——开出四窗并连踩四轮阻塞；列表首条是"最近更新的会话"，不是"主会话"）。
- 权限**不传**：`sessionOpen` 无 `preset` 参数，server 固定把新窗设为完全控制（`danger-full-access`；2026-10-18 实测 `workspace-write` 在本机触发沙箱 `grantWrite` 失败、pwsh 全瘫）。确需其他权限只有用户点名，事后用零件 `sessionSetPermission` 改。
- 若返回 `allStepsCompleted: false`，看 `failedStep` 停在哪，**停下报告**，不要重开一扇窗掩盖。
- **开窗过关 = 值一致，不是字段存在（F01，2026-10-19 QA-M1 修复）**：`allStepsCompleted: true` 且字段齐，只证明四步调用未抛错。投任务前逐项核对：`sessionId` 非空；`cwd` = 本会话 cwd；`permission` = `danger-full-access`；`modelSelection.next` 的 `provider` / `model` / `reasoningEffort` = 本次请求值（主会话 `modelSelection.lastUsed` 照抄值或用户点名值）。**缺值或冲突 → 记未验证、停下报告、不投任务**；不重开窗掩盖，不无限重发设置命令。
- **实际路由以 `lastUsed` 核（F01）**：请求值与 `modelSelection.next` 都只是配置/意图，不是执行事实；运行开始后（该窗有 `lastUsed` 投影时）用 `sessionList` 回核其 `modelSelection.lastUsed` = 预期 provider / model / effort，对不上 → 停下报告。

**第 4 步特例**：若投的是交接 skill 的冷启动提示词（末句"先什么都不要操作，等我发话"），worker 会停住待命，这是正常的——**在同一个会话**再投一次任务单，两轮同属本批。

## 投递给 worker 的正文模板

```text
你只执行本批「<批次编号-主题>」，不是总调度；不得自行调度下一批、创建其他执行会话、派 watcher 或创建 goal。

目标：<单一目标>
允许改动：<文件或目录白名单——每个文件路径必须写全（相对项目根，如 tmp/drill-sX/xxx.txt），禁写裸文件名；裸名会按 worker 的 cwd 解析，2026-10-19 QA-R3-P2 实证：任务单写"summary.txt"被 worker 按 cwd 写进仓库根，目标文件零改动而自报"已写入">
验证方式：<必须执行的命令或检查——含"落笔前解析目标路径，与同批日志文件所在目录核对，不一致先停下确认">
验收标准：<可判定的通过条件>
决策询问方式（铁律）：需要用户决策时，**禁止调用 ask_user_question 弹卡片**——必须在你的回复正文里写明问题与选项，然后结束本轮停下待命；决策由主对话在主窗口向用户询问后，以新一轮消息回投给你。弹卡片会把用户拖到你的会话窗口手动点选，是放错位置的交互（2026-10-19 B5 实战教训，用户明令禁止）。
补充（D40，2026-10-19）：若复现场景或用户点名需要 worker 弹卡片，主对话已有程序化闭环通道——`sessionAnswerQuestion`（经 remote.mux 事件流取挂起 eventId，POST `$events/result` 回传，harness 兑现 tool/result 唤醒 worker turn）。**调用前仍须在主窗口问过用户并拿到选择——严禁未问即投、严禁替用户选。**
补充（2026-10-20 QA-R1-P2 实证）：确需 worker 弹卡片时，任务单**必须指派卡片 question id**（句式："问题 id 必须为 `<调度方指派值>`"，建议 `<批次缩写>-choice`），选项 label 以任务单为准——worker 卡片 id 没有任何回读通道可获取（relay 行不含 id、sessionTurnRange/LastReply 只回正文不含 tool/call 参数、调度禁读日志），不指派 = 回投断链、批次卡死等人工（实证：S2/S3 两窗因此干等约 15 分钟）。回投时用调度方指派 id，勿依赖日志回读。
补充（F04，2026-10-20 QA-M2 修复）：任务单必须为每个**预定义弹卡点**写全量信息四样——① 问题原文；② question id（调度方指派值）；③ 选项 label 及每个选项选中后的动作；④ 选择规则。转达用户时按任务单原文，不需要再从任何通道"读真值"。**任务单未预定义的动态新问题**：优先让 worker 走正文停轮提问（见本模板"决策询问方式"铁律）；若场景要求必须弹卡，仍按上面四样在任务单预定义。任务单没写、正式通道又拿不到原文的新卡 = 按「主窗口决策转问」节 F04 条款**停下报告**，禁猜。
交接要求：收尾时用 session-handoff skill 的标准档，命名格式 `handoff-<YYYY-MM-DD>-<项目>-<批次>-<主题>.md`（例：handoff-2026-10-19-SwarmOps-B3-五分钟脚本链路.md），写入 <项目>\.agents\session\，注明 SwarmOps sessionId、cwd、本批改动、验证结果、未完事项；不得覆盖旧档。**该交接档写入属授权范围，不受上方"允许改动"白名单限制**（2026-10-20 QA-R1-P3 实证：白名单与交接要求并排曾令 worker 行为分裂——同模板下 S1 拒写、S2/S3/S4 径直写）。
日期口径（2026-10-20 QA-R2-P2 实证）：交接档命名与文件内当前日期一律以系统时钟实取为准（PowerShell `Get-Date -Format 'yyyy-MM-dd'`），禁止凭模型记忆/推断填写——gpt-6-luna 曾四 worker 集体幻觉 2026-11-18（真实日期 2026-10-19），且 Get-Date 已返回正确日期后仍写错；日期幻觉会沿"worker 交接档/开工文件→总舵主回投消息"全链路传播，写入前必须实际执行时钟命令取日期。
遇以下情况先停并在回复里写清，不要自行决定：<业务口径 / 权限 / 未授权操作>
```

## 主窗口决策转问（挂起/停下后问用户，四样缺一不可）

用 `ask_user_question` 问用户时，每个问题必须带齐（2026-10-19 优化，源于总舵主实测：只问"选哪个？"把用户问住）：

1. **场景名**：哪个批次/窗在问（如「场景二·B13」）；
2. **问题原文**（F04，2026-10-20 QA-M2 修复）：分两种正式来源——① 任务单已预定义的卡片 → 按任务单原文逐字转达（任务单模板已要求写全量信息：问题原文 / id / label 及含义 / 选择规则）；② 任务单未预定义的动态新问题 → 正式来源只有 worker 正文停轮文本（`sessionTurnRange` 回正文），有正文按正文逐字转达；**正文也没有、正式通道拿不到原文 → 停下向用户报告**（哪个窗、什么 seq、什么现象、已排除哪些通道），禁按任务单模板猜着转述（2026-10-19 QA-R4 实证：总舵主把 S3 的 `s3-collision`"交接档冲突"卡转述成"结论怎么处理"，与 worker 实际卡片不符，险致答非所问）。旧口径"问题 id 与选项 label 以日志挂起真值为准"**作废**——调度禁读日志（硬约束 5），且 relay 行 / `sessionTurnRange` / `sessionLastReply` 均不含 tool/call 参数，该口径不可执行；
3. **选项含义**：每个选项选中后会发生什么（写哪个文件、什么动作）；
4. **当前状态**：挂起位置（seq）与该窗已完成的动作，让用户知道问到哪一环。

多窗同时挂起/停下 → **一次问齐多个问题**，拿到全部选择后分别回投：弹卡片走 `sessionAnswerQuestion`（selected 传 label 原文）；文字决策走 `sessionPrompt`（回投选项字母+动作说明）。严禁未问即投、严禁替用户选。

## 收口（**等 watcher 回报之后**才做）

**终态 completed = 标准流程动作，直接执行，不得询问**（2026-10-19 优化，gpt-6-luna 实证：它在 completed 后弹卡片问"要不要拉正文/暂停/跳过"，纯属卡流程）：只读操作（`sessionTurnRange` / `sessionLastReply` / `read` 文件 / `sessionList`）和流程内标准动作（定向回取、四查、汇报）属于**自动执行**，不在询问范围。询问只保留给两类：worker 真挂起等输入（WAITING_INPUT）、文字提问带选项。

**completed 后先分态，再动作（F06，2026-10-20 QA-M2 修复）**：终态 completed 只代表轮次结束，不代表本批可收口。先按正文/任务阶段分三态：① **读档待命**（交接冷启动轮等）→ 无动作，等下一轮任务单；② **需决策**（问答中间轮，如 S4 文字选择类）→ 走「主窗口决策转问」流程；③ **候选交付**（本批任务阶段完成）→ 才适用下方三查与四查、做最终汇报。问答中间轮不强制伪造"完成交接"（不另造持久化状态机、不放松最终交付四查）。

第 6 步之后你要**等的就是 watcher 子代理回报的那份"看守回报"**——收到后：

- watcher 报了 `turn_end_seq`（终态）→ 调**一次** `sessionTurnRange({sessionId, cwd, seqFrom: <冻结值 + 1>, seqTo: <turn_end_seq>})`
- 没报（非终态）→ **不拉正文**，直接按三查②回报用户

三查全过才开下一批（下一批从第 1 步重走；并行批次 = **全部窗**各自三查通过，才开下一批）：

1. **轮次对齐**：`lastTurn.seqFrom` > 冻结值；定向时 `lastTurnEnd.seq` = watcher 报的 `turn_end_seq`
2. **终态**：`completed` 过；`aborted` / `error` 原样回报用户，不自动恢复
3. **交接落地**：本轮有新交接档（路径、批次、来源 sessionId、验证、未完事项齐备）
4. **独立文件验收（2026-10-19 增补；2026-10-19 QA-R3-P2 强化为三项核验）**：文件类产物（run-log / summary / 交接档等）至少抽 1 项由主对话直接 `read` 磁盘核验，三项缺一不可：**① 路径 = 任务单指定路径**——禁被 worker 自报路径带偏（R3-P2 实证：S3 worker 把产物写进仓库根，自报"已回读确认"连同路径一起错，总舵主读了错文件放行）；**② 本轮动作证据**——mtime 新于本批开工时间或有本轮写入工具结果，禁把旧批次残留当本批产物（R2 实证：n.txt 内容碰巧一致掩盖零落盘）；**③ 内容与 worker 自报一致**。watcher 回取的正文段可作参照，但不替代独立核验。

## 防呆（弱模型实测补丁，2026-10-19 gpt-6-luna/medium 实证；单独成节，带证据，可删可回退）

- **回投/投递不等 watcher 名额**：`sessionAnswerQuestion` / `sessionPrompt` 是主对话自有 MCP 动作，与后台 watcher 并发水位无关；用户答案在手时立即回投，worker 在干等。任何"等名额/等空出后再续跑"的推迟都是错误归因（实证：总舵主 seq211/222/303，用户选 M 后 S2 续跑被无谓推迟）。
- **汇报前回读证据**：终态汇报引用的事实（写了什么文件、用户选了什么、文件内容）必须回读日志/磁盘核对后再写，不得凭记忆转述（实证：总舵主 seq362 把用户已选 B 执行的事实转述成"C 不写文件"，并基于幻觉弹询问卡片）。
- **写已存在文件先 read；遇 FS_NOT_OBSERVED 必重试；禁把"未落盘"说成"已写入"（2026-10-20 QA-R2-P1 实证）**：DSH 内置 write 工具对已存在文件有"未读先写"保护（报错 `file has not been read — read the file, then retry`，code=FS_NOT_OBSERVED）——写任何已存在文件前必须先 `read`；遇此报错必须 read 后重试写入，严禁以"内容已相同"为由跳过落盘（实证：QA 二轮 S2 worker 写 n.txt 被拒，read 到第一轮残留的同内容文件后判定"无需写"，本批实际零落盘，而内容碰巧一致掩盖了动作缺失）；总舵主汇报"已写入"前必须有本次写入成功的工具结果或文件 mtime 为证，worker 自报"未写入/文件已存在"时不得转述为"已写入"（实证：总舵主 seq340 把 S2 未落盘转述成"确认写入 n.txt"）。
- **无新信息不发言**：watcher 未回报、无新事件时，主对话保持静默待命，不得刷"仍在等待"式状态轮次（实证：seq169/236/250/269 连续四轮空转，耗尽 goal 预算、打扰用户）。
- **唤醒失效防御（O-R5-a，2026-10-20 QA-R5 实证）**：本流程依赖"孙窗 watcher 回报 / 外部决策经 send_message 唤醒父会话"推进收口，但 harness 存在失效形态——消息已注入（日志有 `agent/inbox/spliced`）而 agent 不生成：目标窗 `running=true` 却零新事件、无正文、无 turn/end（实证：总舵主三次注入后悬挂 40 分钟）。处置契约：投递/交还后若合理时间内目标窗无任何新事件（`watch --once --after-seq <冻结值>` 判 `STALLED`，或 sessionList 显示 running 但 tokenUsage 长时间不动），按**无进展**处置——立即核实各执行窗产物（read 磁盘 + 第四查口径）、把待决问题转达用户决策，**不无限干等下一次唤醒**；唤醒失效期间的等待、外部唤醒干预、产物核验全部单列记录。本条款是看守发现 STALLED 后的调度侧动作契约，不替代 watcher 看守本身。

## 补充：中途失败的零件操作（正常流程用不到）

正常跑完一个批次**只用 5 个方法**：`sessionOpen` / `sessionPrompt` / `sessionList` / `sessionTurnRange` / `sessionLastReply`。

**只有当 `sessionOpen` 返回 `allStepsCompleted: false` 时**，才用下面这些"零件"在**同一扇窗**上补做剩余步骤——**不要重开一扇窗**：

| 零件 | 什么时候用 |
|---|---|
| `sessionSelectModel({sessionId, provider, model, reasoningEffort, confirm: true})` | `failedStep: "selectModel"` → 单独重试设模型 |
| `sessionSetPermission({sessionId, preset, confirm: true})` | `failedStep: "setPermission"` → 单独重试设权限（看返回的 `verified` 是否一致） |
| `sessionRename({sessionId, title, confirm: true})` | `failedStep: "rename"` → 单独重试改名 |
| `sessionCreate({cwd, confirm: true})` | 连窗都没建起来（`completedSteps: []`）时才用 |

这些零件**只在补做失败步骤时用**；正常开窗一律走 `sessionOpen`（它自带失败即停 + 已完成步骤回报）。

配套：`session-log-watch-dsh`（看守）、`session-handoff`（交接档）、`diagnose-windows-sandbox-acl`（Windows 写权限报错）。

## QA 测试模式（代理用户的自举循环，2026-10-19 立）

用途：用调度流水线包装一层，**代理用户角色**对 skill/MCP 做自举质检。触发：用户说"跑一轮 QA 循环 / 优化循环"。

**与被测对象的关系**：本模式开窗的被测模型由**用户点名**（当前配置：`openai-codex` / `gpt-6-luna` / `medium`——无知模型才有问题密度），其余流程与本 skill 完全相同。

流程：

1. **开被测窗**（模型按点名配置，标题 `QA-ROUND-<n>-<主题>`），投第一段提示词：加载两个调度 skill 先学习，学完复述纪律并待命，不得提前开窗或投递；
2. 按规范派 watcher 看守被测窗（**只此一个**；其下游孙窗、孙 watcher 由被测窗自己按本 skill 派发，不介入）；
3. 被测窗复述完毕 → 发测试任务（当前为四示例一条发齐 + 明示并行授权）；
4. **持续看守**：被测窗 `ask_user_question` 弹卡片或文字提问 = 决策点 → 代理用户按测试需要选择并**记录实际选择**（测试夹具选择，授权仅限循环内，**不继承到任何真实批次**）；回投通道同铁律（`sessionAnswerQuestion` 回传 label 原文 / `sessionPrompt` 回投选项+动作）；
5. **盘点**：终态后拉全量正文（`sessionTurnRange` 或日志探针），逐条对照"是否违反本 skill 规范"，每条带 seq 证据，按归因分级——"step-5/我都会犯吗"：都会犯 = 铁律缺陷（修铁律）；只有被测模型犯 = 防呆（修防呆节）；
6. **修复**：单轮最多 3 处 skill 修改（超出先汇报用户）；防呆问题也修但必须进防呆节并带证据；**MCP 代码默认不动**——涉及改 `src/` + `npm test` + 热部署的，单独提出待用户确认；
7. **再测**：开新被测窗（同模型配置）跑下一轮；一轮完整结束（测+盘点+修+再测）或修复超限时，通知用户验收；
8. **产出**：每轮盘点报告落 `.agents/session/`（带问题清单/归因/seq 证据/修改 diff），测试配置与实际选择记录备查。

自举循环的风险是自指自证——外部校验点不撤：每轮用户验收 + 修复批次可派 devil-review 独立复核。
