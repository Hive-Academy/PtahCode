# Context

- **Task**: TASK_2026_2475_1617
- **Issue**: Hive-Academy/PtahCode#1617 - "Git status: reconcile overlapping reads
  and watcher updates per root" (follow-up to PR #1611 / issue #1602)
- **Worktree**: `.claude-worktrees/git-status-reconcile`
- **Branch**: `fix/git-status-reconcile`, based on `main` (678d8d6f6b)
- **Owning projects**: `@ptah-extension/git-ui`, `@ptah-extension/core`
- **Related**: #1602 (closed), #1611 (merged), #1620 (separate follow-up)

## Files in play

- `libs/frontend/git-ui/src/lib/services/git-status.service.ts` and its spec -
  per-root read ownership and observation ordering.
- `libs/frontend/core/src/lib/services/notification.service.ts` and its spec -
  transient notice clocks for Git warnings.

## Environment notes

- `node_modules` is junctioned from the primary checkout; no install was run.
- All commands were run with the worktree as working directory.
- Focused checks: `npx jest --config <project>/jest.config.ts --runInBand
  --coverage=false --runTestsByPath <specs>`; scoped gate: `npm run verify`.
