# Status: 2026-12-19 (R8)

- The redesign is committed as 604aa7cf12. There is no push and no pull request.
- Open panel with model families: 118 words before, 28 words after.
- Deviation 1: deletion of one text path loses data, because `limitsForScope` excludes model-scoped windows
  at a null scope. The view model removes the owner rows that a chart shows. The template has no filter.
- Deviation 2: a family name appears once in the chart block and once in the open panel.
- Open point: in the Dials view, an open panel stretches the neighbor cell in the same grid row.
- An independent review is pending.
