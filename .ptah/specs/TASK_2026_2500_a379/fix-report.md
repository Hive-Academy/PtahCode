# TASK_2026_2500_a379 review fixes

All three findings were verified and fixed. None were rejected or deferred.

1. **Classified windows.** The route adapter skips disabled and estimate-only windows. A reset invalidates the prior percentage and only a future reset survives. Aged usage remains available for display at pressure rank zero. The adapter omits kind and duration for aged readings because both lane facts and pool scoring independently derive burn from those fields. Only ok, near-limit, limit-reached and not-confirmed readings can produce burn.
2. **Unknown pool.** Unmapped models and lane-default now select the strongest pressure across pools, breaking ties by usage. The worst limit state is still computed independently. A mapped pool without a window clears inherited window and burn. Switching from a quiet pool to lane-default or a listed unmapped model restores the high-pressure 74% weekly window and the −12 adjustment when enabled, or zero adjustment when disabled.
3. **Disabled penalty.** Gather passes the existing preference through limit evidence options. The adapter consumes it locally, without forwarding it to provider reads. The same selector handles lane, pool and cross-pool comparisons. With penalties off, 85% five-hour usage beats 74% weekly usage in either order.

## Files changed this round

- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-pool.ts`
- `libs/backend/lane-routing/src/lib/pipeline/gather.ts`
- `libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts`
- `libs/backend/lane-routing/src/lib/route-candidate-source.port.ts`
- `libs/backend/lane-routing/src/index.ts`
- `libs/backend/lane-routing/src/lib/pipeline/select-limit-window.ts`

## Verification

- Focused Jest with each project's config and `--runInBand --coverage=false --runTestsByPath` passed 157 tests across six suites. Lane-routing passed 120 in gather, phase-plan, recent-limit, route-choice and route-off-golden. The route namespace builder passed 37. Jest emitted a module-loading warning for the vscode-lm-tools config.
- The first run exposed an unlisted model in the new fixture, which correctly fell back to lane-default. Adding it to the reported catalog verified the distinct unmapped-model path on rerun.
- Direct `tsc --noEmit --project` passed tsconfig.lib.json and tsconfig.spec.json for both lane-routing and vscode-lm-tools. Separate Ptah diagnostics exceeded its 1024 MB memory limit and returned no coverage.
- ESLint on all eight TypeScript files exited 0 with one existing max-lines warning in gather.ts (1010/700).
- No workspace-wide checks, live host runs, commits or pushes.
