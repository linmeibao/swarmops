# Changelog / 变更记录

> All entries distinguish "authored candidates" from "runtime evidence"; recorded counts apply only to the identified runs and do not certify every feature. / 所有条目严格区分"已写候选"与"已运行验证"；验证数字仅对应特定运行，不代表所有功能均获验收。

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
