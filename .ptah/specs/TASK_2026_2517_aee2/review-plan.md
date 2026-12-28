VERDICT: REVISE

Review of `.ptah/specs/TASK_2026_2517_aee2/implementation-plan.md` against `research-synthesis.md` (A1–A4, B1–B6, C1–C6, D1–D3), `decisions.md` (binding items 5–7), and the worktree codebase.

## Blocking

### B1. PR2 challenger cadence is silently skipped by non-low-risk runs and stalls diversification at n=3
- **Plan:** `implementation-plan.md:76-86` (B1–B6, Challenger R)
- **Code:** `libs/backend/lane-routing/src/lib/matrix/choice-evidence.ts:240-272`, `libs/backend/lane-routing/src/lib/ranking/score.ts:340-385,535-558`, `libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts:208-233,414-435`
- **Issue (verified by simulation on trace `a0837255`):**
  1. **Missed modulo triggers (`:79,81`):** `automatic` counts *all* completed automatic runs for a `taskKind` (`LaneOutcomeSummary` has no `lowRisk` field), while the challenger fires only when `lowRisk && (automatic + 1) % 10 === 0`. Any high-risk `implement` run at `automatic % 10 === 9` advances `automatic` to `10` and skips the challenger window entirely until `19` (where another high-risk run can skip it again).
  2. **`Full` depth exclusion + cold-bonus suppression (`:80`):** Excluding `Full` depth and suppressing the `+5` cold bonus on non-low-risk phases kills *all* exploration on Full-depth tasks (including `TASK_2026_2517_aee2` itself), even on read-only `docs`, `research`, and `tests`. On Full `tests`, Codex scores `50 + 8 = 58` while cold lanes score `50 + 0 = 50` (8 pts behind → pruned `below-band` 100% of the time).
  3. **`sampleCount < 3` cap strands lanes permanently (`:81`):** On `implement`, Codex scores `80 + 8 = 88` (or up to `95` with a single approved review). Under PR2: `unsloth` (`n=13`, score `58`) and `grok` (`n=13+16`, `42–46` → `58`) are never eligible (`n >= 3`); `llama code` (`n=2`, `50–55`) gets 1 probe and permanently exits; `antigravity` on `gemini-4-neon-high` (unseeded until PR3, `50–55`) gets 3 probes and permanently exits while still 30 pts behind. Even on Partial `tests` (`55` vs `58`) cold lanes enter the band, but on `implement` every non-`strong` lane hits a brick wall at `n=3`.
- **Required change:**
  1. Trigger challenges via a **due/since-last-challenge counter** (e.g. `runsSinceLastChallenge >= 9` or per-task automatic runs since last non-leader / challenger pick, derived from the ordered automatic history) rather than exact `(automatic + 1) % 10 === 0`, so high-risk runs defer rather than discard the due slot.
  2. Allow `docs`, `research`, and `tests` (with compatible shape and no review dependency) as low-risk regardless of `depth` (keep `Full` excluded for `implement`, `plan`, `architecture`, `review`, `design`, `completion`). Keep `+5` cold bonus on those phases.
  3. Decide explicitly how warm-but-undersampled or unreviewed lanes (`n >= 3` with 0 reviews or lower share, e.g. `unsloth`, `llama code` post-3rd run) remain reachable as challengers (e.g. cold lanes `< 3` first, then eligible healthy lanes with fewer automatic runs / zero reviews when no `< 3` lane exists), and test against the actual trace mix (`unsloth n=13`, `llama code n=2`, `antigravity n=0`, `Full` `tests`/`research`).

### B2. PR3 licensing gate deadlocks PR3 and PR4 with no fallback path
- **Plan:** `implementation-plan.md:37,127,147,300,324`
- **Code / Evidence:** `.ptah/specs/TASK_2026_2354_d7a8/research-seed-evidence.md:9-10,27-36`, `libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.ts:4-15`
- **Issue:** Line 37 states `NOASSERTION` does not establish redistribution permission and requires documented redistribution rights per board; line 127 nominates Terminal-Bench, SWE-bench Verified, and LiveCodeBench; line 147 makes *"Ship ≥3 independent cleared boards across ≥2 task kinds and ≥3 families"* a hard PR3 acceptance gate, and line 324 blocks PR4 on PR3. Yet `research-seed-evidence.md:27-36` already established that **all three named boards** (plus four others) declare no data license (`NOASSERTION` or `"All rights reserved"`), and the existing shipped `capability-seed.asset.ts` itself carries `licenseId: 'NOASSERTION'`. As written, PR3 cannot pass its own acceptance criteria unless ≥3 SPDX-data-licensed multi-family boards materialize.
- **Required change:** Separate (a) legal review of shipping small derived factual 0–100 priors with source attribution (subject to ToS/anti-scraping/database-rights checks rather than requiring an SPDX dataset license on web leaderboards) from (b) shipping raw redistributed benchmark tables. Define an explicit Gate 2 fallback so PR3's multi-source registry, lineage matching, refresh pipeline, and settings UI can ship (and unblock PR4) even if fewer than 3 SPDX-licensed boards exist (e.g. cleared factual-prior rules + user-importable templates).

### B3. PR3 `agentOrchestration.benchmarkSources` missing from `FILE_BASED_OBJECT_SETTINGS_KEYS`
- **Plan:** `implementation-plan.md:141,298` (Settings P)
- **Code:** `libs/backend/platform-core/src/file-settings-keys.ts:148-151,340`, `libs/backend/platform-core/src/file-settings-manager.ts:901,916`
- **Issue:** `agentOrchestration.benchmarkSources` stores a plain object (`{ version: 1, sources: [...] }`). In `file-settings-manager.ts:916`, `flattenObject` flattens every plain object whose key is **not** in `FILE_BASED_OBJECT_SETTINGS_KEYS` (`file-settings-keys.ts:340`) into dot-separated subkeys (`agentOrchestration.benchmarkSources.version`, etc.), corrupting reads/writes and breaking `file-settings-keys.spec.ts:414-418`. The plan only cites `file-settings-keys.ts:141–147,400–404` and omits `FILE_BASED_OBJECT_SETTINGS_KEYS`.
- **Required change:** Explicitly add `'agentOrchestration.benchmarkSources'` to `FILE_BASED_OBJECT_SETTINGS_KEYS` (`file-settings-keys.ts:340`) and add a round-trip persistence test in `file-settings-manager.spec.ts` verifying the object is kept whole across save/reload.

## Serious

### S1. PR1 blinds the operational lane-health circuit breaker for `infrastructure` failures
- **Plan:** `implementation-plan.md:58,275-280` (PR1 Failure feedback)
- **Code:** `libs/shared/src/lib/utils/lane-health.ts:40-46`, `libs/shared/src/lib/types/lane-facts.types.ts`
- **Issue:** Plan line 58 requires *"Keep actual connectivity failures visible for operational health."* However, `failureCause()` in `lane-health.ts:40-46` returns `'crash'` for `'crash'`, `'auth'` for `'auth'`, and **`undefined` for every other non-null `failureClass`**. Reclassifying `ECONNREFUSED` as `'infrastructure'` therefore causes `deriveLaneHealth` to skip it completely—a dead endpoint will stay `'healthy'` forever and keep being chosen by ranking and challengers. Neither `lane-health.ts` nor `lane-facts.types.ts` is in PR1's spec or write set.
- **Required change:** Add `S/utils/lane-health.ts` (and `S/types/lane-facts.types.ts` if adding `'infrastructure'` to `LaneHealthCause`, or map `'infrastructure'` to an existing health cause) plus `S/utils/lane-health.spec.ts` to PR1's spec and `Failure enum S` write/verify set, so repeated connectivity failures trip the health breaker while remaining excluded from quality rates.

### S2. PR3 decision-model payload budget trimming targets the wrong module (`model-refine.ts` omitted)
- **Plan:** `implementation-plan.md:139,302` (PR3 Model input R)
- **Code:** `libs/backend/lane-routing/src/lib/decision-model/decision-payload.ts:123-212`, `libs/backend/lane-routing/src/lib/pipeline/model-refine.ts:208,359`
- **Issue:** Plan line 139 instructs `decision-payload.ts` to *"Fit within the existing payload budget by dropping tags before options."* `decision-payload.ts` has no visibility into `maxRequestBytes` (`SYSTEM_ONE_MAX_REQUEST_BYTES`), `keepAlive`, `prompt`, or `schema` sizes; budget fitting lives exclusively in `fitLane()` in `pipeline/model-refine.ts:359`, which is absent from PR3's spec and `Model input R`'s write/verify set (`:302`).
- **Required change:** Add `pipeline/model-refine` (and `pipeline/model-refine.spec.ts`) to `Model input R`'s write/verify set and specify that `fitLane()` retries with tags/uncertainty stripped before shrinking option width (avoiding false `payload-fit` lane prunes).

### S3. PR4 gate-pin validation is bypassed by Code Mode and has a batch dependency break
- **Plan:** `implementation-plan.md:171,315,317-318` (PR4 Policy/Context/Tool inputs/Dispatch)
- **Code:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tool-handlers.ts:99-128`, `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts:324-328`
- **Issue:**
  1. **Bypass:** Validating `ptah_route_decide` gate pins only in `M/route-tool-handlers.ts` covers HTTP and stdio tool calls, but `execute_code` (Code Mode) invokes `RouteNamespace.decide()` directly (`route-namespace.builder.ts:324`), bypassing `handleRouteToolCall` and allowing unreasoned gate pins to be stored as host-verified routes.
  2. **Batch dependency mismatch (`:317-318`):** `Tool inputs M` (`route-tool-handlers.ts`) depends only on `Policy R`, yet must pass private validated-pin host context to `RouteNamespace.decide` (owned by `Dispatch M`, which depends on `Tool inputs M`) and `RouteDecideService.decide` (owned by `Context R`). `Tool inputs M` cannot type-check (`T`) against a context field neither `Context R` nor `Dispatch M` has added yet.
- **Required change:** Enforce MCP/Code-Mode gate-pin policy and private-context marking at the shared `route-namespace.builder.ts` (`decide`) boundary (or keep `route-tool-handlers.ts` + `route-namespace.builder.ts` in the same `Dispatch M` component depending on `Context R` and `Policy R`).

### S4. PR4 A2 updates `.claude/skills/` only and omits the shipped `plugins/ptah-core/skills/`
- **Plan:** `implementation-plan.md:172,320` (PR4 A2, Guidance M)
- **Code:** `plugins/ptah-core/skills/agent-lanes/SKILL.md:58`, `plugins/ptah-core/skills/orchestration/references/lane-assignment.md:28,179`, `plugins/ptah-core/skills/orchestration/SKILL.md:37-44`, `libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts:323-346`
- **Issue:** The plan only updates `W/.claude/skills/agent-lanes/SKILL.md` and `W/.claude/skills/orchestration/references/lane-assignment.md`. The shipped plugin skills live under `plugins/ptah-core/skills/` (which `vendor-roster-drift.spec.ts:337` scans and installs carry); both still contain `"may call ptah_route_decide"` and `"Not pinned → choose a live row"`. `orchestration/SKILL.md:37-44` (cited in `research-r3-adoption.md:85-88`) is also omitted.
- **Required change:** Add `plugins/ptah-core/skills/agent-lanes/SKILL.md`, `plugins/ptah-core/skills/orchestration/references/lane-assignment.md`, and `plugins/ptah-core/skills/orchestration/SKILL.md` (alongside their `.claude/skills/` counterparts if kept in sync) to PR4 A2 and `Guidance M`'s write set.

## Moderate

### M1. PR1 `outcome-figures.ts` lane-level branch leaks exit-0 `infrastructure` failures
- **Plan:** `implementation-plan.md:58`
- **Code:** `libs/backend/lane-routing/src/lib/matrix/outcome-figures.ts:57-61`
- **Issue:** Line 59 checks `((byModelEffort || verdict === 'failed') && isExcludedFromRates(summary.failureClass))`. When `!byModelEffort` (lane-level figures) and an `ECONNREFUSED` exit-0 run has `verdict: 'no-deliverable'` and `failureClass: 'infrastructure'`, `(byModelEffort || verdict === 'failed')` is `false`, so the run is still counted as `failed` in decision-model `pastOutcomes`. Plan line 58 only says *"Check ... outcome-figures.ts:55–64"*.
- **Required change:** Explicitly require excluding `isExcludedFromRates(summary.failureClass)` for `no-deliverable` in both `byModelEffort` and lane-level branches of `outcome-figures.ts:59`, with a unit test in `outcome-figures.spec.ts`.

### M2. PR4 `gate01-plan.ts` kind table and stdio transport spec omitted
- **Plan:** `implementation-plan.md:173,181,316,318`
- **Code:** `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.ts:7,14-21`, `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.spec.ts`
- **Issue:** `gate01-plan.ts:7` derives `PhaseKind` from `REMINDER_PHASES` and `:14-21` maps `architect` and `design` to `'plan'` (plan only cites `:93–121`). Separately, PR4 Acceptance (`:181`) requires testing both transports, yet `Dispatch M` Verify (`:318`) runs `protocol-dispatcher.spec.ts` and `agent-spawn-limits.transport.spec.ts` without `../mcp-stdio/agent-tool.dispatcher.spec.ts`.
- **Required change:** Cite `gate01-plan.ts:7,14-21` for `PHASE_KINDS` (`architecture`, `design`, `batch`, `document-review`, `visual-review`) and add `../mcp-stdio/agent-tool.dispatcher.spec.ts` to `Dispatch M` Verify.

## Minor

### m1. PR4 core prompt sentence breaks `vendor-roster-drift.spec.ts:126`
- **Plan:** `implementation-plan.md:172`
- **Code:** `libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts:126-127`
- **Issue:** Plan preserves lowercase `"never rank the results"` (`:127`) but writes `"Call ptah_agent_list"` (capital `Call`, no backticks), breaking `:126` (`expect(PTAH_CORE_SYSTEM_PROMPT).toContain('call \`ptah_agent_list\`')`).
- **Required change:** Keep lowercase ``call `ptah_agent_list` `` in `ptah-core-prompt.ts:80`.

### m2. PR1 APM exit-zero limit filter citation incomplete
- **Plan:** `implementation-plan.md:56`
- **Code:** `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:241-242`
- **Issue:** Plan cites `:3623,4353–4390,4486,4588–4653,4902` for exit-0 Grok limit handling, omitting `STRUCTURED_EXIT_ZERO_LIMIT_ERROR` (`:241-242`), which currently gates `structuredLimitTexts` at `:4355`.
- **Required change:** Include `:241-242` in the PR1 APM specification so exit-0 Grok weekly wording passes the structured filter without broadening prose matching.

## Checklist Summary
- **Coverage (A1–D3):** D1–D3/C5 covered except S1/M1; B1–B6 incomplete on real diversification (B1); C1–C4/C6 blocked by B2/B3/S2; A1–A4 covered except S3/S4/M2/m1.
- **Binding decisions (5–7):** Honored (`enforce` default with `pinReason` for agent/user pins, Ptah source first + local JSON import recommendation and trade-offs flagged for Gate 2, 4 cumulative PRs in order).
- **Ownership & verification:** Write sets are file-disjoint within every PR; focused Jest/tsc/eslint commands comply with lane rules; fix PR4 `Tool inputs M` / `Dispatch M` dependency (S3) and add missing files (B3, S1, S2, S4, M2).
- **Over-engineering / omissions:** `ptahCliId` instance identity, `capability-seed.json` override, review independence, and SQLite `failure_class` back-compat are sound.
