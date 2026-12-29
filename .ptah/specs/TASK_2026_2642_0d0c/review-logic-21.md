# R21 logic review

Static review against `bf1fc8b750`. File references are relative to `libs/frontend/bots-ui/src/lib/`.

| Item | Result | File and line | Scenario |
|---|---|---|---|
| 1 | no defect found | bots-page.component.ts:576–584, 608–614 | Selecting B clears A. Opening Talk for B requires a matching bot and root to reuse the store. Opening B invalidates A's pending send. |
| 2 | no defect found | bot-conversation.store.ts:590–595, 636–646, 659–667, 937–943 | All three sequence checks precede deletion handling. Clearing advances the open and mutation sequences, so even mandatory post-mutation sync exits before fetching runs or restarting polling. |
| 2 | MINOR | bot-conversation.store.ts:325–329, 618, 643–646 | Delete the bot in another window while Talk is open, then send before the next poll. Send records the failure, but the immediate status lookup returns BOT_NOT_FOUND and clears that error. Talk stays open showing Idle with a disabled composer and no explanation or Retry. Preserve a missing-bot error after clearing or leave Talk with a notice. |
| 3 | no defect found | bot-conversation.store.ts:367–370, 613–616 · bots-page.component.ts:418–427 | The message RPC has a timeout. The current send releases its flag in finally. Clear and reopen reset it independently. Outside Talk the effect tracks busy and conversation, so it releases an idle conversation after settlement. |
| 4 | no defect found | bots-page.component.ts:429–440, 547–552 · bot-conversation.store.ts:629–645 | Status uses the held root. A bot present only in another root cannot serve that conversation. Switching workspaces invalidates the old request. |
| 5 | MINOR | bots-page.talk.spec.ts:709–729 | If Back ignores clicks while sending, Talk remains mounted and both assertions still pass. Assert the conversation panel is gone after clicking Back and before resolving the send. |
| 5 | MINOR | bot-conversation.store.spec.ts:3099–3103 | If clear leaves the interval running, every tick still exits before calling status because the bot ID is null (bot-conversation.store.ts:631, 933–943). The mock stays silent even with a leaked timer. Verify the active interval is cancelled using fake timer counts or its handle. |

VERDICT: DEFECTS FOUND
