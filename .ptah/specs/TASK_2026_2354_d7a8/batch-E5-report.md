# Batch E5 decision-model routing status

## Changes

`DecisionModelConfig.getStatus()` now exposes the optional routing status. The DI factory passes the shared decision guard. For daemon and custom selections, the guard receives the same resolved endpoint as the support probe. The existing identity check runs after both probes, so stale evidence cannot overwrite the retried row.

## Status per selection kind

| Selection | Routing status |
| --- | --- |
| Ollama, including remote | Guard residency and loadability produce loaded, cold, cannot-load or unknown. An unreachable support row reports unreachable for an identified daemon. |
| Custom | Ollama daemons follow the same rule. Non-Ollama targets use reachability from the guard. Failed classification yields unknown. |
| Ollama Cloud | Ready maps to reachable, unreachable maps to unreachable, and other states map to unknown. |
| Structured and Jev | Ready maps to configured. A credential or readiness read failure maps to unknown. Other unsuccessful rows map to unavailable. |
| Unset | Field absent. |

With no guard, every selection retains the previous DTO shape.

## Tests

The configuration spec uses a real guard over the same fake fetch as the support prober. Fixtures exercise loaded, cold and low-memory local models, a cold remote model, custom reachability, endpoint failures, a rejected guard probe, provider rows, unset and the old shape. Each fixture checks every recorded POST body equals an empty JSON object.

## Verification

Requested Jest command, exit 0:

```text
Test Suites: 2 passed, 2 total
Tests:       62 passed, 62 total
Snapshots:   0 total
Time:        9.112 s
Ran all test suites within paths "libs/backend/lane-routing/src/lib/decision-model/decision-model.config.spec.ts", "libs/backend/lane-routing/src/lib/di/register.spec.ts".
```

TypeScript (`tsconfig.lib.json`) exited 0 with empty output.

ESLint on the three changed TypeScript files exited 0. Its output for `decision-model.config.ts` ended with:

```text
936:1  warning  File has too many lines (750). Maximum allowed is 700  max-lines
1 problem (0 errors, 1 warning)
```

Encoding results:

```text
libs/backend/lane-routing/src/lib/decision-model/decision-model.config.ts head non-ascii lines 6 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/decision-model/decision-model.config.spec.ts head non-ascii lines 14 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/di/register.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/batch-E5-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Decisions

The optional constructor parameter exposes only the guard's `probeStatus` method. The plan specifies a trailing guard, and this narrow type supports a rejecting test double without exposing load admission to status code. The choice is reversible inside the backend library.

## Not done

Renderer badges belong to E6 and E6b. Verification used the requested local checks and fake endpoints. Ptah tools and skill discovery were unavailable in this lane, so repository reads used rg and PowerShell.
