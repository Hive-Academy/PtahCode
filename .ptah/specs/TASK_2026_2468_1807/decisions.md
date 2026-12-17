# Decisions — TASK_2026_2468_1807

| # | Decision | Evidence | Source |
|---|---|---|---|
| 1 | Fix in `buildStatsLimitViewModel` only: move the `represented.add` from the run-collection loop to the single-owner provider-row branch | the finding names stats-limit-view-model.ts:116; lane-tiles.ts only supplies the group label and needs no change | issue #1807 |
| 2 | A mixed group's owners stay unrepresented even when it is a one-owner group plus an unowned run ("Multiple accounts" card shows no account) | issue suggested fix: "Mark an owner as represented only when a card actually shows that owner" | issue #1807 |
| 3 | The session owner stays represented from the start | session plan tiles already show that owner's windows | stats-limit-view-model.ts:114 |
| 4 | Regression spec added to the existing `inspector owner supplement` block instead of a new file | the block already has the Ollama Cloud owner and the meter fixtures | stats-limit-view-model.spec.ts:1325-1482 |
