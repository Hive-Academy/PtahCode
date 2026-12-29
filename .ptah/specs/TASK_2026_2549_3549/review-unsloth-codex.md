# Review of the eight commits from b03788e25b to 22932a3372

## Findings

### Blocker — The shared model list ignores the approved address

`libs/shared/src/lib/providers/entries/unsloth-provider-entry.ts:24`, `libs/backend/auth-providers/src/lib/provider-models.service.ts:863`

A user configures Studio on a different local port and saves the key for that instance. Chat uses the override, but refreshing the shared model list still selects the default instance. If the default instance is absent, discovery fails. If present, it receives a request intended for the other instance.

Confirmed by tracing the stored-key branch in `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts:597–602,691–695` through the registry lookup and authenticated catalog request at `provider-models.service.ts:635,861–864,895,918–926`. The catalog uses a fixed endpoint. No live request was made. Resolve chat and catalog from the same approved address and invalidate cached models when it changes.

### Blocker — The SDK path does not bind the saved key to an address

`libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:826–842`, `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts:597–602,691–695`

After setup, changing the provider address leaves the existing key selected on the next SDK configuration. The handler validates the URL and stores it. The strategy reads the override and the stored key independently and returns them together. This path has no equivalent of Pi's check that the approved origin still matches. Require renewed approval for reuse at a changed destination.

Confirmed by source inspection of the handler and strategy. Whether every UI route separately prompts before saving a change is unconfirmed. No network delivery was tested.

### Major — A missing Studio key can be treated as configured

`libs/shared/src/lib/providers/entries/unsloth-provider-entry.ts:16`, `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts:620–658`

With no stored Studio key and a shell bearer token for another provider, SDK configuration can report success using that unrelated credential. The user should instead be prompted for the Studio key. Confirmed by tracing the ambient snapshot in `libs/backend/auth-providers/src/lib/auth/auth-manager.ts:348–354,448–450` and the new entry's token variable through the fallback. This is a static finding about the SDK strategy. Pi requires a stored key.

### Major — The shared catalog accepts context sizes for unloaded models

`libs/backend/auth-providers/src/lib/models-api-parser.ts:71–72,91–93`, `libs/backend/auth-providers/src/lib/provider-models.service.ts:953`

For a row with `loaded: false` and positive `context_length`, Pi leaves the window unknown but the shared catalog records it as provider-confirmed capacity. A model loaded later with a smaller window can therefore have an overstated budget. Confirmed by tracing parsing and registration at `provider-models.service.ts:729,504–513` and comparing `libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.ts:72–75`. Apply the loaded check to Unsloth in both routes. Actual server rows were not sampled.

### Major — The existing integration test fails under the new eviction rule

`libs/frontend/chat-streaming/src/lib/streaming-handler.service.spec.ts:758`

After one message start and 5,000 deltas, the test requires the start to be gone. Focused Jest reproduced the failure with expected false and received true. The retained start is intentional. Update this assertion to require the start and newest delta to survive and the oldest delta to be gone.

### Minor — Overlapping messages can make eviction scan thousands of entries

`libs/frontend/chat-types/src/lib/chat-types.ts:241–249`

With 2,500 distinct starts followed by one delta for each in reverse order, the next insertion examines 2,501 entries. As the newest starts lose their deltas, subsequent insertions still traverse the protected prefix. This adds linear work per insertion and can accumulate quadratic work over a burst. Confirmed by counting loop iterations for that ordering at the 5,000-event cap. Ordinary interleaved start/delta pairs have a short prefix. Frequency in real sessions and wall-clock impact are unconfirmed.

### Minor — An overridden Studio port can identify the model as Ollama

`libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:289–300`

A non-default loopback port such as 9000 misses the exact registry match. The hostname scan selects Ollama first, so the system prompt can use the wrong provider identity. Confirmed from the order in `libs/shared/src/lib/providers/provider-registry.ts:257–260`, the Ollama address in `libs/shared/src/lib/providers/entries/local-provider-entry.ts:36` and the prompt lookup at `sdk-query-options-builder.ts:2689`. Prefer the resolved provider ID when available.

## Other checks

- Pi checks literal loopback addresses and rechecks the origin and revision after the catalog permission dialog (`pi-model-source.ts:83–102`, `pi-settings.ts:182–242`). The SDK and shared catalog findings above concern separate paths.
- In `pi-worker.ts:86–112,254,443,858`, credit alone bypasses the flush. Invocation and settlement still flush pending text first. The worker tests recovered the full 400-piece and 200-piece strings. Their helper searches by message type, so strict ordering rests on the send path inspection as well as those tests.
- `pi-tools.ts:203–214` joins nonempty text-only results and preserves mixed responses. `native-tool-bridge.ts:316–345` checks a single part against the exact set of fixed strings. It checks text alone, so an identical fixed string from a different tool would also pass. No such producer was confirmed.
- At `chat-types.ts:249` the fallback removes the oldest entry if all are protected. With distinct starts and consistent buckets, a cap of one and an incoming delta for that start necessarily loses the start. No production cap of one was confirmed. Remaining entries retain relative insertion order. History and subagent readers inspected did not require a contiguous FIFO suffix. The failing assertion above did.
- The Pi setup action opens the drawer and its normal close handler requests a refresh. Both transcript construction paths use the tree start when present. These checks used source inspection and Angular tests. No live UI or Studio session was exercised.

## Focused verification

Jest ran 13 suites in five projects, one project at a time. Electron passed 87 tests, chat passed 197, auth providers passed 32 and the native bridge passed 31. Chat streaming passed 84 of 85. The only failure was the FIFO expectation above.

## Verdict

**Request changes.** Bind SDK and catalog requests to the approved destination, require a Studio-specific credential, align context handling and correct the failing integration test before merging.

## Coordinator response

- Fixed: the model list now uses the same changed local address as chats.
- Fixed: a model that is not loaded reports no confirmed context size.
- Fixed: the older test now expects the message start to stay.
- No change: a saved key follows an address that the user changes. All built-in key providers work this way, and the user sets the address.
- No change: the environment fallback is the shared rule for every provider of this type.
- No change: the longer scan needs thousands of open messages at once. The Ollama name needs a changed port and affects only a name in the prompt.
