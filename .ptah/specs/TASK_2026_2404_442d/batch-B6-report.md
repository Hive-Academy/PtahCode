# Batch B6 report - MCP surface (Component 6)

`MCP/` = `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`,
`NS/` = `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/`.
Nothing is committed. Base: HEAD `c522f50b00`.

## Files changed

- CREATED `MCP/route-result-compaction.ts`: `compactRouteWire(result: RouteDecideWire, deadlineAtMs, now)`
  and `returnedWhole(text)` (moved from the handler). Mode is read from `result.detail`.
  - Trace mode (R1.4): today's ladder retargeted to `phases[i].trace` (shortlist, drop candidates
    largest-first in batched checks, shorten explanations to 96 chars, counts-only), then rung (a):
    drop every `card.trace` and the trace top-level fields (`overallSource`, `overallConfidence`,
    `excluded`, `reasons`, `traceOmitted`, `usage.costUsd`) and set top-level `traceOmitted` =
    number of phases whose trace was dropped (R1.2); then (c) `null`. No brief field is cut.
  - Brief mode (R1.6): rung (b): from the last card backwards, drop `fallbacks` then `warnings`
    (set to `[]`, appended to `card.truncated`), checking after each cut; then (c) `null`.
  - Deadline guard: trace mode jumps to rung (a) whenever the deadline has passed; brief mode has
    no step before (b) and ignores the deadline. A full result that fits is always returned whole.
  - Pre-flight: whole or `null`, unchanged.
- MODIFIED `MCP/route-tool-handlers.ts`: parse + call + error only. Projects pre-flight with
  `toPreflightWire` (R18.1, decoded proposals, no option label) and passes the wire result to
  `compactRouteWire`. The old ladder and its helpers are removed from this file.
- MODIFIED `MCP/route-tools.ts`: description documents the Decision Brief (card `do` to copy plus
  the phase prompt, `why`, `confidence`, `fallbacks`, `warnings`, `reviews`, `report`; route-level
  `unavailable`, `lanes`, `learn`, `expiresAt`, `refreshIf`) and `detail "trace"`; tier/modelTier
  prose removed; budget and F9 sentences kept. 996 chars (sweep budget 1000).
- MODIFIED `MCP/tool-description.builder.ts`: spawn `route` description = "Route identity: copy
  `do.args.route` from a ptah_route_decide card."
- MODIFIED `NS/route-namespace.builder.ts`:
  - `RouteNamespace.decide` returns `RouteDecideOutput` (fixes the B5 TS2322 at `:206`). The
    namespace keeps the internal shape; only the MCP tool boundary projects to wire.
  - New exported `laneLimitWindow(entry)` (R9.2, A6): of the lane's applicable classified windows
    (`entry.state.windows`, the set `ptah_agent_list` renders), the one with the highest used
    percent (`usedPercent` from shared, clamped at 0); a window with only a reset time is used when
    none has a percent; absent when no window reports either. `limitEvidence` sets `window` on
    `RouteLimitEvidence`.
- CREATED `MCP/route-brief.contract.spec.ts` (R2.1, R2.2, R11.3).
- MODIFIED specs: `MCP/route-tool-handlers.spec.ts`, `MCP/route-tool-handlers.compaction.spec.ts`
  (rewritten for briefs), `MCP/spawn-route-resolver.spec.ts` (R2.3 block appended only),
  `NS/route-namespace.builder.spec.ts` (2 window cases), and outside the listed write set (see
  Deviations) `MCP/route-tools.spec.ts` and `MCP/__snapshots__/effective-tool-list.spec.ts.snap`.

## Acceptance -> specs

| Req | Spec |
|---|---|
| R1.3 (MCP) | `route-tool-handlers.spec.ts` "rejects an invalid detail naming the allowed values and stage (R1.3)" (pre-flight + `detail:'brief'`, gate + `detail:'full'`; service not called); "passes detail trace through to the service" |
| R1.4 | `route-tool-handlers.compaction.spec.ts` "trace mode ladder" block (5 row cases on `card.trace`), "drops every trace field, keeps every brief field and sets traceOmitted (rung a, R1.2)", "returns the over-budget error when the brief alone exceeds the budget, never a cut brief" (`compactRouteWire` -> `null`), deadline block (2/3 serialization attempts; expired trace result keeps `fallbacks`/`warnings`, no `truncated`) |
| R1.6 | compaction spec "brief mode size bounds": 40 phases / 32-char ids / 2 fallbacks fits untruncated (> 40,000 chars); 75 phases fits with `truncated` only on a trailing run of cards, `do`/`why`/`confidence`/`reviews`/`report` unchanged, `fallbacks` cut first; 100 phases / 64-char ids -> over-budget error; brief mode ignores the deadline |
| R2.1 / R2.2 safeParse | `route-brief.contract.spec.ts`: every lane card and lane fallback of `referenceRouteBrief()` passes `AgentSpawnArgsSchema` with `task`; synthetic child-session card passes `SessionStartArgsSchema` with `task`+`branch`; non-lane `do` carries no `route` |
| R2.3 | `spawn-route-resolver.spec.ts` "Decision Brief do.args on the spawn path (R2.3)": card `do.args` + task resolves via the route with the card `source` under off/advise/enforce, no ranking call; a lane fallback on the same route resolves as `source:'pin'`, `pinOverride`, no `policy-unjustified-pin` under advise/enforce |
| R9.2 | `route-namespace.builder.spec.ts` "reports the applicable window with the highest used percent as the lane window (R9.2)" (amount-kind 91% beats 40%), "never estimates a window" |
| R11.3 | `route-brief.contract.spec.ts` "feeds every chosen card report to ptah_outcome_report" |
| R20.2 | `route-tool-handlers.spec.ts` "documents detail once in the flattened input schema and the description (R20.2)"; `route-tools.spec.ts` key list includes `detail` once; description assertions |
| R18.1 (wire) | `route-tool-handlers.spec.ts` "returns pre-flight with decoded proposals and never the option label" |

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Rung (b) cuts per card (fallbacks then warnings of the last card, then the previous card) | all fallbacks first, then warnings | R1.6b "drop fallbacks and then warnings from the last card backwards"; plan Component 6 wording; tests pass both bounds | yes |
| Compaction reads the mode from `result.detail` | infer from presence of trace fields (plan text) | `detail` is a required brief field (`DecisionBriefSchema`); a trace call whose rows carry no trace still must not reach rung (b) | yes |
| Rung (a) always sets top-level `traceOmitted` (count of phases whose trace was dropped, may be 0) and also drops `usage.costUsd` | only when > 0 | R1.2: any absent trace field must carry the marker; schema marks `costUsd` trace-only | yes |
| `RouteNamespace.decide` keeps `RouteDecideOutput` (internal), projection only at the MCP tool | project inside the namespace | coordinator instruction; host routing coordinator (rpc-handlers) calls the service directly and keeps reading `modelProposal.option` | yes |
| Lane window from `entry.state.windows` (applicable, classified) | raw `snapshot.windows` | A6: `ptah_agent_list` (`formatLimitColumnBase`) renders from `limit.state.windows`; raw snapshot includes other model scopes | yes |
| `RouteLimitWindow` type derived locally as `NonNullable<RouteLimitEvidence['window']>` | export it from the lane-routing barrel | lane-routing source is off limits for B6; the derived type is identical | yes |

## Deviations

1. `MCP/route-tools.spec.ts` (not listed in the write set) asserted the old schema keys (no
   `detail`) and the removed tier prose. Updated: `detail` in the key list; the description test
   now checks the brief terms and the absence of `modelTier`. Direct consequence of the planned
   `route-tools.ts` change.
2. `MCP/__snapshots__/effective-tool-list.spec.ts.snap`: 3 snapshots updated with `-u` on that
   spec only; the diff is exactly the `ptah_route_decide` and `ptah_agent_spawn` schema hashes
   (6 lines), caused by the B1 `detail` input and the B6 description changes.
3. The description had to stay within the 1000-char per-tool budget
   (`mcp-contract.sweep.spec.ts`), so the shape enum list was dropped from the prose (the schema
   still carries it) and `route: { routeId, phaseId }` stays in the text (asserted by
   `agent-spawn-args.schema.spec.ts`).
4. The old GateResult/roster-based 100-phase compaction and token-dense cases in
   `route-tool-handlers.spec.ts` were replaced by brief-based cases (compaction cases moved to the
   compaction spec; token-dense cases now use a brief with nothing rung (b) can cut). The real
   `RouteDecideService` ten-rule case now calls with `detail:'trace'` and parses with
   `DecisionBriefSchema`.
5. rpc-handlers needed no change: its typecheck failure was only the `route-namespace.builder.ts`
   import-graph error and passes now.

## Verification

- `npm run verify -- --related -p @ptah-extension/vscode-lm-tools,@ptah-extension/shared`, once.
  Log `.ptah/tmp/brief-b6-related.log`, Jest output copied to
  `.ptah/tmp/brief-b6-related-jest.log` (ANSI-stripped `.txt`). Result: exit 1, shared passed;
  vscode-lm-tools "Test Suites: 5 failed, 43 passed, 48 total; Tests: 8 failed, 28 skipped,
  2202 passed, 2238 total". The 8 failures: `code-namespace.nav.spec.ts` symlink EPERM (known
  environmental), and 7 caused by B6 text/schema changes (sweep description budget,
  `agent-spawn-args.schema.spec.ts` route substring, 3 tool-list snapshots, 2 `route-tools.spec.ts`
  cases). All 7 fixed afterwards (Deviations 1-3) and re-run focused under the lock:
  - `effective-tool-list.spec.ts -u`: "Tests: 11 passed; Snapshots: 3 updated, 1 passed".
  - `route-tools.spec.ts`, `agent-spawn-args.schema.spec.ts`, `mcp-contract.sweep.spec.ts`,
    `route-tool-handlers.spec.ts`: "Test Suites: 4 passed; Tests: 205 passed, 205 total".
  - Earlier focused run of the five B6 specs (handlers, compaction, contract, namespace builder,
    spawn resolver): "Test Suites: 5 passed; Tests: 102 passed, 102 total" (log `.ptah/tmp/b6-jest.log`).
  - `mcp-response-formatter.spec.ts` did not OOM in this run.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/vscode-lm-tools,@ptah-extension/shared,@ptah-extension/rpc-handlers,ptah-electron`,
  once (after all edits). Log `.ptah/tmp/brief-b6-lint.log`. Result: "8 tasks: 7 succeeded,
  1 failed"; the failure is `ptah-electron:typecheck` "JavaScript heap out of memory". Re-run
  `NODE_OPTIONS=--max-old-space-size=4096 node scripts/verify.mjs --exec --task b6-electron-tc -- npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`:
  exit 0, 0 errors (log `.ptah/tmp/brief-b6-electron-tc.log`). vscode-lm-tools and rpc-handlers
  typecheck pass (B5 Deviation 1 closed).
- `npx eslint` on the 10 changed source/spec files: 0 errors, 1 pre-existing `max-lines` warning
  (`tool-description.builder.ts`, 2052 lines). Log `.ptah/tmp/b6-eslint.log`.

## Out-of-scope observations

- Working tree also holds B7's edits (`.claude/skills/**`, `plugins/**`, `apps/ptah-docs/**`,
  `batch-B7-report.md`); B6 did not touch them.
- `ptah.route.decide` in Code Mode (`execute_code`) still returns the internal `RouteDecideOutput`
  (pre-flight with the option label). Only the MCP tool projects to wire. If Code Mode is meant to
  follow R18.1 too, the projection belongs in the namespace (a B8 or follow-up decision).
- The `ptah_route_decide` description sits at about 996 of 1000 budget chars; any later addition
  needs a cut elsewhere.
