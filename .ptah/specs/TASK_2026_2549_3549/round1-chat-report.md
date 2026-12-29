# Chat lane report

Items 1–4 passed focused tests. Dispatch and restored billing passed. Items 5–7 remain open. The coordinator reassigned item 8.

## Behavior

- `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts:253` adds an optional manual compaction capability. The chat router admits Pi at `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts:372` and preserves the refusal for other provider sessions.
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-session-controls.ts:195` acquires the live session, publishes start and successful completion events, and releases the turn on failure. The adapter connects session acquisition and queue draining at `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts:120`.

- Item 2 expands user-typed commands at `apps/ptah-electron/src/di/pi/pi-command.ts:7` using discovery for the chat root and the native reader for enabled plugin skills. Only the selected body enters the turn. File includes and shell lines remain text. Unsupported built-ins, unknown commands and oversized input fail before worker dispatch. The journal holds the expanded SDK entry and projects the typed text for replay at `apps/ptah-electron/src/di/pi/pi-history.ts:437`.
- First-message provenance comes from the child lane. Follow-ups enter through the user slash router. The chat adapter checks the Pi profile and explicit marker before requesting expansion. Internal messages use the ordinary send path.

- Item 3 at `apps/ptah-electron/src/di/pi/pi-question.ts:23` and `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:430` uses the existing question card. Pi binds the session and tab on the host, suspends the operation deadline while waiting, and denies on cancellation or failed delivery. The existing auto-resolved event removes a cancelled card by its question ID. It carries no invented answers. Claude keeps its default timeout behavior.
- Item 4 at `apps/ptah-electron/src/di/pi/pi-todo.ts:14` adds bounded TodoWrite input to both initial tool sets. Existing tool events and journal replay supply the todo view. First-request token counts for small and full profiles were 1688/2085 for OpenAI and 1750/2147 for Anthropic.

## Joins

- `settingsConnection(): ReturnType<typeof createPiConnection> | undefined` is available on the Electron composition. `apps/ptah-electron/src/di/pi/pi-composition.ts:236` creates the connection lazily. Generation uses this same instance and stays unavailable when disabled. Explicit settings access works while disabled. Disposal and initialization failure return undefined.
- `apps/ptah-electron/src/di/pi/pi-gate.ts:89` validates host-provided `configuredAgent` with name, providerId, credentialSource and updatedAt. The host card requires the configuration ID and identity for a configured agent. The approval identifies the agent, provider and key source. Gate compares the prepared card at execution. The child lane supplies the host preview. The spawn schema test requires `ptahCliId` and checks the forbidden fields.
- `apps/ptah-electron/src/di/pi/pi-billing.ts:3` maps the host request source to the billing basis used by both Pi history and live usage. `pi-runtime.ts:640` and `pi-isolation.ts:526` attach it to each broker update and the final sum. The adapter forwards the complete usage through provider-session-turn-stream.ts to the ledger. Both source types passed adapter integration tests. The settings lane owns the event and ledger files. The ledger signatures remain `record(model, usage, duration, contextCapacity)` and `priceTurn(model, usage, billingMode, profile?)`. The runtime test at `apps/ptah-electron/src/di/pi/pi-runtime.spec.ts:1660` checks two progress updates and the aggregate for each source.
- For item 2, the child lane supplies the initial user-input marker and the Pi adapter consumes it. Existing discovery precedence at `libs/backend/workspace-intelligence/src/autocomplete/command-discovery.service.ts:297` is built-in, project commands, user commands, then workspace skills. Plugin skills use the native reader.

- Guarded start and follow-up require the optional native `guardedPrompt(input, checkBeforeDispatch)`. The Pi channel keeps the callback beside the transfer and checks it before its first chunk. A refusal clears that transfer without consuming sequence or credit. A closed session also refuses a waiting prompt. ACP refuses guarded calls before acquisition.
- `ProviderSessionChatAdapter.effectiveRoute(sessionId: string)` returns the guarded live session's target, model, permission and network disclosure, or undefined. Network allow means no whole-session network block.
- Pi history reconstructs session stats from observed host receipts through the existing usage ledger. Missing receipts leave the billing field absent. The RPC history port preserves that snapshot.

- Item 5 depends on the consent owner extending `EchoGuard.observe(value: unknown): void` in `apps/ptah-electron/src/di/pi/pi-consent.ts:101`. The call in `consume` at line 239 runs before forwarding each frame. The guard currently tracks Anthropic text and tool-input fragments at line 124. Route newly supported thinking and signature fragments through the existing cross-frame check before enabling extended thinking. Verify with synthetic credentials across multiple reasoning frames and a benign stream. This file belongs to another lane.
- Ownership of `apps/ptah-electron/src/di/pi/pi-tools.ts` and `pi-gate.ts` is released to the child lane at exit.

## Changed files

- `apps/ptah-electron/src/di/pi/pi-composition.ts`
- `apps/ptah-electron/src/di/pi/pi-composition.spec.ts`
- `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-session-controls.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-native-controls.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-native-controls.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.provider-session.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-tools.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-gate.ts`
- `apps/ptah-electron/src/di/pi/pi-gate.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-billing.ts`
- `apps/ptah-electron/src/di/pi/pi-history.ts`
- `apps/ptah-electron/src/di/pi/pi-isolation.ts`
- `apps/ptah-electron/src/di/pi/pi-runtime.ts`
- `apps/ptah-electron/src/di/pi/pi-runtime.spec.ts`

- `apps/ptah-electron/src/di/pi/pi-command.ts` and `pi-command.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-history.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-prompt.ts`

- `apps/ptah-electron/src/di/pi/pi-question.ts`, `pi-todo.ts`, `pi-tools.ts` and `pi-prompt.spec.ts`
- `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts` and its spec
- `libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts` and its spec

- `apps/ptah-electron/src/di/pi/pi-protocol.ts`, `pi-restored-stats.ts` and `pi-restored-stats.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-history-port.ts`

## Verification

Focused Jest, in band with coverage disabled.

| Suites | Result |
| --- | --- |
| Pi composition, history and command expansion | 3 suites, 68 passed |
| Provider session chat adapter | 71 passed |
| Slash router and native controls | 14 passed |
| Pi Gate and tools | 79 passed |
| Pi runtime including both billing sources and injected worker billing field | 97 passed |

Question service, permission handler and chat adapter passed 225 tests. Pi runtime passed 101. History, tools, Gate and prompt passed 111. Composition passed 44 after correcting a spec type error.
   
Guarded dispatch: 73 adapter tests and 104 runtime tests passed. Restored billing: 47 tests across composition and restored stats passed, plus 9 history-port tests.

Guarded-dispatch join reconfirmed. The focused adapter rerun passed both selected tests (71 skipped), including exactly one successful prompt after refusal, an empty busy queue and guarded ACP refusal.

Scoped diagnostics timed out. No live app or model test was run.

## Open points, round 2

For guarded ACP admission, propagate the callback from `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts:293` through `runPromptTurn` to `acp-session-runtime.ts:2055` after mode negotiation and cursor capture. Resolve the caller only after dispatch. The current contract refuses ACP guarded calls.

## Open

Effort, images and public fetch assessment remain open. Item 8 belongs to a later lane. The local-model capability declaration is deferred to round 2. No renderer, real account, or live inference verification was performed.

