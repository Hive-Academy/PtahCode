# F2 routing calibration and seed matching

## Changes

- Serious 1. `route-decide.service.ts:222` passes the caller's session key to the gate. At line 397 the route record stores the gate task type and depth alongside the cached pre-flight proposal options and overall confidence. Each unavailable proposal field receives null.
- Serious 1. `spawn-route-resolver.ts:81` omits the calibration property for new pins and automatic routes so the ranker derives it. Lines 65 and 79 pass stored calibration when reranking a resume or a mismatched lane.
- Moderate 1. `pipeline/gather.ts:671` includes a model in the effort map only when it reports effort evidence with known provenance. This preserves known empty lists and lets an effort-specific seed match a model with unknown support.

## Tests

- `route-decide.gate.spec.ts:304` exercises a low-confidence pre-flight cached for the gate session. Lines 2203 and 2214 check explicit null proposal fields for a gate without pre-flight data.
- `spawn-route-resolver.spec.ts:53` and line 89 check that fresh automatic and pinned inputs omit the property. Lines 67 and 113 cover mismatch and resume.
- `pipeline/gather.spec.ts:154` checks the catalog passed to the matrix loader for known, unknown and absent effort evidence, then matches the packaged max-effort seed against that catalog.

## Verification

- Lane-routing Jest run passed all 125 tests across the four requested suites.
- Resolver Jest run passed all 14 tests. Node emitted a module-loading warning for the Jest configuration.
- Both requested TypeScript checks exited 0.
- ESLint reported 0 errors and two max-lines warnings in `gather.ts` and `route-decide.service.ts`.

Encoding checker output

```text
libs/backend/lane-routing/src/lib/route-decide.service.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/pipeline/gather.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/fix-F2-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Not done

- No additional findings were in scope.
- Ptah tools and skill discovery were unavailable in this lane. Source inspection used native PowerShell and ripgrep.
