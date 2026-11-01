[English](<QUICKSTART.md>) | 中文

# SwarmOps 快速开始

v0.1.0 开发候选，尚未公开发布；见[当前验证状态](<../VALIDATION.zh-CN.md>)。

## 0. 你走哪条路

| 情况 | 下一步 |
| --- | --- |
| 已有 DSH bundle 或 MCP＋技能三件套 | 不重装，先做第 1 节检查 |
| 从源码接入或贡献 | 先看前提，再构建接线（第 2–6 节） |
| 只想安装已发布插件 | 目前没有 npm、Release 或市场入口 |

MCP 连接与 DSH 会话控制分开：其他客户端可以接 stdio server，但后端仍依赖 DSH；这不是原生 OpenCode 调度，也不证明已在 OpenCode 实例内加载。

## 1. 首次体验（路径 A）

**仅限已经接好的安装。**先做只读前置检查：“检查当前工作区的 SwarmOps 前置条件，不开窗、不写文件。”前置齐全后再使用以下演示请求。

```text
用 SwarmOps 跑一个演示批次：在当前工作区创建一个新的演示目录，
让一个执行窗写入 Hello from SwarmOps，派独立看守跟踪，
结束后回到这里核验文件并给我打开结果的链接。
不要覆盖已有文件；开始前说明权限和会写入的位置。
```

DSH 的 `/swarmops check` 只检查、`/swarmops guide` 只解释，不写入、不开窗；这几条及空参数入口有真机记录，但 GUI slash 完整 handoff→执行窗→看守→回读链仍未验证。也可调用 MCP 前置检查工具 `sessionFirstRunCheck`。

接下来会发生什么：

1. **只读前置检查**——核对会话、工作区、模型路由、随包技能、产物落点及 Git 暴露面。缺前置或无法核实 ⇒ **不开窗**，只点名缺口。
2. **一次说明**——说明 1 个执行窗、1 个独立看守、确切写入文件、模型路由与费用，以及执行窗完全控制。之后不再每步一问。
3. **执行并独立看守**，然后主窗从磁盘回读产物。
4. **四级证据阶梯**——`accepted` → `completed` → 候选交付 → verified。只有第 4 级可以称“本次演示通过”。

产物落点：

```text
<cwd>\.agents\demo\<runId>\hello.txt          内容严格为 "Hello from SwarmOps"
<cwd>\.agents\session\handoff-<date>-SwarmOps-demo-<runId>.md
```

前置检查生成 `runId` 与精确落点；不用旧目录或自造标识。演示不覆盖、删除、初始化项目、改根指引、复制技能或改 Git 跟踪。

**核验边界：**标准固定 `runId` 演示尚未通过四级端到端真机核验。当前候选已写入独立关联核验代码，但代码存在不等于真机核验通过。明确受理后，同一执行窗与冻结轮次区间的证据齐全才逐级升级；`unknown`/`null` 待核，`rejected` 与终态冲突须调查，禁止自动重投。

换成小任务时，可打印内置的文档整理、只读审查或串行任务模板，包含写面与验收规则：

```bash
node dist/cli.js firstrun templates
node dist/cli.js firstrun plan --cwd .   # 仅规划，不写入
```

再次演示使用新 `runId` 和新目录。默认不并行开窗。

---

## 2. 开始之前

- Windows DSH 桌面宿主；其他系统组合尚未验证。
- Node.js 声明最低版本为 `>=20.19.0`；该下限尚未验证。
- DSH 已识别且可写的项目工作区。
- DSH 内可用的模型路由和付费账户。
- 下载与模型调用所需网络。

## 3. 路径 C：从源码构建

**源码路径**

```bash
git clone https://github.com/linmeibao/swarmops.git
cd swarmops
npm install
npm run build        # tsc → dist/
```

在本仓库直接运行 `node dist/cli.js <args>`，无需全局安装。不要假定未发布的 `npm install -g swarmops` 或 `npx swarmops` 可用。

## 4. 注册预览（零写入）

以下命令在源码仓库构建后执行。使用对应构建，不混用旧安装产物。

```bash
node dist/cli.js register
```

预览不写宿主配置。核对解释器、server 绝对路径与目标 DSH profile，再按宿主配置流程应用。实验性 `--write` 不是事务、锁或可靠回滚；避免并发改配置，失败先核对现场与备份。

### DSH bundle

现有 bundle 分别接入 `swarmops/dsh`（宿主技能 provider）与 `@deepseek-ai/dsh-mcp-client`（stdio client）。使用 bundle 时不要重复手工注册 MCP；工具出现不证明技能已加载。见[打包说明](<../PLUGIN-PACKAGING.zh-CN.md>)。

<a id="mcp-client"></a>

### 其他 MCP 客户端

使用客户端已有的**本地 stdio server**配置入口，按其 schema 填写下列字段；这不是某个客户端专用配置文件。

| 字段 | 值 |
| --- | --- |
| `command` | 本机 Node.js 解释器绝对路径 |
| `args` | 一个参数：本次源码构建中 `dist/mcp/server.js` 的绝对路径 |
| `env.DSH_HOME` | 目标 DSH harness 根目录 |
| `env.DSH_PROFILE_DIR` | 目标 DSH profile 目录 |
| `env.DSH_PROFILE` | 对应 profile 名称 |

空格路径保持单参数，不在这些字段填凭据。Node 无需 `ELECTRON_RUN_AS_NODE`；Desktop 可执行文件路径则需设为 `1`，bundle 已如此设置。

加载后，在**该客户端实例内**找 `sessionList` 和 `sessionFirstRunCheck`。按 DSH 工作区 `cwd` 只读调用 `sessionList` 并核对回包。独立握手或工具清单不能证明客户端实例已接入。

DSH 须运行、识别工作区并提供模型路由。受控会话仍是 DSH 会话，不是原生 OpenCode 会话。

## 5. 用已识别工作区验证 CLI

```bash
node dist/cli.js status --cwd <project-root>   # 按 cwd 筛选会话
```

`status` 只读，不会注册任何东西。

## 6. 手工接线技能三件套

本步骤仅用于手工接线。DSH bundle provider 会直接读取已安装包内的三件套，不复制到用户目录。复制三个技能目录并保持同一修订：

```text
skills/batch-dispatch-dsh/      →  %USERPROFILE%\.agents\skills\batch-dispatch-dsh\
skills/session-log-watch-dsh/   →  %USERPROFILE%\.agents\skills\session-log-watch-dsh\
skills/session-handoff/         →  %USERPROFILE%\.agents\skills\session-handoff\
```

逐份核对副本与同一仓库修订，再确认宿主实际加载。`Get-FileHash <SKILL.md> -Algorithm SHA256` 哈希相同只证明文件一致，不证明已加载。用户同名副本优先；安装 bundle 不会更新手工副本。

![装饰漫画：几名工头机器人沿路搬运放大镜、文档、勾选方块和脚手架，右侧猫头鹰看守拿着望远镜](<assets/quickstart-step-strip.opt.jpg>)

*仅为手工路径配图，不是安装结果，也不承载步骤编号。*

## 7. 生成目标项目骨架

```bash
node dist/cli.js init <project-root> --guide-to-root
```

- `init` 填充包内模板，未知业务占位保留待手工填写，绝不覆盖已有文件（重入只补缺）。
- 它不安装技能、不注册 MCP；**也不修改项目的 `.gitignore`**——跟踪/忽略策略需自行核对。`.agents/` 材料只留本机。

## 8. 首次看守（可选诊断）

```bash
node dist/cli.js watch --session-dir <session-dir> --session-id <session-id> --cwd <project-root> --after-seq -1 --once
```

`--once` 是单次只读诊断。流水线持续看守应由**独立看守**按 `session-log-watch-dsh` 技能运行 `--relay`，不放主对话轮询。

持续看守应先获取绝对路径启动命令，不依赖全局安装命令：

```bash
node dist/cli.js launcher --session-dir <session-dir> --session-id <session-id> --cwd <project-root> --after-seq <frozen-cursor>
```

此命令只打印、不执行，输出交给独立看守。缺会话身份或冻结边界就停下，不猜。按状态回报判断，不只看退出码；见[工作手册](<../PLAYBOOK.zh-CN.md#3-目标状态收敛与读取分层>)。

## 9. 限制与排错

- **未验证：**干净安装、Node.js 最低版本、其他 OS/DSH 版本及跨机操作。当前为开发候选，见[当前验证状态](<../VALIDATION.zh-CN.md>)。
- **工具缺失：**检查启动错误、解释器与 server 路径。协议走 stdout，诊断走 stderr。`node dist/cli.js doctor` 会报告路径来源与原生依赖可用性；原始输出应保密。
- **状态未知：**看守读取失败不证明执行窗失败；投递未知时不得盲目重投。
- **更新/解除：**按实际接线处理，目前没有自动更新通道。日志、本机 `.agents/` 材料及手工技能副本与 bundle 相互独立。

### 权限与费用

执行窗当前固定为 DSH 完全控制（`danger-full-access`），不是沙箱。上下文分开不隔离文件、进程或账户：只运行可信任务并避免写面重叠。执行窗和看守的模型调用使用你的路由与账户；SwarmOps 不提供模型。下载与模型调用需要网络。

在授权范围内推进；调用参数（`confirm`、`dry_run`、`--yes`）不代替真实授权。注册和报告边界见[安全说明](<../SECURITY.md>)，使用帮助见[常见问题](<../FAQ.zh-CN.md>)，贡献步骤见[贡献指南](<../CONTRIBUTING.md>)。

![装饰分隔图：三名执行机器人把面板运向举着绿色面板的工头机器人，猫头鹰看守站在台上举起状态读数牌](<assets/divider-grid.opt.jpg>)

*纯装饰，不承载任何步骤。看守举的是状态回读，不是验收符号——看守只报状态，不给产物打分。*
