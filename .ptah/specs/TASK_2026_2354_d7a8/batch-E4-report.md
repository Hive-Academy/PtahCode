# Batch E4

## Changes

RouteDecideDependencies inherits the optional guard field from DecisionCallerDependencies. The shared caller receives the same dependency object, and requestWithinDeadline now probes local daemon residency itself only when that object has no guard. The service line count stayed constant. Removed openSystemOne and its client import after a repository-wide TypeScript search returned only the declaration.

## Cold-model paths

| Path | Admission and fallback | Zero-POST evidence |
| --- | --- | --- |
| Pre-flight | DecisionGuard checks residency against the route budget. Its typed skip reaches both taskType and depth as model-cold. | The guarded pre-flight/gate test asserts one guard probe, no private probe and zero system-one calls. |
| Gate 0.1 | The same skip reaches the roster as model-cold. | The guarded test repeats those assertions at the gate. Both stages also exercise warm admission and send exactly once. |
| Scope | With a saved 3000 ms timeout, an empty residency list gives an unavailable assessment with zero requests. Scope does not expose a fallbackCause field. | The scope regression checks one GET to /api/ps, zero client constructions and zero system-one calls. |
| Route without guard | Both stages use the existing private check in requestWithinDeadline. Failed or indeterminate residency skips dispatch. | Existing gate tests cover empty/malformed residency and rejection, HTTP error and timeout. |

## Updated tests

Added guarded cold and warm cases for both decision stages in route-decide.gate.spec.ts and a short-budget cold regression in scope-check.service.spec.ts. The harnesses inject a real guard with fake transport. Existing legacy probe tests and pre-flight specs required no expectation changes.

## Verification

- Six requested Jest suites, exit 0. Final tail: `Test Suites: 6 passed, 6 total`, `Tests: 151 passed, 151 total`, `Snapshots: 0 total`, `Time: 7.92 s`. The first run exposed a missing namespace in the test timeout key. The final run used the corrected workspace setting.
- Library tsc, exit 0 with empty output.

- Spec tsc, exit 0 with empty output.
- ESLint, exit 0. Tail: 2 problems (0 errors, 2 warnings). The report had no matching lint configuration. The existing route service max-lines warning reported 761 lines against a limit of 700.

## Decisions

Kept the private probe for guardless callers as required for compatibility. Guarded callers delegate admission and the public cause mapping to DecisionCaller. The gate schema requires no edits.

## Not done

Ptah tools and skill discovery were unavailable. Used native PowerShell and rg for source inspection. No skill was required.
