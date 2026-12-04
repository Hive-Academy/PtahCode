# Code logic review: wave 1
Verdict: REVISE
Review family: kimi-code. Implementer families: codex, antigravity.

## Blocking

None.

## Serious

1. `libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.ts:282-289` — The Gemini 4 Hydrogen row is measured at `high`, but its alias target omits `effort`. `compileSeed` therefore creates the `*` effort profile (`seed-source.ts:213-223`). A lane using `gemini-4-hydrogen-high` at `medium` or `max` can receive the high-effort `strong` value through wildcard fallback (`capability-matrix.store.ts:490-496,550-559`). This violates D32's rule against any-effort inference and can change ranking without evidence. **Fix:** add `effort: 'high'` to this target. Extend the asset spec to require every target effort to equal its benchmark effort. Add a resolution fixture proving that another effort gets no seeded value.

## Moderate

1. `libs/backend/lane-routing/src/lib/decision-model/decision-guard.ts:186-198,238,308` — D34 is confirmed. A `loads: true` ticket clears `loadInFlight` only through `settle`. If a caller never settles, every later `admit` exits at line 238 before its residency probe. The key stays blocked for the process lifetime. E2 must call `settle` in `finally` for every returned ticket. With that proof, the guard itself should not expire a live reservation. Without that proof, D34 requires an expiry of `SYSTEM_ONE_LOAD_TIMEOUT_MS` plus margin. This can stall decision-model calls; it cannot break a lane config or lose data.

## Minor

None.

## Checked and correct

- `DecisionGuard` — Short-budget cold local and remote paths skip before POST. Concurrent admits cannot hold two active load tickets. Null residency, back-off start/reset, custom 404/401/5xx/timeout classification, and the loopback memory rule match the contracts.
- AB1 — `route-namespace.builder.ts:98-110` enables CLI fallback, uses `effectiveLaneState`, and keys Ptah CLI rows by `ptahCliId`. Missing, failed, and rejected lookups remain unknown through `gather`.
- D1 — The no-file `compileSeed` path preserves old matrix and drop behavior. `whollyInvalid` follows the approved row-based definition. The copied-kind rule can reject genuine multi-kind source rows, but that conservative exclusion is explicit in the approved plan. License validation enforces syntax; source declaration remains a research obligation.
- D4 — All 11 rows satisfy the document schemas, and all alias keys are exact. No Kimi alias exists. Every codex target uses `max`; Serious 1 records the Antigravity exception.
- B0 — Every added field on an existing contract is optional. The shared type edits introduce no runtime behavior.

Review was static, as required. No tests or builds were run. The AB1 batch report records that its Jest spec could not execute because `marked` did not resolve.
