VERDICT: APPROVED

# Code review: Kanban task card redesign (uncommitted, fix/kanban-column-width)

Score: 7.5/10. There are no blocking or serious defects. The findings below are moderate and minor.

Evidence: I read the full diff and the new `task-card-stats.component.ts`. I also read `ring.component.ts`, `chart-geometry.ts`, `format-relative.ts` and `time-input.ts` in `libs/frontend/ui`. I ran the task-card and task-column specs: 113 of 113 pass. `eslint` reports 0 errors and 1 warning, `max-lines` on `task-card.component.ts`. I did not run a template typecheck (`typecheck-templates`) or a visual check.

## 1. Regressions in the existing card contracts

I found none. The raised-sibling rule is a descendant selector on the content container (`task-card.component.ts:214`: `[&_button]:relative [&_button]:z-10` and the like). It still reaches the rollup button after that button moved into the child component, because the selector crosses host elements.

- Checkbox with Shift/Ctrl: the checkbox block and `onCheckboxClick` are untouched in the diff.
- Title `::after` overlay: unchanged on the title button, apart from `text-[13px]` and `line-clamp-3`.
- Roving tabindex: the rollup control keeps it through `[tabIndex]="rovingTabIndex()"` (`task-card.component.ts:571`, `task-card-stats.component.ts:49`).
- Bulk outcome badge, pending spinner, status menu, Start/Isolate, PR link and parent crumb: markup is unchanged. Only font sizes moved from 10px to 11px.
- Rollup `filterChildren` is re-emitted with `task().id` (`task-card.component.ts:573`). `rollupActionTitle` is reused, so the accessible name is preserved.

## 2. Stats correctness

- Ring (`task-card-stats.component.ts:54-62`): `percentOf` returns 0 when `max <= 0` or a value is non-finite. The arc is clamped with `Math.min(100, ...)` (`ring.component.ts:162-163`). Division by zero and `done > total` are therefore safe, and the ring is `bare` and `aria-hidden`.
- Todo bar (`task-card.component.ts:1008`): `todoProgress` skips sessions with `total <= 0`, so there is no division by zero. `done > total` clamps to 100. A negative `done` would give a negative `percent` and an invalid `style.width`. This is unlikely, because the data comes from a counter.
- Hidden when empty: `hasTaskCardStats` checks the rollup, the two arrays and a parseable `updated`. The specs cover a null `updated` and `'not a date'` (spec lines 243, 920, 925).
- Updated age: a null or empty string gives no cell. An unparseable string gives `formatRelative` = `''`, so no cell. A future date renders "in 5m". A date-only string is parsed as UTC. All of these are acceptable.

## 3. Accessibility

- Rollup ring: it is decorative. The button carries an `sr-only` full sentence and the visible `done / total`.
- Todo bar and estimate ticks: both are `aria-hidden`, and the same data is in words (the `3/5` line and the estimate letter with its title).
- Type badge: it has a glyph plus a word, so the shared tone is not the only cue. The status pill has a dot plus a word.
- Executor initial: it is `aria-hidden`, and the full name is in the text.

## 4. Angular practice

- The stats component is OnPush with signal inputs and a signal output.
- There are no timers. `Date.now()` is read inside a `computed`, so it is evaluated only when the inputs change, as the doc comment states.
- `estimateTicks` and `executorInitial` are computed signals. The template calls no methods.

## Findings

| # | Severity | Location | Finding |
|---|----------|----------|---------|
| 1 | Moderate | `task-card-stats.component.ts:76-77`, `:161-162`, `:181` | The `[title]` tooltips for dependency ids, related ids and the absolute updated time sit on non-focusable spans under the title's `::after` overlay. Mouse users cannot reach them and assistive technology never sees them. The ids are the only place the dependency list appears, and the visible text is only a count. The old badge had the same flaw, so this is not a regression, but the strip is a chance to fix it. Put the ids in an `sr-only` span, or render the absolute time in a `title` on the `<time>` element, raised with `relative z-10`. |
| 2 | Moderate | `task-card.component.ts` | The file grew from 1278 to 1374 lines. `max-lines` already warned (700 limit) and still warns. Moving the type, estimate and executor badge markup and their computeds into a small `task-card-meta` component, as was done for the stats, would stop the growth. |
| 3 | Minor | `task-card-stats.component.ts:218-223`, `:225` | The age is stale until the inputs change. "just now" can stay on screen for hours on an open board. The trade-off is documented and acceptable. Say so in the UI, or refresh on board reload. |
| 4 | Minor | `task-card.component.ts:1087-1089` | `executorInitial` uses `.charAt(0)`. An executor name that starts with an emoji or a non-BMP character gives half a surrogate pair. A whitespace-only executor renders an empty disc. Use `Array.from(name.trim())[0] ?? ''`. |
| 5 | Minor | `task-card.component.ts:1008` | `percent` is not clamped below at 0. Use `Math.max(0, Math.min(100, ...))`. |
| 6 | Minor | `task-card.component.ts:251-267` | The status pill repeats what the column header already says. This is a design choice, not a bug. It costs header width, and `min-w-0` with `truncate` mitigates that. |
| 7 | Minor | `task-card-stats.component.ts:50`, `:66` | The rollup button has both `[title]` and an `sr-only` copy of the same sentence. Some screen readers announce both. This is inherited from the previous markup. |
| 8 | Minor | `task-card-stats.component.ts:235-248` | `hasTaskCardStats` calls `formatRelative` a second time, so the parse runs twice per update. This is negligible, but a shared helper would keep the two checks in sync. |
| 9 | Info | | I did not run the template typecheck (`npm run verify -- -t typecheck-templates -p ptah-extension-webview`). CI covers it. |

## Verdict reasoning

The existing contracts are preserved. The stats are safe for zero, over-total and missing data, and they are hidden when empty. The charts have text equivalents and colour is never the only cue. There are no timers and no per-change-detection work. The remaining items are small hardening and size concerns.
