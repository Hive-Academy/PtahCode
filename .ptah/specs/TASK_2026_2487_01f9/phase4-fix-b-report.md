# Phase 4 review fix B

## Search and inference

- **S2 / FM6–7**. The original memory search already ran scoped KNN on a physically published dirty index. It kept those hits but suppressed reranking and caching. The registry transitions ready jobs to dirty in markDirty. A dirty job matching the route generation and selection revision now permits reranking. Both searches keep dirty answers uncached because consecutive dirty writes can share a job sequence. There is no dirty-count cutoff. The same snapshot, eligible row IDs, active-memory predicate and partition checks apply at every size. Tests exercise repeated reranking and both caches, plus real SQLite vector-only results excluding other workspaces and quarantined rows. Inline write acknowledgement, unchanged files and duplicate inference are store and coordinator work.
- **S3 / FM5**. Confirmed lookup can return a pending identity. LocalQueryResolver and the search worker bridge now require a resolved handle of the requested kind before dispatching inference. The read transaction ends before inference and the existing post-inference validation remains. Real SQLite regressions cover rich and index keyword hits without local embedding and a vec-enabled worker without an embed message. The separate CodeSymbolStore fallback required the same check. I saw that change arrive in the store lane.
- **S4 / FM8**. The proposed crash mechanism was inaccurate. Promise.race already observes rejections of its inputs, including after another input settles. I could not reproduce an unhandled rejection from that race. The loader now explicitly converts initialization success and failure to settled outcomes before racing the watchdog, reports a terminal failure, and awaits cancellation cleanup before acknowledging disposal. Tests drive the actual worker message handler with a mocked pipeline, covering stall and cancellation followed by retry and late rejection, plus the absolute cap with ongoing progress and disposal of a late result.
- **S4 / FM9**. Confirmed a failed loader left progress open when warmup bypassed the status service or the optional reranker failed. PipelineProgressInfo.status now also accepts `'failed'`. The service clears the matching download, ignores late progress, and preserves a ready embedder through reranker failure. The worker preserves allowlisted network codes from the error or its cause in the existing string reply. Tests cover direct progress, retry, optional reranker failure and network cause propagation.
- **S4 / FM12**. Offline reason classification and lease renewal belong to the coordinator. I notified the parent and observed concurrent changes adding offline mapping and a warmup heartbeat. Those paths were outside my checks.

## Other review findings

Source observations refer to the reviewed paths before or during concurrent edits. No out-of-scope changes or independent validation of other lanes' fixes. The stated production timings, row counts and contention scenarios were not reproduced.

| Finding | Disposition |
| --- | --- |
| B1 / FM1 | Coordinator and storage. The reviewed lease writes and growing WAL-size heuristic could repeatedly trigger pressure. File size alone does not establish permanent livelock. |
| B2 / FM2 | Storage. The original unconditional code_symbols update trigger included text_hash-only normalization writes. |
| B3 / FM3 | Storage. Reload refreshed availability without draining pending migrations, which block reader availability. |
| S1 / FM4 | Storage and coordinator. Migration index creation, preflight counts and table replacement were synchronous. Startup latency and two-host busy risk require host testing. |
| S5 / FM10 | Coordinator and runtime. Disposal aborted a shared controller while start remained guarded. |
| S6 / FM11 | Coordinator. The original source-to-vector gap scan missed vector-only row IDs. |
| M1 | CLI. Activation lacked coordinator startup. |
| M2 | Coordinator and storage. Preflight reserved another database-sized backup and invalidation left dirty keys. Actual backup creation depends on configuration. |
| M3 | Coordinator and code store. The hash guard could reject a stale source repeatedly without repair. |
| m1 | Diagnostics. A missing job bypassed the old truthy-stage check. |
| m2 | Coordinator. The old message-only busy check missed extended codes and SQLITE_LOCKED. |

No moderate or minor finding targeted the permitted files.

## Changed files

Relative to `libs/backend/memory-curator/src/lib/`

- `embedder/embedder-status.service.spec.ts`
- `embedder/embedder-status.service.ts`
- `embedder/embedder-worker-protocol.ts`
- `embedder/embedder-worker.spec.ts`
- `embedder/embedder-worker.ts`
- `memory-search.budget.spec.ts`
- `memory-search.service.spec.ts`
- `memory-search.service.ts`
- `search-worker-runtime.spec.ts`
- `search-worker-runtime.ts`

The progress status union is the only exported type change. No exported function signatures changed. Existing scoping, ownership and quarantine assertions remain intact.

## Verification

- Focused Jest passed all 216 tests in 11 suites. Earlier subsets passed 114 search and quarantine tests and 63 embedder tests before the final additions.
- Memory-curator library TypeScript passed. Ptah diagnostics also reported zero errors during the work.
- Changed-file ESLint passed with zero errors and one existing max-lines warning for memory-search.service.ts (1,095 counted lines, limit 700).
- The worker tests use fake timers and a mock Transformers pipeline. No live downloads or packaged host launches were performed.

```sh
npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-search.service.spec.ts libs/backend/memory-curator/src/lib/memory-search.budget.spec.ts libs/backend/memory-curator/src/lib/search-worker-runtime.spec.ts libs/backend/memory-curator/src/lib/quarantine.round-trip.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-status.service.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts libs/backend/memory-curator/src/lib/embedder/embed-batches.spec.ts libs/backend/memory-curator/src/lib/memory-rerank.spec.ts libs/backend/memory-curator/src/lib/search-worker-host-embedder.spec.ts libs/backend/memory-curator/src/lib/search-worker-host-calls.spec.ts
npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json
npx eslint libs/backend/memory-curator/src/lib/memory-search.service.ts libs/backend/memory-curator/src/lib/memory-search.budget.spec.ts libs/backend/memory-curator/src/lib/search-worker-runtime.ts libs/backend/memory-curator/src/lib/search-worker-runtime.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-protocol.ts libs/backend/memory-curator/src/lib/embedder/embedder-status.service.ts libs/backend/memory-curator/src/lib/embedder/embedder-status.service.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.spec.ts libs/backend/memory-curator/src/lib/memory-search.service.spec.ts
```
