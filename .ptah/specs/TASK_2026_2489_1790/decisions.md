# Decisions - TASK_2026_2489_1790

## D1: align the value rows (option 2), not a fixed two-line label box (option 1)

The issue offers two approaches:

1. Give every `.task-stat` label a consistent two-line box so a one-line label reserves the
   same height as a wrapping one.
2. Align the values to a shared baseline, independent of label height.

Choice: option 2.

Reason: option 1 hard-codes two lines. A third line (localization, a longer label) breaks it
again, and the label text is user-visible copy that will change. Option 2 keeps working for
any label height. In this card every value is a single line of the same `text-sm` type, so
aligning the value row to the bottom of the cell is equivalent to sharing a baseline, and it
is the same rule at every width (no second rule in the 380px container query).

## D2: implementation

`.task-stat` becomes a one-item grid, so `ptah-stat` stretches to the cell's full height
(grid items stretch by default). The `ptah-stat` host becomes a flex column, the inner stat
`div` grows, and the value row gets `margin-top: auto`:

```css
.task-stat {
  display: grid;
  ...
}
.task-stat ::ng-deep > ptah-stat {
  display: flex;
  flex-direction: column;
}
.task-stat ::ng-deep > ptah-stat > div { flex: 1 1 auto; }
.task-stat ::ng-deep > ptah-stat > div > span:last-of-type { margin-top: auto; }
```

No template change: the DOM, ARIA attributes, test ids and text stay byte-identical. The
labels stay top-aligned; only the value rows move to a common bottom edge.

Why `span:last-of-type`: in this card the value row is the last span of the stat's inner
`div` in every state (loaded, loading skeleton, error). It is a style hook only, not a
contract on the stat's internals (the stat docs already say its inner markup is not a
stable contract).

## D3: no spec change

The existing spec covers DOM, ARIA and value rendering; jsdom computes no layout, so a
behavioural baseline test is not possible there. The repo's style-text assertions pin
specificity regressions, and this change has no specificity conflict to pin. The existing
style assertions (container query, odd-cell reset) stay untouched and pass.

## D4: visual evidence (Electron design-preview capture)

The mandatory visual check ran in Electron through a task-only design-preview
scenario (`apps/ptah-electron-e2e/src/design-preview/task-card-metrics.shot.ts`)
against a mocked TASK card (digest decisions 12 / pending 2 / questions 3 /
entries 17), driving the real dock width so the task section container is
exactly 449 px (4-across) and 289 px (2x2; the dock's 300 px minimum width
leaves 289 px of container, 1 px under the issue's 290).

Measured value-row tops in CSS px (`getBoundingClientRect().top`):

- Before (main's CSS): 449 px, dark `[749, 765, 749, 749]`; 289 px, dark
  `[603, 619, 664, 664]` - "Pending you" sits 16 px lower than its row.
- After (this fix): 449 px, dark `[765, 765, 765, 765]`; 289 px, dark
  `[619, 619, 664, 664]` - every row shares one baseline.

Both themes gave the same result (light: before 449 `[569, 585, 569, 569]`,
after 449 `[585, 585, 585, 585]`). Captures are in `./screenshots/`
(`before-*` / `after-*` for the stats well and the whole card, both widths,
both themes). PNGs under `.ptah/specs/**` are git-ignored, so they are not
committed. The container keeps `grid-template-columns` at 4 columns at 449 px
and 2 at 289 px in every capture, and the cell widths are unchanged
(`.task-stats` is 404 CSS px at 449 and 244 CSS px at 289 before and after).

