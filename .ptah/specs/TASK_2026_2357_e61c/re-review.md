# Re-review of fix round 1 (TASK_2026_2357_e61c)

Verdict: APPROVED (0 blocking, 0 serious, 2 minor notes). Read-only review; no tests were run.

Paths are relative to `libs/backend/agent-sdk/src/lib/helpers/`.

## Per-finding confirmation

| Finding | Result | Evidence |
| --- | --- | --- |
| Diagnostics non-throwing and order-preserving | Confirmed | `recordAbortSafely` (`session-lifecycle/false-cancellation-guard.ts:56`) wraps the record call and the debug log in try/catch. Each call precedes its action: `session-control.service.ts:145` (before `interrupt()`), `:249`, `:299`, `:451` (before `markAllInterrupted`), `:562`, `:602` (before `abort()`), `:618`. Registry: `session-registry.service.ts:605`, `:850`, `:981`. Executor: `session-query-executor.service.ts:897` and the named-admission, init-failure and provider-failure sites. Dispatcher: `subagent-message-dispatcher.ts:290`. No abort or interrupt is skipped or reordered. |
| S1 | Fixed | `false-cancellation-guard.ts:156` (assistant) and `:161` (user) ignore messages that have `parent_tool_use_id`. `stopTask` calls `recordSubagentStop` (`session-lifecycle-manager.ts:705`) before `stopTask` (`subagent-message-dispatcher.ts:290`). The bulk sites above mark the turn interrupted before `markAllInterrupted`. `recordAbort` sets `turn.interrupted` (`false-cancellation-guard.ts:80`), which vetoes continuation at `:122`. |
| S2 | Fixed | Every `result` takes the `:112` branch and replaces the turn at `:118`. Only `subtype === 'success'` with `is_error !== true` can continue (`:121`). |
| M1/M3 | Fixed | The wrapper (`session-query-executor.service.ts:1826-1840`) records a deny when the callback returns non-allow, throws, or the signal is aborted. It returns the original `decision` and re-throws errors unchanged, so permission behavior is unchanged. Non-cancellation errored results set `otherToolError` (`false-cancellation-guard.ts:175`), and `denied.size` and `otherToolError` veto at `:122`. A late deny invalidates pending admission via `isCurrent` (`:139`). |
| m2 | Fixed | `session-stream-pump.service.ts:580-585` re-checks, synchronously before `push`: registry ownership, `ending`, abort state, queued input, then single-use `admit()`. Quota is reserved only once all checks pass. Human input sets `humanSteering` or bumps `humanInputCount` (`false-cancellation-guard.ts:95`), which `isCurrent` checks. Continuation sends skip `recordHumanInput` (`pump:464`), so they do not count as human steering. |
| M2 | Acceptable | See risk below. |
| M4 | Acceptable | See risk below. |

## Risks accepted for this PR

- **M2 (SDK-originated denial with the same stock text).** The effect is a continuation that asks the model to retry through the normal permission flow. A genuine non-callback denial would simply be denied again. The quota of 2 per session per hour (`false-cancellation-guard.ts:10`) bounds this, and the guard only runs on native routes (`session-query-executor.service.ts:1826`). The user-visible risk is up to two extra assistant turns per hour, and token spend, after a policy-driven deny. I accept it.
- **M4 (label via the human message path).** The continuation text starts with `[Ptah automatic continuation]`. It appears in the transcript as a user-authored bubble and is persisted and replayed on resume, so export and history will attribute it to the user. This is cosmetic and honest because of the label. Track the follow-up for an explicit Ptah origin.

## Minor notes (non-blocking)

1. `session-stream-pump.service.ts:580-585` drops the continuation silently when admission fails. The guard's warn log at `false-cancellation-guard.ts:125` already records the cancellation. A debug log for the dropped continuation would help diagnostics.
2. `onMessage` (`session-query-executor.service.ts:1914-1936`) returns `Promise.all`. A `sendMessage` rejection rejects the compaction wait, but `stream-transformer.ts:429` and `:453` catch it and let the stream continue, so this is safe. The failure is logged only as a generic "onMessage callback failed".
