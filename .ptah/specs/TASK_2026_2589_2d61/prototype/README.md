# Prototype — Remote Sessions in Normal Chat (`TASK_2026_2589_2d61`)

## How to Open

Open `index.html` directly in any browser with no build step, server, or network access:

```text
file://<repo>/.claude-worktrees/remote-sessions-in-chat/.ptah/specs/TASK_2026_2589_2d61/prototype/index.html
```

It is completely self-contained (vanilla HTML/CSS/JS, inline SVGs, zero external fonts or CDNs).

## Architecture (Single Data Model)

All UI surfaces — left session rail, running counts, jump chips, chat pane header, composer top strip, transcript, Question and Permission cards, Autopilot Mode popover, Notification Center, Previous sessions modal, Close/Quit/Remove dialogs, Settings, and the Machines tab — derive purely from one in-memory `store` (`machines`, `sessions`, `requests`, `tabs`, `settings`, `recentNotices`).

The top **Dataset** selector outside the app frame only loads a clean starting fixture into `store`. After loading, normal clicks and keyboard interactions drive every flow end to end without touching the switcher.

## Automated Verification (`check.cjs`)

Run the Playwright verification script from the worktree root:

```bash
node .ptah/specs/TASK_2026_2589_2d61/prototype/check.cjs
# Add --screenshots to refresh prototype/screenshots/
node .ptah/specs/TASK_2026_2589_2d61/prototype/check.cjs --screenshots
```

`check.cjs` tests all 6 viewport × theme configurations (`1440×900`, `1024×800`, `720×800` × `anubis` dark / `anubis-light` light) over `file://` with zero external network requests and zero console/page errors, asserting:
- **B1 (Local & Remote Start + Two Workspaces):** New chat starts on `This PC`; typing + `Enter` starts a local chat (never `remote-pc`). Creating a new chat on `remote-pc` offers both `~/repos/2hwa` and `~/repos/ptah-api`; choosing a workspace and pressing `Enter` promotes that tab with exact user text, machine, and workspace, displays a permission card, and finishes the turn on `Allow`.
- **B2 (Attention & List Routing + Equal Counts):** Opening a waiting request from Notification Center and from Previous sessions opens that exact session and request; rail header `N / 8 running` always matches the `Running (N)` chip.
- **B3 (Close, Quit & 2.1.4 Exclusion):** Closing a running remote tab names the exact session, machine, and workspace; `Cancel`/`Escape` leaves it open; `Keep it running` moves it to Previous sessions and reopens it; `Stop` stops only that session. Quit lists only work started from this PC (excluding watch-only and `2.1.4` machines).
- **Mode, Settings & Machines:** Live mode `refused` and `unconfirmed` states show `Last confirmed` without changing PC defaults; confirmed changes update the default for subsequent new tabs. Settings → Advanced → Sessions & Machines caps the scheduled-job/MCP deadline at `59 min 30 s` (no Off) and links to the single `Turns at once` editor on the Machines tab. Machines tab supports `New chat on this machine` and `Remove machine` (updating open tabs to `"This machine was removed from this app"`).
- **Keyboard, Focus, Labels & Contrast:** `Enter` sends; focus enters Mode popover and Notification Center and returns to triggers on `Escape`; every visible button at `1440`, `1024`, and `720` has an accessible name; zero horizontal overflow; select text (`>= 4.5:1`) and border (`>= 3.0:1`) contrast pass.

## Starting Datasets

1. **Default workspace (`local-pc` + `remote-pc` [2 workspaces: `~/repos/2hwa`, `~/repos/ptah-api`] + `2hwa`):** Starts on a fresh local New Chat alongside running sessions in both `remote-pc` workspaces, a running updated `2hwa` session, a background `remote-pc` session with a multi-step question, and a watch-only session.
2. **New chat: `2hwa` offline & draft conflict:** Demonstrates offline machine status and local attachment / `@` file / hidden context blocking remote Send while keeping the draft intact on removal.
3. **New chat & tab: `2hwa` on Ptah `2.1.4`:** Demonstrates exact decided update copy, read + current-turn Stop, exclusion from Quit, and in-place upgrade simulation.
4. **New chat: No paired machines:** Zero extra step; `"Run on"` strip omitted.
5. **Welcome & Chat: No local folder open:** Demonstrates Welcome → Chat entry with paired machines connected.
6. **New chat: Empty grant, model error & start refusal:** Demonstrates definite refusal keeping draft & selections, empty workspace grant, and model load error + Retry.
7. **Permissions & Multi-step Questions:** Simultaneous Question (unselected, 2-step, multi-select, Other) + Permission cards (untimed `Bash` + sibling `Always in session`, `59m 30s` `CronCreate`, `ExitPlanMode`, `Sim 0s` waiting confirmation).
8. **Autopilot Mode states:** Saved Full Auto with autopilot off (starts `Manual`), `Last confirmed` unconfirmed state, separate `Claude in Plan Mode` badge.
9. **Connection, Replay, Pending pre-ID start & Machine full:** `remote-pc` at `4 of 4` turns (including 1 external turn outside this grant), accurate 15-event replay summary (`#82–#96`), pre-ID pending start findable in Previous sessions, and reconnecting `2hwa`.
10. **Watch-only & Codex provider:** Active holder with Refresh release transition plus unsupported Codex session.
11. **Mixed versions:** `2.1.4` app turn observed on updated `remote-pc` (60s permission deadline + read-only 5m question) and transitional Machines view copy.
12. **Unavailable remote controls:** Idle `remote-pc` tab with linked disabled reasons, literal `/clear` hint, inert HTML & stripped bidi examples, non-opening link target, remote path copy, and voice insertion.
13. **Settings (`Advanced → Sessions & Machines`) & Machines removal:** All four decided settings plus single-location `Turns at once` link and Machines removal flow.

## What Is Simulated vs. Real in This Static Prototype

- **Real in-browser behavior:** Unified state store, DOM routing, `Enter`/`Shift+Enter` send, draft preservation, focus management & modal `inert`/trap, countdown ticking, `Always in session` sibling settlement, multi-workspace tab/list/bell/dialog derivation, clipboard copy attempt (with fallback notice), and voice draft insertion.
- **Simulated external operations (no Electron/worker process):** Worker RPC acknowledgments, simulated mode `refused`/`unconfirmed` outcomes, `Simulate worker updated`, `Simulate worker expiry/denial record`, and `Simulate Quit` (triggered from the harness bar since a browser tab cannot intercept Electron OS quit).

## Deviations & Token Notes

- Inline `<style>` reproduces exact `anubis` and `anubis-light` tokens from `apps/ptah-extension-webview/tailwind.config.js` and adds `--control-border` (`>= 3.0:1` UI boundary contrast) and `--btn-*-bg`/`--ink-*` (`>= 4.5:1` text contrast) documented in `design-spec.md` §4.2.
- System font stack (`ui-sans-serif`, `ui-monospace`) ensures zero network calls.
