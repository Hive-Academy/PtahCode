# Task carrier hardening — phase table

| Phase | Task ID | Pull request | State |
|---|---|---|---|
| P1 PR gate + guidance + pre-commit | TASK_2026_2513_69a0 | #1911 | done (merged) |
| P2 audit/repair + backfill of the 111 folders (incl. TASK_2026_2498_tok) | TASK_2026_2523_d983 | #1922 | done (merged) |
| P3 writer as only publisher + session_start/setState require a valid task | TASK_2026_2525_6e8d | #1925 | in_review |
| P4 close-out repair offer | TASK_2026_2532_d5b3 | pending | in_review |
| P5 host auto-clear of terminal child sessions after result delivery | TASK_2026_2526_e366 | #1923 | done (merged) |
| P6 close child sessions at task close-out | TASK_2026_2529_f5c5 | #1930 | done (merged) |

## Source

Research report: `.ptah/tmp/task-md-hardening/research-report.md` (census on main: 496 valid, 111 failing — 60 no task.md, 11 no frontmatter, 1 invalid status, 39 dangling links).
