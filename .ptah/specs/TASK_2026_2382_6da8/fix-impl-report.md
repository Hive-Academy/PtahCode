# Onboarding skill preview and install fix

## Files changed

- `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts` stages up to four previews concurrently and returns results in deduplicated input order.
- `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc-skill-install.spec.ts` covers concurrency, deduplication, ordered results and failure cleanup.
- `libs/frontend/onboarding/src/lib/skill-consent-rpc-timeouts.ts` exports both renderer timeout constants.
- `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts` passes explicit preview and install timeouts.
- `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts` checks both timeout arguments.
- `libs/frontend/onboarding/src/lib/proposal/team-builder-start.page.ts` passes the explicit preview timeout.
- `libs/frontend/onboarding/src/lib/proposal/team-builder-start.page.spec.ts` checks the preview timeout on restored and resumed reviews.
- `libs/frontend/onboarding/src/lib/proposal/team-builder-run.coordinator.ts` passes the explicit timeout to the cancellable install call.
- `libs/frontend/onboarding/src/lib/proposal/team-builder-run.coordinator.spec.ts` checks the install timeout in the cancellation flow.
- `.ptah/specs/TASK_2026_2382_6da8/fix-impl-report.md` records implementation and verification.

The task folder already contained `task.md`, `context.md`, and `decisions.md` when implementation started.

## Decisions

- A four-worker queue fills each slot as soon as a preview and its cleanup finish. Fixed batches would tie available slots to the slowest item in each batch. The existing isolated staging directories support the queue, and the limit is adjustable in one place.
- Settled results are stored by deduplicated input index. An immediate rejection could leave other workers running after the RPC returns. Waiting for every worker preserves cleanup and lets the handler rethrow the original failure from the earliest input. This behavior is local to the preview handler.
- The onboarding callers share one timeout module and pass `ClaudeRpcService.call` its `timeout` option. Repeating durations in each caller or raising the global default would spread the change. Updating the two local constants is reversible.

## Verification

`ptah_get_diagnostics` exceeded its 1024 MB compiler limit with all nine changed TypeScript files supplied. The backend spec-only follow-up and retry timed out after 45 seconds. The focused CLI checks completed as shown below.

```text
$ npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/setup-rpc-skill-install.spec.ts
PASS (exit 0 on both runs)
Test Suites: 1 passed, 1 total
Tests:       23 passed, 23 total
```

```text
$ npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts libs/frontend/onboarding/src/lib/proposal/team-builder-start.page.spec.ts libs/frontend/onboarding/src/lib/proposal/team-builder-run.coordinator.spec.ts
PASS (exit 0)
Test Suites: 3 passed, 3 total
Tests:       143 passed, 143 total
```

```text
$ npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
PASS (exit 0, no output)
```

```text
$ npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
PASS (exit 0 on both runs, no output)
```

```text
$ npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json
PASS (exit 0, no output)
```

```text
$ npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.spec.json
FAIL (exit 2)
libs/worker-protocol/src/lib/pairing-code.ts(55,15): error TS2737: BigInt literals are not available when targeting lower than ES2020.
libs/worker-protocol/src/lib/pairing-code.ts(57,23): error TS2737: BigInt literals are not available when targeting lower than ES2020.
libs/worker-protocol/src/lib/pairing-code.ts(61,57): error TS2737: BigInt literals are not available when targeting lower than ES2020.
```

```text
$ npx eslint libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc-skill-install.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts libs/frontend/onboarding/src/lib/proposal/team-builder-start.page.ts libs/frontend/onboarding/src/lib/proposal/team-builder-run.coordinator.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts libs/frontend/onboarding/src/lib/proposal/team-builder-start.page.spec.ts libs/frontend/onboarding/src/lib/proposal/team-builder-run.coordinator.spec.ts libs/frontend/onboarding/src/lib/skill-consent-rpc-timeouts.ts
PASS (exit 0 on both runs)
Initial tail: ✖ 8 problems (0 errors, 8 warnings)
Final tail:   ✖ 6 problems (0 errors, 6 warnings)
```

The onboarding spec typecheck reported 16 errors in untouched files. The ES2016 spec target produced ten BigInt diagnostics in shared and worker-protocol sources. Six additional diagnostics appeared in `analyze-workspace.page.spec.ts`, `stack-skill-review.component.spec.ts`, `onboarding-ready-host.guard.spec.ts`, and `onboarding-workspace.store.spec.ts`. ESLint skipped `@nx/enforce-module-boundaries` because no cached project graph was available. The final six lint warnings point to existing code.

## Remaining work

The onboarding spec typecheck requires fixes outside this lane's allowed files. Implementation and focused regression coverage are complete.
