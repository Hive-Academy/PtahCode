# Phase A Code-Logic Review — TASK_2026_2408_b61a

VERDICT: REVISE

Commits reviewed (branch `feat/limit-window-reset`, combined Phase A diff):
- `1139c6e77f` — `libs/shared/src/lib/utils/lane-limit-evidence.{ts,spec.ts}`
- `657936c8d8` — `libs/backend/persistence-sqlite/` (migration `0089_lane_outcome_limit_reset` + ripple-fix specs)
- `e1b72a8148` — `libs/backend/lane-outcomes/` (Zod schema, SQLite store column map, fixtures)
- `2e904769cf` — `libs/backend/cli-agent-runtime/` (`agent-process-manager.service.ts`, `lane-completion-outcome.ts`, specs)

---

## Summary of Checklist Verification

1. **`deriveLaneLimitVerdict` R1–R5 & `currentLaneLimitVerdict` (D5)** — **Sound.**
   - `latest()` (`libs/shared/src/lib/utils/lane-limit-evidence.ts:138-154`) breaks timestamp ties in favour of entries carrying `windowKind`, verified in both orderings and on both `unknown` and `confirmed-room` engines.
   - Window filtering (`:196-233`) keeps out-of-window blocking rows/stops in `outcomes`/`stops` (`limitOutcomes`/`limitStops`) while computing `usageLimitFailures`, `lastUsageLimitAt`, and `lastSuccessAt` strictly from `windowOutcomes`/`windowStops`.
   - R1/R2 (`:293-305`), R3/R4 (`:306-323`), and R5 (`:325-390`) match Component 2 of the plan. R3's guard `finite(engine.resetsAt) && engine.resetsAt > now && engine.resetsAt <= parsedFutureReset.at` correctly yields on non-finite or elapsed (`<= now`) engine resets, keeps the engine reset without `windowKind` on an exact tie (`===`), and preserves the engine's `basis` without `provenance` (D6).
   - `currentLaneLimitVerdict` (`:423-444`) and `expireVerdict` (`:393-405`) strip `provenance`, `resetsAt`, `resetEstimated`, and `windowKind` on both expiry branches (`reset-passed` and `block-elapsed`) and clamp stale in-block estimates to `now`.
2. **PR #1680 regression class (D1 / D2)** — **Closed.**
   - Only `stop.stopResetSource === 'error-derived'` stops and outcome rows enter `parsedFutureReset` (`lane-limit-evidence.ts:268-291`). Ledger-sourced and unsourced/restored stops never override `confirmed-room`, `near-limit`, or `at-limit` engine verdicts.
   - APM (`agent-process-manager.service.ts:4372-4385`) stamps `'error-derived'` only when `copilotLimit?.resetsAt ?? limit?.resetsAt` is defined, and `'ledger'` when falling back to `registeredResets`. Both `stopWindowKind` and `stopResetSource` are cleared on `continueConversation` (`:3592-3593`).
3. **APM exit-handler & outcome-writer gating** — **Gating is correct**, with one Moderate serialization bug (Finding 1) and two Minor test-coverage gaps (Findings 2–3).
   - `usageLimitStop = stopReason === 'usage-limit'` (`agent-process-manager.service.ts:4376-4388`) suppresses both `stopResetSource` and `stopWindowKind` on a `session-mismatch` exit that also matched a limit wording.
   - `lane-completion-outcome.ts:84-85,133-137` gates both columns on `failureClass === 'usage-limit' && info.stopReason === 'usage-limit'` and gates `limitResetAt` additionally on `info.stopResetSource === 'error-derived'`, so ledger-sourced resets persist as `null`.
   - Verified Assumption A1: `signalLaneCompletion()` (`agent-process-manager.service.ts:4443`) snapshots `tracked.info` after `:4389-4400` writes the new fields.
4. **Zod schema `.catch(null)` & SQLite round-trip (Component 4)** — **Sound.**
   - In `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:130-138`, `.nullable().default(null).catch(null)` places `.catch(null)` outermost so missing fields (`undefined` on pre-0089 rows) default to `null`, `null` passes through, and corrupt/unknown values coerce to `null` without rejecting or skipping the row.
   - `SqliteLaneOutcomeStore`'s `columns` map (`sqlite-lane-outcome.store.ts:78-79`) drives `INSERT`, `UPDATE`, `decode()`, and `values()`; `InMemoryLaneOutcomeStore` and `KeyValueLaneOutcomeStore` both parse via `LaneOutcomeRowSchema` (Assumption A2 verified). Migration `0089_lane_outcome_limit_reset` and the two `<= 88` migration spec updates are clean.

---

## Findings

### [Moderate] Fractional-millisecond parsed resets are silently coerced to `null` on persistence

- **Locations:**
  - `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4372`
  - `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:134-137`
  - Interaction with `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:131-138`
- **Problem:** `LaneOutcomeRowSchema.limitResetAt` requires an integer (`z.number().int().finite().positive().nullable().default(null).catch(null)`). However, two upstream error-derived reset parsers (both outside this task's ownership boundary) can return non-integer Unix-ms floats:
  1. `resolveRelativeReset()` (`libs/shared/src/lib/utils/plan-limits/instants.ts:278-284`), used by Antigravity's `matchAntigravity`. Both `ANTIGRAVITY_LIMIT_REGEX` and `ANTIGRAVITY_QUOTA_NOTICE` (`lane-limit-classifier.ts:57,59`) and `RELATIVE_DURATION` (`instants.ts:44`) explicitly accept fractional seconds `(?:\d+(?:\.\d+)?s)?` (standard Go/gRPC `time.Duration` output such as `reset after 144h24m50.123456s` or `resets in 45.1234s`). `Number(seconds) * 1_000` is added to `observedAt` without `Math.round()`, yielding a fractional timestamp (e.g., `observedAt + 519890123.456`).
  2. `copilotPromptLimit()` (`libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.ts:50-51`), which multiplies numeric epoch seconds by `1000` without rounding.

  Because neither APM nor `enqueueLaneCompletionOutcome` rounds `stopResetAt`, `LaneOutcomeRowSchema.parse(...)` fails `.int()` during store insert (`SqliteLaneOutcomeStore.insertIfAbsent` / `values()`, `InMemoryLaneOutcomeStore`, `KeyValueLaneOutcomeStore`) and `.catch(null)` **silently drops `limitResetAt` to `null`** with no error or warning. Once the 30-minute in-memory `AgentProcessInfo` TTL expires, the persisted outcome row loses its parsed reset and no longer blocks the lane.
- **Fix:**
  - In `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4372`, round finite parsed resets to integer milliseconds so live stops and durable outcome rows agree:
    ```ts
    const rawParsedResetAt = copilotLimit?.resetsAt ?? limit?.resetsAt;
    const parsedResetAt =
      rawParsedResetAt !== undefined && Number.isFinite(rawParsedResetAt)
        ? Math.round(rawParsedResetAt)
        : undefined;
    ```
  - Defensively round in `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:134-137` as well:
    ```ts
    limitResetAt:
      usageLimitStop &&
      info.stopResetSource === 'error-derived' &&
      typeof info.stopResetAt === 'number' &&
      Number.isFinite(info.stopResetAt) &&
      info.stopResetAt > 0
        ? Math.round(info.stopResetAt)
        : null,
    ```
  - Add a regression test covering a sub-millisecond fractional reset (e.g., Antigravity `reset after 1h2m3.1234s` in APM spec and/or a fractional `stopResetAt` in `lane-completion-outcome.spec.ts` passing through `LaneOutcomeRowSchema.parse`).

---

### [Minor] `session-mismatch` spec does not actually exercise the `stopWindowKind` gate

- **Location:** `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts:5544-5569`
- **Problem:** The test `stamps no provenance on a session-mismatch exit that also matched a limit` uses a `codex` lane (`"You've hit your usage limit. Upgrade to Pro or try again at 5:05 PM.\n"`). `matchCodex` never populates `limit.windowKey`, so `expect(fields.stopWindowKind).toBeUndefined()` (`:5568`) passes even if `usageLimitStop` were removed from `agent-process-manager.service.ts:4386`.
- **Fix:** Use a Claude (`ptah-cli` with `anthropic` owner) lane emitting `'Weekly limit reached ∙ resets 5pm\n'` alongside the `session-mismatch:` error segment (or add a second case for it) so `limit.windowKey` is `'weekly'` and the test genuinely verifies that both `stopResetSource` and `stopWindowKind` are suppressed.

---

### [Minor] Continuation-clearing spec does not assert `stopWindowKind` before clearing

- **Location:** `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts:5586-5589`
- **Problem:** `clears both fields when the conversation continues` asserts `stopReason` and `stopResetSource` before `continueConversation()`, then asserts `stopWindowKind: undefined` after. Without asserting `stopWindowKind: 'weekly'` before `continueConversation()`, the test does not prove `stopWindowKind` was stamped prior to being cleared.
- **Fix:** Add `stopWindowKind: 'weekly'` to the pre-continuation `toMatchObject` at `:5586-5589`.

---

### [Minor] Untested D10 Copilot `rate-limit` parsed-reset path and R3 `engine.resetsAt === now` boundary

- **Locations:**
  - `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` & `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts`
  - `libs/shared/src/lib/utils/lane-limit-evidence.spec.ts:450-461`
- **Problem:**
  1. Per D10, a Copilot `kind: 'rate-limit'` prompt error with `resetsAt` sets `failureKind: undefined`, `rateLimited: true`, `stopReason: 'usage-limit'`, and `stopResetSource: 'error-derived'`, and persists `limitResetAt` through `lane-completion-outcome.ts:77-85,134-137`. The logic works as intended, but none of the new Phase A specs exercise the `rateLimited: true` + `failureKind: undefined` path.
  2. The R3 elapsed-engine-reset test (`lane-limit-evidence.spec.ts:450-461`) tests `NOW - MIN` but not the exact `engine.resetsAt === NOW` boundary (the implementation at `lane-limit-evidence.ts:313` handles `<= now` accurately via `engine.resetsAt > now`).
- **Fix:** Optionally add a `rateLimited: true, failureKind: undefined` case in `lane-completion-outcome.spec.ts` (and assert `stopResetSource: 'error-derived'` on a Copilot `rate-limit` reset in APM spec) plus an `engine.resetsAt === NOW` assertion in `lane-limit-evidence.spec.ts`.
