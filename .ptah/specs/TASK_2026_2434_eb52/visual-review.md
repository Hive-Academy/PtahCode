# Visual review — TASK_2026_2434_eb52 (P5b follow-ups)

## Verdict: BLOCKED

No screenshots were captured and no rendered UI was inspected. Items 7 and 8 are **not** visually verified.

## Why blocked (evidence)

1. **No built Electron bundle for this worktree.** `dist/apps/` does not exist here.
   `apps/ptah-electron/scripts/launch.js` runs `dist/apps/ptah-electron/main.mjs`, so the app first
   needs a build of the Electron main process and the Angular renderer (`nx serve ptah-electron`
   or `nx build ptah-electron`). The only `dist/` on the machine is the main checkout's, which is
   built from `main` and lacks these uncommitted changes. Reviewing it would prove nothing.
2. **The machine cannot take that build safely right now.** `node scripts/verify.mjs --status`
   reported 1.1 GB free memory (the lock wants 5 GB for a second heavy run). Another session's
   `verify lint,typecheck` for this worktree, another session's `verify test`, and a queued third
   check were already running or waiting. An Angular and esbuild build on top of that risks
   exhausting RAM, which the CLAUDE.md memory rules exist to prevent. CLAUDE.md also forbids
   `build`/`serve` targets unless the user asks, and the brief's approval covered launching the
   app, not building it under this load.
3. **No way to drive or capture the Electron window.** The `ptah_browser_*` tools open their own
   Chromium and cannot attach to Electron. A CDP script (`--remote-debugging-port`) would be
   needed to navigate to the Tasks view, open the sibling-worktree task and screenshot it. That
   is more than the ~20 minute budget given the build blocker above.

## Not verified (still open)

- Item 7: worktree badge and copy count in the board view (`task-card.component.ts`) and the LIST view (`task-list.component.ts`);
  no badge on ordinary local rows; alignment, overflow and clipping; light and dark themes.
- Item 8: the named disabled reason beside Start-in-chat in `task-detail-header.component.ts`
  (`aria-describedby`), including the detached-worktree wording.

## To unblock

Run, when memory is free (or have the user run it): `npm run electron:build:dev` (or `electron:watch`),
then `npm run electron:launch -- <repo path>` with `--remote-debugging-port=9222` added so a CDP
script can capture screenshots. Then repeat this review. Screenshot folder is ready:
`.ptah/specs/TASK_2026_2434_eb52/screenshots/` (empty).
