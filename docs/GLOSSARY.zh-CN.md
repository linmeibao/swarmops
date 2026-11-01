[English](<GLOSSARY.md>) | 中文

# SwarmOps 术语表

> 定义仅描述当前文档化的源码预览合同，不外推平台保证。

| 术语 | 一句话定义 | 首次出现位置 |
| --- | --- | --- |
| DSH（DeepSeek Harness） | 提供会话与 MCP 集成、供 SwarmOps 协调的桌面宿主。 | [README](<../README.md>)，开篇简介 |
| Harness（宿主运行环境） | 宿主侧的运行时、会话与日志环境；它不是 SwarmOps 的 worker 引擎。 | [架构](<ARCHITECTURE.zh-CN.md>)，组件图 |
| MCP（模型上下文协议） | DSH 宿主向助手暴露 SwarmOps 操作能力所用的工具协议。 | [README](<../README.md>)，“现在有什么” |
| CLI（命令行界面） | 用于本机接入、状态查看和看守操作的命令行入口。 | [README](<../README.md>)，“现在有什么” |
| cwd（当前工作目录） | 标识目标项目/工作区的路径；它不是 workspace UUID。 | [快速开始](<QUICKSTART.zh-CN.md>)，前置条件 |
| 总调度 | 负责开执行窗、冻结轮次游标、投递任务、分态并组织复核的协调角色。 | [README](<../README.md>)，开篇简介 |
| 执行窗 / worker session | 被分配任务、且只在获准范围内工作的 DSH 对话上下文。 | [README](<../README.md>)，开篇简介 |
| 看守 / watcher | 独立只读观察会话状态的角色；不投递任务，也不验收文件。 | [README](<../README.md>)，开篇简介 |
| 冻结游标（`afterSeq`） | 投递前记录的轮次边界：新空窗为 `-1`，续轮使用正式取得的 `lastSeq`。 | [README](<../README.md>)，流程图 |
| 终态轮 / `turn_end_seq` | 已完成、中止或出错轮次的结束标记，用来限定该轮正文回取范围。 | [README](<../README.md>)，流程图 |
| 定向回取（`sessionTurnRange`） | 对 relay 锁定轮做闭区间读取，范围从冻结游标 + 1 到该轮终态序号。 | [README](<../README.md>)，流程图 |
| 候选交付 | 尚待本轮交接、文件核对及获准复核的提议产物；仅 `completed` 不等于验收通过。 | [README](<../README.md>)，“为什么需要它” |
| 人类授权门 | 用户针对具体动作作出的真实授权；调用方填写 `confirm` 或 `--yes` 不构成授权证明。 | [README](<../README.md>)，“为什么需要它” |
| `dry_run`（仅预演） | 对具有相应合同的工具，即使同时传入 `confirm: true`，显式预演也会阻止实际执行。 | [架构](<ARCHITECTURE.zh-CN.md>)，状态模型规则 |
| 交接档 | 本机报告，记录该轮状态、证据、改动及后续行动，供复核或续作。 | [README](<../README.md>)，流程图 |
| `.agents/` 本地材料 | 默认仅本机留存的项目指引与交接材料，不应假定可安全提交或公开。 | [README](<../README.md>)，“明确不做的 / 未实现” |

## 阅读提示

可执行角色合同是三件套：[总调度](<../skills/batch-dispatch-dsh/SKILL.md>)、[看守](<../skills/session-log-watch-dsh/SKILL.md>)与[交接](<../skills/session-handoff/SKILL.md>)。本术语表只解释词汇，不替代技能合同。
