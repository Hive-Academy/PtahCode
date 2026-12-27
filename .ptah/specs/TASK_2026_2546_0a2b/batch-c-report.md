# Batch C — recording accepted user submissions

## Files
- `apps/ptah-electron/src/di/expected-resolvable.ts`
- `apps/ptah-electron/src/di/phase-2-libraries.ts`
- `apps/ptah-electron/src/di/provider-session-composition.ts`
- `libs/backend/gateway-chat-bridge/src/lib/gateway-chat-bridge.spec.ts`
- `libs/backend/gateway-chat-bridge/src/lib/gateway-chat-bridge.ts`
- `libs/backend/messaging-gateway/src/lib/adapters/adapter.interface.ts`
- `libs/backend/messaging-gateway/src/lib/adapters/discord/discord.adapter.spec.ts`
- `libs/backend/messaging-gateway/src/lib/adapters/discord/discord.adapter.ts`
- `libs/backend/messaging-gateway/src/lib/adapters/slack/bolt.adapter.spec.ts`
- `libs/backend/messaging-gateway/src/lib/adapters/slack/bolt.adapter.ts`
- `libs/backend/messaging-gateway/src/lib/adapters/telegram/grammy.adapter.spec.ts`
- `libs/backend/messaging-gateway/src/lib/adapters/telegram/grammy.adapter.ts`
- `libs/backend/rpc-handlers/src/index.ts`
- `libs/backend/rpc-handlers/src/lib/chat/di.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.ts`
- `libs/backend/rpc-handlers/src/lib/chat/ptah-cli/chat-ptah-cli.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/ptah-cli/chat-ptah-cli.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.follow-up-queue.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.host-routing.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/surface-submit-turn.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/surface-submit-turn.service.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/agent-message-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/peer-session-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/subagent-rpc.handlers.spec.ts`
- `libs/frontend/chat-types/src/lib/chat-types.ts`
- `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts`
- `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane-composer.component.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane-composer.component.ts`
- `libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts`
- `libs/frontend/chat/src/lib/services/agent-feedback/chat-agent-feedback-sender.service.spec.ts`
- `libs/frontend/chat/src/lib/services/agent-feedback/chat-agent-feedback-sender.service.ts`
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts`
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts`
- `libs/frontend/chat/src/lib/services/message-sender.service.spec.ts`
- `libs/frontend/chat/src/lib/services/message-sender.service.ts`
- `libs/frontend/core/src/lib/tokens/agent-feedback-sender.token.ts`
- `libs/shared/src/lib/types/rpc/rpc-chat.types.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.ts`
- `libs/backend/rpc-handlers/src/test-utils/user-lane-pin-fixture.ts`
- This report.

## Typed paths and identity
- Chat RPC start and continue enter `chat-rpc.handlers.ts:322,330`. `user-lane-submission-recorder.ts:30,50` filters generated origin, uses authoredText when supplied, reads ptahCliAgents synchronously, calls userLaneInventory, and deduplicates client IDs. Recording failures are isolated. The recorder retains IDs and aliases, never text.
- Ordinary start and slash start use `chat-session.service.ts:1416,1463,2184`. Local commands record before handling. SDK-backed commands record before adapter dispatch. A definite failure rolls back the receipt.
- Continue, native resumed turns, and slash routing use `chat-session.service.ts:2325,2527,2565,2713,4348`. Only the accepted authored fragment enters the registry. Automatic context is added to the outgoing prompt independently.
- Queued follow-ups use `chat-session.service.ts:2336,2704,2713`. Admission records once. Delivery, send-now and accepted retries do not reinstall the text. Withdrawal to edit returns to the composer (`queued-follow-ups.component.ts:105`), where a new submission gets a new ID.
- Voice transcript insertion (`composer-voice-button.component.ts:103`) enters the same composer submission. Attachments/references and generated image-only placeholders preserve the original typed fragment via `chat-input.component.ts:1013` and `message-sender.service.ts:1136`.
- Carry-over (`chat-carry-over.service.ts:301`) has rendered history and no newly typed fragment. Surface submit (`surface-submit-turn.service.ts:300`) cannot distinguish edited values from labels and defaults in the frozen ticket. Both record empty text. Definite surface refusal undoes it.
- Ptah CLI start and continue (`chat-ptah-cli.service.ts:171,298`) record before dispatch. Continuation uses the owning lease key. SDK UUID changes bind to the tab at :381. The configured agent name never becomes a session alias.
- Gateway platform authorship is optional in `adapter.interface.ts:27`. Discord checks slash interaction users and regular authors (`discord.adapter.ts:468,723,752`). Telegram checks the sender flag and excludes forwards/bot-mediated text (`grammy.adapter.ts:357`). Slack requires a plain user and strips the mention (`bolt.adapter.ts:302`). Missing provenance contributes nothing, including for voice without typed text. Platform acceptance/forwarding stays independent.
- Gateway durable dedup precedes inbound emission (`gateway.service.ts:780,797`). The bridge records at enqueue (`gateway-chat-bridge.ts:381,404`), before resume or fallback. Neither fallback nor stream delivery records twice. A definite dispatch failure rolls back its own receipt. Verified turns bind provider UUID changes at `gateway-chat-bridge.ts:251,1008`.
- SDK resolution/compaction (`chat-session.service.ts:710`), bare resume including fork/rewind (`chat-session.service.ts:3085`), and provider acquire (`provider-session-chat-host-ports.ts:182`) maintain identity. A fork starts empty. Tab close/session teardown (`chat-session.service.ts:965,3250,3327`) and durable delete (`session-rpc.handlers.ts:1053`) remove permission. Ordinary turn end retains it.
- Electron registers the true activation marker after registry registration (`phase-2-libraries.ts:479`), checks it in `expected-resolvable.ts:138`, and wires the native identity hook (`provider-session-composition.ts:733`). Other hosts do not register the marker.

## Generated and injected paths
- Resume agent / Resume all (`chat-view.component.ts:1752,1779`), budget Wrap up / Retry handoff (`chat-view.component.ts:1795,1236`, `session-budget-actions.service.ts:332,336`), and automatic budget advisories (`follow-up-queue.service.ts:607`, `message-sender.service.ts:1177`) carry generated origin through immediate send, queue, retry, start and continue. Schema validation is in `chat-rpc.schema.ts:47`. The host skips the registry entirely.
- Finished-subagent follow-up (`subagent-lane-composer.component.ts:450`, `chat-agent-feedback-sender.service.ts:51`) separates user feedback from the generated wrapper before sending to the parent.
- Child brief (`child-chat-session-host.adapter.ts:138`, `chat-session.service.ts:1797`) and handoff successor (`session-handoff.service.ts:1077`, `chat-session.service.ts:1921`) do not supply the recording callback. Neither the child nor its parent gains permission.
- Recovery (`chat-session.service.ts:3652,3731,3866`), automatic idle compact (`session-lifecycle-manager.ts:1062`), and cron queries (`job-runner.ts:509,673`) bypass typed admission.
- Agent-originated ptah_session_send and steer (`session-tool-handlers.ts:834`, `session-spawner.service.ts:1844`), reports (`agent-report-router.service.ts:589,973`) and lane completions (`lane-completion-notifier.service.ts:500,775,1186`) bypass the recorder. There is no SDK adapter recorder.

## Not recorded (follow-up)
- Direct `agent:sendMessage` / retry (`agent-message-rpc.handlers.ts:141,157`). The lane coordinator resolves aliases and deduplicates inside `agent-message-coordinator.service.ts:339`. The RPC cannot prove the recipient before dispatch.
- `peerSession:send` (`peer-session-rpc.handlers.ts:123`). The peer messenger validates the recipient and sends a generated relay through the sender's model (`peer-session-messenger.service.ts:127`). Acceptance cannot establish delivery of the typed text to the peer.
- Running SDK subagent steer (`subagent-rpc.handlers.ts:413,430`) has a parent tool-use ID but no separate verified MCP identity. It leaves the parent entry unchanged. The coordinator expressly deferred all three direct paths.
- AskUserQuestion (`ask-user-question.service.ts:284`) is explicitly deferred by the plan, component 2. Recommended choices and labels do not enter chat admission.

## Verification
Jest commands below use `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <paths>`. Basenames are relative to the project and expand to the files listed above.
- `libs/backend/rpc-handlers` — all nine changed spec files listed above. 440 tests passed.
- `libs/frontend/chat` — all five changed spec files listed above. 387 tests passed.
- `libs/backend/messaging-gateway` — all three changed adapter specs. 87 tests passed.
- `libs/backend/gateway-chat-bridge` — gateway-chat-bridge and gateway-chat-bridge.native specs. 102 tests passed.
- `apps/ptah-electron` — two focused DI suites. 146 tests passed.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` exited 0.
- `npx eslint` with the 46 TypeScript files in Files as arguments exited 0 with 63 warnings.
- Acceptance item 4 checks the real registry at dispatch for both “use Gemini” and the slash form. An enriched prompt containing a Codex completion retains only the typed Gemini selection. Model-side executor selection belongs to Batch B.
- Scope changes: the coordinator authorized the three platform adapters and their provenance contract. The resolved overlap-safe undo implementation belongs to the coordinator in lane-routing. Direct peer, lane, subagent steering and AskUserQuestion are deferred as above.
- No workspace build, serve, Nx, end-to-end, or live platform checks.

