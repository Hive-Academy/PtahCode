# Live findings: Kimi, Grok and Antigravity usage in the Electron dev app (2026-12-05)

Dev build of `fix/provider-usage-limits` at 61f80b5169 (no source changes), Electron only, workspace
`C:\projects\PtahCode\.claude-worktrees\provider-usage-limits`, dev DB `~/.ptah/state/sessions-dev.sqlite`
(production `sessions.sqlite` not touched, no snapshot copied: Analytics shows only the live calls below).
Window maximized to 1365x983 CSS px (the app first opened at 629x735). All screenshots are in `live/`.

Live calls (16:36-16:49 UTC):
- Kimi Code main chat, default model (`kimi-code/kimi-for-coding`), effort low, 2 turns ("Reply with exactly: OK").
- Antigravity main chat, `Gemini 4 Hydrogen (Low)`, 2 turns, then a 3rd/4th turn asking it to spawn a Grok lane.
- Grok CLI lane spawned from that chat via `ptah_agent_spawn` (cli grok, `grok-4.5`, effort low), 1 turn.

## Per-provider results

### Kimi Code (main chat)

| Surface | Result | Evidence |
|---|---|---|
| Sidebar tokens / cost / time | **Broken** - "—" after both turns; tooltip "Tokens unavailable. SDK usage not loaded yet"; time "--:--" | `live/10-kimi-turn1.png`, `live/11-kimi-turn2.png`, `live/32-sidebar-full-kimi.png` |
| Sidebar model name | **Broken** - "Default (chosen by Kimi Code)", agent row "Model not attributed"; after the main provider changed to Antigravity the same Kimi session shows "Default (chosen by Antigravity)" | `live/32-sidebar-full-kimi.png` |
| Ledger (`session_usage_turns`) | **Not recorded** - zero rows for Ptah session run `ccec810b-bfa5-416b-afb6-1676ccac3301` | DB query below |
| Session history | **Broken** - log: `chat:resume returned user error (HISTORY_FAILED): Session history could not be read.` for `ccec810b...` | `.ptah/tmp/live-app.log` |
| Sidebar plan limits | Works after recovery - first showed "Usage read paused after a failure" (startup Kimi CLI probe took 7 s, `[PlanUsage] fallback {"sourceId":"kimi","reason":"cli-timeout"}`), later Monthly 60.1% (resets Fri 25 Dec 02:00 GMT+2, 19d 7h), 5 Hour 0.8% (today 22:43, 3h 49m), Monthly (Code) 60.1% | `live/10-kimi-turn1.png`, `live/32-sidebar-full-kimi.png` |
| Analytics plan-limit card | Works, but ring "60% Monthly" + rows "5 Hour 1%" and "Monthly (Code) 60%" - Monthly appears twice, no reset times on the card | `live/21-analytics-plan-limits.png` |
| Analytics usage | Works via disk source only: `kimi-code/kimi-for-coding` $0.02, 68.1K tokens; session label "Session session_" (truncated native id), not linked to the Ptah chat session | `live/25-analytics-breakdown.png`, `live/26-analytics-top-sessions.png` |
| Settings model list | "Could not load the model list" (`provider:listModels` `no-live-source`) | `live/08-kimi-low.png` |

Provider's own numbers (`~/.kimi-code/sessions/wd_provider-usage-limits_*/session_41f4bda8.../agents/main/wire.jsonl`, `usage.record`):
turn 1 inputOther 27,322 / cacheRead 6,656 / output 50; turn 2 inputOther 74 / cacheRead 33,978 / output 46.
Total 27,396 uncached + 40,634 cached + 96 output = **68,126** = Analytics 68.1K. Sidebar shows nothing.

### Antigravity (main chat, Gemini 4 Hydrogen Low)

| Surface | Result | Evidence |
|---|---|---|
| Sidebar tokens | Works - 32.9k after turn 1 (In 32.9k / Out 22), 65.9k after turn 2 (65,997). Cached input is counted in the total but not shown in the In/Out breakdown | `live/13-agy-turn1.png`, `live/14-agy-turn2.png` |
| Sidebar cost | **Broken rounding** - turn 1 tile "$0.04" while tooltip says "$0.05" (true $0.049562); after the lane turn tile "≥$0.14" while true value is $0.148. The tile truncates instead of rounding | `live/13-agy-turn1.png`, `live/31-sidebar-full-agy-grok.png` |
| Cost basis label | Works in sidebar: "Published-rate value covered by the subscription" | sidebar tooltip text |
| Model name | Works: "Gemini 4 Hydrogen (Low)" (sidebar, Analytics) | `live/14-agy-turn2.png`, `live/25-analytics-breakdown.png` |
| Sidebar plan limits - both pools | **Works** - GEMINI MODELS (Weekly 35.7%, 5 Hour 3.2%) and CLAUDE AND GPT MODELS (Weekly 100%, 5 Hour) all four rows, grouped by pool | `live/30-sidebar-plan-limits.png`, `live/31-sidebar-full-agy-grok.png` |
| Sidebar plan limits - states | **Broken** - provider header badge "Limit reached" while the pool in use (Gemini) is at 3-36%; values prefixed "?" (not confirmed) with no legend; Claude/GPT 5 Hour shows "? 0%" and reset "—" although agy reports this bucket `disabled: true` (5h limit does not apply while weekly is exhausted) | `live/31-sidebar-full-agy-grok.png`, `live/agy-usage-before.json` |
| Analytics plan-limit card | **Broken (both pools not shown)** - one ring for Claude and GPT Weekly 100%, two mini rows "Gemini Models · We..." (truncated) "Not confirmed: 36%" and "Gemini Models · 5 Hour Not confirmed: 4%", then "+1 more in Details"; Claude/GPT 5 Hour hidden; rows not grouped by pool | `live/21-analytics-plan-limits.png` |
| Analytics Details popover | **Visual breaking** - overlay pane 62 px wide x 448 px, one character per line, unreadable at 1365 px | `live/24-analytics-agy-details.png` |
| Details content | Claude/GPT 5 Hour "0% used ... status not-confirmed"; overall "Status: available" contradicts the card's "Limit reached" | popover text (below) |
| Analytics usage | Works - `Gemini 4 Hydrogen (Low)` $0.15, 306.7K tokens, same session "Reply with exactly: OK"; matches sidebar SDK subtotal 306,736 / $0.148 | `live/26-analytics-top-sessions.png` |
| Analytics basis | **Broken** - only the page footnote "* estimated at API rates; not your bill"; no "covered by subscription" basis per row | `live/23-analytics-full.png` |

Ledger rows (provider `antigravity`, `cost_authority` model-priced):

| Turn | input | cache read | output | cost (µ$) |
|---|---|---|---|---|
| 1 | 32,931 | 0 | 22 | 49,562 |
| 2 | 2,148 | 30,882 | 14 | 5,643 |
| 3 (spawn Grok) | 46,074 | 158,516 | 784 | 86,880 |
| 4 | 2,267 | 33,031 | 67 | 6,380 |
| Total | 83,420 | 222,429 | 887 | 148,465 ($0.148) |

agy `/usage` (before, `live/agy-usage-before.json`): Gemini weekly remaining 0.6434 (35.7% used, reset 2026-12-08T13:28:30Z),
Gemini 5h 0.9675 (3.2% used, reset 2026-12-05T19:45:26Z), Claude and GPT weekly 0 (reset 2026-12-07T14:49:37Z),
Claude and GPT 5h `disabled: true`, remaining 1, no reset. After (`live/agy-usage-after.json`): 0.6460 / 0.9672 / 0 / disabled.
App percentages and reset times match agy (reset times shown as local GMT+2 plus UTC in the tooltip).
Note: Git Bash rewrites `/usage` into a path; run `MSYS_NO_PATHCONV=1 agy -p /usage --output-format json`
(one wasted Gemini call happened because of that).

### Grok (CLI lane, grok-4.5, effort low)

| Surface | Result | Evidence |
|---|---|---|
| Sidebar lane tokens | Partly - 20,945 (In 20.9k / Out 27); cached 1,664 not shown | `live/16-grok-lane-done.png`, `live/31-sidebar-full-agy-grok.png` |
| Sidebar lane cost | **Broken** - "Cost unavailable. Grok reported incomplete cost" although Grok reported `costUsdTicks` 391,692,000 ($0.0392); session cost becomes a lower bound "≥$0.14" | same |
| Lane model name | Sidebar "grok-4.5"; Grok's own record says `grok-4.5-build` | `live/31-sidebar-full-agy-grok.png` |
| Ledger | Row `provider grok`, `executor_type lane`, input 20,918, output 27, `cache_read_tokens null`, cost null, `cost_authority unpriced`, `missing_reason partial-usage` | DB query below |
| Analytics | **Double counted** - two rows for one turn: `grok-4.5-build` $0.04 / 20.9K (disk, "Session 01a2471a") and `grok-4.5` Unpriced / 20.9K (ledger, raw id `01a2471a-d646-...`); Grok total 41.9K tokens, cost share 18.5%; "Cost quality" shows 5% unpriced from the duplicate | `live/25-analytics-breakdown.png`, `live/26-analytics-top-sessions.png`, `live/27-analytics-cost-share.png` |
| Plan limits | Not shown - sidebar "Grok #26e8 No usage source", Analytics "Without usage readings: Grok CLI login · 26e8 no usage source available" | `live/21-analytics-plan-limits.png`, `live/31-sidebar-full-agy-grok.png` |

Provider's own numbers (`~/.grok/sessions/C%3A%5C...provider-usage-limits/01a2471a-d646-7941-baa9-598bb65e5ccb/events.jsonl`):
`inputTokens 20918, outputTokens 27, totalTokens 20945, cachedReadTokens 1664, cacheCreationTokens 0, reasoningTokens 25,
costUsdTicks 391692000`, model `grok-4.5-build`. Ptah telemetry: `cacheReadTokens null, costAuthority unavailable`.

## Totals: sidebar vs Analytics

| | Sidebar (Antigravity session) | Analytics (30d) |
|---|---|---|
| Tokens | 327,681 (SDK 306,736 + CLI 20,945) | 416.8K = Antigravity 306.7K + Grok 41.9K (double) + Kimi 68.1K |
| Cost | ≥$0.14 (true $0.148, Grok unpriced) | ≥ $0.21 = $0.15 + $0.04 (Grok disk) + $0.02 (Kimi disk) |
| Kimi session | nothing | $0.02 / 68.1K |

Analytics overstates Grok tokens by 20.9K (one duplicate turn). Sidebar under-reports Kimi to zero and Grok cost to unknown.

## Bugs mapped to context.md

| # | Suspected cause (context.md) | Status | Live evidence |
|---|---|---|---|
| 1 | Analytics card `MAX_MINI_ROWS = 2`, one ring, "+N more", rows not grouped by pool (`provider-limit-card.view-model.ts:39`, `:433-451`) | **Confirmed** | Antigravity card: 1 ring + 2 rows + "+1 more in Details", Claude/GPT 5h hidden (`21-analytics-plan-limits.png`) |
| 2 | Sidebar returns only the worst pool when lane model unknown (`lane-state.ts:391-400`, `lane-tiles.ts:296`) | **Not reproduced** | With a Gemini lane the sidebar showed all 4 windows in 2 pool groups (`30-sidebar-plan-limits.png`). The unknown-model path was not exercised |
| 3 | Window maps keyed by `window.key` only (latent) | Not reproduced | All 4 windows had distinct keys; no collision visible |
| 4 | Grok double counted in Analytics (`usage-summary.service.ts:298-316`) | **Confirmed** | `grok-4.5-build` disk row + `grok-4.5` ledger row, same session `01a2471a` |
| 5 | `readAcpUsageFields` ignores Grok `cachedReadTokens` / `costUsdTicks` (`acp-session-helpers.ts:14-25`) | **Confirmed** | cache 1,664 -> null, $0.0392 -> unpriced/"incomplete cost"; this run showed "Cost unavailable" rather than an overprice (grok-4.5 has no exact table price) |
| 6 | Basis "covered-by-subscription" lost on persistence (`provider-session-usage-capture.ts:59-64`) | **Confirmed** | Sidebar shows the basis; ledger has only `cost_authority model-priced`; Analytics shows only the generic API-rates footnote |
| 7 | Sidebar exact price lookup vs Analytics looser re-pricing | **Confirmed (variant)** | Grok: sidebar unpriced, Analytics prices the disk row $0.04 under model `grok-4.5-build` |
| 8 | Kimi mid-turn `usage_update` dropped (`flat-stream-projector.ts:280-291`) | **Confirmed, worse than described** | Kimi chat produced no tokens, no cost and no ledger rows at all, plus `HISTORY_FAILED` on resume; cause may be broader than the mid-turn drop |
| N1 | Sidebar cost tile truncates instead of rounding | **New** | "$0.04" for $0.0496 (tooltip "$0.05"); "≥$0.14" for $0.148 |
| N2 | Analytics "Details" popover collapses to a 62 px column | **New (visual breaking)** | `24-analytics-agy-details.png`; `provider-limit-card.component.ts:188-215` puts the description list in `ptah-native-popover`, whose panel has `min-width: 0` (`native-popover.component.ts:77-80`) and no width on the content |
| N3 | Provider badge "Limit reached" for Antigravity while the active Gemini pool is fine | **New** | sidebar and Analytics card |
| N4 | Disabled agy bucket (Claude/GPT 5h `disabled: true`) shown as "? 0%" / "0% used, not-confirmed" | **New** | agy JSON vs sidebar/Details |
| N5 | Kimi Monthly window shown twice ("Monthly" and "Monthly (Code)", both 60.1%) | **New (likely)** | `32-sidebar-full-kimi.png`, `21-analytics-plan-limits.png` |
| N6 | Kimi plan-usage read pauses after a startup CLI timeout (`cli-timeout`, 7 s probe) and shows "Usage read paused after a failure" until a later read | **New** | `10-kimi-turn1.png`, log |
| N7 | Session Models card shows the current main provider default ("chosen by Antigravity") for an older Kimi session | **New** | `32-sidebar-full-kimi.png` |
| N8 | Analytics session labels: Kimi "Session session_", Grok ledger row shows raw UUID; lane turns not linked to the parent chat session | **New** | `26-analytics-top-sessions.png` |
| N9 | Kimi model list unavailable in Settings (`no-live-source`) | New (minor) | `08-kimi-low.png` |

## Designer screenshots (1365x983 window)

- Analytics plan-limits panel: `live/21-analytics-plan-limits.png` (panel only), `live/22-analytics-plan-limits-viewport.png` (in page)
- Analytics full dashboard: `live/23-analytics-full.png`; broken Details popover: `live/24-analytics-agy-details.png`
- Sidebar limits area: `live/30-sidebar-plan-limits.png` (Antigravity + Grok), `live/31-sidebar-full-agy-grok.png`, `live/32-sidebar-full-kimi.png`

## How to relaunch

1. Build (takes the verify lock): `node scripts/verify.mjs --exec --task dev-build -- npx nx build-dev ptah-electron > .ptah/tmp/dev-build.log 2>&1`
   then `node scripts/verify.mjs --exec --task dev-renderer -- npx nx copy-renderer-dev ptah-electron > .ptah/tmp/dev-renderer.log 2>&1`.
2. Copy the bundle **outside** the worktree, otherwise chat refuses the workspace ("ancestor of app installation directory",
   `libs/backend/platform-core/src/utils/workspace-path-guards.ts:43-48`):
   `rm -rf ../pul-electron-dist && cp -r dist/apps/ptah-electron ../pul-electron-dist` (copy left in place at
   `C:\projects\PtahCode\.claude-worktrees\pul-electron-dist`; modules resolve from `C:\projects\PtahCode\node_modules`).
3. Launch: `NODE_ENV=development /c/projects/PtahCode/node_modules/electron/dist/electron.exe ../pul-electron-dist/main.mjs --remote-debugging-port=19334 "C:\projects\PtahCode\.claude-worktrees\provider-usage-limits" > .ptah/tmp/live-app.log 2>&1` (background). Uses `sessions-dev.sqlite`.
4. Drive with `.ptah/tmp/cdp.cjs` (screenshots go to `live/`), `.ptah/tmp/btn.cjs "<exact button text>"`,
   `.ptah/tmp/elshot.cjs <name> "<heading>" <levelsUp>`; DB reads with `.ptah/tmp/db.cjs "<sql>"` (node:sqlite, read-only).
   CDP cannot resize the window; maximize with user32 `ShowWindow(hwnd, 3)` on the `electron.exe` main window.
5. Stop: kill the `electron.exe` tree whose command line contains `pul-electron-dist` (never `Ptah.exe`, the production app).

State left behind: the main agent for workspace `provider-usage-limits` is saved (workspace scope) as Antigravity /
Gemini 4 Hydrogen (Low) / effort low; switch it back in Settings > Providers if needed. Dev DB now contains the 4 live
sessions above. Electron stopped, port 19334 closed, no background process running.
