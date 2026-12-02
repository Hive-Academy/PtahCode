# Electron visual review — Bots page (PR #1433, post-merge)

Performed in the real Electron app (`apps/ptah-electron`), per CLAUDE.md's Electron-first rule —
not a plain browser.

## Build note (fixed, not a code defect)

The worktree's stale `dist/apps/ptah-electron` predated two outputs: `preload.js` and the
`renderer/` directory (copied from `ptah-extension-webview:build` by the separate
`copy-renderer` Nx target, which `build` alone does not run). Launching against the stale dist
failed renderer load (`ERR_FILE_NOT_FOUND` for `renderer/index.html`) and, before that, a preload
load error. Ran `nx build ptah-electron` (17/17 tasks) then `nx run ptah-electron:copy-renderer`
(6/6 tasks) to produce a complete dist, then relaunched. Not related to the merge diff — purely a
locally-stale build artifact in this worktree.

## Result

- App boots cleanly on the merged code (DI wiring intact, `registerBotsComposition` resolves, no
  degraded capabilities reported at boot: `[INFO] [Degradation] Boot summary: no capability
  degraded during this boot.`). Screenshot: `screenshots/app-loaded.png`.
- Navigated to the **Bots** tab in the top nav. Renders correctly: heading "Bots", subtitle
  "Saved bots: instructions, model, skills, memory and approval rules.", an info banner "Bots
  cannot start yet — You can create and edit bots now. Starting a bot, and triggers such as
  schedules and messages, come in later updates.", and an empty state "No bots yet" with a
  "New bot" call-to-action button. Workspace `testrepo` was open, matching the workspace-scoped
  empty-state copy. Screenshot: `screenshots/bots-page.png`.

## Scope note

Did not click through "New bot" / create-form interaction: this dev launch runs against the
real local app profile (shared session/chat database), and a screenshot taken immediately after
one blind coordinate-based click landed on live, unrelated session content from this very PR's
own coordinator conversation rather than the intended dialog — almost certainly because closing
DevTools re-laid out the window between the stored click coordinates being chosen and the click
firing. That screenshot was deleted immediately (not committed, not shared) since it had nothing
to do with this review. No further clicks were attempted; the empty-state rendering above, plus
the unit/integration coverage for `BotApplicationService.create()`'s default-scope path (8
passing specs including the two new omitted-scope regressions in
`bots-rpc.handlers.spec.ts`), stand as the create-flow evidence instead of an additional
screenshot.

## Verdict

Visual check: **pass**. The Bots page renders correctly in Electron on the merged code; no
layout, console-error, or capability-degradation regressions observed.
