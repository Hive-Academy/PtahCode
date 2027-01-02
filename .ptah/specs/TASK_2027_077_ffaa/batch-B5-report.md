# Batch B5 report: prompt isolation in the chat session service

Verdict: the two places in the chat session service that added text to a turn are gated. U1 is
**not fully met yet**: the renderer and the child, handoff and notice paths can still send Ptah text
to a custom agent (see "Gaps"). Nothing was run against a real agent process.

## Files

Under `libs/backend/rpc-handlers/src/lib/chat/session/`:

- CREATED `prompt-isolation.ts`: `isPromptIsolatedProvider(providerId)`, the one helper
- MODIFIED `chat-session.service.ts`: the two gates
- CREATED `chat-session.prompt-isolation.spec.ts`

## Gated in this batch (`chat-session.service.ts`)

| Place | Line | For a custom agent |
| --- | --- | --- |
| Phase and skill text on a phase launch | 4133 | Not appended. The prompt is the caller's prompt. |
| Note about interrupted subagents on a follow-up | 4832 | The injector is not called. The subagent records stay as they are: not claimed, not retired. |

The first gate reads the provider that was resolved for the launch. The second reads the provider
stored with the session, so a later provider switch in the workspace does not change the answer.

## Audited, no change needed

| Place | Where | Why |
| --- | --- | --- |
| Memory roster, recall, Ptah identity, hints, persona, output style, enhanced prompts | `provider-session-start-options.ts:182-217` | Gated by B3a. The service still puts some of these in the config, and this branch drops them. |
| Delegate-first and voice persona | `chat-session.service.ts:1813`, `:871` | They only set `systemPrompt`, which the B3a branch drops. |
| Carry-over into a custom agent | `chat-carry-over.service.ts:668`, pin in `chat-session.service.ts:1947` | Refused by B3a. The pin refuses a provider that changes before the launch. |
| Resume and `chat:resume` | `chat-session.service.ts:6991`, `:5431` | The user text is passed unchanged, or an empty prompt. |
| Queued follow-up | `provider-session-chat-adapter.ts:866` | Holds the text from the gated send. Nothing is added later. |
| Space turn | `chat-session.service.ts:2046` | The snapshot goes to the Space state, not to the prompt. |
| Knowledge injection (`forgetInjectionsOnSessionEnd`) | `knowledge-composition.ts:214`; used in `user-prompt-submit-hook-handler.ts:82` and `sdk-query-options-builder.ts:1581` | Claude SDK hooks only. A provider session never runs them. |
| Host routing reminder | `host-routing.coordinator.ts:9` | Added by the same Claude hook only. |
| Slash command at `chat:start` | `chat-session.service.ts:2157` | Classified, not expanded. The text is sent as typed. |
| Slash command on a follow-up | `provider-session-session-controls.ts:382` | Refused, nothing is sent (see "Observation"). |
| Bot session | `chat-session.service.ts:4005`, `:7042` | Bots need the Claude runtime. |
| Automatic continuation after a stream exit | `chat-session.service.ts:4166`, `:7150` | `continuationRedelivery` is set for the Claude runtime only. |
| Surface submit | `surface-submit-turn.service.ts:371` | Needs a Claude lifecycle record. The content is the user's form. |
| Files and images | `provider-session-chat-adapter.ts:1040` | User content. Sent as links and image blocks, no summary text. |

## Gaps (not changed)

1. **The renderer adds text before the RPC.** `message-sender.service.ts` (`libs/frontend/chat`)
   builds `prompt` from the user text plus:
   - the spoken-block instruction while live voice is on: lines 1589, 1883 and 2298
   - the hidden first-message preamble (workflow tabs, team builder): lines 1548-1553
   - the Command Center status block: line 1990

   The host cannot remove it safely. `authoredText` is documented as empty when the user's part is
   unavailable, and review comments leave out their file and line there. Sending it instead could
   drop user content. Fix: skip the three additions in the renderer when the tab's provider is a
   custom ACP id.
2. **Child sessions.** `session-spawner.service.ts:1810` and `:6322` put the Ptah child contract in
   front of the task. If the workspace provider is a custom agent, `startAgentChildSession`
   (`chat-session.service.ts:2697`) sends that prompt. So this batch removes the phase text of a
   phase launch, but not the contract. The watchdog replay (`session-spawner.service.ts:4112`)
   rewrites the prompt too.
3. **Handoff into a custom agent.** `startHandoffSession` (`chat-session.service.ts:2822`) sends
   text written by another agent. B3c refuses a private source, but not a custom target.
4. **Notices sent into a live session** by `sendMessageToSession` in `cli-agent-runtime`:
   `agent-report-router.service.ts:632, 1131`, `lane-completion-notifier.service.ts:686, 1031, 1581`,
   `parent-notice-gate.ts:199, 269`, `parent-delivery-drainer.service.ts:521`,
   `session-spawner.service.ts:2547, 2584, 2634, 5770, 6001`. Also
   `peer-session-messenger.service.ts:128` in `agent-sdk`. I found these by search and did not trace
   which of them can reach a custom agent.

## Decision needed for gaps 2 to 4

- **Gaps 2 and 3, recommended:** refuse the start when the target is a custom agent, as
  `startHandoffSession` already does for Pi. Both checks fit in `chat-session.service.ts`. I did not
  add them because they remove a capability, and a child without its contract cannot report back.
  The alternative is to allow them as an exception to U1.
- **Gap 4:** decide if a custom agent with Ptah tools on may get results of lanes it started itself.
  If not, one gate in `ProviderSessionChatAdapter.sendMessageToSession` needs a way to tell a notice
  from a user turn, because not every caller sets `origin`.

## Observation

A follow-up that starts with `/` is refused for a custom agent, so the agent's own slash commands
work only in the first message. The cause is `chat-slash-command-router.service.ts:628` with
`provider-session-session-controls.ts:382`.

## Verification

All commands ran through `node scripts/verify.mjs --exec --light --task p1-b5`.

| Check | Result |
| --- | --- |
| Jest, new spec | 16 tests passed: 4 custom agent, 3 built-in provider, 9 helper |
| Jest, neighbours: `chat-continue.provider-session`, `chat-session-agent-child`, `chat-session.native`, `chat-session.follow-up-queue`, `chat-subagent-context-injector.service`, `chat-carry-over.provider-session` | 6 suites passed |
| `tsc` `tsconfig.lib.json` and `tsconfig.spec.json` | No errors |
| ESLint, 3 files | 0 errors, 1 warning: `chat-session.service.ts` is over the line limit, as before |

The custom-agent tests compare the text given to `startChatSession`, `resumeSession` and
`sendMessageToSession` with the user's text, spaces and blank lines included. The built-in tests use
the same setup and still get the phase text, the skill text and the note. ESLint skipped
`@nx/enforce-module-boundaries` because no project graph is cached; CI runs it.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Gate at the call site, not in the injector | Call site, or a provider argument on the injector | The service already has the stored provider id | Yes |
| Leave the interrupted records alone | Leave, or retire them | The agent was not told about them | Yes |
| Do not replace `prompt` with `authoredText` | Replace, or report | `rpc-chat.types.ts:108`, `review-comment-draft.store.ts:226` | Yes |
