# TASK_2026_2379_60cb B2 part 2

## Files changed

Under `libs/backend/cli-agent-runtime/src/lib/cli-agents/`:

- `agent-process-manager.service.ts` and `limits/lane-limit-classifier.ts` record error-derived owner evidence using the failed model’s shared pool key. Resets use the error timestamp, the newest applicable future reading with a preference for the named window kind, or the 15-minute estimated cooldown. Antigravity recognizes explicit quota exhaustion when the error omits a duration. Success reports the same pool key.
- `limits/lane-limit-lookup.service.ts` and `limits/plan-owner-read.ts` resolve the run owner, live owner, or remembered same-lane owner for no-meter lookup. The snapshot reads the exact owner’s ledger and reports `no-usage-source`. Grok and Kimi retain their provider read path.
- The three specs below exercise the runtime acceptance criteria.

## Acceptance evidence

| Spec | Test |
| --- | --- |
| `lane-limit-classifier.spec.ts` | `prefers the newest future reset of the named kind in the failed pool` covers window-kind preference, freshness, sibling reset exclusion, and provider provenance. |
| `lane-limit-classifier.spec.ts` | `keeps unmapped pool failures owner-wide and ignores sibling resets` and `uses a fixed estimated cooldown when no reset is known` cover fallback scope and reset. `labels a model-scoped weekly window` covers the legacy scope. |
| `agent-process-manager.service.spec.ts` | `records a pool failure with a %s reset` exercises error-derived, provider-api, and estimated resets through the failure path. `records an antigravity completion as a plan-billed success on its pool` verifies the ledger success identity. |
| `lane-limit-lookup.service.spec.ts` | `applies a recorded failure to its pool and leaves the sibling pool unmarked` and `surfaces a no-meter mark only for the supplied, resolved or remembered owner` cover pool isolation, owner isolation, and separate Copilot per-run keys. |
| `lane-limit-lookup.service.spec.ts` | `uses the real Grok owner for session reads and recorded limits` and `reads the Kimi CLI-store owner through the plan-usage reader before a run` cover the provider read paths. |

## Scope notes

- The rank-for-spawn exclusion and H1 zero-adjustment assertion are deferred to B3 as requested.
- No Gate 2 binding row applies to B2. No matching CLI skill was found in the workspace skill search.

## Focused checks

1. `npx.cmd --no-install jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts`  
   Passed, 3 suites and 446 tests. The first run passed two suites and reported a missing owner field in the lookup fixture. The final run passed after the fixture was corrected. Node emitted a Jest configuration module-format warning.

2. `npx.cmd --no-install tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`  
   Passed, exit code 0.

3. `npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json`  
   Passed, exit code 0.

4. `npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`  
   Passed, exit code 0.

5. `npx.cmd --no-install eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts`  
   Passed with zero errors and five existing warnings. ESLint skipped `@nx/enforce-module-boundaries` because the cached project graph was unavailable.
