# Rules for every lane

- Work only in the worktree given in your task. Read `context.md` in this folder first.
- Write only the files of your write set, their specs, and your report. If you need another file, stop
  that part and record it in the report.
- Do not run `git commit`, `git push`, `git stash`, `git checkout` of files, or any `gh` command.
- Do not run `npm run verify`, `nx`, `build`, `serve`, `dev`, `e2e` or `package`.
- Focused tests: `node scripts/verify.mjs --exec --task <name> -- npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
  (some projects use `jest.config.cjs`). Types: `npx tsc --noEmit --project <tsconfig>` (also
  `tsconfig.spec.json`). Lint: `npx eslint <changed files>`. Write logs to `.ptah/tmp/<name>.log`.
- Electron is the priority host. Keep Claude, Codex, Grok, Kimi and Pi behavior unchanged unless the
  task says otherwise. Keep the CLI lanes and benchmark libraries working.
- Write a failing test first for each fault. No `any`, no swallowed errors, no home paths in fixtures.
- Do not start other agents. Report: files changed, behavior, tests run with results, open risks.
