Reviewed-Run: 7ba1a119-27be-4cce-baa4-476c0ecab1aa

# Code Logic Re-Review — Foundation Compact Fix Round

## Status of Prior Findings

1. **Machines Back button and detail focus at `844 x 390` — Fixed**
   - `libs/frontend/machines-ui/src/lib/components/machines-view/machine-overview.component.ts:145`: `class="hidden self-start max-[767px]:inline-flex compact:!inline-flex"` keeps "All machines" visible below 768 px and in `compact` (`compact:!inline-flex` overrides `hidden` at `844 x 390`), while hiding it at `>= 1024 px` and at `768–1023 px` with height `>= 500 px`.
   - `libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.ts:16,381-386`: checks `matchMedia(\`(max-width: 767px), ${LAYOUT_BREAKPOINT_QUERIES.compact}\`).matches`, so detail heading focus moves at `844 x 390` as well as `< 768 px`.

2. **Reviews Back button at `844 x 390` — Fixed**
   - `libs/frontend/review-runs-ui/src/lib/components/detail/review-run-header.component.ts:15`: `class="mb-2 min-[768px]:hidden compact:!inline-flex"` keeps "All runs" visible at `< 640 px`, `640–767 px`, and `844 x 390` (`compact:!inline-flex` overrides `min-[768px]:hidden`), while hiding it at `>= 1024 px` and at `768–1023 px` with height `>= 500 px`.

3. **`PtahListDetailComponent` landscape compact focus — Fixed with a new defect**
   - `libs/frontend/ui/src/lib/foundation/list-detail.component.ts:5,65-108`: adds `LIST_DETAIL_COMPACT_QUERY`, `isSinglePane(width)`, `compactQuery` `change` listener with `destroyRef.onDestroy` cleanup, and calls `isSinglePane` in `onLayoutChange` and `afterRenderEffect`.
   - **New defect (`libs/frontend/ui/src/lib/foundation/list-detail.component.ts:72,83,89,101`):** `previousSinglePane` is initialized in `constructor()` via `this.isSinglePane(this.host.nativeElement.clientWidth)` before layout (`clientWidth === 0`), so it starts as `true` even on wide non-compact viewports. If `ResizeObserver` is absent or `compactQuery` fires `change` before the initial `ResizeObserver` callback, `!previousSinglePane && singlePane` (`line 75`) stays `false` and does not focus `#backButton`. In addition, `onLayoutChange` (`lines 72,83,89`) passes the host width (`host.nativeElement.clientWidth` / `entry.contentRect.width`) to `isSinglePane`, whereas `afterRenderEffect` (`line 101`) passes `list.parentElement?.clientWidth ?? 0` (the inner `div.surface-1` wrapper, which carries a `1px` border at `apps/ptah-extension-webview/src/styles.css:498-502` and is 2 px narrower than the host). At an exact split width (`768 px` or `960 px`), `onLayoutChange` evaluates `isSinglePane(768)` as `false` while `afterRenderEffect` evaluates `isSinglePane(766)` as `true` and moves focus to a hidden `#backButton`.
   - **Fix:** Initialize `previousSinglePane` after first layout (or from `isSinglePane(this.host.nativeElement.clientWidth || Number.POSITIVE_INFINITY)` / an initial `afterRenderEffect` check) and pass the host container width (`this.host.nativeElement.clientWidth`) consistently in `afterRenderEffect` (`line 101`).

4. **Fixed-size parents and tight icon overlays — Fixed**
   - `libs/frontend/chat/src/lib/components/file-suggestions/file-tag.component.ts:24`: `compact:!h-auto compact:!min-h-11` lets the badge expand vertically around the 44 px remove button in `compact`.
   - `libs/frontend/git-ui/src/lib/spot-editor/spot-editor.component.ts:124`: `compact:h-auto compact:min-h-11 compact:flex-wrap compact:py-1` lets the header grow and wrap.
   - `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-callout.component.ts:68,97`: `compact:h-auto compact:min-h-20` lets question and error callouts expand vertically in `compact`.
   - `libs/frontend/chat/src/lib/components/molecules/attachment-tray/attachment-tray.component.ts:23-51`: places the thumbnail, `Can't send` badge, and filename bar inside `<div class="relative">` while moving the remove button `<span>` out with `compact:static` and `compact:!opacity-100` under `compact:flex compact:flex-col compact:items-end compact:gap-1`. Outside `compact`, the inner `<div class="relative">` keeps the outer `div.relative.group` sized to the `w-16 h-16` thumbnail so `absolute -top-1.5 -right-1.5` stays in the same corner.
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-focus-header.component.ts:31,46`: `compact:!size-11` and `compact:top-11` enlarge the trigger to 44 px and move the menu below it.
   - `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.ts:86`: `compact:flex-wrap` lets crowded controls wrap on narrow screens.

5. **`ptahInput`, `ptahSelect`, and `<ptah-select>` 44 px compact targets — Fixed with a new defect**
   - `apps/ptah-extension-webview/src/styles.css:4455-4463`: removes the `pointer: coarse`-gated `min-height: 44px !important` `[data-ptah-control]` rule, retaining only the iOS `font-size: 16px !important` rule.
   - `libs/frontend/ui/src/lib/form-controls/ptah-form-controls.css:57-62`: adds `min-height: 44px` in the `compact` query at `(1, 3, 0)` after the `.input-xs`/`.select-xs`/`.input-md`/`.select-md` rules (`lines 41-53`, `(1, 3, 0)`), which works for standalone `input[ptahInput]` and `select[ptahSelect]`.
   - `libs/frontend/ui/src/lib/form-controls/rich-select/ptah-select.css:98-102`: adds `.ptah-select :is(.ptah-select__trigger, #ptah-control) { min-height: 44px; }` at `(1, 1, 0)`, beating `.ptah-select[data-size='xs'|'md'] .ptah-select__trigger` (`lines 76,92`, `(0, 3, 0)`), `.ptah-select[data-size]:where(...) .ptah-select__trigger` (`line 433`, `(0, 3, 0)`), and `ptah-field.css:248` (`(1, 1, 0)` via later import at `styles.css:22` after `styles.css:21`).
   - **New defect (`libs/frontend/ui/src/lib/form-controls/ptah-form-controls.css:58-60`; `libs/frontend/ui/src/lib/form-controls/ptah-field.css:81-83,111-113,247-253`; `apps/ptah-extension-webview/src/styles.css:18,21`):** `ptah-field.css` is imported after `ptah-form-controls.css` and resets field-wrapped controls at `ptah-field.css:247-253` (`:is(.ptah-field__body, #ptah-field) :is(input, textarea, select):is(.input, .textarea, .select, #ptah-control)`) with specificity `(2, 0, 1)` setting `height: auto; min-height: 0;`. That beats `ptah-form-controls.css:58-60` `(1, 3, 0)`. Because `.ptah-field__box` stays `min-height: var(--ptah-field-h-sm)` (`40 px`, `ptah-field.css:82`, `ptah-tokens.css:197`) for `size="sm"` and `min-height: var(--ptah-control-h-md)` (`40 px`, `ptah-field.css:112`, `ptah-tokens.css:34`) for `appearance="stacked"`, every `ptahInput` and `ptahSelect` inside `<ptah-field size="sm">` or `<ptah-field appearance="stacked">` (e.g. `providers-settings.component.ts:418-424`, `timeline-filters.component.ts:152-171`, `review-repositories-editor.component.ts:84-93`, `review-settings-drawer.component.html:97-105`) stays **40 px** tall in `compact` instead of 44 px.
   - **Fix:** Also enforce `min-height: 44px` on `.ptah-field__box` (excluding textareas, e.g. `.ptah-field:not(:has(.ptah-field__body textarea)) .ptah-field__box`) under the `compact` media query in `libs/frontend/ui/src/lib/form-controls/ptah-field.css`, or raise the compact rule specificity above `(2, 0, 1)` so wrapped `input[ptahInput]` / `select[ptahSelect]` expand the box to 44 px.

6. **Test coverage — Fixed with a new defect**
   - `button-css.spec.ts:12-57`, `list-detail.component.spec.ts:161-214`, `inbox-layout.component.spec.ts:45-53`, `machines-view.component.spec.ts:460-462`, `review-runs-page.component.spec.ts:60-64`, and `form-controls-look.spec.ts:9-36` add compact query parity, landscape focus, Back-button class, and CSS AST checks.
   - **New defect (`libs/frontend/ui/src/lib/form-controls/form-controls-look.spec.ts:34`):** `expect(select.indexOf(\`@media ${compactQuery}\`)).toBeGreaterThan(select.indexOf('.ptah-select--xs'));` searches for `.ptah-select--xs`, which does not exist in `ptah-select.css` (the rule at `ptah-select.css:76` uses `.ptah-select[data-size='xs']`), so `indexOf` returns `-1` and the order assertion passes vacuously.
   - **Fix:** Assert `select.indexOf(\`@media ${compactQuery}\`)` against `.ptah-select[data-size='xs']` and `.ptah-select[data-size='md']`, and add a spec checking that `ptah-field` compact height does not drop wrapped `ptahInput`/`ptahSelect` below 44 px.

---

## Targeted Fix-Area Checks

- **Shared single-pane condition and focus in `list-detail.component.ts`:** `compactQuery` listener cleanup (`lines 84-85`) uses a shared `onCompactChange` reference with `destroyRef.onDestroy`; host-vs-inner-parent width and unlaid-out `constructor()` initial state are new defects covered under Finding 3 above.
- **Attachment tray and file tag restructure in `compact`:** Verified no overlap, clipping, or unintended desktop layout shift in `attachment-tray.component.ts:23-51` and `file-tag.component.ts:24`.
- **Back buttons across viewports:**
  - `640–767 px` (normal height): Machines Back (`max-[767px]:inline-flex`) and Reviews Back (`.btn`, `min-[768px]:hidden` inactive) are visible.
  - `844 x 390` (`compact`): Both Back buttons are visible via `compact:!inline-flex`.
  - `>= 1024 px` (any height): Neither `max-[767px]:`, `compact:`, nor `min-[768px]:hidden` negation matches; both Back buttons are `hidden` (`display: none`).
- **Specificity of 44 px input/select/rich-select rules:** Standalone `ptahInput`/`ptahSelect` (`(1, 3, 0)`) and `<ptah-select>` (`(1, 1, 0)`) beat their size rules; `ptahInput`/`ptahSelect` inside `<ptah-field size="sm">` / `<ptah-field appearance="stacked">` fail due to `ptah-field.css:247-253` `(2, 0, 1)` (Finding 5).
- **Changes at `>= 640 px` outside `compact`:** All CSS and template additions in `libs/` are scoped to `compact:` or the exact `LAYOUT_BREAKPOINT_QUERIES.compact` `@media` query, except `list-detail.component.ts:72,101` (covered in Finding 3).

---

## Checks Run

- `node scripts/verify.mjs --exec --task f-review -- npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/button/button-css.spec.ts libs/frontend/ui/src/lib/form-controls/form-controls-look.spec.ts libs/frontend/ui/src/lib/foundation/list-detail.component.spec.ts libs/frontend/ui/src/lib/surfaces/inbox-layout.component.spec.ts` — **4 suites, 36 tests passed** (exit code 0).
- `node scripts/verify.mjs --exec --task f-review -- bash -c "npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.spec.ts && npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.spec.ts && npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/molecules/attachment-tray/attachment-tray.component.spec.ts"` — **machines-ui 1 suite / 30 passed, review-runs-ui 1 suite / 9 passed, chat 1 suite / 3 passed** (exit code 0).

Verdict: REVISE