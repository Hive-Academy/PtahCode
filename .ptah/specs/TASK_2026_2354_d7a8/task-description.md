# Automatic host lane routing

## Goal

Make host routing useful for every normal user message, without `/orchestrate` or a skill. Automatic spawns must use deterministic ranking, real provider limits and cited capability data. Explicit lane choices must remain authoritative when the lane is eligible. Routing must work when the decision model is cold, and its state must be visible.

The measured starting point is 0 routed facts in 105 spawns, 0 cold-model reminders and 0 seed rows that match an installed lane (`context.md:15-22`, `context.md:71-78`). The implementation must improve these measurements without unsafe or repeated decision-model loads.

## Out of scope

- A new slash command, skill, orchestration UI or settings page.
- A separate model-management feature for loading, unloading or replacing the configured decision model.
- New benchmark scores estimated by Ptah, or capability claims for task kinds without public evidence.
- Automatic calibration or tuning from the records required by R33.
- Changes to provider CLI protocols, the `platform-cli` engine or the `cli-engine` engine.
- Removal of explicit `cli`, `ptahCliId`, `route`, `force`, model, effort or resume controls.
- A local full verification gate. Focused tests and pull-request CI remain the verification path.

## Requirements

### A. Spawn-time routing

- **R1 [user-requested] Automatic selection.** When `ptah_agent_spawn` has no `cli`, `ptahCliId` or `route`, select an eligible lane through deterministic ranking. Use the requested phase or task kind, defaulting to `implement` when neither is present. Make no decision-model request. These fields are optional today (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts:86-128`).
- **R2 [user-requested] Explicit lane pin.** When a spawn names an eligible `cli` or `ptahCliId`, keep that lane and record `source: pin`. Return the highest-ranked eligible alternative when one exists. An explicit model, model tier or effort remains authoritative.
- **R3 [user-requested] Routed facts.** Every successful spawn must record its route id, phase id, lane id, model, effort, source and decision-model attribution. This includes automatic, pinned, route-only and resumed spawns. Today the host reads facts only for a caller-supplied matching route (`libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts:542-556`). The facts contract is `RouteSpawnFacts` (`libs/shared/src/lib/types/agent-process.types.ts:503-512`).
- **R4 [user-requested] Compact spawn result.** Return the selected lane, route reference, routing source and ranked alternative. Do not add the full gate trace or candidate inventory to the spawn result.
- **R5 [user-requested] Effective lane settings.** Model and effort facts must use the effective saved lane settings and explicit spawn overrides. The result must not report the stale antigravity roster model recorded in `decisions.md:40-41`. Existing valid route-aware calls must remain accepted.
- **R31 [user-requested] Preference precedence.** Apply the saved `getPreferredAgentOrder` as a ranking boost of 12, 8, 4 and 2 to its first four entries, like `preferences.prefer`. It never pins a lane, and an at-limit lane never wins. **[lane-proposed]** The host-recorded `source` overrides any caller-supplied `routingSource`. The current list only sorts by this order (`libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts:1012-1030`).
- **R32 [user-requested] Route and resume semantics.** A route-only spawn resolves its lane from the route record. **[lane-proposed]** A route whose lane differs from the named lane treats the named lane as a pin and records new facts. **[lane-proposed]** Keep reminder route records for the originating session until session end or routing reset; earlier-turn ids remain valid, while unknown or evicted ids fail deterministically before process start. A routing reset is a host-routing disable/enable cycle or an explicit route-record clear. A resume resolves its lane from the resume record without reranking. It preserves the original source when known, uses `pin` otherwise and creates a fresh route reference when none is valid.
- **R33 [user-requested] Calibration record.** When the main agent spawns with a route, record next to its routed facts the task type and depth from the route record: the gate-0.1 args (`libs/backend/lane-routing/src/lib/contracts/route-decide-args.schema.ts:76-80`), or the R30 rule-based values for a reminder route. Take the model proposal and its confidence from the session's latest pre-flight answer (`libs/backend/lane-routing/src/lib/pipeline/preflight-answer.ts:150-164`). Preserve explicit null values when no proposal exists. Add no new spawn parameter or UI. Record only; do not tune ranking, preferences or thresholds automatically in this task.

### B. Limit state reaches the router

- **R6 [user-requested] Shared limit evidence.** Classify candidates with `effectiveLaneState`, including cooldown and full-window blocks, and call the limit lookup with `{ allowCliFallback: true }` like `ptah_agent_list`. Preserve Ptah CLI identity by `ptahCliId`. The candidate source currently maps raw state and omits that option (`libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts:95-126`). The shared classifier is at `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.ts:240-249`; the fallback option is at `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:345-358`.
- **R7 [user-requested] At-limit exclusion.** Never choose an `at-limit` lane or present it as a runner-up, ranked alternative or reminder executor. Existing hard constraints exclude a known at-limit candidate (`libs/backend/lane-routing/src/lib/ranking/hard-constraints.ts:146-160`); the missing requirement is reliable state at every selection point.
- **R8 [lane-proposed] Explicit at-limit request.** Preserve the existing refusal for an explicitly named at-limit lane unless the caller sets `force: true` (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:1235-1242`). Preserve `force` as the override for a limit report known to be wrong; the gate implements it at `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limit-gate.ts:153-189`. Without `force`, do not start the lane or silently substitute another lane. Treat unavailable limit evidence as `unknown`, never as confirmed room.

### C. Routing reminder

- **R9 [user-requested] Cold-model reminder.** Queue a rule-based reminder for fallback-only pre-flight, `fallbackCause: 'low-confidence'`, unavailable scope and `engineering === null`. Each case needs its own fixture. The formatter currently drops fallback-only results (`libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts:28-48`), and the coordinator returns for both unavailable and null scope (`libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:297-308`).
- **R10 [user-requested] Executor roster.** Include one compact entry for each phase kind: `plan`, `implement`, `review`, `research`, `tests` and `docs`. Use one shared `routeId`, short phase ids and lane labels rather than long Ptah CLI ids. Each available entry must name an eligible executor and a usable `routeId`/`phaseId` reference. Mark a kind unavailable when no eligible executor exists.
- **R11 [user-requested] Actionable text.** Include the current lane list and exclude at-limit lanes. Tell the main agent to use the supplied roster directly. Do not defer executor choice to gate 0.1 or any skill; the current closing text does so (`libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts:15-18`).
- **R12 [user-requested] Bounded, non-blocking delivery.** Keep the existing 600-character cap (`libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts:10-11`). All mandatory content must fit without truncation. Scope assessment stays asynchronous, and the reminder is delivered on the next turn, not the admitting turn. Spawns in the admitting turn rely on R1 or R2 for immediate routed facts. Do not block a turn or embed a full gate result.
- **R30 [user-requested] Deterministic host classifier.** Implement a classifier in `libs/backend/lane-routing` that takes turn text and mentioned library or file counts when available. Return the `taskType` and `depth` labels of `PreflightResult` and scope `engineering: yes | no`. Port the keyword precedence and depth table from `.claude/skills/orchestration/SKILL.md:14-44`; do not require skill execution. Tag reminder values as rule-based. Include a fixture table of inputs and expected labels, including the context request with expected `FEATURE` and `Full` (`decisions.md:5`). Fallback currently leaves these values null (`libs/backend/lane-routing/src/lib/pipeline/preflight-answer.ts:147-164`).

### D. Capability matrix seed

- **R13 [user-requested] Refreshable data file.** Ship a versioned default seed asset and support `{ptahHomeDir}/routing/capability-seed.json` as the user-refreshable seed file. A store `load` or matrix refresh RPC must reload it in the same process. Seed precedence is user seed, packaged asset, then the compiled fallback. The existing `{ptahHomeDir}/routing/capability-matrix.json` remains a separate user overlay, with outcome blending unchanged (`libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts:44-53`). A missing user file uses the packaged asset. A wholly invalid file keeps the last valid in-memory seed, or the next valid lower layer, and reports diagnostics.
- **R14 [user-requested] Validation.** Validate every row and alias before use. Require valid task kind, score or label, dates, exact benchmark identity and provenance fields. Invalid entries must not affect ranking, and validation must report rejected-entry counts and reasons. The schema and compiler are at `libs/backend/lane-routing/src/lib/matrix/seed-source.ts:18-66` and `libs/backend/lane-routing/src/lib/matrix/seed-source.ts:126-189`.
- **R15 [user-requested] Installed-model aliases.** Map benchmark model and effort labels only to model ids that installed lanes actually offer. Cover the effective saved models where public evidence exists. Require evidence that each alias identifies the same model; prohibit fuzzy matches, assumed equivalence and family-only inference. Exact alias matching is implemented at `libs/backend/lane-routing/src/lib/matrix/seed-source.ts:126-189`.
- **R16 [user-requested] Provenance and evidence.** Every value must come from a cited public source row. Store the source reference, exact source-row label, fetch date, publication date and license id. Use a declared license identifier or explicit `NOASSERTION`; never invent a license or value. Do not copy an `implement` value to another task kind. Public benchmarks primarily cover `implement`, as the current seed also notes (`libs/backend/lane-routing/src/lib/matrix/seed-matrix.ts:10-13`).
- **R17 [lane-proposed] Useful fresh coverage.** The shipped seed file must not depend on the current machine. Evaluate installed-model matching at load against the current lane catalog. When cited public evidence supports at least two installed lane families, the refreshed fixture must contain non-stale, matching rows for at least two. When evidence supports fewer, include real cited rows for every supportable family and report each gap. Never fill a gap with an inferred value.

### E. Cold decision model visibility

- **R18 [user-requested] Existing routing status.** Extend the existing badge without a new UI surface (`libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.html:7-10`). For a local or remote Ollama daemon, show loaded, `Cold — not loaded`, cannot-load, unreachable or unknown. For non-Ollama `custom` and `ollama-cloud`, show reachable, unreachable or unknown. For `structured` and `jev`, show configured, unavailable or unknown from their existing configuration and readiness probes. Never infer residency for a non-Ollama target.
- **R19 [user-requested] Read-only status probes.** Use `GET /api/ps` to identify an Ollama daemon and read residency. Classify a `custom` target as non-Ollama only when `GET /api/ps` returns HTTP 404 or another non-Ollama response; a transport failure or timeout leaves it unclassified. For a classified non-Ollama `custom` endpoint, use `GET /v1/models` as the reachability probe. **[lane-proposed]** Any HTTP response means reachable, while a transport failure or timeout means unreachable. Status probes never send a POST that names a model. **[user-requested, D24]** The existing endpoint-support probes (`POST {}` with no `model` field) stay; a fixture proves that no status-probe body contains `model`. A failed local residency probe shows unknown and cannot authorize a load. The scope check currently sends POSTs (`context.md:43-50`), and its client uses residency only for budget selection (`libs/backend/lane-routing/src/lib/decision-model/system-one.client.ts:247-258`).
- **R20 [user-requested] Local memory safety.** Only a local target needs a host-memory check. Before a local non-resident POST, read the exact model `size` from `GET /api/tags` and require `freeBytes >= ceil(size * 1.25)`. Missing size or free-memory evidence forbids the load. A resident warm request does not start a load. Remote memory is not readable, so R26 and R27 are the remote guards. The 5.8 GB load with 1.9 GB free ended two sessions (`context.md:37-39`, `context.md:62-66`).
- **R26 [user-requested] Cold-load skip.** For every Ollama daemon target, local or remote, compare the warm request budget with `SYSTEM_ONE_LOAD_TIMEOUT_MS` (60,000 ms). When `resident === false` and the budget is shorter, do not send `POST /v1/systemone`; return typed `model-cold`. The warm budget is the saved `decisionModelTimeoutMs` or the default warm timeout. The current selector still sends that request (`libs/backend/lane-routing/src/lib/decision-model/system-one.residency.ts:47-64`). For every `ollama` selection and every `custom` target not yet classified as non-Ollama, local or remote, `resident === null` is unverifiable and also forbids the POST.
- **R27 [lane-proposed] Load backoff.** After a skipped, failed or aborted Ollama model load, suppress further POST requests to that model for at least 5 minutes, locally or remotely. Continue read-only probes. End backoff early after a positive residency probe or successful request; otherwise a later attempt must pass the applicable guards again. Use a monotonic clock for fixture tests.
- **R28 [user-requested] Remote decision model.** Support `custom` targets in routing, scope assessment, reminders and the badge. Define locality deterministically: a loopback hostname or IP is local, and every other host is remote. Apply R26 and R27 to a remote Ollama daemon and allow its `Cold — not loaded` state. A non-Ollama custom endpoint uses `Reachable` or `Unreachable` without a cold state. The custom contract is at `libs/backend/lane-routing/src/lib/decision-model/decision-model.types.ts:25-40`.
- **R29 [project-rule] Remote key transport.** Preserve the existing key transport rule: an API key may travel only over HTTPS or to loopback. A remote LAN HTTP endpoint must remain keyless. Do not weaken endpoint or credential validation to support R28.
- **R34 [lane-proposed] Shared decision guard.** Use one guard and one backoff state keyed by normalized `(baseUrl, model)` for every decision-model caller, including scope, pre-flight and gate 0.1. Store the target's Ollama, non-Ollama or unclassified classification in that same guard state. A probe failure on a known Ollama or unclassified custom target sends no POST. A classified non-Ollama custom target may proceed only after its read-only reachability probe succeeds. One client must not bypass backoff started by another.

### F. Scoring and verification

- **R21 [user-requested] Deterministic fixtures.** Provide focused tests that compute every scoring metric below from fixtures. Cover automatic, pinned, route-only, mismatched-route and resumed spawns, preference boosts, all scope fallback causes, classifier labels, limit cooldowns, null residency, shared backoff, seed validation and every badge state. Require no live provider or Ollama request.
- **R22 [user-requested] Metric evidence.** Record the applicable metric results in each delivery pull request. Report the complete baseline-versus-target table in the final task verification evidence.
- **R23 [project-rule] Electron and shared hosts.** Implement and verify the Electron host first. Keep provider CLI lanes, `platform-cli`, `cli-engine` and shared-host behavior working. Verify the renderer template when its template changes.
- **R24 [project-rule] Repository boundaries.** Import across Nx libraries only through public entry points. Use typed contracts and no `any`. Run only focused local checks; pull-request CI is the full gate.
- **R25 [project-rule] Compatibility.** Preserve explicit lane selection, the `force` limit override, valid route references, model overrides, resume behavior and lane outcome recording. Do not remove an existing capability.

## Acceptance criteria

1. **AC1 — Automatic and routed spawn (R1, R3, R4, R31, R32).** A no-kind fixture asserts the `implement` default. Other fixtures prove ranked selection with preferred-order boosts, zero decision-model calls, route-only lane resolution, mismatched-route pin behavior and resumed-spawn facts. Unknown routes fail before process start, and caller `routingSource` never overrides host facts.
2. **AC2 — Pin and settings (R2, R3, R4, R5, R25).** A codex and a Ptah CLI pin keep their selected lanes, record `pin`, name an eligible alternative and preserve model overrides. The antigravity result uses its effective saved Opus model.
3. **AC3 — Limit safety (R6, R7, R8, R25).** A CLI-only evidence fixture explains and fixes `limits unavailable`. Cooldown, full-window and measured grok fixtures exclude at-limit lanes from winners, alternatives and reminders. An unforced grok spawn is refused, `force: true` preserves the override and unknown evidence stays distinguishable.
4. **AC4 — Rule-based reminder (R9, R10, R11, R12, R26, R30).** Separate fixtures cover model-cold, low-confidence, unavailable scope and null engineering. The context request yields `FEATURE` and `Full`. Each reminder tags rule-based values, contains six compact roster entries and arrives on the next turn without blocking admission.
5. **AC5 — Refresh and validation (R13, R14).** A store `load` or matrix refresh RPC reloads a replaced user seed in the same process. Fixtures prove precedence, missing-file fallback and wholly invalid-file fallback with diagnostics. Invalid rows have no ranking effect.
6. **AC6 — Seed evidence (R15, R16, R17).** Every fixture value has complete public provenance and an exact installed-model alias evaluated at load. If evidence supports two installed families, at least two have fresh matching rows. Otherwise, all evidenced families have real cited rows and the gap is reported.
7. **AC7 — Decision guard (R18, R19, R20, R26, R27, R34).** Local and remote Ollama fixtures with short budgets send zero POST requests. Local and remote null-residency fixtures and unsafe local memory also block POST. Fake-clock fixtures prove one shared 5-minute backoff across scope, pre-flight and gate callers, plus its reset conditions.
8. **AC8 — Metrics (R21, R22).** Focused deterministic tests compute and pass every target in `## Scoring`, and the reported numbers come from those tests.
9. **AC9 — Project checks (R23, R24, R25).** Changed backend and renderer projects pass their focused checks. Electron behavior is verified first, and compatibility fixtures pass for existing spawn controls.
10. **AC10 — Remote model and badges (R18, R19, R28, R29).** A remote Ollama target shows cold and keeps the load guard. A non-Ollama custom target uses only read-only reachability probes and never shows cold. Keyless LAN HTTP works, while non-loopback HTTP with an API key is refused. Other selection kinds show their required states.
11. **AC11 — Calibration record (R33).** Route-spawn fixtures record session task type, depth, pre-flight proposal and proposal confidence next to routed facts, including explicit nulls. No ranking or threshold changes as a result.

## Scoring

| Metric | Baseline | Target | How measured |
| --- | --- | --- | --- |
| Successful spawns with complete routed facts | 0 of 105 | 100% | Count complete facts across automatic, pinned, route-only and resume fixtures. |
| Admitting-turn spawns with complete facts through R1 or R2 | 0 of 105 | 100% | Inspect spawn records before next-turn reminder delivery. |
| Eligible cold or unknown results that queue a reminder | 0 | 100% | Test model-cold, low-confidence, unavailable scope and null engineering separately. |
| Reminders with lane list and executor roster | 0 of 2 recent reminders | 100% | Parse required fields from queued reminder fixtures. |
| At-limit lane chosen or shown as runner-up | grok ranked second, total 71 | 0 | Inspect winners, alternatives, roster and reminders across fixtures. |
| Fresh seed rows matching an installed lane | 0 | At least 2 families when evidence supports 2; otherwise all evidenced families plus a reported gap | Compile cited data against the lane catalog at load. |
| Seed values with complete cited provenance | Existing row is stale and unmatched | 100%, with 0 inferred values | Assert schema and provenance for every emitted row. |
| Routing text added to a reminded turn | Cap 600 characters; no lane list or roster | At most 600 characters, complete and untruncated | Measure length and assert one shared route id and all short phase ids. |
| Decision-model requests for automatic spawn routing | Path absent | 0 | Spy on the decision caller in automatic-spawn fixtures. |
| POST requests while an Ollama model is not resident | 17 local requests in one day | 0 when request budget is shorter than 60,000 ms, local or remote | Mock residency and budgets; count POST calls and assert typed `model-cold`. |
| Full gate trace added to a turn | Gate result for 8 phases is about 25,000 tokens | 0 full traces; reminder only | Assert the reminder contains no gate trace or candidate inventory. |
| Route spawns with session classification and proposal record | No record exists | 100%, including explicit null proposal fields | Inspect calibration records next to routed facts. |

Baselines come from `context.md:15-22`, `context.md:41-86` and `decisions.md:34-43`.

## Risks

- A deterministic classifier can mislabel ambiguous text. Fixtures must cover precedence and the broader-depth fallback.
- Public benchmark coverage can lag installed model ids. Neutral scores are safer than unsupported aliases.
- A stale limit snapshot can misclassify a lane. Results must preserve lookup time and state.
- Route records can outlive their intended scope or be evicted. Unknown ids must fail without a spawn.
- The memory factor is a guard, not a prediction of every runtime allocation. Missing evidence must remain a refusal.
- Residency and reachability probes can fail independently. The badge must show unknown or unreachable rather than hide failure.

## Suggested delivery order

1. **PR 1 — shared contracts, then A+B and C+E:** land shared spawn, route-record, status RPC and fixture contracts first. Lane 1 then takes A+B in `vscode-lm-tools` and shared spawn types. Lane 2 takes C+E in `lane-routing`, `rpc-handlers` and `frontend/chat`. C starts against the B fixture contract until limit propagation lands.
2. **PR 2 — D in parallel:** seed data, validation, aliases and provenance stay disjoint and need web research. Two pull requests are sufficient because the shared-contract batch separates the core work and D touches disjoint files.
3. **F is cross-cutting:** include applicable metric tests in both PRs and consolidate the final score report in the later pull request.

## Decisions

- **Keep the 600-character reminder cap.** Options were keep it or raise it. One shared route id, short phase ids and lane labels keep the roster compact. Reversible if measured content cannot fit.
- **Skip cold Ollama loads that exceed the request budget.** Options were skip with `model-cold` or abort a POST during loading. Seventeen aborted loads show the repeated failure on local and remote daemons alike. Reversible with a separate safe loading design.
- **Back off Ollama load attempts for 5 minutes.** Options were immediate retry or a fixed interval. A positive residency probe ends the interval early. The interval is reversible through tests and configuration.
- **Use preferred order as a boost, never a pin.** The boosts are 12, 8, 4 and 2, as decided in D11. At-limit exclusion still wins. Reversible through ranking configuration.
- **Refuse an explicit at-limit pin unless forced.** Refusal protects provider limits, while `force` preserves the existing override for a wrong report. Reversible through the existing parameter.
- **Use neutral scores where public evidence is absent.** Options were neutral or inferred family scores. Reversible by adding cited rows.
- **Target two installed seed families only when evidence supports two.** Otherwise report the gap and keep unmatched lanes neutral. The threshold is reversible.
- **The benchmark seed does not fix the null pre-flight value.** The seed scores executors, while pre-flight classifies the message. D13 and `libs/backend/lane-routing/src/lib/pipeline/preflight-answer.ts:147-149` establish that R30 is the required fix. Reversible only by another deterministic classifier, not by seed data.

## Lane-introduced constraints

- The two-family seed target applies only when cited evidence supports two families; otherwise acceptance requires all evidenced rows and an explicit gap report.
- Explicit at-limit pins fail without substitution unless the caller uses the existing `force` override.
- The 5-minute Ollama backoff and its positive-residency reset are lane-proposed safety values.
- The local memory threshold uses 1.25 times the reported model size; missing size or memory evidence forbids loading.
- Mandatory reminder content must fit before truncation, using one shared route id and short labels.
- Limit lookup failures remain `unknown`; they must not become either confirmed room or at-limit.
- Metric tests must use fixtures rather than live providers or Ollama.
- A mismatched route and named lane produce a pin with new facts rather than silent use of the route lane.
- Reminder route records last until session end or a defined routing reset; unknown or evicted records fail before spawn.
- The shared guard and its target classification use normalized `(baseUrl, model)` state across all decision-model callers.
- For a classified non-Ollama custom endpoint, any HTTP response to `GET /v1/models` counts as reachable.
- The host-recorded routing `source` overrides a caller-supplied `routingSource`.

## Review resolution

- **Blocking 1 — resolved:** deterministic classifier, inputs, outputs, ported rules and fixtures in R9, R30 and AC4.
- **Blocking 2 — resolved:** Ollama guards apply locally and remotely in R18-R20, R26-R28, R34, AC7 and AC10.
- **Serious 1 — resolved:** unavailable, null engineering and low-confidence fixtures in R9, R21 and AC4.
- **Serious 2 — resolved:** shared effective state, CLI fallback and null-limits fixtures in R6 and AC3.
- **Serious 3 — resolved:** route-only, mismatch, lifetime and resume semantics in R3, R32 and AC1.
- **Serious 4 — resolved:** preferred-order boosts and host-source precedence in R31 and AC1.
- **Serious 5 — resolved:** memory formula, null residency, 60,000 ms budget and shared guard in R20, R26, R27, R34 and AC7.
- **Serious 6 — resolved:** seed location, precedence, fallback and refresh definition in R13 and AC5.
- **Serious 7 — resolved:** explicit next-turn behavior and admitting-turn metric in R12 and `## Scoring`.
- **Minor 1 — resolved:** `RouteSpawnFacts` citation corrected in R3.
- **Minor 2 — resolved:** existing limit refusal and `force` behavior preserved and cited in R8 and AC3.
- **Minor 3 — resolved:** one shared route id, short phase ids and lane labels in R10 and R12.
- **Minor 4 — resolved:** `ollama-cloud`, `structured` and `jev` badge states in R18 and AC10.
- **Minor 5 — resolved:** machine-independent shipped seed and load-time catalog matching in R17 and AC6.
- **Minor 6 — resolved:** full compiler citation in R14 and R15.
- **Minor 7 — resolved:** shared contracts first, A+B and C+E lanes, parallel D and cross-cutting F in `## Suggested delivery order` (R22, R23).
- **New defect 1 — resolved:** universal null-residency refusal, custom classification, shared classification state and remote fixture in R19, R26, R34 and AC7.
- **New defect 2 — resolved:** route-record task type and depth, latest pre-flight proposal and confidence, and no new spawn parameter in R33.
- **New defect 3 — resolved:** lane-proposed tags, explicit lane-introduced constraints and routing-reset definition in R19, R31, R32 and R34.
- **New defect 4 — resolved:** `implement` default and its fixture in R1 and AC1.
