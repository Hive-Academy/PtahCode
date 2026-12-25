# Review: live 2D follow-up (Part A runtime fixes, Part B live e2e)

Verdict A: APPROVED (no blocking or serious finding; 1 moderate, 4 minor)
Verdict B: REVISE (1 false-pass gap and 2 containment gaps; no confirmed key leak path)

Read only. No test, build or key file was touched. Everything below comes from reading `git diff` and the two new files.

## Part A

| Item | Fixed | Test that proves it | Note |
| --- | --- | --- | --- |
| M1 wedged run ID | Yes | `reopens after unconfirmed kill and ignores late exit of the retired child` (pi-runtime.spec.ts). Reopen starts during the kill window, the stale session `prompt` rejects, the late exit of the old child does not delete the new entry (a third `open` still fails because the fresh session holds the slot), and a late fault frame from the old child does not break the fresh one | See A-1 |
| m2 role/workspace marker | Yes | `Read CLAUDE.md before editing` asserted in pi-prompt.spec.ts and pi-composition.spec.ts; `PI_ROLE_TRUNCATED` log asserted | See A-4 |
| m3 first-request estimate | Yes, by constant | pi-prompt.spec.ts: estimate with reserve is `>=` the count from the captured real SDK POST, for 3 profiles x 2 prompts. This is the bound test | See A-3 |
| m4 permission notify | Yes | provider-session-composition.spec.ts (throwing `permissionChanged` leads to `revoke`, applied value is used) and pi-composition.spec.ts "revokes the live chat if its bridge fails..." (lease throws, owner disposed) | See A-2 |
| m5 userData log | Yes | pi-composition.spec.ts:488 | See A-5 |
| m6 `$id` etc. | Yes | pi-runtime.spec.ts: 4 keys refused by `validPiCatalogEntry` | See A-5 |

### M1 overlap question

Old session after an unconfirmed stop (`stop()` -> `unconfirmed()`):

- Send: `closing` is true and `unlisten()` ran, so frames from the old child are ignored (`receive`/`handle`); `prompt` and `send` of the old session reject (tested).
- Approve / use a tool: `active(op)` in pi-composition.ts:306 compares `processGeneration` with the live record, and the new session has a new generation (`++processGeneration`). The existing composition test (pi-composition.spec.ts:511) drives the old operation through gate and inference and both refuse. The old worker is therefore unable to get a host approval or an inference call.
- History: `closeJournal()` runs inside `unconfirmed()` and `journalClosed` makes the late exit a no-op, so it cannot close the journal the new session opened for the same native id. `storeEntry` appends are guarded by `this.turn !== turn` (turn is cleared in `finish`), so only an append already awaiting at the moment of stop can still land. See A-1 for that narrow window.
- Delete the new entry: no longer possible. The `retired` callback in `PiChatRuntime.open` deletes only when `sessions.get(runId) === session`. The `closed` lifecycle event of the old session is emitted once (`closeReported`) and is dropped by the generation check in pi-composition.ts:379.

### Findings A

**A-1 (moderate) An unkillable old worker is never retried and its already-approved work can finish.**
- File: pi-runtime.ts:818-833 (`unconfirmed`), `dispose` at pi-runtime.ts:1117.
- Trigger: `kill()` throws or the child ignores it. Now the session is retired at about 3.8 s and a second worker starts for the same run ID.
- Effect: the old process stays alive with no further kill attempt. `PiChatRuntime.dispose()` only iterates `sessions`, which no longer holds it, and `close()` of the old session returns the settled rejected promise. A tool call the host approved before the stop can still complete inside the old worker (file write, bash). The host ignores its result, but the side effect on disk happens. The in-flight `journal.append` window mentioned above also remains for a run resumed with the same native id (two writers to one history file, for the length of one append).
- Fix: keep the retired child in a runtime-level set and send it one more kill from `dispose()` (and from the next `open()` of that run). Log a fixed code when the retire happens. Optional: make the old append check `journalClosed` after its await.

**A-2 (minor) The permission wrapper can still fail open on an unexpected return value.**
- File: provider-session-composition.ts, in `setSessionPermissionLevel` (`const mode = result ?? requested`).
- Trigger: the adapter returns a truthy value that is not one of the four modes (a future change from `Promise<void>`; the type is void today in provider-session-chat-adapter.ts:690).
- Effect: the `if` is false, `permissionChanged` is not called, and the Pi chat keeps its old (possibly more permissive) mode while the adapter reports the new one. Before this change the requested mode was used.
- Fix: `const mode = isMode(result) ? result : requested`.

**A-3 (minor) The m3 reserve is a hard-coded constant (432 small, 560 other).** pi-prompt.ts, end of `serializePiFirstRequest`. It is checked only against the pinned SDK fixture in the spec. A Pi SDK bump that lengthens tool descriptions fails the spec only if the spec still runs against the new SDK text; say so in the comment, or derive it in the spec. The margin of `/ 1.3` still applies on top.

**A-4 (minor) Role truncation text.** pi-prompt.ts shorten marker `Ask for the complete restrictions before taking action.` sends the model to ask a user who cannot see the dropped text. A role without headings is still reduced to the marker. The log (`PI_ROLE_TRUNCATED`) is not de-duplicated per chat like the workspace one (pi-composition.ts, `state.warned`), so it repeats on each open.

**A-5 (minor) Small side effects.**
- pi-connection.ts:131-137: `PI_USER_DATA_UNRESOLVED` is logged on every `generation()` call while the folder is missing (the failed construction is not cached; pi-composition.ts:221-248 retries each time). Log spam only.
- pi-protocol.ts:129: the `$id`/`$anchor` refusal sits in the generic key loop, so a real tool property that is named `$id` is also refused if it is not aliased before `declarable` runs. Not verified; only affects an entry from the host's own bridge (skipped, fail closed).
- pi-composition.ts:626: `setPermission` returns `effectiveNow` after `permissionChanged` revoked the chat on a bridge failure. Fail closed, but the caller sees success while the chat is closed.

## Part B

Containment that is correct: the launch env is an allow-list, not `process.env` (HTTP_PROXY, other API keys are not passed); HOME, XDG_*, TMPDIR, `PTAH_SETTINGS_DIR`, `PTAH_DB_PATH` and `--user-data-dir` point into a fresh `mkdtemp` folder; the real home and config folders are rejected as a root (spec:121-136); `userData` is asserted equal to the temp path at `ready`; `basic_text` safe storage is refused; the base URL must be loopback (`127.0.0.1` or `[::1]`, no `localhost`, path `/v1`), and the consent dialog destination must equal it exactly; the key file path is deleted from `process.env` at `ready`; trace, video and screenshot are off; errors are reduced to `pi-live.*.ts:line` positions; results.json holds only counts and flags; the temp root is removed in `finally`.

**B-1 (moderate, false pass) The `logs` leak check can pass without scanning anything.**
- File: pi-live.spec.ts:590-599.
- Trigger: the app writes no log file and nothing to stdout/stderr that the hooks see (the worker pipes are hooked only if they exist). `places.logs.count` stays 0 and `every(!leak)` is true.
- Effect: the run reports "no leak in logs" without evidence. `environment`, `arguments`, `history`, `settings` and `result` are required to have a count; `logs` is not.
- Fix: require `checks.logs.count > 0`, or write a known canary line through the logger and assert the count rose.

**B-2 (moderate) The leak scan covers six places, not the profile.** pi-live.main.ts `walk` only reads files that match the history, log-name or settings groups. The sqlite database (`PTAH_DB_PATH`, which holds chat rows), Chromium storage, crash dumps and other files in the temp root are not read. A key echoed into a stored message or a crash file is not detected. Fix: scan every regular file under the root (skip files over a size cap, stream big ones) before removal, and name that in the result.

**B-3 (moderate) The real OS keyring is used.** pi-live.spec.ts:183-196 passes `DBUS_SESSION_BUS_ADDRESS`, so `safeStorage` talks to the user's real secret service. The storage key is derived from the app name, not from `--user-data-dir`, so it is the same entry the user's own dev app uses; it is created if absent. The key itself is only encrypted with it and written to the temp folder, so it is not stored in the real keyring, but the keyring is not disposable. Fix: say so in the run notes, or run under a private `dbus-run-session` with a throwaway keyring, or refuse to run when the entry would be created.

**B-4 (minor) PID reuse can make the cleanup kill a process it does not own.**
- File: pi-live.spec.ts:468-476, 488-492.
- Trigger: the Electron pid exits mid-run and the kernel reuses that number. `seen.delete` removes the stale entry, then `id === pid` (line 474) adds the new unrelated process with its new start time, and the `finally` sends it SIGKILL. Very unlikely in 40 minutes, but the cost is a kill of a foreign process.
- Fix: after the first `live()`, store the start time for `pid` and require `table.get(pid).start === recorded` for the `id === pid` and `row.group === pid` branches.

**B-5 (minor) The fetch hook does not enforce the destination.** pi-live.main.ts, `globalThis.fetch` wrapper: it blocks only a request to the allowed origin that does not match, and lets any other origin through; it also does not see `net.fetch`, node http or the utility process. "Key never goes to another address" therefore rests on the settings and consent checks, not on the test observing it. `redirect: 'error'` exists in pi-consent.ts:374 for the consent probe; I did not check the inference request. Fix: reject any fetch whose origin is not the endpoint origin, and count it as `invalid`.

**B-6 (minor) Weak or indirect checks.**
- `cancel` (spec:289-343): `stop.waitFor hidden` returns at once if Stop never appeared, so the UI side of the cancel is not shown; the proof is the dialog answer plus zero requests/workers.
- `disable` (spec:345-349) passes on `failed` as well as `interrupted`, so an unrelated provider error after the long answer started also passes. The earlier wait for visible text and a live worker narrows it.
- `entrySource` serializes `install.toString()` after TypeScript/Playwright transpile. A helper the compiler injects into the function would break it at run time. That is a harness failure, not a false pass. Not checked.
- The key file path (not the key) stays in the environment of Chromium helper processes started before `ready`. Low.
- A split-chunk leak is detected after the first half was already forwarded (pi-live.main.ts `logSink`/redact). Playwright discards that stream, so it is not visible, but the hook does not guarantee redaction.

### Answers to the B questions

- Touch the real home, settings, database, user data: no for files (all redirected and guarded), yes for the real keyring (B-3). Results go to the repository `.ptah/tmp/pi-live/` which is git-ignored.
- Kill a process it does not own: only through B-4. Otherwise the kill set is the launched pid, its process group and its descendants.
- Print, store or leak the key: not found. Key is read once in main, encrypted into temp `secrets.json`, kept as two needles in memory, never logged. Left behind only if the runner is killed before `finally`: the temp folder (mode 0700) would then hold the encrypted copy and the work files.
- Send the key elsewhere: not by this test's own code; see B-5 for what is not enforced.
- False pass: B-1 is the one confirmed gap. Skipped steps do not pass: every scenario must be attempted, a harness failure stops the loop and fails the test, and a model failure fails it at the end.

## What I did not check

- I ran nothing: no jest, tsc, eslint, build, Playwright run.
- The real inference path (which process does the HTTP call and with which redirect setting), the worker body, the Pi SDK session storage on disk, and whether the old worker writes anything directly instead of through the host journal.
- `libs` side of the permission adapter beyond its declared return type.
- pi-live.spec.ts behavior of `openPreviousSessions` (`.first()` is assumed to be the live chat; a wrong pick would fail the `files === 1` check, so safe), the Playwright config reporters, Windows and macOS.
- Whether the spec's imports (`electron-launcher`, `ui-driver`, `perf-session-fixture`) touch anything outside the temp root; I read only their env and path use, which looked clean.
