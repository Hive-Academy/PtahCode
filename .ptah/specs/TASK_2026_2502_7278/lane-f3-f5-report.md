# TASK_2026_2502_7278 — F3 and F5

## F3 deferred because a tracked carrier edit needs the workspace feed

I left `git-watcher.service.ts` and its spec unchanged under the consumer
dependency stop condition. The proposed exclusion would suppress a live
Git status update. The estimated 2,740-watch saving remains unrealized.

Consider an external edit to a clean, tracked `.ptah/specs/<id>/task.md`
while the Git review shell is open. The repository tracks carriers
(`.gitignore` lines 112–116). Saving only that file changes the working
tree without touching HEAD, refs or the index. The separate Git directory
subscription therefore has no event to report.

- In `apps/ptah-electron/src/services/git-watcher.service.ts` lines 813–831,
  `onWorkspaceBatch` schedules a debounced workspace refresh. The timer
  calls `fetchAndPush` (1232, 1265–1287), which calls `refreshGitInfo` and
  broadcasts `GIT_STATUS_UPDATE`. `GitInfoService.computeGitInfo` keeps
  tracked modifications (libs/backend/vscode-core/src/services/git-info.service.ts,
  line 1029).
- In `libs/frontend/git-ui/src/lib/services/git-status.service.ts` lines
  544–565 and 712, the renderer applies those pushes after an initial
  read. It does not poll. With the glob, a carrier-only edit could leave
  the displayed status clean until another watched change, staging,
  a commit or an explicit refresh.
- For updates the batch also feeds `FILE_CONTENT_CHANGED` (1134–1147).
  `libs/frontend/git-ui/src/lib/review-shell/review-shell.component.ts`
  lines 594–602 forward changed paths to the open editor. A carrier open
  there would lose external edit notifications too.

The task index independently emits `tasks:changed`. I found no bridge
from that event to either consumer. Preserve both signals for external
and internal writes before applying `**/.ptah/specs/**`. I notified the
coordinator. This finding comes from tracing the code. I did not run the
desktop app or test a modified subscription.

## F5 completed

Added [the Linux contributor workaround](../../../docs/development/linux-inotify-limits.md)
and one link in the existing README Contributing list. It covers ENOSPC,
per-process watch counts, the shared limit, temporary and persistent
increases and the separate instance limit. I did not run sysctl.

## Focused checks

These results cover the unchanged watcher and existing test harness.

- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` passed with exit code 0.
- `npx eslint apps/ptah-electron/src/services/git-watcher.service.ts` passed with exit code 0 and zero errors.
  ESLint warned about `max-lines` at 1337:1 (747 lines, maximum 700).
  It also reported that a rule was skipped because no cached ProjectGraph
  was available.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/services/git-watcher.service.spec.ts` passed with exit code 0.
  One suite passed, 70 of 70 tests passed.
