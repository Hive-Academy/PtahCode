REVISE

## Disposition of the first review

1. **Closed for delivered address changes.** `pi-composition.ts:761-786,855-858` gives the connection lookup and watcher the same manager. `pi-connection.ts:375,407-410,716` revalidates against the new address during notification. `pi-composition.spec.ts:1200-1250` exercises both write paths with a warm shared cache. See the separate registry issue below.

2. **Closed for missed switch-off.** `pi-composition.ts:765-771` checks disk whenever the cached switch is true. Even without a watch event, a still-disabled file stops the next generation check, including the five-second heartbeat at `pi-runtime.ts:347-358`. This is detection on recheck, not instantaneous notification. The missing, malformed and unwatched cases are covered in `pi-composition.spec.ts:1252-1286`.

3. **Open, reasonable to defer for in-app changes.** An outside edit can still be overwritten before reload. Within the same manager, `file-settings-manager.ts:238-248,843-859` queues saves and advances the committed image before the next queued write. A later unrelated in-app save therefore preserves a successful in-app switch-off. Keep the external write race in the separate manager task and merge external changes before persisting unrelated edits.

4. **Closed.** With false on disk, an optimistic true cannot enable Pi. The strict checks at `pi-composition.ts:239,667,767-769` and `pi-connection.ts:269` need true from both sources. The test at `pi-composition.spec.ts:1264-1272` checks before and after persistence.

5. **Closed for consent loss during first open.** `pi-history.ts:1219-1221` returns the existing writer binding. `pi-composition.ts:607-619` saves it before close and deletes only a fresh journal. `pi-composition.spec.ts:744-771` changes the address before readiness and checks deletion and retry. Terminal writes still require the owning session and active turn and generation at `pi-history.ts:692-696,757-764,1212-1216`.

6. **Closed.** `message-node.fn.ts:89-127` uses the first delta or tool start position for equal times. `accumulator-core.service.ts:814-830` inserts after equal timestamps. `builders.spec.ts:194-235` covers both text/thinking orders and an intervening tool. Missing anchors sort last with stable ties.

7. **Partly closed.** `pi-live.spec.ts:583-604` now rejects an abnormal main exit, but still swallows a rejected close. A zero exit with a rejected close can pass. Preserve that rejection until cleanup finishes and rethrow it. The Git exception also needs the correction below. The repeated pass flag at lines 698-716 still preserves failures.

8. **Partly closed.** `pi-live.spec.ts:547-563` follows the group after leader exit. A detached descendant reparented between samples remains invisible. Lines 597-604 send kills without verifying disappearance. Recheck tracked processes after cleanup and document the unsampled case for this local test. Full containment would require an independent launch scope.

9. **Open.** `pi-live.main.ts:108-129` forwards a first chunk containing all but the final key byte. The next write flags the leak but cannot retract the prefix. `pi-live.spec.ts:745-746` resumes streams that already have listeners. Installed Playwright `coreBundle.js:9349-9356,44286-44296,8290-8305` reads both pipes by line and retains lines in RecentLogsCollector. A redacted second write followed by a newline leaves the prefix there. I found no proof of a disk copy or terminal print. Suppress monitored writes or hold possible matching suffixes until safe.

## New findings

### Major

**A refused send moves the host route across ACP-style providers.** `provider-session-chat-adapter.ts:402-425,472-493` supplies the proposed tab even for a reused process. `provider-session-chat-host-ports.ts:148-157,180-188` immediately overwrites the persistent tab and retains it on failed reacquisition of an already acquired session. With the session in A, send from B and refuse the prompt. `provider-session-turn-stream.ts:189-220,286-305` skips binding but never restores A. The adapter still resolves A while approvals and notices use B (`provider-session-approval-presentation.ts:168`, `provider-session-chat-host-ports.ts:238-245`). The mock in `provider-session-chat-adapter.spec.ts:620-648` misses the host mutation.

Use a temporary approval route during acquisition and admission. Clear it on every failure or release and commit the persistent route only on admission. Test with the real host map for reused, failed and restarted processes.

**Pi lookups can publish uncommitted changes to other providers.** `pi-composition.ts:780-786` constructs a CustomProviderStore over optimistic file values. Its `get` calls `list` and `load` (`custom-provider-store.ts:101-124,142-148`), replacing the whole shared registry at `provider-registry.ts:592-593`. During a pending custom entry edit, a Pi grant check can publish the draft. If persistence fails, `file-settings-manager.ts:241-264` rolls back only the manager. A non-Pi connection check can then use the failed address with the stored credential (`connection-check.ts:273-283`).

Extract the existing validation and duplicate filtering into a pure lookup for Pi, leaving global publication to the shared store. Test a pending rejected edit while Pi rechecks a grant.

### Moderate

**Unknown executables pass as Git.** `pi-live.spec.ts:566-571,591-604` substitutes `/git` for any failed executable lookup. A still-running child with an unreadable executable passes, and a failed kill is ignored. Only exempt a positively identified helper. Retry unknown identities until gone or fail, then verify cleanup.

**One transient read failure retires every active Pi chat.** An editor truncating and rewriting even an unrelated setting can overlap one frame. `file-settings-manager.ts:352-366` returns undefined, `pi-connection.ts:256-278` shuts down all grants, and `pi-composition.ts:205-216` disposes the runtime. A valid rewrite cannot resume those turns. In-app atomic rename avoids this ordinary truncation case. Distinguish unreadable from explicit off, pause authorization immediately and retry briefly before permanent retirement. Never authorize work while the value is unknown.

**Worker traffic drives synchronous main-process filesystem calls.** `pi-runtime.ts:321-331` checks generation before decoding up to 16,384 frames per second per session. `file-settings-manager.ts:354-362` caches parsing by metadata but still performs a synchronous bigint stat and string construction per check. A burst on slow storage can stall Electron. Use watch invalidation and bounded periodic reconciliation for passive frames, retaining fresh checks at admission and before privileged actions. The cached-off path skips disk.

## Limits

Static HEAD diff and caller review only. I did not run tests, benchmarks, Electron or live scenarios, inspect credentials, or measure latency or process cleanup.
