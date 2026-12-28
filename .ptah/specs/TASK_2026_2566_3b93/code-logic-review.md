# Code logic review

Verdict: REVISE

Review family: codex; implementer family: claude

The parentless output filter is sound for the production readers I found. The startup cap can silently destroy recoverable output. Finding 1 is a regression. Findings 2–4 describe existing gaps in the lifecycle paths under review and distinguish what the patch changes.

## Findings

### 1. Serious — startup can delete the only output of an interrupted lane

**Location** — cli-agents/agent-output-journal.service.ts:263–278, wiring/agent-events.ts:308–311.

**Trigger** — A parented lane writes a running reference and a checkpoint, then the host crashes. On the old version the user works in another session without reopening the first. Within seven days, 64 automatic review runs leave newer parentless checkpoints. Start the patched Electron host. This needs only one interrupted lane and sequential reviews. The reported backlog in context.md:9–13 is large enough for this ordering. It does not establish the actual ordering on that machine.

**Effect** — The first checkpoint ranks 65th and disappears before the user opens the session. The running reference contains no output. Restore can still report a host restart but returns empty output and no checkpoint loss marker. The old age-only sweep retained that copy.

**How confirmed** — The store is global across workspaces (platform-electron/src/registration.ts:146–154). Timestamp advances on writes only. The sweep sorts all valid keys without consulting references. Running persists omit bulk output (agent-events.ts:648–661). Interruption is determined lazily in agent-sdk/src/lib/session-metadata-store.ts:3095–3131, 1352–1373. The missing-checkpoint branch in cli-agents/lane-restore.ts:208–225 falls back to the reference. Even the new test deletes a valid, seconds-old copy without any indication of whether it is needed.

**Smallest fix** — Keep concurrent expiration and the parentless filter. Remove the count cut for unclassified, unexpired entries. If immediate cleanup is essential, restrict it to proven orphans, preserving unknowns across unopened workspaces. Add a recovery test with one older running reference and 64 newer unrelated entries.

### 2. Moderate — a quiet lane can have a checkpoint but no reference under its resolved parent

**Location** — wiring/agent-events.ts:327–341, 406–423 and wiring/sdk-callbacks.ts:320–353.

**Trigger** — A running lane with a CLI session ID emits output under a temporary tab. Its reference write fails because that tab has no session metadata. The tab resolves while the lane is still running. The lane stays quiet until a crash. Similarly, a kept adoption into an existing session can leave the only reference under the previous parent.

**Effect** — Opening the resolved or adopting session cannot discover that lane through its CLI references. The new dirty mark on kept adoption can refresh the output but cannot establish the missing reference. This discovery gap predates the patch.

**How confirmed** — session-metadata-store.ts:3175–3179 rejects an absent parent. agent-events.ts:830–838 excludes this error from retries. SDK remapping retries only exited records. The sole reparent event handler marks dirty and broadcasts. Neither path writes the new running reference. A later output, quota update or completion could repair it, none is required before a crash.

**Smallest fix** — On real SDK resolution and committed adoption, persist a running reference for affected live lanes with a known CLI session ID under the resolved parent. Defer provisional targets until resolution. Test a quiet lane by checking the destination's references, beyond the dirty call.

### 3. Moderate — successful late exit persistence leaves a checkpoint behind

**Location** — wiring/agent-events.ts:461–466, 851–854, 867–873 and wiring/sdk-callbacks.ts:346–353.

**Trigger** — Exit with a nonempty tab ID. The exit checkpoint succeeds and adding the reference under the tab fails. The SDK then resolves the parent and the second persistence succeeds.

**Effect** — A redundant checkpoint remains in global state after durable completion and competes for the new cap. This is a pre-existing leak outside the truly parentless branch.

**How confirmed** — Only the first attempt supplies the sequence-bounded removal callback. Failure skips it. The remap retry passes no callback. Resolution between the terminal status change and the delayed exit can also leave the old tab in the exit snapshot (agent-process-manager.service.ts:4612–4626).

**Smallest fix** — Share the exit checkpoint promise and sequence for that run and turn with the resolved-parent retry. On durable success remove through that sequence. Use the current parent for a matching delayed exit. Avoid unconditional deletion or reading the latest sequence after persistence, which could target a later turn.

### 4. Moderate — a rejected tick can recreate a cleaned checkpoint

**Location** — cli-agents/agent-output-journal.service.ts:176–190, 217–231, 315–324, 330–339.

**Trigger** — A dirty tick awaits storage. Exit clears dirty and queues cleanup. The older update rejects, so its catch calls markDirty again. The queued cleanup succeeds. With the exited record still tracked, the next tick reads its output and writes it again.

**Effect** — A checkpoint survives with no further exit to remove it. This is a defect in discard's pending-write guarantee if a failing tick is supplied. I found no ordinary path that starts a tick for a permanently parentless lane after the patch. The same race is reachable on the existing parented path when the exit checkpoint and sequence-bounded removal succeed after the failed tick, including a tick started by the new adoption mark.

**How confirmed** — The per-ID chain serializes storage operations but the synchronous dirty clear precedes the rejection. The catch restarts the timer. readOutputForPersistence at agent-process-manager.service.ts:3285–3296 accepts terminal records. The queued-write test at agent-output-journal.service.spec.ts:241–248 calls checkpointNow, which disables retry.

**Smallest fix** — Invalidate pending tick retries at discard and checkpointNow, for example with a per-ID generation checked in the catch. Preserve later turns' marks. Test with a deferred rejecting tick, successful cleanup and one more tick.

## Checked and correct

Paths above are relative to libs/backend/cli-agent-runtime/src/lib unless another backend library is named.

- **Readers and identity.** Both production restore callers use getCliSessionsForRestore(sessionId) and pass that parent to restoreAgents (rpc-handlers/src/lib/chat/session/chat-session.service.ts:2933–2943, 3014–3018 and handlers/session-rpc.handlers.ts:1615–1618, 1694–1712). The manager skips existing and foreign live records before reading by reference ID at 2590–2608. gateResume at 1270–1272, 1327–1339 can consult a parentless checkpoint if a live registry record exists. That read is real. The record already provides accumulated segments and stdout. The journal copies those same buffers. The segment cap stops appending instead of evicting earlier changes (agent-output-buffer.service.ts:110–118, lane-resume-gate.ts:361–377). No standalone recovery lookup by SDK ID was found.
- **Named lanes.** The account registry is independent. The manager awaits persistReference at 1668–1684. auth-providers/src/lib/accounts/claude-named-account-persistence.ts:182–195 and lane-resume-gate.ts:258–285 link and validate a binding by SDK session. They do not restore output. agent-events.ts:595–615 returns for both named and unnamed parentless lanes. The profile registry's handle registration also goes through the manager, including apps/ptah-electron/src/services/review/review-lane-gateway.ts:285–307.
- **Parent changes.** Blank IDs cannot be remapped. Tab resolution changes one nonempty ID to another without an event. Adoption requires an existing matching parent and a nonblank destination. Reversal restores the previous parent without emitting. Only kept adoption emits (manager:3142–3163, 3188–3252). Even an exit during provisional adoption therefore takes the parented branch. No live transition from absent to present that loses an output dirty mark was found. Discoverability is separate, as in finding 2.
- **Exit ordering.** Fresh admissions and reserved IDs use AgentId.create (manager:822, 2977–2979). Continuation clears the delayed exit, increments turnSeq and preserves ownership (3702–3712). The delayed event checks record identity and hasExited. The listener rejects different start times, live status and older turns (agent-events.ts:437–447). Tick enqueues all selected writes before yielding. A successful earlier write precedes discard, a later queued write follows it, and a later dirty mark survives. No supported case of discard deleting a needed newer checkpoint was found.
- **Storage.** di/register-agent-messaging.ts:112–128 uses global STATE_STORAGE. Electron registers it without a worker. In platform-electron/src/implementations/electron-state-storage.ts:186–213, 343–372 the synchronous mutations share one pending write and one flush for this batch. A failed flush rejects the batch and rolls back unchanged generations. Newer mutations survive rollback. After readiness, no await separates key selection from issuing all deletes. A lane starting during the flush gets a fresh ID. Even a later same-key update supersedes the deletion in memory and joins this or a later flush.
- **CLI.** cli-engine/src/lib/rpc/cli-host-profile.ts:41–46 disables this wiring through rpc-handlers/src/lib/host-profile/register-rpc-surface.ts:256–260. A direct sweep on platform-cli/src/implementations/cli-state-storage.ts:37–59, 74–87 would queue one full persist per key. All mutations happen up front, so an earlier snapshot can already contain later deletes. One rejection makes pruneExpired log and return zero while queued writes continue. Rollback is per key and generation. Zero would not prove that no keys were removed.
- **Tests.** Focused Jest on both changed specs passed, 2 suites and 75 tests. By inspection, reverting the wiring makes the parentless output assertion and reparent assertion fail (agent-events.spec.ts:1878, 1892). Removing cap enforcement with the constant retained yields zero instead of five deletes. Sequential deletes with the cap retained stall at the first mocked promise. A full journal revert removes the imported constant and discard API. With the API retained, a no-op discard fails the stored and queued cases, but passes the empty case. The queued test does not exercise rejection.

## Limits

Read-only source review plus focused Jest. I did not mutate or revert the fix to execute negative tests, run a host, inject disk failures, or inspect personal state or logs. The interleavings are code traces. The reported sizes, orphan counts and actual checkpoint ordering were not independently verified. No dedicated CLI code-review skill was listed in the workspace skill catalog.
