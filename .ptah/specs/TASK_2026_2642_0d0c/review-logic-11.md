| R10 item | Verdict | Note |
|---|---|---|
| Major 1 · Parent recovery | FIXED | chat-session.service.ts:5782–5792,5844–5845,5926–5937 keeps the original parent preflight. Only bots get the new checks. |
| Major 2 · Stop during refresh | FIXED | bot-conversation.store.ts:328–331 returns success after acknowledgement in the same open conversation. The panel checks revision and generation. |
| Major 3 · Stop of another run | FIXED | bot-conversation.store.ts:263–276,395–399 retains one ID by bot, root, mode and draft revision or text. Stop leaves it intact. See the new same-run case below. |
| Minor 1 · Ordinary streams | FIXED | sdk-agent-adapter.ts:1765,2149,2457 limits metadata to bot admissions. chat-stream-broadcaster.service.ts:343–366 keeps one ordinary attachment lookup. |
| Minor 2 · Resume hook test | FIXED | chat-session.bot.spec.ts:1151–1175 requires the hook to throw before the launch spy runs. |

## Blocker

None.

## Major

**Retrying a cancelled follow-up silently drops the resend.** While B runs, queue A and click Stop before the message reply. Let A’s queued reply arrive first. bot-conversation.store.ts:292–304 keeps A’s ID and returns false. Stop then cancels A at bot-run-pump.ts:473–484. The store keeps the ID at bot-conversation.store.ts:395–399. The composer already contains A, so bot-conversation-panel.component.ts:357–367 leaves its revision unchanged.

Press Enter. bot-conversation.service.ts:212–236 returns the existing cancelled row without enqueueing. bot-conversation.store.ts:328–331 reports success. bot-conversation-panel.component.ts:343–349 clears A. No RPC failure is needed.

Correlate the queued reply’s run ID with Stop’s cancelled IDs and retire only a match. If an uncertain retry returns a cancelled row, retire that key and keep the draft for an explicit resend. Extend bot-conversation.store.spec.ts:712–780 with A in the cancellation list and assert a fresh ID on resend.

## Minor

**Stop can miss restoring cancelled text.** Queue A behind B. Let A’s acknowledgement arrive, then complete Stop before A’s refresh finishes. bot-conversation-panel.component.ts:364–366 skips restoration because A is still visible. The late success at bot-conversation.store.ts:330–331 then clears A at bot-conversation-panel.component.ts:343–349. Clear the unchanged draft on acknowledgement before refresh, or restore matching cancellations with a new revision. Test successful Stop in bot-conversation-panel.component.spec.ts:1281–1351.

## Checks

Compared the working diff and HEAD `1a3fb99c41`. CR-5076076230 still guards query launch and enqueue. CR-5076076251 skips reused streams and ends only the created token at chat-session.service.ts:2782–2787,2881–2898,2919–2934,5926–5941. Focused Jest passed 167 tests in seven suites. The two findings come from tracing callback order.

VERDICT: CHANGES-REQUIRED
