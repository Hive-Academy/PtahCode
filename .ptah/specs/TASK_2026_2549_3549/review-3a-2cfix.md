# Review 3A and 2C fixes

Part 1 (batch 3A, Pi connection): REVISE (0 Blocking, 1 Serious, 4 Moderate, 3 Minor)
Part 2 (2C fixes): APPROVED (0 Blocking, 0 Serious, 0 confirmed Moderate, 2 Minor, caveats under "Not verified")

Line numbers refer to the working tree. `pi-connection.ts` is under `apps/ptah-electron/src/di/pi/`.
Focused run: `pi-connection.spec.ts` and `pi-gate.spec.ts` pass (96 tests). That is the only check I ran.

## Part 1. pi-connection.ts

### Consent model, as traced
- Grant = source, connection, origin, endpoint, endpointRevision, keyRevision, consentRevision (`:57`). `valid()` (`:376`) recomputes the destination, compares origin and endpoint, and compares the slot's random keyRevision with the current presence. `grants.current` goes through `currentChat` and `valid` on every call (`:446`, `:636`).
- `send` runs `describe` first (`:663`), then `sendWithConsent`. That function calls `requireGrant` before the key read, then again after `await getCredential/getProviderKey` and before `fetch` (`pi-consent.ts` around `:193`), and compares the lease signal identity. So key change during a dialog, between check and send, URL change and delete-and-recreate (when `createdAt` exists) are all caught. A key event revokes synchronously and aborts the lease.
- Dialog: a key or URL change during the dialog withdraws (`candidate()` calls `resolve` calls `valid` calls `withdraw`), which calls `cancel` and aborts the dialog signal. The `confirm` post-check `candidate(input)?.grant !== grant || !valid(grant)` closes the answer-after-change window.
- Re-entrancy: `revoke`, `close`, `cancel` and `shutdown` delete from a Map while iterating that same Map. That is safe in JS. `refresh` and `withdraw` iterate copies. `updating` makes `generation()` return undefined without recursing into `shutdown`. I found no infinite loop and no lost revocation. `invalidate` returns early under `failed`, but `failed` already ran `shutdown`.
- runId and resume: `runId = input.sessionId` (`provider-session-open-request.ts:142,215,441`). A resumed chat gets that id from the persisted `providerSessionExecution.sessionId`, and `storedBinding` refuses a mismatch (`provider-session-chat-host-ports.ts:104-116`). The workspace path comes from the same seed. So runId and workspacePath are stable across a restart and `ownerId` matches. I found no always-failing resume in the traced path. `remember()` and `close()` have no caller yet (2D wiring), so the saved-chat file is never written today. That part is untestable end to end (see Not verified).

### Serious

**S1. Any unrelated secret write revokes every Pi grant and kills running chats.**
- File: `pi-connection.ts:327-336` (`changedSecret`), deliberate per spec `pi-connection.spec.ts:461-477` ("unknown").
- The only exemption is the direct Anthropic key when no slot is tracked (`:334`). For any other key that is not a tracked slot, `changed` is undefined, so `invalidate(states)` runs for all tracked slots. That gives them new keyRevisions, `revoke`s all grants, closes all live chats (aborts leases mid-stream) and writes the ledger.
- Scenario: a Pi chat is streaming. The user saves a web-search key, a decision-model key, a machine token, or a key of another provider (all go through `ISecretStorage.store`; see `web-search-rpc.handlers.ts:132`, `decision-model.keys.ts:105-136`, `machine-token-store.ts:166`). The Pi stream ends with `source-changed`, the pool snapshot fails `assertCurrent` with `pi-source-changed`, and the next open asks for consent again for every connection.
- Impact: visible failures on a likely path. It is fail closed, so this is not a leak.
- Smallest fix: treat an event as relevant only when its key is a tracked slot key, or a key that starts with `PROVIDER_KEY_SECRET_PREFIX` or equals the direct key. `ElectronSecretStorage` already emits one event per key for prefix deletes (`electron-secret-storage.ts` `deleteKeysWithPrefix`), so the presence comparison on the line below is enough for those. Drop the "unknown key revokes all" branch. Keep the `bulk` flag.

### Moderate

**M1. The key can be read after it changed and before the change event fires.** `ElectronSecretStorage.store` sets `this.secrets = next` inside the queued write, but `fireChange` runs only after `await enqueueWrite` returns (`electron-secret-storage.ts`, `store` and `storeProtected`; `delete` fires inside the write, so only store, storeProtected and prefix delete are affected). A `get` that resolves in those microtasks returns the new key while the old grant still passes `requireGrant` (second check at `pi-consent.ts` ~`:193`). The new key then goes out under the old consent (same destination, so the exposure is limited to "key not seen in the dialog"). The window is a few microtask ticks. Smallest fix: fire the event inside the write callback right after `this.secrets = next`, which does not change the API or decision 32. Or, in Pi, read presence/revision after the key read and compare a counter captured before it.

**M2. Two chats on one new connection share the first chat's dialog and abort signals.** `authorize` joins an existing `asks` entry (`:566-585`). The pending signal of that ask contains only the first chat's `attempt`, `owner` and `signal`. Chat B's own signal is not part of it. If chat A closes (`close()` aborts `opening`), A's window navigates, or A's turn is cancelled, the shared ask is aborted and chat B gets `false` although its window and turn are alive. The dialog also appears only in A's owner window. B can retry; there is no deadlock, and no stuck state. Smallest fix: when joining, keep waiting for the ask but on `false` re-run `authorize` once if B is still live, or start a new ask owned by B.

**M3. `failed` is a process-lifetime latch, and read-only `selection()` can set it.** `revisionFor` (`:337-353`) writes the ledger for a first-seen slot. `selection()` is called by the pool for preflight and `assertCurrent`. A transient failure (full disk, a lock) in `commit` then sets `failed = true`, runs `shutdown`, and `generation()` returns undefined until the app restarts (`:256-257`). Live chats die and Pi disappears. The spec asserts this as intended (`:486-500`), but the trigger includes a read path. Smallest fix: do not persist a slot record from `selection()`; keep the slot in memory (it is already re-derivable) and persist it only with the next grant commit. Optionally retry after a failure with a backoff instead of a permanent latch.

**M4. Hand-edited connections without `createdAt` cannot be told apart after delete and recreate.** `destination()` stamps `hash([apiRoot, createdAt])` (`:370`). The isolated dev seed in `batch-3a-report.md` has no `createdAt` (`CustomProviderEntrySchema.createdAt` is optional, `provider-registry.ts:421`). Recreating such an entry with the same id and URL gives the same endpointRevision. The key slot still changes through its own events when the user re-enters the key, so the practical exposure is small. The fix is to require `createdAt` for a Pi connection, or to include the entry's other fields in the stamp.

### Minor
- `pi-connection.ts:334-335` and decision 32: residual window is wider than "crash". Any key change while the app is not running (restored or edited `secrets.json`, another instance on the same userData) leaves old consent valid because startup compares presence only (`:677-679`). Accepted by decision 32; the report should state this wider case.
- `valid()` calls `ports.connections.get`, which calls `CustomProviderStore.list()` and `load()` (re-reads settings and rewrites the shared registry cache, logs dropped entries) on every `grants.current` (twice per send and per `describe`). Cost and log noise only.
- `remember()` returns false forever if an existing file differs (`:626`) with no log of the reason; a resume after a `runId` or workspace change fails silently as "unavailable".

### Five questions (Part 1)
1. Silent failure: `remember` false is silent (Minor). `present()` returns false on any storage error, which fails closed.
2. Unexpected user action: saving any other secret kills Pi chats (S1). Closing the first of two chats refuses the second (M2).
3. Wrong answer rather than error: key replaced inside the M1 window; recreated connection without `createdAt` (M4); key changed while the app is closed (decision 32).
4. Dependency failure: ledger write failure latches Pi off (M3). Missing `getValueProtection` means no slot is ever present, so nothing activates (checked, fail closed). Dialog port returning undefined refuses.
5. Missing: no caller of `remember`, `close`, `forget` in the app yet (2D). If the pool re-acquires a chat in the same run with a `nativeSessionId` while the `live` entry has none, `candidate` refuses (`:466-471`). 2D must call `remember` before that.

### Isolated dev settings
With the seed in the report the first use reaches `resolve`: the entry parses (lane `openai`, loopback URL matches the binder regex, `createdAt` optional). `revisionFor` creates the slot and writes the ledger. The user must have stored the key for `studio` first (otherwise `present` is false and `selection` is undefined). The first send still needs the native dialog via the 2D `dialog` port; without it `authorize` returns false by design. Writing the `studio` key before any slot exists causes no revoke (`invalidate([])` returns). OK, subject to M4 for the missing `createdAt`.

## Part 2. 2C fixes

| Finding | Status | Evidence |
| --- | --- | --- |
| S1 folder compare | Fixed | The card folder is the realpath. `beginSpawn` (`agent-process-manager.service.ts:1045`), `doSpawn` (`:1304`) and the namespace builder (`:1264`) use `card.folder`. `runSdk` compares `piFolder(options.workingDirectory)` to `card.folder` (`:1391`). Resume without a folder defaults to the card folder (`:647`; `previewPiLane` uses `info.workingDirectory`, `:561`). |
| S2 host choices | Fixed | `rejectPiHostChoices` (`agent-spawn-environment.service.ts:169`) blocks accountSelection, nativeConnectionId, force, attachMcp, phase, skills, routing fields, `options`. The enriched pass blocks them again on the manager side. The eight allowed options are frozen on the card and compared at admission (`:619`), after the memory wait (`:1103`), at launch (`:1333`) and in `runSdk` (`:1397`). I checked all `SpawnAgentRequest` fields. The remaining uncompared ones are `taskKind` (telemetry), `parentLevel` (compared with chat mode in `resolveCliLanePolicy`) and `parentSessionId` (owner check). |
| M1 stale context | Fixed | Watchdogs (`:1059`, `:1111`), memory wait (`:1100`), `failSpawn` (`:1129`), `runSdk` (`:1412`), message routing (`:3944`) use `outsidePiCall`. |
| M2 raw ENOENT | Fixed | `piFolder` throws the fixed `PiLaneFolderError`. |
| M3 resume to fresh | Fixed | `previewPiLane` awaits `gateResume` for resume (`:597`); launch checks again. |
| M4 queued work and the turn | Fixed in the manager, depends on 2D | `withPiCall` swaps `check` to `lease` once the dispatch result has settled (`agent-spawn-environment.service.ts` `withPiCall`). Queued start (`withSpawnAdmission`), the `runSdk` gate and `piMessageChecks` all go through `call.check`. The lease re-checks the input snapshot and the presented card, and does not look at the worker signal (`pi-gate.ts` lease). Without a `laneState` port every delayed effect is refused as "approval revoked" (fail closed). |

Pi cannot start, resume or message a lane with values different from the card: target, owner, folder (realpath), instruction text (compared exactly, with the plan-mode prefix at launch), effective mode, network, resume target, adapter instance and the eight options are compared at preview, admission, post-wait admission, launch and the adapter call. The instruction is consumed once (`consumePiInstruction`), so a second launch from one approval is refused. Non-Pi callers: every new branch is guarded by `AgentSpawnEnvironment.piCall` or `pi`; `rawSessionId` falls back to `piCall?.ownerId` only after the existing expressions; `withSpawnAdmission` returns `run()` when no call was captured. The large formatting diff hides edits, so I compared the Pi-guarded logic only, not every non-Pi line.

### Minor
- `agent-namespace.builder.ts:1300-1310` and `agent-process-manager.service.ts:3838`: the model's `delivery` (`now`, `steer`, `queue`) passes through unapproved for a Pi message. `now` and `steer` interrupt the lane's current turn, but the card holds only the text. Put `delivery` on the card or force `queue` in a Pi call.
- `pi-gate.ts:144` (`laneState` is optional): if 2D omits it, every queued start and message fails with "approval revoked". Make the parameter required.

## Decisions 18, 19, 28, 29, 30
Consistent with the code read: 18 and 19 (mode on the card, checked equal at launch), 29 (lease instead of turn), 30 (host choices refused, eight options compared). 28: the `session-spawner` Pi code fails closed without `startApprovedChild` or `sendApprovedChild` (checked by skim of the diff with `-w`); I did not trace the child-session host.

## Not verified
- 2D wiring: no caller of `remember`, `close`, `forget`, `dialog`, `onDisable` or of the lease `laneState` port exists, so I could not check runId at the saved-chat write, nor who closes `live`.
- Whether the route resolution in `agent-namespace.builder.ts:700-770` can put `model`, `route` or `routingSource` into the request of a Pi spawn. If so, `checkPiOptions` or `rejectPiHostChoices(request, true)` would refuse every Pi spawn when a routing policy is configured. Fail closed, but it would block a feature; add a test with `readSpawnRoutingPolicy` set.
- Compared formatted `agent-process-manager.service.ts` with the working tree only for Pi paths, not with `.ptah/tmp/fmt/base.ts` line by line. Not run: 2C specs, type check, `pi-consent` specs, real Electron storage events.
- ElectronSecretStorage was read, not executed, so M1 is by code reading.
