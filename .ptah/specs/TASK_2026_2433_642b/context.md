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

## Review r2 triage (codex, REVISE; second and last revise round)

| r2 # | Severity | Decision | Reason |
|---|---|---|---|
| 1 | Serious | fix: disable Restore on sibling rows; handler refuses non-open roots | wrong-checkout restore |
| 2 + 8 | Serious + Minor | fix: return a restore receipt (branch, worktree, commit), "pending merge" copy, dedupe | false success, duplicate branches |
| 3 | Serious | fix: one shared rule for run admissions and deferrals | X1.1 needs correct counts before confirm |
| 4 | Serious | **disputed, no change** | User decision U1 (2026-12-06): merged-but-not-done tasks rely on the overlay and git evidence, with no mass carrier edit; plan §12 makes strong-merged rows archive-only on purpose. Merged work is done, not cancelled; `cancelled` + `superseded_by` (U7) applies to superseded rows. The review brief's one-line summary over-generalized U7. |
| 5 | Moderate | deferred (follow-up) | order-dependent successor check within one batch; no data loss |
| 6 | Moderate | fix: agent task list keeps archived tasks | would silently change agent inventory (lane behavior) |
| 7 | Moderate | deferred (follow-up) | edit to a carrier inside the hygiene worktree between replace and commit; only Ptah writes there |

## Review r3 (bounded post-cap check, codex): REVISE. Revise cap reached, so the open items go to the user before any push

- Fixed: r2 findings 1, 6 and 8.
- Partial: r2-2 (a timeout clears the in-flight key without an operation identity, so a retry after a lost response
  can create a second restore branch) and r2-3 (the dialog's terminal-change count includes deferred rows, so it says
  3 where 2 move).
- New Serious: a cached restore receipt keeps reporting "pending merge" after the hygiene branch is deleted, and it
  blocks a replacement restore in that session (`tasks-store.service.ts:2348`, `:4019`).
- Finding 4: codex disagrees with the dispute. 0e.4 (task-description.md:157-160) says every confirmed carrier gets
  `cancelled`; plan §12 (implementation-plan.md:553-555, approved at Gate 2) makes strong-merged rows archive-only,
  citing U3. The requirement and the approved plan conflict, so the choice goes to the user.

## User decisions (2026-12-09)

| # | Decision | Source |
|---|---|---|
| U-P4-1 | **Cancelled for all**: every confirmed retirement row, including strong-merged rows, becomes `status: cancelled` + archive label (+ `superseded_by` when known), following 0e.4 literally. This overrides plan §12's archive-only rule for strong-merged rows and the r2 finding 4 dispute. | AskUserQuestion |
| U-P4-2 | One extra fix round beyond the revise cap for the r3 defects (stale receipt, timeout retry identity, terminal count), then one short codex check, then push. | AskUserQuestion |
