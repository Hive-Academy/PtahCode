# Batch A and A2

Implemented the host thread budget, Electron priority change and shared inference queue. Two verification checks remain blocked by project configuration.

## Changed files

- `apps/ptah-electron/src/services/platform/electron-embedder-worker-factory.spec.ts`
- `apps/ptah-electron/src/services/platform/electron-embedder-worker-factory.ts`
- `libs/backend/cli-engine/src/lib/thoth/cli-embedder-worker-factory.spec.ts`
- `libs/backend/cli-engine/src/lib/thoth/cli-embedder-worker-factory.ts`
- `libs/backend/memory-curator/src/index.ts`
- `libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts`
- `libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.ts`
- `libs/backend/memory-curator/src/lib/embedder/embedder-worker-protocol.ts`
- `libs/backend/memory-curator/src/lib/embedder/embedder-worker.spec.ts`
- `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts`
- `libs/backend/memory-curator/src/lib/embedder/inference-budget.spec.ts`
- `libs/backend/memory-curator/src/lib/embedder/inference-budget.ts`
- `libs/backend/memory-curator/src/lib/embedder/inference-queue.spec.ts`
- `libs/backend/memory-curator/src/lib/embedder/inference-queue.ts`

## Acceptance evidence

Line references use the filenames above. The unchanged batch helper is beside the worker.

1. `inference-budget.ts:1-4` takes the floor of one quarter of logical CPUs, bounds it to 1–4 and handles non-finite values. `inference-budget.spec.ts:4-20` covers the table and invalid values. `src/index.ts:129` exports it. Both factories call it with availableParallelism() at `electron-embedder-worker-factory.ts:30` and `cli-embedder-worker-factory.ts:35`.
2. `embedder-worker-protocol.ts:30-33` requires both init fields. Electron requests lower priority at `electron-embedder-worker-factory.ts:31` and CLI disables it at `cli-embedder-worker-factory.ts:36` because the CLI shares a process. `embedder-worker.ts:96,352-356` uses one thread before init and accepts only integers from 1 to 4.
3. The shared loader at `embedder-worker.ts:137-143,193-199` passes the intra-op budget, one inter-op thread and allow_spinning '0' to both models. `embedder-worker.spec.ts:65-118` checks both options and the fallback.
4. `embedder-worker.ts:357-364` lowers priority synchronously during init, before loading. A denied change leaves inference available. `embedder-worker.spec.ts:65-98` verifies call order and successful embedding after failure.
5. `inference-queue.ts:13-75` serializes calls, selects FIFO within each class, reserves a waiting background turn after four interactive dispatches, skips stale work and continues after errors. `embedder-worker.ts:252-274,294-308,321-328,366-380` loads models outside the queue, submits each extractor batch or rerank once, and keeps both warm-up calls in the background. `embedder-worker-client.ts:118-126,198-222` marks query embeds, sends deadlines and cancels by ID. `embedder-worker-protocol.ts:46-47,59,78` defines the wire fields. `embedder-worker.ts:235-247,257-264,371-377` cancels loads and pending work, invalidates old continuations and waits for running inference before pipeline release.
6. `embed-batches.ts:13,35-49` still slices 32 texts in order. `embedder-worker.ts:271-275` wraps its extractor. `embedder-worker-protocol.ts:18-24` keeps q8, cls and normalization. `embedder-worker-client.ts:80` keeps q8-cls-normalized-v1. `embedder-worker.spec.ts:120-157` checks intact batches and ordered output across an intervening query and rerank.
7. `inference-queue.spec.ts:7-48` checks dispatches five and ten with both queues filled, reset, stale units and failure recovery. `embedder-worker.spec.ts:159-255,307-333` covers disposal, expiry, cancellation, retry and stalled or failed optional loads. `embedder-worker-client.spec.ts:389-436` checks client cancellation, query and document priority and late replies. Existing `search-worker-host-calls.spec.ts:385-438` covers joined waiters. Both new factory specs check the initial message at line 16.

## Verification

Commands ran sequentially from the worktree root. Repeated identical commands are grouped.

### Passed, 67 tests in five suites before the extra late reply test

```sh
npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/embedder/inference-budget.spec.ts libs/backend/memory-curator/src/lib/embedder/inference-queue.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts libs/backend/memory-curator/src/lib/embedder/embed-batches.spec.ts
```

### Passed twice, 90 tests in six suites including joined waiters

```sh
npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/embedder/inference-budget.spec.ts libs/backend/memory-curator/src/lib/embedder/inference-queue.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts libs/backend/memory-curator/src/lib/embedder/embed-batches.spec.ts libs/backend/memory-curator/src/lib/search-worker-host-calls.spec.ts
```

### Passed, one Electron factory test

```sh
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/services/platform/electron-embedder-worker-factory.spec.ts
```

### Exit 1, CLI config could not be resolved

```sh
npx jest --config libs/backend/cli-engine/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/thoth/cli-embedder-worker-factory.spec.ts
```

### Passed twice, memory-curator type check

```sh
npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json
```

### Passed, CLI type check

```sh
npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
```

### Passed, Electron app type check

```sh
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

### Exit 2 on three runs, Electron worker type check

The last run emitted 578 diagnostics. These include missing test-runner types, existing index-signature accesses in the client spec and VS Code shim errors. The two new index-signature assertions were corrected and verified on the final run.

```sh
npx tsc --noEmit --project apps/ptah-electron/tsconfig.embedder-worker.json
```

### Passed three times, ESLint skipped @nx/enforce-module-boundaries because no cached project graph was available

```sh
npx eslint libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-protocol.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts apps/ptah-electron/src/services/platform/electron-embedder-worker-factory.ts libs/backend/cli-engine/src/lib/thoth/cli-embedder-worker-factory.ts libs/backend/memory-curator/src/index.ts apps/ptah-electron/src/services/platform/electron-embedder-worker-factory.spec.ts libs/backend/cli-engine/src/lib/thoth/cli-embedder-worker-factory.spec.ts libs/backend/memory-curator/src/lib/embedder/inference-budget.ts libs/backend/memory-curator/src/lib/embedder/inference-budget.spec.ts libs/backend/memory-curator/src/lib/embedder/inference-queue.ts libs/backend/memory-curator/src/lib/embedder/inference-queue.spec.ts
```

## Decisions and outstanding work

- The client translates the remaining process-local deadline to an epoch timestamp so transit and queue time count across processes. A separate cancellation message covers direct aborts and timer expiry. A running native call keeps the slot until it settles. The host retains ownership of joined waiters.
- Disposal swaps the loaders so direct retries can start fresh while previous pipelines retire. The existing client teardown still kills the worker on shutdown. The settling guarantee applies to the in-worker disposal handler.
- `libs/backend/cli-engine/jest.config.ts` does not exist. The repository has `libs/backend/cli-engine/jest.config.cjs`. The allowed commands specified only the .ts path, so the CLI spec did not execute.
- `apps/ptah-electron/tsconfig.embedder-worker.json:3-7` includes the external embedder directory and its app-relative exclusion misses the specs. Narrow the include to the worker entry or explicitly exclude the external specs. The check reports missing Jest globals and transitive VS Code shim errors. The worker type check showed no diagnostics in non-spec embedder files or reembed-coordinator.ts.
- Both configuration issues were reported to the parent. No changes were made outside the authorized files. Batch B, coordinator publication and lease tests, and built-app measurements belong to other lanes. Tests here use fake model calls and host processes.
