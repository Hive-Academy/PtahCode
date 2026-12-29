# Logic review: batches 1D (Runtime), 1E (Worker and packaging), 2B (History journal)

Scope: `pi-protocol.ts`, `pi-isolation.ts`, `pi-runtime.ts`, `pi-worker.ts`, `pi-history.ts`, `tsconfig.pi-worker.json`, the packaging spec and the `git diff HEAD` of the Electron project files. All source files were read in full. SDK 1.10.0 was checked in `node_modules/@earendil-works/pi-ai/dist` (stop reasons, message and usage types, tool call id handling). One scratch script ran (`.ptah/tmp/review-1de/cap.mts`). Nothing else was executed.

## Verdicts

| Batch | Verdict |
| ----- | ------- |
| 1D Runtime (protocol, isolation, runtime) | REVISE |
| 1E Worker and packaging | REVISE (one Serious item shared with 1D; packaging unverified) |
| 2B History journal | REVISE |

## Blocking

None found.

## Serious

### S1 (1D, `pi-protocol.ts:259-263`): a live session dies after 131,072 records, deterministically

- Scenario: `PiChannel.receive` adds every received `transferId` to `incomingIds` and never removes one. When `incomingIds.size >= 131072` it calls `invalid()`. The sequence number already gives ordering and replay protection, so the set adds nothing.
- Per streamed token the host sends one `inferenceReply` record. `pi-consent.ts:245` releases one sanitized SSE frame per chunk. The worker answers with one `replyCredit` and usually one `event` record. So the host receives about 2 records per streamed frame and the worker about 1. Every pong, tool call and ping counts as well.
- Proof: `.ptah/tmp/review-1de/cap.mts` (bundled with esbuild) sends 1-byte `event` records over a host/worker `PiChannel` pair. It fails with `Invalid Pi protocol` at exactly record 131,072. In real use that is about 65k streamed frames, so a chat of a few dozen long answers.
- The failure is fatal by design. `receive` throws, the host runs `stop('protocol-unsupported')`, the turn ends failed and broken, and the worker exits. In phase 1 history restore is `unavailable`, so the next turn starts without context.
- Why the guards do not stop it: the cap was meant as a duplicate-ID guard, and tests use short sessions. The same pattern exists at `pi-runtime.ts:254-257`: `requestIds` is never cleared and fails at 131,072 requests per session.
- Fix: delete the `incomingIds` set. Compare only against the previous transfer id, since the strict sequence already forbids replay. Make `requestIds` per turn, or a bounded window. Add a test that sends more than 131,072 records.

### S2 (1D, `pi-runtime.ts:257-265` with `pi-isolation.ts:482-498`): after cancel the host drops `entry` requests and kills the session on the fifth request

- Scenario: after `interrupt`, `revoke()` has added each open call to `revokedCalls`. Every later `invoke`, `inference` or `entry` from the worker only does `revokedCalls++` and returns. The `entry` is never written to the journal and no `stored` is sent.
- Pi finishes an abort by appending the aborted assistant message and one error result per pending parallel tool call (up to 4 plus 1). These entries arrive in the cancelling window.
  - They are lost. The next turn's first entry has `parentId` equal to the dropped entry, and `JournalState.apply` (`pi-history.ts:491-495`) refuses it with `invalid-entry`. From then on every append in that live session fails.
  - If more than 4 arrive, `turn.calls.size + turn.revokedCalls < 4` fails and the session is killed.
- The comment "Worker abort releases these calls locally" is true for tool and inference calls. It is false for journal entries, which are state and not a reply.
- This does not become an obvious fault. It makes the chat journal and the live Pi session diverge silently after any cancel.
- Fix: keep persisting `entry` requests of a cancelling turn, because the journal stays linear and owns the order. Do not count them against `revokedCalls`, and do not send `stored` to an aborted worker. Test: interrupt during a parallel tool batch, then run the next turn and check the chain.

### S3 (1D, `pi-runtime.ts:393-406`): a failed journal write is told to the worker only, and the turn carries on as a success

- Scenario: `journal.append` throws (`invalid-entry`, `limit`, `io`, `unsafe`, `busy`). `broker` sends `refused` to the worker and nothing else. It does not set `modelFailure`, fail the turn or mark the session broken.
- Result: the turn can end `completed`, the user sees the answer, and the entry is not in the journal. Every later entry then fails the parent-chain check, so the live chat drifts away from the disk copy. After a restart the chat resumes from an older state without any notice.
- Why the guards do not stop it: the contract says the worker gets `refused` for `entry`, but nothing makes the host act on a durable-write failure.
- Fix: on any `append` rejection, stop the session with a coded failure (new code such as `journal-failed`) and end the turn `failed` with disposition `broken`. Do not rely on the worker to propagate it.

### S4 (1D and 1E: `pi-protocol.ts:7`, `pi-worker.ts:144`, `pi-runtime.ts:269`, `pi-worker.ts:211-215`): the 1 MiB request cap is not tied to the compaction threshold

- Scenario: Pi's automatic compaction runs at about `contextWindow - 4096` tokens. The relay refuses bodies over 1,048,576 bytes. For loaded windows above about 250k tokens (typical 1M-window models, or long tool output with a high bytes-per-token ratio) the body passes 1 MiB before compaction would start. Each turn then fails as `over-capacity`.
- The user's escape is `compact`, but the compaction summarization request sends the same history. It is refused too, so the chat cannot shrink. The window is user-supplied (`implementation-plan.md:172` says "user-entered loaded capacity"), and nothing caps it at what 1 MiB can carry.
- Fix: derive the compaction settings from `min(window, bytes cap / ~4)` and cap the accepted window in `describe()`. Or raise the body limit and the record limit together, with a total-size test. Add a test with a 1M window.

## Moderate

### M1 (2B, `pi-history.ts:570` and `:632`): the permission checks refuse every journal on Windows

- `(stat.mode & 0o077) !== 0` and `(lstatSync(directory).mode & 0o077) !== 0` assume POSIX bits. Node reports file mode `0o666` and directory `0o666` or `0o777` on Windows, so the `PiHistory` constructor throws `unsafe` and no chat can be opened there. `realpathSync(directory) !== directory` (`:630`) also fails on a case difference or a symlinked home on Windows and macOS.
- Based on documented Node behaviour, not run. `syncDir` has a `win32` guard, which shows the author knew the platform split. Gate the mode checks on `process.platform !== 'win32'` and compare realpaths case-insensitively where the file system is.

### M2 (2B, `pi-history.ts:565-591`, `:871`): crash recovery is stricter than offline reading

- `restore` opens the file writable and calls `load(fd, false)`, so one corrupt complete line anywhere refuses with `corrupt` and the chat cannot be resumed. `read()` uses `allowPrefix` and shows the chat with a warning. The user sees the history but cannot continue it.
- A torn tail without a newline is handled (truncate). A garbled complete tail line, for example after power loss on a file system that extends the size first, is not.
- Fix: when the bad record is the last one, truncate to the last good prefix on a writable open, record `recovery`, and continue.

### M3 (2B, `pi-history.ts:121`, `:282-283`): the id pattern is stricter than what real servers send

- `id` allows `[A-Za-z0-9_.:@/-]{1,256}` and is used for tool call ids, tool names and assistant model and provider. `pi-ai/dist/api/openai-completions.js:242` builds `id: toolCall.id || ""`, so a server that sends no id gives an empty id. Ids with `|`, `+` or `=` (Responses-style) also fail.
- The entry is then refused as `invalid-entry`. Together with S3 this turns an ordinary tool call into a silently diverging chat.
- Fix: accept any non-empty printable string up to a length limit for call ids, and have the worker assign a stable id when the model gave none.

### M4 (1D, `pi-runtime.ts:449-457`, `pi-isolation.ts:119`): a slow consumer kills the session

- `PiEventSubscription.push` throws once 256 events or 16 MiB are queued (tool events are not merged). The throw happens inside `handle` and becomes `protocol-unsupported`. A renderer that stalls for a moment during a tool-heavy turn is enough. Block the worker with credits, or drop display-only events, instead of killing the chat.

### M5 (1D, `pi-runtime.ts:667-698` with `:101-104`, `:494-523`): reopening right after a stop fails

- `sessions.delete(runId)` happens only in `onExit`. After a `stop` (protocol error, prompt timeout, cancel timeout) the process lingers up to about 3.8 s (close, 2 s kill, 1.8 s deadline). A retry in that window hits `requireState(!this.sessions.has(request.runId))` and fails with `protocol-unsupported`. Reject with a retryable code, or await `closed` for the stopped session before the new open. The same window keeps the journal writer lock busy for the next `restore`.

### M6 (1D, `pi-protocol.ts:231-250`, `pi-runtime.ts:140-146`): no byte-rate limit against a flooding worker

- The host limits frames per second (16,384) but not bytes. A hostile worker can send 64 KiB chunks at that rate, about 1 GiB/s of buffer copy, UTF-8 decode and zod parse on the main process. The heartbeat does not help because pongs can be interleaved. Add a byte budget per second and per turn.

### M7 (1E, `pi-worker.ts:389-391`): `length` and other non-error stop reasons end as `completed`

- SDK `StopReason` is `pending | stop | length | toolUse | error | aborted | deferred`. The worker fails the turn only for `aborted` and `error`. A reply cut off at `maxTokens` (`length`), possibly in the middle of a tool call, is shown as a complete turn. Treat a final assistant message with `length` as `failed` or at least emit a visible notice. The journal schema (`pi-history.ts:176`) also lacks `pending` and `deferred`, so those are refused if they ever reach it.

### M8 (1D, `pi-runtime.ts:585-587`): no default turn deadline

- `promptTimeoutMs` is optional (`provider-session.types.ts:108`). When it is unset, a worker that pongs but never settles (agent loop stuck with no open call) keeps the turn open until the user cancels. Add a default ceiling.

### M9 (join contract, `pi-history.ts:491-498` with `pi-runtime.ts:213`): entries outside a turn cannot be stored

- The journal accepts `entry` only inside an active turn, and the runtime refuses any worker request before `admitted`. A restored or new SDK session may append `model_change` or `thinking_level_change` at open. 2D must either drop those or open a turn for them. Not reported as a defect while the worker's catalog and history are empty; it is a contract the 2D join has to meet.

### M10 (1E packaging, `electron-builder.yml:56-78`, `pi-isolation.ts:44-47`): unverified in a packaged app

- `pi-worker.mjs` is listed in `asarUnpack` and its bare imports must resolve to unpacked `node_modules`. The spec checks the YAML and the dependency closure on Linux only. Whether the utility process loads the file from the asar path or from `app.asar.unpacked`, and whether the ESM loader resolves the unpacked packages from there, was not shown. `bundleDir` is not yet wired. A packaged smoke test on Windows and macOS is the only proof.
- The hand-written list of about 130 package names is fragile. The spec guards drift on the installed tree, but it runs only where the tests run, so a platform-specific optional package that exists only on Windows or macOS is not checked.
- `validate-deps.js` throws a raw `ENOENT` when `pi-worker.mjs` is missing and reads the root `package.json` pins. The root manifest and lock do not hold the Pi pins yet (known coordinator join), so the gate fails until that join lands.

## Minor

- `pi-history.ts:869-880`: `delete()` leaves `<id>.jsonl.lock` behind, and failed `create` also leaves one. Remove it after the unlink.
- `pi-isolation.ts:67-76`: `rmSync` failure (Windows `EBUSY`) rejects `exited`, so `dispose()` rejects at quit and the scratch folder stays. Nothing sweeps stale `ptah-pi-*` folders after a crash.
- `pi-worker.ts:523`: a late host `refused` for a call the worker already released throws `refused()` and faults the session (for example a deadline firing just after the final chunk). Rare, but ignore unknown request ids for `refused` instead.
- `pi-worker.ts:405-411`: the delta slice is by UTF-16 units, so a surrogate pair can be split across two events. The text is rejoined in the host merge, so it is only a risk for a consumer that does not merge.
- `pi-history.ts:700-720`: `append` runs `fsyncSync` plus `realpathSync` on the main thread for each entry. Acceptable for message-level entries, costly for a large tool loop.
- Parallel chats: the worker slot reservation (`pi-worker.ts:100`) counts only tool calls, but the host limit of 4 includes inference and entries. When 2D adds entries, a 5th concurrent request kills the session. Reserve a slot for every request kind.
- `pi-isolation.spec.ts` does not cover the fork-throws path that removes the scratch folder.

## Five logic questions

1. Silent failure: S3 (a refused journal entry with a completed turn), M7 (`length` shown as completed), S2 (entries dropped after cancel).
2. Unexpected user action: cancel during a parallel tool batch (S2); retry right after a stop (M5); a long chat (S1).
3. Wrong answer from valid input: a server that sends no tool call id (M3); a model with a large window (S4).
4. Dependency failure: disk write failure (S3), slow event consumer (M4), unrecoverable journal tail (M2), worker that never settles (M8).
5. Missing and unspecified: a rollover path when the journal is full (16 MiB, 16,384 records, 2 MiB reserve at `pi-history.ts:56-59`, so a chat becomes read-only and `compact` cannot run because it needs a turn); a byte-rate limit; a Windows path for the journal.

## Checked and found sound

- `PiChannel` ordering, ack and credit accounting, chunk size checks and the 16 MiB assembled-record limit are consistent on both sides. Duplicate or out-of-order frames are rejected.
- The worker environment is a fixed allow-list (`piEnvironment`); the host passes `env` to `fork` and the worker clears and re-sets `process.env`. No key, home path or Ptah variable reaches it. `fetch` is stubbed, and the relay checks origin, path, marker header, model and `stream: true`.
- Cancel versus settle: the `lastSettledId` check ignores a crossed `cancel`; a crossed `steer` rejection is matched by `lateSteer`; a late credit of an expired or revoked call is matched by `expiredCredits`. Timer and listener cleanup in `stop`, `onExit` and `finish` covers the paths read.
- Journal: hash-chained records, `fsync` per write, tail truncation of a torn line, hard-link index plus inode check, SQLite lock with `BEGIN IMMEDIATE`, redaction before schema validation, and ordinary source text is no longer refused (`screen` only checks the metadata, not entry content).

## Not verified

- No tests, type checks, builds or packaged app were run. Spec files were only skimmed for what they claim.
- Windows and macOS behaviour (M1, M10) comes from Node and Electron documentation and from reading, not from running there.
- Whether Pi forwards the extra entries described in S2 and M9 depends on the 2D worker code that does not exist yet. The host-side behaviour in S2 is certain; the volume depends on that join.
- Real SSE frame sizes in S1 were estimated from `pi-consent.ts` (one frame per chunk) and not measured. The 131,072 limit itself was reproduced.
