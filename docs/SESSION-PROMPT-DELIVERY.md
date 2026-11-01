English | [中文](<SESSION-PROMPT-DELIVERY.zh-CN.md>)

# sessionPrompt Delivery-Facts Contract

## Confirmation Gate (This Tool Only)

- Execution is off by default. Delivery occurs only with `confirm: true` and no explicit `dry_run: true`.
- Explicit `dry_run: true` takes precedence over `confirm: true`; both fields accept booleans only. Invalid arguments, missing confirmation, and preview produce no real delivery facts.
- This is the safety-priority rule for `sessionPrompt`. Do not infer that other write tools use the same precedence when flags conflict. Follow each tool's own contract and do not pass conflicting flags together.

## Local Correlation and State

When an actual delivery attempt begins, the tool generates a local UUID `requestId` used across the upstream request, tool result, and top-level audit record. Callers cannot specify or forge this key.

| `deliveryState` | Meaning | What it does not mean |
|---|---|---|
| `accepted` | The upstream returned an explicit success envelope | It does not mean the worker has started or the business task is complete |
| `unknown` | The local attempt did not obtain a confirmable acceptance result | It proves neither that an HTTP request was sent nor that it did not arrive or cause side effects |

The initial implementation does not produce `rejected`: upstream open error codes lack a trustworthy side-effect contract. Even `ok=false` or a name such as `SESSION_NOT_FOUND` is conservatively marked `unknown`. Do not infer “definitely not delivered” from a network error, HTTP status, or error-code name. Authentication preparation may also fail after an attempt ID is created; that ID is not proof of sending.

On success, retain the legacy fields `executed / mode / value / sessionDir`. If the log directory has not been created, `sessionDir` is null; do not fabricate a path. `executed` does not mean the task completed.

## Retries

After `unknown`, inspect the target session state, original frozen cursor, logs, and artifacts. Do not blindly resend the original kickoff instruction. `requestId` is correlation evidence, not authorization for automatic replay.

Retain the original RPC 401 recovery: refresh authentication and resend once unchanged under the same business `requestId`; the outer `rpcId` may change. Repeated 401s fail within a bound. Do not add automatic resend for other network errors, timeouts, or malformed responses.

## Security and Audit

- Audit schema is 2. When an actual attempt occurs, top-level `requestId` and `deliveryState` come from local execution facts, not arguments or arbitrary upstream fields.
- Preview, missing confirmation, and invalid arguments have no real-attempt fields; additional user fields cannot forge evidence. Project known arguments to expected types; record an invalid object only as the fixed string `[INVALID]`, without serializing nested payloads.
- Normal body previews retain the existing audit contract; this does not authorize writing credentials into the body. Error descriptions use fixed redacted text and do not expose the original exception, URL, cookie, token, or local exception path.
- If audit persistence fails after confirmed acceptance, do not undo the acceptance fact. Keep the complete business JSON in `content[0].text` and add a separate `content[1].text` containing the fixed redacted JSON warning: `{"code":"AUDIT_WRITE_FAILED","message":"\u5ba1\u8ba1\u5199\u5165\u5931\u8d25\uff1b\u5f02\u5e38\u8be6\u60c5\u5df2\u8131\u654f\u3002"}` (the fixed Chinese warning text). Consumers must parse each block separately; do not concatenate the two text values before `JSON.parse`.
- The returned `isError` continues to represent the business result and is not replaced by audit failure. A business failure must not be turned into success by the warning. Audit failure does not imply that a task was not delivered and must not trigger a resend of an accepted request.
- `confirm: true` is a call argument, not proof of human authorization. The caller must obtain authorization for the action first. The body, audit preview, and logs may still contain sensitive information; see the [Security Policy](<../SECURITY.md>).

## Evidence Boundary

Synthetic HTTP/RPC, manually created log directories, and a stub `fetch` can verify state handling and idempotency-key propagation; they cannot stand in for end-to-end verification against real DSH business endpoints. After deployment, separately verify tool availability and the build fingerprint. Do not claim that a real task executed solely because tests passed.
