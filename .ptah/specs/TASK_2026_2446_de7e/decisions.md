# Decisions

| # | Decision | Evidence | Source |
| - | -------- | -------- | ------ |
| D1 | Type BUGFIX, depth Partial. | Parent request states depth Partial. | user (parent) |
| D2 | Lanes enabled, approval mode lane-review. Implementation on a codex lane, code-logic review by a claude-family reviewer. | Parent: codex has room; claude, grok available. | user (parent) |
| D3 | Fix the auto-link at the source: key the org-row lookup in `linkTaskForCaller` by `metadata.workspaceId` (fallback: session root). | research-report.md Q2; `resolveCallerWorktreePath` already uses this key; the recorder keys rows the same way (D3 rule in session-organization). | evidence |
| D4 | Manual `ptah_task_close_out` accepts `in_progress`, `in_review`, `done`; merged-PR confirmation stays mandatory. | Scan eligibility `task-pr-reconcile-scan.ts:102`; `done` exists only after a close-out record (`task-status-overlay.ts:33`). | evidence |
| D5 | Do not backfill links for the three stranded tasks in code. After the fix ships, the parent runs `ptah_task_close_out { branch, prNumber }` for them. | A backfill would guess session-task pairs; the evidence path already exists. | evidence |
| D7 | Review (claude, REVISE): Serious 1 accepted — unlinked path accepts only `in_review`/`done`; linked path keeps `in_progress`. Minor 2 (guard async hook rejection) and Minor 3 (metadata-read fallback) fixed in the same round. Minor 4 fixed with the trimmed value. Note on `links.find` vs scan `reverse().find` is pre-existing, out of scope. | review-logic.md | peer |
| D6 | Parent org row that holds a child worktree: record as follow-up, not in this PR. | research-report.md side observation; separate code path. | evidence |
