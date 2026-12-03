## Changes

Added the spawn resolver, host route context, resume port, dispatcher integration and compact formatter. The resolver runs inside the deduped spawn operation before admission. It forwards caller model, tier and effort and applies the host routing source. Deadline replies carry the resolved CLI identity and routing summary in the cached starting result.

## Resolver steps

1. Resume loads the saved lane, reuses live facts and refreshes expired facts with saved calibration.
2. Route lookup reuses a matching lane, rejects an unknown reference and forwards calibration on mismatch.
3. Named pins use the rank result and retain their lane through the existing force gate.
4. Unnamed requests rank the phase and propagate an unavailable reason.

## Tests

The four resolver branches live in resolveSpawnRoute in mcp-core/spawn-route-resolver.ts. Their corresponding passing cases in spawn-route-resolver.spec.ts are:

1. `resumes the stored lane with live route=%s` and `rejects an unnamed resume without a record port`.
2. `uses recorded facts for route and matching lane %s`, `pins a mismatched lane with the route calibration` and `rejects an expired route before ranking or spawning`.
3. `keeps pin %o` and `gates the held pin with force=%s`. The latter runs spawnRequestTarget and evaluateSpawnLimitGate against active cooldown evidence and captures the lane passed to a mock spawn.
4. `selects the ranked lane and preserves caller model settings and host source` and `surfaces an unavailable ranking reason`.

The formatter suite checks the exact routing lines for a numeric alternative and for no alternative, rejects detailed scoring text and checks output without a summary.

## Namespace wiring

buildRouteNamespace now resolves the registered RouteDecideService per call. decide and rankForSpawn use the same candidate-source factory with host settings and child-session eligibility. spawnFacts reads synchronously from the same service. The namespace specs exercise the candidate list and limits provider and verify fact retrieval without agent I/O.

## Changed transport expectations

After adding the fixture's two route methods, the five-suite run passed 279 of 283 tests. These were the only four failing expectations, all in the protocol branch. The stdio branch continues to assert its original lookup order and exact text.

| Test (original name) | Old protocol expectation | New protocol expectation | Requirement |
| --- | --- | --- | --- |
| keeps the lookup after the spawn settled for an auto-detected lane | Lane lookup follows spawn. | Lane lookup precedes spawn, and spawn receives the ranked Codex lane. Renamed the case to state both transport orders. | R1 |
| keeps the text byte-identical when agent.limits is absent | Exact equality with formatAgentSpawn(SPAWNED). | Exact equality with the formatted spawn including the Codex pin summary. | R4 |
| F52: a failed lookup never blocks the spawn | Exact equality with formatAgentSpawn(SPAWNED). | Exact equality with the formatted spawn including the Codex pin summary. | R4 |
| keeps the success text unchanged when the lookup throws | Exact equality with formatAgentSpawn(SPAWNED). | Exact equality with the formatted spawn including the Codex pin summary. | R4 |

For each R4 case the additional lines are `Routing: pin`, `Route: transport-route/spawn` and `Alternative: none`. The absence of a limits block remains part of each exact comparison.

## Verification

1. Requested Jest command with all five spec paths and NODE_OPTIONS=--max-old-space-size=6144 exited 0.

       Test Suites: 5 passed, 5 total
       Tests:       283 passed, 283 total
       Snapshots:   0 total
       Time:        36.211 s

2. npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json exited 0 with no output.
3. npx eslint on the nine changed TypeScript files exited 0. Final line: 85 problems (0 errors, 85 warnings).

## Exports needed

None from lane-routing. Resolver types derive from the public RouteDecideService.

## Decisions

Used the source-only routing line specified in the assignment. Kept the dedupe key based on parsed caller arguments. The resolver runs inside the deduped operation before spawnRequestTarget and admission.

## Not done

No AB3 work remains. AB4 owns resume-record persistence and consuming the host routing context. Ptah reporting and skill discovery were unavailable in this lane. Used native PowerShell and Python for scoped file access.

## Fix round

The resolver returns the original parsed arguments without a summary when the host has no ranker. The dispatcher retains the auto-detect label for an unnamed spawn. A routing host still reports the ranker's unavailable reason.

The route namespace imported by types.ts declares both spawn methods optional. Its getters check the current service registration, allowing late registration. The resolver spec covers bypassing route and resume lookups. The builder spec covers an unregistered service. Compatibility suites and transport fixtures were left intact.

Encoding check output (the report's earlier typographic test-name quotes were replaced with Markdown backticks):

```text
libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts head non-ascii lines 47 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts head non-ascii lines 2 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/types.ts head non-ascii lines 6 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/batch-AB3-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

Verification tails with NODE_OPTIONS=--max-old-space-size=6144, run sequentially:

```text
Jest group 1 (resolver, dispatcher and route handler suites), exit 0
Test Suites: 4 passed, 4 total
Tests:       1 skipped, 496 passed, 497 total
Snapshots:   0 total
Time:        33.862 s, estimated 61 s

Jest group 2 (contract, limit lookup, surface parity, accounts, transport and formatter), exit 0
Test Suites: 6 passed, 6 total
Tests:       405 passed, 405 total
Snapshots:   0 total
Time:        128.736 s

tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json: exit 0, no output
tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json: exit 0, no output
eslint on five changed TypeScript files: exit 0
76 problems (0 errors, 76 warnings)
```

The first group initially reported one timing-log mismatch and passed after the auto-detect label fix. The namespace-builder spec compiled in the spec project and was outside the requested Jest groups. Ptah tools and skill discovery were unavailable. Native Git, file reads, search and apply_patch were used.
