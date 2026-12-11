# Batch B3 report - Decision payload, guidance, overrides (items 1, 6) + D9a DI

All paths under `libs/backend/lane-routing/src/lib` (LR). Nothing outside lane-routing was touched.

## Files
CREATED
- `scope/workspace-routing-overrides.ts` (+ `.spec.ts`): zod `.strict()` schema (`version:1`, `routingRules`, `routingGuidance`, `burnRatePenalty`) and `WorkspaceRoutingOverridesReader` (lstat, regular file only, 64 KiB cap, `readFileBoundedNoFollow`, JSON.parse in try/catch, safeParse; cache by `(root, mtime:size)`, missing file cached 5 s; one sanitised warning + diagnostic per file version; never throws).
- `scope/routing-guidance-setting.ts` (+ `routing-toggle-settings`/guidance in `routing-guidance-setting.spec.ts`): `RoutingGuidanceSetting.read(root?)`.
- `scope/routing-toggle-settings.ts`: `BurnRatePenaltySetting` (overlay-aware, default on) and `LaneHealthBreakerSetting` (global only, default on).

MODIFIED
- `scope/routing-rules-setting.ts`: `RoutingRulesSetting.read(workspaceRoot?)` is now async and merges the overlay (`mergeRoutingRules`: workspace rules first, global rules with shadowed ids dropped, cap `MAX_ROUTING_RULES` with the existing truncation diagnostic). `sanitizeDiagnostic` exported. Spec extended (4 overlay cases; 2 existing tests made async).
- `decision-model/decision-payload.ts`: `DecisionOption.facts?`, `DecisionPayloadInput.guidance?`, `sanitizeGuidance`, `GUIDANCE_TEXT_MAX_CHARS`; criteria `... | facts` only when facts non-empty; legend sentences appended only when facts/guidance exist; `formatDecisionOptionLabel` adds `facts ...` for the structured-provider prompt. Spec extended.
- `decision-model/system-one.schema.ts`: optional `guidance` on the compact state.
- `pipeline/phase-plan.ts`: `toOption(row, nowMs?)` fills `facts` from `formatLaneFactsCompact(candidate.facts, nowMs)` (lanes only); `laneQuestion(plan, nowMs?)`.
- `pipeline/model-refine.ts`: `runLaneRequest`/`fitLane` accept `guidance`; structured prompt gets an untrusted-preference line.
- `route-decide.service.ts`: reads guidance and burn setting next to `routingRules` (all awaited); `runPass(..., budget, guidance)`; deps types accept sync or Promise results so existing external specs (vscode-lm-tools `route-tool-handlers.spec.ts` passes a sync `read`) still compile. New optional dep `routingGuidanceSetting`.
- `di/register.ts` (D9a): one `WorkspaceRoutingOverridesReader` (via `PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER`) shared by `RoutingRulesSetting`, `RoutingGuidanceSetting`, `BurnRatePenaltySetting`; `LaneHealthBreakerSetting` wired. Defaults: burn penalty ON, breaker ON.

## Design notes / decisions
- Overridable keys: `routingRules`, `routingGuidance`, `burnRatePenalty` only. `laneHealthBreaker`, `hostRouting`, `spawnRoutingPolicy`, `decisionModel*`, `disabledClis` are not in the schema, so a file naming them fails the whole overlay (global stands, one warning). Reason: project files are untrusted; a repo must not be able to disable the health breaker.
- Guidance cannot override limit/health: hard constraints run before options are built, so excluded lanes never appear; the legend and prompt state this. Guidance is sanitised (control chars to space, whitespace collapsed, cap 1000) on read and again at the payload.
- Payload byte-identical with no facts/guidance: tested by `toEqual` against the unchanged build and a negative string check. `formatLaneFactsCompact` returns `''` for default facts, so no fixture changed.
- `RoutingRulesSetting.read` became async (the fs port is async); the single in-tree caller (`route-decide.service.ts`) awaits it. B5 can call `read(root)`.
- Overlay diagnostics are appended to `RoutingRulesReadResult.diagnostics` (prefixed `workspace` for rule-level ones).
- Guidance state is only emitted when a lane-choice question exists (otherwise the minimal historical state is sent, as before).

## Not done / notes
- Spawn/session paths still read the workspace root from `IWorkspaceProvider`; passing a caller workspace is available via `read(root)` for B5.
- Live system-one wording not verified (`system-one.live.spec.ts` stays opt-in).
- No golden changed.

## Verify
- `npm run verify -- --related -p lane-routing` -> 1/1 tasks succeeded, exit 0.
- `npm run verify -- -t lint,typecheck -p lane-routing,ptah-electron` -> 4/4 tasks succeeded, exit 0.
