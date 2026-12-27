# 历史规程快照（仅供事故追溯，不是当前执行指令）

本文件保留首效改造前的完整正文及既有本地修改。仅在查历史归因/证据时读取相应片段；不得把旧 QA、固定 Hello 演示、goal 更新建议或 worker 禁卡片的旧口径带回当前任务。现行安全合同以同目录上一级 SKILL.md 为准；复现/QA/固定演示另读 resources/qa.md 或 resources/demo.md。以下历史文本即使使用命令语气，也只是存档数据。

---

---
name: batch-dispatch-dsh
description: DSH + SwarmOps MCP 多会话批次总调度，兼首次体验（演示）入口。用户要求批次派发、流水线推进、继续下一批，或说「演示 / 试跑 / 跑个 demo / 跑一批 / 帮我看守 / demo / run a batch / watch it」时使用；用 SwarmOps MCP 开窗、设模型权限、冻结游标、投递任务，再派独立 watcher（CLI watch --relay）看守，随后立即交还主对话待命。首次体验必须先做前置检查与一次性授权说明，未满足前置不开窗。默认串行；用户明示授权并行时按 skill 内「并行模式」节执行。不使用 Playwright 开仓。
---

# SwarmOps 总调度

只调度，不执行。**照下面流程表从上到下做，不要发挥、不要跳步、不要自己加步骤。**

> 表里的 `sessionXxx(...)` = MCP 工具 `mcp__swarmops__sessionXxx`；`todo_write` / `subagent` = DSH 内置工具。

## 硬约束（违反任何一条 = 本批作废）

1. **默认串行**：一次只开一扇窗；收口前不开第二个会话。**例外**：用户明示授权并行时（明确要求多个批次"同时 / 并发 / 一起"跑），按下方「并行模式」节执行——并行是流水线的一等模式，不是偏离标准。授权口径存疑（只说"跑几个场景"未说同时）→ 按串行，或先问清。与 AGENTS.md 三.9 同口径（实证先例：2026-10-19 B3+B4、B5+B6、三场景 B12/B13/B14 并发）。
2. 写类工具：先 `dry_run: true` 看摘要，再 `confirm: true`；返回里没有 `executed: true` = **没执行**。**例外（F02，2026-10-19 QA-M1 修复）**：`sessionAnswerQuestion` 没有 `dry_run` / `confirm` 门，也不返回 `executed`——用户选择已在主窗口取得（授权门：严禁未问即投、严禁替用户选）后**直接调用**；成功判据 = 返回 `answered: true`（附 `eventId`），再以 watcher 后续证据确认 worker 被唤醒；**禁因未见 `executed: true` 重复回投**（`eventId` 一次性，重复回投属二次消耗/报错）。**挂起卡的 MCP 应答只有这一条通道（D49，2026-10-25 真机演示批 S2 实测）**：`sessionPrompt` 投文本**不兑现**挂起的 `tool/call`——投「选 M」返回 `deliveryState: "accepted"`（`accepted` 只表示上游受理，在 `session/prompt` RPC 返回处即置位，见 `src/adapters/dsh/sessions.ts` 第 219 行；不是"已唤醒"），90 秒后该窗仍停在 `lastSeq=53`、产物 `m.txt` 未生成；改用 `sessionAnswerQuestion` 后返回 `answered: true` + `eventId`，worker 随即唤醒并写出 `m.txt`。**不得以投文本代替答卡，也不得因文本投递返回 `accepted`（或 `executed: true`）就判已唤醒**——挂起未解只能答卡，答卡后仍以 watcher 新事件确认唤醒；文字停轮后的新消息才是 `sessionPrompt` 的正当用途（游标按硬约束 3 重新冻结）。
3. 投递**之前**必须写下 `afterSeq = <数字>`；冻结后整轮不改。**游标口径（F05，2026-10-20 QA-M2 修复）**：答卡回投（`sessionAnswerQuestion`）**不改游标**——worker 被唤醒后与原轮同一 turn，续用原冻结值（同轮答卡场景下 watch 按挂起点分段时，观察起点可晚于本轮 turn/start，但验收区间不变）；文字停轮后再投新消息（`sessionPrompt`）= **新轮**，按流程表第 3 步"续轮 = 上轮 `lastSeq`"重新冻结。不统一改为最新 seq 或固定 `-1`；不得跨过未解挂起另取区间。
4. `workspaceId` **不传**：建窗只传 `cwd`（调用方所在工作区路径），UUID 由 server 按 cwd 本地解析（缓存 → GUI 排序表桥接）；解析失败 server 会显式报错并带修复指引——**停下报告**，不自己猜 UUID、不从 `sessionList`/标题/最近会话推测。
5. 一窗只派**一个** watcher；不 sleep、不轮询、不自己读日志。
6. `turn/end completed` **不是**验收通过。
7. 返回值对不上表里的"过关证据"、工具报错、或关键值拿不到 → **停下报告**；不跳步、不重投。
8. 模板里的 `<...>` 必须换成真值才能发出。
9. 先按「主窗口决策转问」节区分常规运行判断与用户决策；授权不明、真正业务新取舍或危险/越权动作仍须用户决策，不确定不得猜；不 commit / push / 删除 / 动生产。
10. 开窗**不传权限**：`sessionOpen` 无 `preset` 参数，server 固定把新窗设为完全控制（`danger-full-access`，常量默认）——2026-10-18 实测 `workspace-write` 会使沙箱 `grantWrite` ACL 授予被系统拒（Win32 5）、worker 的 pwsh 通道全瘫。确需其他权限只有用户点名，事后用零件 `sessionSetPermission` 改。
11. **你想做的事不在本流程表里** → 停下问用户，不要自己加步骤；下文已定义的、获无人值守授权的常规运行判断属于流程内，不据此新增审批，也不借此增加操作。
12. **调用字段纪律（2026-10-26 三次违规实证）**：任何工具调用不得携带 `sandbox_permissions` 或 `justification` 字段（空值/null 同样禁止）；派发看守时必须在指令中给出**只含业务参数、可直接照抄的调用形状**。实测：3 次违规均出在未给形状的调用，给出逐字形状后 0 违规。本条是散文层约束——那两个参数属 DSH 宿主内置工具，SwarmOps 拦不到，机械拦截须走宿主产品门（红线 3）。
13. **error 终态默认有界恢复（2026-10-26 A01 实测：报错停等人工属调度失职）**：目标窗 `turn_end_error` 且非身份/元数据冲突时，总调度**默认**在同窗同模型执行**一次**有界恢复——新冻结游标 = 原终态 `seq`，投递前记录；连续两次 error 即停报用户。与三查②"不自动恢复"的分工：**已知终态 error = 默认一次恢复；unknown / 无终态的投递 = 禁止自动重投**。两者不得混用——前者是已知终态的恢复，后者是未知受理的防重。
14. **串行批次顺序（2026-10-26 B17 跳队事故实证）**：同线上一批未闭环（批次出口通过，或用户明示跳过/改序）不得派发同线下一批；执行工位空闲不构成跳批理由。

## 任务分级（2026-10-26 A01/A02 实测立：仪式配任务，不是所有活都上全套）

| 档 | 判定 | 仪式 |
|---|---|---|
| 微任务 | ≤3 处编辑、纯新增本地资料、单文件小修 | **主窗直接完成**：不开执行窗、不派看守、不冻游标；完成后正常落台账 |
| 中任务 | 单一目标、写面小、无中途决策 | 单执行窗；看守按需（默认可免）；游标/投递纪律照旧 |
| 真批次 | 多文件白名单、需独立复核、或含业务取舍 | 全套：开窗四值核验 → 冻游标 → 投递 → 独立看守 → 收口三查 |

**判定顺序**：用户明确要求独立复核/业务取舍/真实多阶段调度时按真批次，即使只改一文件；否则用户点名单执行窗的单目标小任务按中任务。微任务只限明确局部、可直接验收且未要求独立工位的事项，不能仅凭“新增本地资料”或编辑次数少就吞掉大范围任务。用户点名“当前会话直接修复”时在主窗推进，不擅自开工位。

判定存疑时按**更高一档**执行（微按中、中按真），不得反向降档规避。

只有用户明确要求固定产物演示时使用 `taskProfile:'demo'`；单目标普通中任务前置检查传 `taskProfile:'medium'`（不要求 demoPlan、demo artifact 或 watcher）；真实批次传 `taskProfile:'batch'`（独立 watcher 仍是必需门）。调度须显式给出档位；旧调用省略时接口保守按 batch，不默认套 demo。

## 首次体验 / 演示批次（OB3，2026-10-25 立；本节是**唯一**的首次运行规程）

触发说法（中英文都进这条流程，不要求用户记命令）：演示、试跑、跑个演示、跑一下 demo、
`demo`、`try it`、`show me a demo`；跑一批 / 开一批 / `run a batch`；帮我看守 / 盯一下 / `watch it`。
命令入口等价：`/swarmops check`（检查）· `/swarmops guide`（说明）。

**流程（严格按序；前一步没过，不进下一步）**

| # | 动作 | 调用 | 过关证据 |
|---|---|---|---|
| 1 | 按任务档位核前置 | `sessionFirstRunCheck({cwd, taskProfile:'demo', sessionId?, provider?, model?, reasoningEffort?, probeWorkspace?})`（默认只读；调度显式给档位，旧调用省略按 batch） | 返回 `verdict.mayOpenWindow: true`、本进程计划 runId 与 launcher；medium/batch 不取 demoPlan |
| 2 | 拿模型路由 | 用户点名 → 直接传；否则传 `sessionId` 让它从**本会话投影**取 | 返回 `model-route` 项为「静态检查通过」且 `source` 写明来源 |
| 3 | 一次授权说明 | 把计划 + 模型路由 + launcher + 风险整段讲给用户（见下「必须说清的五件事」） | 用户明确同意（"可以/开始/ok"） |
| 4 | 开窗 | `sessionOpen({runId,...})`（先 `dry_run:true` 再 `confirm:true`） | 四值一致，且返回 `runBindingVerified:true` |
| 5 | 冻游标 → 投递 | `sessionPrompt({sessionId, runId, content, mode:'queue', confirm:true})`；服务端在投递前读取日志并返回冻结游标 | `executed:true` + 同一 `requestId` + `frozenAfterSeq` + `deliveryState` |
| 6 | 派看守 | subagent + `session-log-watch-dsh`；任务单逐字包含 `sessionPrompt.watcherCommand` 与 `watcherShell`，或同一安装 launcher 的完整 command 与 shell。`powershell` 用 `pwsh({command,run_in_background:true})`；`posix-sh` 用 `bash({command,run_in_background:true})`，不跨 shell。回取同一个 job 的完整输出 | 分别记录 watcherSessionId（子代理 UUID）与 watcherJobId（原生工具实际返回的作业 id），不得混用；不要求用户另外安装 shell |
| 7 | 收口核验 | `sessionDemoVerify({runId,cwd,watcherSessionId,watcherJobId?})`；服务端另核 dispatcher 原生派发记录、watcher 原生启动及作业完成记录、匹配的 RELAY 首个终态 | 缺任何独立关联仍最高 accepted；四级齐备且 `canClaimVerified:true` 才可称本次演示通过（候选实现待集中验收） |

**第 1 步不过就不开窗**（硬规则，不是建议）：

- `mayOpenWindow: false` ⇒ **禁止**调 `sessionOpen`。按 `verdict.blockers` / `verdict.unknowns` 逐项补真实证据后重新检查；**用户授权不能替代环境核验**，不得把 unknown 改写为 true。
- 工作区可写性默认只读且为 unknown。`/swarmops check`、`guide`、未获正式执行授权的纯检查，以及微任务不执行写入探针。对已获用户授权、确需开执行窗的正式任务，调度自动先以 `probeWorkspace:true,dry_run:true` 预演专用探针，再携带**同一** `workspaceProbeId`、`probeWorkspace:true,confirm:true` 独占写入并回读，随后重检；这项程序确认不再单独问用户探针或回执过期。`dry_run:true` 始终优先。必须以真实探针回执和其它前置证据判定；不得把 `mayOpenWindow:false` / unknown 改成 true。探针失败、缺证或过期且无法重新取得有效证据时，保留原错停报；不重复刷探针、不换通道、不提权/修 ACL。探针文件按固定 UUID 专用计划保留，不覆盖、不删除；回执只证明当前 MCP 进程可写，不证明父窗口或未来 worker 的沙箱能力。已有任务授权不外推为任意写入、提权、付费、测试、构建、部署、发布或删除授权。
- 调度显式传 `taskProfile`：普通中任务 `medium`（单窗，看守可免；不受 demo 产物计划门阻断）；真批次 `batch`（看守必需）；固定演示 `demo`。为兼容旧调用，接口省略时按 batch，绝不默认套 demo。
- 当前进程重启会失去 runId/受理关联；回到前置检查重新生成计划，不接受自造或旧进程 runId。

**必须说清的五件事（一次性说清，之后不再逐步追问）**

1. 会开 **1 个** worker 窗 + 派 **1 个**独立 watcher；
2. 会写哪些本地文件——若本任务符合自动探针条件，逐条列出 `workspaceProbe.writeSet` 并说明保留；这是执行计划披露，不是另行询问/等待探针确认；演示产物/交接档另逐条列出计划写入集，不把几类写入混为一项；
3. 用哪条模型路由（provider / model / reasoningEffort）+ **来源**（用户点名 or 本会话 lastUsed）+ 可能费用
   （**不编造金额**：说明真实计费、演示只有一轮极短任务）；
4. worker 权限固定 `danger-full-access`，并明说**它不是文件系统沙箱**（上下文隔离 ≠ 文件/进程隔离）；
5. 看守怎么启动（launcher 那一串），以及 `repo-exposure` 的结论（`.agents/` 是否会被 git 看到）。

**明确不做**：不执行 `init`、不改既有 `AGENTS.md`、不复制用户级 skill、不 stage Git、
不改忽略规则、不删除任何文件、不覆盖既有文件、不动宿主配置。

**runId 与落点**：runId 只由 `demoPlan` 给出（`<yyyyMMdd-HHmmss>-<6位随机>`），
**禁止**自己起名、禁止改目录、禁止复用上一次的 runId。落点是 `<cwd>/.agents/demo/<runId>/hello.txt`（按当前平台解析），
内容固定 `Hello from SwarmOps`（不含用户名/模型自报身份——旧 demo「内容是你的名字」无法判定是谁写的）。
交接档另写一份 `<cwd>/.agents/session/handoff-<日期>-SwarmOps-demo-<runId>.md`。

**证据阶梯（不许跳级，`sessionDemoVerify` 的 `evidence.steps` 就是它）**

| 级 | 含义 | 能说什么 |
|---|---|---|
| ① accepted | 上游受理了投递 | 只能说"投递进去了"，**不能说"在跑"或"跑完了"** |
| ② completed | 轮次终态 `completed` | 只能说"这一轮结束了"，**不是**验收通过（硬约束 6） |
| ③ 候选交付 | 产物路径/内容/时间/哈希四项核验通过 | 可以说"产物在那儿且内容对" |
| ④ 核验通过 | accepted、worker/watcher 完整独立关联、原冻结区间首终态、产物四项核验与主窗回读均齐备 | 以 `canClaimVerified:true` 为准；仅自报 id 或终态不升级。该关联候选仍待集中验收 |

**主窗不得自己写产物来补完闭环**（那是最常见的一种冒充）。产物读不到就如实说读不到。

**第二次运行**：新 runId + 新目录；旧成果不覆盖、不删除、不清空；**仍然**走第 1–3 步（不因为上次跑过就跳过）。
不默认开多窗并行——并行要用户明示授权，且每窗独立看守（见「并行模式」节）。

**换成用户自己的任务**：三个低风险模板见 `swarmops firstrun templates`（文档整理 / 代码只读审查 /
有序小任务）。路径白名单与验收标准可以改，但**必须在投递前写清**，不能边跑边放宽。

## 并行模式（仅用户明示授权时）

用户明示授权并行时，串行硬约束对当批解除，但必须**同时**满足以下六条（缺一条 = 回退串行或停下报告）：

1. **每窗独立 watcher**：一窗一个 subagent，各带本窗 `sessionId` / `cwd` / `sessionDir` / 冻结值 / `<launcher>`，按 `session-log-watch-dsh` 执行；watcher 之间互不代理、互不合并回报。**并发水位对齐（2026-10-19 优化，源于总舵主实测：≤2 默认水位曾把第三个并行窗的 watcher 挤成等待）**：用户明示授权并行时，watcher 子代理总数随并行窗数放开，不受 AGENTS.md 三.9 默认 ≤2 水位约束——该默认水位只约束未获并行授权时的后台子代理；并行授权情形下 watcher 是例定的组成部分（三.9 例外条件本身含"每窗配独立 watcher"），不是额外并发。
2. **每窗权限独立**：`sessionOpen` 固定 `danger-full-access`（D36 常量），不因并行放宽；每窗回读核验 permission。
3. **主对话不阻塞**：watcher 全部后台作业 + `send_message` 回报；派完即交还待命，不 sleep、不轮询、不阻塞等结果。
4. **每窗独立走流程表 1–6 步**：各自预演→确认、各自冻游标（新空窗 = `-1`）、各自投递、各自派 watcher；窗口可以连开，但每窗"allStepsCompleted + sessionId + sessionDir + 冻结值"四证据齐全才算开成。
5. **铁律不因并行放宽**：回投授权见硬约束 2（严禁未问即投、严禁替用户选）；生产批次 worker 禁弹卡片；收口三查逐窗做；多窗同时挂起/停下时，可一次问清用户多个选择，再分别回投。
6. **依赖与共享写入先判后派（F07，M8 采纳）**：派发前在 PLAN/任务单逐窗列明输入依赖、完整写入路径及共享资源。B 依赖 A 的产物时，须先验收 A 的输出再派 B；独立支线 C 在用户已明示授权并行时可与 A 同跑，无须把整批串行化。同一文件、重叠写入白名单、共享构建产物或可变夹具存在写冲突时，指定单写者或错峰执行；同仓库、同父目录本身不等于冲突，已证明写入面与验证资源互不影响的任务可并行。公共文件保持单写，写共享产物的构建/验证须错峰。**用户授权并行 ≠ 允许竞争写入**；依赖、路径或资源归属不明时，只对受影响任务回退串行并点名冲突，不擅自扩大并行授权。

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
| 5 | 派看守 | 用 **subagent** 起**一个**子代理，`prompt` 里给 `sessionId` / `cwd` / `sessionDir` / 冻结值 / **`<launcher>`**（见下），并要求它按 `session-log-watch-dsh` 执行 | 拿到 subagent id |
| 6 | 交还待命 | — | 本轮结束；禁止阻塞等结果 |

**第 5 步的 `<launcher>`（OB2.3/OB2.4 起必给）**：watcher 的启动命令**不许让它自己拼**。
裸 `swarmops` 在本机可用是因为开发机装了全局命令并放进 PATH；用户把插件装进 profile 后，
任意工作区并不保证 PATH 上有它，裸命令会直接找不到（V2 §4.2 / OB1 §5.2 实测）。
正确做法是取**插件自己算出的**那一串：

```text
swarmops launcher --session-dir <sessionDir> --session-id <sessionId> --cwd <cwd> --after-seq <afterSeq>
```

它打印（`--json` 则结构化返回）一条已按 shell 规则引用好的命令，形如
`"<宿主可执行文件>" "<包内 dist/cli.js>" watch --session-dir ... --relay`，
Electron 宿主还带 `ELECTRON_RUN_AS_NODE=1` 与宿主定位变量前缀。空格/中文路径已正确处理，
不依赖全局 PATH、不临时下载另一份 npm 版本。把**这一整串**原样写进 watcher 的任务单，
并注明"不要自己拼路径、不要改成裸 `swarmops`"。若本机确实已确认有全局命令且用户要求沿用，
可在任务单里明说；否则一律用 launcher 输出。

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
- 三个模型字段：**主会话 = 当前会话（你自己）**。取值路径按序：① 用户/任务已点名配置（QA 批次、复现场境）→ 直接用点名值；② 未点名 → 定向取本会话 `modelSelection`：有完整 `next` 时按下一轮配置选窗并标明“配置意图，非实跑证明”；`next` 确实为空才可沿用完整 `lastUsed` 并标明上一轮请求来源；`next` 存在但不完整时不回退旧模型。③ 身份或完整路由拿不到 → **停下报告**。**严禁从 `sessionList` 首条或任何非本人会话取配置**（2026-10-19 QA-R3-P1 实证：总舵主误用列表首条——恰是 QA 观察者会话的 `modelreply/step-5-preview/max`——开出四窗并连踩四轮阻塞；列表首条是"最近更新的会话"，不是"主会话"）。
- 权限**不传**：`sessionOpen` 无 `preset` 参数，固定 `danger-full-access`；确需其他权限仅用户点名后事后用 `sessionSetPermission` 改（理由见硬约束 10）。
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
补充（D40，2026-10-19）：复现场景或用户点名需要 worker 弹卡片时，主对话用 `sessionAnswerQuestion`：remote.mux 取挂起 eventId → POST `$events/result` → harness 兑现 tool/result、唤醒 worker turn。授权门见硬约束 2（主窗口先问过用户并取得对应选择；严禁未问即投、严禁替用户选）。
补充（2026-10-20 QA-R1-P2 实证）：确需 worker 弹卡片时，任务单**必须指派卡片 question id**（句式："问题 id 必须为 `<调度方指派值>`"，建议 `<批次缩写>-choice`），选项 label 以任务单为准——worker 卡片 id 没有**直接**回读通道（relay 行不含 id、sessionTurnRange/LastReply 只回正文不含 tool/call 参数、调度禁读日志），不指派 = 回投断链、批次卡死等人工（实证：S2/S3 两窗因此干等约 15 分钟）。回投时用调度方指派 id，勿依赖日志回读。**没指派时用哨兵探测真实 id（D49，2026-10-25 真机演示批 S2 实测）**：`sessionAnswerQuestion` 的 `answers` 校验错误会回列真实挂起快照的 id——传不存在的 id（如 `probe`）返回 `answers 与挂起快照不匹配：问题 id "probe" 不在挂起快照中；问题 id "s3-choice" 漏答`（`src/mcp/server.ts` 第 1389/1402/1405 行拼接），据此用 `s3-choice` 重投即 `answered: true` + `eventId`。实测该窗 worker 自编 id 为 `s3-choice`（非任务单预期的 `s2-choice`）。边界：哨兵只解决"id 是什么"，**不解决"选什么"**——用户选择仍须先取得（硬约束 2 授权门不放宽）；错误请求被拒、`eventId` 未消耗、无副作用，但同一挂起连续探测 ≤2 次；报错若不含"漏答"行（无挂起/已答复/快照为空）→ 按无挂起处置，不反复探测。
补充（F04，2026-10-20 QA-M2 修复）：任务单必须为每个**预定义弹卡点**写全量信息四样——① 问题原文；② question id（调度方指派值）；③ 选项 label 及每个选项选中后的动作；④ 选择规则。转达用户时按任务单原文，不需要再从任何通道"读真值"。**任务单未预定义的动态新问题**：优先让 worker 走正文停轮提问（见本模板"决策询问方式"铁律）；若场景要求必须弹卡，仍按上面四样在任务单预定义。任务单没写、正式通道又拿不到原文的新卡 = 按「主窗口决策转问」节 F04 条款**停下报告**，禁猜。
交接要求：收尾时用 session-handoff skill 的标准档，命名格式 `handoff-<YYYY-MM-DD>-<项目>-<批次>-<主题>.md`（例：handoff-2026-10-19-SwarmOps-B3-五分钟脚本链路.md），写入 `<项目>/.agents/session/`（当前平台路径），注明 SwarmOps sessionId、cwd、本批改动、验证结果、未完事项；不得覆盖旧档。**该交接档写入属授权范围，不受上方"允许改动"白名单限制**（2026-10-20 QA-R1-P3 实证：白名单与交接要求并排曾令 worker 行为分裂——同模板下 S1 拒写、S2/S3/S4 径直写）。
日期口径（2026-10-20 QA-R2-P2 实证）：交接档命名与文件内当前日期一律以系统时钟实取为准（PowerShell 用 `Get-Date -Format 'yyyy-MM-dd'`；POSIX shell 用 `date '+%Y-%m-%d'`，只使用当前宿主原生工具），禁止凭模型记忆/推断填写——gpt-6-luna 曾四 worker 集体幻觉 2026-11-18（真实日期 2026-10-19），且 Get-Date 已返回正确日期后仍写错；日期幻觉会沿"worker 交接档/开工文件→总舵主回投消息"全链路传播，写入前必须实际执行时钟命令取日期。
遇以下情况先停并在回复里写清，不要自行决定：<业务口径 / 权限 / 未授权操作>
```

## 主窗口决策转问（挂起/停下后问用户，四样缺一不可）

**先分流，不把运维提示机械变成用户决策（M7-O07，2026-10-22 QA-R7 用户纠正）**：

- 已有用户**明确无人值守授权**，且判断属于授权内、低风险、无业务取舍、无权限扩大、无危险副作用 → 总调度自行判断、记录依据并继续原流程，不因正常运维提示新增人工审批或误判整轮失败。此处“正常运维提示”**仅指 watcher 合同中点名的已知诊断**（如 UNDICI-EHPA 两行）；未点名的 stderr 不属此类，仍按异常显性报告并请示。典型：watcher 精确识别已知 UNDICI-EHPA 实验 stderr 后仅记录并继续原作业，不改代码/配置/参数、不重启、不压制输出。证据：R7 曾把该提示与 A/C 两道业务题合并请示，主窗误暂停；用户纠正“那个是正常流程，你自己看看文字，你决策出问题了，这个你要解决才行”，后仅记录继续、退出码 0 正常收官，未改代码/配置。
- **授权状态与动作类型分开判**：无明确无人值守授权、或授权边界不清时，**只有真正业务新取舍、或危险/越权动作**才走用户决策门；watcher 合同中点名的已知诊断仍按其合同仅记录，不因“当前没有无人值守授权”就重新变成一张卡（R7 原形的正确表述）。走用户门时业务问题原文及选项保真；无人值守不等于任意代选或新增操作许可。未知协议/异常按 watcher 合同显性报告，真实非零退出、error/aborted 与停滞仍按原规则处置，不能凭已知 warning 洗白。
- **`sessionAnswerQuestion` 授权门不放宽**：常规判断在调度侧处理，不主动制造新卡；真实挂起卡回投遵守硬约束 2（严禁未问即投、严禁替用户选），不凭“无人值守”猜 label、跳题或部分提交。业务题与诊断混合时逐题保留授权依据；缺选择时报告挂起与缺口，不把挂起判成整轮失败。

用 `ask_user_question` 问用户时，每个问题必须带齐（2026-10-19 优化，源于总舵主实测：只问"选哪个？"把用户问住）：

1. **场景名**：哪个批次/窗在问（如「场景二·B13」）；
2. **问题原文**（F04，2026-10-20 QA-M2 修复）：分两种正式来源——① 任务单已预定义的卡片 → 按任务单原文逐字转达（任务单模板已要求写全量信息：问题原文 / id / label 及含义 / 选择规则）；② 任务单未预定义的动态新问题 → 正式来源只有 worker 正文停轮文本（`sessionTurnRange` 回正文），有正文按正文逐字转达；**正文也没有、正式通道拿不到原文 → 停下向用户报告**（哪个窗、什么 seq、什么现象、已排除哪些通道），禁按任务单模板猜着转述（2026-10-19 QA-R4 实证：总舵主把 S3 的 `s3-collision`"交接档冲突"卡转述成"结论怎么处理"，与 worker 实际卡片不符，险致答非所问）。旧口径"问题 id 与选项 label 以日志挂起真值为准"**作废**——调度禁读日志（硬约束 5），且 relay 行 / `sessionTurnRange` / `sessionLastReply` 均不含 tool/call 参数，该口径不可执行；
3. **选项含义**：每个选项选中后会发生什么（写哪个文件、什么动作）；
4. **当前状态**：挂起位置（seq）与该窗已完成的动作，让用户知道问到哪一环。

多窗同时挂起/停下 → **一次问齐多个问题**，拿到全部选择后分别回投：弹卡片走 `sessionAnswerQuestion`（selected 传 label 原文）；文字决策走 `sessionPrompt`（回投选项字母+动作说明）。回投授权见硬约束 2（严禁未问即投、严禁替用户选）。

## 收口（**等 watcher 回报之后**才做）

**completed 后先分态，再动作（F06，2026-10-20 QA-M2 修复）**：completed 只代表轮次结束，不代表本批可收口。按正文/任务阶段分三态：① **读档待命**（交接冷启动轮等）→ 无动作，等下一轮任务单；② **需决策**（问答中间轮，如 S4 文字选择类）→ 走「主窗口决策转问」流程；③ **候选交付**（本批任务阶段完成）→ 才做下方三查与四查及最终汇报。问答中间轮不强制伪造“完成交接”；不另造持久化状态机、不放松最终交付四查。按阶段应做的只读操作（`sessionTurnRange` / `sessionLastReply` / `read` 文件 / `sessionList`）与流程内标准动作（定向回取、四查、汇报）**直接自动执行，不询问要不要做**。WAITING_INPUT 或文字选项是分流入口，不一律新增人工决策；先按「主窗口决策转问」区分常规判断与真正用户决策。**真实挂起卡本身仍必须立即问用户**，不得借运维提示分流延迟/跳过业务题；回投授权见硬约束 2（严禁未问即投、严禁替用户选）。证据标记：2026-10-19 completed 后误问拉正文实证。

第 6 步之后你要**等的就是 watcher 子代理回报的那份"看守回报"**——收到后：

- watcher 报了 `turn_end_seq`（终态）→ 调**一次** `sessionTurnRange({sessionId, cwd, seqFrom: <冻结值 + 1>, seqTo: <turn_end_seq>})`
- 没报（非终态）→ **不拉正文**，直接按三查②回报用户
- **看守器失败 ≠ 会话终态（2026-10-22 M7-O04 实测）**：`read_error` / `boundary_read_error` / `invalid_hop_metadata` / `missing_hop_metadata` / `hop_timeout_without_verified_state` 均须立即向总调度原样报告，不能据此判目标会话完成或失败，也不能统一归因为日志增长。仅当原始诊断明确为“日志读取期间持续变化，须重新核实”，且目标身份、日志代及冻结游标未发生冲突时，总调度可在已有无人值守授权内，用**同一冻结 `afterSeq`** 重挂一次只读看守（不前移、不重新冻结）；再次失败即停止恢复并显性报告。身份不符、日志损坏、日志代/游标变化、元数据异常、超时或诊断不明均不套用此重试例外，按原异常流程处理。重挂未取得终态前，必须标注“看守失败，会话终态未知”，不得宣称已排除产品缺陷。

三查全过才开下一批（下一批从第 1 步重走；并行批次 = **全部窗**各自三查通过，才开下一批）：

1. **轮次对齐**：`lastTurn.seqFrom` > 冻结值；定向时 `lastTurnEnd.seq` = watcher 报的 `turn_end_seq`
2. **终态**：`completed` 过；`aborted` / `error` 原样回报用户，不自动恢复
3. **交接落地**：本轮有新交接档（路径、批次、来源 sessionId、验证、未完事项齐备）
4. **独立文件验收（2026-10-19 增补；2026-10-19 QA-R3-P2 强化为三项核验）**：文件类产物（run-log / summary / 交接档等）至少抽 1 项由主对话直接 `read` 磁盘核验，三项缺一不可：**① 路径 = 任务单指定路径**——禁被 worker 自报路径带偏（R3-P2 实证：S3 worker 把产物写进仓库根，自报"已回读确认"连同路径一起错，总舵主读了错文件放行）；**② 本轮动作证据**——mtime 新于本批开工时间或有本轮写入工具结果，禁把旧批次残留当本批产物（R2 实证：n.txt 内容碰巧一致掩盖零落盘）；**③ 内容与 worker 自报一致**。watcher 回取的正文段可作参照，但不替代独立核验。

## 防呆（弱模型实测补丁，2026-10-19 gpt-6-luna/medium 实证；单独成节，带证据，可删可回退）

- **回投/投递不等 watcher 名额**：`sessionAnswerQuestion` / `sessionPrompt` 是主对话自有 MCP 动作，与后台 watcher 并发水位无关；用户答案在手时立即回投，worker 在干等。任何"等名额/等空出后再续跑"的推迟都是错误归因（实证：总舵主 seq211/222/303，用户选 M 后 S2 续跑被无谓推迟）。
- **汇报前回读证据**：终态汇报引用的事实（写了什么文件、用户选了什么、文件内容）必须回读日志/磁盘核对后再写，不得凭记忆转述（实证：总舵主 seq362 把用户已选 B 执行的事实转述成"C 不写文件"，并基于幻觉弹询问卡片）。
- **写已存在文件先 read；遇 FS_NOT_OBSERVED 必重试；禁把“未落盘”说成“已写入”（QA-R2-P1）**：写任何已存在文件前必须先 `read`；遇 `FS_NOT_OBSERVED`（`file has not been read — read the file, then retry`）必须 read 后重试写入，禁以“内容已相同”跳过落盘。总调度汇报“已写入”须有本次成功写入工具结果或文件 mtime 证据；worker 自报“未写入/文件已存在”不得转述为“已写入”。证据标记：2026-10-20 QA-R2-P1 / 总舵主 seq340（同内容旧文件掩盖本批零写入）。
- **无新信息不发言**：watcher 未回报、无新事件时，主对话保持静默待命，不得刷"仍在等待"式状态轮次（实证：seq169/236/250/269 连续四轮空转，耗尽 goal 预算、打扰用户）。
- **唤醒失效防御（O-R5-a，2026-10-20 QA-R5 实证）**：本流程依赖"孙窗 watcher 回报 / 外部决策经 send_message 唤醒父会话"推进收口，但 harness 存在失效形态——消息已注入（日志有 `agent/inbox/spliced`）而 agent 不生成：目标窗 `running=true` 却零新事件、无正文、无 turn/end（实证：总舵主三次注入后悬挂 40 分钟）。处置契约：投递/交还后若合理时间内目标窗无任何新事件（`watch --once --after-seq <冻结值>` 判 `STALLED`，或 sessionList 显示 running 但 tokenUsage 长时间不动），按**无进展**处置——立即核实各执行窗产物（read 磁盘 + 第四查口径）、把待决问题转达用户决策，**不无限干等下一次唤醒**；唤醒失效期间的等待、外部唤醒干预、产物核验全部单列记录。本条款是看守发现 STALLED 后的调度侧动作契约，不替代 watcher 看守本身。
- **零交付轮核查一次即止（2026-10-26 A01，用户点名）**：轮次零落盘时只允许**一次**定向确认（终态 + 产物 glob 各一次），恢复优先于核查；不得对空轮反复回取。用户原话："第一步都没走通，有什么好核实的"。
- **任务分级仪式（2026-10-26 A01/A02）**：按「任务分级」节定档执行——微任务主窗直接完成不开窗，中任务单窗可免看守，全套仪式只留真批次。实证：3 行字编辑套全仪式，两批合计浪费约 5 轮投递。
- **任务单内嵌代码先实跑再发放（2026-10-26 A02 轮1）**：任务单中的代码模板必须先在临时副本实跑验证后才能投递；含中文标点的锚点一律要求 worker **从原稿逐字复制**，不经转述或转写。实证：主窗模板把中文句号写成半角句点 + 换行转义损坏，整轮零落盘急停（worker 按断言急停本身正确，责任在模板）。
- **工具通道按需选择（2026-10-26 用户质询）**：普通文本读写用内置 read/write/edit 且只传业务参数；`browser_run_code_unsafe` 仅限标准工具做不到的用途（如 ASAR 二进制定位），不得当常规写文件通道。
- **不撞已知拒绝（2026-10-26）**：已被参数校验或路由拒绝的调用（如空 provider、Session 不允许的模型路由）不得原样重试；换合规通道或停下报告。实证：同一路由连续被拒 3 次。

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
