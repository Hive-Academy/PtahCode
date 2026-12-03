# CodeRabbit round 2 fix report

PR #1626, reviewed head `7a432d179b`.

| Finding | Verdict | Verification and fix |
| --- | --- | --- |
| R2-1 / 4783566958 | VALID-FIXED | Lexical ordering allowed document reviews to fill the 64-artifact cap ahead of a rejecting work review. The extractor now sorts work reviews first, document reviews second, and judge rounds third. The cap spec reproduces the crowded directory and verifies the rejection survives. |
| R2-2 / 4783566974 | VALID-FIXED | The failure originates in the harvester. The worktree gate in `TaskCloseOutService` previously admitted a failed learning step even when it could retry. The gate now uses `learningTerminal`. Focused specs verify cleanup waits on retryable failure and resumes after success, and manual cleanup waits on pending and refused learning. Existing coverage verifies capped failures release the learning gate. |
| R2-3 / 4783566986 | VALID-FIXED | Modification time allowed a newer passing file to override a conflicting equal-ranked winner. Conflicting winning verdicts now leave the attribution ungraded without batch or lane evidence. The focused spec gives the opposing winners different timestamps, verifies stale grade pruning, and checks that an unambiguous higher round still grades with an older timestamp. |
| R2-4 / 4783566996 | VALID-FIXED | The same-PR early return skipped `getOrCreateCloseOut`, which enriches a synthetic run with the carrier worktree and branch. Reconciliation now uses the close-out service's shared persistence path before returning `already-recorded`. The spec verifies the carrier identity is passed through, duplicate execution is skipped, and a later PR still starts. |
| R2-5 / 4783567012 | VALID-FIXED | The timer previously reused a captured cleanup opt-in. Each retry now reads the current value from the injected settings reader. The timer spec changes the setting from on to off and back on across successive retries and verifies both requests. |

## Changed files

- `libs/backend/skill-synthesis/src/lib/spec-extractor.ts`
- `libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts`
- `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts`
- `libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.spec.ts`
- `.ptah/specs/TASK_2026_2385_27d7/coderabbit-fix-report-round-2.md`

## Focused checks

- Task-end-hook Jest passed both changed suites and all 37 tests. Node emitted a Jest config ES module loading warning.
- Skill-synthesis Jest passed both changed suites and 136 tests. One existing marker-permissions test was skipped on Windows.
- TypeScript passed for both library projects using `tsc --noEmit --project`.
- ESLint passed on all eight changed TypeScript files with zero errors and two existing `no-non-null-assertion` warnings in `spec-extractor.spec.ts` at line 151.
