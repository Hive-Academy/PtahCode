Reviewed-Run: none (coordinator edit)

1. **`PtahListDetailComponent` host width and post-layout initial state — Fixed (no new defects)**
   - `libs/frontend/ui/src/lib/foundation/list-detail.component.ts:73-98`: `previousSinglePane` starts as `null` (`line 73`) instead of reading unlaid-out `clientWidth` in `constructor()`, so `onLayoutChange` (`line 76`) only moves focus on a real `false -> true` transition; `afterRenderEffect` reads `this.host.nativeElement.clientWidth` (`line 97`), matching `onCompactChange` (`line 84`) and `ResizeObserver` (`line 90`), and initializes `previousSinglePane ??= singlePane` (`line 98`) after layout.
   - `libs/frontend/ui/src/lib/foundation/list-detail.component.spec.ts:121-135,170-213`: verifies host `clientWidth` (`splitAt`) governs over the 2 px narrower inner `div` (`splitAt - 2`) and tests landscape compact focus transitions (`matchMedia` + `clientWidth: 844`).

2. **`ptah-field.css` compact target height — Fixed (no new defects)**
   - `libs/frontend/ui/src/lib/form-controls/ptah-field.css:122-126`: adds `.ptah-field:is([data-size='sm'], [data-appearance='stacked']:not([data-size='lg'])) .ptah-field__box:not(:has(textarea))` with `min-height: calc(44px + 2 * var(--ptah-border-width))` inside the `compact` `@media` block after the `sm` (`lines 81-83`) and `stacked` (`lines 111-117`) rules; its `(0, 4, 1)` specificity beats `(0, 3, 0)` while preserving textareas and `[data-appearance='stacked'][data-size='lg']`.

3. **`form-controls-look.spec.ts` non-vacuous assertions — Fixed (no new defects)**
   - `libs/frontend/ui/src/lib/form-controls/form-controls-look.spec.ts:35-55`: asserts `.ptah-select[data-size='${size}'] .ptah-select__trigger` for `'xs'` and `'md'` with `expect(sizeRule).toBeGreaterThan(-1)` (`lines 35-39`), and verifies the `ptah-field.css` `compact` rule selector, `min-height: calc(44px + 2 * var(--ptah-border-width))`, and source order after the `sm` and `stacked` box rules (`lines 42-55`).

Focused Jest (`list-detail.component.spec.ts`, `form-controls-look.spec.ts`): 2 suites, 21 tests passed (exit code 0).

Verdict: APPROVED
