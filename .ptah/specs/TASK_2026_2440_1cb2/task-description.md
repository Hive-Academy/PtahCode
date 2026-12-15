# TASK_2026_2440_1cb2 — Narrow hygiene retirement deferral to the affected chain

Follow-up of the task-sources program (TASK_2026_2412_64ac), Phase 0. Source: findings F1
(Moderate) and F2 (Minor) in `.ptah/specs/TASK_2026_2436_9ec6/code-logic-review-r4.md`.
Both findings touch the same block, so this task groups them.

## Evidence (verified on main at 9dd5f545e1)

- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:652-658` finds one
  selected retirement whose successor applied but which did not apply itself (skipped or
  failed).
- `:659-664`: when it finds one, it moves **every** applied row to `skipped`
  (`result.applied.splice(0)`), also unrelated retirements and repair/adopt rows. Then
  `:665-668` rolls back with no commit.
- F1 impact: a stale predecessor recovers on the next scan. A persistent predecessor failure
  (`write-failed`, `invalid-labels`, `not-on-base`) blocks all unrelated rows while that
  predecessor stays selected. The user must deselect it to make progress.
- F2: `:662` gives each deferred row the reason `changed-since-preview`, also rows whose own
  carrier did not change. A `failed` predecessor also stays in `result.failed`. The reason union
  is in `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts:136`. The current behavior is
  asserted in `task-hygiene-batch.service.spec.ts:1478-1479`.

## Acceptance criteria

1. When a selected predecessor does not apply, only its successor and the rows chained through
   that successor are deferred. Unrelated applied rows are committed in the same batch.
2. A deferred row reports a dedicated skip reason (for example `deferred-predecessor`), not
   `changed-since-preview`. The message still names the predecessor.
3. No retirement is published without its predecessor when the edge is valid (keep the R2-1
   guarantee from TASK_2026_2436_9ec6). Rows in `invalidEdges` keep their exemption.
4. The renderer shows the new reason with readable text (Electron first).
5. Specs cover: one unrelated row applies next to a deferred chain; a persistent
   `write-failed` predecessor; an A→B→C chain with a middle row that does not apply.

## Suggested fix

Compute the deferred set before the apply loop, or re-run the loop without the deferred rows:
start from each predecessor that did not apply and walk `retirementSuccessors` forward to
collect the chain. Remove only those rows (and their `carriers` entries and trailers) from the
commit. Add the new reason to the shared union and to the hygiene dialog text map.

## Scope

`libs/backend/task-specs` (hygiene batch service and spec), `libs/shared` (reason union), the
tasks UI reason text. No carrier or folder deletion (U9).
