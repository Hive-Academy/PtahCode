# Batch E1 report — decision-guard inputs (TASK_2026_2354_d7a8)

Status: done. E1 adds no guard and does not change request behavior. No request was sent to Ollama.

## Changes
- `libs/backend/lane-routing/src/lib/decision-model/system-one.client.ts`
  - `SystemOneFailureCause` now also includes `'model-cold'`.
  - New exported union `SystemOneSkipCause = 'model-cold' | 'unclassified' | 'low-memory' | 'backoff' | 'unreachable'`. E1b re-uses it for `DecisionGuardSkipCause`.
  - `SystemOneCallFailure` gains `readonly skipped?: SystemOneSkipCause`, with a doc comment: it is set only for a guard skip, where no request was sent.
  - No runtime code changed. The client never produces `'model-cold'` and never sets `skipped`.
- `libs/backend/lane-routing/src/lib/decision-model/ollama-catalog.schema.ts`: `OllamaTagEntrySchema` gains `size: z.number().int().nonnegative().optional()`, documented as model file bytes. `OllamaTagEntry` infers the new field.
- `libs/backend/lane-routing/src/lib/decision-model/system-one.residency.ts`: `labelMatches` is now `export function`, with a doc comment. The function body did not change.
- `libs/backend/lane-routing/src/lib/di/tokens.ts`: adds `DECISION_GUARD: Symbol.for('LaneRoutingDecisionGuard')` after `DECISION_CALLER`, using the existing pattern. `LaneRoutingDIToken` picks it up.

## Tests
- `system-one.residency.spec.ts` (extended): a new case runs `labelMatches` directly against the existing behavior. It covers an exact match, untagged → `:latest`, a non-latest tag that is not matched, a tagged request against `:latest`, a name that only shares a prefix, an `undefined` label, and an empty request. The existing `residentFromPsBody` cases still pass unchanged.
- `ollama-catalog.schema.spec.ts` (new): no spec covered the schema module. `decision-model.catalog.spec.ts` tests the catalog service and does not import the schema. The new spec checks that `size` may be absent, that `0` and `5_800_000_000` are accepted, and that `-1`, `1.5`, `'5800000000'` and `null` are rejected.

## Verification
1. `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath .../system-one.residency.spec.ts .../ollama-catalog.schema.spec.ts`
   ```
   PASS lane-routing .../system-one.residency.spec.ts
   PASS lane-routing .../ollama-catalog.schema.spec.ts
   Test Suites: 2 passed, 2 total
   Tests:       10 passed, 10 total
   ```
   PowerShell printed a `NativeCommandError` banner because jest writes to stderr. The run itself passed.
2. `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` produced no output, exit 0. The wider `SystemOneFailureCause` broke no exhaustive switch.
3. `npx eslint` on the 4 source files and 2 spec files produced no output, exit 0.

## Exports needed
None for E1. All new names are used inside the library: E1b imports `SystemOneSkipCause` and `labelMatches` by relative path. `DECISION_GUARD` is public already through `LANE_ROUTING_TOKENS` (`src/index.ts:10`). The plan's public `DecisionGuardSkipCause` export (step W1b) stays with E1b and the coordinator.

## Decisions
| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Create `ollama-catalog.schema.spec.ts` | add schema asserts to `decision-model.catalog.spec.ts` / new spec next to the source | No existing spec imports `OllamaTagEntrySchema`. The brief allows a new spec when no existing spec covers the module. The new spec has 3 cases. | yes |
| Place `DECISION_GUARD` right after `DECISION_CALLER` | append at the end | The token groups decision-model entries together. | yes |
| Keep `labelMatches` in place and export it | move it to a shared helper | The brief says to export it with no behavior change. | yes |

## Not done
Nothing in scope. Ruled out by design: the guard itself (E1b), wiring and caller changes (E2+), and any `src/index.ts` edit.
