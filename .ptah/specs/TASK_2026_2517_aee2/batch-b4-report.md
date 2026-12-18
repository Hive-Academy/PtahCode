# PR1 batch B4 report

## Files changed

- `libs/backend/lane-routing/src/lib/matrix/local-derivation.ts`  
  Adds infrastructure to the capacity classes and excludes later reviews of capacity failures from local quality scoring.
- `libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts`  
  Covers failed and no-deliverable infrastructure outcomes, later reviews, and the raw capacity and revision counts in choice evidence.
- `libs/backend/lane-routing/src/lib/matrix/outcome-figures.ts`  
  Excludes capacity and caller-stop outcomes for both failure verdicts in lane-level and model-effort figures.
- `libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts`  
  Verifies empty past outcomes for exit-zero infrastructure alone and a 33% delivery rate over three verified quality samples in mixed history, in both modes.
- `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts`  
  Defines the provider transport criterion and tells the classifier to prioritize explicit evidence, including usage limits, auth, and timeouts.
- `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts`  
  Checks the classifier criteria and structured schema enum.
- `libs/backend/lane-outcomes/src/lib/agent-signals.ts`  
  Mirrors the capacity exclusions for Agents-tab delivery, review, and revision rates while retaining the run count and top failure class.
- `libs/backend/lane-outcomes/src/lib/agent-signals.spec.ts`  
  Checks rate exclusions and failure tally visibility for each capacity class.
- `libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.spec.ts`  
  Round-trips infrastructure with the verdict, limit window kind, and end timestamp.

## Decisions

- Kept the existing treatment of delivered rows in each `pastOutcomes` mode. The existing model-effort test expects a delivered row carrying a timeout class to be excluded, while the PR1 plan directs the change at the `failed` and `no-deliverable` verdicts. A uniform delivered-row policy would change existing counts. The verdict-filter change is reversible in `outcome-figures.ts`.

## Verification

Commands ran from the worktree root. ESLint exited successfully and skipped `@nx/enforce-module-boundaries` because the workspace had no cached project graph.

### Lane-routing Jest — pass

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/pipeline/recent-limit.spec.ts
```

```text
Test Suites: 4 passed, 4 total
Tests:       83 passed, 83 total
Snapshots:   0 total
Time:        3.567 s
exit 0
```

### Lane-outcomes Jest — pass

```sh
npx jest --config libs/backend/lane-outcomes/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.spec.ts libs/backend/lane-outcomes/src/lib/agent-signals.spec.ts
```

```text
Test Suites: 2 passed, 2 total
Tests:       42 passed, 42 total
Snapshots:   0 total
Time:        7.376 s
exit 0
```

### Lane-routing TypeScript — pass

```sh
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

```text
exit 0
```

### Lane-outcomes TypeScript — pass

```sh
npx tsc --noEmit --project libs/backend/lane-outcomes/tsconfig.lib.json
```

```text
exit 0
```

### ESLint — pass with a skipped rule

```sh
npx eslint libs/backend/lane-routing/src/lib/matrix/local-derivation.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-outcomes/src/lib/agent-signals.ts libs/backend/lane-outcomes/src/lib/agent-signals.spec.ts libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.spec.ts
```

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries

exit 0
```

### Ptah diagnostics — pass

`ptah_get_diagnostics` on the nine changed TypeScript files after edits.

```text
Errors: 0 | Warnings: 0 — No issues found.
Shown 0 of 0 (0 in requested files, 0 in sibling files omitted)
```
