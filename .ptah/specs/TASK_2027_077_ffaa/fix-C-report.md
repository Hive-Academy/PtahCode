# Fix C: renderer adds no text to a custom ACP prompt

**Verdict:** the three reported additions, and a fourth found here (the `ultracode:` prefix), are no longer sent to a custom ACP agent. Whole messages that Ptah writes itself are not gated and need a decision (gap 1).

## Files

- MODIFIED `libs/frontend/chat/src/lib/services/message-sender.service.ts`
- MODIFIED `libs/frontend/chat/src/lib/services/message-sender.live-voice.spec.ts`

## What was gated (`message-sender.service.ts`)

| Addition | Gate | Paths |
| --- | --- | --- |
| First-message preamble, live-voice block, Command Center status | `promptFields`, line 2020: the prompt is the raw `content` | start (1625), queued (1923), continue (2350) |
| `ultracode: ` prefix while Ultracode mode is on | `send`, line 1329 | every send, before the text reaches the bubble or the queue |

- The live-voice code also escapes `<system-reminder>` tags that the user typed. A custom agent now gets them as typed.
- The live-voice instruction is not recorded as delivered when it was not sent (1647, 1944, 2386).
- The preamble is still taken from the tab at the start, and a failed start restores it. A retry on another provider therefore still has it.

## Provider used for the decision

`chat:start` and `chat:continue` carry no `providerId`. The sender uses the value it stores on the tab.

- **New start:** the provider it is about to write to the tab (`startProviderOf`, 1092). This is the old inline expression, moved to a helper. A provider left from an earlier start is ignored.
- **Existing session, or start still in flight:** the provider stored on the tab (`sendsUserTextOnly`, 1107).
- **Existing session with an unknown provider:** the active provider. This changes nothing unless a custom agent is active.
- **Bot tab:** never treated as custom.

## Other places checked

- `firstMessagePreamble`, `withCommandCenterStatus` and `narration.apply` build a prompt only in this file. The workflow launcher, team builder and harness launcher only store a preamble on the tab.
- `apps-session.service.ts` and `space-chat-dock.component.ts` call the chat RPCs directly and send the user's text. The Apps page also sets `options.systemPrompt`; the B5 report says the host drops that field for a custom agent.
- `systemPrompt`, `sessionRole` and `delegateFirst` are still sent as separate fields. They are not prompt text. B5 covers the system prompt on the host.

## Verification

Jest, tsc and eslint ran through `node scripts/verify.mjs --exec --light --task p1-fixC`.

- **Jest:** 4 `message-sender` specs, 285 passed (6 new). A separate run of `host-data`, `question-cards` and `voice-narration` specs: 43 passed.
- **New cases:** start, follow-up and queued sends to a custom agent with voice, status, preamble and Ultracode all on; failed start; unknown provider; and the same additions unchanged for `anthropic`.
- **`tsc` lib:** passed.
- **`tsc` spec:** FAILED, 416 errors. None is in the two changed files. I did not run it on the base commit. CLAUDE.md requires this check for backend, shared and Electron projects, not for frontend ones.
- **eslint:** 0 errors, 1 `max-lines` warning on the service. The file was already far over the limit.
- **Visual check:** not needed, no template or style changed.

## Gaps

1. **Messages that Ptah writes itself (decision needed before P2).** These are whole turns, not additions to the user's text, so I left them:
   - The budget hand-off message, which can go out without a click: `session-auto-handoff-coordinator.service.ts:442`. The manual one is at `session-budget-actions.service.ts:336`.
   - Button actions: resume agents (`chat-view.component.ts:1895`) and ask the agent about a conflict (`conflict-banner.component.ts:511`).
   - The sub-agent follow-up, which wraps the user's text: `subagent-follow-up-prompt.ts:19`.

   Recommended: turn off the automatic hand-off for custom agents, because the user does not trigger it. Decide if the button actions count as the user's content.
2. **Image without text.** The composer sends "What is in this image?" (`chat-input.component.ts:2234`). The user sees it in the bubble. Removing it needs an empty prompt to be accepted by the sender and the host.
3. **Start in a background workspace.** The renderer does not know that workspace's provider, so the additions stay. This can happen when a voice send runs after the user left the workspace.
4. **Lost session file with Ultracode on.** If a built-in session's file is missing and the sender starts a new chat on a custom agent, the text already has the `ultracode:` prefix.
