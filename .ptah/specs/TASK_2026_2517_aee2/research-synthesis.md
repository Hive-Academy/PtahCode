# Root-cause synthesis — why routing concentrates on Codex

Sources: research-r1-scoring.md (codex), research-r2-seed.md (antigravity),
research-r3-adoption.md (Claude subagent). Spot-checked by the coordinator: `score.ts:317`,
`seed-catalog-match.ts:67-71`, no `~/.ptah/routing/capability-seed.json` override.

## The loop

1. Agents pin `cli:'codex'` (595 pins vs 2 routed of 1085 runs). Pins are free under `advise`.
2. Each Codex run that writes a file raises its local delivery cell toward ~96.
3. The 5-point closeness band blocks rotation, the decision model and alternates for every
   challenger. Cold lanes never get runs, so they never climb.
4. Non-Codex failures that are not capability failures (grok weekly limit, ptah-cli
   ECONNREFUSED) are recorded as `crash` / `bad-output` and lower those lanes further.
5. The benchmark "base knowledge" is too thin to counter this: 11 rows, one benchmark,
   `implement` only, exact model IDs that no longer match.

## Root causes, grouped

### A. Adoption — the router is optional (R3)

| # | Cause | Evidence |
| --- | --- | --- |
| A1 | Pins are free: policy `advise` never refuses or redirects a pin. | `spawn-route-resolver.ts:255-342`, `file-settings-keys.ts:400`; 595 pins / 2 routed |
| A2 | The always-loaded prompt says "call `ptah_agent_list`; never rank the results" and never names the router. Skills say "may". | `ptah-core-prompt.ts:80`, `agent-lanes/SKILL.md:57-63` |
| A3 | Hook roster is a fixed p1..p6 template, not the real phases; stale `routeId` throws. | `route-spawn.types.ts:44-51`, `spawn-route-resolver.ts:203-205` |
| A4 | Unpinned auto-rank uses weak inputs (FEATURE/Partial defaults, one phase). | `route-decide.service.ts:333-334` |

### B. Scoring — the incumbent wins forever (R1, R2)

| # | Cause | Evidence |
| --- | --- | --- |
| B1 | Local cell measures delivery (file written), seldom review quality; reliable lanes saturate. | `local-derivation.ts:180-249`, `blend.ts` |
| B2 | In blended mode the local cell replaces the prior with no cap; `learned` is always 0. | `score.ts:281-292,535-550` |
| B3 | One 5-point band gates rotation, decision model and alternates; no challenger slot. | `routing-constants.ts:73-77`, `phase-plan.ts:410-537` |
| B4 | Cold-lane exploration is +5 for n<3, cancelled by −5 for unknown limit; periodic exploration only varies models inside the leading lane. | `routing-constants.ts:26-53`, `score.ts:340-385` |
| B5 | Seeded alternates with prior-only evidence are skipped once the lane has evidence. | `score.ts:317` |
| B6 | Family-bucket shadowing: a `family/*` local cell anchored at 50 replaces a model's 80 seed. | `score.ts:284,406-422`, `local-derivation.ts:300-312` |

### C. Base knowledge — benchmark priors barely exist (R2)

| # | Cause | Evidence |
| --- | --- | --- |
| C1 | 11 hand-written rows, one source (terminal-bench 4.1, 2026-11-29), `implement` only, codex + one antigravity row. ~3.7% of family×task slots. | `capability-seed.asset.ts` |
| C2 | Exact-ID matching, no lineage/series fallback: `gpt-6.3-astra`, `gemini-4-neon-high` get neutral 50. | `capability-matrix.store.ts:525-587` |
| C3 | No refresh pipeline; GPT-5.6 rows go stale 2026-12-23. | R2 §2 |
| C4 | No strength taxonomy (frontend/backend, review, reasoning, speed, cost); decision model sees only a scalar score. | `matrix.types.ts`, `decision-payload.ts:37-46` |
| C5 | Antigravity effort-suffixed IDs report efforts `[]`, so its seed row never matches. | `seed-catalog-match.ts:67-71`, `antigravity-cli.adapter.ts:479-485` |
| C6 | Seed effort is `max` only and is smeared on all efforts. | `capability-seed.asset.ts` |

### D. Failure feedback — infra failures punish lanes (R3)

| # | Cause | Evidence |
| --- | --- | --- |
| D1 | "Grok is rate limited: Weekly usage limit reached" matches no limit regex → `crash`; 16/16 grok failures are `crash`, `limit_window_kind` NULL on all rows. | `lane-limit-classifier.ts:77-90` |
| D2 | No infrastructure failure class; ECONNREFUSED with exit 0 → `bad-output`, counted as capability. | `lane-failure-class.ts:22-36`, `local-derivation.ts:46-57` |
| D3 | `classifyLaneLimit` runs only on failed exits. | `agent-process-manager.service.ts:4582-4614` |

### E. Operational

- E1 The installed build predates commit `2dc92a6fc0` (2026-12-16): the trace still prints
  `codex/gpt-5.6-sol/max`.
