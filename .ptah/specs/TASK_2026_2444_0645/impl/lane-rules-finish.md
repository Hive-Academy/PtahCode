# Lane rules, finish round (repeat of CLAUDE.md, mandatory)

- Worktree: `/home/dev/projects/PtahCode/.claude-worktrees/feat-codex-multi-account-finish-0cf95c51c654`
  (the user segment is a placeholder; the coordinator gives each lane the real absolute path)
  (branch `feat/codex-multi-account-finish`). Edit only there. Another worktree holds the same remote
  branch; never touch it and never `cd` out of your worktree.
- Read first:
  1. `.ptah/specs/TASK_2026_2444_0645/impl/design-note-account-ref-path.md` — the approved design.
     Section 2 defines the one resolution path. Follow it; do not invent a second path.
  2. `.ptah/specs/TASK_2026_2444_0645/impl/design-note-review-codex.md` — the review of that design
     and the changes it required.
  3. `.ptah/specs/TASK_2026_2444_0645/impl/pr1769-open-threads.md` — the findings your batch must fix.
  Read other plan sections only when your batch row names them.
- Do NOT commit, push, or open a pull request. Do NOT run `npm run verify`, `nx`, `build`, `serve`,
  `package` or `e2e`. Run ONLY focused checks:
  - `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
  - `npx tsc --noEmit --project <project>/tsconfig.lib.json` and `.../tsconfig.spec.json`
  - `npx eslint <your changed files>`
- Edit only the files of your write set. Other lanes edit other files at the same time. If you need a
  change outside your write set, stop and report it instead of editing.
- Never read, print or copy keys, tokens, `auth.json` or keyring data. Use official surfaces only.
- Privacy guard: no real account name, user name or home path in code, tests, comments or reports
  (`scripts/check-home-paths.mjs` fails the build). Use fixtures such as `/tmp/codex-home-a`.
- Fail closed: never return or persist a guessed account reference. A degraded registry read or a
  ledger error refuses the operation. Pooling two accounts into one scope is the defect class this
  whole round exists to remove.
- Backward compatibility: a plain string root and a root record without the new optional fields stay
  valid, so an older host keeps importing. Test both the present and the absent case.
- Finish with a report file `impl/<BATCH>-report.md`: changes with `file:line`, the tests you added,
  the exact commands you ran and their results, and any open item. No secrets, no home paths.
