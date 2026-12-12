# TASK_2026_2447_d531 — Electron visual review of #1750, #1730, #1731

Phase kind: `visual-review`. Requested by parent session 58074372 (child session
"Electron visual checks"). The user approved the Electron dev build for this review on
2026-12-12.

## Scope

1. #1750 (TASK_2026_2412_64ac, task-sources Phase 0): worktree badges on the task board and
   list view, and the Start-disabled reason in the task detail header.
2. #1730 (PR #1764): "ChatGPT sign-in" vs "API key" labels on the OpenAI Codex card, the
   main-agent picker and the "Used By" row (`codexSignInLabels`).
3. #1731 (PR #1763): the main-agent popover note that named Claude accounts work only on the
   Claude CLI route.

Each surface in dark and light theme. Screenshots in `screenshots/`. Report in
`visual-review.md`. No product code changes.

## Gate 0.1

- Lanes: not used. The work is one sequential visual pass against one running app; a lane
  cannot share the app session. Approval mode: not applicable (no document gates).

## Method

- `node scripts/verify.mjs --exec --task electron-build-dev -- npm run electron:build:dev`
- `npm run electron:launch -- --remote-debugging-port=9333` (Ptah Dev profile).
- Playwright `chromium.connectOverCDP` from a scratch driver in `.ptah/tmp/` (not committed).
