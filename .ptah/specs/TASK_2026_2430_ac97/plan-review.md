VERDICT: REVISE

Review of implementation-plan.md against source on aa3f8826ba. 30+ anchors opened, including 16 marked **V** and all load-bearing unmarked ones; every checked anchor's content is correct (a few paths are imprecise, see F8). The architecture (extend the router in place, one shared LaneFacts builder, no parallel subsystem, port for cron) is sound and matches the existing code. Three Serious issues must be fixed before dispatch.

## Findings

### F1 — Serious: plan contradicts decisions.md D8 (burn penalty default)
decisions.md D8 overturns O-6: `burnRatePenalty` default is ON, with the constraint that the burn term is 0 when window kind/duration/reset is missing so goldens stay green. The plan still ships the old decision in three places: the settings table (implementation-plan.md:75, default `false`), Open decision O-6 (plan:193, "Off"), and item 2's acceptance (plan:99, "default config ranks identically to main" — false once real weekly/five_hour windows carry resetsAt and the 300/10080-min duration fallback applies). An executor implementing the plan as written delivers the opposite of the issue's core ask.
Plan change: set the table default to `true`; rewrite O-6 to quote D8 (default ON; zero when window data missing; any golden change must be explained in the batch); reword item 2 acceptance to "default config ranks identically to main wherever burn is not derivable; a subscription lane at ratio >= 1.5 with known window length scores 12 below an equal lane"; add a default-on case to `ranking/score.spec.ts` and a golden-watch note to B2.

### F2 — Serious: B6 depends on B5, but the plan schedules it against B1 only
Item 5's cron cap is implemented by `RoutingRulesModelCap`, which the batch table assigns to B5 (CREATE `LR/scope/routing-rules-model-cap.ts`, plan:205). B6 binds `CRON_MODEL_CAP` to that class in the Electron DI phase (plan:117, :206) yet declares "Depends on: B1" (plan:206) and is scheduled in wave 2 `{B2, B6, B7}` (plan:210) — before B3, hence before B5. The Electron DI edit in wave 2 references a file that does not exist yet.
Plan change: move B6 to a wave after B5 (B5 and B6 write sets are file-disjoint, so `{B5, B6}` can be parallel), or split B6: items 7+8 (cron-scheduler only) stay on B1; the cron cap/default + Electron DI binding join B5's wave. Update "Depends on" and the parallel-safe sets accordingly.

### F3 — Serious: B1's required-Pick widening breaks lane-routing and vscode-lm-tools typechecks outside B1's verify scope
B1 widens `LaneLimitEvidenceInput['outcomes']` (libs/shared/src/lib/utils/lane-limit-evidence.ts:73-81) with `'durationMs'`; `Pick` keeps it required. The producer assigns `outcomes: evidence.recentOutcomes` (route-namespace.builder.ts:193) where rows are `LaneLocalOutcome` (agent-limit-evidence.types.ts:24-37, no `durationMs` until B4) — TS2741 in vscode-lm-tools the moment B1 lands; lane-routing specs constructing outcome literals break the same way. B1 verifies only `shared,platform-core` (plan:201), so the break surfaces two batches later, unattributed.
Plan change: make the added field optional at the port/verdict boundary (e.g. outcomes type `LaneLimitEvidenceInput['outcomes'][number] & { readonly durationMs?: number | null }`, with `deriveLaneHealth` treating missing as "not fast-failure"), and/or add `lane-routing,vscode-lm-tools` typecheck to B1's verify list. State which in the plan.

### F4 — Moderate: parallel waves violate the plan's own same-project check rule
Plan rule: "do not start checks of a project while a lane edits it" (plan:197). Wave 2 `{B2, B6, B7}` has B6 and B7 both editing `cli-agent-runtime` (B6: agent-message-router.service.ts + coordinator/dispatcher specs; B7: lane-limit-classifier.ts, agent-process-manager.service.ts). Wave 3 `{B3, B4, B6}` has B4 and B6 both editing `vscode-lm-tools`. Files are disjoint, but concurrent jest/typecheck runs in one project cannot be attributed and can interfere.
Plan change: per wave, state that same-project batches verify only after all lanes editing that project are done, or sequence those checks; alternatively move B6's CAR/VLT parts to their own sub-batch.

### F5 — Moderate: item 3 contradicts itself on the `agentLimits` schema
Plan:104 says "no new field in `agentLimits` schema beyond an optional `health` string" and in the same breath "B4 must not change tool descriptions or schemas, only runtime output text". An optional schema field is a schema change and moves `mcp-contract.sweep.spec.ts` snapshots, which B6 owns (plan:210).
Plan change: pick one — recommended: health in runtime output text only (`formatLimitStatusLines`, agent-limit.formatter.ts:99), no schema field; otherwise assign the sweep-spec delta to B4 explicitly.

### F6 — Moderate: item 2 and item 3 both build `facts`, risking two sources of truth
Item 2 has `toLaneCandidate` (candidate.types.ts:135) call `buildLaneFacts` including health from `entry.recentOutcomesForHealth` (plan:95); item 3 has a separate `applyLaneHealth` pass set `facts.health` after gather (plan:102). Two constructors for one object is exactly the disagreement class the plan's own rationale (O1, plan:37) warns about.
Plan change: one construction point — `toLaneCandidate` builds facts without health (or with `healthy` default) and `applyLaneHealth` is the only writer of `facts.health`; drop `recentOutcomesForHealth` from the evidence-entry design.

### F7 — Minor: assumptions A1/A4 now resolvable; record the answers
A1: cron-scheduler and lane-routing are both `scope:extension` (project.json tags) and eslint.config.mjs:293-296 allows extension→extension, so the import is permitted; the port is a deliberate decoupling choice (keeps `cli-engine` lean), not a boundary requirement — say so and drop the fallback. A4: cron DI registration lives in `apps/ptah-electron/src/di/phase-2-libraries.ts:161` (`registerCronSchedulerServices`). `expected-resolvable.ts` currently lists no CRON tokens; since `CRON_MODEL_CAP` is an optional dependency it likely must NOT be added there — verify the file's intent before editing (plan:117, :206 say to edit it unconditionally).

### F8 — Minor: imprecise anchor paths (contents all verified correct)
`tokens.ts:16` is `libs/backend/platform-core/src/di/tokens.ts:16`; `agent-limit.state.ts` is under `mcp-core/`; `applyRecentLimit` is `applyRecentLimits` (recent-limit.ts:65); `workspace-provider.interface.ts` is under `interfaces/`; `spawnGateVerdict` is at agent-spawn-limit-gate.ts:61, not 55. Keep the plan's instruction to re-open anchors; fix paths opportunistically.

## Verified correct (no change needed)
- Item 1: criteria format `decision-payload.ts:164`, legend literals :106-108, `REQUEST_TEXT_MAX_CHARS`, both `buildDecisionPayload` call sites (model-refine.ts:270,377), `SystemOneState`/`CompactSystemOneState` schemas, guidance read point route-decide.service.ts:573.
- Item 2: `LIMIT_ADJUST` 3-value table (routing-constants.ts:39-43), `limitAdjustment` (score.ts:530-537, throws on at-limit — burn must fold in before scoring, consistent), `CLOSENESS_BAND` invariant guard (routing-constants.ts:265-281), `RouteLimitWindow` shape, `PlanLimitWindow.kind/durationMins` (:85,:100, optional — the never-estimated fallback is required and present), `apiKeyUsage`/`api-key-no-subscription-quota` (plan-limit.types.ts:295,:229), `scoreCandidate(..., gathered, choice)` at phase-score.ts:9.
- Item 3: `EXCLUSION_RULES`/`HARD_CONSTRAINT_RULES` (route-decide-result.schema.ts:34-43, hard-constraints.ts:36-44), `exclusionRule` at-limit branch (:146-148), `compile-reasons.spec.ts:608` iterates `EXCLUSION_RULES`, `applyRecentLimits` shape (recent-limit.ts:65-77), `rankForSpawn` already filters at-limit alternatives (route-decide.service.ts:400) — A2's spec remains the right check for O1; add `route-decide.service.ts` to B2's write set conditionally for that fix.
- Item 4: `REVIEW_PHASE_KINDS` (:49-52) and its consumers (assemble-brief.ts:33), `needsDisclosedFallback` (hard-constraints.ts:225), builtin override gate (phase-plan.ts:305-306), `visual-review` in `PHASE_KINDS`, `review-family.spec.ts:5-12` pins R7.7 (D6 respected).
- Item 5: `deep-work-text` regex and `ChildSettingInput` (child-setting-rule.ts:37-38,:6-13), DI factory (register.ts:121-135), `applyRoutingRule` clamp (tier-effort-policy.ts:161-181), `ChildModelTier` 0|1|2|3 with tier-3 pin-only (child-model-tier.ts:3-8), cron provider/model precedence (job-runner.ts:460-473) and optional-ctor-dep precedent (:254-261), `child-setting-resolution.ts:77`.
- Item 6: `RoutingRulesSetting.read()` no-arg today (:325), `MAX_ROUTING_RULES = 64`, `IFileSystemProvider` exists, `CallerWorkspaceResolver` exists, ROUTING_KEYS/FILE_BASED_SETTINGS_KEYS registries as described.
- Item 7: exact-line `Set.has` (job-runner.ts:193-199); the prefix rule is consistent with the marker schema (output-schema.ts:20-32); create/update descriptions lack `requiredOutputs` (cron.tools.ts:219-240).
- Item 8: `markFailed` writes no `result_summary` (run.store.ts:155-173), column written on success (:148-152), catch site (job-runner.ts:397-401), `terminalText` redact+cap (:206-210).
- Item 9: `select()` `now` contract (agent-message-router.service.ts:358-385), coordinator `refusalFor` (:861-871), `deliverables` on process info (agent-process.types.ts:387), `review-deliverable.reader` exists (A3 plausible, still to re-open per plan).
- Item 10: `KimiWireMiss`/`PENDING` (kimi-native-turn-usage.ts:29-53 — `turn-failed` correctly outside `PENDING` so polling stops), acp block (acp-session-runtime.ts:1990-2015), `turn.ended` handling (kimi-wire-usage.ts:231-246), `MATCHERS` lacks kimi (:198-206), `FIVE_HOUR_REGEX`/`quota()`/window keys (:100,:355,:367).
- Batches have tests per batch; B1↔B7 and B2↔B7 write sets are file-disjoint; B3→B5 ordering on `di/register.ts` is correct.

## Revision 1

| Finding | Change made in implementation-plan.md |
|---|---|
| F1 | `burnRatePenalty` default `true` (settings table); O-6 rewritten to quote D8 (default ON, burn 0 without window data, golden changes must be explained); item 2 acceptance reworded; B2 gets a default-on `score.spec.ts` case and a golden-watch note; O-1/O-2/O-4 cite D7. |
| F2 | B6 split: B6a (items 7+8, depends B1), B6b (cron cap/default + Electron DI, depends B5 and B6a), B6c (item 9, depends B7). Item headings and Depends-on updated. |
| F3 | `durationMs` optional at the port and in `deriveLaneHealth` input (missing/null = not a fast failure); B1 verify adds `lane-routing,vscode-lm-tools,platform-cli,cli-engine` typecheck. |
| F4 | Waves rewritten with no same-project concurrency: W1 {B1,B7}, W2 {B2,B6a}, W3 {B3,B6c}, W4 {B4,B5}, W5 {B6b}; wave-end union typecheck rule for read-only dependents stated. |
| F5 | Health is runtime output text only; no `agentLimits` schema field; B4 does not touch the sweep spec. |
| F6 | `toLaneCandidate` builds facts without health; `applyLaneHealth` is the only writer of `facts.health`; `recentOutcomesForHealth` dropped. |
| F7 | A1 resolved (import permitted, port kept as deliberate decoupling); A4 resolved (`phase-2-libraries.ts:161`). `expected-resolvable.ts` read: it lists handler classes and keeps optional ports out (lines 227-263), so `CRON_MODEL_CAP` is NOT added there; the binding is pinned in `container.smoke.spec.ts`. |
| F8 | Anchor paths fixed: `platform-core/src/di/tokens.ts:16`, `VLT/mcp-core/agent-limit.state.ts`, `applyRecentLimits` (:65), `platform-core/src/interfaces/workspace-provider.interface.ts`, `spawnGateVerdict` line 61. |
