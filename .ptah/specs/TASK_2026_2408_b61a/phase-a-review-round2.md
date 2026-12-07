# Phase A Code-Logic Re-Review (Round 2) — TASK_2026_2408_b61a

VERDICT: APPROVED

Commit reviewed (branch `feat/limit-window-reset`):
- `5fe6fe1d35` — `fix(cli-agent-runtime): round fractional-ms parsed limit resets`

---

## Resolution of Round 1 Findings

1. **[Moderate] Fractional-millisecond parsed resets silently coerced to `null` — Resolved.**
   - `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4372-4376`: computes `rawParsedResetAt = copilotLimit?.resetsAt ?? limit?.resetsAt`, validates `rawParsedResetAt !== undefined && Number.isFinite(rawParsedResetAt)`, and rounds with `Math.round(rawParsedResetAt)`. Live `stopResetAt` and persisted `limitResetAt` now agree on integer Unix milliseconds, and non-finite inputs cleanly fall through to `undefined` rather than stamping `'error-derived'`.
   - `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:134-141`: defensively gates `limitResetAt` on `usageLimitStop && info.stopResetSource === 'error-derived' && typeof info.stopResetAt === 'number' && Number.isFinite(info.stopResetAt) && info.stopResetAt > 0` and rounds with `Math.round(info.stopResetAt)`, matching `LaneOutcomeRowSchema.limitResetAt` (`z.number().int().finite().positive().nullable().default(null).catch(null)`).
   - Regression coverage verified non-vacuous:
     - `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts:5498-5513` emits an Antigravity `Resets in 1h2m3.1234s.` quota notice (`ANTIGRAVITY_QUOTA_NOTICE` → `resolveRelativeReset` yields `observedAt + 3_723_123.4`, which would fail `Number.isInteger(fields.stopResetAt)` without rounding) and asserts `stopReason: 'usage-limit'`, `stopResetSource: 'error-derived'`, numeric type, and `Number.isInteger`.
     - `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts:342-349` passes `stopResetAt: reset + 0.456` and asserts exact integer output `limitResetAt: reset`.

2. **[Minor] `session-mismatch` spec did not exercise the `stopWindowKind` gate — Resolved.**
   - `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts:5561-5585` now uses `owner('anthropic', 'account')` + `spawnLane('ptah-cli')` emitting `'Weekly limit reached ∙ resets 5pm\n'` alongside the `session-mismatch:` error segment. Under `laneLimitWording('ptah-cli', 'anthropic')`, this matches `CLAUDE_LIMIT_REGEX` with `windowKey: 'weekly'`, so `expect(fields.stopWindowKind).toBeUndefined()` now genuinely fails if the `usageLimitStop` gate at `agent-process-manager.service.ts:4390` is removed.

3. **[Minor] Continuation-clearing spec did not assert `stopWindowKind` before clearing — Resolved.**
   - `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts:5601-5605` now asserts `stopWindowKind: 'weekly'` before calling `continueConversation()` and `stopWindowKind: undefined` afterward.

4. **[Minor] Untested D10 Copilot `rate-limit` path and R3 `engine.resetsAt === now` exact boundary — Deferral accepted.**
   - Confirmed acceptable and non-blocking: both paths were verified behaviorally sound in Round 1 (`lane-completion-outcome.ts:77-85,134-141` and `lane-limit-evidence.ts:313`), and the additional spec cases were explicitly optional.

---

## Remaining Findings

None.
