# Implementation plan — TASK_2026_2354_d7a8 (automatic, data-backed host lane routing)

This file is the index and the execution plan. The design lives in four part files. Each part is
binding for its workstream. Where this file and a part disagree, this file wins (it records the
orchestrator's reconciliation).

| Part | File | Workstreams | Requirements |
| --- | --- | --- | --- |
| AB | `plan-part-ab.md` | A spawn-time routing, B limit state | R1-R8, R25, R31-R33 |
| C-1 | `plan-part-c.md` | C classifier, coordinator, reminder | R9-R12, R30 |
| CE-2 | `plan-part-ce.md` | E decision-model guard, badge | R18-R20, R26-R29, R34 |
| DF | `plan-part-df.md` | D seed data, F scoring harness, risks | R13-R17, R21-R24 |

Inputs: `task-description.md` (approved at Gate 1, D14), `context.md`, `decisions.md` (D1-D19).

## Codebase evidence (verified)

| Evidence | Location | Implication |
| --- | --- | --- |
| `RouteSpawnFacts` fields | `libs/shared/src/lib/types/agent-process.types.ts:503-512` | R33 calibration extends it (B0). |
| `SpawnAgentRequest.route` / `routeFacts` (host-only) | `agent-process.types.ts:514-518` | Host resolves facts. |
| `OUTCOME_ROUTING_SOURCES` = model, ranking, pin, not-routed | `libs/shared/src/lib/types/lane-outcome.types.ts:61-67` | No new source value. |
| `RouteRecordRegistry`, FIFO past `ROUTE_RECORD_CAP` (200) | `libs/backend/lane-routing/src/lib/route/route-record.registry.ts:11-40` | Session-pinned reminder records (AB2b). |
| Facts read only for a caller `route` that matches the lane | `vscode-lm-tools/.../namespace-builders/agent-namespace.builder.ts:542-556` | Replaced by the spawn route resolver (AB3). |
| Dispatcher spawn case | `vscode-lm-tools/.../mcp-core/protocol-dispatcher.ts:1352-1460` | Selection runs before `spawnRequestTarget`. |
| Limit gate: at-limit pin refused unless `force` | `mcp-core/agent-spawn-limit-gate.ts:124-176` | R8 preserved. |
| `effectiveLaneState`; candidate source maps raw state, no CLI fallback | `mcp-core/agent-limit.formatter.ts:215-249`; `namespace-builders/route-namespace.builder.ts:96-126` | R6 fix point (AB1). |
| Preferred order already boosts 12/8/4/2 | `lane-routing/src/lib/ranking/preference-match.ts:66-110`, `ranking/score.ts:456` | D11 needs no new boost code. |
| Candidate pool adds child-session and subagent | `lane-routing/src/lib/pipeline/candidate-tools.ts:107-127` | `rankForSpawn` keeps lanes only (D18). |
| Fallback value is always `null` | `lane-routing/src/lib/pipeline/preflight-answer.ts:147-149` | R30 classifier (C-1). |
| Residency probe only selects a budget | `decision-model/system-one.client.ts:247-258`, `system-one.residency.ts:55-64` | `DecisionGuard` (CE-2). |
| Five `DecisionCaller` sites; skip only in route-decide | `route-decide.service.ts:468` and `plan-part-ce.md` evidence | One guard for all five. |
| Seed: one stale unmatched row; no public seed export | `matrix/seed-matrix.ts:42-56`; `lane-routing/src/index.ts` | Internal replacement (D19). |

## Reconciliation of the parts (orchestrator decisions D20-D23)

1. **Shared-file ownership.** These files have more than one part as writer. Each has exactly
   one owner per wave:

   | File | Owner |
   | --- | --- |
   | `libs/backend/lane-routing/src/index.ts` | B0 creates every export line for the new modules that B0 adds. After B0, lanes do NOT edit it: a lane that creates a new module reports the export lines, and the orchestrator adds them between batches. |
   | `libs/backend/lane-routing/src/lib/route-decide.service.ts` | AB2a and AB2b (lane-1) first. E4 (lane-2) edits it only after AB2b is merged, and only the guard call at the former line 468. |
   | `libs/backend/lane-routing/src/lib/scoring/lane-routing.metrics.spec.ts` | D3 (lane-3) creates it. M1 (lane-2) appends the C and E rows after D3 is merged. |
   | `libs/shared/src/lib/types/agent-process.types.ts`, `libs/shared/src/lib/types/rpc/rpc-agents.types.ts` | B0 only. |
2. **B0 holds all shared contracts**, from `plan-part-ab.md` § Batch 0 and `plan-part-ce.md`
   § Batch 0 (the `DecisionRoutingStatusDto` copy in `rpc-agents.types.ts` and its mirror in
   `decision-model.types.ts`). The `DecisionGuard` class itself is not in B0; its types are.
3. **Reminder route reference.** `plan-part-c.md` assumes a route reference "owned by part AB".
   AB2b provides it as `RouteDecideService.rankReminderRoster(input, source): Promise<RouteRef | null>` (`RouteRef`, `RankReminderInput` and `REMINDER_PHASES` are B0 types in `route-spawn.types.ts`; part C-1 drops its local `RouteRef` and imports this one): a reminder route record stored with `{ sessionId, calibration }` in the
   session-pinned store of `RouteRecordRegistry` (`plan-part-ab.md` § R32). C2 consumes it.
4. **`catalogLanes`** (D19): D2 adds the optional field to `MatrixLoadInput`. D3 fills it in
   `pipeline/gather.ts` (added to D3's write set).

## Batch 0 — shared contracts (executor: lane-1 codex; must merge before any other batch)

Write: `libs/shared/src/lib/types/agent-process.types.ts` (read 498-675 only),
`libs/shared/src/lib/types/rpc/rpc-agents.types.ts` (decision-model status DTO block only),
`libs/backend/lane-routing/src/lib/route-spawn.types.ts` (new),
`libs/backend/lane-routing/src/lib/decision-model/decision-model.types.ts` (status mirror
only: `DecisionRoutingStatus*` and the optional `routingStatus` field),
`libs/backend/lane-routing/src/index.ts`. The `DecisionGuard*` types are NOT in B0: E1b
declares them in `decision-guard.ts`, because only lane-2 uses them (D28).
Contracts: `plan-part-ab.md` § Batch 0 contracts (part AB), including `RouteSpawnFacts.calibration?` (optional, so `route-record.registry.ts` stays out of B0), `RankForSpawnInput`, `RankForSpawnResult` with `pin-held`, `RouteRef`, `RankReminderInput` and `REMINDER_PHASES`, all exported from `src/index.ts`; `plan-part-ce.md` § Batch 0
contracts (part CE), the second code block only (the status DTO in both copies, and
`DecisionModelStatusDto.routingStatus?`; not the renderer lines). Estimated weight ~7,000 tokens.
Verify: `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`,
`npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json`, `npx eslint <files>`.

## Execution waves and batches

Concurrency: at most 3 lanes at a time. Within a lane, batches run in order. Each batch is
committed by the orchestrator after its scoped checks pass, before the next batch of any lane
that depends on it starts.

| Wave | lane-1 codex `gpt-6.2-astra` | lane-2 antigravity `claude-opus-5-5-medium` | lane-3 seed (D) |
| --- | --- | --- | --- |
| 0 | B0 | - | - |
| 1 | AB1, AB2a, then AB2b | E1, E1b, E2, E3; C1 | D1, then D4 (research) |
| 2 | AB3, then AB4 | E4 and C2 (after AB2b is merged), E5, E7a | D2a, D2b, then D3 |
| 3 | AB5 | E6, E6b, E7b, then M1 (after D3) | - |

### lane-1 (A+B)
AB1, AB2a, AB2b, AB3 and AB4 exactly as in `plan-part-ab.md` § Batches (lane-1), with the orchestrator's sizes,
plus:

| Id | Deps | Write set | Covers | Est. tokens |
| --- | --- | --- | --- | --- |
| AB5 spawn metrics | AB4 | CREATE `libs/backend/vscode-lm-tools/src/lib/scoring/scoring.test-support.ts`, `libs/backend/vscode-lm-tools/src/lib/scoring/spawn.metrics.spec.ts` | Scoring rows 1, 2, 5, 9, 12 (`plan-part-df.md` § Scoring harness), with the `PTAH_SCORING_OUT` JSONL output | ~6,000 (reuses AB2-AB4 fixtures) |

### lane-2 (C+E) — written by the orchestrator from `plan-part-ce.md` § Wiring steps and `plan-part-c.md` § Files and tests

Orchestrator changes to the CE wiring steps (D26): the types of step W1 in
`decision-model.types.ts` and `rpc-agents.types.ts` are in B0, so lane-2 does not edit those
files; step W1b's `src/index.ts` export is added by the orchestrator after E1b;
`expected-resolvable.ts` is edited once, in E3. `guard` stays optional until E7b.

| Id | Deps | Write set | Covers | Est. tokens |
| --- | --- | --- | --- | --- |
| E1 guard inputs | B0 | MODIFY `LR/decision-model/system-one.client.ts`, `ollama-catalog.schema.ts`, `system-one.residency.ts` (export `labelMatches`), `LR/di/tokens.ts` | R26, R34 contracts | ~6,000 |
| E1b guard | E1 | CREATE `LR/decision-model/decision-guard.ts`, `decision-guard.spec.ts`, `__fixtures__/pass-through-guard.ts` | R19, R20, R26, R27, R34; AC7, AC10 guard part | ~9,000 |
| E2 caller | E1b | MODIFY `LR/decision-model/decision-caller.ts` (+ spec), `LR/pipeline/model-call.ts` (+ spec) | R34 caller path | ~10,000 |
| E3 DI | E2 | MODIFY `LR/di/register.ts`, `LR/di/register.spec.ts`, `LR/child-session/child-setting-router.service.ts`, `LR/task-kind/decision-model-task-kind-classifier.ts`, `apps/ptah-electron/src/di/expected-resolvable.ts` | R34 wiring | ~10,000 (2 projects) |
| E4 gate | E3, AB2b merged | MODIFY `LR/route-decide.service.ts` (guard call only), its existing spec, `LR/scope/scope-check.service.spec.ts`, `LR/pipeline/model-refine.ts` (range reads; delete `openSystemOne`) | R26, R34; "POSTs while not resident" row | ~12,000 |
| E5 status | E4 | MODIFY `LR/decision-model/decision-model.config.ts`, `decision-model.config.spec.ts` (range reads), `LR/di/register.ts` (151-157) | R18, R28 status DTO | ~11,000 |
| E6 badge view | E5 | MODIFY `FC/settings/providers/decision-model-row.view.ts` (+ spec), `FC/settings/ptah-ai/host-routing-setting.component.ts` (+ spec) | R18 badge states; AC10 | ~10,000 |
| E6b badge page | E6 | MODIFY `FC/settings/ptah-ai/decision-matrix-page.component.ts`, `.html`, `.spec.ts` | R18 page | ~8,000 |
| E7a specs | E4 | MODIFY each remaining spec that constructs `DecisionCaller`, `ScopeCheckService`, `RouteDecideService`, the child-setting router or the task-kind classifier: add `guard: passThroughGuard()`. The lane lists them with `ptah_lsp_references` first; at most 6 files per batch (E7a-1, E7a-2, ...) | compile safety | ~2,000 per file |
| E7b require | E7a, E6b | MODIFY `LR/decision-model/decision-caller.ts` (guard required; delete the pass-through branch and log), `child-setting-router.service.ts`, `decision-model-task-kind-classifier.ts` | R34 "every caller" | ~5,000 |
| C1 classifier | B0 | CREATE `LR/scope/rule-classifier.ts`, `rule-classifier.spec.ts` (fixtures 1-16) | R30; AC4 rules part | ~5,000 |
| C2 reminder + coordinator | C1, AB2b merged | REWRITE `RH/host-routing/routing-reminder.format.ts`; MODIFY `routing-reminder.format.spec.ts`, `host-routing.coordinator.ts` (also calls `RouteDecideService.clearRouteRecords(sessionId)` when a session ends, and `clearRouteRecords()` on a routing reset: Disable, epoch change, decision-model setting change), `host-routing.coordinator.spec.ts` (range reads; one spec for each cleanup call) | R9-R12, R32 cleanup; AC4 | ~12,000 |
| M1 metric rows | D3 merged, C2, E7b | MODIFY `LR/scoring/lane-routing.metrics.spec.ts` (append C and E rows); CREATE `RH/host-routing/host-routing.metrics.spec.ts` | Scoring rows of C and E | ~5,000 |

`LR` = `libs/backend/lane-routing/src/lib`, `RH` = `libs/backend/rpc-handlers/src/lib/chat`,
`FC` = `libs/frontend/chat/src/lib`. Sizes are estimates (characters / 3.6 plus 10%), with range
reads of every file over 500 lines.

### lane-3 (D)
D1, D4, D2a, D2b and D3, in that order, as in `plan-part-df.md` § Batches (lane-3), plus `LR/pipeline/gather.ts` in D3 (D23).
D4 follows `plan-part-df.md` § Research procedure: no invented value, gaps reported.

## Verification

- Lanes: only `npx jest --config <project>/jest.config.ts --runInBand --coverage=false
  --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`.
- Orchestrator after each batch: `npm run verify -- --related -p <projects>` and
  `npm run verify -- -t lint,typecheck -p <projects>`. After E6b:
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
- Pull-request CI is the full gate. The score table comes from the metric specs
  (`plan-part-df.md` § Scoring harness).
- Memory rule on this machine: at most one heavy check at a time from this task; no check of a
  project while a lane edits that project's files.

## Review plan

- Gate 2: Kimi Code reviews this file and the four parts (cross-side: the authors are
  in-process subagents and the orchestrator).
- Code review per wave: Kimi Code (family `kimi-code`), different from both implementer
  families (`codex`, `antigravity`). Final whole-diff review before the first push: opencode
  or a subagent, with the reason recorded.

## Decisions (orchestrator)

- D20: shared-file ownership table above. Evidence: the write sets of the four parts overlap on
  `index.ts`, `route-decide.service.ts` and the metrics spec.
- D21: all shared contracts in B0, executed by lane-1, so lane-2 and lane-3 start from merged types.
- D22: lane-2 batches written by the orchestrator from the parts' write sets (D17).
- D23: `catalogLanes` filled by D3 in `pipeline/gather.ts`.

## Lane-introduced constraints

None added by this file beyond the ownership table, which only orders existing work.
