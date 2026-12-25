# Round 1 header

## Trace

The Pi ledger supplies the active model in provider-session-usage-ledger.ts:336. Restore passes it to the tab in session-loader.service.ts:1595. tab-session-settings.ts:42 reads sessionModel. The result handler held the pre-install tab, and session-live-stats.util.ts:65 could fall back to a costly lane when the active model had no usage row.

## Changes

- libs/frontend/chat-state/src/lib/tab-manager.service.ts:2905–2920 updates sessionModel only for a bound top-level Pi chat after admission of a successful snapshot with a model. A switch clears the previous model's context using the same initial state as restore at lines 196 and 2983. The original per-model accounting stays intact.
- libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.ts:140–161,181–203 rejects late and foreign Pi results before side effects. Only a matching usage row supplies context. A footer without a snapshot still passes through. Other providers retain the sticky selection logic.
- libs/frontend/chat-state/src/lib/tab-manager.service.spec.ts:827–880 covers restore, switching, distinct usage rows, stale and foreign snapshots, Claude, Codex, ACP, failed and missing model data.
- libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.spec.ts:937–1002 covers expensive prior usage, sub-agent-only usage, a standalone footer and rejected results.

## Checks

- Focused Jest with --runInBand --coverage=false --runTestsByPath passed both suites. Tab manager passed 75/75 and aggregator passed 71/71.
- npx tsc --noEmit --project passed for libs/frontend/chat-state/tsconfig.lib.json and libs/frontend/chat/tsconfig.lib.json.
- npx eslint on the four files exited 0 with 0 errors and 1 max-lines warning at tab-manager.service.ts:1305 (2083 lines counted, limit 700).

## Joins

None. No additional source file needed.

## Open points

No known implementation blocker. Rendered Electron behavior and a live model change were untested because app start and model loading were excluded.
