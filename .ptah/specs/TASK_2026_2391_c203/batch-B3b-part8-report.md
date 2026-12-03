# B3b part 8 - RPC shape compatibility spec

File edited (only): libs/backend/rpc-handlers/src/lib/handlers/memory-rpc.handlers.spec.ts
(production handlers unchanged).

## Tests added (5, describe "Memory RPC - bot partition is unreachable from RPC arguments")
- memory:search: searchRich called with exactly (query, topK, workspaceRoot, deadline); ownerBotId/principalBotId/partition/principal/queueScope in the request are not forwarded; response shape unchanged.
- mem:searchIndex: service receives one argument whose keys are only the documented filter keys; response { rows, bm25Only } unchanged.
- mem:timeline: one argument, keys only anchorId/before/after/workspaceRoot; response { rows, anchorIndex }.
- mem:getObservations: one argument, keys only ids/includeQueueRows (no queueScope); response { memories, observationsBySession }.
- Requests without selectors call the service with a single argument (ordinary path).

Other memory:* handlers do not call MemorySearchService (store only); existing tests cover them.

## Results
- jest (runInBand, no coverage): 1 suite, 128 passed, 0 failed (log .ptah/tmp/b3b8-jest.log).
- eslint on the spec: exit 0.
- No production change was needed.
