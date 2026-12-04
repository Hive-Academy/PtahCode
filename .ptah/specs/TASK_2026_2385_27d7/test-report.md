# Test Report - TASK_2026_2385_27d7 (fix round 1)

## Acceptance points

| Point | Spec (file:line) | Result |
| --- | --- | --- |
| B1 incomplete selection includes failed/refused | libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts:202 (loops failed, refused, pending, running; completed run excluded) | pass |
| B1 capped failure + non-opted-in refusal resume: no step start, no attempt | libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts:152 (spies startCloseOutStep, expects run equal to stored, inspect not called) | pass |
| N2 created_at tie -> run_id DESC | sqlite-task-end.store.spec.ts:244 (strengthened: both rows forced to the same created_at) | pass |
| N2 scan resumes two incomplete runs of one task | libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts:33 | pass |
| S1 ledger keeps stored worktree root after Git drops it | apps/ptah-electron/src/di/task-end-hook-composition.spec.ts:144 | pass |
| S1 re-harvest keeps grades | apps/ptah-electron/src/di/task-end-hook-composition.integration.spec.ts:150 | pass |
| M1 learning-pending refused refreshed once to pending-user-approval, then stable | task-close-out.service.spec.ts:123 (attempts 2, next run steps unchanged) | pass |
| M2 `Status: PASS` / `## Status` + verdict | libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts:106 | pass |
| N1 reason `cross-repo-key-collision` | libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts:1078 | pass |

## Spec change made

- sqlite-task-end.store.spec.ts (N2 test): added `UPDATE task_close_out_runs SET created_at = 1000 WHERE task_id = ?` so the created_at tie is real rather than relying on same-millisecond inserts. No other spec was edited. No production edits.

## Execution

- task-end-hook (close-out service, reconcile scan, sqlite store): 3 suites passed, 62 tests passed, 0 failed.
- skill-synthesis (spec-extractor, spec-harvester.service): 2 suites passed, 127 passed, 1 skipped (pre-existing), 0 failed.
- ptah-electron (composition, composition.integration): 2 suites passed, 33 passed, 0 failed.
- All with `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`.
- `npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.spec.json`: exit 0.
- `npx eslint` on all 7 spec files: exit 0.
- Not run: baseline-failing suites (task-end-run.reader, task-end-transition-detector, code-namespace.nav).

## Verdict

All six points are covered by passing specs. No production bugs found. Residual risk: the N2 tie-break assertion depends on ULID ordering (the expected id is the lexicographic max), which holds for both tie and non-tie cases.
