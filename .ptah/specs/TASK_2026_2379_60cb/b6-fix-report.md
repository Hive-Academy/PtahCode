# PR #1615 B6 review fixes

## Changes

- R2-4 and criterion 3.17. The coordinator tracks every outstanding pre-flight by tab until its promise settles. Gate 0.1 snapshots the presence of outstanding work at admission and uses budget 0 while any work remains and 1 otherwise. Revision and configuration resets still invalidate stale results.
- R2-6. T2 discards a mutation with `root-unknown` when the coordinator has no host-known session cwd. Once the cwd is known, T2 checks the mutation root for canonical equality and resolves the plan and task carrier under the session root. A junction to the same session root is accepted.
- R2-5. The existing committed-transition producer continues to supply T2. The coordinator changes apply after that transition is emitted.
- The coordinator fixtures use temporary directories and shared task filename constants. Gate diagnostics carry reason codes. DI was untouched, so the conditional Electron checks did not apply.

## Regression tests

- `keeps Gate 0.1 at budget zero while an older pre-flight is outstanding when newer pre-flight settles first`
- `keeps Gate 0.1 at budget zero while an older pre-flight is outstanding when configuration resets`
- `discards a T2 transition from another worktree before the first turn ends and accepts a canonical session root alias`
- `discards a T2 transition from another worktree after the session cwd is learned and accepts a canonical session root alias`

## Focused verification

All commands ran in the requested worktree with `NODE_OPTIONS=--max-old-space-size=4096`.

```powershell
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.metrics.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts
```

Exit 0. Six suites passed, 97 tests passed, zero snapshots, 26.884 s. Node emitted a Jest config module-loading warning before the suites ran.

```powershell
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
```

Exit 0. No compiler diagnostics.

```powershell
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
```

Exit 0. No compiler diagnostics.

```powershell
npx eslint libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts
```

Exit 0. Zero errors and one `max-lines` warning at `host-routing.coordinator.ts:783:1` (877 counted lines, maximum 700). ESLint also reported twice that `@nx/enforce-module-boundaries` was skipped because no cached ProjectGraph was available.

```powershell
npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
```

Exit 0. Scanned 4,847 files and reported `TOTAL 0 unsuppressed site(s)`.

```powershell
npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/contract.guard.spec.ts
```

Exit 0. One suite passed, 178 tests passed, zero snapshots, 10.891 s.

Ptah's auxiliary diagnostics left both files unchecked after exceeding its 1,024 MB memory limit. Both direct TypeScript commands above completed successfully.
