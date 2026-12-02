# Review B1 part G (G1-G4)

Verdict: APPROVE, with one major follow-up that I recommend fixing in this batch because the change is small.

Checks run: gather.spec, route-decide.gate.spec, route-decide.rank-for-spawn.spec, capability-matrix.store.spec and compile-reasons.spec. 246 of 246 tests pass.

## Judged points

1. **Rows deviation: acceptable, no change required.**
   - The host builds a fresh array and a fresh `Map` on every `rows()` call (route-namespace.builder.ts:112-116). The shared builder-level `rowsById` is gone, so nothing leaks between calls.
   - Gather captures `rows.rowsById` from its own `rowsPromise` into a per-call closure variable (gather.ts:171-173). The tool proof then passes that map (gather.ts:192-195).
   - The later `[...rows.rows]` copy (gather.ts:213) does not matter, because the map is read before any copy. The property is non-enumerable and optional, so `filter` and spread copies simply drop it. Gather never reads it from a copy.
   - Fallback if the map is missing is `tools` returning `null` ("unavailable") for lanes. That fails closed, not silently open.
   - Weakness: the contract is implicit, because the metadata lives on an array instance. See the minor row 3.
2. **Timeout and cancellation: sound.**
   - Matrix, limits and listing start together. Matrix starts first, after the existing microtask flush (gather.ts:224-249).
   - Every read goes through `withinBudget`, which observes losing promises and clears its timer. I found no unhandled rejection and no leaked timer.
   - `onOutcomesSettled` ignores aborted or post-cutoff settlements (gather.ts:688). `matrix-timeout` is always emitted, and `outcomes-timeout` only when outcomes were still pending (gather.ts:708). Settled outcome figures survive into the neutral snapshot.
   - Per-row limit reads: the inner duration is `remaining - 25 ms`, and a duration of 0 or less skips the provider call (gather.ts:375-391). Settled rows are kept, and only timed-out rows are synthesized (gather.ts:407-409).
3. **Tests are not tautological.**
   - gather.spec.ts:255-290 asserts parallel singleton calls, an equal `deadlineMs` of 75, and an abort on the pending row only. It also asserts that fast rows keep real evidence and that only the slow row gets `lookup: 'timeout'`.
   - The G4 tests in gate.spec and rank-for-spawn.spec use the real `CapabilityMatrixStore`, a seed file, and a catalog whose refresh never settles. They assert `sampleCount` 5, a numeric `prior`, `limitEvidence` ok and confirmed-room, and no `seed-catalog-unmatched` for the timed-out family.

## Findings

| # | Severity | Location | Finding | Fix |
|---|----------|----------|---------|-----|
| 1 | major | gather.ts:653-657 | Only listing status `'timeout'` marks a family as incomplete. Families whose listing status is `error`, `empty` or `unregistered` also have `models: []`. Every seeded profile for those families is then reported as `seed-catalog-unmatched` in the result reasons. This is a false "no installed lane" claim and goes beyond the timeout case G1 asked about. In catalog mode, `error` comes from gather.ts:539. | Treat any `facts.status !== 'ok'` as incomplete: `if (facts === undefined \|\| facts.status !== 'ok') incompleteFamilies.add(lane.family)`. Add a test with an `error` listing. |
| 2 | minor | gather.ts:134 | An infinite deadline now means no gather cap and no `GATHER_BUDGET_MS` bound. Production deadlines are always finite (route-decide.service.ts:240,274), so this only affects tests and direct callers. Before this change `capRouteDeadline(Infinity)` produced NaN, so this is arguably a fix. | Keep it, but add a one-line comment saying why. |
| 3 | minor | route-candidate-source.port.ts:14-17 | The `rowsById` contract on an array result is implicit. A host that returns a plain array gets `tools()` returning null for every lane, with no diagnostic that tells the cause apart from a real missing capability. | Document that lane `tools` needs `rowsById`. Optionally log once when `sourceTools` is called without a map. |
| 4 | minor | gather.spec.ts:255-290 | The pending provider only settles on abort. No test covers a provider that settles itself at `deadlineMs` (inner margin) with a timeout, which is the main reason the 25 ms margin exists. | Add a case where the provider returns `{lookup: 'timeout'}` at about 75 ms and assert it is kept as real evidence. |
| 5 | minor | capability-matrix.store.ts:~262-272 | Matrix load now runs user, seed and outcome reads concurrently where it used to run them one after another. They are independent, and a rejection from any one still rejects the `Promise.all`, so this is fine. The `writeViewIfChanged` call still sits inside the bounded load, as the plan intended. A slow view write therefore turns a fully loaded seed into the neutral matrix on timeout. | No change in this batch. Consider moving the view write off the critical path later. |

No blocker found.

## Orchestrator resolution

- Finding 1 (major): fixed. `diagnoseCatalog` in `gather.ts` now treats every listing status
  other than `ok` (and a missing listing) as an incomplete family. New test in `gather.spec.ts`
  ("treats a failed or empty listing as an incomplete catalog family") covers `error` and `empty`.
  `gather.spec.ts`, `route-decide.gate.spec.ts` and `route-decide.rank-for-spawn.spec.ts`:
  133 tests passed. `tsc --noEmit -p libs/backend/lane-routing/tsconfig.spec.json`: exit 0.
- Findings 2-5 (minor): deferred. No behavior change is needed for production deadlines; the
  `rowsById` contract fails closed. Recorded here as follow-ups.
