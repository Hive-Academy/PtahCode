# B5b: composition and boot in Electron

START ONLY after the merge commit of PR 1985 is on this branch and HF3 is committed.
Read first, all binding: briefs/common.md, decisions.md (newest entry wins: C3, C10, W1, W2, X1-X6, Y1-Y7 and the B5b notes), then implementation-plan.md: "### B5b" and
"Rules for each brief" in section 11, the path short forms in section 1, sections 4.1, 4.2, 4.3, 4.10 and 9.

Write set, nothing else: the "Write" list of B5b in the plan, and reports/B5b.md. Four files are also in the open PR 1974: cli-agent-runtime `src/index.ts`, `di/tokens.ts`,
Electron `activation/bootstrap.ts` and `di/phase-4-handlers.ts`. In these four: only small additive lines, no move, no format change. List each changed line range in the report.

Points in addition to the plan:
1. W2: when `resolveForPr()` returns null, the PR status reader keeps the behavior of today (plain `gh` from PATH, also when it is a script). Test it.
2. Supply the `net.request` port (section 9: `redirect: 'manual'`, `credentials: 'omit'`). The node:https default must not run in Electron. Test each redirect, abort and error path.
3. Boot: installer recovery first, then only the validated private `bin` in `PATH`. A rejected or blocked executable is never in `PATH`. An unconfirmed stop in the recovery does not
   block boot.
4. Shutdown: `terminateAll()` starts with the other stops, and its wait has a limit (Y7). An unconfirmed create stays recorded as unconfirmed.
5. Bind window reload and window destruction to the facade by the B6b window ID. Release the lease on close.
6. CI proof `github-cli.real-git.spec.ts`: in addition to the plan, on Windows and macOS run the real installer file steps (create, replace, recover) and one guarded launch in a
   temporary folder. The `dev` and `ino` values of `lstat`, `fstat` and `statSync` must agree. No network, no real `gh`. Put no `[slow]` in the name. State in the report what Linux cannot prove.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task B5b-<name> -- <command>`): the JEST, TSC and LINT commands of the plan for
`apps/ptah-electron` and `cli-agent-runtime`, plus `npx tsc --noEmit --project <project>/tsconfig.spec.json` for both.
Report: reports/B5b.md, maximum 80 lines, with one row for each Accept point and each point above.

Bind `WORKSPACE_ACTIVATION_WINDOW_HOST` (ruling Z2, reports/B6c.md) in Electron, with a test: without it, each activation request is refused.
