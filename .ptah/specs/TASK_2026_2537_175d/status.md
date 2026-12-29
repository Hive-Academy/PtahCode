# Status: 2026-12-19

- The redesign is complete. Dials is the default view. The saved toggle selects Dials or Bars.
- Open panel with model families: 118 words before, 28 words after.
- Deviation 1: deletion of one text path loses data, because `limitsForScope` excludes model-scoped windows
  at a null scope. The view model removes the owner rows that a chart shows. The template has no filter.
- Deviation 2: a family name appears once in the chart block and once in the open panel.
- The neighbor cell stretch in the Dials view is fixed. An open panel has its own grid row.
- Independent reviews of 14743a358f and fc65a5e7bd: no blocking or serious finding.
- Polish pass: short names, one source label, a reset column label, aligned rings. Bars is pixel-equal in 56 captures.
- Focused tests: 372 of 372 pass in 18 suites.
- Follow-up: TASK_2026_2539_59dd.
