# Lane rules (mandatory for every batch lane of TASK_2026_2449_e79d)

- Work only in the worktree
  `/home/<user>/projects/PtahCode/.claude-worktrees/feat-session-rail-tree-1615d53700b1`.
  Do not `cd` or `git -C` into any other worktree or the main checkout.
- Follow CLAUDE.md: Electron first; the renderer is `apps/ptah-extension-webview`; visual review
  runs in Electron only.
- Never commit, push, or run git that changes the tree. Never run `npm run verify`, `nx`,
  build, serve, dev, e2e, package or any workspace-wide check.
- Run only focused checks:
  - `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
  - `npx tsc --noEmit --project <tsconfig>`
  - `npx eslint <changed files>`
- Write long output to `.ptah/tmp/<batch>-<check>.log`, then filter the FILE (tail/grep).
  Report the exit code of each command. Never filter `tsc` output to "own files".
- Edit ONLY the files in your batch write set. If a needed change is outside the write set,
  stop and report it; do not edit it.
- Do not read the large specs whole (`canvas-rail-board.component.spec.ts`,
  `canvas-rail-card.component.spec.ts`): use `ptah_grep` / `ptah_read_symbol`.
- Use `ptah_ast_analyze`, `ptah_read_symbol` and `ptah_grep` instead of whole-file reads.
- Memory-safe checks only. No new dependency, no backend, RPC or `libs/shared` change.
- Report: write your batch report file (deliverable) with: changed files, a table of
  acceptance items → test name, the exact checks run with exit codes, and any deviation from
  the plan with its reason. Reply `WROTE: <path>` and a one-line verdict.
