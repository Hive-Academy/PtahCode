# Lane A status report

The Command Center model now computes root age from tab activity, distinguishes settled turns from ended sessions, and accepts child outcomes when available.

## Files changed

- `libs/frontend/command-center/src/lib/model/work-state.ts`
- `libs/frontend/command-center/src/lib/model/work-state.spec.ts`
- `libs/frontend/command-center/src/lib/model/work-projection.ts`
- `libs/frontend/command-center/src/lib/model/work-projection.spec.ts`
- `libs/frontend/command-center/src/lib/components/command-center-projection.source.ts`
- `libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts`
- `libs/frontend/command-center/src/lib/model/status-context.spec.ts`

## Decisions

- The root uses lastActivityAt. Missing timestamps remain absent from the age map. Root state and delegated-work rules are unchanged.
- Loaded and sleeping tabs are idle because an open child remains steerable after a turn. Explicit completed, stopped and failed statuses retain their existing mappings.
- Persisted sessions use livePhase first. Generating maps to running, awaiting-background to awaiting input, sleeping and idle to idle, and failed to failed. Without a phase, active sessions are running and inactive sessions are idle.
- Both open and persisted-only children accept an optional SessionChildOutcomeKind from the shared library. Completed and handed-off map to completed, stopped to cancelled, and interrupted, failed and timed-out to failed. Known outcomes override the corresponding tab or turn state. Unknown or absent outcomes preserve that state. Live-tab deduplication is unchanged.
- The renderer has no host outcome source yet. The projection source leaves outcomes unset. No RPC, host, or stored data changes are needed for the optional model fields.

## Focused verification after the mapping update

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/model/work-state.spec.ts libs/frontend/command-center/src/lib/model/work-projection.spec.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts libs/frontend/command-center/src/lib/model/status-context.spec.ts` — Passed, 64 tests in 4 suites.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` — Passed.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json` — Exit 2 with 25 errors across 10 files outside Lane A, including ResizeObserverEntry casts in command-center-page.component.spec.ts and BigInt target errors in shared and worker-protocol. No errors in changed files.
- `npx eslint libs/frontend/command-center/src/lib/model/work-state.ts libs/frontend/command-center/src/lib/model/work-state.spec.ts libs/frontend/command-center/src/lib/model/work-projection.ts libs/frontend/command-center/src/lib/model/work-projection.spec.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts libs/frontend/command-center/src/lib/model/status-context.spec.ts` — Exit 0. @nx/enforce-module-boundaries skipped because the Nx project graph was uncached.
- ptah_get_diagnostics timed out twice after 45 seconds each and marked all seven files unchecked. The direct TypeScript checks above completed.
- Verification covered model output and status text. No rendered UI check, build or CI run.

## Fix round

This round supersedes the earlier persisted-state fallback and unconditional outcome precedence decisions.

- The projection source reads SessionLivenessRegistry first, following the session list indicator. Tracked streaming, awaiting-background, idle and failed map to running, awaiting input, idle and failed. Only untracked children use the session-list phase. Missing phase defaults to idle regardless of isActive.
- Both child sources apply a known outcome only to idle, unknown, completed or cancelled states. Running, starting, queued, awaiting input and failed remain intact. No host, RPC, controller or UI files changed.
- Regression cases cover stale generating snapshots with an idle registry and idle root, streaming with an idle snapshot, missing registry entries, and outcome precedence on both sources.

### Focused checks

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/model/work-state.spec.ts libs/frontend/command-center/src/lib/model/work-projection.spec.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts libs/frontend/command-center/src/lib/model/status-context.spec.ts` — Passed, 76 tests in four suites.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` — Passed.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json` — Exit 2, 25 errors in 10 files outside the changed files, including command-center-page.component.spec.ts ResizeObserverEntry casts.
- `npx eslint libs/frontend/command-center/src/lib/model/work-state.ts libs/frontend/command-center/src/lib/model/work-state.spec.ts libs/frontend/command-center/src/lib/model/work-projection.ts libs/frontend/command-center/src/lib/model/work-projection.spec.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts` — Passed with no output.
- ptah_get_diagnostics found no diagnostics in the six changed files and 23 sibling errors.
