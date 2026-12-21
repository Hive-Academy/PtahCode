REVISE

## Major

1. **A connection change can leave the old destination approved.** `apps/ptah-electron/src/di/pi/pi-composition.ts:764-765,834-836` watches file events but resolves destinations through the shared custom provider store. Change an approved custom URL through normal settings while a response streams. `file-settings-manager.ts:269-271` calls Pi's refresh before `reactive-settings-store.ts:77-80` publishes the new value. `pi-connection.ts:375,407-410,716` therefore revalidates the old entry via `custom-provider-store.ts:101-102,142-148` and the warm cache at `reactive-settings-store.ts:41-47`. Pi no longer listens for the later publication. The active request misses revocation. For an external edit that cache can stay stale even on later sends.
   Fix by making Pi's validated custom entry lookup read the same file-layer snapshot as its watcher. Test both normal and external URL changes with the cache already warm and assert the existing grant aborts immediately.

2. **A missed switch-off can survive indefinitely.** `apps/ptah-electron/src/di/pi/pi-composition.ts:760-765` delegates to a second cache. In `libs/backend/platform-core/src/file-settings-manager.ts:190-197,630-648`, a watcher error closes the watch. Write a valid false during backoff. Restart only subscribes, without rereading. With no further writes, even the heartbeat at `pi-runtime.ts:347-358` continues seeing true. Deleting the file or leaving malformed JSON also retains true at `file-settings-manager.ts:658-672`. A later valid event can recover a partial write. The new test at `pi-composition.spec.ts:1145-1169` covers only a delivered valid edit.
   Fix by reconciling after watch attachment and checking a fresh, validated Pi switch on admission and active rechecks. Treat absent or persistently unreadable settings as off for Pi. Keep other consumers' cache behavior unchanged.

3. **An unrelated save can undo a valid switch-off.** `apps/ptah-electron/src/di/pi/pi-composition.ts:764` relies on the manager's image. Write false externally, then save another setting before the 50 ms debounce expires. `file-settings-manager.ts:43,238-240,616-623,821-832` rewrites the whole old committed image with true. The reload sees an identical image and returns at lines 674-684. No shutdown occurs and even a restart reads true.
   Fix by reconciling external changes before merging queued writes, preserving a newer Pi switch when the write does not touch it. Test this sequence with the debounce held.

4. **A pending enable is visible before it succeeds.** `apps/ptah-electron/src/di/pi/pi-composition.ts:238,669,764` reads the optimistic value from `file-settings-manager.ts:190-192,233-243`. With Pi off and a saved selection, queue an enable behind another write and prepare a chat before persistence fails. Window capture and generation checks see true even though disk stays off. Rollback at lines 248-259 emits no event. Later checks can stop the chat, but admission already saw an uncommitted switch.
   Fix by requiring committed true to enable Pi. Keep off effective immediately. Test a blocked then rejected single-key write.

## Moderate

5. **Revocation during first open can strand the journal.** `apps/ptah-electron/src/di/pi/pi-composition.ts:606-620` has a remaining cleanup dependency on consent. Change the key after journal creation but before worker readiness. `pi-connection.ts:299-305,323-345` drops the live grant. The abort listener at `pi-composition.ts:623` is not installed yet. When the worker becomes ready, the missing-grant branch recomputes the binding via `pi-history.ts:933` and `pi-composition.ts:562-563`. `pi-connection.ts:682-691` throws. The session closes in finally, but deletion is skipped. A retry for the same chat hits the existing index at `pi-history.ts:1053`.
   Fix by retaining the fresh creation binding from `pi-runtime.ts:245-246` until remember succeeds. On failed handoff close and delete only that fresh journal, as the failed-open path already does. Keep late worker entries gated.

6. **Equal times can reverse real content order across providers.** `libs/frontend/chat-execution-tree/src/lib/builders/message-node.fn.ts:85-90` uses a stable sort, but its input is already grouped by kind. `libs/backend/agent-sdk/src/lib/message-transform/assistant-message.transformer.ts:136-170` emits complete blocks in content order with a shared index sequence and millisecond times. Text at index 0 followed by thinking at index 1 in the same millisecond now displays backwards. Tools already sorted last on ties. `builders.spec.ts:194-219` covers only thinking first.
   Fix by breaking time ties with the first source event's ordinal across kinds, retaining a fallback for missing events. Test both directions and an interleaved tool.

7. **A failed shutdown can pass.** `apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts:561-576` swallows a rejected close and tests only disappearance of matching binaries. If the main process crashes during shutdown and the helpers exit, the promise resolves and `run` marks exit passed. A surviving non-Electron tool is silently killed, with no check that it exited.
   Fix by retaining close errors through cleanup, checking main exit status and signal, and verifying termination of tracked survivors. Distinguish explicitly allowed background helpers from unexpected survivors.

8. **A late child can escape cleanup.** `apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts:532-543,557-575` only discovers group members while the leader is alive. A child created after the last sample and reparented before the next is invisible even if it retains the group. A detached child with closed pipes can remain after a passing exit check.
   Fix by tracking the launch in a dedicated process scope that survives reparenting and checking it is empty after cleanup. A confirmed private process group also needs to be followed after leader exit for children still in that group.

9. **Split output can print almost the entire key.** `apps/ptah-electron-e2e/src/specs/chat/pi-live.main.ts:108-129` keeps a detection tail but immediately forwards the first chunk. If all but the last byte appears in that chunk, those bytes reach the output pipe. The next chunk triggers redaction and the new leak marker too late to retract them.
   Fix by withholding potential matching suffixes until safe or suppressing main-process output while monitoring it. Test split raw and encoded synthetic values against forwarded bytes as well as the leak flag.

## Checks and limits

- The file manager races, fresh-open cleanup gap and split-output forwarding predate these edits. They remain relevant to the proposed switch-off, close and leak checks.

- I found no new foreign or stale terminal write path. `pi-runtime.ts:378,527-535,563-570` uses host operation identity. `pi-history.ts:1212-1216,1031-1034,692-696,757-764` checks writer, session, active turn, generation and pending receipt before writing. The consent-loss test at `pi-history.spec.ts:149-178` correctly rejects new entries.
- The switch and selection reads use the same Pi adapter. Electron starts the manager watch at `electron-settings-registration.ts:75-81`. Pi disposes its subscriptions at `pi-connection.ts:747-750`. Normal writes notify, identical disk echoes are skipped, and repeated off checks find no enabled generation.
- `pi-live.spec.ts:668-685,786-789` preserves earlier failures across a later successful scan. The result stores aggregates and source positions. I found no direct raw key write there. The disposable root is removed in finally on ordinary completion.
- Static review of the scoped HEAD diff and callers only. I did not run tests, type checks, builds, Electron, visual checks or live scenarios, access credentials, or observe actual watcher timing, output or process cleanup.
