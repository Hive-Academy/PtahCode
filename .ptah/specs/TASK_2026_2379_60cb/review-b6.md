# Review B6 - host-run Gate 0.1 (part C)

Reviewer: code-logic-reviewer. Read-only review of the uncommitted worktree.

## Verdict: REQUEST_CHANGES

There are no blockers. There is one major finding (T2 can be silently dropped when the task's `worktreePath` differs from the session root). Everything else is minor.
The scheduler, the atomicity lock and the containment order are sound. Their tests assert what is claimed.

Focused checks I ran:
- `rpc-handlers`: gate01-plan, gate01.runner and host-routing.coordinator specs, 78/78 pass.
- `task-specs`: task-writer.service.spec, 19/19 pass.

I did not re-run tsc, eslint or the Electron specs. I rely on the lane's report for those.

## Findings

| # | Sev | File:line | Evidence | Fix |
| --- | --- | --- | --- | --- |
| 1 | major | `host-routing.coordinator.ts` ~297, 334, 335-345 (`admitGate`, `load`, `carrier`) | For a T2 trigger, `carrier()` builds the path from `trigger.root`. `load()` checks containment against `state.workspaceRoot`, which `onTurnEnded` overwrites with the session `cwd` (:488). `ptah_task_update` accepts `worktreePath`, and `context.root` is passed as `trigger.root` (`tasks-namespace.builder.ts` ~1089). When the task root differs from the session cwd, `specFileParts` finds the file outside the session specs base. The result is `path-rejected`, logged only at debug level. Gate 0.1 never runs for the main flow of this repo (the session is in the main checkout and the task is in a worktree). The failure is silent. | Decide the contract explicitly. Either validate against `trigger.root` after checking that it is the session root or a registered worktree of it, or document that T2 requires cwd == task root. Add a coordinator test with differing roots. |
| 2 | minor | `route-decide.service.ts` ~496-503 and 845-847 | `commit` runs at publish time, but `queueRotationWrite` is gated on the deadline created at the start of `decideHostGate`. A publish delayed by a hold or pending admission, or by a slow model call, skips the rotation save with no log. It is a silent loss of rotation state. | Give the host-gate commit a fresh `capRouteDeadline` at publish time, or log the skip. |
| 3 | minor | `gate01.runner.ts` 53-57, 136-139 | The hash is reserved before the invoke. A model failure, or a revision superseded in `pending` before it ever ran, keeps the reservation. Re-approving the same plan then reports `duplicate` and the user gets no gate. The spec test asserts this deliberately ("keeps the failed revision reserved through reset"). The plan says reservations stay, but it does not cover a revision that failed or never ran. | Release the reservation when the revision failed, or when it was superseded before `invoke`. |
| 4 | minor | `gate01.runner.ts` 48-71, 34-37 | `resolve()` has no timeout. A hung file read keeps the hold in `holds`, so `blocksPreflight` stays true and `chain` stalls for that tab. `decideHostGate` has a deadline, so a hung invoke is bounded. A hung read is not. | Wrap `resolve()` in a timeout. Release the hold and report `failed` when it fires. |
| 5 | minor | `gate01.runner.ts` 94-106, 100 | When `isCurrent(active.generation)` is false because `enabled()` flipped without a `reset` (config generation changed before `syncConfig`), the settled result is dropped with no report. | Report `superseded` or `reset` when dropping. |
| 6 | minor | `host-routing.coordinator.ts` ~346 | `if (configGeneration !== ...) return null` gives no discard reason. The other early exits report one. | Call `discarded(..., 'cancelled')`. |
| 7 | minor | `gate01.runner.ts` 133-141 | `advance()` is called outside the try block in `run`. If a port's `report` ever threw, it would become an unhandled rejection from `void this.run`. A throwing `report` in the `catch` of the admit chain would also reject `chain` and stall all later admissions (their `.then` is skipped, so their holds leak). `discarded` and `reportFailure` only call the logger, so it is latent today. | Add a `.catch` on `chain`, and wrap `advance()` in `run`. |
| 8 | minor | `host-routing.coordinator.ts` ~380-385 | `gateSuppresses` clears `state.gateRoute` when the task link changes, but it leaves the route record in the registry. The record is not removed until LRU eviction or reset. | Call `clearRoute` on suppression end, if the route can no longer be spawned from. |
| 9 | minor | `host-gate-spawn.spec.ts`, `gate01.runner.spec.ts` | There is no runner-level test for a `reset` that arrives while `resolve()` is mid-read and then settles the old invoke at the same tick (partly covered by "drops a pre-reset result"). There is no test where `report` throws. | Add them. |

## R2-4 Runner scheduling: OK

- Physical in-flight work (`invocation`) is separate from reminder state. The reminder state is the ticket and route in the coordinator.
- `holds` is added synchronously in `admit` before any await. `advance` returns while `holds.size`, so a settled result or an older pending revision is not published or started while a newer admitted candidate is unresolved. A later admission that turns out invalid or duplicate releases its hold in `finally` and calls `advance`, which then publishes the original result. I traced this on both paths.
- `publish` runs in one synchronous block (`complete`). Nothing awaits between the guard (`isCurrent`, no `pending`) and the publish.
- Settlement runs once. `invocation` is cleared before `complete`.
- The invocation slot is kept across `reset`. A new-generation revision becomes `pending` until the old invoke settles. The old result is dropped and `pending` starts.
- Tests: "withholds a settled result and an older pending gate during a newer deferred read", the `it.each([null, duplicate])` release test, "keeps the physical invocation slot across reset" and "drops a pre-reset result that settles during the new generation's deferred read" assert the claimed interleavings with deferred reads and deferred gates. I found no hollow test.
- Residual: findings 4, 5 and 7.

## R2-5 T2 atomicity: OK, with the documented limit

- `updateMetadata` takes a module-level per-carrier-key queue (`carrierMutations`) before the first read and holds it through the write. The key is the realpath, lowercased on win32.
- `settled` never rejects, so a throwing commit cannot deadlock the queue. The key is deleted only when the tail is still this writer.
- `previousStatus` and `committedStatus` come from the locked read and the written result. T2 fires only for `backlog` or `blocked` to `in_progress`, so the second writer sees `in_progress` and does not claim the transition.
- The test "serializes two host writers through the carrier commit" uses two writer instances. It pauses the first `writeFile` and asserts the second made zero reads before the commit. It then asserts the previous status of each. This is a genuine assertion of the claim.
- The external-edit limit is documented in code and in the report. `create` (:939) writes outside the lock, but it writes a new carrier, so it is not a concern.
- T2 applies only on the MCP path (`callerSessionId`). `notify` is swallowed per subscriber.
- See finding 1 for the root mismatch.

## R2-6 Containment base: OK

- `resolveSpecFile` runs `realpath(root)`, `realpath(specs)`, then `relativeSegments(root, specs)`. That check precedes `realpath(file)`. Equal paths and `..` or absolute relatives are rejected.
- The file must be exactly `[taskDir, file]` under the canonical specs base. The segments are compared case-insensitively on win32.
- A lexical `..` check and the `TASK_ID` regex are applied first in `specFileParts`.
- The junction tests cover a linked `.ptah/specs` and a linked task directory, for both `batches.md` and `implementation-plan.md`.
- Residual: there is a TOCTOU window between `realpath` and `readFile`. It is accepted and low.

## 3.12 No plan text in logs: OK

- `discarded` logs the tab, stage and reason. `reportFailure` logs the stage and `loggableErrorName` only.
- `PlanApprovedCallbackRegistry` maps errors to `new Error(loggableErrorName(error))`.
- `exit-plan-mode.service.ts` stops logging `{ input }`, which carried the plan, and notifies inside a try/catch.
- `admitGate` is wrapped in try/catch, and the chain steps catch and report. The T1 to T3 subscribers cannot throw into the hook, the permission flow or a tool result.
- The runner spec's failure test uses an error message containing "private plan text" and asserts only the class path.
- `decideHostGate` schema errors propagate through `report('failed', error)`, so only the class name is logged.

## Other checks

- Reminder queue: `put` returns a ticket or null. `yieldTo` makes pre-flight yield to a gate entry, and `beats` makes rekey merges deterministic. Removal events fire for overwritten, evicted, discarded and rekey-dropped entries, and also for drained entries. There is no leak path for `gateTicket`. `formatGateReminder` is capped at 600 characters and matches `MAX_TEXT_LENGTH`.
- DI: the registry tokens are optional injects. The SDK registry is registered in `registerSdkServices` and the task registry in `registerTaskSpecsServices`. Electron's expected-resolvable list and smoke spec are updated. `ptah-api-builder` and the coordinator inject the transition registry as optional, so platform-cli and cli-engine stay unaffected.
- `decideHostGate` with `modelBudget` 0 forces ranking mode. The budget is shared across both passes. The existing MCP path is unchanged (`computeGate` followed by an immediate `commit`).
- Maps: the per-tab runner and its `reserved` set are dropped with tab LRU eviction, so they are bounded in practice.
- Regressions: `startPreflight` now returns while a hold or a gate ticket exists. This is intended, but it means a user turn that arrives during an active gate reminder skips its pre-flight until the next turn.

## Orchestrator resolution

- **Major: T2 dropped when the task root differs from the session root.** Resolved by making
  the contract explicit, not by widening containment. R2-6 requires containment against the
  canonical session root, and a pre-existing T3 test asserts that another workspace root is
  rejected. `admitGate` now compares the T2 root with the session root (string fast path, then
  `sameCanonicalRoot`, which is case-insensitive on Windows). A mismatch is discarded with the
  distinct reason `root-mismatch` instead of `path-rejected`, and a code comment documents the
  contract. New test: "discards a T2 transition written under a root other than the session root
  as root-mismatch", with a same-root control that starts the gate. rpc-handlers host-routing
  specs: 5 suites, 90 tests pass; rpc-handlers tsc lib/spec and eslint pass.
- **Minors (7):** accepted as follow-ups and listed in the PR description. They do not break a
  criterion: the reservation of a failed revision follows 3.5 ("stays for the life of the
  session"), and the unbounded `resolve()` is bounded in practice by local filesystem reads.
