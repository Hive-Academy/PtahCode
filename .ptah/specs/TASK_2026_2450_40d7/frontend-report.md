# TASK_2026_2450_40d7: frontend fix report

## Problem
`ChildTabCloseService` called `tabManager.closeTabWithoutPrompt`, which no longer exists.

## Changed files
- `libs/frontend/chat-state/src/lib/child-tab-close.service.ts`
  - The close step now uses only public `TabManagerService` members.
  - Active workspace: `closeTab(tab.id, true)`.
  - Background workspace with a session id: `closeTabAcrossWorkspaces(tab.id, tab.claudeSessionId)`.
  - Background workspace without a session id: skipped `close-rejected`.
  - A tab that is gone before the close gives `not-open`.
  - A tab that stays after the close gives `close-rejected`.
  - `console.warn` is removed. The `catch` has the `degradation-audit` comment and returns `close-error`.
  - The session-mismatch check and the blockers did not change.
- `libs/frontend/chat-state/src/lib/child-tab-close.service.spec.ts`
  - The close-path cases now match the new path.
  - New cases: close leaves the tab (active and background), close throws, tab leaves before the close, `awaiting-background`.

This lane did not edit other source files.

## Checks
| Check | Result |
|---|---|
| Jest, chat-state (`child-tab-close.service.spec.ts`) | Pass, 19 tests |
| Jest, chat (`child-tabs-close-request` and `chat-message-handler` specs) | Pass, 92 tests in 2 suites |
| `tsc --noEmit`, chat-state `tsconfig.lib.json` | Pass |
| `tsc --noEmit`, chat `tsconfig.lib.json` | Pass |
| ESLint, 4 new files | Exit 0, with warnings (see Concerns) |
| Prettier `--check`, the 2 edited files | Pass |

Log: `.ptah/tmp/frontend-checks.log`.

## Concerns
- ESLint had no cached Nx project graph. It skipped the rule that needs the graph, so CI must verify that rule.
- `tsconfig.lib.json` does not include spec files. Jest ran the specs.
- A background tab without a session id always stays open, because no public close path exists for it.

## Fix round

Fixed the Blocking and Serious defects of `review-logic.md`. The Moderate defect is not in this lane.

- Blocking: `ChildTabsCloseRequestService` now reads `ComposerDraftStore`. A stored draft with text
  (not trimmed), files, or images gives `unsent-input`. The permission-prompt check stays first.
- Serious: `ChildTabCloseService` now uses the handoff predicate. An empty `claudeSessionId` counts
  as unbound. A difference from the expected id gives `session-mismatch`. The lookup fallbacks stay.
- A detached background tab with an expected id now gives `session-mismatch`. An unbound background
  tab with a null expected id still gives `close-rejected`.

Checks (log: `.ptah/tmp/fix-round.log`), all exit 0:

- Jest `child-tab-close.service.spec.ts`: 22 tests passed.
- Jest `child-tabs-close-request.service.spec.ts` and `chat-message-handler.service.spec.ts`: 97 passed.
- `tsc --noEmit` for the `chat-state` and `chat` `tsconfig.lib.json` files.
- ESLint on the four edited files.
