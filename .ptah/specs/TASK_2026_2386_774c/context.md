# TASK_2026_2386_774c — Feed harvested tasks into memory and lane-routing scores

Split out of TASK_2026_2385_27d7 on 2026-12-02 (user decision D8 there: narrow the parent to
"grades end to end" and move the feeds to their own task). This is the parent plan's **PR 2**.

## Scope (requirements already written and cross-side approved)

From `../TASK_2026_2385_27d7/task-description.md` (Gate 1 APPROVED by codex, round 2):

- §6 Memory feed from harvested tasks — curated, searchable memories of review findings,
  lessons and decisions; session curation unchanged.
- §7 Router feed from harvested review verdicts — lane-routing scores reflect review outcomes;
  Gate 0.1 uses local outcome history instead of the neutral prior (fix the matrix-load
  deadline that today yields `outcomes-unavailable` + `matrix-invalid (timeout)`).
- §8.7 Per-feed state with bounded retry on unchanged inputs; never blocks later close-out steps.

## Design starting point

`../TASK_2026_2385_27d7/implementation-plan.md`: D6 (memory), D7 (router + Gate 0.1), D8
(feed state), D9 (migration 0084), C7, C9. Its final codex review
(`../TASK_2026_2385_27d7/implementation-plan-review-3.md`) left two items open for this PR:

- Item 3 — persist memory ownership with each row mutation (crash after insert leaves an
  orphan); fence on a still-valid attempt inside the row transaction; include event
  reconciliation in the fenced path. Existing `upsert` deletes every matching subject before
  insert (`libs/backend/memory-curator/src/lib/memory.store.ts:256-380`).
- Item 4 — evidence version must be independent of retry/claim order; specify `final_review`
  and `revise_rounds` for every transition on the direct, held SQLite and in-memory paths
  (`libs/backend/lane-outcomes/src/lib/store/*`).

Verified: Electron binds the lane-outcome, memory and grade stores to the same SQLite
connection (A10; `apps/ptah-electron/src/di/phase-2-libraries.ts:435,557`).

Lesson from the parent: keep the plan small and per-feed. Two revise rounds on a 10-component
plan did not converge because each fix added mechanisms. Consider memory feed and router feed
as separate PRs.

## Depends on

TASK_2026_2385_27d7 (PR 1: close-out reliability, done source, learning step, grades).
