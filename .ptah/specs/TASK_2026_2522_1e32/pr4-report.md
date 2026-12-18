# PR4 Report — Adoption and Real Phase Context (A1–A4)

- **Epic:** `TASK_2026_2517_aee2`
- **Child Task:** `TASK_2026_2522_1e32`
- **Branch:** `feat/router-pr4-adoption`

## Summary of Changes

### A1 — Enforce pin reasons by default (with user-pin exception & gate-pin boundary)
- Changed default `agentOrchestration.spawnRoutingPolicy` to `'enforce'` across `file-settings-keys.ts`, `spawn-routing-policy-setting.ts`, and `spawn-route-resolver.ts`, agreeing on `'enforce'` for missing, unreadable, or invalid values while continuing to honor explicit `'advise'` and `'off'`.
- Preserved trimmed `pinReason` (`1..500` chars) on `ptah_agent_spawn` (e.g. `pinReason: "user: explicitly requested this lane"` for explicit user pins in chat) and added optional `pinReason` to gate `PinSchema` in `route-decide-args.schema.ts`.
- Enforced gate pins at the shared `RouteNamespace.decide` boundary (`route-namespace.builder.ts`) covering HTTP, stdio, and direct Code Mode (`execute_code`) calls: validates strict args, reads policy once, rejects unjustified `enforce` pins before service invocation, strips all `pinReason` strings before storage/model calls, discards caller-forged proof fields, and mints private `validatedGatePins` proof only for pins that carried a validated reason (never attesting unreasoned `off`/`advise` pins).
- Updated `spawn-route-resolver.ts` so overriding a route phase with a different named lane (`route-plus-pin`) is treated as a pin requiring `pinReason` under `enforce` (refusing with `policy-unjustified-pin` and a safe alternative before launch, including when ranking is unavailable), and reusing a route with `source: 'pin'` without host `gatePinValidated` attestation requires a `pinReason` under `enforce`.

### A2 — System prompt, golden fixture, skills, and drift coverage
- Updated `PTAH_CORE_SYSTEM_PROMPT` (`ptah-core-prompt.ts:80`) to direct availability checks to `ptah_agent_list` (never ranking results manually), reuse matching phase routes or call `ptah_route_decide` with real phases, omit lane selectors and pass phase context for one-off work, and supply `pinReason` for intentional pins including explicit user requests.
- Refreshed `sdk-query-options-builder.golden.json` (all 509 golden cases verified).
- Updated all six shipped and workspace skill files under both `plugins/ptah-core/skills` and `.claude/skills` (`agent-lanes/SKILL.md`, `orchestration/SKILL.md`, `orchestration/references/lane-assignment.md`) to remove optional/manual live-row selection advice and align on route reuse, real phases, ad hoc auto-ranking, and intentional `pinReason`.
- Preserved both literal checks in `vendor-roster-drift.spec.ts` and extended drift assertions across the prompt and all six skill files.

### A3 — Real-phase hook roster and expired-route fallback
- Added `RouteFallbackWarning` (`{ code: 'route-reranked', lane: string, alternative: null }`) to `SpawnRoutingWarning` in `libs/shared/src/lib/types/agent-process.types.ts`.
- Replaced `REMINDER_PHASES`-derived `PhaseKind` in `gate01-plan.ts` with shared `PHASE_KINDS` / `PhaseKind`, matching `document-review`, `visual-review`, `architecture`/`architect`, `design`, and `batch` before generic `plan` and `review`, preserving review links when present, and returning empty phases instead of synthetic `p1..p6` on fallback.
- Kept deprecated `REMINDER_PHASES` export in `route-spawn.types.ts` for source compatibility while removing runtime consumers; updated `rankReminderRoster`, `HostRoutingCoordinator`, and `formatRoutingReminder` to operate on real validated phases, render whole entries with omitted counts and reroute guidance without truncating selectors, show labels + `ptah_route_decide` guidance when no phases exist, retain approved phases across TTL refresh in the same revision, and invalidate / reject late results on new scope, plan hash change, reset, or session close.
- Extended `RouteRecordRegistry` to scope lookups by caller session, detect foreign/active-mismatched routes, and retain latest validated `SessionPhaseContext` (without task text) separately from expiring routes until session clear.
- Updated `spawn-route-resolver.ts` so expired unpinned routes re-rank once against the caller's live phase context (returning fresh selector/model/effort and a `route-reranked` warning while preserving review constraints), refuse foreign routes / mismatched live phases / non-lane executors / missing required author context, never resume on a different lane, and enforce pin policy on accompanying explicit lanes.

### A4 — Real phase context (`routingContext`) on one-off spawns
- Added optional strict `routingContext?: PhaseHints` (`taskType`, `depth`, `phaseId`, `shape` — no competing `kind` field) to `AgentSpawnArgsSchema`, `buildAgentSpawnTool`, and `RankForSpawnInput`; stripped `routingContext` before process creation.
- Updated `RouteDecideService.rankForSpawn` (minimal, additive edits) to resolve verified session phase and earlier authors first (requiring `phaseId` when multiple phases match by kind), then host calibration/preflight, validated `routingContext` hints, and `phase.kind`/`taskKind`, falling back to `FEATURE`/`Partial`/`implement` with exploration/rotation disabled only for truly context-free legacy callers.

## Files Changed (48 files, strictly within PR4 ownership)

### Default (`P`)
- `libs/backend/platform-core/src/file-settings-keys.ts`
- `libs/backend/platform-core/src/file-settings-keys.spec.ts`
- `libs/backend/platform-core/src/file-settings-manager.spec.ts`

### Warning (`S`)
- `libs/shared/src/lib/types/agent-process.types.ts`

### Policy & Context (`R`)
- `libs/backend/lane-routing/src/index.ts`
- `libs/backend/lane-routing/src/lib/scope/spawn-routing-policy-setting.ts`
- `libs/backend/lane-routing/src/lib/scope/spawn-routing-policy-setting.spec.ts`
- `libs/backend/lane-routing/src/lib/contracts/route-decide-args.schema.ts`
- `libs/backend/lane-routing/src/lib/contracts/route-decide-args.schema.spec.ts`
- `libs/backend/lane-routing/src/lib/route-spawn.types.ts`
- `libs/backend/lane-routing/src/lib/route/route-record.registry.ts`
- `libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.service.ts`
- `libs/backend/lane-routing/src/lib/route-decide.reminder-roster.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts`

### Reminder (`H`)
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.metrics.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts`

### Tool inputs, Dispatch & Guidance (`M`)
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tools.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tools.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts`

### Prompt (`A`) & Skill files (`W`)
- `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.ts`
- `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/__fixtures__/sdk-query-options-builder.golden.json`
- `plugins/ptah-core/skills/agent-lanes/SKILL.md`
- `plugins/ptah-core/skills/orchestration/SKILL.md`
- `plugins/ptah-core/skills/orchestration/references/lane-assignment.md`
- `.claude/skills/agent-lanes/SKILL.md`
- `.claude/skills/orchestration/SKILL.md`
- `.claude/skills/orchestration/references/lane-assignment.md`

### CLI & Engine Compatibility (`B`, `E`)
- `libs/backend/platform-cli/src/implementations/spawn-routing-compat.spec.ts`
- `libs/backend/cli-engine/src/lib/bootstrap/harness-boot.spec.ts`

## Tests Added / Updated

- **Policy & schemas:** `spawn-routing-policy-setting.spec.ts`, `file-settings-keys.spec.ts`, `file-settings-manager.spec.ts`, `route-decide-args.schema.spec.ts` (`pinReason` trimming, 500/501/whitespace boundaries, forged fields, strict `PhaseHintsSchema`), `agent-spawn-args.schema.spec.ts`, `tool-description.builder.spec.ts`, `route-tools.spec.ts`.
- **Context & ranking:** `route-record.registry.spec.ts` (session scoping, foreign route detection, `SessionPhaseContext` persistence across `clearRoute`, `gatePinValidated` attestation), `route-decide.reminder-roster.spec.ts` (real phases & empty phase handling), `route-decide.rank-for-spawn.spec.ts` (non-FEATURE Full/Minimal hints, context-free legacy exploration disable, unambiguous vs multi-match author inheritance).
- **Host routing reminders:** `gate01-plan.spec.ts` (`architecture`, `design`, `batch`, `document-review`, `visual-review` heading priority, review links, empty fallback), `routing-reminder.format.spec.ts` (real phases, whole-entry capping without selector truncation, no-plan guidance), `host-routing.coordinator.spec.ts` (custom plan surviving TTL refresh, revision replacement & late result rejection, no-plan reminder), `host-routing.metrics.spec.ts`, `host-routing.multi-turn.spec.ts`.
- **Dispatch & transports:** `route-namespace.builder.spec.ts` (Code Mode direct `RouteNamespace.decide` with absent, blank, forged, mixed-validity, valid, and off/advise gate pins), `spawn-route-resolver.spec.ts` (missing/throwing/invalid policy default, route-plus-pin enforce, unattested gate pin proof, expired unpinned route re-rank + `route-reranked` warning, foreign/mismatched/non-lane/missing-author/stale-pin guards, `routingContext` stripping), `agent-spawn-limits.transport.spec.ts` (HTTP & stdio parity for default enforce, blank/501 rejection, user-pin reason, route-plus-pin refusal & reasoned override), `protocol-dispatcher.spec.ts`, `agent-tool.dispatcher.spec.ts`.
- **Prompt, skills & compatibility:** `ptah-core-prompt.spec.ts`, `sdk-query-options-builder.golden.spec.ts`, `vendor-roster-drift.spec.ts` (all 6 skill files + core prompt), `spawn-routing-compat.spec.ts`, `harness-boot.spec.ts` (reasoned benchmark overrides + negative enforce + positive matching-route/auto/provider cases).

## Focused Check Results

| Check | Scope | Result |
| --- | --- | --- |
| Jest (`platform-core`) | `file-settings-keys.spec.ts`, `file-settings-manager.spec.ts` | PASS — 2/2 suites, 228/228 tests |
| Jest (`shared`) | `types/lane-outcome.types.spec.ts` | PASS — 1/1 suite, 2/2 tests |
| Jest (`lane-routing`) | 6 specs (`spawn-routing-policy-setting`, `route-decide-args.schema`, `route-record.registry`, `route-decide.reminder-roster`, `route-decide.rank-for-spawn`, `route-decide.gate`) | PASS — 6/6 suites, 191/191 tests |
| Jest (`rpc-handlers`) | 5 specs (`gate01-plan`, `routing-reminder.format`, `host-routing.metrics`, `host-routing.multi-turn`, `host-routing.coordinator`) | PASS — 5/5 suites, 97/97 tests (plus re-run of `host-routing.coordinator.spec.ts`: 70/70 after cleanup) |
| Jest (`vscode-lm-tools`) | 10 specs (`agent-spawn-args.schema`, `tool-description.builder`, `route-tools`, `route-tool-handlers`, `spawn-route-resolver`, `route-namespace.builder`, `agent-spawn-limits.transport`, `agent-tool.dispatcher`, `protocol-dispatcher`, `vendor-roster-drift`) | PASS — 10/10 suites, 1020 passed, 4 pre-existing skipped |
| Jest (`agent-sdk`) | 3 specs (`ptah-core-prompt`, `sdk-query-options-builder.golden`, `settings-export.types`) | PASS — 3/3 suites, 530/530 tests |
| Jest (`platform-cli`) | `spawn-routing-compat.spec.ts` | PASS — 1/1 suite, 1/1 test |
| Jest (`cli-engine`) | `harness-boot.spec.ts` | PASS — 1/1 suite, 15/15 tests |
| `tsc --noEmit` | `tsconfig.spec.json` on all 8 touched libraries (`shared`, `platform-core`, `lane-routing`, `rpc-handlers`, `vscode-lm-tools`, `agent-sdk`, `platform-cli`, `cli-engine`) | PASS — 0 errors |
| `eslint` | All 41 changed `.ts` files (re-checked `host-routing.coordinator.ts` after removing unused `revision` local) | PASS — 0 errors (only pre-existing `max-lines` / non-PR4 warnings) |
| Home-path scan | `git diff` checked for `/home/` | PASS — 0 matches |

## Deviations & Notes

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tool-handlers.ts` required no source edit because `handleRouteToolCall` already validates input with `RouteDecideArgsSchema.safeParse(args)` and forwards `parsed.data` directly to `route.decide`, where gate-pin enforcement and reason stripping are applied identically for HTTP, stdio, and Code Mode.
- Edits to `libs/backend/lane-routing/src/lib/route-decide.service.ts` were kept minimal and additive, with zero edits to PR2-owned files (`ranking/*`, `matrix/*`, `pipeline/*`). Exploration/rotation disabling for truly context-free legacy `rankForSpawn` callers was implemented inside `route-decide.service.ts` (`runGate`) without touching `pipeline/phase-plan.ts`.
- No `git commit`, `git push`, `gh`, `npm run verify`, `nx`, build, serve, or e2e commands were run.


## Fix round

Addressed all 8 failing `vscode-lm-tools` suites from `verify --related` (`.ptah/tmp/pr4-fails.txt`) plus 2 cross-project fallout suites found in `apps/ptah-electron`. The default `'enforce'` policy was not weakened; no production bug was found in `spawn-route-resolver.ts` (unpinned spawns, matching routes, and reasoned pins/user-pins all passed as designed).

### Root Causes & Triage
1. **`ptah_route_decide` per-tool description budget (`mcp-contract.sweep.spec.ts`):** Shortened `buildRouteDecideTool().description` in `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tools.ts` from 1,089 chars to under 1,000 chars without raising the 1,000-char budget, preserving all contract terms (`Decision Brief`, `detail "trace"`, `route: { routeId, phaseId }`, `ptah_agent_spawn`, `read and write sets, plus 10% framing`, `enforce`, `pinReason`, `ROUTING_UNAVAILABLE_MESSAGE`).
2. **Eager tool definitions budget (`eager-tool-definitions.budget.spec.ts`):** Tightened `cli`, `routingContext`, and `pinReason` descriptions in `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts` (reducing eager total from `21,808` to `21,538` chars, a net `+317` chars over `main`'s `21,221` from the A4 `routingContext` schema) and updated `EAGER_TOOL_CHAR_BUDGET` by the exact `+317` delta (`21_225` → `21_542`) with a measured comment; updated the matching `pinReason` assertion in `tool-description.builder.spec.ts`.
3. **Effective tool list schema-hash snapshot (`effective-tool-list.spec.ts`):** Updated `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/__snapshots__/effective-tool-list.spec.ts.snap`; verified only `ptah_route_decide` and `ptah_agent_spawn` schema hashes changed across all 3 snapshots.
4. **Pinned-spawn fixtures without `pinReason` under `'enforce'` default:**
   - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-accounts.spec.ts`: added `pinReason` to explicit `cli`/`ptahCliId` spawn calls (including negative account-selection refusal cases so they assert account refusal rather than pin refusal).
   - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-surface-parity.spec.ts`: added `pinReason` to explicit-lane HTTP/stdio parity calls (`effort`, `accountSelection`, `nativeConnectionId`).
   - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/bounded-limit-lookup.spec.ts`: added `pinReason` to the two named-lane `cli: 'codex'` limit-lookup calls.
   - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/stdio-mcp-server.service.spec.ts`: added `pinReason` to the 3 pinned `agent_spawn` dispatch/availability cases (`cli: 'codex'` and `ptahCliId: 'openrouter'`).
   - `libs/backend/vscode-lm-tools/src/lib/scoring/spawn.metrics.spec.ts`: added `pinReason: 'benchmark pin'` to the pinned `{ task: 'review', cli: 'cursor' }` fixture.
5. **Cross-project fallout audit (`libs/backend/*/` and `apps/`):**
   - `apps/ptah-electron/src/di/container.smoke.spec.ts`: added `pinReason: 'override lane required'` to the `override` dispatch (`cli: 'codex'` overriding a `claude` route under explicit `spawnRoutingPolicy: 'enforce'`).
   - `apps/ptah-electron/src/di/host-gate-spawn.spec.ts`: updated `newRouteId` sequence because PR4 A3 no longer fabricates a synthetic preflight `p1..p6` route before plan approval, so the approved Gate 0.1 plan is now the first route minted (`gate-route`).
   - Other specs referencing `agent_spawn` / `spawnRoutingPolicy` in `libs/backend/cli-agent-runtime`, `libs/backend/lane-outcomes`, `libs/backend/agent-sdk`, `libs/backend/platform-cli`, `libs/backend/cli-engine`, `libs/backend/rpc-handlers`, and `mcp-http/http-server.handler.spec.ts` already set explicit policy or `pinReason` or test unpinned/matching routes.

### Files Changed in Fix Round (12 files)
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tools.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/eager-tool-definitions.budget.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/__snapshots__/effective-tool-list.spec.ts.snap`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-accounts.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-surface-parity.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/bounded-limit-lookup.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/stdio-mcp-server.service.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/scoring/spawn.metrics.spec.ts`
- `apps/ptah-electron/src/di/container.smoke.spec.ts`
- `apps/ptah-electron/src/di/host-gate-spawn.spec.ts`

### Fix Round Verification Results

| Check | Scope | Result |
| --- | --- | --- |
| Jest (`vscode-lm-tools`) | All 8 formerly failing suites + all 10 PR4 report suites + `antigravity-tool-compaction.budget.spec.ts` + `route-brief.contract.spec.ts` (20 suites) | PASS — 20/20 suites, 1,289 passed, 4 pre-existing skipped, 4/4 snapshots passed |
| Jest (`ptah-electron`) | `container.smoke.spec.ts`, `host-gate-spawn.spec.ts` | PASS — 2/2 suites, 106/106 tests |
| `tsc --noEmit` | `libs/backend/vscode-lm-tools/tsconfig.spec.json`, `apps/ptah-electron/tsconfig.spec.json` | PASS — 0 errors |
| `eslint` | All 11 changed `.ts` files in fix round | PASS — 0 errors (1 pre-existing `max-lines` warning in `tool-description.builder.ts`) |
| Home-path scan | `git diff` checked for `/home/` | PASS — 0 matches |
