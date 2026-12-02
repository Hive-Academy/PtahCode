# Batch 4a — Review claim pool and transient retry

## Files

- `libs/backend/review-core/src/lib/review-orchestrator.service.ts` owns the bounded claim pool, per-attempt heartbeat and cancellation, stage replay, and lease-fenced settlement.
- `libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts` covers the pool and retry wiring.
- `libs/backend/review-core/src/lib/stages/discovery-stage.runner.ts` accepts the retry signal and checks it between discovery operations. The GitHub list port has its own request timeout and does not accept a signal, so an in-flight page request must settle.
- `libs/backend/review-core/src/lib/lanes/review-lane.runner.ts` lets the existing retry classifier identify typed infrastructure errors before the runner reduces other lane failures to partial coverage. This is the boundary where the typed error would otherwise be lost.
- The Electron worker retains its single detached drain and existing `awaitStopped` contract.

## Behaviour

- Each drain reads the operator cap from the settings store, defaults to two PRs, and reconciles expired leases before claiming. It passes the same cap to the durable claim API and refills slots as jobs settle, until the claim deadline. A job failure is contained within the drain. Shutdown stops new claims and waits for all owned jobs to settle.
- Each job has its own lease token, cancellation signal, lane attempt and stage results. A heartbeat renews every 20 seconds while the job runs. A rejected renewal or heartbeat error aborts that attempt. Shutdown and lease loss leave checkout cleanup to the owning lifecycle.
- The existing stage retry helper wraps discovery, guards, context, triage, lenses, verification and publication. The replay shares the original stage deadline and signal. A lens replay can reuse completed lens checkpoints. Publication replays through the existing outbox and lease/head/generation fence. Discovery has no attempt lease and records a failed poll on retry exhaustion.
- An exhausted transient attempt calls `requeue` with its lease token, applied generation, failure and due time. The repository merges that time with its 10/30-minute backoff. A stale result has no finalization side effects. Batch 1's `terminal` result has already atomically persisted terminal failure and cleared the lease, so it triggers failed status and checkout cleanup directly. Permanent failures use `release` with `terminalFailure` and the failure payload. No separate unfenced failure write takes place.
- A changed PR head retains supersede behaviour, including a head change detected in publication preflight.

## Tests and verification

The orchestrator specs cover the default pool and refill, cap 1, claim deadline, overlapping shutdown and lease loss, isolation of a rejected release, per-PR context, lane and status isolation, guard retry and cancellation, replay of individual stages, actual lane propagation and lens checkpoint reuse, exhausted retry, server due time, terminal and stale settlement, and permanent failures.

All commands below used Node 24.15.0 through the PATH shown.

```bash
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts libs/backend/review-core/src/lib/lanes/review-lane.runner.spec.ts libs/backend/review-core/src/lib/stages/discovery-stage.runner.spec.ts
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx eslint libs/backend/review-core/src/lib/review-orchestrator.service.ts libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts libs/backend/review-core/src/lib/stages/discovery-stage.runner.ts libs/backend/review-core/src/lib/lanes/review-lane.runner.ts
```

- Review-core Jest final run passed 111 tests across 3 suites. The first run surfaced a missing set of fixture settings defaults and the existing list-pulls port signature. With those fixed, the next run passed 110 tests, and the subsequent run added the real lane and lens replay case. Jest emitted its config-load warning and completed. These focused suites use mocked persistence, so native SQLite integration remains with the coordinator.
- Review-core library and Electron app type checks both exited 0.
- Focused ESLint exited 0 with two existing `preserve-caught-error` warnings in `review-lane.runner.ts` for missing or invalid output errors.
- No git writes or workspace-wide checks were performed.

## Phase B and remaining verification

- Live retargeting of running attempts still belongs to Phase B. That includes detecting a pending target mid-stage, draining or steering obsolete lanes, checkout transitions and crash reconciliation, remapping carried findings and delta evidence, and reconciling historical publication receipts across generations. Broader fencing of checkpoint and lane usage writes belongs with that work.
- Waiting on transient lane capacity requires a change at lane admission or its caller in `ReviewLaneRunner`. The orchestrator has no slot notification and retrying a partial lane stage there can consume another launch or reuse a partial checkpoint. Existing capacity and operator reserve limits still apply.
- A typed infrastructure error raised after a provider lane has launched follows the existing thrown-error path that clears the pending usage marker. That path does not carry a usage payload. Covering this case would require extending lane error and persistence handling across the stage runners.
