# Re-review of the batch 2D fix round

Verdict: **APPROVED**. No blocking or serious finding. One moderate and several minor points (below). They can go into the next round.

Method: read pi-composition.ts, pi-runtime.ts (open, describe, stop, close, dispose), pi-gate.ts, pi-protocol.ts catalog rules, pi-tools.ts, the diffs of pi-worker.ts, pi-connection.ts, pi-prompt.ts, pi-inference.ts, pi-isolation.ts and provider-session-composition.ts, and the specs that the report names. I did not run jest (the coordinator runs the checks).

## The 11 items

| # | Item | Fixed | Test proves it | Note |
| --- | --- | --- | --- | --- |
| 1 | H-S1 stopping, bound waits, old worker | Yes | Yes. `recovers after unconfirmed shutdown without restoring old authority` (pi-composition.spec.ts:511) re-enables, opens a new worker, then drives the OLD operation through gate and inference: both refused. `bounds stop waits...` covers 10 s, signal and dispose | Old worker: frames are ignored once `closing` (pi-runtime.ts `receive`/`handle`), `active(op)` needs the live `processGeneration`, a late `closed` event is dropped by the generation check in `lifecycle`. See finding M1 for a side effect |
| 2 | H-S2 userData canonical once | Yes | Yes. linked parent accepted, linked `pi` folder refused | `realpathSync` throw makes `generation()` return undefined without a log (minor m5) |
| 3 | W-S1/W-M6 shared catalog rule | Yes | Yes. Full production catalog, 3 profiles x 2 prompts, real SDK declarability | See "Item 3 analysis" |
| 4 | H-M1 one PiGate per turn | Yes | Yes. Replay across mode change at the gate port | See "Item 4 analysis" |
| 5 | H-M2 failed reopen keeps lease | Yes | Yes. `keeps a lease through failed idle reopen after describe` | Retained only if the owner is alive, the chat map still holds the same record and the enabled generation is unchanged (pi-composition.ts catch block). Disable, owner loss, stop and mode change are not touched by the failed open. A first open still calls `close(id)` |
| 6 | W-M1 duplicate tool IDs | Yes | Yes (worker and runtime message) | Detected at `message_end`, before execution starts; `invoke` reads the raw args by call id and `active()` refuses once `duplicateToolId` is set |
| 7 | W-M2 describe deadline | Yes | Yes (timer, slot freed, consent outside) | Consent (`source.authorize`) runs before `runtime.open`, so it is outside the 30 s timer. The timer covers skills and `bridge.list()` only. A late describe cannot publish: `abort.throwIfAborted()` follows each await |
| 8 | W-M3 one 'closed' | Yes | Yes (throws and no-throw variants, late exit) | Every `notify('closed')` goes through `closeReported`. `!child` close path: see "Close path" |
| 9 | W-M4 named budget | Yes | Yes | Calculation in the report is right: 16 x 16 MiB / 4 MiB. The message is set in `terminalError` only for `turn-traffic-limit` |
| 10 | W-M5 maxTokens clamp | Yes | Yes | Transform on the `open` schema in pi-protocol.ts; applied on both sides of the channel |
| 11 | Minors | Mostly | Yes for a, b. c: see m4 | |

## Item 3 analysis (catalog rule, local `$ref`)

- Recursive reference: `declarable` only checks that `#/definitions/<name>` exists as an own key of the root. It never follows the reference, so a cycle cannot loop. The zod `schemaNode` recursion walks a JSON tree, which has no cycles.
- External reference or missing target: refused by string shape and `hasOwn`. `~0`/`~1` escapes do not match the regex and are refused.
- Hostile `__proto__` key: `Object.hasOwn`, `Object.fromEntries` and `Map` are used, so no prototype write. Not a problem.
- Alias mapping: new alias names avoid every real property name (`hasOwn(properties, safe)`) and earlier aliases, so an alias cannot shadow a real property. The decoder refuses a real unusual name sent without its alias. `required` is forwarded through the alias map. Unusual names inside `definitions`, `anyOf`, `oneOf`, `allOf` or `additionalProperties` are not remapped; `declarable` refuses them, so the entry is skipped on the host and refused on the worker the same way (one rule on both sides).
- Gate: arguments are decoded and then validated with `validateNativeArguments` against the native definition, not against the `$ref` schema, so a `$ref` cannot loosen validation.
- Residual (minor m6): `$id`, `$anchor` and `$dynamicRef` are not refused. Source is the host's own native bridge, so this is not reachable by the worker. Cheap to add to the rule.

## Item 4 analysis (gate per turn)

- Created lazily on the first call (`live.gate ??=`), cleared on `turn-ended` and `turn-stopped`. Stop takes effect at once: `turn-stopped` clears `live.turnId`, the closure then returns undefined, in-flight calls are denied.
- Mode change: `permissionChanged` aborts the old controller (in-flight calls) and builds a new bridge. The gate reads `chat.mode` and `chat.revision` on every check, so approvals taken before the change are refused at the commit (`revision` compare, and `laneState` returns `mode-changed`). The test covers a round trip plan to ask.
- Approvals sink: passed per call (`op.request.approvals`), not stored in the gate. Abort: `op.signal` combined with the per-live controller per call, owner signal as lifetime.
- The closure uses `op.turnId` of the first call. This is correct as long as every turn ends with `turn-ended` or `turn-stopped`. `finish()` emits `turn-ended` unless `cancelling`, and `interrupt()` emits `turn-stopped` first, so both paths clear it. No gap found.

## Close path without a child (`!this.child`, pi-runtime.ts `close`/`open`)

`close()` sets `closing` and aborts `opening`. `describe()` rejects through the race (`cancelled`), so a hung describe cannot block it. `open()` catch (`!this.child`) retires the slot, notifies `closed` once, resolves `closed`, and closes the journal only if it was acquired. Between `journal.create` and `spawn` there is no await, so no window exists in which a close arrives with an acquired journal and no child. `spawn()` throwing takes the same path. Repeated `close()` returns the settled promise. It settles in every case I traced.

## New findings

### M1 (moderate) An unconfirmed stop wedges the same run ID in the same runtime

- Where: pi-runtime.ts `stop()`/`unconfirmed` (never calls `this.retired()`), and `PiChatRuntime.open` (`await stopped` then `requireState(!this.sessions.has(runId))`).
- Trigger: a worker does not exit after kill (or `kill()` throws), and the runtime is not disposed (idle release or a stop of one chat).
- Effect: `closed` rejects, the lifecycle `closed` event closes the chat, but the session stays in `sessions` until a late exit. Every later `open` for that run ID rejects (first on the rejected `stopping` promise, which is not caught, then on `has`). The user gets only the generic open failure until the child exits or Pi is disabled and enabled (a new runtime). Security is not affected (safe direction).
- Fix: in `unconfirmed()` call a retire that removes the entry only when it is still this session (identity check in the `retired` callback, so a late exit cannot delete a replacement); in `PiChatRuntime.open` use `await stopped.catch(() => undefined)`.

### Minor

- m1. pi-prompt.ts `readPiRules`: `lstat` plus `realpath` check, then `readFileSync` follows a path that could be swapped in between. The workspace is registered and trusted, so low. A read error (EACCES) fails the whole describe with the generic tool message, and a file over 1 MiB is skipped silently. Suggest: open with `O_NOFOLLOW` and log the skip.
- m2. pi-prompt.ts `shorten` marker says "Read CLAUDE.md with the read tool" also for the `apps` profile, which has no read tool. Role truncation (`'Role instructions shortened.'`) is silent: no log, and a role without headings is dropped to the marker, which may remove restrictions the role carried. Log it like the workspace case.
- m3. pi-prompt.ts `serializePiFirstRequest` estimates the built-in coding tools with `description: name` and plain schemas. The real SDK definitions are longer. The 30 percent margin covers tokenizer drift, not this gap, so a small window could pass the host check and still fail at the provider. Not verified against the SDK text; check once.
- m4. provider-session-composition.ts (setSessionPermissionLevel wrapper): `piRuntime.permissionChanged` runs after the adapter applied the change and is not guarded. If it throws (bridge creation), an applied change is reported as a failure, which is what item 11c wanted to avoid. It forwards the requested `mode`, not the returned `applied` value. Wrap in try/catch with a warn, or revoke the Pi chat on failure.
- m5. pi-connection.ts `files()`: `realpathSync(userData)` throwing (missing folder) makes `generation()` return undefined with no log; Pi appears disabled without a reason.
- m6. pi-protocol.ts `declarable`: also refuse `$id`, `$anchor`, `$dynamicRef`, `$recursiveRef` (see item 3).

## What I did not check

- No jest, tsc or eslint run by me. I read the reported results only.
- pi-history.ts, pi-consent.ts, pi-operations.ts and the other not-changed Pi files; the pi-worker.ts body outside the diff; the real SDK sources (event order `message_end` before `tool_execution_start`, the `isMcpInputSchemaDeclarable` source). I relied on the worker spec for those.
- Rest of the pi-connection.ts diff (consent commit retry after failure, `revoked` flag): read only the visible parts; the change of `commit` to clear `failed` on a good write means a later enable rewrites a state file that failed to load. This looks intended but I did not trace all callers.
- Real process, packaged app, Windows and macOS behavior.
