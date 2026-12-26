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
entries 17), driving the real dock width through `InspectorDockWidthStore.commit`
so the task section container is 449 px (4-across) and 290 px (2x2). A 1600 px
window is used because the dock width is capped by the window width.

Value-row tops in CSS px per cell (Decisions, Pending you, Questions, Entries):

- 449 px, Anubis - before `[733, 749, 733, 733]`; after `[749, 749, 749, 749]`.
- 290 px, Anubis - before `[767, 783, 828, 828]`; after `[783, 783, 828, 828]`.
  Row 1 is Decisions + Pending you; the 16 px offset is the wrapped label.
- The 16 px offset before / 0 px after repeats in Anubis Light, Ptah Glass and
  Ptah Glass Light.

The pending label is 32 px tall (two lines) in every capture while the other
three are 16 px, so the wrap is real. Cell widths are unchanged between the
before and after runs (96 px at 449, 113 px at 290), and the grid stays at 4
columns at 449 px and 2 columns at 290 px. Captures are in `./screenshots/`
(`before-*` / `after-*`, stats well and full card, both widths, four themes).
PNGs under `.ptah/specs/**` are git-ignored, so they are not committed.

