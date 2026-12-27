# 固定产物演示（仅用户明确要求时加载）

普通「用SwarmOps…」直接按实际任务执行；短真实体验是 medium 文件概况，不套 Hello。此资源只给明确固定演示请求使用，安全合同以核心为准。

## 固定计划与授权

1. `sessionFirstRunCheck({cwd,sessionId,taskProfile:'demo',...})` 先核全部前置和模型来源。缺事实不开窗，授权不补证。按核心披露完整权限非沙箱、费用、探针/产物/交接/运行记录写面与仓库暴露。
2. 需要写探针时按核心预演后携同一 workspaceProbeId 程序确认，不覆盖/删除。最后只有 mayOpenWindow=true 才进入开窗。
3. 取本 MCP 进程 `demoPlan.runId`，禁止自造、复用旧进程或改落点。目标是 `<cwd>/.agents/demo/<runId>/hello.txt`，正文固定 `Hello from SwarmOps`。交接另新建 `<cwd>/.agents/session/handoff-<系统日期>-SwarmOps-demo-<runId>.md`；将创建缺失目录也放进任务单及授权写面。
4. `sessionOpen` 先 dry_run 再 confirm，携同一 runId。核 allStepsCompleted、sessionId/cwd/permission/next=请求及 `runBindingVerified:true`。
5. `sessionPrompt` 携同一 runId；投递前由服务端冻结游标。记录原始 requestId、deliveryState、frozenAfterSeq、sessionDir。unknown/rejected 不自动重投，不由产物或终态补 accepted。
6. 独立 watcher 的任务单逐字给完整 watcherCommand/watcherShell、sessionId/cwd/sessionDir/原冻结游标/父代理；原生后台 job 真实 id 与 watcherSessionId 分开记。完整输出须包含正式 RELAY_BEGIN、锁定区间首终态和实际退出状态；终态后回放不冒称事前看守。
7. 主窗 `sessionDemoVerify({runId,cwd,watcherSessionId,watcherJobId?})` 只读独立核：路径/固定内容/mtime≥真实 worker turn start/哈希、精确 prompt 与受理关联、冻结后的首 turn/end、dispatcher 原生派发及 watcher 原生作业链。自报字段不补证。只有 `canClaimVerified:true` 可说完整演示核验通过；工具返回缺证就如实缺证。

## 证据阶梯

| 级别 | 已证范围 | 不能扩称 |
|---|---|---|
| accepted | 上游确认受理 | 在跑、唤醒、完成 |
| completed | 锁定轮次结束 | 本批完成、验收通过 |
| 候选交付 | 计划产物四项核验 | worker/watcher 完整关联 |
| 核验通过 | canClaimVerified=true 且独立链齐备 | 未测平台/分支也通过 |

主窗不得自己写 hello 补完闭环。产物读不到就报告，不能修验证器。第二次固定演示新 runId、新目录，前置授权重新核；不覆盖/清空旧成果。
