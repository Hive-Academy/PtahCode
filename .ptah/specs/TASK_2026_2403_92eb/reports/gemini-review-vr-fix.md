# Code Review: VR-01..VR-13 & CE-01 Fixes (PR #1699)

- **Reviewer:** Antigravity (Gemini 4 Neon)
- **Scope:** Uncommitted diff against `HEAD` (`8f0b37f285`) in `libs/frontend/command-center`, `libs/frontend/chat` (`agent-origin-banner`), and `libs/frontend/ui` (`inline-confirm`)
- **Reference:** `.ptah/specs/TASK_2026_2403_92eb/visual-review-v2.md`, `.ptah/specs/TASK_2026_2403_92eb/reports/vr-fix-1.md`
- **Verdict:** **APPROVE**
- **Score:** **9 / 10**

## Summary

All 13 visual-review findings (`VR-01`..`VR-13`) and the Angular dev-mode warning (`CE-01`, `NG0956`) are properly addressed by the uncommitted diff. Signal/OnPush patterns, accessibility semantics (focus management, live regions, ARIA attributes), and `@for` track key stability/uniqueness are sound, and the shared `ptah-inline-confirm` change is backward-compatible (`buttonSize` defaults to `'xs'`).

No blocking or serious issues were found. Four minor hardening observations are listed below, along with two visual items (`VR-07`, `VR-13`) that remain pending an Electron rendered re-check once built.

## Verification Run (Focused)

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath` on `command-live-panel.component.spec.ts`, `command-node-stats.component.spec.ts`, `command-draft-composer.component.spec.ts`, and `command-dock.component.spec.ts`: **PASS** (4 suites, 61 tests, 0 failures).
- `ptah_get_diagnostics` on the 12 changed source `.ts` files timed out at 45s (background TS project warm-up); not re-run.

## Per-Item Review Table

| ID | Review Severity | Verdict | Notes |
|---|---|---|---|
| VR-01 | Serious (blocking look) | **Fixed** | Removed static `flex`; bound `[class.flex]="open()"`, `[class.hidden]="!open()"`, and `[hidden]="!open()"`. Collapsed composer is `display: none` (zero height, textarea out of tab order). Spec verifies class toggles and `getComputedStyle(zone).display` across closed → open → closed. |
| VR-02 | Serious | **Fixed** (minor F-01) | Tabs now use `min-w-max flex-1 gap-1` and `whitespace-nowrap` (replacing `min-w-0` + `truncate`), plus `@container (max-width: 300px)` to hide icons. Solves `Work 6` truncation at 360px cleanly; see F-01 for a 344px multi-badge edge case. |
| VR-03 | Serious | **Fixed** (minor F-03) | Passes `[value]="display(row)"` and tracks by `row.label` (verified unique across all row builders). Verified in `description-list.component.ts:211-227` that bound `value` bypasses the `afterEveryRender` slot probe synchronously, while projected `<span class="sr-only"> estimated</span>` stays in `#valueSlot`. Spec tests 2 full rounds across 5 node VMs with single-pass `detectChanges()`. |
| VR-04 | Moderate | **Fixed** | Added `laneHasOutput(agent)` matching `agent-card.component.ts:123-128` (with `.trim() !== ''` on stdout/stderr) and `laneEmptyBody` computed signal rendering compact empty `ptah-state-panel` for live vs ended statuses. Spec covers running, failed, completed, and non-empty lanes. |
| VR-05 | Moderate | **Fixed** | Removed `stageCaption` and unused `CommandCaption` import; dock caption now binds `page.store.caption()` directly. Spec verifies hovered/selected nodes render no caption strip while spoken captions do. *(Doc note: `vr-fix-1.md` states "no second live region", whereas `command-caption-strip.component.ts:132-140` intentionally keeps its `sr-only` `role="status"` `caption-announcer` for spoken/heard sentences; this is correct for a11y since the visual strip is `aria-hidden="true"`.)* |
| VR-06 | Moderate | **Fixed** | `.voice-output` uses `flex-nowrap`, `.dock-main` third track is `minmax(min-content, 1fr)`, `.dock-side` has `min-width: min-content` (reset to `0` under `@container command-dock (max-width: 560px)`). At 855px both side tracks have ~329.5px (> ~220px for Pause/Skip/Mute), preserving orb centering and single-row controls. |
| VR-07 | Moderate | **Fixed** (needs visual check) | Symmetric `.dock-side { padding-block: 36px }` (reset to `0` at `<= 560px`). Geometry verified: corner icon group ends at `y = 44px` (`top: 12px` + `32px`), while `.dock-side` content starts at `y >= 48px` (`12px` dock padding + `36px` block padding), giving 4px clearance without inflating idle dock height (`72px < 128px`). |
| VR-08 | Moderate | **Fixed** | Alert action changed from `variant="ghost"` to `variant="outline" size="sm"` with `data-testid="dock-alert-action"`. Pragmatic improvement over `ghost`/`link` (which lacked button affordance) and matches sibling 32px controls. Spec checks `btn-outline` and click emission. |
| VR-09 | Minor | **Fixed** | Completed hero detail now returns `ago ? "Finished " + ago : "Finished"` instead of repeating `Ran <elapsed>`. Unused `nodeElapsed` import removed; spec updated to expect `'Finished 2m ago'`. |
| VR-10 | Minor | **Fixed** | Added `buttonSize = input<'xs' | 'sm'>('xs')` to `PtahInlineConfirmComponent` and passed `buttonSize="sm"` in `CommandSessionControlsComponent`. Both specs verify default `btn-xs` and `btn-sm` sizing. |
| VR-11 | Minor | **Fixed** | `laneStatsRows` now includes `{ label: 'Cost', value: formatCost(cost) }` when `usable(cost)` is true, matching `headerMetrics`. Spec tests valid cost (`0.42`) and `NaN` exclusion. |
| VR-12 | Minor | **Fixed** (minor F-04) | Origin banner row uses `min-h-6 flex-wrap gap-x-1` instead of `h-6 gap-1`, allowing `"Open parent"` + toggle to wrap onto a second line in the narrow rail without clipping `"Started by Command Center"`. Spec checks classes. |
| VR-13 | Minor | **Fixed** (minor F-02, needs visual check) | Focus-visible rule on `.draft-input` overrides `ptah-form-controls.css:139` under glass theme (`(1, 6, 0)` with Angular emulated encapsulation attribute vs `(1, 5, 0)` in `ptah-form-controls.css`). See F-02 for token consistency, encapsulation fragility, and missing test. |
| CE-01 | Minor (dev-mode) | **Fixed** | Replaced `@for (id of [tabId]; track id)` and `@for (id of [binding().nodeId]; track id)` with `retainedKeys()` / `nodeKeys()` returning `{ id }[]` tracked by `track key.id`. Avoids identity tracking (eliminating `NG0956`), keeps track keys unique/stable (no spurious remounts on same-node updates), and remounts cleanly on node change. Spec verifies actual instance remount and absence of `NG0956` in `console.warn`. |

## Findings

### F-01 (minor) — Rail tabs `@container (max-width: 300px)` threshold may clip at 344px with 3 badges
- **Location:** `libs/frontend/command-center/src/lib/components/command-rail-tabs.component.ts:70-73`
- **Detail:** `.rail-tabs` has `padding-inline: 12px; overflow: hidden;` (`command-center-page.component.css:14`), so at the 344px minimum rail width the host's container inline-size is `320px` (above `300px`, so icons stay visible). With a single badge (`Work 6`) the four `min-w-max` tabs sum to ~268px and fit comfortably, but if all three badgeable tabs (`Live`, `Work`, `Display`) carry badges simultaneously—especially two-digit counts—their combined `min-w-max` width (~312–328px) can exceed `320px` and clip `Display` without triggering the container query.
- **Concrete fix:** Raise the container query threshold from `300px` to `336px` (or `340px`) so icons drop whenever the rail approaches its 344px floor, or narrow the tab padding/gap at `<= 336px`.

### F-02 (minor) — VR-13 focus-visible override depends on emulated encapsulation, hardcodes colors/widths, and lacks a spec
- **Location:** `libs/frontend/command-center/src/lib/components/command-draft-composer.component.ts:70-74`
- **Detail:** `ptah-form-controls.css:139` (`:root[data-glass='on'] :is(...)[data-ptah-control]:is(:focus-visible, ...):is(..., #ptah-control)`) has specificity `(1, 5, 0)` (note `vr-fix-1.md` counted `(1, 4, 0)`, omitting `:root`). The new rule `.draft-input.draft-input.draft-input[data-ptah-control]:focus-visible:is(.textarea, #ptah-control)` is `(1, 5, 0)` on its own and beats `(1, 5, 0)` only because `ViewEncapsulation.Emulated` appends `[_ngcontent-*]` (`(1, 6, 0)`). It also hardcodes `2px` / `oklch(var(--bc))` instead of `--ptah-focus-ring-*` CSS variables and has no spec assertion.
- **Concrete fix:** Add one more `.draft-input` (for `(1, 6, 0)` even without emulated scoping), use `outline: var(--ptah-focus-ring-width, 2px) solid var(--ptah-focus-ring-color, oklch(var(--bc))); outline-offset: var(--ptah-focus-ring-offset, 2px);`, and add a focused test in `command-draft-composer.component.spec.ts` verifying the focus-visible rule is present on the component styles.

### F-03 (minor) — Node stats rows dropped `[title]` tooltip when switching to `[value]`
- **Location:** `libs/frontend/command-center/src/lib/components/command-node-stats.component.ts:77-86`
- **Detail:** Moving `display(row)` from the projected `<span>` to `[value]="display(row)"` removed `[title]="display(row)"` and `truncate` (`ptahDescriptionItem` compact density uses `break-words`). Short numeric figures are unaffected and `break-words` prevents horizontal overflow on long `Last tool` values, so this is non-breaking, but long tool names no longer expose a hover tooltip.
- **Concrete fix:** If hover tooltips on long values (such as MCP tool names in `Last tool`) are wanted, bind `[attr.title]="display(row)"` on the `div[ptahDescriptionItem]` element (or keep wrapping as-is if intentional).

### F-04 (minor) — Origin banner wrapped lines have zero vertical gap
- **Location:** `libs/frontend/chat/src/lib/components/molecules/agent-origin-banner/agent-origin-banner.component.ts:44`
- **Detail:** Changing `gap-1` to `gap-x-1` removes vertical spacing between wrapped rows (`gap-y: 0`), and `<span class="flex-1"></span>` (`flex-basis: 0%`) stays on line 1, leaving wrapped buttons left-aligned on line 2. Readable and functional, though tight if text and buttons touch vertically when wrapped.
- **Concrete fix:** Add `gap-y-0.5 py-0.5` on `[data-test="agent-origin-row"]` if the wrapped state looks tight during the Electron visual re-check.
