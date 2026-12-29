# B4b: long Antigravity turns, background state and stuck notice

Sources, in order of authority: `b4-review.md` section "B4b" (binding amendments 1-6), `decisions.md`,
then Part 2 of `b4-plan.md`. Follow `lane-rules.md`. B4a (steer) is out of scope and is not present.
An amendment wins over the plan where they differ.

The coordinator wrote the shared contracts. Read them first, do not change them:
- `libs/shared/src/lib/types/execution/stream-background.ts`: `SessionTurnState.backgroundWorking`,
  `.stallNotice`, `.generatingTasks`, `TurnStallNotice`.
- `libs/shared/src/lib/types/sdk-hook.schemas.ts` and `libs/worker-protocol/src/lib/chat-profile.ts`.

Meaning on the wire: the backend sets the three fields only while `phase` is 'generating' and only for
an Antigravity chat. It sends `generatingTasks: []` at admission. A terminal state omits all three.
`timestamp` stays the admission time during the whole turn. Every change increments `revision`.

## B4b-1: runtime and turn state (codex). Amendments 1-4 and the backend part of 6
- `libs/backend/provider-session-contracts/src/`: `index.ts`, `lib/provider-session-events.ts`,
  `lib/flat-stream-projector.ts`, `lib/cli-segment-projector.ts`
- `libs/backend/acp-runtime/src/lib/`: `acp-vendor-profile.ts`, `profiles/antigravity-acp-profile.ts`,
  `acp-session-runtime.ts`, `acp-session-update-mapper.ts`
- `libs/backend/agent-sdk/src/lib/`: `helpers/session-turn-state.registry.ts`,
  `provider-session/provider-session-chat-adapter.ts`, `provider-session/provider-session-turn-stream.ts`
- `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts`
- Specs of these files. Report: `b4b1-report.md`.

## B4b-2: renderer (gemini). Amendments 4 (renderer part) and 5
- `libs/frontend/chat-types/src/lib/chat-types.ts`
- `libs/frontend/chat-state/src/lib/tab-manager.service.ts`
- `libs/frontend/chat-streaming/src/lib/turn-state-applier.service.ts`
- `libs/frontend/chat/src/lib/`: `utils/turn-facts.utils.ts`,
  `components/molecules/turn/turn-disclosure-row.component.ts`,
  `components/organisms/message-bubble.component.{ts,html}`,
  `components/organisms/transcript/chat-transcript.component.{ts,html}`,
  `components/organisms/transcript/transcript-turn-contexts.ts`
- Specs of these files. Report: `b4b2-report.md`.
- Keep the restored-tab and reload behavior of PR #2049 (`session-loader.service.ts`,
  `session-history-replayer.service.ts`) unchanged. Do not edit those files.
- Text rules: short, plain, no contractions. Use the exact strings of plan section 2.2.3.

Neither lane edits a file of the other lane.
