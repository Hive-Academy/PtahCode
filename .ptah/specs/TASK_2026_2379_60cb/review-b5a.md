# Review B5a (TASK_2026_2379_60cb) - code logic

Verdict: APPROVE with minor fixes (no blockers). Electron composition spec run: 2/2 pass.
Not run: other specs (the implementer's report lists them as passing).

## Findings

1. MINOR (major-leaning) - `libs/backend/lane-outcomes/src/lib/di/start.ts:85-87`.
   The audit recorder is resolved before the `try` block. `container.resolve(BYPASS_RECORDER)` builds the
   store and recorder, and resolves `SqliteConnectionService`. If that throws (for example a
   broken SQLite registration), `startLaneOutcomes` throws and takes lane-outcome recording down with it.
   The audit is meant to be optional.
   Fix: wrap the resolve in try/catch. Log at warn level and set `audit = undefined`.

2. MINOR - `libs/backend/lane-outcomes/src/lib/bypass/routing-bypass-recorder.service.ts:30-34`.
   An event that fails the zod check is logged and discarded. It is not counted in `droppedCount` and does
   not set `degraded`. Example: a PostToolUse hook with a missing or blank `tool_use_id`
   (`post-tool-use-hook-handler.ts:357` passes it through unchecked).
   That is a silent audit loss, which R2-8 forbids, and it also drops any `subagent` event whose workspace
   cannot be resolved.
   Fix: on invalid input, increment `droppedCount` and set `degraded = true`. Do the same in
   `subscribe-routing-bypass.ts` where the workspace is unresolved (`:34-37`), or add a separate
   `rejectedCount` to the status.

3. MINOR - `routing-bypass-recorder.service.ts:36-40` and `:61-72`.
   The `degraded` flag set on saturation is correct as a sticky lifetime flag. Two caveats:
   - The queue is unbounded. Nothing caps the memory held while a flush is slow. This is fine
     for R2-8 (no drops), but the threshold is `queue.length >= batchSize` evaluated at enqueue time.
     Before the first flush, 1000 events in one tick marks the audit degraded without any loss.
     The reader then reports `degraded: true, droppedCount: 0`.
   - On a DB-unavailable path (`connection.db` throws `RpcUserError` before init or after close),
     every event is logged as a warn plus `droppedCount++`. Boot-time events are therefore lost and
     the log is noisy.
   Fix: document the semantics ("degraded = saturated or failed writes; droppedCount = failed or rejected
   writes"). Rate-limit the warn, for example log only on the first failure and every 100th after.
   Consider holding events in the queue until the DB is open (bounded) instead of dropping them.

4. MINOR - `libs/backend/lane-outcomes/src/lib/bypass/subscribe-routing-bypass.ts:12-21,34-37` and
   `agent-sdk/.../subagent-start-tap.ts:24-34`.
   Attribution needs `cwd` to sit under a registered workspace folder. A subagent whose cwd is a
   worktree outside `getWorkspaceFolders()` is dropped (debug log only). The reader scopes by
   `getWorkspaceRoot()` (the primary folder only), so multi-root events for secondary folders are
   recorded but never read. This is probably by design; confirm with the plan's workspace scoping.
   Fix: log at warn level, or count it as dropped (see 2).

5. MINOR - `apps/ptah-electron/src/di/phase-2-libraries.ts:112-114`.
   A stray blank line in the import list. It is cosmetic and goes to the style reviewer.

6. MINOR - `routing-bypass-composition.ts:7-8`.
   The ports are bound by `Symbol.for` keys that lane-routing must match exactly (parts b/c). There is no
   compile-time link. Add a shared constant, or a lane-routing test that asserts equality, in B5b.

## Checks requested

- Event identity and dedupe: OK. `eventId = toolUseId` for both the tap (`task_started` with a matching
  pending Agent/Task `tool_use`) and the PostToolUse fallback (`subscribe-routing-bypass.ts:38-47`).
  The PK `ON CONFLICT(event_id) DO NOTHING` (migration `0084_routing_bypass_events.ts`, store `:34-37`)
  makes the two sources idempotent. The tap clears pending ids on abort and stream end, with a cap of 512.
  `PostToolUsePayload.toolUseId` is required, and the hook handler fills it.
- SQL: OK. All values are bound with `?`. The only dynamic text is a static template. `FILTER` aggregates
  are fine on the bundled SQLite. `workspace_root` is normalized on write and on read. Totals cover all
  rows, and sessions are capped at 50 after sorting by `latestAt DESC, sessionId`.
- Unhandled rejections: OK. `write()` catches per event. The `.finally()` chain in `flushBatch` cannot
  reject. `void this.flushBatch()` is safe. The shutdown disposer uses `Promise.allSettled` and rethrows
  the first failure, so one drain failure does not block the other.
- Disabled-policy and no-SQLite paths: OK. `registerRoutingBypassServices` returns false without
  `SQLITE_CONNECTION`, and no ports are bound. `startLaneOutcomes` then skips the audit. cli-engine and
  platform-cli call `startLaneOutcomes` without the audit registration, so `audit` is undefined and they
  boot as before. The subscription is policy-independent, so it records under any policy. The recorder
  does not need the policy.
- The `SessionLifecycleManager` and executor constructors take the new registry as an optional trailing
  injection (`isOptional: true`), so hosts without it are unaffected.
- Electron boot: `phase-2-libraries.ts:559-560` binds the ports right after
  `registerPersistenceSqliteServices`. `container.ts:50` calls `startAndRegisterLaneOutcomes` after all
  phases. The bind is not beside `registerLaneOutcomeServices` (`:437`).

## Binding rows

- R2-2 Electron DI order: PASS. The bind runs after `registerPersistenceSqliteServices` and before the
  start call. The composition spec checks the source order, the phase sequence, and resolution with and
  without SQLite. It confirms the SDK subscriptions register only when SQLite is present. The one
  weakness is finding 1 (resolution inside `start` is unguarded).
- R2-3 Rollback keeps migrations: PASS. 0083 is untouched and 0084 is appended in `index.ts`. The spec
  upgrades a file DB from 82 to 84. It reopens it with no audit services, and the lane-outcome row is
  intact. It confirms that a bundle without 84 refuses to open ("Refusing to downgrade"). It exercises
  the migration runner, not Electron composition with the audit off. That is acceptable for this row.
- R2-8 No silent audit loss: PARTIAL PASS (matches in substance). Saturation never drops events. The
  queue keeps everything and drains in 1000-event batches. `degraded` is sticky for the process lifetime.
  `droppedCount` counts failed writes only, so saturation alone gives `degraded: true, droppedCount: 0`.
  The plan text reads "dropped count kept". This is consistent as long as the RPC (B5c) documents that the
  count covers failed writes, not queued ones. `readBypass({sinceMs})` merges
  `recorder.status()` into the result (`routing-bypass-reader.service.ts:31`), so `degraded` and
  `droppedCount` are surfaced. Rejected events and unresolved-workspace events are NOT counted
  (findings 2 and 4). Close that gap before B5c asserts the saturated-queue RPC output.

## Residual uncertainty

Only the Electron composition spec was run (it passes). The other specs and typecheck were not re-run.
I did not check whether `WorkspaceUnresolved` is mapped to an RPC code in B5c.

## Orchestrator resolution

- **1. Fixed.** `start.ts` now resolves the audit recorder inside a try/catch block. A failure logs a warning and leaves outcome recording running.
- **2. Fixed.** Invalid events and failed workspace lookups count toward `droppedCount` and set `degraded`, via `noteDropped()` on the recorder (an optional method on the port). A subagent whose working directory is outside the registered workspace folders is out of audit scope, not a loss. A comment documents this.
- **3. Fixed.** Write-failure warnings are rate-limited to the first failure and every 100th. The count is still kept for each failed write. A held boot queue is deferred: SQLite opens in phase 2, before the SDK subscription starts.
- **4. Intended for B5a.** The B5c evidence RPC reads the primary workspace root, and multi-root reads are a follow-up. This is recorded in the PR.
- **5. Deferred to B5b.** B5b adds an equality test between the lane-routing tokens and the `Symbol.for` keys.
- **6. Fixed.** The stray blank line in the import list is removed.
- **R2-8.** Saturation reports `degraded: true` with `droppedCount: 0`, because nothing is dropped. B5c documents this in the DTO.
