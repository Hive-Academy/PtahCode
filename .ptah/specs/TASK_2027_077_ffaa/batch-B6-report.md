# Batch B6 report: child, handoff and notice isolation

Verdict: gaps 2, 3 and 4 are gated. Gap 1 of B5 (text added by the renderer) is still open, so U1 is
not fully met. Tested with fakes only; nothing ran against a real agent process.

Paths are relative to `libs/backend/`.

## Gaps

| Gap | Place | Verdict |
| --- | --- | --- |
| 2. Child contract | `rpc-handlers/src/lib/chat/session/chat-session.service.ts:2731` | Gated. `startAgentChildSession` refuses a custom agent right after the path check. |
| 2. Child route preparation | same file, `:2664` | Gated. `prepareAgentChildSession` throws the same text. |
| 3. Handoff into a custom agent | same file, `:2867` | Gated. Refused next to the Pi check, in the same form. |
| 2 and 3. Provider changes during the launch | same file, `:4056` | Gated. `launchSdkSession` checks the resolved provider again for agent-written prompts. |
| 4. Notices into a live session | `agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts:847` | Gated at one central place, see below. |
| 4. Peer relay request | `agent-sdk/src/lib/peer-sessions/peer-session-messenger.service.ts:137` | Gated separately: it sends no `origin`. Refused as `dispatch-failed`. |

**Gaps 2 and 3.** Both contract call sites in `session-spawner.service.ts` (new child and successor)
start through `startAgentChildSession`, so no change was needed in `session-children/`. The gate
that B5 put on phase text is removed: only child sessions carry a phase, and those are now refused.

**Gap 4.** `ProviderSessionChatAdapter.sendMessageToSession` refuses every message whose `origin` is
not `human` when the session's provider is a custom agent. Nothing is sent or queued. A message
without an origin is a user message and still goes through. All callers that B5 listed set a `peer`
origin, so they are covered:

- lane completion notifier, agent report router, parent notice gate, parent delivery drainer
- session spawner: parent messages, runtime warning, parent notices
- replay of held messages to a successor, and the watchdog recovery prompt (`chat-session.service.ts`)

## What the callers see

- Refusal code: `unsupported-option`, operation `injected message`. The notifier and the router
  report `delivery-failed`.
- The delivery drainer marks the entry `outcome-unknown` and does not retry. The message was in fact
  never sent, so that label is not exact.

## Remaining, not changed

1. **Renderer text (B5 gap 1)** in `message-sender.service.ts`: outside this write set.
2. **A refused child start still creates a worktree first.** The spawner creates it, gets the refusal
   and uses its normal rollback. A check before the worktree needs a new method on the host port.
3. **A handoff caller sees only the general text** "session start failed", as for Pi. The specific
   reason is in the log and in the announced tab.
4. **Watchdog recovery** (`runWatchdogRecovery`) can resume a custom agent before its prompt is
   refused. No text is sent, but the process starts.
5. **Messaging gateway** (`gateway-chat-bridge/src/lib/gateway-chat-bridge.ts:1036`) starts sessions
   on its own path. I read that it passes the message body as the prompt. I did not trace whether it
   can reach a custom agent.

## Files

- `rpc-handlers/src/lib/chat/session/`: `chat-session.service.ts`, `prompt-isolation.ts` (the two
  refusal texts), `chat-session.prompt-isolation.spec.ts`
- `agent-sdk/src/lib/provider-session/`: `provider-session-chat-adapter.ts` and its spec
- `agent-sdk/src/lib/peer-sessions/`: `peer-session-messenger.service.ts` and its spec

The messenger has one new dependency, `SDK_SESSION_METADATA_STORE`, which is optional.

## Verification

Run through `node scripts/verify.mjs --exec --light --task p1-b6`. Logs: `.ptah/tmp/p1-b6-*.log`.

| Check | Result |
| --- | --- |
| Jest, rpc-handlers, 9 spec files | 496 tests passed |
| Jest, agent-sdk, 3 spec files | 246 tests passed |
| `tsc` lib and spec: agent-sdk, rpc-handlers | No errors |
| `tsc` lib: cli-engine, platform-cli | No errors |
| ESLint, 7 changed files | 0 errors, 4 warnings, none on lines of this batch |
| `tools/di-lint/check-injects.ts` | Pass |

New cases: child start, child preparation and handoff are refused for a custom agent, also when the
workspace switches provider during the launch. Four kinds of injected message are refused, and user
messages still go through. The relay is refused for a custom sender. A built-in provider still gets
its phase text, handoff text and relay. The existing `chat-session-agent-child` and `peer messages`
specs pass without changes.

No spec runs the spawner together with the chat service. The link from the contract to
`startAgentChildSession` is checked by reading the code.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Refuse the child, not send the task without its contract | Refuse, or skip the contract | The brief: a custom agent is never a child target | Yes |
| Refuse a notice with an error, not drop it silently | Error, or drop | A silent drop would be recorded as delivered | Yes |
| Use `origin` to tell a notice from a user message | `origin`, or a check in each caller | `AIMessageOrigin` in `ai-provider.types.ts`: absent or `human` is the user | Yes |
