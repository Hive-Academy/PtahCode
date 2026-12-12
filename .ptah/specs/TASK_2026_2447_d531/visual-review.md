# Visual review — #1750, #1730 (PR #1764), #1731 (PR #1763)

- Phase kind: `visual-review`. Host: Electron desktop app only (Ptah Dev profile).
- Build: `main` at `e7eb60a07e`. `npm run electron:build:dev` and
  `nx run ptah-electron:copy-renderer-dev` (development renderer), both under the verify lock.
  `build-dev` alone does not write `renderer/index.html`, so the renderer copy was necessary.
- Launch: `npm run electron:launch -- --remote-debugging-port=9333`. Workspace: the main
  checkout `PtahCode` (restored by the Ptah Dev profile). Driven with Playwright
  `connectOverCDP`. Window viewport 1365 x 1018.
- Themes: `ptah-glass` (dark) and `ptah-glass-light` (light), set from the app theme menu.
- Screenshots: 16 cropped PNG files in `screenshots/` of this task folder, in the task
  worktree. They are not in git: `.gitignore` line 124 keeps `.ptah/specs/**/*.png` local
  ("Screenshots stay local"). The links below resolve in the worktree only.
- No settings were saved. No key or credential was entered, copied or read. The provider draft
  in the main-agent popover was cancelled each time.

## Verdict: PASS WITH MINOR FINDINGS

All reachable surfaces render correctly in both themes. No Blocking or Serious defect, so no
GitHub issue was filed. One Moderate and five Minor findings are listed below. The #1731 note
and the Codex API-key state could not be reached without real credentials.

## Surface results

| # | Surface | Reached | Dark | Light | Result |
| - | ------- | ------- | ---- | ----- | ------ |
| 1a | #1750 worktree badge, Kanban board | Yes | [board](screenshots/1750-board-dark.png) | [board](screenshots/1750-board-light.png) | Pass. 5 cards show the branch badge (`git-branch` icon + branch name, ellipsis when long, full text in `title` and `aria-label`, `role="note"`). See D1, D2. |
| 1b | #1750 worktree badge, List view | Yes | [list](screenshots/1750-list-dark.png) | [list](screenshots/1750-list-light.png) | Pass. 5 rows show the badge with the full branch name. The row reason names the worktree: `Open worktree "<branch>" to start the task.` |
| 1c | #1750 Start-disabled reason, task detail header | Yes | [header](screenshots/1750-detail-header-dark.png) | [header](screenshots/1750-detail-header-light.png) | Pass. The reason sits directly under "Start in chat" and names the worktree. The button is `disabled`, its `aria-describedby` points to the reason `id`, and `title` repeats the text. See D3. |
| 1d | #1750 multi-root refresh of a sibling task | Yes | — | — | Pass. A `status:` edit to this task's carrier in its worktree moved the card from Backlog to In Progress in about 30 s, without a reload. This is inside the 60 s bound of the #1750 brief. |
| 2a | #1730 OpenAI Codex card | Yes (ChatGPT sign-in) | [card](screenshots/1730-codex-card-dark.png) | [card](screenshots/1730-codex-card-light.png) | Pass. Badge `ChatGPT`, subtitle `ChatGPT sign-in · Used by 1 · Used for: Codex CLI`. |
| 2b | #1730 main-agent picker label | Yes | [picker](screenshots/1730-picker-dark.png) | [picker](screenshots/1730-picker-light.png) | Pass. Option `OpenAI Codex · ChatGPT sign-in`. Other options keep `API key` / `CLI login`. |
| 2c | #1730 "Used By" | Partly | [drawer](screenshots/1730-codex-drawer-dark.png) | [drawer](screenshots/1730-codex-drawer-light.png) | The card's "Used by" summary is correct. The inherited consumer row (`inheritedConsumerProvider`) shows only when Codex is the main agent; the main agent was not changed. See D4. |
| 2d | #1730 API-key state | No | — | — | Not reached. The Ptah Dev profile has no stored Codex key. A key was not entered (task rule). |
| 3 | #1731 popover note for named Claude accounts | No (precondition) | [popover](screenshots/1731-popover-claude-api-dark.png), [accounts](screenshots/1731-claude-accounts-dark.png) | [popover](screenshots/1731-popover-claude-api-light.png), [accounts](screenshots/1731-claude-accounts-light.png) | Not reached. The note needs a named Claude account. The profile has only "Existing Claude login" (ambient). "Add account" starts a real Claude sign-in, so it was not used. With "Claude API · API key" drafted, the popover correctly shows no note. |

## Findings

| ID | Severity | Surface | Finding | Evidence |
| -- | -------- | ------- | ------- | -------- |
| D1 | Moderate | 1a, 1b | The "also in N worktrees" badge shows on 475 of 480 cards (469 say "also in 9 worktrees"). Every worktree made from `main` holds all committed task folders, so the badge is on almost every card and no longer marks the few tasks that really live elsewhere. This follows the 0f.2 design (`sibling-task-reader.ts`), so it is a design call, not a code defect. Suggest a follow-up: count only copies that differ (status or content) from the open root, or hide the badge for copies that `main` also tracks. | [board dark](screenshots/1750-board-dark.png), [list dark](screenshots/1750-list-dark.png) |
| D2 | Minor | 1a | The Kanban card reason still says `Open this worktree to start the task.`, while the list row and the detail header name the worktree. The badge above the card shows the branch, so the meaning is clear, but the text is not consistent. | [board light](screenshots/1750-board-light.png) |
| D3 | Minor | 1c | The detail-header reason is 10 px text in a `max-w-56` box, so a long branch name breaks inside the name (`...-1750-1730-` / `1731`). Also, a `disabled` button gets no keyboard focus, so `aria-describedby` is not announced on Tab; the reason is still in the reading order directly after the button. | [header dark](screenshots/1750-detail-header-dark.png) |
| D4 | Minor (known) | 2c | The Codex drawer header and "Authentication mode" say `Provider sign-in`, not `ChatGPT sign-in`. PR #1764 lists this as a follow-up. | [drawer dark](screenshots/1730-codex-drawer-dark.png) |
| D5 | Minor (outside scope) | 2c | The drawer heading `Used by in workspace` reads as a typo. Suggest `Used in this workspace` or `Used by (this workspace)`. | [drawer light](screenshots/1730-codex-drawer-light.png) |
| D6 | Minor (outside scope) | Providers, Tasks | The Claude (Subscription) card status is cut to `Active for main ag...`. On the Tasks toolbar, the Sort select caret overlaps the last letter of `Updated`. Neither is from the three PRs. | Seen in full-window captures that were not committed (they show local paths). |

## Not verified

- Codex API-key state (2d) and the inherited Codex consumer row (2c): need a stored Codex key
  or Codex as the main agent.
- #1731 note (3): needs a named Claude account, which needs a real sign-in.
- #1750 detached-HEAD wording of the badge and the reason: no detached worktree exists.

The component tests of PR #1763 and PR #1764 cover these states. A user with a named Claude
account and a Codex key can repeat 2d and 3 in about two minutes.
