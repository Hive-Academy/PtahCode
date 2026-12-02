# Gate 2 review — implementation plan (TASK_2026_2379_60cb)

Cross-side review per decisions row 33. Two rounds run (the maximum). Final state: **plan goes
to the user with the binding round-2 requirements below**; no third review round.

| Review | Reviewer | Parts | Verdict | File |
| --- | --- | --- | --- | --- |
| Round 1 | Claude code-logic-reviewer | A, G/H/I | REVISE: 0 blocker, 4 major, 6 minor | `review-plan-A-GHI.md` |
| Round 1 | codex `09eca8e5…` | C, F | REVISE: 4 blocker, ~11 major | `review-plan-C-F.md` |
| Round 2 | codex `9d832fd9…` (resumed) | C, F | REVISE: 9 resolved, 6 partly; new 3 blocker, 2 major | `review-plan-C-F-r2.md` |

## Round 1 resolution

- A, G/H/I: all 10 findings resolved in `implementation-plan.md` ("Batches", "Gate 2 decisions
  (round 1)"): B3 gains vscode-lm-tools, I8 whole in B5, B4 split into B4a/B4b with cli-engine,
  `off` never ranks, stdio unpinned keeps today's behavior.
- C: 9 accepted, 0 disputed — `plan-part-C.md` "Gate 2 round 1 resolution".
- F / A.20: 10 accepted, 1 partly, 0 disputed — `plan-part-F-A20.md` "Gate 2 round 1
  resolution" (R1-R11); decisions row 34.

## Round 2: binding implementation requirements

These override the part files where they differ. Each batch brief must quote its rows, and the
batch review must check them. "Verified" = the orchestrator read the cited source.

| # | Batch | Requirement | Evidence |
| --- | --- | --- | --- |
| R2-1 | B5 | **Nested-lane identity.** An authenticated lane URL carries an agent ID, not a caller session. Add one host-verified mapping agent ID → attribution session (the lane's own identity for its nested spawns), used by both the spawn pipeline and the audit. Test with the exact generated lane URL through auth + dispatch, no prefilled `_callerSessionId`; assert no ancestor row. | `ptah-mcp-url.ts:47-58`; `protocol-dispatcher.ts:1370,1449` |
| R2-2 | B5 | **Electron DI order.** Register and bind the optional audit services after `registerPersistenceSqliteServices` and before `startAndRegisterLaneOutcomes`, not beside `registerLaneOutcomeServices`. Test the real phase order: ports + SDK subscription resolve with SQLite, degrade without. | Verified: `phase-2-libraries.ts:434` (lane outcomes) precedes `:555` (SQLite) |
| R2-3 | B4a, B5 | **Rollback keeps migrations.** A revert of A or F behavior must keep the 0083/0084 migration modules and index entries; a DB above the bundled max refuses to open. Test: open a migrated DB with the audit disabled. | Verified: `migration-runner.ts:93-98` |
| R2-4 | B6 | **Runner scheduling.** Separate physical in-flight gate work from reminder state. Do not publish a result or promote pending work while a newer admitted candidate is unresolved (with an invalid/duplicate control). Keep the invocation slot until cancel or settle, also across setting reset. Test both interleavings with deferred reads and gates. | `plan-part-C.md:78-127`; criteria 3.x at `task-description.md:409-422,472-474` |
| R2-5 | B6 | **T2 atomicity.** Serialize host task-status mutations per carrier through the commit so two in-process writers cannot both claim one transition; test that interleaving. Document the external-edit limit. | `task-writer.service.ts:1151-1163,1224-1273` |
| R2-6 | B6 | **Containment base.** Check that the canonical specs directory is under the canonical session root before the trigger and plan files are checked; test a linked `.ptah/specs` as well as a linked task directory. | `plan-part-C.md:140-168` |
| R2-7 | B5 | **Refusal identity.** Key = caller session + explicit stable operation key (the spawn `idempotencyKey` / dedupe key) when present. Without a key, or with `force`, each refusal is its own event (fresh ID). Do not use the JSON-RPC request ID. Test fresh clients, changed request IDs, repeated keys, force. | `agent-spawn-dedupe.ts:52-70` |
| R2-8 | B5 | **No silent audit loss.** The write queue does not drop events. On saturation the recorder marks the audit `degraded` (dropped count kept in memory) and the evidence RPC returns `bypass` with `degraded: true` + count for that process lifetime. Saturated-queue fixture asserts the RPC output. | `plan-part-F-A20.md:313-319` — orchestrator decision (row 35) |
| R2-9 | index | B5 verify scope adds the renderer (if the evidence DTO is shown there) and `platform-cli`/`cli-engine`; B6 adds `cli-engine`; C's dispatcher path corrected at implementation. Done in `implementation-plan.md`. | `review-plan-C-F-r2.md` row "B5/B6 file ownership" |

Open implementation gates (not user decisions): real SDK stream check for `task_started`
tool-use ID (decision 34 fallback); T1 workspace root = the tab's last known root.
