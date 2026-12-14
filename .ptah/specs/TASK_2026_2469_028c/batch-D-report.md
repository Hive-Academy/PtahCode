# Batch D report

Fixed the Major finding on PR #1819 at head `2cef45bbc2`. In `task-close-out.namespace.ts`, the structural `TaskCloseOutDeps.getPrStatus` result now includes `readonly lookupFailed?: boolean`. The candidate loop immediately returns the existing `failed` result when the lookup returns `kind: 'unknown'` and `lookupFailed: true`. That ends the loop before a fallback lookup or a run start. Plain `unknown` still allows the next candidate and preserves the existing refusal when both lookups yield no confirmed merge. The inline comment cites `task-pr-reconcile-scan.ts`.

## Tests and fail-before evidence

I added the three tests in `task-close-out.namespace.spec.ts` and ran only those tests with locked Jest against the original source. The run exited 1 with 2 failed, 1 passed, and 27 skipped. [Baseline log](../../tmp/closeout-lookupfailed-before.log)

1. **returns a retryable failure without trying the caller branch when the live lookup fails** — Failed because the original code accepted a run using the caller branch. The test also checks that only the live branch is queried and no run starts.
2. **returns a retryable failure when the caller lookup fails after an open live PR** — Failed because the original code returned the merged-PR refusal. The test also checks both lookups in order and that no run starts.
3. **checks both branches and refuses when both lookups return plain unknown** — Passed on the original source because the requested behavior already existed. Before applying the final guard, I temporarily made every `unknown` return the retryable failure. This test then failed with the retryable result where it expected the existing refusal. The locked run exited 1 with 1 failed and 29 skipped. The final guard replaced that temporary change. [Mutation log](../../tmp/closeout-lookupfailed-mutation.log)

## Verification

All three checks ran sequentially through `node scripts/verify.mjs --exec` and exited 0.

| Check | Result | Log |
| --- | --- | --- |
| Jest with the namespace and cleanup tool specs | 2 suites passed, 33 tests passed, 0 snapshots. Node emitted a Jest config module-loading warning. | [Jest](../../tmp/closeout-lookupfailed-jest.log) |
| TypeScript with `tsconfig.spec.json` and `--noEmit` | 0 diagnostics | [TypeScript](../../tmp/closeout-lookupfailed-tsc.log) |
| ESLint on the two changed TypeScript files | 0 errors, 0 warnings | [ESLint](../../tmp/closeout-lookupfailed-eslint.log) |

WROTE: .ptah/specs/TASK_2026_2469_028c/batch-D-report.md

Verdict: Fixed. Transient lookups are retryable, plain unknown results preserve fallback, and all three focused checks passed.
