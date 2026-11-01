English | [中文](<SECURITY-V2-implementation.zh-CN.md>)

<h1 align="center">SwarmOps · Security</h1>

<p align="center">Protect your data first. Know what the tool can do and which decisions are yours.</p>

<p align="center">
  <a href="#risks">Permission risks</a> ·
  <a href="#data">Data protection</a> ·
  <a href="#authorization">Authorization</a> ·
  <a href="#reporting">Security feedback</a>
</p>

<a id="risks"></a>

## 🔐 Understand these risks before you use SwarmOps

- **Worker windows currently have full-control permissions; they are not sandboxes.** Use them only for trusted tasks. Back up important data first, and do not expose unrelated production credentials or data to a task.
- **Separate conversations can still change the same things.** Role separation does not isolate files, processes or accounts. Before working across multiple windows, make clear what each one can change.
- **Model calls use your account.** SwarmOps does not provide a model. Worker and watcher activity may incur charges. Check the route and billing first, and monitor usage while it runs.

See [Validation status](<docs/VALIDATION.md>) for the versions, platforms and scope that have been checked.

<a id="data"></a>

## 🗂️ Protect your data

- **Running locally does not mean content cannot be sent to a model service.** Understand how the provider handles data, and share only what the task needs.
- **Do not put secrets, tokens, cookies or login state in task text.** Before publishing logs, screenshots, configuration or handoff material, include only necessary excerpts and review them manually; keyword redaction alone is not enough.
- **Keep handoff and audit material on your machine.** `init` does not automatically edit the consuming project's `.gitignore`. Check ignore rules and staged content yourself; do not commit `.agents/` material.

<a id="authorization"></a>

## ✋ Which actions need authorization?

Before deleting data, changing host configuration or shared services, spending money, publishing, or expanding permissions, **state what will change and what it affects, then let the user decide.**

`confirm`, `dry_run` and `--yes` are call parameters, not the user's consent. Authorization for one action does not authorize another; ask again when an action exceeds the approved scope. Never guess the user's choice.

These requirements are not enforced by the operating system. Authorization rules and role procedures do not provide OS-level permission isolation and cannot guarantee that every out-of-scope action will be automatically blocked. Protect important data and accounts separately; do not rely on prompts alone to prevent boundary violations.

<a id="reporting"></a>

## 💬 What to do if you find a security issue

**Ordinary usage issues** can be reported through [GitHub Issues](https://github.com/linmeibao/swarmops/issues). Include reproduction steps and only necessary, sanitized information; see [Support](<SUPPORT.md>).

**Do not post vulnerability details or sensitive material in a public issue.** There is currently no dedicated private security reporting channel, and you should not assume GitHub private vulnerability reporting is enabled. Contact the maintainer first to agree on a way to share details. No response time or supported-version security maintenance commitment is currently offered.

If you suspect credentials have leaked, contact the account owner to revoke or rotate them. Do not post the credential values.

---

[Home](<README.md>) · [Quick start](<docs/QUICKSTART-V2-implementation.md>) · [Architecture](<docs/ARCHITECTURE-V2-implementation.md>) · **Security (this page)**
