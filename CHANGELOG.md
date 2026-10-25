# Changelog / 变更记录

> All entries distinguish "authored candidates" from "runtime evidence"; recorded counts apply only to the identified runs and do not certify every feature. / 所有条目严格区分"已写候选"与"已运行验证"；验证数字仅对应特定运行，不代表所有功能均获验收。

## [0.2.0] — OB5 候选版本号与发布元数据 / candidate version and release metadata

> **这是候选版本号，不是已发布的 0.2.0。** 本批只改版本与发布元数据（`package.json` / `package-lock.json`）
> 与文档；**没有构建、没有全量测试、没有打包、没有部署**。`dist/` 仍是旧产物。
> 版本号在构建前定下，是为了让产物自报版本与 manifest 一致（`src/mcp/server.ts`、`src/cli.ts`
> 都从 `package.json` 读版本），避免"先构建后改版本"导致必须二次构建。

### 包元数据 / Package metadata

- `version` **0.1.5 → 0.2.0**（OB2/OB3 引入宿主入口诊断、`/swarmops` 命令、两个只读工具、CLI 三个新子命令，
  语义上属 feature）。`package-lock.json` 的根 `version` 两处（顶层与 `packages[""]`）同步，
  **依赖树、`resolved`、`integrity`、`lockfileVersion` 未动**。
- 新增 `peerDependencies: { "@deepseek-ai/dsh-skill": "^0.2.0-rc.2" }`。依据：`lib/index.js` 的
  `inject = ['skills']` 是唯一注入的宿主服务，而 `skills` 服务由 `@deepseek-ai/dsh-skill` 提供；
  本包**不 import 任何** `@deepseek-ai/*` 运行时包。范围绑定 OB1 支持矩阵实测内核 `0.2.0-rc.2`，
  经 semver 实测覆盖 `0.2.0`/`0.2.1`、不覆盖 `0.3.0` 与未验证的 `0.2.0-rc.1`。
  **不照抄他包的长列表**（本机已装四个市场插件的 peer 数为 6/17/21/15 条）。
- `exports` / `bin` / `files` / `scripts` / `dependencies` / `devDependencies` **未改**。

### 新增定向用例 / New targeted tests

- `test/ob5.release-metadata.test.js`（18 项）：版本两处一致、lock 只同步根元数据、peer 只一条且有代码依据、
  peer 范围绑定实测内核、exports/bin/patch 自洽、`scripts` 无安装钩子、`files` 每条真实存在且不含
  本地材料、`lib/` 无空壳、包内 skills/templates/patch 齐备、运行依赖只有两条且 zstd 不得退回顶层静态 import。
  其中 1 项是 `dist/` 新鲜度构建门：**旧产物上显式 skip，不冒充通过**。
- `test/ob5.failure-modes.test.js`（13 项）：六态标签不许把"未跑过"写成"已通过"、缺前置与无法核实都拦开窗、
  证据阶梯不许跳级、demo 计划只读且二次运行换新目录、八张恢复卡的纪律、授权说明不得把完全控制说成沙箱、
  模板占位符必须点名、host 入口不得打印假绿常量、凭据脱敏、unknown 不得触发重发、测试默认剔除 `DSH_*`。

### 本批实测到并登记的两个缺口 / Two gaps recorded, not fixed

- **OB5-F01**：`deliveryState=rejected/unknown/null` 时，只要终态 seq 对齐 + 产物核验 + 主窗回读 + 双 id 齐备，
  阶梯仍报 `canClaimVerified=true`。可解释（accepted 只表示上游受理，其余四项独立证明本轮跑完并产出），
  但**口径需用户拍板**。本批**不改判定**，只把现状写进用例钉住。
- **OB5-F02**：`artifactVerified=false` 时结论正确降级（`claimable=completed`），但 `warnings` 为空数组——
  调用方看不出"因为产物核验没过"。属可诊断性缺口，不构成假绿。本批不改实现。

### 明确没有做 / Explicitly not done

- 没有 `npm test` 全量、没有 `npm run build`、没有 `npm pack` / `publish` / `install`、没有部署、没有重启宿主。
- 没有改 `src/`、`lib/`、`skills/`、`cordis.patch.yml`（本批是验收/冻结批）。
- 没有 commit / push / tag / Release / 市场投稿。
- 没有做独立第二人复核（OB5.3 的"审查者与作者分开"**未满足**，本批只有作者自查）。
- 因此**不声称**"构建通过""全量测试通过""tarball 已冻结""跨机验证通过""可发布"。

## [Unreleased] — OB4 文档与素材收敛 / docs and asset convergence

> 本批**只动文档、素材与包元数据**，不动 `src/`、`lib/`、`skills/`、`test/`、`cordis.patch.yml`。因此**没有新测试、没有构建、没有部署**，版本号仍为 0.1.5。这一节的任何一条都不构成"功能已上线"。

### 文档 / Documentation

- **双语 README 重排**：首屏改为「已安装 → 直接试」优先，源码/手工接线降为进阶但保持可见；状态表把"已获证 / 未获证"分列，明确写出端到端演示闭环**从未执行**、`/swarmops` **未在真机点到**。
- **首次体验口径统一**：QUICKSTART、FAQ、README 三处使用同一套状态词（可见 / 静态检查通过 / 缺前置 / 无法核实 / 未跑过 / 最近一次真实演示通过），并统一说明 `dist/` 比 `src/` 旧导致命令不可用。
- **PLUGIN-PACKAGING**：把"provider 可见性已验证成立"改写为"注册调用已发生"，补一张"能证明 / 不能证明"对照表；实施步骤表新增 `/swarmops` 注册、两个只读工具、市场投稿三项状态。
- **SECURITY**：新增「三层风险分开说」（本机控制 / 模型服务 / 安装下载）与「生命周期：更新、停用、卸载」留存表；明确不宣称无风险、无干净卸载证据。
- **SUPPORT**：明确没有付费支持、没有 SLA、没有私密支持邮箱或支持群；新增"报告里放什么"对照表。
- **CONTRIBUTING**：新增「已知的源码/产物落差」表与「文档与图片」规则（不删素材源文件、alt 与文字等价、模拟必须在使用处标注、市场截图走 `screenshots.json`）。

### 素材 / Assets

- 新增优化副本，**原件一律保留**：`banner-hero-v3.opt.jpg`（234.7 KiB）、`roles-lineup.opt.jpg`（290.0 KiB）、`quickstart-step-strip.opt.jpg`（227.8 KiB）、`divider-grid.opt.jpg`（187.7 KiB）。
- 新增编号漫画副本：`batch-round-strip.numbered.zh.jpg` / `.numbered.en.jpg`（1600×686，280.9 / 281.5 KiB，1–6 加短标签）。
- `divider-grid` 的猫头鹰「OK」牌改为**状态回读**图形；编号漫画第 5 格那枚「OK」印章同样改成报告行 —— 两处都与"看守只报不判"一致。改的是派生副本，原图未动。
- 新增市场素材目录 `docs/assets/market/`：`icon-180.png`（56.7 KiB）+ 3 张真机裁切截图（83.2 / 139.2 / 114.1 KiB，会话 id / 本机路径 / 模型路由已打码，侧边栏整块裁掉）。
- 新增 `screenshots.json`，固定市场展示顺序，不依赖从 README 抽图。
- README 引用资产合计由 **6,524,617 B（6.22 MiB）** 降到 **2,589,418 B（2.47 MiB）**，−60.3%。这是文件字节数，不是首屏流量或加载耗时。

### 包元数据 / Package metadata

- `description` 改为描述实际行为（开执行窗、独立看守、主窗核验），去掉 "gatekeep" 一类无对应实现的措辞。
- `keywords` 增加 `dsh`、`dsh-plugin`、`batch`、`watcher`，保留原有项。
- **未改** `version`、`dependencies`、`devDependencies`、`scripts`、`exports`、`bin`、`files`。

### 明确没有做 / Explicitly not done

- 没有测试、没有 `tsc`、没有构建、没有 `pack`/`install`/`publish`、没有部署、没有重启宿主。
- 没有 commit / push / tag / Release / 市场投稿。
- 没有删除任何素材源文件。
- 没有做真实 worker + watcher + 主窗闭环（属 OB5/OB6）。
- 因此本批**不声称**"演示通过""开箱即用已验证""跨机验证通过"。

## [0.1.5] — GitHub 源码开发者预览候选 / GitHub source developer-preview candidate

### 已写候选 / Authored candidates

- **MCP:** Ten default tools for session lifecycle, model/permission selection, message delivery, question-card answers, filtered listing, and reply/turn-range retrieval. An additional watch tool is hidden by default.
- **CLI:** Four commands: `init`, `status`, `watch`, and `register`; registration defaults to preview, while write/force are explicit options.
- **Skills:** Three source skill guides for batch dispatch, independent session-log watching, and handoff.
- **B1 registration safety:** Candidate code and isolated tests cover constrained registration-file editing, UTF-8/byte preservation, backup and read-back, guarded writes, and conditional recovery rules. This is an authored implementation candidate, not a general YAML parser or unconditional rollback.
- **B2 isolation testing:** Candidate isolated tests and a preload fixture exercise selected write-failure and recovery paths. Coverage is bounded; two symlink creation cases were skipped due to EPERM in the recorded full run.
- **Probe/watchdog and test-side hardening:** Candidate probe/stdio diagnostics, bounded handshake/cleanup behavior, and test isolation/diagnostic safeguards were developed. U01's diagnostic-callback isolation correction was independently confirmed for that point; this does not resolve the original timeout root cause.

### 已运行验证 / Runtime evidence recorded

- The second authorized full `npm test` run (including TypeScript compilation) recorded **315 total: 313 passed, 0 failed, 2 skipped; exit 0**. The two skips were symlink creation cases blocked by `EPERM`. Total time was 54.3268907 seconds; `node:test` took about 44.018 seconds.
- A targeted U01-associated run recorded **104/104** (the prior 98 plus six added cases), and a stdio run recorded **23/23**; each was a single targeted run. These counts are not additive to the full-suite count.
- PUBY independently confirmed the U01 test-side correction from saved source/evidence; this was not a new test run by PUBY. PUBZ independently checked saved evidence for the second full run; it did not rerun the suite.
- The full run preceded the documentation/ignore-only closeout. No tests or compilation were rerun after that closeout. The recorded evidence is not all-branch, cold-install, minimum-Node-version, cross-platform, deployed, or real-host acceptance.

### 保留的失败与限制 / Retained failure and limitations

- The earlier full run recorded **283 total: 280 passed, 1 failed, 2 skipped; exit 1**. Its initialize 2000 ms timeout root cause remains unknown; the later passing run does not prove that the root cause was fixed.
- The current evidence is based primarily on Windows desktop DSH. Real host installation/registration/loading, deployment, minimum-version and cross-platform support, and complete branch coverage are not claimed.
- This candidate describes source functionality and bounded evidence only. It does not announce a stable release, npm/npx package availability, plugin-market distribution, or publication authorization.

---

## [0.1.5] — GitHub 源码开发者预览候选
### 已写候选

- **MCP：**十个默认工具，覆盖会话生命周期、模型/权限选择、消息投递、问题卡应答、过滤列表与回复/轮次区间回取；另有一个默认隐藏的 watch 工具。
- **CLI：**四条命令：`init`、`status`、`watch`、`register`；注册默认预览，写入/强制替换为显式选项。
- **Skills：**三份技能源本，分别用于批次调度、独立会话日志看守和交接。
- **B1 注册安全：**已写受限注册文件编辑、UTF-8/字节保留、备份与回读、受控写入及条件恢复规则等实现候选和隔离测试。它不是通用 YAML 解析器，也不是无条件回滚保障。
- **B2 隔离测试：**已写隔离测试与 preload 夹具，覆盖选定的写入失败和恢复路径。覆盖范围有限；记录的全量运行中两个符号链接创建用例因 EPERM 跳过。
- **探针/看守与测试侧加固：**已形成探针/stdio 诊断、有界握手与清理行为、测试隔离及诊断保护候选。U01 诊断回调隔离修正已获独立定点确认；这不代表原超时根因已解决。

### 已运行验证

- 第二次获准的全量 `npm test`（含 TypeScript 编译）记录为 **315 项：313 通过、0 失败、2 跳过；exit 0**。两个跳过项是因 `EPERM` 无法创建符号链接。总耗时 54.3268907 秒；`node:test` 约 44.018 秒。
- U01 关联定向运行记录 **104/104**（原 98 加新增 6），stdio 运行记录 **23/23**；各为一次定向运行。这些数字不与全量数字相加。
- PUBY 基于留存源码/证据独立确认 U01 测试侧修正，并未由 PUBY 新跑测试；PUBZ 独立核对第二次全量的留存证据，也未重跑测试。
- 全量运行早于文档/忽略规则收口。该收口后未重跑测试或编译。现有证据不等于全分支、冷安装、最低 Node 版本、跨平台、已部署或真实宿主验收。

### 保留的失败与限制

- 更早一次全量运行记录为 **283 项：280 通过、1 失败、2 跳过；exit 1**。其中 initialize 2000 毫秒超时的根因仍未知；后续全量通过不能证明根因已修复。
- 当前证据主要来自 Windows 桌面 DSH。未声称真实宿主安装/注册/加载、部署、最低版本与跨平台支持或完整分支覆盖已验收。
- 本候选仅描述源码功能与有限证据，不宣告稳定版、npm/npx 包可用、插件市场分发或已获公开授权。
