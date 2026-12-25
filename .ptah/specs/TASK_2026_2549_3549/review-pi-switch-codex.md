# Pi switch removal review

I reviewed the uncommitted diff and traced the Electron and Angular code. This was a static review. I did not run tests or the app.

## High · An uncommitted model can replace the saved one

**High confidence.** `apps/ptah-electron/src/di/pi/pi-composition.ts:982-988` and `libs/backend/platform-core/src/file-settings-manager.ts:254-282`.

After confirming model A on disk, the adapter trusts whatever the in-memory store returns for 250 ms. Starting a save puts B in that store immediately. A chat opened during the write can select B at `pi-connection.ts:566` even if the write later fails. Rollback sends no change event. A missed external edit has a second symptom. After the timeout the first read can return B from disk and the next read returns old A from memory.

**Smallest fix** — Cache the confirmed selection itself. Recheck disk when the in-memory value changes and invalidate the cache on events. Test a pending replacement that fails and two consecutive reads after a missed external replacement.

## High · A failed consent write blocks local recovery

**High confidence.** `apps/ptah-electron/src/di/pi/pi-connection.ts:322-328,397,842-848,916-946` and `apps/ptah-electron/src/di/pi/pi-settings.ts:135-143,189-196,289`.

After a consent write fails during rotation, generation stays off. Even after storage recovers, the key can be present and settings can say Ready. The failure flag prevents creation of the local catalog. Both loading models and saving the local choice then return stale before reaching the write that would trigger the retry. The former switch could trigger that retry independently. The test at `pi-connection.spec.ts:644-659` bypasses the form by writing the selection directly.

**Smallest fix** — Retry the failed consent commit on an explicit model load or save before asking for the catalog. Keep Pi unavailable and report the storage error if retry fails. Exercise recovery through the settings handler with a local model.

## High · A malformed selection keeps live grants active

**High confidence.** `apps/ptah-electron/src/di/pi/pi-connection.ts:294-310,509-520,842-848,895-897` and `apps/ptah-electron/src/di/pi/pi-composition.ts:865-866`.

Replace a valid selection with an empty object in the settings file. The settings parser rejects it, but the non-null check keeps the generation alive. The watcher leaves the live chat running and its grant still passes the current-chat check. Window capture also remains enabled. The probe at `provider-session-composition.ts:1074-1076` returns PI_ON_STATUS, which counts as configured at `libs/frontend/core/src/lib/services/providers-settings-state.service.ts:815-822`. A new chat cannot parse that same choice.

**Smallest fix** — Share the selection parser across generation, capture and settings. Treat a malformed value as absent for runtime purposes and show stale in settings. Preserve existing live-chat behavior for a valid model replacement.

## Medium · External removal can leave the form reporting a stale choice

**High confidence.** `apps/ptah-electron/src/di/pi/pi-settings.ts:122-138` and `apps/ptah-electron/src/di/provider-session-composition.ts:1157-1160`.

Saving in the app caches the choice in `libs/backend/settings-core/src/reactive/reactive-settings-store.ts:41-47,77-80`. After another program removes it, the file-backed connection sees no choice and shuts down. The form then consults the separate cached value to distinguish missing from malformed. It can report stale on reopening while the card offers first-time setup.

**Smallest fix** — Return presence and the parsed choice from one file-backed read. Use the shared store only for writes here. Test an in-app save followed by external deletion and a settings read.

## Medium · A lost save reply leaves the form showing the old state

**High confidence.** `libs/frontend/chat/src/lib/settings/providers/pi-settings.component.ts:287-296,322-337` and `pi-settings.component.spec.ts:318-329`.

If the host saves the first model but the RPC reply times out, Pi becomes active while the form still says to choose a model. The old switch read back the setting after an uncertain write. The remaining failed-write test clicks Withdraw, so it misses this case.

**Smallest fix** — On a rejected save, read back the current state, preserve the draft and focus, and offer retry if verification fails. Test a committed save with a lost reply and a rejected write that leaves the old choice intact.

## Low · The generation test promises a change on every save

**High confidence.** `apps/ptah-electron/src/di/pi/pi-connection.spec.ts:278-292,644`.

The test removes the choice before saving again. A direct replacement retains the generation because `pi-connection.ts:302` only assigns one when absent. The rotation test also still describes an explicit re-enable.

**Smallest fix** — Name the tests after removal and re-save. Add an assertion that a valid replacement keeps the current generation and live grant.

## Verdict

Request changes. Fix the selection cache, malformed-choice handling and local recovery before merging.

## Coordinator response

All six findings are confirmed.

- **Uncommitted model:** fixed. The adapter keeps the value read from the file, and reads the file again when the value in memory changes. Tests cover a write that is not finished and a missed external replacement.
- **Failed consent write:** fixed. Loading models and saving a model retry the write first. After a recovery every connection must ask again, because key changes were not recorded while the write failed.
- **Malformed selection:** fixed. One parser decides for the generation, the window capture and the settings. A malformed value stops the live chats and shows as stale.
- **External removal:** fixed. The settings read existence and choice from the same file-backed read.
- **Lost save reply:** fixed. The form reads the state back and keeps the draft. If the check fails, it offers a reload.
- **Test names:** fixed. A new test asserts that a valid replacement keeps the generation and the live grant.

The visual check found one more defect: after the first save the Pi card said "Not installed" until a manual check. The page now reads the route again.
