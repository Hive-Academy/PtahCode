# Live re-check: TASK_2026_2402_3d80 (2026-12-05, 21:24-21:40 local, GMT+2)

## Environment

- Bundle: `dist/apps/ptah-electron` (main.mjs 20:55, renderer 21:23) copied fresh to
  `C:\projects\PtahCode\.claude-worktrees\pul-electron-dist` (target had no junction; replaced). No nx build/serve run.
- Launch: `NODE_ENV=development electron.exe pul-electron-dist/main.mjs --remote-debugging-port=19334 <worktree>`; dev DB
  `~/.ptah/state/sessions-dev.sqlite` only. App log: `.ptah/tmp/recheck-live-app.log`.
- Viewports: 1365x983 (maximized) and 1024x983 (window sized so `innerWidth` = 1024). Audit sample, not a support contract.
  Dark theme only. Screenshots: `live-recheck/`.
- Helper scripts added in `.ptah/tmp`: `cdpr.cjs`, `elshotr.cjs`, `winsz.ps1`, `mm.cjs`, `nth.cjs`.
- End state: main agent restored to Antigravity / `gemini-4-hydrogen-low` / effort low / workspace override (Settings
  confirmed). Electron stopped; nothing listens on port 19334. No source edited, nothing committed.

## Results

| # | Check | Result | Evidence |
|---|---|---|---|
| D1 | Kimi one-turn usage | **PASS** | see numbers below; `23-kimi-turn.png`, `24-kimi-models-expanded.png`, `25-breakdown-after-kimi-1365.png` |
| D2 | Grok legacy turn priced once | **PASS** | `12-breakdown-1365.png`, `31-breakdown-1024.png` |
| V1 | Sidebar card for Gemini session | **PASS** | `22-new-kimi-session.png` |
| V2 | Pace not cut, absolute reset present | **PASS** (Codex, Antigravity) / **NOT VERIFIED** (Kimi rows) | `10-analytics-top-1365.png`, `26-limits-1365.png`, `30-limits-1024.png` |
| V3 | Antigravity Details popover | **PASS** (with a minor leftover) | `13-agy-details-1365.png`, `32-agy-details-1024.png` |
| V4 | Cost basis label no longer wraps | **PASS** | `12-breakdown-1365.png`, `31-breakdown-1024.png` |
| 1024 | No horizontal scroll | **PASS** | `documentElement.scrollWidth == innerWidth == 1024` on Analytics (top, mid, breakdown) and Chat |

### D1 exact numbers (Ptah run `6ad14d4c…`, native session `session_f83c00c1…`, one "Reply with OK", effort low)

| Source | Input uncached | Cache read | Cache write | Output | Total | Cost |
|---|---|---|---|---|---|---|
| Native `wire.jsonl` `usage.record` (scope turn, `wd_provider-usage-limits_5f675dd69534/session_f83c00c1…/agents/main/wire.jsonl` line 13) | 27,320 | 6,656 | 0 | 53 | 34,029 | n/a |
| Ledger row `session_usage_turns` (exactly 1 row for this native thread, `source live`, `provider_id kimi-cli`, `cost_basis covered-by-subscription`, `cost_authority model-priced`) | 27,320 | 6,656 | 0 | 53 | 34,029 | 18,396 micro-USD = $0.018396 |
| Sidebar | | | | | 34.0k | $0.02, time 0:05, agent row `kimi-code/kimi-for-coding` |
| Analytics `kimi-code/kimi-for-coding` | | | | | 136.2K = 102.1K (earlier) + 34,029 | $0.05 (was $0.03), "Subscription" badge |

- App log has `[AcpSessionHandle] Kimi turn usage source {"source":"wire","model":"kimi-code/kimi-for-coding","wireExistedBeforeTurn":true}`.
- Ledger equals the wire record exactly. Analytics counted the turn once (one Kimi model row; 102.1K + 34.0K = 136.2K).
  The top-5 session list does not show the new Kimi session (outranked), so a per-session row match was not seen.
- Round-1 FAIL (no ledger row, sidebar "—") is fixed.

### D2

- Breakdown: `grok-4.5` once, $0.04, 20.9K tokens; no `grok-4.5-build` duplicate for that session. Top 5: `01a2471a-…` grok-4.5 $0.04 / 20.9K once.
  The separate `grok-4.7-build` $4.77 / 7M row is another session (not this test). No Grok call was made.

### V1

- With the main agent set to Kimi, the older Antigravity Gemini 4 Hydrogen (Low) session was opened: sidebar dense card
  marks "GEMINI MODELS - In use", "CLAUDE AND GPT MODELS - At limit" is a pool badge only; there is no "Claude and GPT at limit"
  headline. Both pools aligned (`22-new-kimi-session.png`). In Analytics the Antigravity header badge correctly reads
  "Claude and GPT at limit" only when the active chat is not Gemini (`26-limits-1365.png`, main agent Kimi).
- No new Antigravity turn was run.

### V2 / V3 / V4 detail

- V2 1365: Codex "Resets in 4d 15h · Thu 12:34" and "5% left · ~61 pts ahead of pace · limit in ~3h 0m" wrap onto two lines with
  no ellipsis. Antigravity rows show "Resets in 20m · Today 21:45" and full pace text. 1024: same, full text on one line.
  The Kimi Monthly row could not be checked (see N1).
- V3: popover rows read "Gemini Models · Weekly", "Gemini Models · 5 hours", "Claude and GPT models · Weekly" with no repeated
  pool name, and a single "Resets: in 2d 18h · Tue 15:28" row in the card's format. Residual (minor): the Claude and GPT
  Weekly block also keeps an "Allowance: Limit reached — resets Mon 7 Dec 16:49 GMT+2 · in 1d 19h" row in a different date format
  next to "Resets: in 1d 19h · Mon 16:49".
- V4: the Cost column shows "$0.20 [Subscription]" and "$0.05 [Subscription]" on one line; row height is unchanged. The long text
  "Covered by subscription (API-rate estimate)" is in the title/tooltip.

## New defects

| ID | Severity | Symptom | Evidence | Suggested fix / likely source |
|---|---|---|---|---|
| N1 | Serious | The Kimi plan-limits card (main agent = Kimi, so it is "Selected") renders as an empty card: title, "Selected" badge and "Details" only, no windows and no reason text. The sidebar shows "Usage read paused after a failure / No windows reported" for the same state, and before selection the grid showed the reason under "Without usage readings". After the Analytics Refresh the Kimi read still fails (`[PlanUsage] fallback {"sourceId":"kimi","reason":"cli-timeout"}`, two warnings; `[CliDetection] slow probe kimi 20395 ms`). Kimi had no usage reading for the whole 15-minute session, so Kimi pace/reset rows (V2 Kimi part) were not testable. | `26-limits-1365.png`, `27-limits-top-1365-kimi-empty.png`, `30-limits-1024.png`; log lines 1225 and 2240 | In the dashboard plan-limit grid (`libs/frontend/ui/src/lib/plan-limits/` card component and the grid that splits "without readings"), always render the card's degraded reason ("Usage read paused after a failure") when a card has no windows. Selected owner without readings should not be an empty card. Separately retry a `cli-timeout` sooner (N6/D4 in `live-after.md`, `plan-usage.service.ts`). |
| N2 | Moderate | A hover/click popover opened from the sidebar "Models" control ("Usage by model - SDK scope") stays open after navigating to Analytics. It sits at the top-left of the view and a transparent CDK backdrop covers the page, so pointer clicks on Details buttons fail until the user returns to Chat. Escape and a synthetic backdrop click did not close it. Found while driving by CDP, so a real mouse may not reproduce it; not confirmed with a real pointer. | `30-limits-1024.png`, `31-breakdown-1024.png`, `32-agy-details-1024.png` (first attempt) | Close the overlay on route change / component destroy in the sidebar Models popover (chat-ui `session-stats` Models popover). |
| N3 | Minor | The Antigravity model name flips between the display name and the raw id depending on state: Analytics shows `gemini-4-hydrogen-low` now (earlier "Gemini 4 Hydrogen (Low)"), and the sidebar Models card shows the raw id after the provider switch. The sidebar for a new Kimi turn shows "Models 2" ("Default (chosen by Kimi Code)" plus `kimi-code/kimi-for-coding`). | `22-new-kimi-session.png`, `24-kimi-models-expanded.png`, `25-breakdown-after-kimi-1365.png` | Prefer the display name in the model registry lookup; drop the "Default (chosen by …)" placeholder from the model count once a concrete model is attributed. |
| N4 | Minor (pre-existing) | Top nav labels are cut off at 1024. | `33-chat-1024-overlay.png` | Same as V5 in `live-after.md`. |
| N5 | Minor | "Top 5 sessions" header total reads "$5.03 · 99.5%" while the Breakdown and KPI show $5.05 after the Kimi turn (one refresh behind). | `25-breakdown-after-kimi-1365.png` | Likely stale summary segment; recheck after refresh. |

## Not covered

- Light theme; a new Antigravity turn (not needed); Kimi Monthly/5-hour rows in the Analytics grid (no Kimi reading was available);
  per-session match for the new Kimi session in Top 5; contrast/axe pass.

## Verdict

D1, D2, V1, V3, V4 and the 1024 no-scroll check pass. V2 passes for Codex and Antigravity and is not verified for Kimi because the Kimi read
never succeeded (N1 shows a separate empty-card defect for that state).

## Coordinator follow-up (after this re-check)

- N1 fixed in code: `buildProviderLimitCard` (dashboard `provider-limit-card.view-model.ts`) now
  always gives a window-less, non-usage-only card a notice: the typed status reason label
  (e.g. "Usage read did not respond in time"), else the unavailable reason, else
  "No usage reading yet". New spec case in `provider-limit-card.view-model.spec.ts`; focused jest
  (2 suites, 32 tests) and `verify -t lint,typecheck -p dashboard` pass. Not re-verified live.
- N2–N5 are recorded as follow-ups in the PR (out of scope for this task).
