# Batch 1 report

## Changes

- `session-auto-handoff-coordinator.service.ts` queues an ordinary advisory at the confirmed limit after checking for an existing handoff. A delivered advisory stays delivered while the coordinator checks for a recorded handoff or completed close. It does not automatically resend after an ambiguous submission failure.
- `session-budget-actions.service.ts` uses the same queue for the manual budget button and withdraws a deferred automatic advisory by its ID. `session-auto-handoff.service.ts` removes the unused resend and cancellation rollback transitions.
- `session-handoff-prompts.ts` shares the wording across automatic, manual and inline fallback messages. It retains Ptah budget monitor attribution, usage figures and the fallback handoff document path and paste-in instructions.
- `chat-store/follow-up-queue.service.ts` holds one advisory per session, rechecks it on a single timer and keeps ordinary composer traffic independent of the advisory. `message-sender.service.ts` checks again after asynchronous transcript validation, before emitting the transcript bubble or submitting with `require-idle`. A lost admission race keeps the intent waiting. The path cannot fall back to opening a new session on a missing transcript.
- `session-handoff-rpc.handlers.ts` and `libs/shared/src/lib/types/rpc.types.ts` register the read-only `session:handoffWorkStatus` endpoint. The frontend and RPC specs exercise limit routing, manual wrap-up, quiet and unknown states, duplicate prevention and the unchanged user-typed slash path.
- Both `session-handoff/SKILL.md` copies update Wrap up. The repository-local guidance for children queued on memory admission remains in place. `content-manifest.json` was regenerated.

## Work-state source

- `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts:110` matches the active Claude query by tab and SDK session IDs and requires an attached stream. It checks the live turn, awaiting echo, queued and promoting turns, active subagent records under both owner IDs, and the registered turn phase, background tasks and session crons. It also reads `AgentProcessManager.listTrackedAgents` and treats a starting or running lane owned by either ID as busy, per the task carrier.
- `libs/backend/agent-sdk/src/lib/helpers/no-activity-watchdog.ts:215` exposes the live inventory used by the endpoint. It retains starting tasks and pending wakeups from tool lifecycle hooks, SDK task events and Stop snapshots. `session-turn-state.registry.ts:385` records background task and wakeup summaries when the turn settles. The live-work reader comes from the concurrent backend handoff batch in this worktree. Batch 1 does not change SDK or CLI runtime files.
- Missing, mismatched, closing or detached ownership, an unavailable watchdog or CLI lane inventory or turn snapshot, and failed or timed-out RPCs all defer delivery. An empty current live inventory and an idle backend turn with no outstanding task or wakeup are required. The queue also rechecks renderer tab ownership, generation, sending and compaction blockers before the advisory can proceed.
- `follow-up-queue.service.ts:217` checks at flush and delegates the final check to the ordinary continue sender. `message-sender.service.ts:1070` runs it after asynchronous setup, before the existing admission payload at line 1147. Backend `require-idle` still arbitrates a new turn racing that send.

## Tests

| Command | Result | Log in `.ptah/tmp` |
| --- | --- | --- |
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath <six chat specs below>` | 6 suites passed, 246 tests passed | `sh1-jest-chat.log` |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.spec.ts` | 1 suite passed, 34 tests passed | `sh1-jest-rpc.log` |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | Passed | `sh1-tsc-chat.log` |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | Passed | `sh1-tsc-rpc.log` |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | Passed | `sh1-tsc-shared.log` |
| `npx eslint <changed TypeScript files>` | Passed with 0 errors and 43 warnings, including the queue file length | `sh1-eslint.log` |
| `npm run manifest:generate` | Passed, 222 files | `sh1-manifest-generate.log` |
| `npm run manifest:check` | Passed, generated hash matches | `sh1-manifest-check.log` |

Chat specs, relative to `libs/frontend/chat/src/lib/services`

- `session-auto-handoff-coordinator.service.spec.ts`
- `session-budget-actions.auto-handoff.spec.ts`
- `session-budget-actions.queue.spec.ts`
- `session-budget-actions.service.spec.ts`
- `chat-store/follow-up-queue.service.spec.ts`
- `message-sender.service.spec.ts`

Ptah diagnostics exceeded its 1,024 MB compiler cap even when scoped to the queue file. All three native TypeScript checks above passed. See `sh1-ptah-diagnostics.log`.

The manifest commands warned about the absent `libs/backend/agent-generation/templates/agents` directory and exited successfully.

## Decisions

- Added one read-only RPC instead of combining `session:status`, `chat:running-agents` and `agent:backgroundList`. The existing RPCs omit query-local launches or can return an empty list on a read error. Running the work check against the query owner also avoids treating a replaced tab as quiet. This is reversible with the queue change.
- Kept budget intent in the follow-up service but outside the composer queue. That preserves user message ordering and keeps Send now and Interrupt & send away from advisory items. The existing automatic Cancel uses the advisory ID. This is reversible within the renderer.
- A settled delivery without a successor shows the advisory as delivered. If a submission returns a failure after possible admission, the existing retry controls remain available and neither budget path schedules an automatic resend. A confirmed `TURN_IN_FLIGHT` is safe to defer because no advisory was admitted.
- Confirmed compaction thresholds only raise the handoff display stage in this checkout. The automatic submission is the committed limit path. There is no second forced slash send to replace in this batch.

## UI text changes

- Settings label is now “Request a handoff at 100%” The help reads “Requests a handoff once per session when the turn and its background work have settled.”
- A withdrawn manual request says “The wrap-up request was withdrawn before it ran.” An unconfirmed submission says “Could not confirm the wrap-up request. Check the transcript before retrying.”
- The banner’s queued text still says “runs after this turn” in the banner component outside the batch's edit scope. The advisory and settings use the work-aware wording.

## Follow-ups

- Land the concurrent live watchdog inventory with this batch. A host missing the inventory safely keeps the advisory deferred.
- Batch 2 owns guarding actual successor creation and predecessor retirement when live work cannot be transferred. The final work-state read is separate from backend admission. Normal idle admission guards a foreground turn race, and Batch 2 guards the later handoff and retirement boundaries.
- A perpetually scheduled wakeup or a session whose work state stays unavailable leaves the advisory pending. Deduplication and pending intent live in the renderer for its current lifetime. The durable handoff status still tracks recorded handoffs across reloads.

## Extra reads

- `angular-frontend-patterns`, repository `CLAUDE.md`, the task carrier and the requested `research-report.md` ranges.
- RPC handoff registration, shared RPC method types, SDK watchdog, Stop hook, session turn and query registries, subagent registry, system task transformer, and existing session and agent list RPCs.
- Renderer message sender, message dispatch, queue store, compaction lifecycle and session liveness services, the budget settings and action specs, plus both skill copies. The settings change was verified in source and with the chat typecheck. Browser status showed no connected session for a rendered check.

