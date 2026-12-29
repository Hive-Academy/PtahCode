REVISE

1. **High** — `libs/backend/review-core/src/lib/context/review-context.service.ts:61-67`. A cap stops grep with SIGTERM, and the runner forwards the close code unchanged (`apps/ptah-electron/src/services/review/review-command-runner.ts:163-164,203-210`). Signal termination gives null, and some platforms return a nonzero failure code. Line 62 throws "Caller search unavailable" before handling the cap. A common symbol can still block the review. Keep genuine unavailability and timeout checks, but enforce grep's 0/1 exit rule only for uncapped results. Test a capped null exit.
2. **Medium** — `apps/ptah-electron/src/services/review/review-command-runner.ts:172-178,187-191`. The deadline stays armed while a cap-triggered stop waits for close. If it fires, both flags become true. The stop guard prevents a second kill but most consumers check timeout first, turning the same cap back into a transient timeout. Preserve the first stop reason and retain explicit cancellation handling. Test cap, advance fake timers past the deadline, then emit close.
3. **Medium** — `libs/backend/review-core/src/lib/context/review-checks.service.ts:48-54`. This consumer of the changed runner still relies on timedOut for capped checks. A killed check now reports failed with "Exit null", or available if it closed with zero, and can lose the truncation marker. Include outputLimitExceeded in unavailable status, reason and truncation. Cover both exit shapes.
4. **Test gap** — `libs/backend/review-core/src/lib/context/review-context.spec.ts:81-89`. The fixture uses exit zero and 60 complete rows before the fragment. The 50-row cap alone excludes the fragment and flags main, so this passes even if build ignores outputLimitExceeded entirely. Use one complete row plus a parseable fragment and assert exact callers, dependentPaths and truncatedSymbols. Keep the separate flood test.
5. **Test gap** — `apps/ptah-electron/src/services/review/review-command-runner.spec.ts:376-377`. The large ls-files assertion now accepts a capped prefix because timedOut stays false and any nonempty run of x matches. Assert outputLimitExceeded is false and verify the complete fixture length.

## Focused checks

- PASS — Electron runner Jest, 14/14.
- PASS — review-core Jest, 98/98 across four suites.
- PASS — requested review-core tsc --noEmit, exit 0. The solution config has empty files and include arrays. This invocation does not compile the referenced projects.
- PASS — ESLint on the four requested files, exit 0.

- Additional Ptah diagnostics reported no errors in the four requested files and 16,460 sibling errors outside that set. I did not investigate sibling errors.

## Other review results

All eight worktree runner sites and both diff/probe sites check the output flag. Once reached, the capped parser discards the unterminated suffix, keeps at most 50 callers per distinct symbol and derives dependent paths only from retained callers. Both cap paths mark truncation. The bound is per symbol, up to 10,000 callers across 200 symbols. The schema, label and coverage wiring agree. A genuine ReviewGitOutputLimitError reaches the permanent default at review-failure.ts:68. Skipping immediate cleanup at review-worktree.service.ts:105-107 is consistent with the existing timeout precaution during worktree mutation. It can leave an attempt for later cleanup.

## Limits

No live large-repository PR, Windows termination, delayed-close race, eventual cleanup or rendered UI verification. The failure paths above were traced in code. No matching standalone CLI review skill was available.

