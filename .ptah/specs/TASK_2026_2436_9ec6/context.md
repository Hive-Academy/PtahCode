# TASK_2026_2436_9ec6 — retirement queue edge cases (P4 deferred)

Program: TASK_2026_2412_64ac (Phase 0). Follow-up of P4 TASK_2026_2433_642b (PR #1743, merged).

## Scope

Three review findings deferred from P4. Sources are in `.ptah/specs/TASK_2026_2433_642b/`:

1. **r2-5, Moderate:** the successor check within one batch depends on order.
   See `code-logic-review-r2.md` finding 5 and `context.md` row 5.
2. **r2-7, Moderate:** a requested carrier path can pick up an edit made between the writer's
   compare-and-replace and the commit (`task-hygiene-git.adapter.ts` ~369/375).
   See `code-logic-review-r2.md` finding 7 and `context.md` row 7.
3. **r4 note:** a strong-merged row with an explicit successor can miss `superseded_by`
   because merged-first ordering claims the row. See `code-logic-review-r4.md` (U-P4-1, PARTIAL)
   and `code-logic-review-r5.md`.

## Binding decisions

- U-P4-1 "Cancelled for all": every confirmed retirement row, including strong-merged rows,
  becomes `status: cancelled` plus the archive label, plus `superseded_by` when known.
- Never delete task folders (U9). Never rewrite carriers outside the hygiene flow.

## Phase log

- 2026-12-10: task created; codex implementation lane started.
