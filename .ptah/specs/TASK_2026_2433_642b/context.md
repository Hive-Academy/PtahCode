# TASK_2026_2433_642b — P4 retirement queue

Program: TASK_2026_2412_64ac (phase 0, P4). Plan, batches and acceptance live in the program folder on main:
`C:\projects\PtahCode\.ptah\specs\TASK_2026_2412_64ac\` — `implementation-plan.md` §11-14 (lines 531-670),
`batches.md` P4.B1-B4 (lines 506-560), `task-description.md` §0e (lines 147-176).

## Run setup (2026-12-09)

- Lanes: enabled. Approval: lane-review (plan approved at Gate 2 in #1698). Cost: non-Claude lanes only.
- Concurrency: at most 2 lanes machine-wide, shared with TASK_2026_2432_0585 (P5b).

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| 1 | Run P4 backend (B1-B3) in parallel with P5b instead of strictly after P5b merges; P4.B4 waits for P5b.B4 and rebases | serial per plan | user asked to parallelize; overlap is `task-spec.types.ts` (different fields) and renderer `tasks-store.service.ts` / `task-card.component.ts` (B4 only) | yes |
| 2 | Fold the #1698 follow-up "doctor lists only `TASK_*` folders" into P4.B2 (`task-doctor.service.ts` is in its write set) | separate task | program context table | yes |

## Lane limits

| Lane | Family / model | Cause | Reset |
|---|---|---|---|
| antigravity (agent 65dcff59, P4.B2) | antigravity / claude-opus-5-5-medium | "Third-party quota reached" in lane output, mid-batch | in ~122h (about 2026-12-14) |

Fallback: the same lane with a Gemini model (`gemini-4-neon-high`, from `agy models`). P4.B2 continues on a fresh lane
with the remaining write set. Done before the limit: task-frontmatter, task-index.store, task-doctor (+ specs).

## Batch acceptance

| Batch | Executor | Coordinator checks | State |
|---|---|---|---|
| P4.B1 | opencode c72ec7ec (report skeleton only) + coordinator fix to 0094 | lint+typecheck shared, persistence-sqlite pass; 0093/0094/migration-runner/sqlite-connection 83/83 after the fix (see batch-report-p4-b1.md) | accepted (fix needs independent review) |
| P4.B3 | opencode ada96eeb | skill-synthesis tests pass; lint+typecheck skill-synthesis, task-end-hook pass; task-end-hook 15 failures, all pre-existing on main (detector 9/26 fail on main; `task-end-run.reader.spec.ts` 6/8 fail on main) | accepted |

Environment: at ~15:48 the shared `C:\projects\PtahCode\node_modules` was emptied by something outside this run. The P4.B3 lane
ran `npm ci` in the main checkout to restore it (outside its scope; the lockfile is unchanged and the junctions are intact).
Pre-existing failures to report in the PR test plan: `task-end-transition-detector.spec.ts` (9), `task-end-run.reader.spec.ts` (6),
`code-namespace.nav.spec.ts` symlink test (1, P5b).
