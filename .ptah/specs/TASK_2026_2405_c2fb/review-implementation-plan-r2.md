VERDICT: APPROVED

Scoped re-review of `.ptah/specs/TASK_2026_2405_c2fb/implementation-plan.md` against `review-implementation-plan.md` (F1–F5) and `review-response.md`.

| Finding | Resolved | Evidence |
|---|---|---|
| F1 (`alternativeLine` and `planLimitRows` ignore `recent-failure`) | yes | Plan U7 (`:147-152`), Component 4 (`:364-378, 383-390`), Test plan (`:532`), and Batch 2 (`:604, 610-611`) now specify exact `alternativeLine` (`agent-limit.formatter.ts:579-606`, skipping `noWindowsDetail` at `:562-577`) and `planLimitRows` (`:409-505`, checking before `evidence \|\| noSource` at `:481` and appending a `(recent failure)` row when windows exist) behaviour and tests for `grok` (no usage source), `cursor` (no snapshot), and pooled `antigravity`. |
| F2 (`deriveLaneLimitVerdict` reset-expiry ordering & window drop) | yes | Plan U4(a)/(b) (`:120-126`), Component 1 steps 1–7 (`:224-240`), verification seam (`:263-271`), Test plan (`:533-534`), Decision T12 (`:565`), and Batch 1 (`:593`) retain future-reset stops (`stopResetAt > now`) across `windowMs` and scope passed-reset cutoffs (`max(stop.at, stop.stopResetAt)`) per signal (`at > cutoff`), covering both edge cases and counter-cases (`lane-outcome.types.ts:181-212`, `agent-process.types.ts:420-425`). |
| F3 (pooled `localEvidence.lane` diverges from `pools`) | yes | Plan Component 1 (`:222, 244-246, 272-273`), Component 3 (`:321-325, 344-346`), Test plan (`:535`), and Decision T11 (`:564`) add `worstLaneLimitVerdict` (matching private `laneStateSeverity` in `lane-state.ts:448-453` without editing D5-protected `lane-state.ts:391-401`) and roll up `localEvidence.lane` from `pools`, with dedicated unit/limits/tool tests. |
| F4 (`ptah-core-prompt.ts` golden fixture, `agent-sdk` checks, A3) | yes | Plan Component 6 (`:453-458`), Component 7 (`:465-472`), Decision T10 (`:563`), Batch 4 (`:630-638`), and Files affected (`:666-667`) drop the `ptah-core-prompt.ts:80` edit, keep `sdk-query-options-builder.golden.json` (`ptah-core-prompt.spec.ts:21-24`) and `plan-lane-tool-policy.ts:21` (`plan-lane-allowlist-drift.spec.ts:39-45`) untouched, rely on the deferred tool description (`:400-404`), and verify an empty `libs/backend/agent-sdk` diff in Batch 4. |
| F5 (U2/U5/U6 wording, `blockedColumn` export, `vendor-roster-drift.spec.ts` path) | yes | Plan U2 (`:104`) adds `statusLines: string[]`; U5/U6 (`:135-143`) align `why` as exact `blockedColumn(laneBlock(limit, now))` prefix plus optional `; retry estimated after <iso> (estimated)` suffix; Component 4 (`:379`) marks `blockedColumn` (`agent-limit.formatter.ts:308`) for export; Component 6 (`:451-452`) corrects the path to `libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts`. |

## New Blocking / Serious Issues

None. D5-protected files remain outside the write set, and the new `grok`/`cursor` formatter cases and F2 edge/counter-cases are specified and testable.
