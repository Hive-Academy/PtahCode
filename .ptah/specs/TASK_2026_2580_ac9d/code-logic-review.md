# Code Logic Review — `TASK_2026_2580_ac9d`

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 6/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 0              |
| Serious issues      | 1              |
| Moderate issues     | 5              |
| Minor issues        | 2              |
| Failure modes found | 8              |

The core blank and restore cycle is sound, including nested titles and binding writes before the observer runs. The score is not higher because a tooltip can stick over iframe content and live titles lose their tooltip. It is not lower because no path I traced loses a title permanently.

Scope: the listed files, except `inspector-limits-dials.component.ts`. `theme-toggle.component.ts` was read around the changed paths (template tail, open, follow-up, close, placement), not the style block or the first tab markup. Jest: title-tooltip and tooltip directive specs 14/14 pass, theme-toggle spec 26/26 pass. Nothing was run in Electron. `ptah_get_diagnostics` was not run.

Short file name `service.ts` below means `libs/frontend/ui/src/lib/button/title-tooltip.service.ts`.

## Five logic questions

### 1. How does this fail silently?

The service can remove an `aria-label` that the application wrote (`service.ts:147-150`). `<svg:title>` tooltips are not handled, and nothing reports it (`service.ts:73`).

### 2. What user action produces unexpected behaviour?

Moving the pointer into an iframe with a `title`. Holding the pointer on a title that updates. A focus change anywhere while hovering.

### 3. What input data produces a wrong answer?

An icon control whose only text is `aria-hidden` gets no borrowed name (`service.ts:139`), so it is unnamed while hovered.

### 4. What happens when a dependency fails?

No external dependency. If the hovered element is removed, the shown tooltip stays until the pointer moves.

### 5. What is missing that the requirements never mentioned?

Iframe titles, SVG titles, and e2e code that reads `title` during a hover.

## Failure modes and findings

## Blocking issues

None found.

## Serious issues

### Tooltip sticks over iframe content, and the iframe loses its name

- File: `service.ts:73-84`, `service.ts:133-143`. Hosts: `libs/frontend/chat-ui/src/lib/organisms/display-panel/display-file-viewer.component.ts:115,117` and `.../artifacts/artifact-viewer.component.ts:177`.
- Trigger: the pointer enters a titled iframe (HTML or PDF preview, artifact).
- Symptom: `pointerover` fires on the iframe element and starts the 500 ms timer. Pointer events inside the frame do not reach the parent document, so no `pointerdown`, `wheel` or `pointerover` arrives. The tooltip appears near the entry edge, over the preview, and stays while the user reads, clicks or scrolls inside. The native tooltip does not do this. The iframe also has `title=""` and no `aria-label` for that time (`iframe` does not match `button, a, [role]`).
- Current handling: none. Confidence: high from the DOM event model, not reproduced in Electron.
- Fix: skip frames: `if (next instanceof HTMLIFrameElement) { this.release(); return; }` (or hold nothing for `iframe, frame`). Add a spec.

## Moderate issues

### A title that changes during the hover loses its tooltip

- File: `service.ts:119-124`.
- Trigger: a bound title changes while hovered or during the 500 ms delay (status text, cost or token metrics, relative time, for example `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane-composer.component.ts:238`).
- Symptom: `dismiss()` removes the open tooltip and cancels the pending timer. On a leaf element, or with a still pointer, no further `pointerover` follows, so it never returns. A title that changes faster than 500 ms never shows.
- Fix: do not dismiss on a change. Update `this.title`, blank again, set the new text on the open panel (keep the `ComponentRef`) and reposition. Dismiss only if the new text is empty. The pending timer already reads `this.title`.

### Any element blur silences the tooltip

- File: `service.ts:62`, `service.ts:102-105`.
- Trigger: `blur` is registered on `window` with `capture: true`, so it also receives every descendant's `blur`. A programmatic focus move (composer refocus, autofocus, removal of the focused node) while hovering closes the tooltip and sets `silenced`.
- Symptom: the tooltip vanishes or never appears until the pointer leaves and re-enters.
- Fix: `(e) => { if (e.target === this.document.defaultView) this.silence(); }`.

### Release can delete an application `aria-label`

- File: `service.ts:147-150`.
- Trigger: the element had no `aria-label` at hold, the service borrowed one, then a binding wrote its own `[attr.aria-label]` (a collapsed or busy state toggled by a click, the pattern at `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.ts:549`).
- Symptom: on leave, or on the next title write, the app's label is removed. Angular does not rewrite an unchanged binding, so it stays lost.
- Fix: store the borrowed string and remove the attribute only if it still equals that string.

### SVG `<title>` tooltips stay system popups

- File: `service.ts:73` matches only the `title` attribute.
- Hosts: `libs/frontend/ui/src/lib/charts/donut.component.ts:21`, `stacked-bar.component.ts:25`, `libs/frontend/declarative-dashboard/src/lib/components/dashboard-chart.component.ts:97-139`, `libs/frontend/dashboard/src/lib/components/usage-dashboard/stacked-bar-chart.component.html:192`.
- Symptom: on Wayland these still open at the window top-left, the reported defect.
- Fix: handle them, or record them as out of scope in `context.md`.

### The nav motion perf spec reads `title` while the pointer is on the element

- File: `apps/ptah-electron-e2e/src/specs/perf/nav-session-motion.perf.spec.ts:663` (also 232, 299).
- Scenario: Playwright clicks a tab, so the service has already set `title=""`. `t.closest('[role="tab"]')?.getAttribute('title') ?? ...` returns `''`, which `??` does not replace.
- Impact: click receipts are keyed empty or dropped, and the recorded `surface` is `''`.
- Fix: read `aria-label`, `textContent` or a `data-` attribute. Check other title reads made after a hover, such as `specs/chat/compaction-duplicate-session.spec.ts:48`.

## Minor issues

- `service.ts:134-143`: the borrowed name misses `input`, `select`, `summary` and non-role elements, and elements whose text is all `aria-hidden`. Their title-derived name or description is absent while hovered.
- `service.ts:92-95`, `169-172`: if the hovered element is removed or hidden without pointer movement (streaming, pushed view switch), a shown tooltip stays until the next pointer move, key, press or scroll of an ancestor.

## Theme menu

No path found that leaves the open panel hidden. `onBeforeToggle` hides then always schedules a follow-up. Every replacement follow-up (theme effect, `selectSurface`, `selectCategory`) runs the same clear. Cancellation happens only on close or destroy, and the next open schedules again. `place()` returning early does not skip the clear, and focus runs after it.

## Data flow

1. `pointerover` → `closest('[title]')`: OK for nesting and disabled buttons; SVG title and iframe gaps.
2. `hold` → blank and borrow name: partial name coverage.
3. Observer → app write kept: value OK, tooltip lost.
4. Timer → overlay with `pointer-events: none`: OK, takes no clicks; `popover` use is `manual`, so it does not light-dismiss the theme menu.
5. `release` → restore: title OK, app `aria-label` can be lost.
6. Destroy → listeners aborted, element restored: OK.

Importing the `ui` lib has no side effect; only the three window configs call the provider, so SSR hosts are unaffected. No production code that reads the `title` attribute back was found by search.

## Requirements fulfilment

| Requirement                    | Status   | Gap                             |
| ------------------------------ | -------- | ------------------------------- |
| Titles drawn in the page       | PARTIAL  | SVG titles; iframe misbehaves   |
| All three renderer windows     | COMPLETE |                                 |
| Theme menu first frame placed  | COMPLETE |                                 |
| `ptahTooltip` hosts not doubled | COMPLETE |                                 |

Implicit requirements not addressed: live title text, iframe accessible names.

## Edge cases

| Case                    | Handled | How                                  | Concern                |
| ----------------------- | ------- | ------------------------------------ | ---------------------- |
| Nested titles           | YES     | release then hold                    | none                   |
| Binding write           | YES     | observer and `takeRecords`           | tooltip dropped        |
| Leave window            | YES     | `relatedTarget === null`             | none                   |
| Press, drag, capture    | YES     | silence; restore on leave            | none found             |
| Modal dialog            | YES     | popover in top layer                 | by reading only        |
| Element removed         | NO      | only the timer checks `isConnected`  | tooltip stays          |
| Iframe                  | NO      |                                      | sticks                 |

The new shot spec (`command-center-overlays.shot.ts`) passes vacuously if no target or popup is recorded; assert a minimum count.

## Verdict

- Recommendation: REVISE
- Confidence: MEDIUM (no Electron run)
- Top risk: a tooltip stuck over iframe previews.
- What a robust implementation would add: iframe exclusion, in-place text update, a window-only blur check, value-checked `aria-label` removal, an SVG title decision, and specs for each.

## Round 2

Verdict: **NEEDS_REVISION** (REVISE). 0 blocking, 1 serious, 0 moderate, 1 minor open. Score 7/10: the product fixes hold, but two focused specs fail.

### Closed

| Round 1 finding | Result |
| --- | --- |
| Tooltip stuck over an iframe | Closed. `title-tooltip.service.ts:80-84` releases and does not hold. |
| Live title loses its tooltip | Closed in the product code (`:134-145`). Its spec fails, see below. |
| Element blur silences | Closed (`:109-112`). |
| App `aria-label` deleted | Closed (`:168-174`). |
| Shown tooltip stays after its element goes | Closed by reading (`:223-228`). jsdom has no `IntersectionObserver`, so no spec covers it. |
| SVG `<title>` | Accepted: recorded as not covered in the service comment. |
| Nav perf spec reads a blank title | Closed. The tab label text equals the title (`electron-shell.component.ts:272-331`). |
| Shot spec passes vacuously | Closed (`command-center-overlays.shot.ts:104`). |

### Serious: two focused specs fail

1. `libs/frontend/ui/src/lib/button/title-tooltip.service.spec.ts:94`, "updates an open tooltip when the title changes". Received `"2 files"`, expected `null`. The cause is test timing, not the service: after the second write the mutation record is queued, but jsdom does not deliver it within the three microtask turns of `observed()` (`:80-82`). In a temporary probe (since removed), a real timer wait made the test pass:
   `jest.useRealTimers(); await new Promise((r) => setTimeout(r, 20)); jest.useFakeTimers();`
2. `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts:1893-1898`, V4 "higher-specificity odd-cell reset". It expects `@container (max-width: 380px)` before the rule. The shadow removal deleted the only 380px query, and the rule is in the 319px query (`inspector-task-section.component.ts:1673-1680`). The old pattern matched across the two queries. Change the pattern to `319px`.

Jest results: title-tooltip plus tooltip directive 17/18, task section 77/78, `inspector-limits-lanes` 26/26.

### Minor, still open

- `title-tooltip.service.ts:155-161`: the borrowed name still misses `input`, `select`, `summary`, elements without a role, and controls whose text is all `aria-hidden`. They lose the title-derived name or description while hovered. Fix it or record it next to the other limits.

### New changes

- `inspector-limits-dials.component.ts` (CSS only): no logic defect found. Text size is now fixed at 13px while the ring still shrinks below 56px, so check `100%` in the narrowest rail in the visual check. No jsdom spec can show that.
- `.task-block-card` shadow: no behaviour change beyond the spec above. Focus on the card is now shown by the border colour and by each control's own focus style. The `--elev-block-shadow*` tokens in `apps/ptah-extension-webview/src/styles.css:262-282` have no remaining consumer found by search.

## Round 3: provider list

Verdict: **NEEDS_REVISION** (REVISE). 0 blocking, 2 serious, 1 moderate, 1 minor. Score 6/10: the list and the dedupe hold, but two kinds of Analytics reading are lost for unused accounts.

Scope: the uncommitted diff and commit `693cc0055c`. Focused Jest: 112/112 (view model, lanes, dials) and 21/21 (session stats source). The specs cover neither serious case. Both were found by reading; no probe or Electron run.

Paths below: `VM` = `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts`, `TILES` = `plan-limit-tiles.ts` in the same folder.

### Serious 1: model-scoped windows of an unused account are dropped, at-limit included

- Evidence: `VM:210` builds the account plan with `sessionModelScope: null`. `libs/shared/src/lib/utils/plan-limits/lane-state.ts:82` then keeps only unscoped windows for an unpooled provider. The Claude reader scopes `Weekly · Opus` and `Weekly · Sonnet` (`claude-plan-usage.reader.ts:125-140`).
- Scenario: the chat runs on Codex and the Claude account has Opus weekly at 100 percent. The sidebar Claude card shows only the 5-hour and weekly windows, with room and no at-limit state. Analytics shows the Opus window.
- Second effect: `hasReading` (`VM:321-329`) reads all `snapshot.windows`, so an account whose only reading is a scoped window gets a card with "Usage unknown".
- Fix: for an account card with no session and no run, render every window of the account (for example `mergePlans` over `null` and each window scope). Keep the session card scoped.

### Serious 2: credits and individual allowances do not count as a reading

- Evidence: `allowanceTiles` emits `kind: 'status'` with `plan-allowance:` ids (`TILES:191-216`). The row filter at `VM:228-235` keeps only `plan-status:` status tiles, so `hasReading` never sees them. It tests spend, limit-reached and non-window, non-status tiles only. Analytics counts `view.accounting.length > 0` (`provider-account-grouping.model.ts`; `plan-accounting.model.ts` `accountingViews`).
- Scenario: an unused account reports a credit balance or an individual allowance and no window percentage. Analytics lists it under its reading accounts; the sidebar omits it. It appears only after the session uses it.
- Fix: in `hasReading`, also test `snapshot.credits`, `snapshot.individualAllowance` and `snapshot.allowances`, and keep the `plan-allowance:` tiles in the row so the card shows the figure.

### Moderate: an expired or estimate-only limit hit counts as a reading

- Evidence: `VM:321-329` accepts any `evidence` tile. `TILES:457-475` builds them for expired and estimated marks too. Analytics requires `isActiveLimitEvidence` or an active estimate on a window.
- Scenario: an unused Grok account with an old limit hit in the ledger appears in the sidebar as n/a with "Limit hit · expired". The request says an unused provider with nothing to report must not show, and Analytics puts it under "without readings".
- Fix: count only `isActiveLimitEvidence(mark, now)`, or decide explicitly that estimates count.

### Minor: a chat with no id shows a main-provider account chosen by list order

- Evidence: `session-stats-source.ts:165-168` takes the first owner of the main provider, including a `configured: false` or stale one. The `limits` computed now runs without a session id.
- Scenario: two Claude accounts, the retired one listed first. A new chat shows the retired one as the session card; the current one is still listed below, so none is missed. A Grok main provider also shows the `local-cli` totals of another chat on that session card.
- This existed for a session with an unresolved id. Reach without an id is small, because the inspector needs the first message.

### Checked, no defect found

- Duplicates: the store dedupes by connection, including `antigravity` to `antigravity-cli` (`plan-limits.store.ts:83-118`). `codex-api` has its own owner key, and a shared key with two connections gets two distinct row ids.
- Several accounts of one lane group ("Multiple accounts"): each account with a reading now has its own card.
- Retired and ledger-only accounts (`configured: false`) are skipped by the loop.
- No leak into session warnings: `sessionLimitSummary` reads only `vm.indicator` and `laneTiles`.
- Removing `limits === null` without an id: `session-inspector.component.html:222` only shows the section earlier.
- `693cc0055c`: `grid-auto-flow: row dense` pairs the narrow cards in filtered order, so `alignsToFamily` matches the layout.
- Not listed by design: a `codex-api` account with no recorded spend, which Analytics lists with "no spend".

## Round 4

Verdict: **APPROVED**. 0 blocking, 0 serious, 1 moderate, 2 minor. Score 8/10: all four Round 3 findings are closed; what remains is wording and narrow cases.

Scope: the uncommitted diff of the view model and session stats source, with their specs. Focused Jest: 115/115 and 22/22. No probe or Electron run. `VM` as in Round 3.

### Round 3 findings

| Finding | Result |
| --- | --- |
| Scoped windows dropped | Closed. The account loop merges the plan of each window and evidence scope (`VM:212-216`). |
| Credits and allowances not a reading | Closed. `hasReading` (`VM:336`) reads them, and the row keeps the tiles when it has no window tile. |
| Expired limit hit counted | Closed. Only active evidence, active estimates and a running cooldown count. |
| Retired account chosen without an id | Closed for a first choice (`session-stats-source.ts:165-171`). |

### Moderate: a balance-only card also says "Limits not tracked"

- Evidence: for an account with status `available`, no window and only an allowance, `cardNotice` returns null (allowance tiles are not `plan-status:`), and `provider-limit-card-vm.ts` then sets the fallback "Limits not tracked" (`!hasSpendTile && windows.length === 0`). `reasonOf` in `inspector-limit-presentation.ts` shows the card notice first.
- Scenario: the card shows "40% remaining" of an individual allowance, and the line below reads "Codex: Limits not tracked". The session card already had this; the account loop and lane rows now reach it too.
- Fix: suppress the fallback when the row carries a `plan-allowance:` tile, as `hasSpendTile` does for spend. Add the assertion to the balance spec.

### Minor

- `hasReading` does not count `owner.activity` (lifetime or daily tokens), which `accountingViews` lists, so an activity-only account is on Analytics and not in the sidebar. The sidebar has no tile for activity, so this can be accepted; the doc comment "the rule of the Analytics page" should name the exception.
- `session-stats-source.ts:164` still returns a previous retired owner of the main provider before it looks for a configured one. It happens only if the view first showed it while no configured account was listed.

### Checked, no defect found

- Antigravity pools: the `null` scope already yields every pool; a legacy or evidence scope adds tiles with the same ids, which `mergePlans` deduplicates. No pool appears twice.
- Lane rows: `plan-allowance:` tiles pass only without a window tile, so rows with windows are unchanged. `repeatsSession` still compares tile ids.
- Card notices: allowance tiles add no notice line; a scoped active hit now reaches the account card only, not `vm.indicator`.
- Codex top-level `credits` and `individualAllowance` come from a bucket that is also in `allowances`, so a listed account has a tile to show.
- By design: beside plan windows, an unused account hides its allowance tiles, an exhausted allowance included.
