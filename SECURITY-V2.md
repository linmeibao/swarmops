English | [中文](<SECURITY-V2.zh-CN.md>)

# Security V2: Framework Draft (Chinese Source)

> Status: Section outline only; body text has not yet been written. This does not replace the existing SECURITY.md.
> Writing direction: Keep it short and clear; avoid product storytelling and repetition of implementation details or validation history; aim to keep the body to about one page.
> Complete the Chinese version first, then translate it into English after the Chinese text is finalized. This draft does not modify existing documents or other files.

## Planned sections

| Order | Proposed heading | Purpose | Proposed content |
|---|---|---|---|
| 1 | Understand these risks before you use SwarmOps | Avoid the impression that the tool provides security isolation | Execution permissions, shared files and processes, model calls and costs; make clear that full control is not a sandbox. |
| 2 | Protect your data | Prevent sensitive information from being exposed | Protection of credentials, task content, logs, screenshots and handoff material; local tools do not mean data can never leave the machine. |
| 3 | Which actions need authorization? | Clarify action boundaries | Authorization requirements for actions such as deletion, host configuration, shared services, spending and publication; confirmation parameters do not equal user authorization. State in one sentence that authorization requirements and role procedures are not OS-level permission isolation and cannot guarantee that every out-of-scope action will be automatically blocked. |
| 4 | What to do if you find a security issue | Provide a safe feedback path | How to report ordinary issues and security issues separately; do not publish sensitive logs or vulnerability details, and do not invent private channels or response commitments. |

## Content-asset plan (initial)

> This document will not add images, flowcharts, architecture diagrams or GIFs; keep it short and clear. This draft updates text planning only.

| Section | Asset plan | What to present |
|---|---|---|
| 1｜Understand these risks before you use SwarmOps | No image; use short bullet points | State permission, shared-resource and model-call risks directly; do not lengthen the page with prominent warning illustrations. |
| 2｜Protect your data | No image; use practical cautions | Explain how to protect sensitive information and task content, logs, screenshots and handoff material; do not use example screenshots that could expose real data. |
| 3｜Which actions need authorization? | No image; use a short list or table | Clarify which actions need authorization and the difference between confirmation parameters and actual authorization; do not add a separate approval flowchart. |
| 4｜What to do if you find a security issue | No image; make the text entry point prominent | Clearly show the security feedback route and privacy reminder so the entry point can be read and followed directly; do not substitute an image for contact information. |

## Notes for drafting later

- Refer to [Validation status](<docs/VALIDATION.md>) for version and validation details; do not repeat test numbers or historical records.
- Keep necessary risk reminders, and where possible pair each risk with one action the user can take. Avoid stacking repetitive disclaimers or absolute-safety promises.
- Verify permissions, data flows and feedback channels against the facts at the time the body is drafted; do not treat framework content as a verified security guarantee.
