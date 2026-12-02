# Batch 4a — Refill idle review slots

Only `libs/backend/review-core/src/lib/review-orchestrator.service.ts` and its spec changed. The drain keeps claiming past its initial deadline while it owns a job. When capacity is available but the queue has no eligible claim, the drain wakes on a job settling, shutdown, or a 10-second refill timer. A full pool waits for a job to settle. An empty queue with no owned jobs returns control to the existing Electron worker timer. A claim exception logs a sanitized error and waits before trying again, including when no jobs are running. Shutdown clears the refill timer and waits for owned jobs.

Fake-timer coverage exercises a PR queued during a long review, a due time past the initial deadline, cessation of claims once the drain has no jobs past that deadline, cancellation of the refill timer with work still owned, and backoff with redacted claim errors. The operator cap is read at drain startup. Lease reconciliation keeps its existing startup cadence.

## Focused verification

```bash
export PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH"
npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/activation/review-worker.activation.spec.ts
npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json
npx eslint libs/backend/review-core/src/lib/review-orchestrator.service.ts libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts
```

- Review-core Jest exited 0 with 70 tests passed. The first run caught an abort event listener signature mismatch at compile time. The callback signature was corrected, and the rerun emitted only the existing Jest config-load warning.
- Electron worker activation Jest exited 0 with 3 tests passed. The Electron source and spec were unchanged.
- Review-core library type check exited 0.
- Focused ESLint exited 0 with no diagnostics.
- No Electron type check, workspace-wide checks, or git writes were performed.
