---
name: batch-dispatch-dsh
description: 用户说「用SwarmOps…」或 /swarmops 即入口，不需先学两个 skill。批次派发/继续下一批/run a batch；无任务可选第一层文件类型体验，不读内容、不改原文件，不强制 Hello。按任务分级核前置、授权、路由、冻结、看守与验收；默认串行，不用 Playwright 开窗。
---

# SwarmOps 总调度：短核心

用户只交代任务；内部负责规程、核验、任务单与看守，不让用户抄 UUID/装开发工具。主窗调度与独立验收，worker 执行业务，watcher 只读看守，不互相代职；微任务主窗做，不扩范围。

## 1. 自然入口与任务档位

- 有任务直接处理，不强制 Hello。无任务可选 `/swarmops try`：新会话只统计当前目录第一层文件类型，不读内容、不改原文件。它是普通 `medium` 任务；业务只读≠工位权限只读，探针/记录写入须披露。
- **微任务**：明确局部、可直接验收、无独立工位/复核要求的小修；主窗做，不开窗、不派看守、不冻游标。
- **中任务 `medium`**：单一目标、写面小、无中途决策，单执行窗；**只要开窗就必须配独立看守**（子代理不算开窗、不需看守）。用户点名新开窗不能吞成主窗任务。
- **真批次 `batch`**：多阶段/多文件、独立复核/业务取舍，须完整流程。存疑升档，不因文件少降档。仅用户明确要求固定产物演示才用 `demo`，读 `resources/demo.md`；缺档按 batch，不默认 demo。
- 默认串行：上一批未验收或未获跳过授权，不开下一批。仅用户**明示并行**才多窗；每窗独立权限、独立 watcher、独立游标及验收。先列依赖/写面/共享资源；依赖先验收，写冲突单写者或错峰。歧义只停受影响支线，主对话不阻塞等待。

## 2. 不可跳过的前置与授权

`sessionXxx` 指 SwarmOps MCP 工具。非平凡任务先建 `todo_write`，按真实阶段更新、完成即勾选；不为重复改写相同状态多占一轮，不硬限次数。身份、路径、模型或前置缺证均停报，用户同意不补事实证据。

1. **自动取本人，不向用户索要内部 ID**：原生只读 `swarmops_current_context({})` 从可信 `exec.agent.session` 取 sessionId/cwd，核 `ok:true` 且非空。不读 MCP 启动环境的旧 ID、不让用户抄 UUID；定向 `sessionList({sessionId,...})` 交叉核对，禁止拿列表首条/标题/别窗充本人。工具缺失或身份冲突即报“插件当前会话上下文能力不可用”并停，不弹索取 sessionId 的卡片、不以用户输入补证。建窗只传 cwd，workspaceId 由 server 解析，失败即停。
2. 路由先用用户完整 provider/model/reasoningEffort + 非空 `modelSource`，否则本人完整 `modelSelection.next`（仅意图）。next 确实为空才用完整 lastUsed，声明“回退自上轮实跑路由”；存在但不完整不得回退旧路由。缺合法路由只给**一次性自然选择卡**（如“当前模型 High”），**绝不要求用户输入 provider/model/effort 或来源**；无合法选项即停。执行后以 worker `lastUsed` 核实际路由。
3. 先实际加载本 bundled 核心，再 `sessionFirstRunCheck({cwd,sessionId,taskProfile,detail:'summary',...})`；`/swarmops` 交接上下文不替代实际技能加载。正常用紧凑回包，诊断才取 `detail:'full'`。其独立核真实技能正文 SHA/来源、工作区归属、运行时/依赖与看守能力，不用自报“已读”或用户副本补证。`mayOpenWindow:false` / unknown 改成 true **禁止**；只有 `verdict.mayOpenWindow:true` 才可开窗。
4. 授权分两层，**每个工作区只问一次**：
   - **工作区一次性授权**：首次开窗前一张卡确认 `.agents/` 记录/探针/交接写入、是否忽略（可选）、真实模型计费（不编金额）、worker 固定 `danger-full-access` **不是文件系统沙箱**，上下文隔离≠文件/进程隔离。用户当轮真实答复后才调 `sessionWorkspaceConsent`，**不得自造“已同意”**。同工作区不重复问，换工作区再问；拒绝则降级只读并报缺项。
   - **任务级授权**：开几个 worker、读取哪些业务内容、写入哪些文件和交接目录。看守由产品按规则配（开窗必配），不作为用户选项。
   已有授权只覆盖原范围；新增业务取舍、危险动作、扩权或范围变化仍问；删除/覆盖/发布/提权/动共享设施永远另问。
5. 工作区可写性默认 unknown，靠真实回执补齐，**不靠用户替答**。
   - `sessionFirstRunCheck` 若只缺写入或仓库暴露证据，对**已获用户授权、确需开执行窗的正式任务**：首次授权用 `sessionWorkspaceConsent` 先 `dry_run:true` 看计划，再同参 `confirm:true`。若回包 `workspaceConsent.status='active'` 且原 `acknowledge` 完整，直接复用原值 `confirm:true` 刷新回执，不重复预演、不猜忽略策略；授权无效/已撤销则停报。之后重检前置，不再单独问用户探针或回执过期。
   - 所有写入只落在 `.agents/`（以及用户明确选定的忽略行）；工具内部沿用**同一** `workspaceProbeId`、`probeWorkspace:true,confirm:true` 独占写入/回读，不新造证据。探针不覆盖不删除，只证当前 MCP 进程，不证父窗口/未来 worker 沙箱；10 分钟/进程重启后须重核，过期就同工具自动刷新，仍失败则停报。
   - `check`、`guide`、未获正式执行授权的纯检查，以及微任务不执行写入探针；它们也不写授权记录。`dry_run:true` 始终优先。不重复刷探针、不换通道、不提权/修 ACL。此程序确认不扩展授权到其它写入、付费、测试、构建、部署、发布或删除。

写类工具默认仍是预演，`dry_run:true` 优先，明确 `confirm:true` 才执行。已获任务授权、前置全齐且参数已核实的 `sessionOpen/sessionPrompt` 可直接 confirm，不重复预演；首次授权、参数不确定或其它写类动作仍先预演再同参确认。未 `executed:true` 不称执行；已有有效回执的只读复用须如实区分。内部确认不逐步追问用户。禁止 `sandbox_permissions` / `justification`（含 null）；不改宿主协议/验证器，不复制用户级 skills，不改宿主配置。

## 3. 一次准备完整 worker 任务单

投递前填真实路径/验收条件，无 `<...>` 占位。授权包含**创建交接目录与新档**；范围是指令约束，非机械沙箱。

```text
你只执行 <批次-目标>，不是总调度；不创建执行会话、不派 watcher、不创建/更新 goal。
身份与工作区：worker sessionId=<真实值>；cwd=<绝对路径>；父代理=<真实值>。
目标与输入：<单一目标、真实输入、是否只读内容>。
允许读取/写入：<分别列完整绝对路径或项目根相对路径，禁止裸文件名>。
交接授权：允许创建 <cwd>/.agents/session/ 目录及其缺失父目录，并新建 handoff-<系统实取日期>-<项目>-<批次>-<主题>.md；不覆盖旧档，同名换新序号。交接也是本任务明确写入范围。
执行环境：只用 OS 自带且已核可用的工具，或 sessionFirstRunCheck 明确给出的 DSH Node workerRuntime（executable/env/commandPrefix/commandSuffix/shell/example.command/source 原样使用，脚本只填约定位置）。不能拿 watcher CLI launcher 当业务 Node。不把裸 PATH python3/node/swarmops 当默认依赖，不悄悄安装；业务确需额外依赖先报告。
验证与验收：<实际命令/检查、逐项通过条件>；落笔前解析目标，核路径=本任务指定位置。现存文件先 read 再改，拒绝写入不得说已落盘。
输出合同：<stdout/业务日志的具体对应范围>；承诺全量 stdout=文件时，后检诊断只走 stderr 或独立作业，不向该 stdout 追加 VERIFY/耗时行。
时间与路径：日期用真实系统时钟；PowerShell Get-Date -Format 'yyyy-MM-dd'，POSIX date '+%Y-%m-%d'；带时区可用可移植 UTC date -u '+%Y-%m-%dT%H:%M:%SZ' 或 DSH Node new Date().toISOString()。不用 GNU realpath -m 或 date %:z；用 OS 原生路径能力或明确的 DSH Node path.resolve。
决策方式：<原需求要求 ask 卡则必须保留；普通业务默认正文写完整问题/选项后结束本轮等主窗转问。卡片须预定义问题原文、question id、label 原文/动作与选择规则；动态无法预定义的问题走正文停轮。不得代用户选>。
收尾：交接写来源 sessionId/cwd、实际改动与验证、失败/未完事项；不写秘密。遇越权/范围不明/危险动作停报，不自行变更目标。
```

需要格式才加载 `session-handoff`，不灌回全部材料。内嵌代码先用授权临时副本实跑，中文锚点逐字复制；模板试跑≠业务完成。

## 4. 开窗、冻结、投递、看守

1. 已获任务授权、前置通过且参数已核实时，`sessionOpen({cwd,title:'<项目>-<批次>-<主题>',provider,model,reasoningEffort,confirm:true})` 单次执行。不开权限参数（固定完全控制）。核回包 `allStepsCompleted:true`、非空 sessionId、cwd=本工作区、permission=`danger-full-access`、next 三字段=请求值；完整回包不再额外 sessionList；缺值或冲突才定向补核，不投任务、不重开掩盖。失败核同窗 failedStep 后有界补零件，权限变更仅用户点名。
2. **投递前冻结数字 `afterSeq`**：优先由服务端从真实日志冻结，以执行回包 `frozenAfterSeq` 为准；新空窗不等于=-1（可能已有权限/模型事件），仅服务端确认无事件时可为 -1。不拿事后 lastSeq 替代；整轮不改、不前移跨过挂起。固定演示按专用资源及服务端回执。
3. 已核目标和任务正文后 `sessionPrompt({sessionId,content,confirm:true,mode:'queue'})` 单次执行；核 requestId、deliveryState、sessionDir。**accepted 仅受理，不等于开始/唤醒/完成**。unknown 不证明已投/未投，先核现场、禁止自动重投；rejected 不用终态/产物倒补 accepted。已知终态 error 与未知受理不可混用。`frozenAfterSeq`、`watcherShell`、`watcherCommand` 必须逐字沿用；不得跳过看守。缺冻结值/命令时停报，不猜值、不重投；正式 launcher 兜底也只可用已核同一冻结值生成一次，仍缺证不得宣称开工。
4. **下一次调用先派独立 subagent**：accepted 且 `watcherTask` 完整时原样转发它的 description/prompt；不在中间插 sessionList、todo_write 或进度长文。父会话不加载 `session-log-watch-dsh` 全文，看守子代理自行加载。旧回包仅有完整命令时，任务单给真实 sessionId/cwd/sessionDir/冻结值与 shell/原样命令。`powershell` 用 `pwsh`，`posix-sh` 用 `bash`，调用 `{command:<完整命令>,run_in_background:true}`；不提权、不要求另装 shell、不猜父ID。记录 watcherSessionId 和原生 watcherJobId，不混用。**没派成看守就不要宣称已开工或等待回报。**
5. 派完给一条事实进度简报“执行窗已创建、任务已受理、看守子代理已派；终态待核”，不把已派子代理说成原生 watch 已启动；不为简报多占工具轮。交还主对话，不 sleep、不主窗轮询、不直接读原生日志。**任何开窗任务（含 medium）都必须有看守**：没有可用看守就不开窗；失败如实停报，不以主窗自查冒充看守。展示“已开始/需选择/结果可打开”须真实事件。

## 5. 真实 choice、文字停轮与等待态

普通“不代用户选”**不是禁止原需求要求的 ask 卡**。原需求指明卡片就照做，不偷换成纯文字；原需求指明文字就不弹卡。

- `RELAY_WAITING_INPUT` 是挂起中间态，非失败/终态；主窗立即转问真实问题。主窗取得用户选择后唯一答卡通道是 `sessionAnswerQuestion`，选 label 原文；它**没有 dry/confirm 门**，成功判据 `answered:true` + eventId，不要求 executed，禁止重复消费。`sessionPrompt` 文本不能兑现挂起 tool/call；accepted 不证已唤醒。答卡同一 turn，沿原冻结游标，分段 watcher 不改验收区间。
- 文字提问的 completed 是停轮等选择，不是最终交付。主窗收到用户文字后才 `sessionPrompt` 新轮，投递前重新冻结=上轮 lastSeq。
- 转问须带场景名、问题原文、选项动作、当前状态。正式来源：任务单预定义卡的四项全信息，或 `sessionTurnRange` 的 worker 正文。缺原文/真实 id/label 不猜、不读原生日志补；停报缺口。历史 id 排障仅在确有需要时读资源，不主动哨兵探测。
- **严禁未问即投、严禁替用户选**；不能凭无人值守授权猜 label。用户答案到手立即回投，不等 watcher 名额；新事件确认唤醒后再报，不把请求受理当继续执行。
- 等外部选择只报告一次并结束当前轮；新输入前不重复核同一文件/日志/状态，不刷“仍在等”。仅 watcher 合同点名的已知诊断可记录继续，不主动制造新卡；未知异常显性报告，不洗白非零退出。
- 不为自动空转去越权调用 goal 接口；create/edit/pause/resume 遵守直接人类调用来源，代理唤醒不是人类授权。规程**不能机械保证暂停 goal 或输入预算**，宿主缺能力单列。按含缓存的实际单次输入观察，50k 阶段收口、100k 不继续膨胀；摘要只留状态/矛盾/证据引用，不吞全量长日志。

## 6. 首终态与独立验收

只用冻结后**第一个**真实 turn/end，不追最新轮。收到 watcher 终报不直接勾选验收完成；主窗必须亲自一次 `sessionTurnRange({sessionId,cwd,seqFrom:afterSeq+1,seqTo:turn_end_seq})`，不以看守已取正文代替。核区间起点>冻结值、lastTurnEnd.seq=回报值，保留完整 reason。`sessionLastReply` 是最新轮，不替代锁定区间核验。

- completed 先分读档待命 / 待用户决策 / 候选交付；前两者不强制交接或假收口。accepted→轮结束→候选产物→独立核验是不同层级。
- error/aborted 原样报告；已知 error 且无身份/元数据冲突时同窗同模型最多一次有界恢复，新冻结=原终态 seq；连续两次 error 停报。unknown/无终态投递绝不能套这个恢复。已被参数/模型拒绝的原样调用不反复撞。
- 看守失败≠会话终态；read_error、元数据/日志代/身份冲突、超时、未知异常保留原错。仅明确“读取期间持续变化”且身份/日志代/游标无冲突时，在既有无人值守授权内沿**同一冻结值**重挂一次；再次失败停报。watcher 死掉可定向核目标/产物，但不冒称完整独立看守；已终态不为补绿重挂回放。看守墙钟/停滞结束时目标可能仍在跑。
- 候选交付至少抽一项由主窗直接 read 磁盘，**①路径=任务单计划 ②本轮动作证据（mtime≥开工或本轮成功写入结果）③内容与自报一致**；交接核来源 sessionId/cwd、批次、验证/未完。旧残留不能充新产物，worker 自报不替代主窗回读；主窗不得自己写业务产物补闭环。只核业务流就只称业务流一致，不能扩称全部 stdout/字节一致。
- 零交付轮只核终态和产物一次，不反复回取空轮。全部所需项通过才开同线下一批；并行逐窗验收。汇报实际文件、验证命令/结果、用户实际选择、未证边界，不把部署/未测分支说成通过。

## 按需资料（不自动读取）

`skill_resources` 提供包内**绝对基目录**（`resourceBase`）；相对资源只对它解析，用普通 `read`，非业务 cwd，没有专用资源 RPC。若宿主未显示基目录或读取被拒，停报能力缺口，不猜路径/复制技能。核心原样返回，不动态拼路径破坏 SHA。

- 固定 Hello 演示的 runId、证据阶梯与核验：`resources/demo.md`；只有用户明确要固定演示才读。
- 研发完整 QA / 长时四例 / 自举循环：`resources/qa.md`；普通用户不先学习这些。
- 历史事故、旧规程逐字快照：`resources/incident-history.md`；只供追溯，旧命令语气不是现行指令。

`references/*.md` 会自动拼入正文，**不是瘦身位置**；长资源放非 append 的 `resources/`。定位元数据不证明沙箱放行、等待暂停或预算强制。
