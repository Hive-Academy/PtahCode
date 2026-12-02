# B1 Part G — Keep ready ranking evidence

## Files changed

- `libs/backend/lane-routing/src/lib/pipeline/gather.ts`
- `libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/ready-ranking-evidence.test-support.ts`
- `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts`
- `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts`
- `libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts`
- `libs/backend/lane-routing/src/lib/route-candidate-source.port.ts`
- `libs/backend/lane-routing/src/lib/routing-constants.ts`
- `libs/backend/lane-routing/src/lib/reasons/compile-reasons.ts`
- `libs/backend/lane-routing/src/lib/reasons/compile-reasons.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts`

## Acceptance evidence

| Criterion | Implementation and regression tests |
| --- | --- |
| G1 | Gather starts the real matrix store before listing. After the join it uses the formatter captured from that load's seed, including known efforts and excluding timed-out families from unmatched diagnostics. `gather.spec.ts` checks the order, exact reason, and effort handling. `capability-matrix.store.spec.ts` checks the direct catalog input and the existing debug event. |
| G2 | Outcome reads start independently. Gather keeps outcome figures and reasons that settled before cutoff and uses exact timeout tokens for pending stages. `gather.spec.ts` covers pending outcomes, settled outcomes, real file and reader failures, and unexpected matrix errors. `compile-reasons.spec.ts` checks that aggregate bounding and deduplication keep both tokens for an unavailable roster. |
| G3 | Gather fans out singleton limit reads with a 25 ms settlement margin, a shared inner duration and an abort signal for each row. `gather.spec.ts` checks timing, settled rows, isolated rejection and cancellation. `route-namespace.builder.spec.ts` checks option forwarding and independent identity maps. |
| G4 | The real store and shared slow-catalog fixture drive `route-decide.gate.spec.ts` and `route-decide.rank-for-spawn.spec.ts`. The tests assert non-neutral priors, five samples on fast lanes, and the fast lanes' settled limits after the slow refresh expires. |

## Decisions

- Kept the row return type array-compatible through optional identity-map metadata on each returned array. A new rows response object would have required changing every candidate-source caller. The tool identity recheck receives the map from its own gather call. This is reversible within the port and its host adapter.
- Start the matrix after the existing bounded microtask flush for ready gate tool proofs and before calling listing adapters. The existing gather regression test covers adapters that can synchronously consume the deadline during setup.

## Focused checks

- `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/reasons/compile-reasons.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts` passed all 246 tests in five suites on the final run. The initial run failed to compile two new test cases. Both typing errors were corrected.
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts` passed all 22 tests. Node emitted an ES module loading warning for the Jest config.
- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` passed after placing the shared fixture under the project's existing `*.test-support.ts` exclusion. The prior run included the fixture in the production typecheck and failed on Jest globals.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` passed.
- `npx eslint libs/backend/lane-routing/src/lib/pipeline/gather.ts libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts libs/backend/lane-routing/src/lib/pipeline/ready-ranking-evidence.test-support.ts libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts libs/backend/lane-routing/src/lib/route-candidate-source.port.ts libs/backend/lane-routing/src/lib/routing-constants.ts libs/backend/lane-routing/src/lib/reasons/compile-reasons.ts libs/backend/lane-routing/src/lib/reasons/compile-reasons.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts` exited 0. It reported the existing file-length warnings in `gather.ts` and `compile-reasons.ts`. The Nx module-boundary rule was skipped because the cached project graph was unavailable.
- `ptah_get_diagnostics` with `severity: error` and the 14 changed files returned clean on retry. The first call reached its 45-second wait limit while the compiler continued.

