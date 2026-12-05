# Frontend plan-limits report — TASK_2026_2402_3d80

Worktree `C:\projects\PtahCode\.claude-worktrees\provider-usage-limits`, branch `fix/provider-usage-limits`.
Nothing is committed. `git mv` (format-elapsed move) and `git rm` (old card, chip, card spec) staged
those renames and deletions in the index; everything else is unstaged.

## Files

Shared (`libs/shared/src/lib/utils/plan-limits/`)
- ADDED `limits-view.ts`: `buildLimitPools`, `limitsHeadline`, `limitRowId`, `isDisabledWindow`,
  `dominantWindowSource`, `newestObservedAt`, the row, pool and badge types.
- ADDED `limits-format.ts`: `formatResetAbsolute`, `formatInstantTitle`, `formatUpdatedAgo`,
  `computePace`, `PaceVm`, `PaceInput`.
- ADDED `limit-badges.ts`: the badge catalogue from §6 and `sourceBadge`.
- ADDED `limits-view.spec.ts`: design-spec test cases 1–14.
- MOVED `format-elapsed.ts` and its spec here from dashboard `plan-limits/`.
- MODIFIED
  - `model-pools.ts`: adds `ModelPool.order` (Gemini 0, Claude and GPT 1).
  - `plan-limit-format.ts`: exports the internal helpers `wallClockParts`, `resolveTimeZone` and `zoneAbbreviation`.
  - `index.ts` and `libs/shared/src/lib/utils/index.ts`: barrel exports.
- `lane-state.ts` is unchanged. The provider tile no longer uses its worst-pool result.

UI (`libs/frontend/ui/src/lib/plan-limits/`, exported from the `ui` barrel)
- ADDED `plan-limit-card.types.ts`: `PlanLimitCardVm`, `PlanLimitUsageOnlyVm`, `PlanLimitCardAction`.
- ADDED components:
  - `plan-limit-badge.component.ts`: icon and word, focusable, with a tooltip.
  - `plan-limit-row.component.ts`: three-column grid, meter with pace marker, reset line, pace line, optional sparkline, dense variant.
  - `plan-limit-pool.component.ts`: heading with `role=heading` level 4, badges, rows, placeholders.
  - `plan-limit-card.component.ts`: header, notice, pools (side by side when wide and at least 40rem), usage-only body, footer, Details popover, dense variant.
- ADDED `plan-limit-card.component.spec.ts` and `index.ts`.
- MODIFIED `libs/frontend/ui/src/index.ts`.

Dashboard
- REWRITTEN `plan-limits/provider-limit-card.view-model.ts` as a thin adapter:
  - `buildProviderLimitCard` gives a vm and a rank.
  - Also exports `buildProviderLimitCompact`, `isUsageOnlyOwner` and `hasLimitReading`.
  - No `MAX_MINI_ROWS`, ring or mini rows.
- REWRITTEN `plan-limits/provider-limit-card.view-model.spec.ts`.
- MODIFIED `plan-limits/plan-limits-panel.component.ts` and its spec:
  - Uses `ptah-plan-limit-card`, the 20rem grid and the wide class.
  - Order: selected, then at limit, near limit, available, stale, unknown, then usage-only last.
  - States: skeleton loading, an error panel whose only button is Retry, an empty panel with Open Settings.
  - Compact one-line cards replace the chips.
  - Adds a polite live region.
- MODIFIED `plan-limits/refresh-failed-notice.ts` and `dashboard-grid/dashboard-toolbar.component.ts`: import `formatElapsed` from shared.
- MODIFIED `provider-account-card/plan-window.model.ts` and `plan-tile-view.model.ts`: the state map is keyed by `limitRowId`.
- DELETED `provider-limit-card.component.ts`, its `.spec.ts`, and `provider-limit-chip.component.ts`.

Chat-ui (sidebar; done by two subagents, then finished by me)
- ADDED `plan-limits/provider-limit-card-vm.ts` and its spec: dense card adapter, active-pool helpers, test-26 cases.
- MODIFIED in `plan-limits/`:
  - `provider-lane-limit-tile.component.ts`
  - `stats-limit-view-model.ts`, `stats-limit-view-model.types.ts` and its spec
  - `lane-tiles.ts`
- MODIFIED in `inspector-stats/`: `inspector-limits-lanes.component.ts` and its spec, and `inspector-session-stats.component.spec.ts`.
- MODIFIED `session-usage-format.ts`, `session-budget-format.ts` and their specs, plus `session-stats-view.spec.ts`.

## Items 1–8

1. **Antigravity shows both pools.**
   - `buildLimitPools` always returns one pool per `MODEL_POOLS` entry, in `order`.
   - A pool with no windows becomes `missing` with "5 hours" and "Weekly" placeholder rows.
   - Rows are never capped.
   - The Analytics card is `wide` and spans two columns when the grid is at least 44rem, with the pools side by side.
   - The sidebar dense card shows every pool too.
2. **Details popover readable.**
   - The new card's popover content has a fixed width: `w-[26rem] max-w-[calc(100vw-2rem)]`.
   - Absolute times use the full `formatInstantTitle` form.
   - Detail keys are scoped by pool, so they no longer collide.
3. **Headline reflects the pool in use.**
   - `limitsHeadline(pools)` uses only the active pool when there is one.
   - With no active pool, a pooled provider gets a scoped badge such as "Claude and GPT at limit".
   - The sidebar uses the session or lane model's pool through `modelPoolKeyForScope`/`modelPoolKeyForModel`.
   - Analytics has no chat-model signal in the panel, so it shows the scoped form.
   - The Details row that said "Status: available" is renamed "Account status".
4. **Disabled windows.** `isDisabledWindow` reads `'disabled' in window` defensively, so the code compiles before and after the backend field lands. The row shows "Disabled" in muted text on an empty track (no meter), with no badges or pace.
5. **Cost rounding.**
   - One cents formatter now serves both the label and the tooltip.
   - It rounds half up. Values above 0 and below $0.005 show "<$0.01".
   - A lower bound shows "≥" (and "≥$0.00" when it is tiny).
   - Covered by regression tests: 0.0496 → $0.05, 0.148 → ≥$0.15, 0.004 → <$0.01, 0 → $0.00.
   - `lane-tiles` uses the same formatter.
6. **Row identity.**
   - `limitRowId` is `${modelScope ?? ''}|${key}`. It is used for rows, track-by, history, the dashboard state maps (`plan-window.model`, `plan-tile-view.model`) and the Details keys.
   - Pools come from `normalizeModelPoolWindow`, so a window with a group gets the pool scope.
7. **Grok.**
   - An owner with `no-usage-source` (or with only local usage) gets a usage-only card: "Usage only" badge, reason, cost/tokens/requests cells, no bars.
   - In Analytics it goes in the grid, last.
   - In the sidebar it is the dense one-liner "Usage only · $x · Nk tok", built from the lane usage values already computed.
   - A specific reason, such as "Sign in to the Grok CLI", stays visible as the notice.
8. **Kimi duplicates.**
   - Within a pool, rows with the same label, value text and reset are dropped.
   - Labels are normalised ("5 Hour" → "5 hours", "monthly" → "Monthly", group prefix stripped).
   - "Monthly" and "Monthly (Code)" have different labels, so both still show. Deduplicating those needs the backend lane's fix.

The design's formats are covered:
- Absolute times: `Today 17:40` / `Tomorrow` / `Yesterday` / `Fri 09:00` / `Dec 12, 09:00` / `Jan 3, 2027, 09:00`.
- Relative: `Resets in 2h 14m`, `Updated 3m ago`.
- Tooltip: `Fri, Dec 5, 2026, 17:40 CEST (ISO)`.
- Pace marker and pace text, badges with icon and word, `tabular-nums`, container queries, and the reduced-motion `animate` binding.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| A `not-confirmed` window with a percent shows a filled bar toned by percent, with no "?" | neutral empty track (spec §3 table) / filled | Antigravity windows are always not-confirmed; the live finding calls the "?" with no legend a defect; an empty track would hide every agy reading | yes |
| Analytics headline uses the scoped pool form | read the chat model in the panel | the panel has no model signal; the shared builder takes `activePoolKey` once one exists | yes |
| Builder split into `limits-view.ts`, `limits-format.ts` and `limit-badges.ts` | one file | the eslint `max-lines` 700 rule | yes |

## Checks (all in the worktree, logs in `.ptah/tmp/`)

- `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/ui,@ptah-extension/dashboard,@ptah-extension/chat-ui,@ptah-extension/chat`: 5/5 tasks passed (`verify-related.log`).
- `npm run verify -- -t lint,typecheck -p` with the same five projects: 10/10 tasks passed (`verify-lint-tc.log`).
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview`: passed (`verify-templates.log`).
- Focused jest:
  - shared plan-limits: 5 suites, 162 tests passed.
  - ui plan-limits plus boundary and barrel specs: 31 tests passed.
  - dashboard card and panel: 27 tests passed.
  - inspector-limits-lanes plus provider-limit-card-vm: 22 tests passed.
- eslint on the changed shared, ui and dashboard files: 0 errors.

## Left undone / follow-ups

- No light-theme contrast spec extension (§3, test 23) and no axe check. The UI uses only existing `ptahBadge`/`ptah-meter` tones.
- Sparkline history sampling in `PlanLimitsStore` was not built (optional per §4.7), so `history` is always null. The component and builder are tested with history provided.
- The sidebar collapsed summary (§5.5) was not changed: `StatsTileExpansionState` does not wrap the provider tile.
- Providers with several or untracked owners keep the old sidebar template. Only single-owner providers and the session owner use the new card.
- `windowMeter` and `plan-window-detail.component.ts` are still imported by the plan-limit and lane tiles, so they stay.
- No Electron screenshot review was run. The coordinator should check both themes and a ~360px sidebar.
- The Kimi "Monthly" vs "Monthly (Code)" pair is left to the backend lane.

## Review fixes

All 14 findings of `review-frontend.md` are fixed, each with a regression test. Nothing is staged or committed; the existing index state is unchanged.

| # | Finding | Fix | Regression test |
|---|---|---|---|
| 1 | High: unknown Antigravity model narrowed to the worst pool (lane + summary) | New `plan-limits/pool-presentation.ts`: `presentLaneResult` keeps every pool's windows for an unresolved model and shows a limit reached by only some pools as `unknown` ("model-scope-unknown" note); `partialPoolLimitText` gives the summary a scoped warning ("Claude and GPT at limit · model unknown") instead of a blocking at-limit. Used in `lane-tiles.ts` and `indicatorFor` in `plan-limit-tiles.ts`. A resolved model keeps single-pool narrowing. | `plan-limits-review-fixes.spec.ts`: lane state `unknown` with 2 windows; session indicator `near-limit` scoped |
| 2 | High: dense card used every snapshot window | `provider-limit-card-vm.ts` takes `applicableWindows` (session plan, or merged lane plan = union); an unpooled provider shows only those, a pooled provider still expands every pool. Wired by `planApplicable()` in `stats-limit-view-model.ts`. | Sonnet session card has no Opus row and no at-limit badge |
| 3 | High: owner-level hit with no window disappeared from the card | Card VM takes the plan's applicable `evidence`; an active hit sets the at-limit badge (title with expiry) and a notice "Limit hit · window unknown · resets …". | Owner with stream-event hit and no window: status `at-limit`, notice with "resets Today 13:00" |
| 4 | Medium: pool with only 5 hours lost its weekly row | `limits-view.ts` `poolRows` merges real rows with a placeholder for each missing expected kind (5 hours, Weekly) independently. | `limits-view.spec.ts` "adds a weekly placeholder…"; `inspector-limits-lanes.component.spec.ts` now asserts four rows, two weekly placeholders |
| 5 | Medium: one exhausted + one unread pool gave provider-wide "At limit" | `limitsHeadline` compares every configured pool, missing ones included; an unread pool forces the scoped form and the tooltip says "other pools have no reading". | `limits-view.spec.ts` "names the exhausted pool when the other pool has no reading" |
| 6 | Medium: Analytics never passed the active pool | `plan-limits-panel.component.ts` injects `ModelStateService` (core; dashboard → core is allowed) and passes `modelPoolKeyForModel(provider, currentModel())` for the selected card; an unknown model keeps the scoped headline. | `plan-limits-panel.component.spec.ts` "active pool from the selected chat model" (Gemini in use; unknown model scoped) |
| 7 | Medium: dedupe on formatted strings | Dedupe moved to window level (`limit-row-identity.ts` `dedupeWindows`): drops only on canonical identity (scope + key with known Kimi aliases `other:monthly`, `other:weekly`, …) plus identical raw reading (used value, reset, disabled). | `limits-view.spec.ts` "keeps equal labels whose raw readings differ" (20.1% vs 20.4%), "drops a Kimi alias only when its raw reading is identical" |
| 8 | Medium: chat tile id dropped non-pool scopes; dashboard state map keyed raw windows | `planWindowId` uses the normalised scope (pool or model family). New shared `scopedLimitRowId(providerId, window)`; `plan-tile-view.model.ts` keys the state map and `selectPrimary` lookups with it. | `plan-limits-review-fixes.spec.ts` "plan tile ids keep non-pool model scopes apart"; `limits-view.spec.ts` "scopes a group-only pooled window"; `plan-tile-view.model.spec.ts` "keeps the Gemini state when the Claude and GPT weekly reset passed" |
| 9 | Medium: Details recomputed disabled windows | `provider-limit-card.view-model.ts` Details emits "Disabled" / "disabled: does not apply right now" for a disabled window (no used/reset facts); `selectPrimary` skips disabled windows. | `provider-limit-card.view-model.spec.ts` "reports a disabled window as Disabled in Details"; `plan-tile-view.model.spec.ts` "never selects a disabled window" |
| 10 | Medium: `≥<$0.01` | `formatUsdCents(value, lowerBound)` formats a lower bound itself (`≥$0.00`); `lane-tiles.ts` passes the lower-bound flag instead of prefixing `≥`. | `plan-limits-review-fixes.spec.ts`: lane `costValue`, subtotal `costValue` and summary read `≥$0.00`, no `≥<` |
| 11 | Medium: budget face/detail rounding differ; chip used four decimals | `session-budget-format.ts` `budgetUsdAmount` gives text and spoken amount from one `usdCents` result for the inspector face, detail, tooltip and chip lower bound; `formatBudgetUsd` uses the same cents rounding. | `session-budget-format.spec.ts` "cents consistency" ($1.005 → $1.01 both; `<$0.01` / "less than $0.01"; `≥ $0.00` chip) |
| 12 | Medium: "Reset passed" with a future-reset tooltip; old amount kept | `buildRow` uses `resetPassage`: title "Reset passed <passed instant>. Next reset <next>", `resetAbsolute` "Next reset Tomorrow 15:00"; an amount row reads "No reading" with "Previous reading $3 / $10". | `limits-view.spec.ts` "labels the passed reset and the next reset separately" |
| 13 | Medium: unrepresentable/zero instants | `limits-format.ts` `isProviderInstant` (finite, > 0, ≤ 8.64e15) guards every formatter and `newestObservedAt`; relative and pace helpers reject non-finite clocks. | `limits-view.spec.ts` "treats out-of-range and nonpositive instants as missing" (1e20 does not throw) |
| 14 | Medium: focusable reset trigger was `aria-hidden` | `plan-limit-row.component.ts`: a reset with a tooltip renders a `<button type="button">` with an accessible name (row label + reset text); `ptahTooltip` adds `aria-describedby`. Without a tooltip the text stays a hidden, non-focusable span. | `plan-limit-card.component.spec.ts` "exposes a named, unhidden reset trigger" (comfortable and dense) |

Files: shared `limits-view.ts`, `limits-format.ts`, new `limit-row-identity.ts` (split for the 700-line rule), `index.ts`, `utils/index.ts`, `limits-view.spec.ts`; ui `plan-limit-row.component.ts`, `plan-limit-card.component.spec.ts`; dashboard `plan-limits-panel.component.ts`(+spec), `provider-limit-card.view-model.ts`(+spec), `provider-account-card/plan-window.model.ts`, `plan-tile-view.model.ts`(+spec); chat-ui `plan-limits/pool-presentation.ts` (new), `lane-tiles.ts`, `plan-limit-tiles.ts`, `provider-limit-card-vm.ts`, `stats-limit-view-model.ts`, `plan-limits-review-fixes.spec.ts` (new), `session-usage-format.ts`, `session-budget-format.ts`(+spec), `inspector-stats/inspector-limits-lanes.component.spec.ts`.

Decision: Analytics reads the chat's selected model from `ModelStateService.currentModel()` (core, allowed for dashboard). It is the global chat model, not a per-tab one; an unresolvable model keeps the scoped headline. Reversible.

### Checks (logs in `.ptah/tmp/`)

- `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/ui,@ptah-extension/dashboard,@ptah-extension/chat-ui`: 4/4 projects passed (`rf-related3.log`). shared 28 suites / 975 tests, ui 1 / 14, dashboard 13 / 213, chat-ui 18 / 374; 0 failed.
- `npm run verify -- -t lint,typecheck -p` (same 4): passed, 0 errors (`rf-lint-tc.log`); max-lines warnings only on pre-existing unrelated files.
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview`: passed (`rf-templates.log`).
- Focused: shared plan-limits 9 suites / 289 tests; dashboard panel + card VM + plan tile 3 suites / 62 tests; chat-ui review-fix + budget specs 42 tests; all passed.
- Not run: Electron visual review of the new reset button and the scoped indicator.

## Live fixes

Fixes for V1–V4 from `live-after.md` and the sub-cent lower-bound label. No backend file was touched; the
index (staged moves and deletions) is unchanged; nothing is committed.

### V1: sidebar ignored the session model (serious)

- Cause: the sidebar session card took its active pool only from `sessionOwner.modelScope`, and the backend
  (`plan-limits-snapshot.service.ts`) always sends `modelScope: null` for a main-chat session. So no pool was
  active and `limitsHeadline` fell back to the scoped "Claude and GPT at limit". Also, `modelPoolKeyForModel`
  did not accept the display name `Gemini 4 Hydrogen (Low)` (a space is not a separator in the pool regex).
- Fix:
  - `libs/shared/src/lib/utils/plan-limits/model-pools.ts`: `modelPoolKeyForModel` treats whitespace as a
    separator and strips a `<providerId>/` prefix. So `gemini-4-hydrogen-low`, `Gemini 4 Hydrogen (Low)` and
    `antigravity/gemini-4-hydrogen-low` all resolve to `antigravity/gemini`. Foreign prefixes
    (`other/gemini-…`) still do not match.
  - `stats-limit-view-model.types.ts`: new optional input `sessionModel`.
  - `stats-limit-view-model.ts`: the session card's `activePoolKey` is the resolved scope, else the pool of
    `sessionModel`.
  - `libs/frontend/chat/src/lib/services/session-stats/session-stats-source.ts`: passes
    `liveModelStats().model ?? currentModel()` (the model the turn ran, else the tab's model by the pill rule).
    `currentModel` moved above `limits`. No other behaviour changes.
- Tests: `model-pools.spec.ts` (+6 cases, the live id, display-name and prefixed forms);
  `plan-limits-review-fixes.spec.ts` (Gemini session in both forms: Gemini pool `active` with "In use", the
  Claude and GPT pool inactive, the headline not "at limit" and not naming Claude and GPT; a resolved scope
  still wins over the model).

### V2: pace and absolute reset cut in the 3-column grid

- `libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.ts`:
  - The reset, pace and dense meta lines render as whole parts (`.plan-limit-part`, `white-space: nowrap`)
    joined by " · ". They wrap between parts instead of `truncate`.
  - The `@container` rules that hid the absolute reset (<22rem) and the pace line (<16rem) are removed.
  - Only column 2 grows, so the 3-column grid keeps the bars aligned across rows and pools.
  - The line aligns to the top. The visible text is unchanged.
- Test: `plan-limit-card.component.spec.ts` "keeps every reset and pace part, each unbroken, with no
  truncation". It checks a 94% weekly row with `Resets in 4d 0h · Wed 15:00` and the "limit in ~…" part
  present.

### V3: Details popover repeated the pool and had two reset rows

- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`:
  - `windowTerm` is now the group once plus the normalised row label. `limitRowLabel` (the row's label
    normaliser) is now exported from shared. Result: "Gemini Models · Weekly", never
    "Gemini Models · Gemini Models · Weekly".
  - The legacy "Reset information" rows are gone. One "Resets" row remains, in the card format
    (`formatResetRelative` + `formatResetAbsolute`, e.g. "in 2d 3h · Mon 15:00").
  - A reset that passed after the last reading keeps its explanation as a "Note".
- Shared barrels export `limitRowLabel` and `formatResetRelative`
  (`plan-limits/index.ts`, `utils/index.ts`, `limits-view.ts`).
- Test: `provider-limit-card.view-model.spec.ts` "names the pool once and shows one reset row in the card
  format".

### V4: subscription basis wrapped to four lines

- `usage-table-rows.ts`: new `subscriptionBadge` ("Subscription", or "$1.00 subscription" for a partly covered
  cost). `subscriptionLabel` keeps the full sentence.
- `usage-breakdown-table.component.ts`: the Cost cell shows the cost, then an inline `ptahBadge size="xs"`
  badge, all on one line.
  - The badge has the full sentence as `title`.
  - It is `aria-hidden`, so a screen reader hears the sentence from an `sr-only` span instead of the badge
    word.
- Test: `usage-table-rows.spec.ts` (badge texts, and no badge without subscription cost).

### Sub-cent lower bound

- Decision: one label, `<$0.01+`, with the spoken and tooltip form "less than $0.01 known, plus cost not
  counted".
  - Options: `≥$0.00` (old) / `<$0.01+` / "under 1¢ known".
  - Evidence: the brief asks for a clear label. `≥<$0.01` is contradictory and `≥$0.00` reads as nothing.
  - Reversible: yes, it is one constant.
- Where:
  - `session-usage-format.ts`: `LOWER_BOUND_UNDER_CENT`. `usdCents` no longer takes `lowerBound`.
    `formatUsdCents`, `formatUsageCost` and `usageDetailsText` use the constant.
  - `session-budget-format.ts`: `budgetUsdAmount` returns `marked`, so the chip, the tooltip and the
    inspector numerator add no second `≥` / "at least". The percent detail keeps "at least".
- A true zero lower bound still reads `≥$0.00`.
- Tests updated:
  - `session-usage-format.spec.ts`: `<$0.01+` for lower-bound and both; `≥$0.00` only for 0.
  - `session-budget-format.spec.ts`: chip, tooltip, numerator and detail.
  - `plan-limits-review-fixes.spec.ts`: lane and subtotal.

### Checks (logs in `.ptah/tmp/`)

- `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/ui,@ptah-extension/dashboard,@ptah-extension/chat-ui,@ptah-extension/chat`
  (chat added because `session-stats-source.ts` changed).
  - First run: 2 failed. One was my missing space in the lower-bound chip text; the other a test that
    picked a placeholder row.
  - After the fixes: 5/5 tasks succeeded (`fe-livefix-related2.log`).
- Focused, under the verify lock:
  - shared `model-pools` + `limits-view`: 2 suites, 84 tests passed (`fe-livefix-shared.log`).
  - ui `plan-limit-card.component.spec`: 15 tests passed (`fe-livefix-ui.log`).
- `npm run verify -- -t lint,typecheck -p` (same 5): 10/10 succeeded (`fe-livefix-lint-tc.log`).
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview`: passed, 0/1 cache hit, so it really
  ran (`fe-livefix-templates.log`).
- Not run: an Electron visual re-check of V1–V4 at 1365 and 1024. The coordinator should re-run
  `live-after` checks 1c, 1i, 2a and 3d.

### Notes

- `modelPoolKeyForModel` is shared with the backend lane classifiers and gates. The change is more permissive
  only for whitespace and an own-provider prefix, and backend callers pass ids, so their results are unchanged.
- The backend still sends `modelScope: null` for main sessions. Resolving it there would let Analytics and the
  sidebar share one source; that is backend work, left out of scope.
- Out of scope and untouched: V5, D1–D4.
