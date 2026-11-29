# Decisions — TASK_2026_2355_0c89

| # | Decision | Evidence | Source |
|---|---|---|---|
| 1 | Type BUGFIX, depth Partial (no pre-flight route call; classification table). | Request keywords "fix", known root cause, 5-8 files. | orchestrator |
| 2 | Lanes enabled; approval mode lane-review. | No stored preference (`ptah_memory_search`); codex/antigravity/Kimi spawnable. | evidence |
| 3 | Fix the codex 403 at the adapter (URL uses token's raw root), not in server auth. | Server exact match is a security boundary; only the codex adapter canonicalizes (research table: antigravity, cursor, copilot, opencode, ptah-cli use the same raw string). | evidence |
| 4 | Keep server-side workspace-root normalization out of scope (hardening, later task). | Not needed for the fix; changes the auth boundary. | evidence |
| 5 | Executors: batches A/B/C on codex lanes (route 5096150c, ranking); review on antigravity (different family). Batch C has no route phase (same kind/shape as B). | `ptah_route_decide` gate-0.1. | ranking |
| 6 | Lane cwd passed with backslashes so codex lanes attach before the fix. | Repro lane 21fdb634 attached with canonical root. | evidence |
| 7 | Task folder made by hand (TASK_2026_2355_0c89); `ptah_task_create` timed out and created nothing. | `ls .ptah/specs` after timeout. | orchestrator |
| 9 | Review moved from antigravity (d90b6fd0) to Kimi Code (afa4ee9d), next-ranked different family. | Antigravity in auto-edit refused its first shell command and exited with no review.md. | fallback |
| 10 | Removed duplicate folder TASK_2026_2356_025f. | Written late by the timed-out `ptah_task_create`; untracked, only in this worktree. | orchestrator |
| 11 | Review (Claude code-logic-reviewer subagent, family differs from codex implementers; Kimi Code lane hit 429): REVISE 0B/0S/2M/4m. Fixed Moderate 1 (no-probe lane no longer `not-configured`; state left unset; copy instead of in-place mutation) + spec. Moderate 2: no change (reviewer agrees). | review.md | fix round 1 |
| 12 | Minor 1 (silent `mcpWorkspaceRoot` fallback), Minor 2 (ptah-cli no `no-credential`), Minor 3 (30 s offline recheck has no growth), Minor 4 (duplicated envelope wording) recorded as follow-ups, not fixed: Minor 1/2 cross the cli-engine or ptah-cli boundary; Minor 3/4 are cost/cosmetic. | review.md | rule 4 |
| 13 | False "user declined" Bash denial (14:02:01Z) investigated by codex lane 0241efd0: Claude Code 2.1.332 native cancellation (`toolDenialKind: cancelled`), no Ptah permission path involved. Separate task proposed; not in this PR. | .ptah/tmp/phantom-denial-research.md | evidence |
| 8 | Worktree checkout finished by `git reset --hard` in the new empty worktree after `ptah_git_worktree_add` timed out; stale worktree `index.lock` removed (no git process on it). | Process list showed no git process for this worktree. | orchestrator |
