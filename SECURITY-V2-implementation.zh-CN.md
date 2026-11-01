<h1 align="center">SwarmOps · 安全说明</h1>

<p align="center">先保护好数据，分清能做什么、哪些事需要你决定。</p>

<p align="center">[English](<SECURITY-V2-implementation.md>) | 中文</p>

<p align="center">
  <a href="#risks">权限风险</a> ·
  <a href="#data">数据保护</a> ·
  <a href="#authorization">操作授权</a> ·
  <a href="#reporting">安全反馈</a>
</p>

<a id="risks"></a>

## 🔐 使用前，了解这些风险

- **执行窗当前是完全控制权限，不是沙箱。** 只用于可信任务，重要数据先备份，别让任务接触无关的生产凭据和数据。
- **分开对话，仍可能改到同一处。** 角色划分不会隔离文件、进程或账户。多窗一起做事前，先分清各自能改哪里。
- **模型调用使用你的账户。** SwarmOps 不提供模型，执行和看守都可能产生调用费用。先确认路由与计费，执行时留意用量。

版本、平台和已验证范围见[验证状态](<docs/VALIDATION.md>)。

<a id="data"></a>

## 🗂️ 保护好你的数据

- **在本地运行，也可能把内容发给模型服务。** 先了解服务商如何处理数据，只提供任务需要的信息。
- **别把密钥、token、cookie 或登录态写进任务。** 公开日志、截图、配置和交接材料前，先截取必要片段并人工检查，不能只靠关键字脱敏。
- **交接和审计材料留在本机。** `init` 不会自动改接入项目的 `.gitignore`。自己检查忽略规则和提交内容，别把 `.agents/` 材料一起提交出去。

<a id="authorization"></a>

## ✋ 哪些操作需要授权

删除数据、改宿主配置或共享服务、付费、发布、扩大权限，**先说清楚动什么、影响哪里，再由你决定。**

`confirm`、`dry_run`、`--yes` 是调用参数，不是你的同意。之前允许做一件事，也不代表可以顺带做别的；超出范围要重新问，不能替你猜选。

这些要求不是操作系统的强制拦截。重要数据和账户要另外保护，不能只靠提示词防止越界。

<a id="reporting"></a>

## 💬 发现安全问题怎么办

**普通使用问题**可以提到 [GitHub Issues](https://github.com/linmeibao/swarmops/issues)。附上复现步骤和必要的脱敏信息，具体见[支持说明](<SUPPORT.md>)。

**漏洞细节和敏感材料不要直接贴到公开 Issue。** 目前没有专用私密安全报告渠道，也不能假定 GitHub 私密报告已开启。先联系维护者确认传递方式，再发细节；目前未承诺响应时限或版本安全维护范围。

怀疑凭据泄漏时，联系账户所有者撤销或轮换，不要把凭据值贴出来。

---

[首页](<README.md>) · [快速开始](<docs/QUICKSTART-V2-implementation.zh-CN.md>) · [架构说明](<docs/ARCHITECTURE-V2-implementation.zh-CN.md>) · **安全说明（本页）**
