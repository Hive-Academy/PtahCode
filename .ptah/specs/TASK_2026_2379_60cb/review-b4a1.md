# Review B4a part 1 (code logic)

Verdict: REVISE (one CI blocker, otherwise sound).

## Checks run
- `tsc --noEmit -p libs/backend/vscode-lm-tools/tsconfig.spec.json`: FAILS (1 error, below).
- `tsc --noEmit -p libs/backend/lane-routing/tsconfig.spec.json`: clean.
- `tsc --noEmit -p libs/shared/tsconfig.spec.json`: clean.

## Findings

| # | Severity | Location | Finding / fix |
| - | -------- | -------- | ------------- |
| 1 | Blocker | libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts:134 | Mock returns `{ kind: 'unavailable', reason }` without the now-required `cause`; spec typecheck (and ts-jest diagnostics) fail, so CI fails. Add `cause: 'no-ranking'` (or `'unknown-lane'` where the test models an unknown pin). The report deferred this to B4b; it must be fixed in this batch, or `cause` made optional. Also check `route-namespace.builder.spec.ts` for the same fabricated shape (tsc did not flag it, but the report names it). |
| 2 | Minor | route-decide.service.ts (alternative build, ~line 369) | `effort: ... ?? LANE_DEFAULT_MODEL` reuses the model sentinel as an effort value. It works, but is semantically odd. Prefer a dedicated effort sentinel, or omit `effort` when unresolved (field is optional). |
| 3 | Minor | route-record.registry.ts `RouteRecordReader.spawnContext?` | Optional on the interface means B4b callers must null-check the method itself. Acceptable for compatibility; make it required once the fixtures are updated. |
| 4 | Minor | spawn-routing-policy-setting.ts | The catch is reported by comment only, with no log. A throwing config read silently becomes `advise`, which is the specified behaviour. An optional logger would help diagnosis. |

## Judged points
1. Setting reader: correct. Exact `off|advise|enforce`; missing, invalid or throwing reads give `advise`; one exported `DEFAULT_SPAWN_ROUTING_POLICY`; `read()` returns a per-call value and nothing is cached. OK.
2. `cause`: correct. gather.ts:283 sets `agent-list` for both thrown reads (351, 358) and timeouts (348), so the marker is sufficient with no gather change. Order is right: `agent-list` missing gives no-ranking; no row or no inventory gives no-ranking; `unknown-lane` only if the pin is absent from `gathered.lanes` after a successful read; an installed pin missing from inventory gives no-ranking, not unknown. OK.
3. Route context: stored in the same `RecordedPhase` entry as the facts, so visibility, session expiry and oldest-route eviction are shared. The key is the real route/phase id. Executor and calibration come from the stored record's own executor, so a different executor's model/effort is not attached; the held-pin record uses the pin's scored model and effort. `earlierAuthors` is zod-validated before discovery. OK.
4. Shared types: additive and optional; `'route'` is appended to both enum arrays, so `OUTCOME_EFFORT_SOURCES[step-1]` is unaffected, and a spec pins the order. OK.
5. Tests: meaningful (failure, timeout, empty-list, held-pin, context reuse, malformed authors). Not run by me; the implementer reports 343 passing.

Residual: the other consumers of the new enum value (codex-model-rejection, grok profile label switches) are listed for part 2. They are exhaustiveness risks only, and are not in this scope.

## Orchestrator resolution

- Blocker fixed: `cause: 'no-ranking'` added to the `unavailable` mocks in
  `spawn-route-resolver.spec.ts:134` and `route-namespace.builder.spec.ts:478`.
  `tsc --noEmit -p libs/backend/vscode-lm-tools/tsconfig.spec.json` exit 0; both specs 37 passed.
- Minor 1 (alternative effort `lane-default`): intended per plan-part-A §2 ("Use `lane-default`
  for an unresolved alternative display value"); no change.
- Minors 2-3 (`spawnContext?` required; log on setting-read throw): deferred to B4b, which
  updates the resolver fixtures and wiring.
