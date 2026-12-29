# Why Codex keeps winning lane routing

**Route a0837255 has a self-reinforcing lead.** Successful runs raise the incumbent's local score. Both rotation and the decision model can consider only candidates within five points of the leader. Cold lanes can stay outside that range indefinitely because they need runs to improve. The scoring and tie-break functions reviewed here give Codex no special bonus.

| Phase | Leader | Minimum competitive total | Best other total | Points needed to enter |
| --- | ---: | ---: | ---: | ---: |
| Implement | 96 | 91 | 80 | 11 |
| Tests | 72 | 67 | 58 | 9 |

This is a source analysis of the supplied trace. The trace establishes the gaps for these phases. It cannot establish historical selection frequency, exact verdict counts, or which runs received manual reports. References are relative to `libs/backend/lane-routing/src/lib/` unless prefixed with `O/` for `libs/backend/lane-outcomes/src/lib/` or given from the repository root.

## 1. Total, prior and saturation

The gate reads the performance and rotation settings, gathers the matrix and plans the phases (`route-decide.service.ts:586-608,622-628`). The installed performance setting defaults on unless explicitly false. An absent setting dependency defaults off (`scope/performance-routing-setting.ts:13-28`, `route-decide.service.ts:586`).

**Total = prior + learned + exploration + preference + limit + optional override.** The cell ranges from 0 to 100. The additive total has no final clamp. Spread replaces any earlier preference with the selected rank boost, or computes the override needed to hit an explicit target. Rank 1/2/3/4+ adds 12/8/4/2, unranked adds zero. Equal totals break by preference rank, limit class, executor kind and ordinal ID (`ranking/score.ts:528-559,603-618`, `routing-constants.ts:16-43`, `ranking/spread.ts:123-172,218-235`). A built-in visual design override can target 100 for a subagent (`pipeline/phase-plan.ts:315-325`).

With choice evidence, the scorer looks for a local exact model and effort pair, then the model across efforts, then family buckets for the fallback only. The first available local bucket wins. The value order is **user → local → seed → neutral 50**. The selected raw cell is exposed as `cellScore`. A user value suppresses learning and the ordinary exploration bonus (`ranking/score.ts:279-293,374-385,392-432,535-558`). Seed labels strong/good/weak map to 80/65/35 (`routing-constants.ts:64-69`).

**Local replaces the seed in the final sum, but retains seed weight internally.** Local derivation selects seed P for the same family, model and task, first exact effort then unspecified effort, else 50. For each measured rate with s successes in n observations the percentage is

`(100 × s + 10 × P) / (n + 10)`

- Delivery counts delivered over delivered + no-deliverable + failed. Unverified contributes no delivery result.
- Review counts approved over approved + rejected + unresolved revision. A revision without a final verdict counts against approval.
- One measured rate stands alone. With both, take their equal-weight mean before rounding half up. With neither, no local value exists. Sample count is the union of contributing run IDs, so n in the trace need not equal either denominator.

See `matrix/local-derivation.ts:180-189,202-249,298-375`, `matrix/blend.ts:8-29,43-97`, `routing-constants.ts:246`.

For a single perfect rate, local observations carry 50% at n=10 and 85% at n=57. The prior loses influence gradually. There is no cutoff at three runs.

| Seed P | n=1 | n=3 | n=8 | n=10 | n=57 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 50 | 55 | 62 | 72 | 75 | 93 |
| 80 | 82 | 85 | 89 | 90 | 97 |

The packaged GPT-6.2 Sol **max** implementation seed is strong (`matrix/seed/capability-seed.asset.ts:22-29,164-172`). With that seed, 56 deliveries from 57 and no reviews would round to 96. With neutral 50, eight perfect test deliveries would round to 72. These are examples consistent with the scores, not reconstructed outcomes. Neutral 50 alone could reach at most 93 at 57 contributing runs under this formula.

## 2. Why learned is zero and where reports go

The branch depends on evidence availability. Phase planning passes matrix evidence into choice. Ordinary lane scoring retains it while non-lanes explicitly clear it (`pipeline/phase-plan.ts:215-227`, `pipeline/phase-score.ts:18-33`).

- With evidence, `scoreChoice` requests `priorMode: 'blended'`. The scorer uses the local value directly as prior when available and **sets learned to zero unconditionally**. An empty evidence object also takes this branch. Codex therefore gets the full 96, including its local improvement (`ranking/score.ts:133-149,281-292,535-550`).
- Without evidence, including ordinary subagents and lanes with performance routing off, prior is user, seed or neutral. Barring a user override, learned is local minus prior clipped to ±15, or zero without local data. This explains +15 and +8. The cap does not bound the improvement of a blended lane (`ranking/score.ts:142-149,535-544`, `routing-constants.ts:23-24`).

**Outcome reporting feeds the local cell.** There is no separate learned counter to increment.

1. Lane completion records a run (`O/lane-outcome-recorder.service.ts:191-223`). The MCP tool resolves the target, rejects ambiguous identities and self-review, checks deliverables or parses review, then submits a report with a receipt ID and 24-hour expiry (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/outcome-report.tool.ts:83-146,148-220`).
2. The pipeline applies reports with receipts or holds them for a matching stop. The effect can update delivery verdict and task metadata, increment revision rounds or set final review. A deliverables report preserves an existing failed or failure-classified lane verdict (`O/write/outcome-write-pipeline.ts:633-656,674-712`, `O/write/report-effect.ts:90-129`, `O/store/lane-outcome.store.ts:73-105`, `O/store/sqlite-lane-outcome.store.ts:226-231,297-312`).
3. The matrix reads recent persistent outcomes per queried lane through the injected reader, scoped to the active workspace and capped by the reader. Missing or nonpersistent storage can leave no history (`di/register.ts:206-218`, `matrix/capability-matrix.store.ts:260-299,373-395`, `O/lane-outcome-reader.service.ts:67-84`).
4. Choice evidence deduplicates by run, uses a 90-day window, requires family, model and task kind, and excludes user stops and usage-limit, auth and timeout failures from scoring. A report on an existing run can change its value without adding another sample. Even unrouted runs can contribute to quality. Only routed runs advance the separate exploration counter (`routing-constants.ts:271-272`, `matrix/choice-evidence.ts:197-200,228-285`, `matrix/local-derivation.ts:46-56,106-129`).

## 3. What below-band removes

The inclusive test is `max(total) − total ≤ 5`. It uses the maximum even after rotation. Only passing primary candidates enter the model question. Alternates must independently qualify and belong to an eligible primary (`routing-constants.ts:73-77`, `ranking/closeness-band.ts:3-5`, `pipeline/phase-plan.ts:410-435,503-537`).

For tests, 50–58 is 14–22 behind 72. Every challenger fails. For implementation, even 80 is 16 behind 96. A 67 or 91 respectively would survive. No minimum number of distinct lanes is guaranteed.

The label describes **model offers**. The ranked list still exists. Only a sent phase marks an unoffered, unchosen, out-of-band row as pruned below-band. In-band omissions can instead be option-cap or payload-fit (`pipeline/phase-plan.ts:445-499`). Two options suffice to send an eligible unpinned question, including one primary and its alternate. Thus a sent tests phase with only Codex in band is possible. An unsent question normally falls back to the ranking without those pruning labels (`routing-constants.ts:136-138`, `pipeline/phase-resolve.ts:30-59`).

## 4. Exploration and rotation

- **Ordinary bonus** is +5 at 0, 1 or 2 local samples without a user cell, then zero. This deterministic bonus has no waiting-time component (`ranking/score.ts:537-544`, `routing-constants.ts:26-30`).
- **Periodic exploration** changes a model or effort inside a lane. It requires an unfixed model and effort, no pin or matched rule, non-review task, room or unknown state, allowed model, baseline n≥3 and routed count modulo 5 equal to 4 for that lane and task. It tries a least-sampled eligible nonfallback model with fewer than three spawns, then adjacent supported efforts subject to the floor. The lane keeps the exploitation total. The exploration field absorbs the difference and can exceed +5. A starved lane cannot advance this counter by losing (`pipeline/phase-plan.ts:218-227`, `ranking/score.ts:297-300,340-385,439-469`, `routing-constants.ts:191,246-253`).
- **Rotation** adds no points. It remembers the last candidate by phase ID and task kind. With no previous pick, disabled rotation or a singleton band, first stays first. Otherwise it cycles after the previous in-band ID, wrapping around. A previous eligible ID outside the band resets to first. A disappeared ID uses an ordinal successor fallback. For example, 72 followed by 67 can rotate to 67 after 72 won. A 66 cannot rotate in (`ranking/rotation.store.ts:97-120,166,241`, `ranking/spread.ts:77-116,175-189`).
- An accepted pin disables rotation. The reported change requires a nonfirst spread pick and is suppressed for pins or a model choosing a different candidate. “Rotation did not change the choice” is expected for these gaps even with rotation enabled (`pipeline/phase-plan.ts:326-335`, `pipeline/assemble-gate.ts:221-235`).

## 5. Unknown limits and missing usage sources

Confirmed room costs 0, unknown −5, near-limit −10. At-limit is excluded. Subscription burn pressure can add 0, −5 or −12 to the limit part (`routing-constants.ts:38-53,92`, `ranking/score.ts:577-596`, `ranking/spread.ts:79-82`).

The lane retains lookup status, but the adjustment reads the effective state. A no-usage-source lane remaining unknown pays the same −5 as a stale or timed-out lookup on every call (`libs/shared/src/lib/utils/plan-limits/lane-state.ts:318-347,442-445`, `ranking/candidate.types.ts:153-170`, `ranking/score.spec.ts:118-140`). That cancels the cold bonus. Antigravity gets 80 + 5 − 5 = 80. Even confirmed room would give only 85, below 91. Equal unknown penalties do not change relative ordering.

## 6. Task specificity and seed warnings

The quality key is **family, model, effort, taskKind**. It omits lane ID, phase ID, file paths, language and frontend/backend shape. Same-family lanes can share evidence. Native resolution can credit an actual model and the family default. Unsent effort can fall into the wildcard bucket (`ranking/score.ts:273-278,392-421`, `matrix/choice-evidence.ts:23-31,67-80,256-270`).

Phase mapping yields plan, implement, review, research, tests and docs. Visual and document review share review, design maps to docs. Frontend and backend implementation therefore share strength within a pair. Rules and effort policy can change the candidate or effort separately (`pipeline/phase-plan.ts:208-229,648-672`). Packaged benchmark cells cover only implementation, leaving tests and review dependent on other evidence or neutral defaults (`matrix/seed/capability-seed.asset.spec.ts:54-65`, `matrix/seed-layer.ts:5-17`).

The three warnings for Codex 5.6 Sol/Terra max and Antigravity Gemini 4 Hydrogen High/high describe profiles lacking a matching catalog family/model or advertised effort. Missing effort lists are permissive and incomplete families are filtered from warnings. Diagnostics append reasons without subtracting points. They do not invalidate GPT-6.2 Sol or prove all Antigravity seeds failed (`matrix/seed-catalog-match.ts:19-38,47-59,67-71`, `pipeline/gather.ts:317-321`, `brief/lanes-ledger.ts:108`).

## 7. Structural causes ranked by impact on this trace

| Rank | Cause and evidence | Design direction |
| --- | --- | --- |
| 1 | The same five-point cutoff blocks both routes to a challenger, even with spare option capacity (§§3–4). | Reserve a bounded challenger slot for a qualified distinct lane on low-risk tasks. Preserve hard constraints and pins. |
| 2 | Repeated good delivery can lift a lane far above the best cold seed, even without review. The blended path has no ±15 cap (§§1–2). | Calibrate delivery against reviewed quality and expose the seed, observed rates and effective weights separately. |
| 3 | Cold bonus is small and periodic trials preserve the incumbent lane's total. Losing lanes gain no trial opportunities (§4). | Budget occasional cross-lane trials using uncertainty and time since selection. Measure subsequent delivery and review. |
| 4 | Missing telemetry consumes the entire ordinary bonus relative to confirmed room (§5). | Separate permanently unsupported metering from temporary lookup failures while honoring actual exhaustion. |
| 5 | Coarse task buckets, implementation-only seeds and catalog gaps reduce chances for a specialist to stand out (§6). | Validate seed aliases against live catalogs and add measured task-specific priors. Pool sparse shape data back to the broader task. |

The zero learned field is a presentation issue on this path. Adding the local improvement again would double-count it.
