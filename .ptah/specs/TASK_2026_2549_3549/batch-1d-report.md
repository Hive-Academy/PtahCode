# Batch 1D · Runtime

Electron main can now supervise one dedicated utility process per live Pi chat through the committed `PiChatRuntimePort` and `ProviderSession` contracts. The coordinator received the protocol handoff before runtime implementation. Phase 1 leaves application composition and durable history to their assigned batches.

## Files

- `apps/ptah-electron/src/di/pi/pi-protocol.ts` defines the v1 frame and message schemas, transfer credits, session address, and pre-import environment hook.
- `apps/ptah-electron/src/di/pi/pi-isolation.ts` provides the Electron process factory, private directories, replacement environment, bounded event subscription, and operation deadline with a bounded allowance for host approvals.
- `apps/ptah-electron/src/di/pi/pi-runtime.ts` implements admission, turn supervision, the Gate/Sources/journal boundaries, and shutdown.
- `apps/ptah-electron/src/di/pi/pi-runtime.spec.ts` exercises both channel directions, hostile frames, admission, steering, compaction, cancellation, worker loss, slow operations, recovery, and parallel chats.
- `apps/ptah-electron/src/di/pi/pi-isolation.spec.ts` checks the allowlist, pre-import DBus deletion, worker bundle requirement, output draining, force termination, and scratch cleanup on exit.

## Contract for 1E

1. Call `preparePiBootstrap(process.env)` synchronously before importing Pi. Electron inserts `DBUS_SESSION_BUS_ADDRESS`. The host creates an empty private cwd, HOME, agent, config, cache, and temp tree. Use the workspace path from open for display. Load only the pinned SDK and trusted worker resources.
2. Use `piAddressFromOpen(firstFrame): PiAddress` and one `new PiChannel('worker', address, post)` per parent port. Feed the first frame and every subsequent frame into `receive(frame)`. An undefined return means transport bookkeeping. Require `open` as the first logical message, once only. A validation exception ends the worker.
3. `PiHostMessage`, `PiWorkerMessage` and `PiOpenMessage` are the authoritative unions. Both directions use strict object schemas on send and receive. The shared transport checks version, generation, nonce, sequence, transfer ID, index and credit. It splits UTF-8 JSON at 64 KiB, keeps at most four outstanding chunks, and bounds queued/assembled bytes to 16 MiB per direction. Queued records are limited to 64. Payload-specific validation for tool arguments, model bodies and stored entries belongs to their host ports.
4. Open contains the host native ID, display cwd, instructions, model ID/API/window/output cap, tool profile, declarations and history. Send `ready` with the exact native ID. Send `pong` with the exact ping request ID, including while waiting for a tool, dialog or provider. Close disposes the SDK and exits the process. A `closed` notification alone cannot establish exit.
5. Echo the host turn ID in `admitted` or `rejected` for prompt and explicit compact. Echo both turn and request ID for steer. Only after admission may the worker emit text/reasoning, journal entries, inference, or tool requests. A compact operation permits inference and entries only. Use `settled` once after outstanding calls and steering responses have drained. A matching cancel aborts child work. The host accepts the first settlement as interrupted even if the worker posted completed or failed before receiving cancel.
6. Calls carry a fresh opaque request ID, unique within the process generation. Up to four may be active. Invoke carries name and JSON arguments. Inference carries the JSON body. The worker receives sanitized body text and status, with ordered `index` and a final empty `end: true` chunk. Send one `replyCredit` per consumed index, including the last. Wire ACKs are separate and automatic. Journal entry deltas require `stored` before settlement. Handle `refused` for each brokered call. Only tool refusals carry an optional Gate reason, limited to 8 KiB of UTF-8. Never retry a billed send, effect or interrupted prompt automatically.

## Coordinator ports

- Construct `new PiChatRuntime(ports: PiRuntimePorts)`. Bind `generation` and `selection` to admission's live host records. Call `dispose()` on disable. Open checks the exact selected model, source, connection, key revision and consent revision before spawning. The runtime allocates a separate process generation and nonce for each session.
- Supply `spawn: piProcessFactory(absoluteBundleDir, electron.utilityProcess)`. The factory requires the sibling `pi-worker.mjs`, sets an explicit cwd and exec arguments, drains both output pipes, and removes scratch on actual exit.
- Supply `describe(request)` with sanitized model fields and catalog declarations. `PiLiveSession.compact(): Promise<void>` is the explicit host summary entry point. Image input, hot model/effort/permission changes and history load are unsupported. Resume takes validated history from the journal port. Use a new host binding to change settings.
- `gate(op, name, args): Promise<PiToolResult>` returns `{ outcome: "completed" | "failed" | "denied", output: string, exitCode?: number, errorText?: string }`. The adapter validates authority, sanitizes output and errors, and cancels approvals and shell descendants on `op.signal`. Host events include validated input and bounded output. Denials produce cancelled tool completions with “Permission denied”. Failures produce failed tool completions. Failed and denied calls send a bounded reason with `refused` to the worker.
- `inference(op, body, onChunk): Promise<PiTokenCounts | undefined>` joins to Sources through `sendWithConsent`. Serialize the validated model body and pass `op.signal`. Await `onChunk(sanitizedText): Promise<void>` for each UTF-8 chunk of at most 64 KiB. Return the final counts to main. The runtime emits usage progress after each call and one usage total for the turn. It retains the last recognized PiInferenceError code and safe capacity numbers for a failed turn. Server and worker free-form error text never enter the terminal message.
- `journal.restore(request)` supplies validated resume entries or throws. `journal.append(op, entry)` must validate entry semantics, bind to the host-selected chat and honor revocation before committing. Specs use fixture sinks. No production storage is installed here.
- `PiOperation` carries the host request, native session ID, process generation, turn ID, request ID, prompt/compact kind and abort signal. Broker adapters must recheck their own authority at delayed effect and commit boundaries.

## Lifecycle and verification

Ready has a 30-second deadline. The host pings every five seconds and tolerates three outstanding pings. Turns run without a total deadline unless the caller supplies `promptTimeoutMs`. Inference and bash calls have an 11-minute host backstop, beyond the Sources and command limits of ten minutes. Other calls have a 90-second backstop. A call timeout aborts that operation and sends a refusal. A responsive worker can accept the next turn. Host approval can extend a deadline by up to two minutes cumulatively. A subscription merges consecutive text or reasoning deltas for the same item and turn up to 64 KiB per group. It bounds the queue to 256 ordinary events and 16 MiB and reserves room for terminal delivery. On revocation the host closes admission, waits two seconds for cooperative exit, and force-terminates a surviving worker. The chat slot stays occupied until actual exit.

- Focused Jest command: `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/{pi-isolation.spec,pi-runtime.spec}.ts`. Passed both suites, 64 tests. Scripted cases cover a four-minute first token, nine-minute bash, thirty-minute turn, missed heartbeats, call refusal and reuse, fixed inference error messages, tool outcomes, usage totals, and 5,000 deltas with a paused reader.
- `npx eslint apps/ptah-electron/src/di/pi/{pi-protocol,pi-isolation,pi-runtime,pi-isolation.spec,pi-runtime.spec}.ts` passed. Prettier --check passed for all five files.
- Scoped Ptah diagnostics twice returned unavailable after 45 seconds. A focused `npx tsc --noEmit --project <temporary tsconfig.json>` extending the Electron spec config, with the five changed files and their imports, passed.
- The earlier Linux headless Electron verification used a temporary, scripted ESM utility worker with the actual process factory, channel and supervisor. The fixture sent protocol messages and exercised SIGSTOP and SIGKILL independently during text streaming, a host approval and a pending host tool. Each produced one broken terminal, aborted pending work, allowed the next acquisition, and reaped the PID. A separate heartbeat freeze probe passed under the previous default turn deadline. Initial probing found that Electron's graceful kill left a stopped POSIX child alive. The factory now uses SIGKILL after the grace period on POSIX.
- The real-process fixture used no provider or network connection. The Windows and macOS process paths, packaged production SDK, real provider, persistent journal and production cross-lane adapters remain unverified here. The host can enforce brokered effects and withhold credentials. A compromised Node dependency retains user file/network rights. An OS sandbox remains a prerequisite for extension support.

## Cancellation, steering and close

During the two-second cancellation window, the host validates the channel and same-turn ownership, retains the ID and outstanding-call limits, and consumes each outstanding inference credit at its exact index once. It drops crossing events and broker requests. The worker rejects its own pending calls on cancel, so these requests need no host reply. Activity cannot extend the cancellation deadline. The first settlement produces one interrupted terminal and releases the session for the next prompt.

One post-settlement message can arrive legally. A worker that finishes before receiving a pending steer posts settlement first, then rejects the steer because the turn has ended. The host rejects its pending steer receipt at settlement and accepts that exact turn ID and request ID in one rejection only. A successful steer response cannot follow settlement because the worker waits for an active steer to finish before settling. FIFO delivery retires the exception when the next turn starts returning messages.

Graceful close revokes work immediately and continues processing transport acknowledgements until exit so a queued close reaches the worker. Crossing application messages produce no effects. The forced-exit deadline remains active.

The scripted suite covers every crossing message class, completed and failed settlement followed by successful reuse, late steer rejection and replay, forged credit, duplicate ID, excess calls, wrong turn, continued traffic until timeout, and close queued behind cancel. These races were tested with ordered protocol frames and a fake clock.

## Tool feedback and oversized model requests

The host sends a failed tool’s sanitized Gate error and partial output in the optional `refused.reason` field. The host limits this field to 8 KiB at a UTF-8 boundary, and the strict wire schema independently checks the byte length. A denial sends “The user denied this action”. An unexpected Gate exception sends “Tool execution failed”. Inference refusals carry only correlation IDs. The worker rejects the corresponding tool invocation with the supplied reason, and Pi includes that text in the next request as a tool result.

The worker and runtime use `PI_INFERENCE_REQUEST_BYTES` from `pi-protocol.ts`. It matches the 1,048,576-byte Sources limit in `preparePiRequest`. The worker checks serialized size before parsing or forwarding a request. A failed settlement can carry the single literal `error: "over-capacity"`, which the runtime translates to its existing fixed capacity message. A cancelled operation still settles interrupted. Main independently checks a submitted inference body before calling Sources.

The bootstrap allowlist now lives alongside the shared bootstrap hook in `pi-protocol.ts`. The isolation module re-exports it and the worker imports it directly. This keeps main-process dependencies out of the worker compilation.

- The worker, runtime and isolation suites passed together (71 tests) with the focused Jest command above extended to `pi-worker.spec.ts`. The pinned SDK tests inspected the next model request for the edit failure, partial command output and denial. The provider was scripted.
- `npx tsc --noEmit -p apps/ptah-electron/tsconfig.pi-worker.json` passed. Focused ESLint and Prettier checks passed for all seven runtime, worker, protocol, isolation and spec files.

## Catalog contract for Batch 2A

Every entry in `open.catalog` requires `name`, `description`, `parameters` and an explicit boolean `deferred`. The protocol test decodes both boolean values and rejects a missing flag or a string value. The worker's existing `openSession` guard still refuses any non-empty catalog before loading Pi.

The focused runtime, worker and isolation Jest suites passed (72 tests). The worker TypeScript project and ESLint on the changed protocol and spec passed.

## Worker dependency regression check

Confirmed that both the worker and the isolation module import `piEnvironment` from `pi-protocol.ts`. A parameterized test in `pi-worker.spec.ts` checks the imports of the worker and protocol with TypeScript's dependency scanner. It permits Node built-ins, Zod, the Pi modules used by the worker, and the worker's relative import of the protocol. A relative import of isolation or an `@ptah-extension` type import fails the test.

`npx tsc --noEmit --project apps/ptah-electron/tsconfig.pi-worker.json` passed. The worker, runtime and isolation Jest suites passed together (74 tests). ESLint passed for the changed spec.
