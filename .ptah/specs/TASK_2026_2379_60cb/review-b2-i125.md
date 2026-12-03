# Review B2 part 1 (I1/I2/I5)

Verdict: APPROVE (no blockers or majors; minor follow-ups listed).
Evidence: focused jest passed — shared plan-limits specs (model-pools, lane-state, window-state) 99 tests; auth-providers ledger + plan-usage specs 144 tests.

## Judged points
1. Pool rules (`model-pools.ts:15-24`): anchored `^`, vendor prefix limited to `anthropic/`, `openai/`, `google/`; disjoint (claude|gpt vs gemini). Spec covers `other/gemini`, `openai/claude`, `claudette` -> unmapped. Unmapped model/group -> `poolAlternatives` or unscoped (`lane-state.ts:150-172`): conservative. OK.
2. Ledger: Antigravity keys are already `other:<group-slug>` so same-duration windows are distinct; `modelScope` pool key now derived from group before `allowanceId` on record, restore and snapshot paths. Persisted `group` is optional, so old files read fine. Legacy records without group stay unscoped (apply to all models; conservative, no collision since keys differ). OK.
3. lane-state: severity order at-limit > near-limit > unknown > confirmed-room (`lane-state.ts:377-383,430-435`); `classifyOwnerModelLimits` requires same owner relation, else classifies `undefined` (no borrowing). New exports are additive; `windowModelScope` signature only gains an optional field. OK.
4. window-state: `unofficialPoolState` runs after authoritative/reset/usage-unknown/estimated/aged checks and before not-confirmed (`window-state.ts:268-290`); requires pool-key scope, `available` status, fresh, no reset passage. Authoritative paths untouched. OK.

## Findings
| Sev | File:line | Finding / fix |
|---|---|---|
| minor | `model-pools.ts:75-76` | `normalizeModelPoolWindow` overwrites an existing declared `modelScope` with `undefined` when `group` is present but unmapped. Only Antigravity sets `group` today, so no live impact. Fix: return `window` unchanged when `modelScope` resolves to `undefined`. |
| minor | `plan-limit-ledger.persistence.ts:82` | `group` has no max length (siblings use `.max(64)`). Fix: `z.string().trim().max(64).optional()`. Also, `strictObject` makes an older build discard a ledger written with `group` (downgrade only). |
| minor | `window-state.ts` `unofficialPoolState` | 90 is hardcoded, not `ctx.nearLimitPercent`. Matches the plan, but note that a configured threshold above 90 is bypassed for unofficial pool windows. |
| minor | `lane-state.ts:150-172` | For an unmapped or missing model, the base `ApplicableLimits.windows` holds only unscoped windows; per-pool windows live in `poolAlternatives`. `classifyLaneState` handles it, but any consumer that reads `.windows` directly (formatters/evidence in I8) must also iterate `poolAlternatives`. Document in the type, or flag for the I8 batch. |
| minor | `lane-state.ts` | `classifyOwnerModelLimits` is exported but has no direct consumer yet; ensure I3 and the spawn gate use it, so the same-owner check is not re-implemented. |

## Orchestrator resolution

- Minor 1 fixed: `normalizeModelPoolWindow` returns the window unchanged for an unmapped group.
- Minor 2 fixed: persisted `group` is `z.string().trim().max(64).optional()`.
- Minors 3-5 carried to B3/B5 briefs (configured near-limit threshold note; I8 formatters must
  iterate `poolAlternatives`; I3 and the spawn gate use `classifyOwnerModelLimits`).
- Rerun: shared plan-limits specs 99 passed; auth-providers ledger + plan-usage specs 144 passed.
