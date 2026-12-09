Verdict: REVISE

| item | status | evidence file:line |
| --- | --- | --- |
| r3 Serious — deleted restore branch | FIXED | `tasks-store.service.ts:2374–2389` sends a new host call after the in-flight call settles, even with a renderer receipt. `task-hygiene-git.adapter.ts:226–230` detects a missing ref. `task-hygiene-batch.service.ts:758–798` invalidates the stale request receipt and prepares a replacement when no live branch matches. Regression coverage starts at `task-hygiene-batch.service.spec.ts:893`. |
| r2-2 — timeout retry identity | PARTIAL | `tasks-store.service.ts:2385–2389,2412–2415,2474–2485` retains and resends the request ID after timeout. `tasks-hygiene-rpc.handlers.ts:135–140` forwards it. `task-hygiene-batch.service.ts:758–769,931–937` reuses the verified receipt for the initiating ID, including after the base advances, as tested at `task-hygiene-batch.service.spec.ts:1013–1034`. A second ID that joins the same in-flight restore is never recorded at `task-hygiene-batch.service.ts:735–742`. If that caller times out and retries after the base advances, it can create a second branch through the same fallback described below. |
| r2-3 — deferred rows excluded | FIXED | `task-doctor-batch-dialog.component.ts:319–323,342–359` subtracts deferred rows from both terminal-change counts. `task-doctor-batch-dialog.component.spec.ts:681` asserts two terminal changes with one deferral. |
| U-P4-1 — strong-merged disposition | PARTIAL | `task-hygiene-batch.service.ts:377–397,1125–1136` correctly plans and writes cancelled + archived. The existing merged-first ordering claims the row before successor detection, so a strong-merged task with an explicit successor relation can miss `superseded_by` (`task-hygiene-batch.service.ts:389–397,410–415`). |

## New Blocking or Serious items

1. **Serious — A second Restore click can create a duplicate branch after an unrelated base update.** Restore stays available on the archived card after the first call settles (`task-card.component.ts:1625–1633`). A successful call drops its request ID and the next click sends a fresh one (`tasks-store.service.ts:2385–2389,2417–2419`). If the configured base has advanced and the original restore branch is still pending, the fresh ID misses the completed receipt and the branch scan rejects the existing commit because its parent is the old base (`task-hygiene-batch.service.ts:758–778`, `task-hygiene-git.adapter.ts:359–364`). If the carrier is still archived on the new base, the service prepares and commits another restore (`task-hygiene-batch.service.ts:795–798,839–847,914–937`). The previous renderer receipt prevented this repeat within the same session.

## Non-blocking notes

- The successor metadata gap comes from the existing merged-first ordering. It affects a row with both merged evidence and an explicit successor.
- Reviewed commit `3939c4bb35` by inspection. Focused checks were already green per the coordinator and were not rerun.

