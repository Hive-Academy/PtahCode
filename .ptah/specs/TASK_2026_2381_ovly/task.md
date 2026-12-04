---
id: TASK_2026_2381_ovly
status: in_progress
type: BUGFIX
title: Fix overlay backdrop mismatch and popover resize shift
created: '2026-12-02T09:56:37.000Z'
updated: '2026-12-02T09:56:37.000Z'
description: >-
  Align the non-glass modal and drawer backdrop (rgba(0,0,0,.32) no blur vs
  rgba(0,0,0,.6)+blur(2px)) under one shared rule, and stop the rich-select
  ("Reassign") popover from shifting 6-12 px about 250 ms after open by
  repositioning it on panel content resize. Findings 1 and 2 of the
  TASK_2026_2375_c649 visual review of PRs #1589/#1592.
relatesTo: [TASK_2026_2375_c649]
executor: claude
estimate: S
---
