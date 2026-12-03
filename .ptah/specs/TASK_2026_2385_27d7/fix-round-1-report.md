# Round 1 fixes for TASK_2026_2385_27d7

Implementation and focused specs for PR 1a.

| Finding | Change | Regression coverage |
| --- | --- | --- |
| B1 / FM1 | `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:262` includes failed and refused steps in the incomplete-run selection. `task-close-out.service.ts:297` continues to gate automatic attempt charges for capped failures and non-opted-in approval refusals. `batches.md:70` already specifies all four states. | `sqlite-task-end.store.spec.ts:202` exercises each of the four states with repo scoping and excludes a completed run. `task-close-out.service.spec.ts:152` resumes a run with a five-attempt failure and a non-opted-in refusal and verifies zero step starts. |
| N2 / FM4 | `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:270` breaks creation-time ties by descending run ID. `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts:72` resumes each stored run individually. At line 90 the scan reconciles carrier tasks without incomplete runs. | `sqlite-task-end.store.spec.ts:244` pins the same-timestamp tie-break. `task-pr-reconcile-scan.spec.ts:33` verifies two same-task PRs resume and the carrier path is bypassed for that task. |
| S1 / FM2 | `apps/ptah-electron/src/di/task-end-hook-composition.ts:314` adds the latest repo-scoped merged run's absolute worktree path to the ledger roots. | `task-end-hook-composition.spec.ts:144` verifies identical ledger roots before and after Git drops the stored worktree. `task-end-hook-composition.integration.spec.ts:150` verifies an already-harvested task retains its grades and a waiting task still grades from the stored worktree after it disappears from Git's listing. The integration fixture still excludes the path absent from both Git and the store. |
| M1 / FM3 | `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:226` and line 280 allow the worktree action to refresh a learning-pending refusal once after learning reaches ok, skipped, or the failure cap. The cleanup action still requires opt-in for removal. | `task-close-out.service.spec.ts:123` covers the transition to pending-user-approval, the next automatic resume preserving the attempt count, and cleanup with opt-in. |
| M2 | `implementation-plan.md:512` documents the existing Status and Review status forms in D5. The parser retains the grammar at `libs/backend/skill-synthesis/src/lib/spec-extractor.ts:105` and line 173. | `spec-extractor.spec.ts:106` pins approval for `Status: PASS` and rejection for a verdict word under `## Status`. |
| N1 | `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts:463` emits `cross-repo-key-collision`. A repository text search found zero remaining uses of the former reason. | `spec-harvester.service.spec.ts:1078` asserts the new reason in the harvest summary. |

## Decisions

- **Historical worktree roots.** Reuse the latest run already selected by the Electron ledger. The task permits either the latest run or all runs. The existing repo-scoped lookup and the deterministic tie-break provide both PR metadata and the stored path without extending the store interface. This choice is reversible. Historical paths associated exclusively with earlier runs of the same task are outside this lookup.
- **Scan counts.** Keep `scanned` as the count of distinct task IDs and count successful resumes per run. This preserves the meaning of the task scan metric and lets the same task contribute more than one resume. The two-run fixture pins both counts.

## Focused verification

| Jest config | Specs | Suites passed / failed | Tests passed / failed / skipped |
| --- | --- | --- | --- |
| `libs/backend/task-end-hook/jest.config.ts` | Close-out service, reconcile scan, SQLite store | 3 / 0 | 62 / 0 / 0 |
| `libs/backend/skill-synthesis/jest.config.ts` | Spec extractor, spec harvester service | 2 / 0 | 127 / 0 / 1 |
| `apps/ptah-electron/jest.config.ts` | Task-end composition, task-end composition integration | 2 / 0 | 33 / 0 / 0 |
| **Total** | All touched specs | **7 / 0** | **222 / 0 / 1** |

Each Jest command used `--runInBand --coverage=false --runTestsByPath`.

| TypeScript project | Result |
| --- | --- |
| `libs/backend/task-end-hook/tsconfig.lib.json` | Exit 0, 0 errors |
| `libs/backend/skill-synthesis/tsconfig.lib.json` | Exit 0, 0 errors |
| `apps/ptah-electron/tsconfig.app.json` | Exit 0, 0 errors |

Each project ran with `npx tsc --noEmit --project`. The scoped `ptah_get_diagnostics` call hit its 1024 MB compiler limit and left all 12 files unchecked. The three project commands completed successfully.

`npx eslint` on the 12 changed TypeScript files exited 0 with 0 errors and 3 warnings in untouched code. Electron composition reports unused `logger` at line 548 and unused `error` at line 570. The SQLite store reports the file-length warning at line 787.

## Known baseline failures outside these checks

- Task-end-hook has 15 known clean-main failures across `task-end-run.reader.spec.ts` and `task-end-transition-detector.spec.ts`.
- VS Code LM tools has one known clean-main symlink failure in `code-namespace.nav.spec.ts`.
- Those suites were outside the requested touched-spec checks, so the baseline failures were not included in the counts above.
