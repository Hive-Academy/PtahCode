# Fix round F-D report (M2-M5)

Paths are under `libs/backend/`.

## M2 Kimi stepError on a completed turn
- Fix: `provider-session-contracts/src/lib/kimi-wire-usage.ts` `finishTurn` (~line 205). `stepError` is used only when the turn was interrupted (`reason !== 'completed'`).
- Test: `kimi-wire-usage.spec.ts` "does not fail a completed turn that recorded a step interruption and no usage (M2)".

## M3 emitError before stale/abort check
- Fix: `acp-runtime/src/lib/acp-session-runtime.ts` (~1998-2012). `exitCode = 1` is set first, `emitError` runs only in the `else` after the `signal.aborted || dropStale` check.
- Test: `acp-session-runtime.spec.ts` "does not emit a Kimi turn-failed error for an aborted turn (M3 regression)".

## M4 quota default on 429
- `matchesApiRateLimit` does not claim every 429-shaped structured line (e.g. `HTTP 429 usage ...` has no rate-limit wording), so the default is narrowed.
- Fix: `cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` ~4378: the default `'quota'` applies only when no matched structured text contains `429`. 402-shaped lines keep `quota`. `stopReason` is unchanged.
- Test: `agent-process-manager.service.spec.ts` "does not read a 429-shaped structured line without rate-limit wording as quota (M4)".

## M5 preview and envelope for deliverable lanes
- New helper `cli-agent-runtime/src/lib/cli-agents/messaging/lane-deliverables.ts` (`hasUndeliveredDeliverable(info)`), used by the router (`agent-message-router.service.ts`, local copy removed) and `messaging/agent-delivery-planner.ts:54`.
- The planner returns `queue-next-turn` before the Claude refusal and the interrupt-resume branch. `refusalFor` needs no change: the plan no longer has mode `interrupt-resume`, so there is no `confirmation-required`.
- Tests: `agent-delivery-planner.spec.ts` "plans queue-next-turn, not interrupt-resume, for a lane with declared deliverables (M5)"; `agent-message-coordinator.service.spec.ts` "does not ask for partial-loss confirmation on a Send now to a deliverable lane (M5)".

## Checks
- jest provider-session-contracts `kimi-wire-usage.spec.ts`: exit 0, 16 passed.
- jest acp-runtime `acp-session-runtime.spec.ts`, `kimi-native-turn-usage.spec.ts`: exit 0, 60 passed.
- jest cli-agent-runtime planner, coordinator, router, process-manager specs: exit 0, 506 passed.
- `tsc --noEmit -p tsconfig.lib.json` for acp-runtime, provider-session-contracts, cli-agent-runtime: exit 0 each.
- eslint on all changed files: exit 0 (0 errors, 8 pre-existing warnings).
