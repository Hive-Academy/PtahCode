## Changes

- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts`, lines 24 and 95–105. The candidate source requests CLI fallback and projects the shared effective lane state into both routing limit views.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts`, lines 272, 297, 300–343 and 410–416. Updated lookup expectations and added fixtures for full windows, cooldown expiry, Ptah CLI identity and batch failure.

## Tests

- `uses CLI-only evidence to classify grok at 100% of its weekly window` checks that the fixture returns no evidence without fallback. Routing receives a weekly reading with raw state `near-limit` and returns `at-limit`.
- `blocks only the Ptah CLI id with an active cooldown` checks that two rows with the same CLI name retain their distinct ids. An active cooldown blocks one row. A cooldown expiring at the evaluation time leaves the other unknown.
- `propagates a failed batch lookup so gather has no limit evidence for any row` checks both candidate-source views with a three-lane batch. The assertion covers rejection at the source boundary. Downstream unknown-state assignment is outside this spec.

## Verification

1. `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts` exited 1 during module resolution. The mapper could not resolve `node_modules/marked/lib/marked.umd.js` from the worktree. Jest output tail:

   ```text
   Test Suites: 1 failed, 1 total
   Tests:       0 total
   Snapshots:   0 total
   Time:        41.075 s
   Ran all test suites within paths "libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts".
   ```

2. `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` exited 0 with empty output.
3. `npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts` exited 0 with empty output.

## Decisions

- Read the injected clock once after lookup so all rows use the same instant at a cooldown or reset boundary. This is local to the projection and reversible.
- Preserve the existing gather error contract. Undefined lookup results yield null evidence and batch rejections reach gather for reporting.

## Not done

Jest could not execute the assertions. Dependency setup and Jest configuration are outside the assigned write set. No Ptah tools or skill discovery were available in this lane. Native PowerShell, ripgrep and the patch tool were used.
