# Batch 1C · Sources

Electron main can send a bounded, streaming model request for a selected Unsloth Local connection or the direct Anthropic API-key connection. Both are immutable launch records. The transport requires a live host grant, resolves one slot and checks the same lease after the asynchronous key read. Withdrawal, chat closure and key rotation invalidate the lease through its abort signal.

## Files and public contracts

| File | Exports or coverage |
|---|---|
| `libs/backend/auth-providers/src/lib/auth/pi-model-source.ts` | `PI_MODEL_SOURCES`, `PiSourceId`, `PiStoredModel`, `PiModelBinding`, `PI_TOOL_RESULT_RESERVE` and `bindPiModel(stored: PiStoredModel): PiModelBinding`. Builds a frozen, nonsecret descriptor from the selected host record. |
| `libs/backend/auth-providers/src/index.ts` | Re-exports the source module through `@ptah-extension/auth-providers`. |
| `libs/backend/auth-providers/src/lib/auth/pi-model-source.spec.ts` | Covers both routes, connection slot classification, revisions, capacity, origin canonicalization and unsupported inputs. |
| `apps/ptah-electron/src/di/pi/pi-inference.ts` | `preparePiRequest(binding, body: unknown, measuredBytesPerToken?: number): string` accepts serialized JSON and returns strict protocol JSON. `PiUsageObserver.observe(event)` and `.counts(): PiTokenCounts \| undefined` normalize cumulative usage into input, output, cache reads, cache writes and optional one-hour writes. |
| `apps/ptah-electron/src/di/pi/pi-inference.spec.ts` | Covers payload validation, output limits, tool declarations, size, injected options and cumulative usage. |
| `apps/ptah-electron/src/di/pi/pi-consent.ts` | Exports `PiGrant`, `PiGrantStore`, `PiSendHost` and `sendWithConsent(host, chatId, binding, payload, onChunk, signal): Promise<PiTokenCounts \| undefined>`. The sink receives sanitized SSE strings and can return a promise for backpressure. |
| `apps/ptah-electron/src/di/pi/pi-consent.spec.ts` | Exercises authenticated requests on an owned loopback listener, stale grants, a lookup race, withdrawal, redirects, missing keys, storage failures, malformed streams and reflected secrets. |

## Coordinator integration

- Resolve the saved model and live chat identity on main. Pass the admitted model, connection, endpoint revision and selection revisions to the binder. Supply the explicitly confirmed loaded window for Unsloth.
- Implement `PiGrantStore.current(chatId, model)` on main. It returns the currently authorized tuple and a stable lease signal, or undefined. Abort the old signal synchronously on selection loss, revision change, key replacement or withdrawal. The grant matches source ID, connection ID, canonical endpoint, endpoint revision, key revision and consent revision. Returning a fresh signal on each read denies the request.
- Supply the existing `getCredential('apiKey')` and `getProviderKey(connectionId)` methods plus the main-process fetch. No product grant or key-store implementation is installed by this batch.
- Join the Runtime inference port to `sendWithConsent` for every turn, continuation and summary. Serialize its admitted body object, forward the operation abort signal, await delivery credit and split large sanitized events on code point boundaries for the 64 KiB IPC chunks. The success transport status is 200. Feed usage to the host journal under the request ID.
- Phase 3 owns persistent grants, atomic revisions, window-bound confirmation and the picker. The implementation keeps both launch records in the assigned source file. It uses positive safe-integer revisions to match Batch 1A.
- The pure function `estimatePiCapacity(bytes: number, window: number, outputReserve: number, measuredBytesPerToken?: number): PiCapacityEstimate` returns `estimatedTokens` for input, `window`, and `shortfall` including output and 512 tool-result tokens. The default is ceil(serialized UTF-8 bytes / 2.5). A complete provider reply with positive prompt usage calibrates subsequent sends on main. The measured ratio is request bytes divided by the sum of input, cache reads and cache writes. Dividing that ratio by 1.1 adds a 10% token margin before clamping the effective ratio to [2, 5]. Samples belong to one live grant, chat, model and binding tuple. They expire with the lease. Request and SSE-event limits are 1 MiB. Total response limit is 16 MiB. Connection, inactivity and request deadlines are 30 seconds, 90 seconds and 10 minutes respectively.

## Failure contract

Import `PiInferenceError` and `PiInferenceFailure` from `pi-consent.ts`. The error's `code: PiInferenceFailure` is the fixed message. It carries no underlying exception or cause. Its stack contains the class name and reason. The optional numeric fields are `status`, `estimatedTokens`, `window` and `shortfall`.

| Reason code | Meaning |
|---|---|
| `no-consent`, `source-changed` | The host could not establish a grant, or the selected tuple or lease changed. |
| `key-missing`, `key-rejected`, `rate-limited` | The exact slot was unavailable, the endpoint returned 401/403, or the endpoint returned 429. |
| `over-capacity` | The error includes the estimated input tokens, window and token shortfall after both reserves. |
| `invalid-request` | Request schema, model or output bounds failed. |
| `server-unreachable`, `server-error` | The transport failed, or the provider returned a failed status or SSE error. Only the latter includes numeric HTTP status. |
| `timeout`, `aborted` | A host deadline expired, or the caller or consumer cancelled. |
| `response-invalid`, `response-too-large`, `key-echo` | Main refused a malformed, oversized or secret-reflecting stream. |

## Verification

- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-consent.spec.ts apps/ptah-electron/src/di/pi/pi-inference.spec.ts` passed 38 tests across two suites.
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/pi-model-source.spec.ts` passed 19 tests.
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.spec.ts` passed the 59 existing Pi CLI regression tests in the original batch.
- `npx eslint apps/ptah-electron/src/di/pi/pi-consent.ts apps/ptah-electron/src/di/pi/pi-consent.spec.ts apps/ptah-electron/src/di/pi/pi-inference.ts apps/ptah-electron/src/di/pi/pi-inference.spec.ts libs/backend/auth-providers/src/lib/auth/pi-model-source.ts libs/backend/auth-providers/src/lib/auth/pi-model-source.spec.ts libs/backend/auth-providers/src/index.ts` exited 0.
- `npx prettier --write apps/ptah-electron/src/di/pi/{pi-consent,pi-inference}{,.spec}.ts libs/backend/auth-providers/src/lib/auth/pi-model-source{,.spec}.ts` formatted the six new files.
- Scoped `ptah_get_diagnostics` twice returned unavailable after its 45-second deadline. A temporary TypeScript configuration extends the Electron spec configuration, selecting the seven changed TypeScript files and Electron ambient declarations. `npx tsc --noEmit --project "$check_dir/tsconfig.json"` exited 0.

The Anthropic test transport asserts the production URL and maps its path to the owned loopback listener. Both protocols use fake keys. Tests cover zero lookups and sends for absent or mismatched grants, every byte split in a reflected SSE response and every internal split of the fake key over two model text deltas in each protocol. The direct live endpoint, live Unsloth, forced SDK compaction, durable journal, persistent grant UI and end-to-end worker/shell leak scans require their respective integration batches. Pricing and spend enforcement belong to the journal phase.

Coordinator review coverage includes English, code, Arabic and CJK byte estimates, measured ratios and clamps, exact capacity boundaries, chat/binding separation, every failure code, and scans of error text, serialized errors and stacks for fake secrets and provider messages.

The repository TypeScript skill was available. This batch changes host code only.

## Coordinator change

The first byte and idle limits are now data in `PI_MODEL_SOURCES`: 5 and 3 minutes for Unsloth, 60 and 90 seconds for Anthropic. The key lookup keeps 30 seconds and the whole request keeps 10 minutes. A slow local model can read a long prompt for longer than the former 30 seconds.
