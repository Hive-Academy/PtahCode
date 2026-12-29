# Electron PR review lane distribution · PR #1925

**Verdict** — Electron sends configured Ptah CLI profiles to the system executable launcher. Failed starts spend the review budget and the next lens can select the same broken profile. The resulting seventh admission can be refused on a healthy Codex lane. The panel conflates that refusal with provider exhaustion.

This is a source trace against the supplied observations. The exact stage rows for #1925 were unavailable. The launch defect and cause mapping are conclusive. The following sequence is a prediction to verify against those rows.

Paths below use `core/` for `libs/backend/review-core/src/lib/`, `contracts/` for `libs/backend/review-contracts/src/lib/`, `runtime/` for `libs/backend/cli-agent-runtime/src/lib/`, `electron/` for `apps/ptah-electron/src/` and `detail/` for `libs/frontend/review-runs-ui/src/lib/components/detail/`.

## What most likely happened

“Earlier lens try (security-privacy)” **proves a later try exists**. The query labels only the highest ordinal per lens as current. The panel groups causes across all stages, deduplicates lane names, and counts only current lenses in “1 of 4”. Two failures on the same profile can appear under one cause. See `core/persistence/review-query.repository.ts:74-98`, `detail/review-stage-visuals.ts:44` and `detail/review-cause-presentation.ts:31-68,78-82`.

With the given order, no pins, stable listed models, Codex confirmed, Antigravity unknown and the Ollama profile selectable, the code predicts this sequence.

| Admission | Stage and ordinal | Lane | Expected result |
|---|---|---|---|
| 1 | Triage | Codex | First eligible entry |
| 2 | correctness-lifecycle 0 | Codex | First lens starts with no used families |
| 3 | contracts-callers 0 | Antigravity | Unused family, unknown quota allowed |
| 4 | security-privacy 0 | llama code | System detection rejects before launch |
| 5 | security-privacy 1 | Codex | Both remaining families used, pool order wins. Assume success |
| 6 | host-di-config 0 | llama code | Still the only unused family, same failure |
| 7 | host-di-config 1 | Codex | Selected, then refused with `budget` before spawn |

The first failed try disappears from the family history used for the next lens. Only the final result is pushed. A missing executable never enters the shared usage/auth cooldown. This explains how security-privacy could recover while host-di-config lost coverage. A verifier with candidates would also face the exhausted budget.

**Confirmation** — Inspect the attempt's `review_stages` rows by stage and ordinal, including outcome and `error_summary`, alongside the saved lane and runs for each ordinal. Expect successful security-privacy 1, failed host-di-config 0, and host-di-config 1 with Codex, `budget` and no run. The lens RPC keeps the sanitized error. Other stage errors are masked (`core/stages/lens-stage.runner.ts:93-111`, `core/persistence/review-query.repository.ts:84-98`). A Codex refusal on security-privacy 1 alone would be request 5 in this trace, so budget would need earlier extra admissions. Check for `review-capacity` or `operator-reserve` and prior retries before assigning a cause. The grouped panel cannot identify the failed lens by itself.

## Assignment and retry evidence

- The orchestrator creates one attempt, awaits triage, then lenses, then verification. Coverage uses final lens results. Triage calls the lane runner once and verification makes one batch call only with candidates. Neither has a lens-style failover loop. Thrown transient errors have a separate stage retry path (`core/review-orchestrator.service.ts:306-310,351-375`, `core/stages/triage-stage.runner.ts:27`, `core/stages/verification-stage.runner.ts:93-128`, `core/review-stage-retry.ts:22-65`, `core/lanes/review-lane.runner.ts:231-241`).
- Settings and catalogs are cached per attempt. Each choice rereads the list, applies cooldowns and accounts for available later pins. An unavailable model resolution removes that lane for this choice and repeats selection. Pins normally win. An explicit pool stays closed. Triage takes pool order, lenses prefer unused families then pool order, verifier prefers the fewest authored merged findings. This is a set of families, so two usable families A/B yield A,B,A,A. A configured profile uses its provider family (`core/lanes/review-lane-attempt.ts:76-90,98-150`, `core/lanes/review-lane-selection.ts:83-98,109-166`, `libs/shared/src/lib/utils/lane-family.ts:32-41`). The phase author coverage helper in `libs/backend/lane-routing/src/lib/pipeline/review-coverage.ts:1-9,25-39` handles a different pipeline.
- Lenses run serially in fixed order. Completed checkpoints and final partials are reused. Ordinal 0 can get **one** fresh selection at ordinal 1 for lane/status failure, no choice, deadline, timeout or missing output, given a lane record, no abort and at least 480 seconds left. The record can contain a null lane ID, allowing a list refresh. Failover excludes the failed ID and deprioritizes its family. No second choice preserves the earlier failure. Budget, capacity and reserve refusals do not retry. Only the final result contributes family history (`core/stages/lens-stage.runner.ts:17-41,48-79,93-96`, `core/lanes/review-lane.runner.ts:78,155-179`). Parallelizing would also conflict with the shared output file (`electron/services/review/review-lane-files.ts:35-57`).
- Only `status-failed: usage-limit` and `status-failed: auth` set shared cooldowns, with a one-hour fallback and eight-day ceiling (`core/lanes/review-lane-selection.ts:25-36`, `core/lanes/review-lane-selection.service.ts:9-29`, `core/lanes/review-lane.runner.ts:196-201`).

## Why Codex appears under no-room

Provider lookup classifies applicable windows and owner evidence. Active exhaustion gives at-limit. A weekly percentage alone cannot establish all windows. Electron maps near-limit and unknown to unknown, permits either, checks the model and rechecks before launch. Unknown yields the skipped-check note. A last-minute at-limit exception classifies as usage-limit (`runtime/cli-agents/limits/lane-limit-lookup.service.ts:371-390`, `libs/shared/src/lib/utils/plan-limits/lane-state.ts:387-445`, `electron/services/review/review-lane-gateway.ts:144-154,178-202,218-223`, `core/lanes/review-lane.runner.ts:229-241`).

The runner stores the choice **before** admission. No eligible choice produces `no-confirmed-room` with null lane. A named Codex row with `no-room` points to a subsequent admission refusal. The classifier collapses all four reasons below and the UI asserts every lane hit a limit (`core/lanes/review-lane.runner.ts:165-179`, `core/lanes/review-stop-cause.ts:10-29`, `detail/review-cause-presentation.ts:10`).

| Raw reason | Actual gate |
|---|---|
| no-confirmed-room | No selectable candidate, including missing, blocked or unavailable models |
| budget | Count for PR key plus attempt ID already reached cap |
| operator-reserve | Review capacity is zero |
| review-capacity | Active review leases across workers already fill capacity |

Capacity is `min(3, max(0, maxConcurrentAgents - 1))`. Admission is immediate, shared across PRs, with no per-Codex counter. Other PRs can occupy slots. This PR's earlier lenses release theirs in finally. Separately the manager checks running plus spawning against the global maximum, throwing a spawn error. See `core/../di/registration.ts:65-66`, `core/review-orchestrator.service.ts:258-276`, `core/lanes/review-lane-admission.service.ts:21-45`, `core/lanes/review-lane.runner.ts:242-251`, `runtime/cli-agents/agent-process-manager.service.ts:781-795`.

The cap defaults to six and ranges from one to six (`contracts/review-config.schema.ts:110`). It counts successful lease acquisitions in memory, including failures before files or spawn. Release decrements active only. Rejected admissions cost nothing. Triage + four lenses + one verifier already uses six. Even one extra charged retry can displace verification.

## Why the configured profile fails

`electron/services/review/review-lane-gateway.ts:79,88,110-126,215-246` lists enabled keyed agents, matches `ptah-cli:<id>`, and passes **both** `cli: 'ptah-cli'` and the raw `ptahCliId` plus model to `manager.spawn`. The registry interface only lists. Electron already resolves the SDK registry (`electron/di/phase-2-libraries.ts:659-675`). The manager follows `spawn → executeSpawn → doSpawn`, detects the literal CLI and throws the exact installation error before adapter selection (`runtime/cli-agents/agent-process-manager.service.ts:781-784,837-853,911-946`). Removing the CLI field would select the preferred executable.

By contrast, under `libs/backend/vscode-lm-tools/src/lib/code-execution/`, `mcp-core/protocol-dispatcher.ts:1482-1513,1549-1552` dispatches through the agent namespace. `namespace-builders/agent-namespace.builder.ts:683-720,739-766,787-828` branches on profile ID, prepares the SDK launch, uses one agent ID, calls registry.spawnAgent, registers the handle via spawnFromSdkHandle and calls setAgentId. The registry supports a per-spawn model override (`runtime/ptah-cli/ptah-cli-registry.ts:760-815`).

## Minimal patch and regression tests

1. Branch in Electron `ReviewLaneGateway.spawn` after common checks. Widen `ReviewPtahCliRegistry` or inject a narrow runtime helper using the existing SDK sequence. Preserve manager admission, policy, tool gate, model, working directory, review task kind, deliverable, cancellation, cleanup and usage. Fail closed on registry refusal and release failed tickets. Leave system spawns unchanged. Preserve `attachMcp: false` explicitly through registry options and assembly, since MCP credentials and servers can otherwise be built even with `expectsMcp: false` (`runtime/ptah-cli/ptah-cli-registry.ts:922-939`, `runtime/ptah-cli/helpers/ptah-cli-spawn-options.service.ts:231-243,322-350`). Forward optional usageWorkspaceRoot into trackSdkHandle as the normal path does (`runtime/cli-agents/agent-process-manager.service.ts:1757,1943-1952,1990`).
2. In `ReviewLaneAdmissionService.acquire` reserve atomically, then settle once in `ReviewLaneRunner.run`. Return budget for proven non-starts including preparation failure and typed `spawned:false`. Charge started failures and ambiguous starts. Keep concurrency release independent and idempotent. The gateway already distinguishes starts (`electron/services/review/review-lane-gateway.ts:205-209,244-248`, `core/lanes/review-lane.runner.ts:84-91`). Never bypass a genuine global refusal by switching providers.
3. In `ReviewLaneAttempt.choose` exclude a deterministically unavailable profile for this attempt after a typed refusal. Keep temporary failures local to the lens. Preserve fresh checks, pins, pool boundaries, usable unknowns and existing bounded failover. In `selectReviewLane.rank` use least-used family then least-used lane within equal diversity priority, with pool order breaking ties. Pass counts from completed/reused lens results. This gives A,B,A,B when only two lanes remain. Avoid expanding retry ordinals for this fix given checkpoint semantics and the 16-row history limit (`contracts/review-run.schema.ts:132`).
4. Correct the existing cause text without adding UI. Distinguish budget, reserve and capacity in `classifyReviewStageStop`, `contracts/review-run.schema.ts:60-62` and the existing cause map. Use neutral wording for no selectable lane and legacy no-room rows.
5. Replace the mock expectation in `electron/services/review/review-lane-gateway.spec.ts:47-51` that enshrines generic spawn. Assert registry ID/model, handle registration, no MCP, ledger root, refusal cleanup and unchanged system routing. Extend `core/lanes/review-lane-admission.service.spec.ts:6-33` and `review-lane.runner.spec.ts` for non-start refunds, started failures, exact cap and cross-PR contention. In `core/stages/lens-stage.runner.spec.ts:124-166,217-256,323-336` reproduce the table with real admission and triage/verifier calls, then assert four completed lenses, no repeat of the broken profile, verifier admitted, balanced two-lane fallback, unknown usable and at-limit skipped. Keep abort, resume and no-third-try assertions. Adjust `core/lanes/review-stop-cause.spec.ts:14-15` and cause presentation tests for separate reasons and history counting.

Source inspection only. No source edits or tests run.
