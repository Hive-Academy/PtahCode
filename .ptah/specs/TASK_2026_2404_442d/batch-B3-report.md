# Batch B3 report - Data plumbing (Component 4)

`LR/` = `libs/backend/lane-routing/src/lib/`. Nothing is committed.

## Files changed

- MODIFIED `LR/pipeline/model-call.ts` (R19). On the System One success branch, `outputTokens` is
  null and `usageUnreported: true` is set in two cases: usage is absent, or the provider reported
  `output_tokens: 0` while at least one answer carries a parsed `choice` (new
  `reportedOutputTokens`). A real count, or a 0 with no parsed answer, is kept and no flag is set.
  Both structured success branches (the parsed record and the `bad-output` record) set
  `usageUnreported: true`, because the structured completer never returns usage.
- MODIFIED `LR/pipeline/model-refine.ts`. This file is outside the B3 write set (see Deviation 1).
  `ModelRequestOutcome` gains `readonly usageUnreported?: boolean`. This is the only change.
- MODIFIED `LR/pipeline/preflight-answer.ts` (R18.2, R18.3, R19).
  - `UsageTally` gains `unreported?: boolean`. `emptyTally()` sets it to `false`.
  - `noteUsage` sets `tally.unreported = true` only after its `!outcome.sent` return. A call that
    sent no request (`requests === 0`) can therefore never carry the flag (R19.1a).
  - A low-confidence `modelProposal` is now `{option, value, confidence, threshold}`. `value` is
    `labeledValue(question.values, option)`: a `TASK_TYPES`/`DEPTHS` member, or null when the
    label is out of range. `threshold` is `CONFIDENCE_THRESHOLD`.
  - A skill-table answer's facts carry `proposal: {value, confidence, threshold}`.
  - New exported `isProposalLabel(s)`, which matches `/^o[1-9]\d*$/`.
- MODIFIED `LR/reasons/compile-reasons.ts`.
  - `assertScore` now accepts any integer, as `ChosenEntrySchema.score` does (R15.1, AD11). The
    unused `SCORE_MIN`/`SCORE_MAX` imports are removed.
  - `PreflightAnswerFacts` gains an optional `proposal`.
  - `compilePreflightReasons` adds one line after a skill-table answer that has a proposal:
    `<name> fell back to skill table: <cause>, proposal <value> at <confidence> below <threshold>`.
    The line is built from the enum value and numbers only. The opaque label is never printed.
- MODIFIED `LR/matrix/capability-matrix.store.ts` (R10.3). `CapabilityMatrixSnapshot` gains
  `seedStale?: boolean`. `load()` always sets it, to true when any seed value cell is past
  `isStale(asOf, nowMs)` (new `hasStaleSeedCell`).
- MODIFIED `LR/pipeline/gather.ts` (R10.3). `GatheredCall` gains `seedUnmatched?: string`, which
  holds the `catalogReason` that was already computed. The same line also stays in
  `matrix.reasons` for the trace.
- MODIFIED `LR/route-candidate-source.port.ts` (R9.2). New exported `RouteLimitWindow
  {name, usedPct: number|null, resetsAt: number|null}`, and `RouteLimitEvidence.window?`. B6's MCP
  adapter fills this window.
- MODIFIED `LR/ranking/candidate.types.ts` (R9.2). `LaneCandidate.limitWindow?` is copied by
  `toLaneCandidate` from `entry.window`. The strict four-field `limitEvidence` is unchanged.
- Specs: `LR/pipeline/model-call.spec.ts`, `LR/pipeline/preflight-answer.spec.ts`,
  `LR/reasons/compile-reasons.spec.ts`, `LR/pipeline/gather.spec.ts`,
  `LR/matrix/capability-matrix.store.spec.ts`.

## Acceptance -> specs

| Req | Spec |
|---|---|
| R19.1 (0 with parsed answer, or absent usage -> null + flag) | `model-call.spec.ts` "usage token reporting (R19)": "reports a provider 0 behind a parsed answer as unreported, not 0 (R19.2 reproduction)", "reports absent usage as unreported", "keeps a real count and sets no flag", "keeps a reported 0 when no answer was parsed", "marks a structured success as unreported ..." |
| R19.1 tally | `preflight-answer.spec.ts` "usage tally (R19)": "flags an unreported count from a sent request", "keeps the flag once set and counts real usage otherwise" |
| R19.1a (no flag, `requests === 0`) | `preflight-answer.spec.ts` "sets no flag when no request was sent (R19.1a)"; `model-call.spec.ts` "sets no flag on a request that was not sent" |
| R19.2 record | The observed `0` comes from the System One success branch, which copied `usage.output_tokens` verbatim through `tokenCount`. I reproduced it with a unit fixture, `usage:{input_tokens:2140, output_tokens:0}` plus a parsed `o1` answer. Before the fix this fixture yields `outputTokens: 0`. After the fix it yields `null` + `usageUnreported`. No live model call was made. |
| R18.2 | `preflight-answer.spec.ts` "decodes a low-confidence label and names the fallback in the reasons", "keeps an out-of-range label undecoded"; `compile-reasons.spec.ts` "names the skill-table fallback with the decoded proposal and its threshold (R18.2)", "adds no fallback line for a model answer even when a proposal is passed" |
| R18.3 | `preflight-answer.spec.ts` "tells a persisted label from a decoded value" (no `TASK_TYPES`/`DEPTHS` member matches) |
| R10.3 inputs | `capability-matrix.store.spec.ts` "flags seedStale only when a seed cell is past the staleness age (R10.3)"; `gather.spec.ts` "starts the real matrix store before listing and reports the unmatched seed once" (asserts `seedUnmatched`) and "prefers limitEvidence ..." (asserts it is absent) |
| R9.2 plumbing | `gather.spec.ts` "carries the reported usage window onto the lane and never invents one (R9.2)" |
| Score guard (B1 note) | `compile-reasons.spec.ts` "accepts any integer score, as the result schema does (R15.1, AD11)": 112 and -5 accepted; 50.5 and NaN refused |

## Verification

- `node scripts/verify.mjs --exec --task b3-jest -- npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath <the 5 specs above>`:
  "Test Suites: 5 passed, 5 total; Tests: 183 passed, 183 total", exit 0
  (`.ptah/tmp/b3-jest.log`). The first run failed once, at
  `capability-matrix.store.spec.ts:828`, which asserts the exact snapshot key list. I updated the
  expectation to include `seedStale`.
- `npx eslint <8 source files + 5 specs>`: 0 errors and 2 warnings. Both warnings are
  `max-lines`: `gather.ts` has 933 lines and `compile-reasons.ts` has 807. Both files were
  already over 700 lines before this batch; B3 added about 6 lines to `gather.ts` and 25 to
  `compile-reasons.ts`. Log: `.ptah/tmp/b3-eslint.log`.
- `ptah_get_diagnostics` (errors) on `preflight-answer.ts`, `model-call.spec.ts`,
  `gather.spec.ts` and `capability-matrix.store.ts`: 0 errors. Its coverage figure came back as
  `analyzed: null`, so this does not replace the project typecheck.
- Not run, as the brief instructs: the project-wide `--related`, lint and typecheck. The
  orchestrator runs those after B2 and B3.

## Deviations

1. **`ModelRequestOutcome` is declared in `LR/pipeline/model-refine.ts`, not in `model-call.ts`.**
   Plan C4 places the field in `model-call.ts`. Adding it to the interface was the only way to type
   `usageUnreported` without a cast. The edit is one additive optional field. `model-refine.ts`
   is not in B2's write set, and B4 owns it next.
2. **`UsageTally.unreported` is optional (`unreported?: boolean`), not required.** About 17
   hand-built tallies in `assemble-gate.spec.ts`, `assemble-gate.trace.spec.ts` and
   `live-model-options.spec.ts` are outside B3. A required field would break them. `undefined`
   reads as `false`, and `emptyTally()` sets `false`.
3. **The R18.2 reason is a separate line after the answer's existing line, and it is emitted only
   when a proposal exists** (the low-confidence path). Other skill-table causes, such as
   `timeout`, are already named by the existing `fallback cause <x>` clause. This also leaves
   every existing exact-reasons expectation unchanged.
4. **`usageUnreported` is also set on the structured `bad-output` success branch**, not only on
   the `:372-382` branch. R19.1 says "reported no usage" for any request that was sent and
   succeeded.

## Expected break in a spec owned by B5 (not edited)

- `LR/route-decide.preflight.spec.ts:449` uses
  `expect(result.depth.modelProposal).toEqual({ option: 'o2', confidence: 0.4 })`. The proposal
  now also carries `value: 'Partial', threshold: 0.5` (R18.2). Line 446 uses `toMatchObject` and
  still passes. B5 owns this file (plan line 765) and should change line 449 to the decoded shape,
  or to the wire shape once `decide()` returns `PreflightWire`.

## Exported names for B4/B5/B6

- `RouteLimitWindow` (type, `LR/route-candidate-source.port.ts`) and `RouteLimitEvidence.window?`.
  This type is not in the lib barrel. If the MCP adapter needs the named type, B6 must add it to
  `src/index.ts`; the structure already works through `RouteLimitEvidence`.
- `LaneCandidate.limitWindow?` (`LR/ranking/candidate.types.ts`).
- `CapabilityMatrixSnapshot.seedStale?` (always set by `load()`); `GatheredCall.seedUnmatched?`.
- `ModelRequestOutcome.usageUnreported?` (`LR/pipeline/model-refine.ts`).
- `UsageTally.unreported?`, `isProposalLabel(value)` (`LR/pipeline/preflight-answer.ts`).
- `PreflightAnswerFacts.proposal?` (`LR/reasons/compile-reasons.ts`).
- The pre-flight `modelProposal` now always carries `value` and `threshold`. Once B5 confirms that
  the gate path (`phase-resolve.ts`, B4) fills them too, `ModelProposalSchema` can make both
  fields required.

## Out-of-scope observations

- `ranking/spread.ts:245` still rejects scores above `SCORE_MAX`. B2 owns R15 there.
- The `usage-unreported` route warning is built from `tally.unreported` in B5. `usageOf()` does
  not expose the flag, because `PreflightResult['usage']` is strict.
