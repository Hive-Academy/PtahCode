# Batch B3 — Automatic handoff delivery

## Changes

- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:238`, `:404`, and `:509` send eligible automatic advisories through `submitQueuedFollowUp` with one UUID per advisory. Automatic advisories can submit while the tab streams and background work is active. Session binding, stage and setting, permissions and compaction, send locks, start pending, and existing composer ordering still gate submission. Manual wrap-up still waits for idle and quiet work.
- `follow-up-queue.service.ts:261`, `:447`, and `:592` settle automatic advisories from state events or receipts. Cancel withdraws a backend-held advisory and returns false if a turn has already taken it. An ambiguous send checks the receipt using the same ID. A definitive send failure settles as failed. The coordinator keeps its existing failure and explicit retry handling.
- `follow-up-queue.service.ts:669` and `:800` keep automatic advisories in `budgetAdvisories`, filter them out of composer reconciliation, and discard automatic withdrawals from the Stop reply and state events. Composer messages still restore in order.
- `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts:67`, `:257`, and `:358` document next-turn delivery, await stale withdrawals, and retain the delivered transition. `libs/frontend/chat/src/lib/services/session-budget-actions.service.ts:244` awaits a backend withdrawal and applies a held cancellation synchronously.
- `libs/frontend/chat/src/lib/settings/ptah-ai/session-budget-settings.component.ts:125` documents the 200,000-token default at Tighten and how to clear it for advisory-only behavior. Lines 140 and 146 describe automatic handoff at Handoff and delivery at the next turn boundary. The existing nullable parser at line 159 maps an empty field to `null`.
- Regression coverage starts at `follow-up-queue.service.spec.ts:190`, `session-auto-handoff-coordinator.service.spec.ts:534`, `session-budget-actions.auto-handoff.spec.ts:136`, and `session-budget-settings.component.spec.ts:609`. It covers busy submission, receipt recovery, Cancel before and after admission, both Stop event orders, refused send, stage withdrawal, manual gating, the delivered transition, and the settings copy and default.

## Backend Check (Open Question 2)

- `libs/frontend/chat/src/lib/services/message-sender.service.ts:963` forwards the captured session, tab and UUID with `queueIntent: 'next-turn'` at line 989. `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2215` captures the Stop generation and checks `acceptedRetry` before new admission. The next-turn branch allows a running turn to continue at line 2283. At line 2532, a generation change before submission returns a cancelled reply. Lines 2566–2595 bind and commit the item, track the submission, and distinguish queued from admitted. An accepted retry with the same ID and prompt reuses its receipt. A conflicting prompt is rejected at `libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts:336`.
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts:14` gates yields on turn completion, and lines 659–687 record the queued state and keep the message held while the turn is active. Ordinary next-turn submission therefore waits at the turn boundary even when the session has live background work. Automatic continuations can take precedence in the queue.
- A user Stop is an intentional withdrawal. `chat-session.service.ts:3097` advances the Stop generation and cancels outstanding user intents through line 3354. Line 3110 withdraws still-held follow-ups before interrupting the session. `chat-follow-up-queue.service.ts:512` returns only confirmed withdrawals, and `session-stream-pump.service.ts:122` emits their withdrawn state. A turn that already claimed the item wins the race. The renderer maps a cancelled admission or a confirmed Stop withdrawal to withdrawn and leaves re-fire to the coordinator.

## Checks

- Focused Jest passed all 191 tests across five suites. The run included the three primary specs and the queue and automatic handoff action specs. Log at `.ptah/tmp/batch-B3-jest.log`.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` passed. Log at `.ptah/tmp/batch-B3-tsc.log`.
- Focused ESLint passed with zero errors and 41 warnings for existing non-null assertions and the queue service's file length. Log at `.ptah/tmp/batch-B3-eslint.log`.
- Ptah diagnostics reported 398 spec-project errors. The three diagnostics in the requested files point to existing branded-ID fixtures in the queue spec's composer Stop and Send now tests. The library type check passed.

## Decisions

- Keep the existing automatic stage predicate and wire setting key. Use a stable UUID and the existing backend continuation, state events and receipt lookup for automatic advisories. Keeping the idle and quiet path for manual wrap-up follows the research scope. The renderer changes are reversible.
- Await Cancel only when it needs a backend result. The synchronous caller would otherwise treat the withdrawal promise as a successful cancellation even if admission won. The parent authorized the reversible update in `session-budget-actions.service.ts:244` and the async case in `session-budget-actions.auto-handoff.spec.ts:136`. The only production method caller, `components/templates/chat-view.component.ts:1804`, already uses `void`. The calls in `session-budget-actions.service.spec.ts:195`, `:208`, `:222` and the pre-existing calls in `session-budget-actions.auto-handoff.spec.ts:109`, `:122`, `:130` already await. The banner output and template binding at `session-budget-banner.component.ts:123` and `chat-view.component.html:150` retain their existing wiring and label.
- Filter both Stop sources. `conversation.service.ts:178` starts a Stop before awaiting the abort, and lines 217–222 prefer the abort reply over the collected pushes. Capture the automatic advisory at Stop start so the abort reply can still identify it if its state push settled first.

## Extra Files Read

- Project and task guidance in `CLAUDE.md`, `package.json`, `.ptah/specs/TASK_2026_2485_8cda/task.md` through Ptah task lookup, and `.ptah/specs/TASK_2026_2485_8cda/batches.md`.
- Skill files `.claude/skills/angular-developer/SKILL.md`, `.claude/skills/angular-developer/references/testing-fundamentals.md`, `.claude/skills/angular-frontend-patterns/SKILL.md`, and `.claude/skills/ui-ux-designer/SKILL.md`.
- Backend sources `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`, `libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts`, `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.ts`, and `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts`.
- Renderer sources under `libs/frontend/chat/src/lib/` in `services/chat-store/conversation.service.ts`, `services/chat-store/queued-follow-up-event.ts`, `services/session-auto-handoff.service.ts`, `services/session-budget-actions.service.ts`, `services/session-budget-actions.auto-handoff.spec.ts`, `components/molecules/notifications/session-budget-banner.component.ts`, and `components/templates/chat-view.component.ts`.
- Targeted search matches in `session-budget-actions.service.spec.ts`, `message-sender.service.spec.ts`, `session-budget-banner.component.spec.ts`, `chat-view.component.html`, and the backend follow-up/Stop call sites and related specs.

## Not Done

- The live Electron visual pass in both themes remains pending. The lane had no active browser session and the batch excludes build, serve and end-to-end targets. The focused Angular component tests verified rendered help, labels and the compact-window field.
- Broader spec-project type errors remain outside the batch.
