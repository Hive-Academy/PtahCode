# Lane rules (repeat in every lane brief)

You are an implementation lane. Worktree: /home/abdo/projects/PtahCode/.claude-worktrees/refactor-flatten-provider-id-d2cb8f7a27a3 (stay inside it; `node_modules` is linked).

MANDATORY RULES (CLAUDE.md):
- Never `git commit`, `git push`, `git stash`, `npm run verify`, `nx`, `build`, `serve`, `e2e`. The coordinator does those.
- Run ONLY focused checks, one at a time, output to `.ptah/tmp/<batch>-<name>.log` and read with `tail`/`grep`:
  - `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <spec files you touched or that cover your files>`
  - `npx tsc --noEmit --project <project>/tsconfig.lib.json` (or `tsconfig.spec.json` for spec files; use the tsconfig that exists)
  - `npx eslint <changed files>`
- Edit ONLY files in your write set. If you need a change elsewhere, stop and write it in your report under "Needs from others".
- Electron is the priority host. Keep behavior of non-Claude providers unchanged.
- Protocol rule: use only official surfaces. Do not call private endpoints or read another tool's token files.
- Do not delete or weaken a capability. Do not add a data migration. If you think one is needed, stop and report it.
- Keep code comments and spec names accurate: after this change `anthropic` means "direct Anthropic API, stored API key" and `claude-cli` means "Claude CLI login". `claudeCli` is only an auth-METHOD value, never a provider id.
- Final reply: write your report to the report path in your brief (files changed, checks run with pass/fail counts, open issues, "Needs from others"), then reply `WROTE: <path>` + one line.

Design source of truth: `.ptah/specs/TASK_2026_2437_229f/implementation-plan.md` (read sections 1-5 and your batch row), plus the survey rows for your files in `survey-A-auth-shared.md`, `survey-B-consumers.md`, `survey-C-stored-data.md`.
