Verdict: REVISE

| Finding # | Resolved yes/no | Note |
|---|---|---|
| 1 | Yes | Durable provenance, refusal before capture inputs, scoped queue operations, and recovery probes cover lost context. |
| 2 | Yes | A15–A16 and §3 cover known-ID access, mutations, aggregates, and both chunk read paths. |
| 3 | No | **Blocking.** §2a.1 forbids every owner-context upsert from returning, forgetting, or replacing unowned rows (`task-description.md:160–162`), but workspace memory's effective partition is unowned rows in W (`:109`). The adapter returns the matching ID on an unchanged seed and forgets matches on replacement (`libs/backend/memory-curator/src/lib/memory-writer.adapter.ts:53–89`). Scope all four operations to the effective partition. Exercise unchanged and replacement for a workspace-memory bot with colliding owned and other-root unowned seeds. |
| 4 | Yes | Both memory modes use the same root admission rules, including snapshot validation before the early return and fallback. See the new fixture issue below. |
| 5 | Yes | Delegates inherit the parent's effective partition. The probes cover lost or invalid associations, missing or tombstoned parents, and root mismatches. |
| 6 | Yes | The revision requires owner liveness checks, a shared rollback boundary, queued-write and warm-cache probes, and a parent-row count. |
| 7 | Yes | The matrix exercises both history choices, history refusal, archive, and capture/read parity across Electron and CLI. |
| 8 | Yes | The before/after comparison covers legacy pages, counts, and snapshot limits, with filtering before ranking and aggregation. |
| 9 | Yes | PreCompact's fallback and boot dispatch/retry citations match W. The migration registry ends at 87, and the revision calls for a merge-time recheck. |

**New Serious finding — Bot D is rejected by the existing save path.** `task-description.md:299–300,346` adds user-scope workspace-memory bot D, as permitted by the program (`TASK_2026_2261_63e3/task-description.md:74`). Both create and update use `editable` (`libs/backend/bots/src/lib/bot-application.service.ts:216,243`), which rejects workspace memory on a user-scope definition (`:488–495`). Specify that 2a seeds D as a storage/port fixture and assign the production save-path change to a named phase before D can run, or explicitly include canonical root authorization for this case in 2a.
