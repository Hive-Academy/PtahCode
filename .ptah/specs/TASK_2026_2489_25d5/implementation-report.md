# Phase A2 implementation report

## Batch 1

Backend paths below are relative to libs/backend/agent-sdk/src/lib/.
- helpers/live-session-stats-publisher.ts:88–90,137–166,193–211,344–402,450–458,543–552 now increments model totals from per-id maxima, observes changed usage immediately and rereads for the host.
- helpers/stream-transformer.ts:231–235,644,1179,1330–1338 passes backend callbacks, excludes subagent compactions and guards cleanup.
- helpers/live-session-stats-publisher.spec.ts:208–248 and helpers/stream-transformer.live-stats.spec.ts:509–529 cover pre-init, repeat and smaller frames, interleaved agent usage, revision reuse, owner retry, observer failure, compact filtering and teardown. No write-set deviation.

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/live-session-stats-publisher.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.live-stats.spec.ts libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.spec.ts` — 181 passed in 3 suites.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — Passed.
- `npx eslint libs/backend/agent-sdk/src/lib/helpers/live-session-stats-publisher.ts libs/backend/agent-sdk/src/lib/helpers/live-session-stats-publisher.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.live-stats.spec.ts` — Passed with max-lines warning on stream-transformer.ts. Nx boundary rule skipped, no cached graph.

## Batch 2

- helpers/session-budget/session-budget.service.ts:99–112,196–305,314–354,441–495 separates the provisional snapshot and stage floor from confirmed amounts. Active usage and compaction advance rank. A lower result replaces spend. Live display remains free of stage actions.
- helpers/session-budget/session-budget.service.spec.ts:474–540 covers correction and next turn, first turn, load, stage thresholds, stale revisions, disable and reset, partial pricing, fallback and compact sampling on either side of first usage. No write-set deviation.

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-stage.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/weighted-tokens.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-config.provider.spec.ts` — 207 passed in 4 suites.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — Passed.
- `npx eslint libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts` — Passed. Same graph limitation.

## Batch 3

- helpers/session-budget/session-budget-handoff.ts:23–132 formats two sentences and records one session route. Take suppresses the automatic boundary request. Clear, overflow or withdrawal leaves Phase A eligible. An ambiguous withdrawal suppresses a duplicate. Route transitions are logged.
- helpers/session-budget/session-budget.service.ts:277–323,349–370,395–425,580–594 handles crossing, teardown, outward eligibility and bounded release memory. libs/shared/src/lib/types/session-budget.types.ts:101–104 clarifies the existing flag.
- helpers/session-budget/session-budget-handoff.spec.ts:24–102 and helpers/session-budget/session-budget.service.spec.ts:399–473 cover units, compact triggers, drops, faults, no queue, both initial stages, resume, disabled auto, settings resets and result-before-terminal ordering. No write-set deviation.

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/main-thread-notice-queue.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts` — 116 passed in 4 suites.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts` — 152 passed in 2 renderer suites.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — Passed.
- `npx eslint libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.spec.ts libs/shared/src/lib/types/session-budget.types.ts` — Passed. Same graph limitation.

## Batch 4

- sdk-agent-adapter.ts:343,1355–1374,1514,1657–1676,1912–1931,2484–2503,2817–2868 wires start, both resume paths and slash commands. A matching run token and active root turn gate usage and compaction. Stream teardown is token-checked. Late interrupted results cannot consume a newer notice.
- sdk-agent-adapter.spec.ts:406–416,3499–3504,3635–3700,3891–3900 tests callback wiring, idle, aborted and replaced records and late results. The initial backend run had 12 failures because the mock token was added to a different fixture. Corrected the fixture and reran the checks.
- helpers/stream-transformer.live-stats.spec.ts:32–35,126–146,198–204,449–507 drives a real owner, budget and queue through 223 unique ids including subagents, a compact boundary, a corrected result and a second turn. Both drain outcomes passed. The burst emitted one host update and one non-billable checkpoint. The estimate reached 2,230, the result corrected it to 1,900 and the next 700 reached 2,600. The test observes eligibility before terminal cleanup.
- helpers/post-tool-use-hook-handler.spec.ts:553–577 exercises two concurrent main results and one agent result. Only one main hook received the notice and rewrites and run tags survived. No write-set deviation.

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.live-stats.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts` — 312 passed in 4 suites on final run.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.spec.ts` — 120 passed in 2 renderer suites.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — Passed.
- `npx eslint libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.live-stats.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts` — Passed with 4 warnings for two existing non-null assertions, an unused assignment and adapter file length. Same graph limitation.

## Decisions

- Keep one accumulator and a synchronous observer. The host throttle and existing checkpoint interval remain in place. Only the stage floor survives correction. The owner retains sole control of cumulative totals and run bases.
- Use the existing autoHandoffAtLimit preference and expose effective next-turn eligibility. An undrained notice expires at the boundary. Queue take counts as delivery even if the agent ignores it. Manual handoff remains available. Route selection is logged when settled and remembered across same-process resume within the released-id bound of 1,024.
- A withdrawal exception leaves delivery uncertain, so automatic fallback is suppressed. Confirmed or loaded high states reserve Phase A. No new settings, command execution, polling or renderer changes.
- All four batches followed the approved write sets. Only this report was added outside those source/test sets. Pre-existing program and other-task changes were left alone.

## Remaining work

All four approved batches are complete. Per-turn ceilings remain deferred to Phase D. Delivery memory does not survive process restart or eviction past the bound. The tests simulate SDK events and hook drains. They do not verify model compliance or measure production CPU or latency.

All required focused commands passed sequentially. Test counts are per invocation and overlap. The Node loader emitted a Jest configuration warning on backend starts. ESLint skipped the module-boundary rule without a cached project graph. No broad verification, build, server, Nx command, Git mutation or renderer edit was performed.
