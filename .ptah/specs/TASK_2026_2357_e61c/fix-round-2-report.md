# TASK_2026_2357_e61c — Round 2

Paths below are relative to `libs/backend/agent-sdk/src/lib/helpers`.

1. **Turn ownership.** The pump starts a fresh guard observation window at each yielded turn (`session-lifecycle/session-stream-pump.service.ts:251`, `session-lifecycle/false-cancellation-guard.ts:101`). The raw observer uses the same result identity decision as the lifecycle manager and skips identified results for a displaced interrupted turn (`session-lifecycle/interrupted-result.ts:9`, `session-lifecycle-manager.ts:512`, `session-lifecycle/session-query-executor.service.ts:1918`). In `session-lifecycle/session-query-executor.service.spec.ts:300`, “recovers the next yielded turn after an interrupt” runs both with no interrupt result and with an identified late result after the follow-up sees a cancellation.
2. **Follow-up deduplication.** Receipt deduplication and synchronous admission validation run before recording human steering and constructing the message (`session-lifecycle/session-stream-pump.service.ts:490`, `:514`). Spec “keeps recovery eligible after an idempotent follow-up resend” (`session-lifecycle/session-stream-pump.service.spec.ts:145`).
3. **Hourly quota.** The pump checks eligibility at enqueue and reserves quota synchronously when it commits to yielding the continuation (`session-lifecycle/session-stream-pump.service.ts:246`, `:585`). The session-keyed counter survives query replacement. Spec “preserves the hourly allowance when the pump discards queued continuations” (`session-lifecycle/session-stream-pump.service.spec.ts:163`) exercises two discards followed by two successful yields.
4. **Effective route.** The coordinator decided to remove endpoint and settings-tier gating. Claude Code emits the stock cancellation text in the local runtime, so every hosted Claude Code session can use the guard regardless of its API endpoint or loaded settings tiers (`session-lifecycle/session-query-executor.service.ts:1828`, `:1921`). Spec ?recovers with standard settings tiers on a native/proxy route? covers both routes with `['project', 'local']` (`session-lifecycle/session-query-executor.service.spec.ts:332`).

## Verification

```powershell
$d = 'libs/backend/agent-sdk/src/lib/helpers'
$s = "$d/session-lifecycle"
npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath "$s/session-query-executor.service.spec.ts" "$s/session-stream-pump.service.spec.ts"
npx.cmd eslint "$d/session-lifecycle-manager.ts" "$s/false-cancellation-guard.ts" "$s/interrupted-result.ts" "$s/session-query-executor.service.ts" "$s/session-query-executor.service.spec.ts" "$s/session-stream-pump.service.ts" "$s/session-stream-pump.service.spec.ts"
```

- Jest passed both suites and all 99 tests after the coordinator decision. Node emitted a Jest config module-loading warning.
- ESLint exited 0 with 11 warnings and no errors. The warnings concern existing unused variables, non-null assertions, and the executor file length.

The Codex lane exposed no native matching skill discovery mechanism. PowerShell and `rg` supplied filesystem inventory and line references where the Ptah index was incomplete.

