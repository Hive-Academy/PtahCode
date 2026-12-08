# Research Report Re-Review (Round 2, Final) - TASK_2026_2411_9a3b

Review target: `.ptah/specs/TASK_2026_2411_9a3b/research-report.md` (scoped to Round 2 fixes for Round 1 Blocking/Serious findings and previously partial prior findings 1, 2, 7).

## Verdict

**APPROVED** — Both Round 1 findings (New Finding 1 Blocking, New Finding 2 Serious) and all previously partial prior findings (1, 2, 7) are resolved, with no new Blocking or Serious defects introduced.

## Finding status

| Finding | Severity | Status | Report lines / evidence |
|---|---|---|---|
| R1 New 1 (Corrections #1–#2 overwritten; Roadmap Phases 1–2 unreconciled) | Blocking | **Resolved** | `research-report.md:23-26` restores Corrections #1 (`.ptah/specs` git-tracked, `.gitignore:112-116`, `git ls-files` 4464) and #2 (`task-status-overlay.ts:8-12`) in the 4-column table. `research-report.md:203-204` updates Roadmap Phases 1–2 with the E1 effective-field overlay, overlay-aware `ptah_task_get`/board read path, Axis F filter/mapping config, lazy materialization on claim in a task worktree with deterministic IDs, overlay/outbox push-back, and the Gap-fill (a) `task-close-out.service.ts` harvest entry. |
| R1 New 2 (Axis E1 overlay contradictions across A2/A3, D5, F, Rec A, Local consequences, R2; push-back, lazy materialization, direct readers) | Serious | **Resolved** | `research-report.md:105-106` (Axis A2/A3), `158` (Axis D5), `172-176` (E1 operating rules i–iii), `188` (Recommendation A), `226` (`task-writer.service.ts`), `235` (skill docs), and `259` (Risk R2) now align cleanly on E1: pull/UI/MCP owned-field mutations write to the overlay/outbox and drive push-back (rule i); lazy materialization creates folders only in the task worktree on claim, preserving `CLAUDE.md:96-98` clean `main` (rule ii); skills/agents read effective owned fields via `ptah_task_get`/`ptah_task_list`, with raw-carrier staleness on unwired CLI/VS Code hosts explicitly accepted (rule iii). |
| Prior 1 (Harvest/close-out pipeline model; A2/A3 & Rec A rationale; Phase 2 harvest entry) | Blocking | **Resolved** | Previously partial items are closed at `research-report.md:105-106`, `188`, and `204`, consistent with Corrections #4–#5 (`28-29`) and Gap-fill (a) (`39-52`). |
| Prior 2 (A3 pull-poll vs `CLAUDE.md:96-98` / U3(a) via Axis E1) | Blocking | **Resolved** | Previously partial items are closed at `research-report.md:106`, `158`, `172-176`, `188`, `203-204`, `226`, `235`, and `259`. |
| Prior 7 (Axis F customization, scoping/lazy materialization, deterministic IDs) | Serious | **Resolved** | Previously partial items are closed at `research-report.md:175` (E1 rule ii, worktree-only materialization on claim) and `203-204` (Roadmap Phases 1–2 include field/status/import-filter config, filtered import list, lazy materialization, and deterministic IDs). |

## Remaining open items

None.
