# Live provider session tab routing

## Cause and fix

Closing a tab leaves the provider record alive. History-only resume recorded a queue binding, but the adapter and host kept the opening tab. The next send reused that tab.

- chat-session.service.ts:2797 passes the sender after drive and queue checks. Line 3243 binds only successful explicit activation. routing-agent-adapter.ts:183 forwards activation to the owning provider adapter.
- provider-session-chat-adapter.ts:271 updates the current record and host together. Lines 307–310 cover live resume with and without a prompt. Lines 540 and 579 carry the sender through immediate and held turns. Peer messages leave routing alone.
- provider-session-chat-ports.ts:200 and provider-session-chat-host-ports.ts:233 give the broadcaster a per-turn destination before iteration. Notices, controls and new approvals read the committed tab.
- Two extra files were necessary. libs/shared/src/lib/types/ai-provider.types.ts:134,436 types the optional send and activation inputs. provider-session-turn-stream.ts:45,78,215 retains the queued tab and commits it on prompt receipt before the first event. Refusal leaves the previous binding in place.

## Routing decisions

- A running turn stays on A, including steers. A queued message from B moves the session only when its own turn starts and is accepted. No stream is restarted or duplicated. See chat-follow-up-queue.service.ts:275 and chat-stream-broadcaster.service.ts:245.
- A busy activation leaves the running route intact. On close, permission-handler.service.ts:141–184 retargets a pending card to a surviving tab showing that session. Without a survivor the renderer closes it, so a later reopen cannot recover it. provider-session-approval-presentation.ts:168,218 accepts replies by request ID.
- provider-session-chat-adapter.ts:236,258 resolve the updated tab for live lookup and permission checks. MCP uses the stable session caller in provider-session-open-request.ts:264. Stop uses the session in chat-session.service.ts:3350 and the broadcaster tracks the sending tab at chat-stream-broadcaster.service.ts:268.
- pi-composition.ts:256,665,683,772 preserves the ports and pins consent to the original Electron window and frame. There is no extra chat tab copy. provider-session-composition.ts:812 reads the current tab for controls.
- Codex has the same stale-tab risk. codex-chat-adapter.ts:827 stores the opening tab, codex-session-binding.ts:133 sets a separate Electron map, codex-chat-host-ports.ts:774 reads it and codex-chat-event-callbacks.ts:66 captures the tab. This requires separate changes, so Codex and Claude behavior is unchanged.

## Verification

- First reproduced expected B, received A with the real adapter and host ports. provider-session-chat-host-ports.spec.ts:212 now passes A → B → A using a fake provider and draining broadcaster.
- chat-session.native.spec.ts:1063 covers close, history-only reopen, drive refusal, send and activation. provider-session-chat-adapter.spec.ts:620 covers refusal, live resume, queued delivery and steering.
- Focused Jest passed 303 tests across seven suites. Both agent-sdk and rpc-handlers passed tsc --noEmit for lib and spec configs after Ptah diagnostics timed out. ESLint found no errors and two max-lines warnings in the adapter and service.
- No live Electron, provider, consent dialog, build or end-to-end run. Renderer approval transfer and Codex routing were inspected in source.
