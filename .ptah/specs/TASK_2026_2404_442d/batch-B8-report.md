# Batch B8 report - Recent usage-limit evidence (Component 8, R21) + Code Mode pre-flight wire

`LR/` = `libs/backend/lane-routing/src/lib/`, `MCP/` = `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`,
`NS/` = `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/`. Nothing is committed.

## Files changed

- CREATED `LR/pipeline/recent-limit.ts`: `recentLimitOf(lane, inputs, nowMs)` builds the
  `LaneLimitEvidenceInput` (engine state = the lane's `limitState`; basis `none` when `unknown`, else
  `windows`; `windowMs = RECENT_USAGE_LIMIT_WINDOW_MS`) and calls the shared `deriveLaneLimitVerdict`.
  Only `verdict 'at-limit' && basis 'recent-failure'` yields a `RecentUsageLimit`. `applyRecentLimits`
  turns such a lane into `limitState: 'near-limit'` + `recentLimit`; every other lane is returned as is.
- CREATED `LR/pipeline/recent-limit.spec.ts`.
- MODIFIED `LR/route-candidate-source.port.ts`: `RouteRecentLimitInputs` (`outcomes`, `stops`, typed from
  the shared `LaneLimitEvidenceInput`) and the optional port method
  `recentLimitInputs?(rows, { windowMs, deadlineMs?, signal? })`.
- MODIFIED `LR/ranking/candidate.types.ts`: `LaneCandidate.recentLimit?: RecentUsageLimit` and the type.
- MODIFIED `LR/pipeline/gather.ts`: `readRecentLimitInputs` makes one port call for all rows, started
  beside `readLimits`, raced with `withinBudget` against the gather deadline (with the limit settlement
  margin). Absent / null / rejected / timed out leaves every lane unchanged and is only logged (never
  `missing`). Lanes go through `applyRecentLimits` after `toLaneCandidate`.
- MODIFIED `LR/brief/warnings.ts`: a lane with `recentLimit` gets `recent-usage-limit` (detail
  `usage-limit failure <n> min ago[, reset estimated]`, numbers and fixed words only) instead of the
  generic `near-limit`. The band is low through `limit = near` (unchanged `confidence-band.ts`).
- MODIFIED `NS/route-namespace.builder.ts`:
  - host adapter `recentLimitInputs`: calls `agent.limits(rows, { includeLocalEvidence: true,
    recentWindowMs: windowMs, allowCliFallback: true, deadlineMs, signal })` and maps each lane's
    `localEvidence.recentOutcomes` and `lastStop` into the port shape (lanes with
    `{ unavailable: true }` are omitted).
  - Code Mode fix: `RouteNamespace.decide` now returns `RouteDecideWire`; a pre-flight result is
    projected with `toPreflightWire` (decoded proposals, no option label), so `ptah.route.decide` in
    Code Mode matches the MCP tool.
- MODIFIED `MCP/route-tool-handlers.ts`: drops its own `toWire` projection (the namespace does it now,
  and projecting twice does not type-check). Outside the listed write set; see Deviations.
- MODIFIED `MCP/spawn-route-resolver.ts`: `SpawnRouteResolution.routingWarnings`; a pinned spawn whose
  ranking returns `pin-held` with `reason 'at-limit'` adds
  `[{ code: 'pinned-at-limit', lane, alternative }]`. The pin proceeds; `routingBypass` is unchanged.
- MODIFIED `MCP/protocol-dispatcher.ts`, `mcp-stdio/agent-tool.dispatcher.ts`: forward `routingWarnings`
  beside `routingBypass` (running result, early admission reply, structured content).
- MODIFIED `libs/shared/src/lib/types/agent-process.types.ts`: `SpawnRoutingWarning` and
  `SpawnAgentResult.routingWarnings` (not a plan-limit file).
- Specs: `LR/pipeline/gather.spec.ts`, `LR/brief/assemble-brief.spec.ts`, `MCP/spawn-route-resolver.spec.ts`,
  `MCP/agent-spawn-limits.transport.spec.ts`, `MCP/route-tool-handlers.spec.ts`,
  `NS/route-namespace.builder.spec.ts`.
- Not touched: `libs/shared/src/lib/utils/lane-limit-evidence.ts`, `libs/shared/src/lib/utils/index.ts`,
  the `ptah_route_decide` description (`MCP/route-tools.ts`, still 996 chars), every TASK_2026_2402 file.

## Acceptance -> specs

| Req | Spec |
|---|---|
| R21.1 | `assemble-brief.spec.ts` "assembleDecisionBrief - recent usage-limit lane (R21.1)": 10-minute-old failure, no usage source -> plan-review card names grok in `recent-usage-limit` (`usage-limit failure 10 min ago, reset estimated`), no `limit-unknown`, `confidence.limit 'near'`, `band 'low'`. `gather.spec.ts` "turns an unknown lane with a 10-minute-old usage-limit failure into near-limit with one port call (R21.1)" (one call, 6 h window, `confirmed-room` lane unchanged); fallbacks: port absent / rejecting / null / past deadline. `recent-limit.spec.ts` (verdict mapping, success-since, known engine state, block cap, known future reset; `applyRecentLimits` never excludes). |
| R21.2 | `spawn-route-resolver.spec.ts` "pinned-at-limit spawn warning (R21.2)" (warning with lane + alternative, pin proceeds; none for `ranked-lower`, unavailable ranking or unpinned). `agent-spawn-limits.transport.spec.ts` "I6 spawn over http/stdio": `structuredContent.routingWarnings` on both transports. |
| R21.3 | By construction: `recent-limit.ts` changes only `limitState`/`recentLimit`; no matrix cell, prior or learned value is read or written. `recent-limit.spec.ts` "marks only the blocked lane near-limit and never excludes it". Scoring uses the existing near part. |
| R18.1 (Code Mode) | `route-namespace.builder.spec.ts` "Code Mode pre-flight wire (R18.1)"; `route-tool-handlers.spec.ts` R18.1 case now feeds the namespace's wire through unchanged. |

## API adaptation vs. the plan

- The merged rule caps a no-known-reset block at `RECENT_FAILURE_BLOCK_MS` (60 min) and estimates the
  reset at signal + 15 min. R21.1 text says "in the last 6 hours"; `recentLimitOf` passes the 6 h
  window (`RECENT_USAGE_LIMIT_WINDOW_MS`) and the shared function decides how long a failure blocks.
  A failure 1-6 h old with no known reset therefore no longer marks the lane (`expired:
  'block-elapsed'`); a stop with a known future reset still does. The R21.1 acceptance (10 minutes)
  is unaffected. No rule was forked.
- `engine.basis` uses `'none' | 'windows'` exactly as the sibling's `engineOf` does for a non-blocked
  lane. Pooled lanes: one lane-level call (pool roll-up out of scope, as planned).
- Port input: the plan's `sinceMs` filter became `windowMs` (the shared function and `agent.limits`
  both take a window). The host reads the sibling's `agent.limits(..., { includeLocalEvidence })`
  output instead of the raw outcome reader: the route namespace has no outcome-reader or
  process-record dependency, and adding one would need `ptah-api-builder.service.ts` and
  non-exported helpers of `agent-limit-evidence.ts`, both outside the write set. Effect: the router
  sees the newest 20 outcomes and the newest stop per lane (the sibling's caps). The verdict depends
  on the newest usage-limit signal and the newest success, so this matches except in the edge case of
  more than 20 newer non-success non-limit rows, or an older stop with a future reset behind a newer
  stop.
- The port read is a second `agent.limits` call (separate from `limitEvidence`), so a slow outcome read
  cannot turn a lane's limit lookup into a timeout.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| `recent-usage-limit` replaces `near-limit` for that lane | emit both | same lane, same cause; R21.1 names only the new code | yes |
| Namespace `decide` returns wire; handler stops projecting | keep internal + separate Code Mode wrapper | Code Mode `ptah.route` and the MCP handler share one `RouteNamespace` object (`ptah-api-builder.service.ts:928`); rpc-handlers calls the service directly, not the namespace | yes |
| Host inputs from `agent.limits` local evidence | new outcome-reader dependency | write set; sibling builder is the plan's named source | yes |

## Deviations

1. `MCP/route-tool-handlers.ts` and `MCP/route-tool-handlers.spec.ts` (not in the B8 write set): needed
   by the approved Code Mode fix; the handler's projection moved into the namespace.
2. `MCP/agent-spawn-limits.transport.spec.ts` (not listed): one assertion added to prove the dispatcher
   forwarding on both transports.
3. `LR/brief/assemble-brief.spec.ts` (not listed): the R21.1 card/band acceptance lives at brief level.

## Checks (focused, memory-safe)

- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` -> exit 0;
  same for `libs/shared/tsconfig.lib.json` and `libs/backend/vscode-lm-tools/tsconfig.lib.json` -> exit 0.
- `npx tsc --noEmit --project <lib>/tsconfig.spec.json` for lane-routing and vscode-lm-tools -> exit 0.
- `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  `assemble-brief.spec.ts recent-limit.spec.ts gather.spec.ts` -> 3 suites passed (53 tests).
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts ...` `route-namespace.builder.spec.ts`,
  `route-tool-handlers.spec.ts`, `route-tool-handlers.compaction.spec.ts`, `route-brief.contract.spec.ts`,
  `spawn-route-resolver.spec.ts`, `agent-spawn-limits.transport.spec.ts` -> all passed.
- `npx eslint <18 changed files>` -> 0 errors (77 pre-existing warnings: max-lines, unused imports in
  the dispatcher files).
- Not run: `npm run verify`/nx (forbidden for this batch), `protocol-dispatcher.spec.ts` and
  `agent-tool.dispatcher.spec.ts` (large; forwarding is covered by the transport spec),
  `mcp-response-formatter.spec.ts` and `code-namespace.nav.spec.ts` (excluded locally), ptah-electron
  checks. CI runs the full gate.
