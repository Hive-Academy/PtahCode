# Batch E3 report: register the decision guard in DI (W3)

Status: complete. The guard stays optional in every type, as CE2-3 requires; E7b makes it required.

## Changes
- `libs/backend/lane-routing/src/lib/di/register.ts`
  - Registers `LANE_ROUTING_TOKENS.DECISION_GUARD` with `instanceCachingFactory((c) => new DecisionGuard(c.resolve(LANE_ROUTING_TOKENS.LOGGER)))`, which gives one guard per container. It is registered right after `LOGGER`. Building it sends no request.
  - Every factory that builds a `DecisionCaller`, directly or inside a service, now passes `guard: c.resolve(LANE_ROUTING_TOKENS.DECISION_GUARD)` (see the next section).
  - The `registerLaneRoutingServices(container, logger)` signature is unchanged, and every existing registration keeps its behaviour.
- `libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.ts`: added an optional 4th constructor parameter, `guard?: DecisionGuard` (a type-only import). The constructor spreads it into its own `DecisionCaller` only when it is present.
- `libs/backend/lane-routing/src/lib/task-kind/decision-model-task-kind-classifier.ts`: **not changed**. Its constructor already takes `DecisionCallerDependencies`, which has `guard?` since E2, and passes that object to `new DecisionCaller(deps)`.
- `apps/ptah-electron/src/di/expected-resolvable.ts`: added `['DECISION_GUARD', LANE_ROUTING_TOKENS.DECISION_GUARD]` after `HOST_ROUTING_SETTING`.
- `libs/backend/lane-routing/src/lib/di/register.spec.ts`: two new tests (see Tests).

## Callers wired
| `DecisionCaller` construction site | How it gets the guard |
| --- | --- |
| `register.ts` `DECISION_CALLER` factory (`new DecisionCaller({...})`) | `guard: c.resolve(DECISION_GUARD)` in the deps literal |
| `SKILL_RANKING_CALLER` | Builds no caller of its own: it receives the DI `DECISION_CALLER` |
| `child-setting-router.service.ts:40` (own caller) | The `CHILD_SETTING_ROUTER` factory passes the resolved guard as the new optional 4th argument |
| `scope-check.service.ts:83` (`new DecisionCaller(deps)`) | `SCOPE_CHECK_SERVICE` factory adds `guard` to the deps. The deps type is `DecisionCallerDependencies & {...}`, so it already accepts `guard` |
| `route-decide.service.ts:160` (`new DecisionCaller(deps)`) | `ROUTE_DECIDE_SERVICE` factory builds `const deps: RouteDecideDependencies & Pick<DecisionCallerDependencies, 'guard'>` with `guard` and passes it, so the guard reaches the caller at runtime. `route-decide.service.ts` was not touched (another lane owns it) |
| `decision-model-task-kind-classifier.ts:29` (`new DecisionCaller(deps)`) | `TASK_KIND_CLASSIFIER` factory adds `guard` to its `DecisionCallerDependencies` literal |
| `DecisionModelFailureClassifier` | Builds no `DecisionCaller`, so nothing to wire |

## Tests
`register.spec.ts` now wraps the real `DecisionCaller` with a `jest.mock` that records the constructor's arguments (`RecordingDecisionCaller extends actual.DecisionCaller`). The class still behaves exactly as before.
- `registers one decision guard per container without a network call`:
  - two resolves of `DECISION_GUARD` return the same `DecisionGuard`;
  - `fetch` is not called;
  - a second container gets its own guard.
- `gives every DI-built DecisionCaller the same registered guard`:
  - resolves `DECISION_CALLER`, `SKILL_RANKING_CALLER`, `CHILD_SETTING_ROUTER`, `SCOPE_CHECK_SERVICE`, `ROUTE_DECIDE_SERVICE` and `TASK_KIND_CLASSIFIER`;
  - asserts that exactly 5 callers were built and that each one's `deps.guard` is the resolved guard.
- The 5 existing tests still pass.

## Verification
1. `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/di/register.spec.ts`
   ```
   √ registers one decision guard per container without a network call (1 ms)
   √ gives every DI-built DecisionCaller the same registered guard (1 ms)
   Test Suites: 1 passed, 1 total
   Tests:       7 passed, 7 total
   ```
2. `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json`: no output, exit 0.
3. `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` (the file exists): no output, exit 0.
4. `npx eslint register.ts register.spec.ts child-setting-router.service.ts expected-resolvable.ts`: no output, exit 0.

No tsc errors were reported in `route-decide.service.ts` or `route-record.registry.ts`.

## Decisions
- **Route-decide guard typing.**
  - Options: (a) edit `RouteDecideDependencies` to declare `guard`; (b) skip the route-decide site until W4; (c) build a typed deps object, `RouteDecideDependencies & Pick<DecisionCallerDependencies, 'guard'>`.
  - Chose (c). Evidence: plan W3 lists :247-264 as a site; `route-decide.service.ts` belongs to the other lane (W4); the service passes its whole deps object to `new DecisionCaller(deps)`. Option (c) needs no cast and the test proves the guard arrives.
  - Reversible: yes. Once W4 adds `guard` to `RouteDecideDependencies`, the intersection is redundant and can go back to an inline literal.
- **Task-kind classifier left unchanged.** Its deps type already carries optional `guard`, so the guard only has to be passed from DI. Reversible.
- **Guard logger.** `c.resolve(LANE_ROUTING_TOKENS.LOGGER)`, the logger every other factory uses. Default seams, so no test seam is used in production.

## Not done
- Nothing in scope.
- No request was sent to Ollama or any other server.
- No git commands were run.
