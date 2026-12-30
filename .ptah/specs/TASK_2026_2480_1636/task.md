---
id: TASK_2026_2480_1636
status: in_review
type: BUGFIX
title: setup-wizard follow-up on PR #1624 moderate review findings (M1-M3)
---

## Summary

Fix the three moderate findings of the code-logic review of PR #1624
(GitHub issue #1636) in the onboarding skill-review surface:

- M1: the rail focus fallback must consider every `[data-selected-toggle]`,
  not only the first one.
- M2: hidden retained selection keys must not be persisted while the UI
  shows "0 selected" (load error or empty pool).
- M3: retained keys absent from the current pool must not be previewed.

## Acceptance criteria

- M1: with several toggles whose first match is unusable, focus lands on the
  first usable toggle.
- M2: after a load error or with an empty pool, continuing persists an empty
  selection.
- M3: retained keys not in the pool are not previewed (the selection is
  intersected with the pool).
- No DOM node, aria attribute, data-testid, role, id or user-visible text
  changes.
