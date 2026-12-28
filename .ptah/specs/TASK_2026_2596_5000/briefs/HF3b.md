# HF3b: second host fix round, processes, API, Git access, runner and facade

Read first, all binding: briefs/common.md, decisions.md (newest entry wins, rulings X2-X5 and Y1-Y7), code-logic-review-host-round2.md (complete: file, sequence, impact and fix of
each finding) and the sections of implementation-plan.md that the finding names (4.3, 4.7, 4.8, 4.10).

Write set, nothing else: libs/backend/cli-agent-runtime/src/lib/github-cli/ except gh-installer.ts, gh-download.ts, gh-release-catalog.ts and their specs (lane HF3a edits
gh-installer.ts at the same time); and reports/HF3b.md. Do not edit shared RPC types: if a field is necessary, report the exact change.
HF3a makes `installer.retryStop()` run its own recovery. Its signature stays.

Work in this order and run the focused specs after each group:
1. N1 and N3 (Y2). `retryFenced()` on `GhProcessPort`: calls `stop()` on each fenced handle in one turn, and is safe when there is none. One facade helper retries all unconfirmed
   stops (process fences, resolver probe, `commands.retryStop()`, ownerless install, sign-in and clone, retained boot recovery). Use it before each read and each start, when a window
   is destroyed, and when an ownerless attempt enters `stop-failed`. Concurrent callers share one attempt. After its await, test `shuttingDown`, the destroyed window and the slot
   again, and take the slot in the same turn as that test: two starts must not both pass. A normal path without a fence must not become slower. No retry after shutdown starts.
2. N2 and N4 (Y3). The account and login checks for Allow stay (fresh identity read, same login, same checkout).
3. M2 rest and N5. A network, timeout or HTTP failure is never shown as an account change. When the account is lost, the state and the push agree with the reply.
   A real change of account must still give `identity-changed`.
4. Minor 2 rest, N7, N9, N10 (Y5), N11. N7: window 2 gets the same refusal as for each foreign operation, never data of window 1.
5. N13 (Y6): comment only.

For each finding add a test that fails without the fix and follows the sequence of the review. N1 and N3 need facade specs with the real `GhProcess` (injected spawner, `killTree`,
`groupAbsent`, short `stopMs`), because the present fake has no fence. Change an existing test only when it asserts the defect. Do not reformat code that you do not change.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task HF3b-<name> -- <command>`):
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <the specs of your write set>`,
`npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`, `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json`,
`npx eslint <changed files>`. Errors in files of HF3a are not yours: name them in the report.
Report: reports/HF3b.md, maximum 90 lines: one row for each finding (fix, test name), check results with counts, open points.
