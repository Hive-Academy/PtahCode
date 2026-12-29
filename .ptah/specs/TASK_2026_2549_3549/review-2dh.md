# Review 2D-H: Electron host of the Pi chat

Verdict: REVISE (0 Blocking, 2 Serious, 3 Moderate, 6 Minor)

Line numbers refer to the working tree (uncommitted). `pi/` is `apps/ptah-electron/src/di/pi/`.
Check run: one focused jest command on `pi-composition.spec.ts`, `pi-connection.spec.ts` and `pi-gate.spec.ts`: 3 suites, 115 tests, all pass. Nothing else was run (no build, no typecheck, no Nx).

## Serious

### S1. One unconfirmed worker shutdown latches Pi off until the app restarts
- File: `pi/pi-composition.ts:178-183` (`retire`), `:378` (`await stopping`), `:654` (`dispose`); `pi/pi-runtime.ts:837,1028-1033`; `provider-session-composition.ts:965-966`.
- Trigger: the user disables Pi while a worker is busy or its scratch cleanup fails. `PiLiveSession.close()` returns `closed.promise`, which is rejected when the kill deadline passes (`pi-runtime.ts:803-806`) or when cleanup fails (`:837`). `Promise.all([old.dispose(), releasePi()])` then rejects, and `stopping` stays a rejected promise.
- Effect: every later `open()` awaits that rejected promise at `:378`, jumps to the catch at `:580` and fails with the generic text "Pi connection needs your approval." (the initial value of `reason`). Re-enabling does not help: `retire()` replaces `stopping` only when a runtime exists (`if (old)`), and the runtime is created only after `await stopping`, so none is ever created. Pi stays unusable until the app restarts, and the message points at the wrong cause. At app exit the same rejection flows out of `dispose()` (`:654`) and out of `disposed = pool.dispose().finally(() => piRuntime?.dispose())`, so the shutdown chain of the whole provider-session composition rejects. With Pi off (the default) `stopping` is the resolved promise and nothing changes.
- Fix: make `stopping` never reject (`.then(() => undefined, () => { warn })`), bound the wait in `open` (race with a timer of about 10 s and with `signal`), and give a specific reason ("Pi is still stopping. Try again.") on timeout. `dispose` should also catch and bound its wait.
- Confirms the lead "open() awaits `stopping` with no bound", with a sharper form. With a live child the wait is bounded by the 2 s kill timer plus 1.8 s deadline. With `!this.child` (`pi-runtime.ts:848-850`) `closed` resolves only through the exit path, and I did not trace that path, so the unbounded wait stays possible there.

### S2. A userData folder behind a symlink makes Pi unusable (fail closed, no visible cause)
- File: `pi/pi-connection.ts:131-138` (`files().check()`), also `pi/pi-history.ts:680`.
- Trigger: `app.getPath('userData')` contains a symlinked ancestor, for example `/home` linked to `/var/home` (Fedora Atomic), a dotfile manager that links `~/.config`, or a symlinked config volume. `realpathSync(dir) !== dir` is then true for every call.
- Effect: `disk.read` throws, `load()` clears state and logs "Pi connection state unavailable". The first grant `commit` throws, sets `failed`, logs `PI_CONSENT_PERSIST_FAILED` and turns Pi off. The user sees "Pi connection needs your approval." and nothing explains why. History has the same check, so the journal fails too. This is a realistic Linux setup, and Linux is the only supported host.
- Fix: canonicalize `userData` once when the connection and history are created (`realpathSync(userData)`, then join `pi`), and keep the strict `realpath(dir) === dir` comparison against that base. Add a spec with a symlinked parent. Log a distinct reason code.
- Confirms the lead at `pi-connection.ts` 131-138.

## Moderate

### M1. `PiGate` is built per call, so its replay guard and the 4096-id cap never act
- File: `pi/pi-composition.ts:299-321` (`new PiGate(...)` inside every call), `pi/pi-gate.ts:142,185-189` (`seen`).
- The class comment says "one instance per host-admitted turn". With a fresh instance per call `seen` is always empty, so a hostile worker that repeats a `requestId` is not refused by the gate. Each repeat still passes the full policy and approval path, so there is no bypass, but the guard and its cap are dead code. Either keep one gate per turn (cache it on `live` and drop it at turn end) or dedupe `requestId` in the runtime and say so.

### M2. A failed reopen of an idle-released chat drops its lane lease
- File: `pi/pi-composition.ts:580-582` (`catch { close(id); ... }`).
- Decision 29 says an idle release keeps a queued lane instruction valid. If the user then sends a message and the reopen fails for any reason (model server down, consent dialog cancelled, window gone), `close(id)` deletes the chat record, so `laneState` returns `closed` and the queued instruction is revoked although the user did nothing that decision 29 lists. Only `close(id)` for a chat that never had a live session or that failed in a way that invalidates the grant should clear the record. Keep the record when `chat.live` was never set in this open and the owner is still alive.

### M3. The consent ledger is not written after `selection()` changes a slot, so a restart can revive an invalidated slot
- File: `pi/pi-connection.ts:347-355` (`revisionFor`, the `state.present !== present(state)` branch).
- This is the price of the 3A M3 fix and is small. When presence changes without a change event (an edited `secrets.json`), the slot gets a new in-memory `keyRevision` and the grants of that slot become invalid at once, but nothing persists that until a later grant or revocation. After a restart the old slot and the old grant load together and match again. Same residual family as decision 32; state it there, or let `refresh()` persist it (`revoked` is set by `revoke`, which covers the grant path, but not this slot-only path).

## Minor
- `pi/pi-tools.ts:187-190`: a catalog entry that fails validation is skipped with `console.warn(name)`. Confirmed, with low impact: the names come from the Ptah-owned list (third-party tools are out of scope, decision 6), so there is no injection or leak. It bypasses `services.logger`, repeats on every open, and `catalog.skipped` is never read by the host. A skipped lane or read tool makes the tool vanish without a trace for the user. `pi-tools.spec.ts:47` proves the production catalog skips nothing, so only a future regression triggers it. Log through the host logger and surface the count.
- `pi/pi-composition.ts:194` (keys under 16 characters): refuted as a defect. It matches decision 31 and `MIN_ECHO_LENGTH` in `pi-consent.ts:351`. The lead named `pi-connection.ts:194`, which is the dialog text. Residual: the journal and tool output redaction (`redactText`) use the same threshold, so a short local key that appears in a tool result or the journal is stored as is. Decision 31 only speaks of the echo scan; say in the decision that redaction has the same limit.
- `pi/pi-composition.ts:157,194`: `protectedValues` grows with each distinct key read until disposal. Small, but a long session with rotations keeps old keys in memory. The decision says disposal, so this is documented.
- `pi/pi-composition.ts:348-349`: `chat.stopped` keeps every stopped turn id for the life of the chat. Bounded by the number of stops.
- `provider-session-composition.ts:813-818`: now that `piRuntime` is always passed, every permission change for every provider calls `getPermissionLevel` once more after the apply. If that call ever throws, a change that was applied reports failure. Low risk (it is typed and exists on the adapter), but it is the one new code path on the default configuration.
- `pi/pi-connection.ts:257-258`: `generation()` runs `support()` on each call. It is called on every lease check and every `chatProfiles` read. Cost only, unchanged from 3A.

## Answers

### 1. Are 3A S1, M1-M4 and 1A M1, M2 fixed, and do the tests prove it?
- 3A S1: fixed. `changedSecret` (`pi-connection.ts:330-340`) returns early for an untracked key unless the event is bulk. Spec: the old "unknown" case was removed from the drop-all table (`pi-connection.spec.ts` around 503) and `f.rotate('unrecognized')` now precedes a send that still succeeds. Remaining by design: a bulk event drops everything.
- 3A M1: fixed. `afterChanges` (`:660-665`) waits one `setImmediate` after the key read. `ElectronSecretStorage.store` sets `this.secrets` and fires the event only through promise continuations (`electron-secret-storage.ts:141-145,162-169,191-197`), so one macrotask is enough. The test rotates after two microtasks, with the read pending, and expects `source-changed` and no fetch. Sound for this storage; a storage that fires after real I/O would not be covered, and the code comment says so.
- 3A M2: fixed. The loop at `:571-603` re-asks once in the joiner's own window when the shared dialog ends without an answer, and a real Cancel returns false for both. Two tests cover both outcomes. One side effect: if the first dialog times out (120 s), the joiner gets a second dialog. Acceptable.
- 3A M3: fixed. `revisionFor` no longer calls `commit`. A failed commit sets `failed`, and the enabled-setting watcher retries the commit on the next explicit enable (`:699-704`). The spec (`pi-connection.spec.ts` 475-546) proves the disable then enable retry. The "no write on selection" proof is the empty-folder assertion before `authorize`, which is indirect but correct.
- 3A M4: fixed. The stamp covers the whole stored entry (`:362-377`). The fields are user-editable only (`CustomProviderEntrySchema`, no timestamps that change at run time), so it does not cause surprise re-prompts. The spec adds a rename case.
- 1A M1: fixed. `retirePi` (`provider-session-pool.ts:327-333`) removes every Pi entry, running ones too, and `retire`/`revoke` call it through `bind(..., releasePool)`. `idle` is passed only for Pi `idle` and `evicted` reasons. Tested in the pool spec (`:861`) and with the real pool in `pi-composition.spec.ts:313`.
- 1A M2: mostly fixed. The pool spec adds a warm-entry mismatch, a run id and resume mismatch, and the idle versus tab-close case. The composition suite uses the real pool for disable, reopen and two chats. The `acquireForHistory` Pi path is now closed by `load: false` (`provider-session-composition.ts:671`) and I found no test that asserts the refusal.

### 2. Dispatch context and approvals
- Both Ptah dispatch paths run inside `AgentSpawnEnvironment.withPiCall` with host-approved values: `NativeToolBridge.list` (`native-tool-bridge.ts:497-511`) and `call` (`:672-680`, with `card` and `lease` for lanes, and `check: recheck`). `call` refuses a lane tool without a card and a card on a non-lane tool (`:662`). Native `read/bash/edit/write` do not use the Ptah dispatcher.
- The composition spec records `AgentSpawnEnvironment.piCall` inside the fake `agent.spawn` after an `await` and inside diagnostics, and asserts `ownerId`, `chatMode`, the exact card and a lease (`pi-composition.spec.ts:494-545,633`). An unwrapped path gives `undefined` and fails those assertions. Not covered by that probe: `ptah_agent_message` and `tools/list` (same wrapper in code).
- `previewLane` runs outside `withPiCall`: refuted as a defect. `previewPiLane` (`agent-process-manager.service.ts:523-612`) takes the owner explicitly, only reads host state, and does not read `piCall`. Its resume check uses a `piPreview` flag. It starts and sends nothing; the effect is only in `call`, which is wrapped.
- Distinct outcomes: `PiGate.call` throws `cancelled` for an explicit cancel, `denied` for a decline (`pi-gate.ts:271-274`), a plain failure for the 120 s timeout or an abort, and `composition.gate` keeps `PiGateRefusal.outcome` (`:335-339`). Nothing runs without approval: `prompt` with no sink is denied (`:217-223`), the plan mode check precedes the table, and the policy is checked again after the approval (`checkCommit` at `:281`, and again in `execute`). Tests: interrupt then late reply, oversized input before any request, cancel versus deny, mode round trip.

### 3. Can the key reach the worker, logs, journal, prompt or errors?
- Worker: no. The worker only gets the serialized body (`inference`, `:528-536`) and gets chunks back. The key stays in `connection.send` and its header. An echo of 16 or more characters in a response is refused (`pi-consent.ts`).
- Logs and errors: the host logger only gets fixed strings (`:182,189,483`), `piToolRefusalReason` forwards only public texts, and the open errors are generic. Worker stdout and stderr are drained and dropped (`pi-isolation.ts:70-71`).
- Journal and tool output: `redactText` replaces every key read in this process, if it has 16 or more characters. Shorter keys are not replaced (see Minor). The key only enters `protectedValues` after a read, so text written before the first send of a new process has nothing to replace, but then the key was not yet in play either.
- Prompt: not reached. The dialog shows the connection id and masked dots.

### 4. Session lifecycle
- Open: guarded by `opening` and `chat.live` (`:373-375`), `finally` clears `opening`, and the catch closes the chat. See M2 for the lease side effect, and S1 for the wait.
- Close, tab close: `release` closes the owner and the chat before the pool close. Normal turn end: the lease stays valid. Idle release: `closed` with `idle` keeps `chats` and `owners`, and drops only the connection record; a reopen needs a fresh `acquire`, and the owner window listeners are removed when the window goes (`abort` calls `revoke`).
- Crash: the worker exit runs `onExit`, emits `closed`, and the host drops its chat state. The pool entry stays and answers the next send with `begin() -> failure` (`pi-runtime.ts:906`). The adapter then releases it with the reason `broken` (`provider-session-session-controls.ts:256`), which reaches `release` again. One failed send, then recovery on the next. Not tested end to end.
- Disable: `shutdown()` calls `retire`, which closes every owner, aborts every live controller (pending approvals and tool calls), disposes the runtime and retires the pool entries. Race with an open in flight: the version check at `:418` and the grant check after `runtime.open` close the late session. Problem: S1.
- Permission mode change: `permissionChanged` bumps `revision`, aborts the old controller, builds a new bridge, and the old bridge denies (its controller no longer matches). Also covers a change while no worker is live (revision bump without a bridge). The adapter hook calls it for every provider and it returns at once for unknown ids.
- Shutdown: `pool.dispose()` first, then `piRuntime.dispose()`; rejection issue in S1.
- Leaks: owner window listeners are removed through `dispose()` on every `close`. Idle chats keep a small record. No timers survive: the approval timer is cleared in `finally`.

### 5. Behavior with the setting off
- `generation()` reads the setting first and short-circuits before `support()` and before any service resolve (`:206-210`). No file, process or import of the worker. `chatProfiles` leaves out `pi`. The Pi runtime entry exists in `runtimes` but throws `unavailable` on open. The pool changes act only for `profile === 'pi'`. `close(options?)` is optional.
- Deltas seen on the default path: `piRuntime` is now always passed from `bootstrap.ts` (resolves only the settings store, which is already used), the permission hook above, and `load: false` for the Pi entry. `esbuild.config.cjs` adds `utilityProcess` to the named export list, which only affects the bundle shim. I did not run the build, so I cannot say whether the named import resolves in the packaged main bundle.

## Leads, in short
| Lead | Result |
| --- | --- |
| `files().check()` and symlinked userData | Confirmed (S2) |
| `open()` awaits `stopping` without a bound | Confirmed, and worse: a rejection latches (S1) |
| Keys under 16 characters not redacted | Refuted as a violation of decision 31; the redaction limit should be written down (Minor) |
| Bad catalog entry skipped with `console.warn` | Confirmed, Minor |
| `previewLane` outside `withPiCall` | Refuted: a read-only preview with an explicit owner |

## Not checked
- `pi-prompt.ts` (the new section-preserving shortening), `pi-runtime.ts` and `pi-worker.ts` beyond the lifecycle and exit paths cited above, `pi-inference.ts`, `pi-consent.ts` beyond the echo and recheck lines, and the full text of the specs.
- The `!this.child` close path of the runtime (whether `closed` always settles).
- The packaged build, `app.asar.unpacked` resolution of `pi-worker.mjs`, the esbuild export shim at run time, a live utility process, the dialog and window events in real Electron, and Windows or macOS hosts (Pi is hidden there by decision 25).
- Typecheck and lint (the coordinator runs them).
- That the renderer approval card offers only accept and decline for Pi (I saw no session-wide memory in `provider-session-approval-sink.ts`, but did not open the card UI).
