# TASK_2026_2490_1771 — GitHub #1771 tasks visual review follow-ups

Issue: https://github.com/Hive-Academy/PtahCode/issues/1771
Source review: `.ptah/specs/TASK_2026_2447_d531/visual-review.md` (via #1770).

## Scope

Fix D1, D2, D3 and D5 of the Electron visual review. D6 stays out of scope; D4 is
owned by #1732.

| ID | Finding | Fix |
| -- | ------- | --- |
| D1 | "also in N worktrees" shows on almost every board card because every worktree made from `main` holds every committed task. | Show a copy only for a worktree a session linked to the task runs in. See decisions.md for the rule choice. |
| D2 | The Kanban card's Start-disabled reason does not name the worktree; the list row and detail header do. | The card uses the shared `siblingTaskStartReason(worktree)`. |
| D3 | The detail-header reason is 10 px in a `max-w-56` box and breaks a long branch name; a natively `disabled` Start takes no focus, so its `aria-describedby` reason is never announced on Tab. | Wider box, `text-xs`, and `aria-disabled` with focus kept (the click handler already refuses a sibling start). |
| D5 | The Codex drawer heading read "Used by in workspace". | Already fixed on `main` by 6aceba2e68 (heading is now "Used by", pinned by `overview-tab.component.spec.ts`). No code change; recorded in decisions.md. |

## Files

- `libs/shared/src/lib/types/rpc/rpc-session.types.ts` — `TaskLinkedSession.worktreePath`.
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts` + spec.
- `libs/frontend/tasks-ui/src/lib/services/task-session-links.service.ts` + spec.
- `libs/frontend/tasks-ui/src/lib/components/board/task-worktree-badges.component.ts`.
- `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts` + spec.
- `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts` + spec.
- `libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts` + spec.

## Verification

- Focused Jest:
  - `libs/frontend/tasks-ui` (task-card, task-list, task-session-links,
    task-detail-header): 229 passed.
  - `libs/backend/rpc-handlers` (session-organization-rpc.handlers): 81 passed.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/tasks-ui,@ptah-extension/rpc-handlers,@ptah-extension/shared`: 6 tasks succeeded.
- `npm run verify -- --related -p @ptah-extension/tasks-ui`: PASS (after the
  header aria-disabled spec updates); `--related` for rpc-handlers and shared:
  PASS (cached).
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview`: PASS.
- Visual check: Electron e2e harness under the verify lock. The Tasks board
  scenario (`tasks-list-visual.spec.ts`) PASSED, and a scratch spec (deleted,
  not committed) rendered the changed states in both themes and captured
  screenshots in `screenshots/` (gitignored). See decisions.md.

