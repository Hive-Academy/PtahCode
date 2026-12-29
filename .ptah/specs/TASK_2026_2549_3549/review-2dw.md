# Review 2D-W: worker side, tool bridge, pins

Verdict: REVISE (no Blocking finding; 1 Serious, 5 Moderate, 3 Minor). Confidence: MEDIUM. I read the sources, not the specs, and ran no test.

Paths below are under `apps/ptah-electron/src/di/pi/` (P) or `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/` (M). Line numbers are from the working tree now.

## Findings

### Serious

S1. Host and worker disagree on what a valid catalog entry is, and the worker answer is fatal.
- File: P/pi-worker.ts:462-507 (`catalogSchema`, `proxyTools`), P/pi-tools.ts `buildPiCatalog` (about 155-190).
- Trigger: a native tool schema that `buildPiCatalog` accepts but the worker refuses. Worker rules the host does not check: every `required` key must be in `properties` (`catalogSchema`), `type` must be one of the seven JSON types, property and item nodes must be objects (a boolean schema fails `schemaNode`), and `mcp.isMcpInputSchemaDeclarable`. The host checks only the name regex, `type: 'object'` and `$ref` or non-declarable property names.
- Effect: `proxyTools` throws `refused()` for the whole open. The worker faults, and the user cannot open the chat at all. The host skips a bad tool one by one, but the worker kills the open for the first one it dislikes. The 2D-W report states the complete production catalog was not run through the worker.
- Fix: export one validator (the worker rules plus `isMcpInputSchemaDeclarable`) and call it in `buildPiCatalog` so the host drops the same entries. Or let the worker skip an invalid non-reserved entry and keep refusing only on a reserved or duplicate name. Add a test that runs `nativeEffectiveTools` for every profile through the worker rules.

### Moderate

M1. Duplicate tool-call IDs in one assistant message mix up arguments (P/pi-worker.ts:608-611, 156).
- Trigger: two calls with the same ID in one parallel batch. The SDK emits every `tool_execution_start` first and runs the prepared calls later (agent-loop.js, `executeToolCallsParallel`). `rawArgs.set` of the second call overwrites the first. An "immediate" (validation failure) call emits `tool_execution_end`, which deletes the entry the other call still needs.
- Effect: both calls send the second call's arguments, or one fails on `object.parse(undefined)`. The host approves and runs exactly what it receives, so this is not a bypass, but the model's call and the executed call differ. `localToolStream` repairs IDs only on the OpenAI-style path. The Anthropic path has no repair.
- Fix: refuse a start whose ID is already in `rawArgs` (fail the turn), or key the map by ID plus an occurrence counter.

M2. `describe` has no deadline of its own (P/pi-runtime.ts `describe`, about 179-217).
- Trigger: a port `describe` that never settles and ignores its signal, such as a slow bridge `list()` or skills lookup. The 100 ms monitor only watches the enable generation. The 30 s handshake timer starts after the spawn.
- Effect: the open hangs and holds the run's one live-session slot until an external cancel, a disable or a close. Close and disable work, because the race with `cancelled` ends it.
- Fix: add a bounded deadline (for example 30 s) to the race that aborts `opening` with a safe reason.

M3. Idle release can leave the 'closed' fact unreported (P/pi-runtime.ts `stop` about 758-790, `onExit`).
- Trigger: `close({ idle: true })` where the worker never exits. `stop` skips `notify('closed')` for idle release and waits for `onExit`. If `kill()` throws or the process stays stuck, only `closed.reject` runs, and `notify` never does.
- Effect: the host keeps the approved lane leases (decision 29) that the closed fact is meant to release.
- Fix: in the killer and kill-deadline paths, report `closed` (non-idle) before rejecting.

M4. The per-turn byte budget is smaller than the new request cap allows (P/pi-runtime.ts constructor, `16 * PI_RECORD_BYTES` = 256 MiB per turn, `2 * PI_RECORD_BYTES` per second).
- Trigger: a long agentic turn with a large history. Each continuation resends the full history, up to 4 MiB. About 64 maximum-size continuations exhaust the turn budget.
- Effect: `requireState` throws, the host stops the worker with `protocol-unsupported`, and the user sees a generic failure. The report notes this only as a remaining limit, with no measurement.
- Fix: count that traffic against a named budget with a clear error, for example 'The chat history is too large. Compact or start a new chat', or base the turn budget on the window.

M5. `maxTokens` can exceed the capped window (P/pi-worker.ts `openSession` about 526, and `createRelayModel`).
- Trigger: loaded window above 262144 with `maxOutput` larger than 262144. The capped window is smaller than `maxTokens`.
- Effect: the SDK may compute a negative or zero budget. I did not check the SDK for this.
- Fix: also clamp `maxTokens` to the capped window.

M6. A catalog entry that is invalid in the worker but belongs to a 'disabled' profile still refuses the open (P/pi-worker.ts:500-508). The loop validates before it checks `toolProfile`. The host sends the catalog even for 'disabled' (composition `describe` always builds one). Fix: skip validation when the profile is 'disabled'.

### Minor

m1. `closed` is reported for an open that never reached `opened` (failed or cancelled open, P/pi-runtime.ts open catch about 254-264). This is by design, but the consumer must tolerate 'closed' without 'opened'.
m2. `nativeToolDefinition` for `ptah_agent_message_status` and `ptah_agent_message` calls `Object.entries(tool.inputSchema.properties)` without a guard (M/effective-tool-list.ts:318-322). A schema without `properties` throws, and `buildPiCatalog` then skips the tool. Low risk.
m3. package.json lists `"ajv"` after `"astro"`, which breaks the alphabetical order of the dependency block.

## Answers

1. Hostile worker messages. Mostly no bypass; the host holds the checks.
   - The wire layer is a strict Zod union with no extra keys, sequence and nonce checks, and rate and byte limits (P/pi-runtime.ts constructor, `receive`).
   - Messages from the worker after the turn ended, with a wrong turn ID, before `ready`, or while `closing` are a protocol failure or are dropped (`handle` about 328-365, `receive`).
   - A duplicate request ID is refused (`turn.requestIds`, capped at 32768). At most 4 calls plus entries are in flight, and an interrupt does not free the slots (`revokedCalls`).
   - A replayed `replyCredit` is matched against the expected index or `expiredCredits`.
   - The tool name is checked by the host resolver against the catalog and profile, not by the runtime (`createPiToolResolver`, P/pi-tools.ts about 230-290). A name the model never saw (for example a deferred tool, or one outside the profile) is refused there, and 'disabled' is refused in the runtime.
   - The worker can reach the host through the arguments of calls the user approves. That is by design.
   - The only runtime-level gap I found is M1, which is a mismatch inside the worker and not an escape.

2. Request cap and window.
   - Correct at the limits. The host accepts exactly 4194304 bytes and refuses one byte more, on the incoming string length and bytes and on the final serialized bytes (P/pi-inference.ts `preparePiRequest`). The worker checks the raw request bytes (P/pi-worker.ts:228). The runtime checks `JSON.stringify(msg.body)` bytes (P/pi-runtime.ts about 459-470). All three use the same constant.
   - The window is min(loaded, 262144) (P/pi-worker.ts:526), which equals cap/16.
   - Gaps: M4 (turn budget) and M5 (`maxTokens` above the window). The host capacity estimate still uses the uncapped loaded window; the cap on bytes keeps this safe.

3. Deadlines.
   - Values: 660 s for the five long tools and for inference, 90 s for the others (`longTools`, P/pi-runtime.ts:43-49 and the Call construction about 471-478). The list is in one place.
   - Timers: each is cleared in `broker` `finally`, in `Turn.revoke`, in `expireCall`, and in `finish`. `renew`, `enterApproval` and `leaveApproval` do nothing after `clear`. The expiry path sends `refused` once, because the later gate result is dropped when `op.signal` is aborted. I found no leak and no double settle.
   - Approval pause: `Turn.approvals` pairs enter and leave in `try/finally`, so the counter cannot go negative. The pause is bounded by a 120 s allowance per deadline object (P/pi-isolation.ts `PiOperationDeadline`). That matches the plan's 120 s approval timeout. A card open longer than 120 s plus the remaining time expires the call, and the card is cancelled through the shared signal. This is not "paused without limit", so check that it is what you want.

4. Describe, lifecycle, 'cancelled'.
   - Describe: close and external abort win through the race; no process, journal or entry is left. The monitor interval and abort listener are cleared in `finally`. No timeout: M2.
   - Lifecycle: `opened` follows `ready` and is skipped if `closing` was set first. `turn-started` is sent before the prompt frame. `turn-stopped` comes from `interrupt` once, and `complete` then skips `turn-ended`, so each turn ends with exactly one of them. `closed` is guarded by `closeReported`. Idle close defers to `onExit` and a full close wins (`close()`), except for M3.
   - 'cancelled': the host maps a gate 'cancelled' to a distinct reason and tool status (P/pi-isolation.ts `toolFailureReason`, P/pi-runtime.ts broker). It stays separate from 'denied'. Suppression after a turn interrupt works through `op.signal`.
   - Worker side: `abort()` rejects pending calls, and `handle` ignores a reply after abort. A late reply after the turn is gone would throw, but the host does not send one: its replies stop after revoke, and a deadline expiry sends only `refused`, which the worker ignores when the call is unknown (P/pi-worker.ts about 758-762).

5. Catalog rules.
   - Name regex, uniqueness, reserved names, object type and the `tool_search` schema (query trimmed 1..512, limit int 1..16, strict) are the same on both sides (P/pi-worker.ts:301-304 and 500-508, P/pi-tools.ts:68-71, 168 and 258). The host does not check reserved names, but `nativeToolKind` limits the names to Ptah tools, so a clash cannot occur.
   - Schema acceptance is not the same: S1.
   - `rawArgs`: set at `tool_execution_start`, deleted at `tool_execution_end`, per turn, taken from the SDK's untouched event arguments (verified in agent-loop.js: `args: toolCall.arguments`, before validation). It does not go stale within a turn. It mismatches only for duplicate IDs (M1).

6. Bridge.
   - The same checks run: `admitted` (capability, mode, port, generation, turn ID, workspace root and its real path), schema validation by ajv, `checkPatterns`, `checkPaths`, `permits`, lane checks (`rejectPiHostChoices`), memory scope, and a policy recheck after the effect (M/native-tool-bridge.ts:410-702).
   - The diff makes the checks stricter or equal: `workspaceRoot` must be absolute and equal the root, the folder comparison uses the real path, a missing file during a glob is treated as outside only when the root is canonical, and `delivery` on `ptah_agent_message` is refused.
   - HTTP behavior is unchanged. `prepareRequest`, `nativeToolDefinition` and the schema trimming are used only on the native path (`grep` shows no other caller). Only the new helper usage touches `AgentSpawnEnvironment`.
   - I did not run the spec, and I did not check `ptah_agent_message_status`, which has no `delivery` argument (so the strip is a no-op).

7. Pins.
   - `@earendil-works/pi-ai` 1.10.0, `@earendil-works/pi-mcp` 1.10.0 and `ajv` 8.20.0 are exact in package.json and in the lock root `packages[""]`.
   - The lock's `node_modules/@earendil-works/pi-ai`, `pi-mcp` and `node_modules/ajv` entries are all at those versions. The lock diff is 3 lines, so nothing else moved.
   - `pi-coding-agent` already pins `pi-mcp` 1.10.0. The three additions match what the worker bundle and the bridge import directly. Only m3 (order).

## Not checked

- No test run (the coordinator runs them); I did not read any spec.
- Production catalog through the worker rules (S1), real SDK behavior for M1 and M5, packaged Electron utility process.
- Host composition beyond the contract points above (pi-gate, pi-connection, bridge construction, cleanup of `state.live` after a cancelled describe).
- Heap use with 4 MiB requests (no benchmark exists).
