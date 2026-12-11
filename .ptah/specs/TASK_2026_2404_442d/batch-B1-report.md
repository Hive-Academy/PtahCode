# Batch B1 report - Contracts and constants (Component 1)

Paths are relative to `libs/backend/lane-routing/src/lib/` (`LR/`) unless they are full paths.

## Files changed

- CREATED `LR/contracts/decision-brief.schema.ts`: C1 brief schema (enums, `SpawnDoSchema`, card,
  lane ledger, `DecisionBriefSchema`) with the card and route `superRefine` invariants, and
  `RouteDecideWireSchema`.
- CREATED `LR/contracts/decision-brief.schema.spec.ts`: tests for the schema invariants.
- MODIFIED `LR/contracts/route-decide-result.schema.ts`: C2. `ConfidenceSchema` and `ExcludedSchema`
  are now exported. `ModelProposalSchema` gains `value` and `threshold`. `ScoreParts.priorSource` adds
  `'local'`, and the parts gain `cellScore`. `ChosenEntry.score` is now any integer. `AnswerSchema`
  takes the proposal schema as a parameter. New `PreflightWireSchema` and `PreflightWire`. The
  imports of `SCORE_MIN` and `SCORE_MAX` were removed because nothing uses them now.
- MODIFIED `LR/contracts/route-decide-args.schema.ts`: C3. Adds `BRIEF_DETAILS` and `BriefDetail`.
  One `DetailSchema` object is set as optional on both stage branches. The enum error message
  names the allowed values and the stage. `superRefine` rejects `detail` on pre-flight with path
  `['detail']`.
- MODIFIED `LR/routing-constants.ts`: adds `EFFORT_FLOOR_SAMPLES` (= `BLEND_PRIOR_WEIGHT`),
  `ROUTE_BRIEF_TTL_MS`, `RECENT_USAGE_LIMIT_WINDOW_MS`, `BRIEF_WHY_MAX`, `WARNING_DETAIL_MAX` and
  `BRIEF_FALLBACKS_MAX`.
- MODIFIED `LR/contracts/contracts.spec.ts`: adds the describe blocks "additive gate fields (C2)" and
  "PreflightWireSchema (R18.1)". The existing fixtures are unchanged.
- MODIFIED `LR/contracts/route-decide-args.schema.spec.ts`: adds the describe block
  "route-decide detail (R1.3)".
- MODIFIED `libs/backend/lane-routing/src/index.ts`: exports the brief and wire schemas, the
  enums and the types (listed below).

## Acceptance

| Item | How it is met | Spec |
|---|---|---|
| R1.3 | A `detail` value outside the enum fails with "detail applies only to stage gate-0.1 (allowed: 'brief' \| 'trace')". So does `detail` on pre-flight, with path `['detail']`. `brief`, `trace` and an absent `detail` are accepted on gate-0.1. | `route-decide-args.schema.spec.ts` "route-decide detail (R1.3)" (4 tests) |
| R1.1 (schema) | When `detail:'brief'`, any card `trace`, `overallSource`, `overallConfidence`, `excluded`, `reasons`, `traceOmitted` or `usage.costUsd` is rejected. All of them are accepted in trace mode. The strict card has no `candidates`, `explanation` or `reason` key. | `decision-brief.schema.spec.ts` "R1.1: a brief carries no trace field" |
| R3.2 | A chosen card's `why` must contain `confidence.decidedBy`, and `why` has at most `BRIEF_WHY_MAX` (160) characters. | "R3.2: why names confidence.decidedBy" |
| R7.6 | An unavailable card with `exclusion.reason:'reviewer-family'` needs `needsDisclosedFallback:true`. `independence-weakened` is a valid warning. A chosen review card needs `reviews`. | "R7.6: reviewer-family keeps the disclosed-fallback invariant" |
| R8.1 | No card `do` and no fallback `do` may name an executor in `unavailable[]`: lane `cli`/`ptahCliId`, `subagent:<type>`, `child-session`. Each executor is listed once, and `state` is limited to the five phase-independent values. | "R8.1: unavailable executors are never named" |
| Additive | The existing fixtures in `contracts.spec.ts` validate without edits. A legacy `{option, confidence}` proposal still parses. `priorSource:'local'`, `cellScore` and a score of 112 now parse. | "additive gate fields (C2)" |

The card invariants listed in C1 are also covered: chosen and unavailable required and forbidden
fields; `source` is `pin` exactly when the reason is `pin-unavailable`; `route.phaseId` equals the
card phase; a lane `do` has exactly one of `cli`/`ptahCliId`; `do.args` has no prompt or branch keys;
`report.kind` is `review` exactly on review-kind cards; at most 2 fallbacks; `on` is not empty; the
`trace` row has the card's phase and status.

## Verification

- `npm run verify -- -t lint,typecheck -p @ptah-extension/lane-routing`: "2 tasks: 2 succeeded",
  exit 0 (log `.ptah/tmp/b1-lint-typecheck.log`).
- `npm run verify -- --related -p @ptah-extension/lane-routing`: "1 task: 1 succeeded", exit 0
  (log `.ptah/tmp/b1-related.log`). Nx hid the Jest summary, so I also ran the 3 contract specs
  under the verify lock:
  `node scripts/verify.mjs --exec --task b1-contract-specs -- npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath <3 specs>`:
  "Test Suites: 3 passed, 3 total; Tests: 111 passed, 111 total" (log `.ptah/tmp/b1-specs.log`).
- Not run: the checks of downstream projects such as vscode-lm-tools and ptah-electron, which
  were out of scope for this batch. The type changes only add or widen fields.

## Deviations from the plan

1. **`ModelProposalSchema.value` and `threshold` are optional, not required.** The batch says
   today's fixtures must keep validating unchanged. The producers (`assemble-gate.ts:743` and
   `preflight-answer.ts:164`) and the stored or fixture proposals (`route-decide.gate.spec.ts:1678`,
   `route-record.registry.spec.ts:18`) carry `{option, confidence}` only. Making the fields
   required would break those files, which are outside B1. The wire form (`PreflightWireSchema`)
   requires `value` and `threshold`. The batch that fills them (R18, pipeline) can make them
   required later.
2. **`RouteDecideWireSchema` lives in `decision-brief.schema.ts`, not in
   `route-decide-result.schema.ts`.** The brief schema imports `ChosenEntrySchema`,
   `UnavailableEntrySchema`, `ConfidenceSchema`, `ExcludedSchema` and `PreflightWireSchema` from
   the result schema. Defining the union in the result schema would create an import cycle, and
   the module-level `const` would then be in the temporal dead zone. `PreflightWireSchema` stays in
   the result schema as planned.
3. **`BRIEF_DETAILS` is defined in `route-decide-args.schema.ts` and re-exported from
   `decision-brief.schema.ts`.** The args schema needs it, and importing it from the brief schema
   would create a cycle: args -> brief -> result -> args (`DEPTHS`).
4. **Type names carry a `Brief` prefix:** `BriefCard`, `BriefWarning`, `BriefFallback`,
   `BriefReviews`. The sketch's `Card` and `Warning` are too generic for the library barrel.
5. **Small invariants added beyond C1:**
   - an unavailable card's `source` is not `model`, as with today's `UNAVAILABLE_SOURCES`;
   - `traceOmitted` is absent in brief mode, because it is trace-only;
   - each executor appears once in `unavailable[]`;
   - `expiresAt` is not before `issuedAt`;
   - the card `trace` row has the card's phase and status;
   - `truncated` has 1 or 2 entries.
6. `issuedAt`, `expiresAt` and `window.resetsAt` use `z.iso.datetime({ offset: true })`, the zod
   4.6 ISO form. It accepts `Z` and offset times with any fractional precision, including the
   output of `Date.prototype.toISOString()`.

## Exported names for later batches

From `LR/contracts/decision-brief.schema.ts` (barrel names marked with *):

- Schemas: `DecisionBriefSchema`*, `RouteDecideWireSchema`*, `BriefCardSchema`, `SpawnDoSchema`,
  `BriefWarningSchema`, `ConfidenceBriefSchema`, `ReportPrefillSchema`, `ReviewsSchema`,
  `BriefFallbackSchema`, `LaneLedgerSchema`.
- Enums: `BRIEF_DETAILS`*, `DECIDED_BY`*, `FALLBACK_TRIGGERS`*, `WARNING_CODES`*, `REFRESH_TRIGGERS`*,
  `UNAVAILABLE_STATES`*.
- Types: `DecisionBrief`*, `RouteDecideWire`*, `BriefCard`*, `BriefWarning`*, `BriefFallback`*,
  `BriefReviews`*, `SpawnDo`*, `ConfidenceBrief`*, `ReportPrefill`*, `LaneLedgerEntry`*,
  `UnavailableExecutor`*, `DecidedBy`*, `FallbackTrigger`*, `WarningCode`*, `RefreshTrigger`*,
  `UnavailableState`*, `BriefDetail`*.

From `LR/contracts/route-decide-result.schema.ts`: `PreflightWireSchema`*, `PreflightWire`*,
`ConfidenceSchema`, `ExcludedSchema`.

From `LR/contracts/route-decide-args.schema.ts`: `BRIEF_DETAILS`*, `BriefDetail`*.

From `LR/routing-constants.ts`: `ROUTE_BRIEF_TTL_MS`, `RECENT_USAGE_LIMIT_WINDOW_MS`, `BRIEF_WHY_MAX`,
`WARNING_DETAIL_MAX`, `BRIEF_FALLBACKS_MAX`, `EFFORT_FLOOR_SAMPLES`. These are internal and not in
the barrel.

## Out-of-scope observations

- `compile-reasons.ts:251` and `spread.ts:245` still reject scores above `SCORE_MAX`. When B2 or B4
  puts the additive total into the row `score` (R15.1), those checks need the matching change.
- The schema does not tie `report.routingSource` to the card `source`. B5 should set them equal,
  or the schema can enforce it once B5 confirms the mapping.
