# TASK_2026_2413_6a32 — Context

P6 of program TASK_2026_2412_64ac (task sources phase 0). User-reported (2026-12-06) with a screenshot:
the Tasks Kanban board's six columns leave about a third of the board empty and card titles truncate.

Root cause (verified): `libs/frontend/tasks-ui/src/lib/components/board/task-column.component.ts:67`
expanded column `w-[242px] flex-shrink-0 ... min-[1100px]:w-[220px]`; rail `:43` `w-[58px]`. Asserted by
`task-column.component.spec.ts:229-230` and `:239`.

Requirement K1 (from the program's approved task-description.md, criteria 1–7): expanded columns share
the available width; a stated min width with horizontal scroll below it; cards fill the column; collapsed
rails stay 58 px; list view unchanged; specs updated; before/after Electron screenshots dark + light at
wide and narrow widths.

Flow: BUGFIX — implement → review (different family) → tests → visual-review → completion.
Must land before the program's design Gate 1.7 (card badge is designed on the fixed layout).

## Verification so far

- Implementer checks (logs in `.ptah/tmp/p6-*.log`, read by orchestrator): related tests 1/1 succeeded;
  lint+typecheck 2/2 succeeded; typecheck-templates (ptah-extension-webview) 1/1 succeeded.
- Visual review: launching Electron needs explicit user approval (memory electron-visual-check-approval).
  Before (light) = user's screenshot 2026-12-06. After screenshots pending user go-ahead.

## Executors

- implement: frontend-developer subagent. Subagent reason: route card chose codex, which is AT LIMIT
  (weekly, resets 2026-12-10 10:34 UTC); antigravity Gemini carries the program's design review.
- review: kimi lane (different family from claude implementer).
- visual-review: visual-reviewer subagent (Electron screenshots).
