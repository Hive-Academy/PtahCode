# Verification of issue #1734 items 1-6 against main aa3f8826ba

Paths are under `libs/backend/` unless noted. LR = `lane-routing/src/lib`. Line numbers were read on this checkout.
Checked only by reading code, no tests were run.

Key finding for the context: the "Decision Brief" (`LR/brief/*`, `brief.types.ts`) is the output returned to the
calling orchestrator. It is NOT the input of the local decision model. The decision-model payload
(`LR/decision-model/decision-payload.ts`) did not change. The merged limit work (TASK_2405/2408: shared
`deriveLaneLimitVerdict`, `recent-limit.ts`, limit window kind and reset) feeds `limitState`, not cost or health.

## 1. Decision model inputs (limits, cost, health, standing guidance)

Status: OPEN (one slice PARTLY: the model already sees a coarse limit state).

Evidence:
- Gate: `insideClosenessBand` (`LR/ranking/closeness-band.ts:3`), `CLOSENESS_BAND = 5` (`LR/routing-constants.ts:67`),
  used in `LR/pipeline/phase-plan.ts:419,527`. The model runs only for near-tied options. Unchanged.
- Payload: `buildDecisionPayload` (`LR/decision-model/decision-payload.ts:~95`) sends state
  `{request, taskType, depth, legend, availableExecutors, pastOutcomes}`. Per option it sends
  `<executor> <score> <limitState> <samples>` (line ~160). So `limitState` (confirmed-room/unknown/near-limit) reaches
  the model. No usage %, reset time, cost, billing mode, health, or guidance.
- `DecisionOption` (`decision-payload.ts:~17`) has `limitState` and `score` only. `LR/decision-model/decision-payload.spec.ts` pins the allowlist.
- Brief: `BriefInput.lanes` (`LR/brief/brief.types.ts:~80`) and `lanes-ledger.ts:52-64,104` carry window name, usedPct and
  resetsAt to the caller. That is the caller's view, not the decision model's.

Missing: usage %/time-left, cost/billing mode, health, and a user standing-guidance channel in the model payload.

Recommended fix:
- Extend `DecisionOption` with an optional compact `facts` string/object built by the shared lane-facts builder (see
  "Shared building blocks"). Add it as one more segment in `formatDecisionOptionLabel` and the criteria string in
  `buildDecisionPayload`. Update the `legend` text.
- Guidance: new setting `agentOrchestration.routingGuidance` (string, max ~1000 chars), read next to `RoutingRulesSetting`
  (`LR/scope/routing-rules-setting.ts:318`) via a small `RoutingGuidanceSetting` modeled on `SpawnRoutingPolicySetting`
  (`LR/scope/spawn-routing-policy-setting.ts`). Add `guidance?: string` to `DecisionPayloadInput` and emit it as one allowlisted
  state field. Treat it as untrusted text (cap, strip control chars) like `request` (`REQUEST_TEXT_MAX_CHARS`).
  Add the key to `platform-core/src/file-settings-keys.ts` (the `ROUTING_KEYS` set at `file-settings-manager.ts:50`).
- Wire from `LR/pipeline/model-refine.ts:270,377` (both `buildDecisionPayload` calls) and `SystemOneState` schema
  (`LR/decision-model/system-one.schema.ts`).
- Specs: `decision-payload.spec.ts`, `system-one.client.spec.ts`, `pipeline/model-refine.spec.ts`, `route-decide.gate.spec.ts`.
Risk/size: M (schema + allowlist + prompt change; model-prompt behavior needs live-fixture check in `system-one.live.spec.ts`).

## 2. Billing mode and cost as ranking inputs; burn-rate penalty

Status: OPEN. (Billing mode and API-key spend now exist for the dashboard, but not in routing.)

Evidence:
- Limit part is a 3-value table: `LIMIT_ADJUST = {confirmed-room 0, unknown -5, near-limit -10}` (`LR/routing-constants.ts:39`),
  applied by `limitAdjustment` (`LR/ranking/score.ts:530`). `near-limit` still comes from the shared 90% line
  (`NEAR_LIMIT_PERCENT = 90`, `libs/shared/src/lib/utils/plan-limits/evidence-precedence.ts:11`).
- `LaneCandidate` (`LR/ranking/candidate.types.ts:25-47`) has no billing mode, cost, or burn field. It does carry
  `limitWindow {name, usedPct, resetsAt}` (`route-candidate-source.port.ts:16`), so a burn rate is computable
  (usedPct vs time left until resetsAt) if the window length is known from `name`/`windowKind`.
- costUsd/tokens/duration are aggregated only for display: `matrix/choice-evidence.ts:42-45,100,186`.
- Billing mode exists elsewhere: `LaneSpendLedgerService` (`vscode-core/src/services/lane-spend-ledger.service.ts`), `ApiLaneSpend`/
  `apiKeyUsage` (`shared/src/lib/types/plan-limit.types.ts:~295`), `api-key-no-subscription-quota` status (`:216,229`),
  `plan-limit-owner-discovery.service.ts:649,696`, commit f9fe4ce5de. None reaches `RouteCandidateSource`.

Missing: a `billingMode` fact per lane in routing, and any burn-rate or cost term in `scoreCandidate`.

Recommended fix:
- Add `billing?: 'subscription' | 'api-key'` and `burn?: {usedPct, fractionOfWindowElapsed}` to `RouteLimitEvidence`
  (`route-candidate-source.port.ts:24`) and copy into `LaneCandidate` in `toLaneCandidate` (`candidate.types.ts:135`).
  Fill it in the host adapter `vscode-lm-tools/.../namespace-builders/agent-limit-evidence.ts` and `route-namespace.builder.ts:134`
  (`buildRouteCandidateSource`) from the owner snapshot (billing mode is already known at `plan-limit-owner-discovery`).
- Score: add a `burn` term to `ScoreParts` next to `limit` (`score.ts:508-511`; also `contracts/route-decide-result.schema.ts` ScoreParts) as
  `limitAdjustment` plus `burnAdjustment(candidate)`: a bounded negative (suggest -0..-15) only for a `subscription` lane whose
  usedPct/elapsed ratio exceeds a threshold. An `api-key` lane gets no pressure term (it has no window); optionally a small
  preference when a subscription lane is under pressure (needs pool context in `phase-pool.ts`, so keep it as a rank-time
  adjustment, not per-candidate). Constants go in `routing-constants.ts` beside `LIMIT_ADJUST`; keep CLOSENESS_BAND < gaps invariant (`:268`).
- Cost: do not score raw costUsd (price per model differs). Only surface it as a decision-model fact (item 1).
- Specs: `ranking/score.spec.ts`, `score-choice.spec.ts`, `pipeline/phase-pool` via `route-decide.gate.spec.ts`, `brief/lanes-ledger.spec.ts`,
  and `vscode-lm-tools` route-namespace spec. Keep golden `route-off-golden.spec.ts` unchanged (rule: off path must not move).
Risk/size: L (new evidence plumbing across 3 libs, changes rankings; needs an opt-in setting such as `agentOrchestration.burnRatePenalty`
default off to protect goldens).

## 3. Lane health circuit breaker; hook roster at-limit parity

Status: breaker OPEN. Hook parity FIXED (verify with the spec).

Evidence (breaker):
- No circuit-breaker/unhealthy state anywhere in `lane-routing`, `cli-agent-runtime`, `lane-outcomes`, `vscode-lm-tools`
  (grep for circuit/unhealthy/fast-fail/EMFILE found only `plan-limit` cooldown code: `agent-limit.state.ts:88,130`, `agent-process-manager.service.ts:4638`).
  Cooldown there is a rate-limit retry delay, not a crash/auth health signal.
- Data already exists: `LaneFailureClass = usage-limit|auth|crash|timeout|bad-output|user-stop` (`shared/src/lib/types/lane-outcome.types.ts:45-61`),
  and `LaneLocalOutcome {laneId, verdict, failureClass, endedAt, ...}` (`vscode-lm-tools/.../agent-limit-evidence.ts:~85`).
  The route source already reads per-lane `outcomes` and `stops` (`RouteRecentLimitInputs`, `route-candidate-source.port.ts:49`).
  Outcomes have `exitCode` (`lane-outcome-recorder.service.ts:195-225`) but no tool-call count was found as a stored field there.

Evidence (hook parity):
- `rankReminderRoster` (`LR/route-decide.service.ts:~275-312`) runs the same `runGate` with a `RouteCandidateSource` built by
  `buildRouteCandidateSource` (`rpc-handlers/.../host-routing/host-routing.coordinator.ts:826-839`), the same adapter `ptah_route_decide` uses.
  The adapter's engine state comes from `laneBlock` (`agent-limit-evidence.ts:76`, `agent-limit.state.ts:245`), the spawn gate's own rule.
  Returned `lanes` explicitly drops `limitState === 'at-limit'` (`route-decide.service.ts:297`). So the hook cannot name an at-limit lane when the source is wired.
- Residual risk: when the source is null the coordinator uses `EMPTY_CANDIDATE_SOURCE` (`host-routing.coordinator.ts:972`); and the reminder is
  cached per session, so a roster built before a lane hit its limit can go stale (`host-routing.coordinator.ts:772`, rerank on session change only).
  The original report likely came from this staleness. Covered by `route-decide.reminder-roster.spec.ts`, `host-routing.multi-turn.spec.ts`.

Missing: health derivation, exclusion, and display.

Recommended fix:
- New pure function in `libs/shared/src/lib/utils/` next to `deriveLaneLimitVerdict`: `deriveLaneHealth({outcomes, now, windowMs, failN, cooldownMs})`
  returning `{state:'healthy'|'unhealthy', cause:'crash'|'auth', since, until, failures}`. Count consecutive newest outcomes with
  failureClass `crash` or `auth` (exclude user-stop and `usage-limit`). Constants in `routing-constants.ts` (`HEALTH_FAIL_THRESHOLD=3`, `HEALTH_COOLDOWN_MS`).
- Feed it from the same `outcomes` the source already reads. Treat unhealthy as a hard exclusion: new `ExclusionRule` `'unhealthy'` in
  `LR/ranking/hard-constraints.ts:~35-44` (after `at-limit`; also `PHASE_EXCLUSION_REASONS`), or model it as `limitState:'at-limit'`
  with a `basis` (cheapest, reuses reminders, spawn gate, brief). Prefer a distinct rule so the reason text says "unhealthy: 3 crashes".
- Display: add a line in `agent-limit.formatter.ts` / `lane-usage.report.ts` used by `ptah_agent_list`, and a warning in `brief/warnings.ts`.
- Also gate `ptah_agent_spawn` with the same function in `agent-spawn-limit-gate.ts` (named-lane spawn must be refused or noted).
- Reminder staleness: invalidate the cached roster on lane-limit/health change (coordinator) or add a TTL; test in
  `host-routing.multi-turn.spec.ts`.
- Specs: new `shared/.../lane-health.spec.ts`, `ranking/hard-constraints.spec.ts`, `route-decide.reminder-roster.spec.ts`, `brief/warnings.spec.ts`,
  `vscode-lm-tools` agent-limit/spawn-gate specs.
Risk/size: M (shared fn + one exclusion rule + display). Needs a fast-fail definition: "0 tool calls" is not on the outcome row; start with
`failureClass in {crash, auth}` and add a `toolCalls` column only if needed (migration, L).

## 4. Reviewer-family constraint and visual-review

Status: OPEN for visual-review. The family-identity part conflicts with the issue text.

Evidence:
- `REVIEW_PHASE_KINDS = ['review','document-review']` (`LR/ranking/hard-constraints.ts:49-52`). The check at `:133` is
  `includesKind(REVIEW_PHASE_KINDS, phase.kind)`, so `visual-review` gets no reviewer-family exclusion. Same constant drives
  `brief/assemble-brief.ts:33`, `brief/fallbacks.ts:41`, `brief/evidence-health.ts:36`, `phase-plan.ts:29`, and the `:377` loop.
- `reviewFamilyOf` (`LR/ranking/review-family.ts:15-24`) maps `subagent`, `anthropic-api` and `claude-cli` to ONE family
  (`SUBAGENT_FAMILY`), by design (R7.7, pinned by `review-family.spec.ts:5-12`). So a Ptah CLI agent on anthropic-api is already the SAME
  family as the claude CLI lane. The issue says they "must stay a separate family". That is the opposite of R7.7.

Missing: visual-review coverage; and an owner decision on the family question.

Recommended fix:
- Add `'visual-review'` to `REVIEW_PHASE_KINDS`. Check `review-coverage.ts` and `phase-plan.ts:187-260` so `covers` can be set for visual
  phases (an empty coverage set must not exclude everything; `deferReviewerFamily` path exists). Beware the `visual-reviewer` builtin subagent
  override at `phase-plan.ts:306` (`BUILTIN_VISUAL_DESIGN_OVERRIDE_LABEL`): a Claude-authored UI would then exclude the Claude visual-reviewer
  subagent and the override must fall back to the disclosed-fallback path (`needsDisclosedFallback`, `hard-constraints.ts:225`).
- Family: ask the issue owner. If separation is wanted only for the quota/limit pool (own API key vs subscription login), that is item 2's
  `billing` fact and `owner` key, not a change to `reviewFamilyOf`. Changing `CLAUDE_FAMILIES` breaks R7.7 and `review-family.spec.ts`.
- Specs: `ranking/hard-constraints.spec.ts` (visual cases at :111,:127,:142,:486,:527 will change), `brief/assemble-brief.spec.ts`,
  `pipeline/review-coverage.spec.ts`, `route-decide.gate.spec.ts`.
Risk/size: S for the constant, M for the visual-subagent override interaction.

## 5. ptah_session_start / cron bypass routing rules and tier caps

Status: OPEN (all three sub-items).

Evidence:
- Child sessions use `ChildSettingRouterService.route` (`LR/child-session/child-setting-router.service.ts:~55`) via the port
  `cli-agent-runtime/src/lib/session-children/child-setting-router.port.ts` and `child-setting-resolution.ts:77`. It never reads
  `RoutingRulesSetting`/`maxTier` (grep of `maxTier` hits only `scope/routing-rules-setting.ts` and `pipeline/tier-effort-policy.ts:158-180`).
  `ptah_agent_spawn` goes through `spawn-route-resolver.ts` and `SpawnRoutingPolicySetting`; session start does not.
- `rankChildSettings` (`LR/child-session/child-setting-rule.ts:25-50`): Haiku (tier 0) only when `workKind === 'coordination'` and no
  phase kind; the default branch is `rule 'unknown-kind-floor', tier 1, effort 'high'` (Sonnet/high); the `deep-work-text` rule promotes to tier 2
  on the regex `/root cause|unknown (?:cause|reason)|security|architectur|design|investigat/i` when neither phaseKind nor workKind is given.
- Cron: `cron-scheduler/src/lib/job-runner.ts:458-475`: with no `job.model` and no `job.providerId` it calls `resolveForPath(workspaceRoot)`, i.e. the
  workspace/global chat default. No routing, no tier cap, no scheduled-job default setting.

Missing: rule/tier-cap application for child sessions; keyword promotion opt-out; a default model for cron.

Recommended fix:
- Child tier cap: add an optional `maxTier` to `ChildSettingInput` and clamp `tier` in `rankChildSettings` after the rule picks it. Resolve the
  cap in `ChildSettingRouterService.route` by injecting `RoutingRulesSetting` (register in `LR/di/register.ts`) and matching rules with the existing
  `scope/rule-classifier.ts` plus `applyRule`-style clamp from `tier-effort-policy.ts:158-180`. Reuse `ModelTier`, `TIER_ORDER`, `RoutingRule`.
  Make `clampChildSettingDecision` honor the cap too (it currently only enforces a floor).
- Keyword promotion: gate `deep-work-text` behind a setting `agentOrchestration.childKeywordPromotion` (default false). Update
  `child-setting-rule.spec.ts` expectations.
- Cron default: setting `cron.defaultModel`/tier (string tier or model id) read in `job-runner.ts` before the `resolveForPath` fallback. Keep
  `job.model` winning. If routingRules caps should apply, pass the tier cap into the resolver instead of making cron depend on lane-routing (lib boundary).
- Specs: `child-setting-rule.spec.ts`, `child-setting-router.service.spec.ts`, `child-model-tier.spec.ts`,
  `cli-agent-runtime` session-children specs, `cron-scheduler` `job-runner` spec.
Risk/size: M for child sessions, S for cron default and keyword opt-in.

## 6. Workspace-scoped routing config

Status: OPEN.

Evidence:
- `RoutingRulesSetting.read` takes `workspace.getConfiguration('ptah', ROUTING_RULES_SETTING_KEY)` (`LR/scope/routing-rules-setting.ts:318-340`).
  Keys `agentOrchestration.routingRules/disabledClis/...` live in `platform-core/src/file-settings-keys.ts:151,169,331,390,395` and are persisted in the
  global file by `file-settings-manager.ts` (`ROUTING_KEYS` at `:50-58`; `resolvePtahSettingsDir` `:~75`). `capability-matrix.store.ts` uses `ptahHomeDir`
  (`:222-226`, `routing/capability-seed.json`). Nothing reads `<workspace>/.ptah/routing.json`; grep for `.ptah/routing`/`routing.json` finds none.
- Nothing carries the workspace root through `RouteDecideService.runGate` into the rule reader.

Recommended fix:
- New `WorkspaceRoutingOverrides` reader in `LR/scope/` that reads and zod-validates `<workspaceRoot>/.ptah/routing.json` with the same schema
  as `readRoutingRules`, only for an allowlisted subset: `routingRules`, `disabledClis` (additive only), `preferredAgentOrder`. Merge: workspace rules
  are prepended (first match wins) or replace by id; `disabledClis` is union. Project files are untrusted: do not allow lowering `hostRouting` or
  security keys, and cap file size (reuse `MAX_ROUTING_RULES`).
- Make `RoutingRulesSetting.read(workspaceRoot?)` do the merge; pass the root from `RouteDecideService` (it already has the session/workspace in
  `rankReminderRoster` input and the route args). Matrix: add an optional workspace overlay path next to `capabilityMatrixUserPath`; start with rules
  and order only (L if matrix overlay).
- Specs: `scope/routing-rules-setting.spec.ts`, `route-decide.gate.spec.ts`, `platform-core` file-settings-manager spec.
Risk/size: M (L with the matrix overlay). Cache keyed by file mtime to stay inside the route deadline.

## Shared building blocks

- One `LaneFacts` builder (new, `LR/ranking/lane-facts.ts`, pure) computed once per gather from existing inputs: `limitState` + `limitWindow`
  (usedPct, resetsAt, windowKind), `billing` (new, item 2), `health` from `deriveLaneHealth` (item 3), and `burn`. Feed it to:
  (a) `scoreCandidate`/hard-constraints (items 2, 3), (b) `buildDecisionPayload` `DecisionOption.facts` (item 1), (c) `brief/lanes-ledger.ts` and
  `brief/warnings.ts`, (d) `ptah_agent_list` formatter and the spawn gate.
- Host adapter seam: `RouteLimitEvidence` / `RouteRecentLimitInputs` (`route-candidate-source.port.ts`) is the single place the host feeds lane facts.
  Add billing and health inputs there, not new ports.
- Shared pure rules live in `libs/shared/src/lib/utils/` (`deriveLaneLimitVerdict` is the model). Put `deriveLaneHealth` and the burn-fraction helper
  beside it so the spawn gate, route and display agree.
- Settings: one registry change in `platform-core/src/file-settings-keys.ts` + `ROUTING_KEYS` for each new key (`routingGuidance`,
  `burnRatePenalty`, `childKeywordPromotion`, cron default).

Verdict: only item 3's hook roster parity is effectively in place (same source and same at-limit hard constraint, minus cache staleness); items 1-2,
the circuit breaker, 4 (visual-review), 5 and 6 are OPEN. Item 1 is only partly covered by the existing `limitState` in the option criteria.
