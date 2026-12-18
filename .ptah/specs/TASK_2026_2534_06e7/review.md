# Review: TASK_2026_2534_06e7 — effort-floor exclusions at spawn

**Verdict:** REVISE

**Scope:** uncommitted diff on `fix/router-lane-default-floor` (10 files vs HEAD). Intent from `fix-report.md`: when ranking replaces a below-floor configured model with `lane-default`, spawn must not reload that model from workspace settings.

**Reviewer checks:** read the diff, scorer, route registry, spawn resolver, `resolveModel`, MCP spawn/resume callers, `LaneSpawnPolicyError` catch sites, and `PARENT_FULL_AUTO_REFUSES_PROMPT` / refusal-code consumers. No source files edited. Focused Jest/tsc not re-run; findings below are from the code.

## What holds

- `score.ts` `fallback !== configured && selected.model.id === LANE_DEFAULT_MODEL` fires only after the configured pair was replaced. `fallback` is reassigned solely when `configured.id !== LANE_DEFAULT_MODEL && belowFloor(configured, configuredEffort)` (`score.ts:296-298`). A concrete winner leaves `belowFloorModel` unset, so the existing route-model path still applies.
- Unpinned `rankForSpawn` stores the chosen roster entry (`useChosenRecord`), and gate `commit` stores `result.roster`, so `belowFloorModel` can travel score → chosen entry → registry → `RouteSpawnFacts`.
- `ChosenEntrySchema` is `.strict()` and now allows optional `belowFloorModel`. Decision-brief cards reuse that schema. Cards omit `lane-default` from `do.args.model` (`do-args.ts:32`).
- Policy `off` skips both the routed model and the new throw (`agent-spawn-environment.service.ts:245-250`). Unbound spawns have no `routeFacts`. Ptah CLI listing never sets `configuredModel` (`gather.ts:729`), so those lanes do not get this exclusion.
- An explicit request model other than the excluded id is offered first (`resolveLaneModel` request wins) and is not refused.
- Pin clearing requires a non-empty `pinReason` (schema `trim().min(1)`) and a matching request model (`spawn-route-resolver.ts:245-246`).
- `LaneSpawnPolicyError` is caught by instance, not by an exhaustive code switch: HTTP `protocol-dispatcher.ts:1733-1737`, stdio `agent-tool.dispatcher.ts:721-727`, resume `system-cli-lane-resumer.ts:66-67`. `PARENT_FULL_AUTO_REFUSES_PROMPT` consumers do not switch on refusal codes. New code `MODEL_BELOW_EFFORT_FLOOR` and field `model` stringify through those handlers.

## Findings

### 1. Major — MCP resume refuses a lane that already started on a different model

**File:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts:322-324`  
**Also:** `agent-process-manager.service.ts:1258`, `1527`; `protocol-dispatcher.ts:1544-1547`; `agent-spawn-environment.service.ts:249-251`; `agent-namespace.builder.ts:1095-1098`

A spawn can succeed with `belowFloorModel` still on the stored facts when the request names a different concrete model: `resolveLaneModel` returns that request, and the throw runs only when `offered.model` is `undefined` or equal to the excluded id. `doSpawnSdk` then saves those facts on the agent record.

MCP resume reloads `record.routeFacts` and returns `selected(...)` without copying the lane’s previous model. `resumeRecord` returns `routeFacts` and no model. Resume spawn args usually omit `model`. The dispatcher then calls `spawnLimitModel` inside `spawnRouteContext.run(routing, ...)`, which calls `resolveModel` with those facts. With no request model, `offered.model` is `undefined`, so resume throws `MODEL_BELOW_EFFORT_FLOOR` even though the live lane was not running the excluded setting.

**Suggested fix:** On resume, keep the exclusion only when the model that would actually launch is the excluded id. Replay the recorded `info.model` on MCP resume, or skip the settings-restore refusal when `resume_session_id` is set and the recorded model is not the excluded id. Add a resolver + runtime test for resume after a successful spawn that used a different explicit model.

### 2. Major — Internal message-resume never sees the exclusion

**File:** `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.ts:37-55`  
**Also:** `agent-process-manager.service.ts:1490-1494`

`SystemCliLaneResumer.resume` calls `manager.spawn` with `info.model` when present, and does not pass `routeFacts`. `doSpawnSdk` reads `request.routeFacts` only. If the stored model is empty, resume re-resolves from workspace settings with no `belowFloorModel` check, which is the original settings-restore path.

The comment on line 42 says resume uses current settings. That still bypasses the new floor exclusion whenever the record has no model.

**Suggested fix:** Pass the previous record’s `routeFacts` into resume spawn, and apply the same “refuse only if the launched model would be the excluded setting” rule as finding 1. Cover a system-CLI resume whose record has no model and whose facts still carry `belowFloorModel`.

### 3. Minor — Refusal text treats `routeFacts.effort` as the floor

**File:** `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts:257`

The message is `` `${cli} model ${excluded} is below the ${routeFacts.effort} effort floor` ``. `RouteSpawnFacts.effort` is the chosen execution effort (`assemble-gate.ts:134`: `selected.effort ?? plan.policy.effort`), not `choice.effortFloor`. The floor is `policy.effort` only when the phase is floored (`phase-plan.ts:253`). After the configured pair is dropped, fallback effort is the floor, but a later pair can still win at a higher effort while the selection stays `lane-default`. `policyEffortForModel` can also lower the rejecting threshold for opus/astra/fable ids (`tier-effort-policy.ts:22-25`) below the chosen effort printed here.

The review fixture happens to use floor `high` and chosen effort `high`, so the new tests do not catch this.

**Suggested fix:** Put the actual floor (or the rejecting threshold for that model) on the route facts, and print that value. Keep `effort` as the execution effort.

### 4. Minor — Pin-path `rankForSpawn` records drop `belowFloorModel`

**File:** `libs/backend/lane-routing/src/lib/route-decide.service.ts:598-603`

When `input.pin` is set, the stored record is rebuilt from `scored` and does not copy `belowFloorModel`. Pin scoring uses `effortFixed: true` (`rankForSpawn` ~579-586), and `belowFloor` is false whenever `choice.effortFixed` is true (`score.ts:291-292`). A lane pin can therefore still route the configured below-floor model as a concrete route model. That matches existing pin precedence (R14.5) and the new rank-for-spawn pin assertion, but it is untested as “lane pin without `requestModel`”.

**Suggested fix:** If lane-only pins must still honor the floor, copy `scored.belowFloorModel` on the pin record and do not treat `spawnLimitModel`’s settings resolution as an explicit model pin. If pin precedence is intended, add a test that documents it.

### 5. Minor — Missing coverage for the claimed unchanged paths

**Files:**  
`agent-spawn-environment.service.spec.ts:340-358`  
`spawn-route-resolver.spec.ts:46-61`  
`route-decide.rank-for-spawn.spec.ts:161-187`  
`route-record.registry.spec.ts` (fixture has no `belowFloorModel`)

The new tests cover refusal for `undefined` and the excluded request, ordinary/unbound defaults, a concrete route model, one ranking bind, and pinReason clearing. They do not cover:

- `spawnRoutingPolicy: 'off'` still reading settings
- `advise` (runtime currently refuses whenever policy is not `off`)
- an unrelated explicit request model succeeding while `belowFloorModel` stays set
- ranking that discards the configured pair but selects a concrete alternative (`belowFloorModel` must stay unset)
- registry `store` / `spawnFacts` round-trip of the new field
- MCP resume and internal resume (findings 1–2)
- `score-choice.spec.ts` asserting `belowFloorModel` on the existing floor cases (`score-choice.spec.ts:108-126` still checks only `model` / `effort`)

**Suggested fix:** Add those cases next to the new tests. Keep the current happy-path assertions.

## Non-findings checked

- Policy `advise` still applies routed models (`resolveModel` strips the route only for `off`). Refusing the excluded setting under `advise` matches “routing active”, not a silent settings restore.
- Claude cards send `modelTier`. `resolveModel` treats that tier as the request model, so a Claude card spawn does not fall through to the CLI setting. The original restore bug is on CLIs whose cards omit both model and tier.
- `ptah-cli` spawn calls `resolveModel('ptah-cli', ..., routeFacts)` in `agent-namespace.builder.ts:825`. Without a configured model, ranking does not set `belowFloorModel`.
- Explicit pin of the excluded model without `pinReason` keeps the exclusion; runtime/limit-gate `resolveModel` then refuses. That matches the stated pinReason escape hatch.
- No exhaustive `switch` on `LaneSpawnPolicyRefusal.code` was found. Catch sites key off `instanceof LaneSpawnPolicyError`.

## Required before approve

Fix findings 1 and 2, correct the floor text or document that `effort` is only coincidentally the floor, and add the missing resume / off / unrelated-model / concrete-winner tests.
