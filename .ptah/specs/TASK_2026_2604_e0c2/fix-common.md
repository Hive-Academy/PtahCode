# Rules for each correction batch (PR 1 review round)

- Worktree root (work only here): /home/<user>/projects/PtahCode/.claude-worktrees/feat-delegate-first-mode-e3481f1a999e
- Edit only the files in your write set. Another writer edits other files at the same time. Never revert a change that you did not make.
- Never run `git commit`, `git push`, `git stash`, `git restore`, `git checkout -- `, `git reset`, `git clean` or pull-request commands. The coordinator does Git.
- Never run `nx`, `npm run verify`, `build`, `serve`, `dev` or `e2e`.
- Focused tests only: `node scripts/verify.mjs --exec --task <name> -- npx jest --config <project jest.config> --runInBand --coverage=false --runTestsByPath <specs>`. Also `npx tsc --noEmit --project <project>/tsconfig.lib.json` and `tsconfig.spec.json`, and `npx eslint <changed files>`.
- Do not open the Ptah application database.
- Electron is the priority host. Keep provider CLI lanes and `platform-cli` / `cli-engine` working.
- Principles: with the setting off nothing changes for the user. A false refusal is worse than a missed write. No `any`. Comments say why, briefly. A `catch` that hides an error needs a `// degradation-audit: reported - <reason>` comment like its neighbours.
- Write a test for each finding that fails without the correction. State in your reply that you saw it fail first, or say that you did not.
- If a design below does not work in the code, stop that item and report why. Do not invent a wider change.
- Reply: files changed, one line per finding, exact check results, open points. Short.
