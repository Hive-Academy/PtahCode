# Context: account rows in the open plan limits panel

Source: a Minor finding of the automated review of PR #1941 (head `49192b0e80`). The finding was not published.
It is confirmed in the source.

- File: `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-details.component.ts`, line 54.
- Data: `stats-limit-view-model.ts`, the `ownerDetails` rows (`full`, `reset`, `source`).
- Problem: with more than one account, a row shows `reset.short` and the first source chip only. The complete text
  (`row.full`) is in an `sr-only` element, so a sighted user cannot read it.

## Plan

1. Start after PR #1941 merges. Update this branch from `main` first.
2. Show `row.full` in a tooltip on hover and on keyboard focus. Keep the accessible text.
3. Do not change the look of the Bars view.
4. Add a test: two accounts, a window with a short reset, and more than one source.
