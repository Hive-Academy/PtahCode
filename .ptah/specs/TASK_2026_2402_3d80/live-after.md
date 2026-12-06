# Live check after the fixes: TASK_2026_2402_3d80 (2026-12-05, 20:15-20:35 local, GMT+2)

## Environment

- Build: `node scripts/verify.mjs --exec --task dev-build -- npx nx build-dev ptah-electron` (exit 0,
  `.ptah/tmp/after-dev-build.log`), then `copy-renderer-dev` (exit 0, `.ptah/tmp/after-dev-renderer.log`).
  The `dist/apps/ptah-electron` files were dated 20:17-20:20. The renderer bundle contains the new strings
  "Usage only" and "Covered by subscription". The bundle was copied fresh to
  `C:\projects\PtahCode\.claude-worktrees\pul-electron-dist`.
- Launch: the dev app started from that copy with `NODE_ENV=development` and CDP port 19334, with the worktree
  as the workspace. It used the dev DB `~/.ptah/state/sessions-dev.sqlite`. The production DB was not touched.
  App log: `.ptah/tmp/after-live-app.log`.
- Viewports: 1365x983 CSS px (window maximized) and 1024x983 CSS px. This is a sample for the audit, not a
  support contract. Dark theme (`anubis`) only. The light theme was not checked.
- Helper scripts: `.ptah/tmp/cdpa.cjs` and `elshota.cjs` save into `live-after/`, and `pickmodel.cjs` picks a
  model.
- State at the end:
  - The main agent was switched to Kimi for check 3. It was then restored to Antigravity /
    `gemini-4-hydrogen-low` / effort low, workspace scope, and the Settings page confirmed it.
  - Electron is stopped and port 19334 is closed.
  - Nothing in the source was edited. Nothing was committed.
- Other activity: the same worktree ran a separate `verify lint,typecheck` (pid 27288) during the build.
  Analytics also shows Codex and Grok 4.7 sessions from other work in the 30-day window: Codex $17.27 and
  Grok 4.7 $4.77. They are not part of this test.

## Results

| # | Check | Result | Evidence |
|---|---|---|---|
| 1a | Antigravity card shows both pools (Gemini Models, Claude and GPT models), with 5h and Weekly in each | **PASS** | `live-after/11-plan-limits-panel.png`, `32-plan-limits-1365.png`, `40-plan-limits-1024.png` |
| 1b | Bars line up across pools and rows | **PASS** | same. The bar columns start at the same x in both pools at both widths |
| 1c | Reset format "Resets in … · Today 21:45" | **PASS** (Antigravity, Kimi at 1024) / **PARTIAL** (Codex and Kimi at 1365 drop the absolute part) | `11-…`: Codex "Resets in 4d 16h" with no absolute time. At 1024 it reads "Resets in 4d 16h · Thu 12:34" (`40-…`) |
| 1d | "Updated … ago" in the card footer | **PASS** | "Updated just now" / "Updated 1m ago" |
| 1e | Badges (Selected, In use, At limit, Near limit, Official/Unofficial, Usage only) | **PASS** | `11-…`, `32-…` |
| 1f | Pace marker on the bars, with pace text | **PASS** | tick on every bar; "~67 pts under pace", "~26 pts ahead of pace" |
| 1g | "In use" on the Gemini pool when the chat model is Gemini (Analytics) | **PASS** | `11-…` (main agent Antigravity Gemini: "Selected" + Gemini "In use"). After the switch to Kimi, the Antigravity card correctly lost Selected/In use (`32-…`) |
| 1h | Claude and GPT 5-hour shows "Disabled" | **PASS** | "5 hours — Disabled — Not applied right now", empty track. Details: "disabled: does not apply right now" |
| 1i | Details popover readable (was a 62 px column) | **PASS** (width) with a moderate label defect (V3) | `12-agy-details-popover.png`: overlay pane 444 x 448 px |
| 1j | Kimi: no identical duplicate Monthly rows | **PASS** | `32-plan-limits-1365.png`, `40-…`, sidebar `26-…`: one "Monthly 65%" row plus "5 hours 83%". Before the first successful read it showed "Usage read paused after a failure" (N6 still present at startup) |
| 1k | Grok "Usage only" card | **PASS** | `11-…`: "Usage only", with the reason text. OpenCode has the same card |
| 1l | Codex card still fine | **PASS** with a truncation (V2) | `11-…` |
| 1l' | Claude card | **N/A** | No Claude plan-limit owner appears in this dev profile, before or after (`live/21-…` had none either) |
| 2a | Sidebar dense limits, Antigravity session | **PARTIAL - FAIL on the headline** (V1) | `21-agy-turn.png`: both pools, Disabled row and aligned bars are correct. But the header badge reads "Claude and GPT at limit" and the Gemini pool has no "In use", although the session model is Gemini 4 Hydrogen (Low) |
| 2b | Sidebar dense limits, Kimi session | **PASS** | `26-kimi-sidebar-limits.png`: 5 hours 83% (17% left, resets in 2h 15m), Monthly 65% (35% left, resets in 19d 5h), "Official", "Updated just now". No duplicate |
| 3a | Antigravity live turn: sidebar tokens and cost | **PASS** | `21-agy-turn.png` |
| 3b | Kimi live turn: sidebar tokens and cost | **FAIL** | `25-kimi-turn.png`: Tokens "—", Cost "—", Time "--:--". Tooltip "Tokens unavailable. SDK usage not loaded yet". **No ledger row was written** |
| 3c | Grok lane turn | **Skipped: at limit** | The app cannot show Grok availability (Grok is "Usage only" and has no limit source). Following the brief, no Grok call was made |
| 3d | Analytics after the turns: one row per model, cost matches the sidebar, basis label | **PASS** for Antigravity / **PASS (disk source only)** for Kimi | `30-analytics-breakdown-after.png`, `41-breakdown-1024.png` |
| 4 | Two widths (1365 and 1024) | **PASS** with defects V2, V4 and V5 | `32-…` vs `40-…`; `14-…`/`30-…` vs `41-…`; `42-chat-agy-1024.png`. No horizontal scroll at 1024 (`scrollWidth == innerWidth`) |

## Exact numbers

### Antigravity: one turn "Reply with OK", Gemini 4 Hydrogen (Low), effort low (session `1bf8c450…`)

| Source | Input (uncached) | Cached | Output | Total | Cost |
|---|---|---|---|---|---|
| Ledger row (`session_usage_turns`) | 32,937 | 0 | 20 | 32,957 | 49,555 µ$ = $0.049555 |
| Sidebar | — | — | — | 32.9k (aria "32,957 tokens") | "$0.05" (aria "$0.05. Published-rate value covered by the subscription") |

- Rounding is correct: $0.049555 shows as $0.05. Before the fix the sidebar showed "$0.04".
- The ledger row stores `cost_authority model-priced` and `cost_basis covered-by-subscription`. Before the fix
  the basis was not persisted.
- After the session is reselected, the sidebar shows the same 32,957 / $0.05.
- The sidebar shows only the total. It does not split input, cached and output, because the Tokens tile has
  only a total in its label. This turn had 0 cached tokens, so the split could not be exercised.
- Analytics, Antigravity row "Gemini 4 Hydrogen (Low)":
  - Tokens: 339.7K = 306,736 (earlier sessions) + 32,957.
  - Cost: $0.20 = $0.148465 + $0.049555 = $0.198 → $0.20.
  - "Covered by subscription (API-rate estimate)" is shown under the cost.
  - There is one Antigravity model row, so the turn is not duplicated.
  - The new session is not in the "Top 5 sessions" list, because the other projects' Codex/Grok sessions push
    it out. A per-session match could not be confirmed on screen.

### Kimi Code: one turn "Reply with OK", default model, effort low (Ptah run `fadf4364…`)

| Source | Input (uncached) | Cached | Output | Total | Cost |
|---|---|---|---|---|---|
| Native `wire.jsonl` `usage.record` (session `22304f4f…`, scope turn) | 1,464 | 32,512 | 34 | 34,010 | n/a |
| Ledger | **no row** | | | | |
| Sidebar | — | — | — | — | — |
| Analytics `kimi-code/kimi-for-coding` | | | | 102.1K = 68,126 (earlier) + 34,010 | $0.03 (was $0.02), "Covered by subscription (API-rate estimate)" |

- Analytics counts the turn once, through the disk source only.
- The live path did not bill the turn. The fix for item 3 in `backend-fix-report.md` (response usage, the
  latest complete notification, or the native wire-log fallback) did not produce a ledger row in the
  running app.
- The app log has no line about the outcome. After "session opened" it logs nothing about usage for this run.
- Because the ledger has no row, the sidebar and Analytics disagree: "—" against $0.03.

### Grok

- Skipped: Grok is at its usage limit.
- Analytics still shows the legacy row from the earlier run: `grok-4.5` with 20.9K tokens and cost "—"/Unpriced
  (ledger row `01a2471a…`).
- The disk duplicate `grok-4.5-build` for the same session is now gone, so the deduplication works.
- Side effect: that old turn has now lost its $0.04 disk price (defect D2).

## Visual and functional defects

| ID | Severity | What | Where | Suggested fix |
|---|---|---|---|---|
| D1 | **Serious (functional)** | A Kimi main-chat turn still records no usage. There is no ledger row, the sidebar shows "—" for tokens, cost and time, and the agent row shows "Model not attributed" | `25-kimi-turn.png`; dev DB has no row for run `fadf4364…`; native wire has 1,464/32,512/34 | Trace `acp-session-runtime.ts` turn completion for vendor kimi in the running app. Add a log line for the chosen usage source (response, notification, wire fallback or none). Check that the wire fallback finds `~/.kimi-code/sessions/wd_provider-usage-limits_*/session_22304f4f…/agents/main/wire.jsonl` |
| V1 | **Serious** | The sidebar dense card ignores the session model. The headline is "Claude and GPT at limit" and Gemini has no "In use", while the session model is Gemini 4 Hydrogen (Low). Analytics gets this right | `21-agy-turn.png` (sidebar, 1365) | Pass `activePoolKey = modelPoolKeyForModel('gemini-4-hydrogen-low')` from the session or orchestrator model into the sidebar `buildLimitPools`/`limitsHeadline`. The current path seems to get no model, perhaps because the model id is used rather than the display name, or because the orchestrator row is read before attribution |
| V2 | Moderate | In the 3-column Analytics grid at 1365, the pace text is cut with an ellipsis ("limit in ~3h …", "limit in ~3…"). The absolute reset part ("· Thu 12:34") is dropped on the Codex card and on the Kimi Monthly row. At 1024 (2 columns) both show in full | `11-plan-limits-panel.png`, `32-plan-limits-1365.png` vs `40-plan-limits-1024.png` | Let the pace line wrap (no `truncate`) or move "limit in …" to its own line. Keep the absolute reset when the card is narrow, or show it in the row tooltip |
| V3 | Moderate | The Details popover repeats the pool name: "Gemini Models · Gemini Models · Weekly", "… · Weekly status". It also has both "Reset information" and "Resets" rows with mixed date formats ("today 21:45 GMT+2" / "Tue 8 Dec" vs the card's "Today 21:45" / "Dec 25, 02:00") | `12-agy-details-popover.png` | Strip the group prefix from the window label before the pool heading is prefixed. Drop the legacy "Reset information" row or use `formatResetAbsolute` in it |
| V4 | Moderate | The basis label "Covered by subscription (API-rate estimate)" wraps to four lines in the narrow Cost column and doubles the row height | `14-analytics-breakdown-before.png`, `30-…`, `41-breakdown-1024.png` | Shorten it to "Covered by subscription" with the "(API-rate estimate)" part in a tooltip, or give the Cost column a min width |
| V5 | Moderate (pre-existing, out of scope) | At 1024 the top nav labels (Chat, Voice, Tasks…) are cut off at the bottom of the nav bar | `42-chat-agy-1024.png` | Hide the labels below the nav breakpoint (icons only), or lay icon and label out in a row |
| D2 | Moderate (data) | Grok deduplication now prefers the legacy unpriced ledger row over the priced disk row. The old Grok lane turn lost its $0.04, and the Breakdown shows `grok-4.5 — / 20.9K` | `30-analytics-breakdown-after.png` | Suppress the disk fact only when the covering ledger row has a known cost. Or price the legacy ledger row from the matching disk fact |
| D3 | Minor | Repository usage lists the same worktree twice with different path spellings (`C:\projects\PtahCode\.claude-worktrees\provider-usage-limits` and `c:/projects/ptahcode/.claude-worktrees/provider-usage-limits`) | Analytics text dump, Repository usage | Normalise the workspace key before grouping |
| D4 | Minor (pre-existing) | Kimi plan usage shows "Usage read paused after a failure" for a few minutes after start, until a later read succeeds (N6) | `11-plan-limits-panel.png` ("Without usage readings"), `20-new-session.png` | Retry a startup `cli-timeout` sooner, or raise the first-probe timeout |

## Not covered

- Light theme.
- An axe or contrast pass. The tokens are unchanged and the design spec already measures them.
- The input/cached/output breakdown in the sidebar for a turn with cached tokens. The Antigravity turn had 0
  cached, and the Kimi turn recorded nothing.
- A Grok live turn, because Grok is at its limit.
- A Claude plan-limit card, because there is no Claude owner in this profile.
- The Antigravity session's own Analytics row. The other projects' sessions push it out of the Top 5, but the
  model totals reconcile exactly.

## Verdict

- Rendering of the plan-limits panel: all the target fixes work. Both Antigravity pools, Disabled, the readable
  popover, Kimi without the duplicate, Grok "Usage only", and correct cost rounding with the persisted basis.
- Remaining blockers:
  - D1: Kimi live usage is still not captured.
  - V1: the sidebar headline and "In use" ignore the session model.
- Assessment: **NEEDS_REVISION**. Score 6/10: the core layout is fixed, with one serious functional gap and one
  serious display gap.
