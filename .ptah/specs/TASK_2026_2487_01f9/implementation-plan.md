# Implementation Plan - TASK_2026_2487_01f9

## Inputs and constraints

Two independently reviewable PRs. PR 4 ships a working local upgrade. PR 5 starts from PR 4 after integration and adds optional providers. D2 and D8 in decisions.md still govern approval and branch handling. This document authorizes no implementation, builds or live database changes.

- Requirements used — task.md:1–23, context.md:5–8,38–63,76–82, decisions.md:6–15 (especially D4–D6, D10–D11), research-report.md:84–215,229–249 and the phase brief. Ranges below refer to this worktree before implementation.
- Corrections applied — D10 supersedes row-per-symbol storage. A retained local index is needed for immediate fallback. The worker factory already supplies init, so keep its input compatible. No separate design handoff or decision-critical gap.
- Electron first. The webview app consumes shared Angular libraries. Keep apps/ptah-electron and libs/backend/workspace-intelligence entirely read-only for both PRs. No Gemini, separate code model, chat routing changes, WAL policy edits or diagnostics-worker changes.

## Codebase evidence

Absolute file notation throughout the plan uses these roots. A slash after a letter appends to its source base. Project root is the part before /src. R denotes this task folder.

| Prefix | Source base under /home/<user>/projects/PtahCode/.claude-worktrees/memory-models-byo-embeddings/ |
|---|---|
| P | libs/backend/persistence-sqlite/src/lib |
| M | libs/backend/memory-curator/src/lib |
| K | libs/backend/platform-core/src |
| H | libs/backend/rpc-handlers/src/lib/handlers |
| T | libs/backend/thoth-runtime/src/lib |
| C | libs/backend/cli-engine/src/lib |
| S | libs/shared/src/lib/types |
| A | libs/frontend/chat/src/lib/settings |
| R | .ptah/specs/TASK_2026_2487_01f9 |

| Evidence | Location | Architectural implication |
|---|---|---|
| Shared embedder, utility process, cache-dir init | M/di/register.ts:68–81, M/embedder/embedder-worker-protocol.ts:12–28, R/research-report.md:134–141,158 | Share one local client and a compile-time local spec across both transports. Keep network credentials in the host. |
| Serializable host calls and two memory query paths | M/search-worker-runtime.ts:201–218,338–347, M/memory-search.service.ts:451–497,560–604,1111–1125 | Route each request independently. A process-global current dimension would race between workspaces. |
| Rowid cleanup trigger gates retention | P/migrations/0019_memory_chunks_vec_cleanup.ts:16–18, M/retention/memory-lifecycle.store.ts:153–161 | Keep the named local trigger, install analogous cleanup for each additional memory namespace. |
| Text available for backfill, including multiple roots | M/code-symbol.store.ts:616–660,704–705,922–977, M/memory.store.ts:1500–1529 | Scan persisted text. Re-parsing ten checkouts is unnecessary. |
| Explicit status projections and lazy settings groups | T/diagnostics.ts:47–71, C/bootstrap/wire-thoth-push-bridges.ts:104–115,162–185, A/advanced-settings.component.ts:48–51,193–224 | Extend snapshot and both serializers. Fetch on mount to catch earlier pushes. |
| Provider slots also control live SDK sessions | K/provider-key-slots.ts:4–75, R/research-report.md:191–197 | Allocate a dotted slot and regression-test live session continuity. |

## Architecture decision

Use the existing persistence contract for fixed-space embedding, memory-curator for selection, search, scheduling and model execution, shared for wire DTOs, rpc-handlers for host authorization, and chat settings for display. Keep the indexing sink unchanged. Every operation pins an immutable space and generation. A different provider with the same dimension is still a different space.

Choose one vec0 table per namespace, shared across roots. Keep the default local pair current, even when a workspace uses BYO. A single destructive swap cannot serve different simultaneous selections or provide an immediate fallback. Index only explicitly authorized rows into a hosted space. Keep provider credentials, workspace authorization and vector identity separate.

## Component specifications

### Fixed-space providers and local execution

Proposed strict TypeScript contracts, expressed as excerpts. Preserve IEmbedder for existing consumers, extending its call with optional context. IEmbeddingProvider extends that contract with fixed identity. Move the existing rerank signature into IReranker, using a capability guard that respects canRerank === false. Progress, warmup and disposal remain independent of rerank support.

```ts
type Input = 'query' | 'document'
type IndexKind = 'memory' | 'code'
type Space = Readonly<{ providerId: string, modelId: string, dim: number,
  endpointId: string, formatRevision: string }>
type Call = Readonly<{ inputType: Input, deadlineMs?: number, signal?: AbortSignal }>
interface IEmbeddingProvider extends IEmbedder {
  readonly space: Space
  embed(texts: readonly string[], call?: Call): Promise<Float32Array[]>
}
interface IReranker {
  rerank(query: string, candidates: readonly { id: string, text: string }[],
    topK: number, deadlineMs?: number): Promise<readonly { id: string, score: number }[]>
}
type Route = Readonly<{ namespaceId: number, generation: number, dim: number,
  selectionRevision: number }>
```

Keep routing separate from a fixed provider. In PR 4 the resolver is a local-only function with the shape query(scope, kind, text, deadlineMs) → Promise<{route: Route, vector: Float32Array, degraded: boolean}> and a capability lookup reranker(scope) → IReranker | null. Pass these through the reader dependency surface to avoid changing the singleton for each workspace. A document batch targets exactly one namespace and either succeeds there or remains pending. A rerank invocation is bound to the same authorized scope. The local singleton under PERSISTENCE_TOKENS.EMBEDDER remains available for legacy consumers, progress and warmup. Add a scoped resolver for the two stores and search paths. Worker readers receive a bridge implementing the same query contract. No network or DDL in a read-only worker. Retain numeric deadline handling at existing bridge call sites until converted atomically to Call, without an overload that discards the deadline.

Use Alibaba-NLP/gte-modernbert-base, q8, 768 dimensions, normalized CLS pooling, no prefix for both inputs. Use Alibaba-NLP/gte-reranker-modernbert-base, q8, text classification with truncation and the existing bounded pair length. Share one pure descriptor between client and worker, keeping modelCacheDir init intact. Align memory.embeddingModel's stale default. Treat an old default as the upgrade source, never as authority to fetch arbitrary weights. Validate actual outputs on installed Transformers 3.8.1 before publication. Emit distinct embedder/reranker download progress, preserve warm embedder readiness during reranker failure, deduplicate concurrent loads and clear failed promises. Use a 120 s inactivity watchdog reset by progress and a 10 min absolute load cap with cleanup. A request never waits past its own deadline. Retain crash backoff, cancel idle timer on new work, arm 1,800,000 ms only after the last request settles, dispose all timers and listeners.

### Registry, D10 and safe SQL

Static, forward-only relational migration at the next available slot (0098 after 0097 here). Register it in migrations/index.ts. Do not mutate historical migrations. Runtime vec DDL happens only on the writer with vec available, after both migrations and trigger prerequisites. Proposed keys follow.

| Relation | Logical schema and invariant |
|---|---|
| embedding_index_meta | Integer namespace_id PK, UNIQUE(kind, provider_id, endpoint_id, model_id, dim, format_revision), generation, schema state, created/updated times. Format revision includes pooling, normalization and storage representation. Store endpoint identity as a digest of canonical base including path. |
| embedding_index_jobs | PK(namespace_id, scope), selection revision, generation, stage, cursor, completed, total, lease owner/expiry, sequence, sanitized error code, updated time. Local uses a reserved all-roots scope. BYO uses canonical workspace identity. Distinguish physical table readiness from scope coverage. |
| code_vector_keys | Stable integer vector_id PK, UNIQUE(namespace_id, text_hash). vec0.rowid = vector_id. Index code_symbols(text_hash, workspace_root) and the reverse workspace lookup as needed by query plans. No vector per occurrence. |
| embedding_workspace (PR 5) | Canonical workspace PK, provider, normalized endpoint, model, dimension, rerank model if supported, selection revision, consent digest and timestamp or null. Host-private SQLite state, excluded from synced settings and imports. |
| embedding_index_jobs pending work | Durable dirty keys by namespace, scope and source key, with source revision. Use a companion table with that composite primary key for mutations behind the cursor and failed writes. Consume transactionally with publication. |

Use the fixed local names memory_chunks_vec and code_symbols_vec, explicitly recreating both with implicit rowid and FLOAT[768] under the schema lock. Remove and reinstall memory_chunks_vec_ad in the memory DDL transaction. In PR 5 derive extra table/trigger identifiers exclusively from positive registry integer IDs and a fixed kind enum. Validate dimension as a safe integer 32–4096 against the installed extension before allocating. Bind all values. Never use user strings as SQL identifiers. Additional memory triggers delete old.rowid on chunk removal. Reject stale handles on every read/write, including prepared statements after DDL. No vector access if metadata or physical schema mismatches. When vec is absent, preserve existing retention safeguards and FTS, defer initialization and reconcile on recovery.

**Code identity.** Replace model-salted hashes with SHA-256 of the exact UTF-8 text passed for embedding. Namespace supplies the model salt. Backfill existing hashes in bounded rowid pages before building code vectors, persisting hash progress. New writers immediately use the new hash. Keep file parse fingerprints separate from coverage, invalidate old model-suffixed records once or migrate their suffix safely. A parse skip must still enqueue missing coverage. Resolve unique misses per page across roots, coalesce concurrent misses by namespace/hash and recheck the unique key in the publishing transaction. Reuse existing vectors without copying blobs. One fenced writer per namespace handles cross-host work. Purge removes occurrences first. Delete a key and its vector only after the final eligible reference across roots disappears. Reconcile stale-root, file replacement, bulk insert, outage repair and last-reference deletion through this rule. Never clear a namespace on a root purge.

**Reads.** Restrict candidate vector IDs with an eligible rowid subquery following M/scoped-vector-search.ts:80–107. Join keys by namespace/hash back to all eligible symbol occurrences, reapply root/path predicates, order by distance then stable symbol ID, limit after expansion, fuse on symbol identity. Test both scoped and unscoped paths. Memory remains keyed by chunk rowid with the existing partition/ownership filter. Validate Float32 byte length against pinned dim × 4 in graph and searches. Use local for cross-scope graph computations. Diagnostics compare distinct eligible hashes to joined physical keys and missing references separately, preserving logical counts and distinguishing rebuilding from corruption.

**Footprint and recall.** D10 measured 469,231 rows, 10 roots, 62,526 hashes and a 1.25 GB 384-d chunk table. At 768-d the old layout risks ~2.5 GB under similar allocation. Deduplication removes ~86.7% of input rows. Raw 768-d payload for 62,526 hashes is ~183.2 MiB float32 or ~45.8 MiB int8, excluding metadata, allocator slack and WAL. Actual distinct count can change after rehash. Ship full-width float32 for initial cutover. Of the two compression options recommend **full-width sqlite-vec int8** for code over prefix truncation. q8 weights do not quantize stored outputs. Int8 rounds and may clip close neighbors, while the supplied evidence gives no Matryoshka training guarantee for the chosen GTE model. Cutting to 384 risks discarding meaningful coordinates. In a disposable test database compare normalized float reference with consistently scaled, rounded and clamped int8 documents and queries using the installed vec0 distance support. Measure overlap recall@10 (intersection with float top ten divided by available top ten), labeled hit@10, p95 and allocated pages on identical scoped identifier, natural-language and near-tie queries. Recommend enabling int8 only in a separately versioned rebuild after ≥0.98 mean overlap, no labeled hit-rate regression and verified native support. Record measurements or unsupported status. No unmeasured recall claim or production toggle in these PRs.

### Resumable re-embedding

1. After openAndMigrate, register one background coordinator in the shared host, never on a read-only connection. Discover absent/mismatched namespaces and unfinished jobs on boot, vec recovery and committed selection changes. Claim a transactional expiring lease with generation fencing. Other hosts observe. Do not block startup on downloads or a table scan.
2. Preflight free space for backup, WAL, weights and destination. On a copy measure old table retirement separately. Stage hash normalization and warmup before replacing local tables. Perform each unavoidable DROP/CREATE in its own maintenance window with short busy timeout and rollback. Never run heavyweight DDL in a foreground request. Resume from persisted schema state after interruption. Suppress old-vector reads from the first mismatch.
3. Use keyset pages (256 rows for hash normalization, ≤32 distinct missing texts for inference). Scan memory by chunk rowid and code by indexed distinct hash with one representative text. Compute totals per kind and scope from eligible chunks or distinct hashes. No full .all() materialization. Recheck optional background admission before each page via isClear/whenClear with abort and bounded 5 s defer. On timeout yield and reschedule a single continuation with backoff. Yield between commits. Stop on disposal, selection change, low disk or persistent checkpoint pressure.
4. Release read transactions before inference. Revalidate lease, generation, consent, source id, text hash, owner and root in a short publish transaction. For BYO memory, remove obsolete chunk vectors on scope change even if the chunk survives. Persist vectors, dirty acknowledgements and cursor/count atomically. Discard stale replies. New writes enqueue dirty work in their source transaction even behind a cursor. Drain and reconcile missing/deleted items before atomically marking ready and invalidating caches. Retry resumes the last committed page. Never mark an interrupted job complete. Keep explicit memory:rebuildIndex FTS behavior and result shape, coalescing vector work with the job and reporting success only after publication.
5. Preserve FTS/BM25 during local rebuild. A ready local pair serves while BYO builds. Separate completed/total per index, including reuse, so 469k occurrences never imply 469k model calls. Push stage changes immediately and throttle intermediate updates to four per second. Store current state and expose retry for failures. One release path covers leases, callbacks, abort controllers and timers.

## Integration architecture

### RPC and renderer

- PR 4 extends EmbedderStatusWire and EmbedderStatusSnapshot with optional download target and reembed = {jobId, generation, sequence, stage, memory:{done,total}, code:{done,total}, reasonCode?}. Stages are preparing, downloading, hashing, embedding, waiting, failed and ready. Preserve ready/downloading/progress/error semantics. Existing embedder:status({}) → {status}, embedder:statusChanged → {status}, embedder:retry({}) → {ok,status,message} carry the projection. Retry resumes a failed job or existing model warmup. Keep code-file indexing controls independent of vector backfill. Public pushes contain no roots, endpoints, source text, stack traces or credentials.
- PR 5 adds embedder:settings({}) → {workspaceRevision, config, revision, consentRequired, optedIn, hasKey, effectiveProvider, reasonCode?, reembed?}, embedder:configure({workspaceRevision, expectedRevision, config, allowHosted}) → updated settings, and embedder:key({workspaceRevision, providerId, endpoint, action:'set', value} | {workspaceRevision, providerId, endpoint, action:'delete'}) → {hasKey}. Config is a discriminated local or provider selection, with model, dimension, canonical endpoint and optional native rerank model. Resolve root using the host workspace provider and authorization checks. Reject stale revisions and unknown fields. Bind save to the displayed workspace via a host-issued opaque workspace revision checked on every mutation. No renderer-selected filesystem root. Scope BYO job details to that authorized snapshot. Use a generic status change as invalidation for shared broadcasts and coalesce refreshes. Ignore older generations and unsubscribe on teardown.
- Mount a standalone Angular progress component inside the memory-upkeep disclosure in Settings → Advanced → Fine-tuning. Reuse form-section spacing, semantic theme tokens, signals and the existing RPC/push pattern. Show separate download and indexing labels, chunk and unique-code counts, waiting reason, active fallback, recoverable error and Retry. Indeterminate state for unknown totals, accessible progress names, polite stage announcements and keyboard operation. Do not claim completion at zero before enumeration finishes. PR 5 adds one selector for both indexes, actual endpoint even for localhost, native rerank model when available, a visible effective-provider state and a separate Providers key editor. Hosted warning names the workspace and destination and explicitly says memory, code, search queries and rerank excerpts leave this machine. No preselected consent. Show local service and hosted errors without raw responses.

### Host-only provider selection

1. Default to local. Store configuration and consent outside repository-controlled settings. Bind authorization to canonical workspace root and a digest of provider, endpoint, model, dimension and rerank configuration. No shared git fingerprint as workspace identity. Require affirmative confirmation for a hosted destination before any probe, embed, migration or rerank. On change require fresh consent, increment selection revision, abort old calls, revoke queued work and invalidate caches. On disabling, immediately resume local. No automatic opt-in from imported settings or a saved key.
2. Parse URLs in main. Only exact localhost resolving exclusively to loopback, IPv4 loopback and IPv6 ::1 qualify for the local exception. Pin the validated connection address, reject redirects, credentials, query strings, fragments, metadata/link-local and non-loopback private destinations. Require HTTPS for hosted destinations. Fixed native origins, user-visible compatible base path with exactly one /v1/embeddings suffix. Recheck at connection time. Protect against DNS rebinding. Allow keyless loopback. No inferred trust for LAN endpoints.
3. Reuse AuthSecretsService via TOKENS.AUTH_SECRETS_SERVICE with NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES.embeddingProviderKey = 'embedding.'. Use embedding.voyage, embedding.cohere, embedding.jina and embedding.openai-compat.<canonical-endpoint-digest> to prevent sending one server another server's key. Derive the slot in the host. The only secret ingress is the existing Providers-style write-only password entry to main. Clear input immediately, exclude from state persistence, RPC tracing and logs. Resolve stored keys only in main, expose hasKey only. No key returned to the renderer, search worker, ONNX worker or settings export. Reject unsupported secure storage. Ensure dotted slots never match isSdkAuthSecretKey.
4. Route only exact authorized single-root operations. Verify every document and rerank candidate belongs to that scope using stored provenance, including queued work. All-roots, ambiguous, null-root or mixed-owner operations stay local. Keep bot partitions and existing ACLs intact. A host call must match the pending request identity, scope and generation. A worker cannot choose a secret, URL or provider. Deduplication can reuse an existing hash after authorization but must never widen access to another root's symbols. Release unused BYO rows on revocation using the same final-reference check. Keep local writes current via the PR 4 queue. Recheck persistent selection revisions before external dispatch and publication across hosts. A second host with no credential access can enqueue work for the authorized main process but cannot consume hosted jobs.
5. In main implement one OpenAI-compatible embedding adapter and native Voyage, Cohere and Jina embedding/rerank adapters behind the same capabilities. Map query/document respectively to Voyage input_type query/document, Cohere input_type search_query/search_document and Jina task retrieval.query/retrieval.passage for supporting models. Compatible requests use model and input, with local rerank. Keep provider-specific URL, auth, supported parameters and response decoding inside each adapter. Validate configured dimension from actual responses before publishing. Check cardinality, order by validated indices where supplied, finite nonzero vectors and normalization for the existing metric. Map rerank positions to supplied IDs, reject duplicate/out-of-range indices and nonfinite scores. Bound payloads and split by documented limits. Pin fixture shapes against each selected API version during implementation. No live keys in tests.

### Deadline and failure path

Carry the original deadline through main, queue, wire transit, worker and host using M/search-deadline.ts:19–59. For calls with no deadline seed the 5,000 ms interactive budget once. Keep the two-embed, one-rerank gate and bounded queue. Namespace all caches and in-flight keys by authorization scope, selection revision, actual namespace/generation, input type and existing partition/write counter. Match worker replies to the pending operation and release waiters on abort. No singleton mutable dim or modelId for BYO.

- Rerank only when eligible (≥5 fused, healthy, capable, remaining >1,000 ms). Cap pairs at min(limit × 2, 24), 512 characters each, topK ≤ pair count. Append untouched fused tail without duplicates up to requested limit. Wrap the entire attempt plus fallback in withinBudget(…, remaining − 200). For both hosted query and rerank reserve 200 ms for return plus 1,000 ms for local work. Skip remote if that leaves no time. Abort fetch and body consumption at the remote cutoff. Recompute time after queueing. Never reset the deadline. Abandon late results safely.
- On 429, auth failure, bad response, network outage or timeout, attempt local once within the remaining budget. For embedding, rerun the query with the local model and search **only** the matching local table. For reranking, score the same bounded candidates locally. If time or local coverage is insufficient, return BM25 or fused reciprocal-rank order as partial/uncached. A degraded local fallback must not poison a hosted cache. Report a sanitized reason. Preserve load shedding and omit remote retries on the interactive path.
- For background calls use a 30 s per-attempt cap, abort on revoke/dispose, retain pending BYO work and keep local service operational. Honor bounded Retry-After/backoff for future work. No blind replay of potentially billed POSTs. Pause persistent failures for explicit retry. Never store local values in a hosted namespace. On host absence, missing factory, missing credential service or missing vec, report the corresponding local/lexical degraded state without breaking boot.

## Architecture-level quality requirements

| Risk | Evidence and release check |
|---|---|
| Cold start and RSS | Research §4 estimates 143 + 151 MB of weights, ~47 s minimum total at 50 Mbps before overhead, ~480–650 MB resident. Exercise empty cache, cached restart, offline interruption, retry and both q8 pipelines in packaged Electron. Measure peak RSS, first versus warm latency and teardown after idle. Log aggregate durations only. |
| CPU and foreground contention | 149M-class CPU estimates of 30–60 ms/pair give ~0.72–1.44 s at 24. At 30–80 texts/s, 62,526 unique inputs alone imply ~13–35 min before governor delays. Record p50/p95, fallback rate, actual inference count and foreground responsiveness. Estimates are planning inputs. |
| 1.8 GB DB and WAL | Use a disposable pre-upgrade copy with 10 roots, concurrent readers and interrupted migrations. Verify backup restore, lock contention, peak disk/WAL, slowest DDL and commit, restart after every stage, no vector mix and unchanged source/FTS counts. Phase 1 bounded TRUNCATE may remain busy. Yield under pressure, never force a checkpoint or VACUUM on request. Dropped pages can remain on the freelist. A smaller vector payload does not guarantee an immediate smaller DB file. |
| Rollback | Before commit, roll back failed DDL. After commit, retry from persisted work or disable BYO and serve local. For binary downgrade restore the tested matching pre-upgrade backup offline with writers stopped, accounting for newer writes before restore. Never open the new layout with a row-per-symbol writer. |
| Shared hosts | Exercise Electron main and renderer first, then VS Code and CLI registration with absent optional factories, unavailable vec and no opted-in workspace. Keep platform abstractions and worker_threads-compatible protocol. No Electron imports in shared libraries. |
| UI and privacy | Coordinator checks Electron in light and dark themes at narrow and wide widths, keyboard and focus behavior, tab re-entry, scrolling, long endpoints and error text. Capture before/after per PR for download, partial progress, waiting, retry, ready and PR 5 consent/denial, key rotation and fallback. Inspect logs and worker frames for leaks. Source checks cannot establish these results. |

## Team-leader handoff

These component boundaries are the requested file-disjoint batch specifications. The team leader owns scheduling and state. Each heading is one ownership unit within that PR. Paths can recur in PR 5 only after PR 4 merges. Publish interface signatures first within their owning units. In particular, the coordinator owns the backfill dependency signatures while store units implement the functions. The coordinator imports those functions directly and never imports a store. Neither persistence nor the local worker imports the router. A dependency names a contract, not a separate edit to its owner's files. Independent units can proceed in parallel once contracts agree. No cross-phase parallel edits. Use backend developers for storage, worker, HTTP and RPC units, Angular developers for renderer units, and a visual reviewer for Electron. Complexity is high for schema, cross-process search and consent because they require interruption and race tests. Model defaults, DTOs and display are medium complexity.

**Verification convention for every batch.** Commands below are future implementation checks from the worktree root. Each write set is exhaustive for that unit. Prefix + means CREATE, otherwise MODIFY in place. For every unit also run `npx eslint <files>` with exactly its expanded write set and `npx tsc --noEmit --project <project>/tsconfig.lib.json` once per named project. Run the listed focused command with paths expanded as printed. One heavy check at a time after editors leave the project, following CLAUDE.md:63–89. CLI lanes use only focused Jest, tsc and ESLint, no Nx, verify wrapper or builds. Coordinator owns template compilation, affected host checks, locked Electron scenarios and CI. No checks in this plan are reported as executed.

### PR 4 — Local models, shared code vectors and migration

#### Provider contracts and registry

Required Skills: typescript-advanced-types

- Write set — `P/embedder/embedder.interface.ts`, `P/../index.ts`, `+P/migrations/0098_embedding_index_meta.ts`, `P/migrations/index.ts`, `P/migration-runner.spec.ts`, `+P/embedding-index.types.ts`
- Read set — P/embedder/embedder.interface.ts:12–32, P/../index.ts:85–89,118, P/migrations/index.ts:615–630, P/migration-runner.ts:254–320, R/research-report.md:143–154
- Dependencies — None
- Contract — Export fixed providers, IReranker, Call, Route and registry types. Add static meta/jobs/dirty/keys DDL with unique constraints, leaving vec-only migration ordering intact.
- Acceptance — Fresh and upgraded DBs register once with or without vec. Different models at equal width and different kinds never alias. Existing IEmbedder doubles still compile.
- Verify — `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migration-runner.spec.ts`

#### Vector schema and publication

Required Skills: typescript-advanced-types

- Write set — `+P/vector-index-schema.service.ts`, `+P/vector-index-schema.service.spec.ts`, `+P/vector-index-registry.ts`, `+P/vector-index-registry.spec.ts`
- Read set — P/migrations/0007_fix_vec0_rowid.ts:7–10, P/migrations/0013_code_symbols.ts:49–57, P/migrations/0019_memory_chunks_vec_cleanup.ts:13–18, M/retention/memory-lifecycle.store.ts:153–161
- Dependencies — Provider contracts and registry (its barrel exports these services)
- Contract — ensure(space,kind) → handle, resolve(route) → validated handle or unavailable. Own DDL, lease CAS, generation checks and transactional publish/dirty primitives. Expose read-only resolution separately.
- Acceptance — Real vec0 upgrade 384→768, trigger deletion, invalid dimension/identifier rejection, competing leases, busy rollback, absent vec and restart all preserve source rows.
- Verify — `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts libs/backend/persistence-sqlite/src/lib/vector-index-registry.spec.ts`

#### Local inference

Required Skills: typescript-advanced-types

- Write set — `M/embedder/embedder-worker-protocol.ts`, `M/embedder/embedder-worker-client.ts`, `M/embedder/embedder-worker.ts`, `M/embedder/embed-batches.ts`, `M/embedder/embed-batches.spec.ts`, `M/embedder/embedder-worker-client.spec.ts`
- Read set — M/embedder/embedder-worker-protocol.ts:12–57, M/embedder/embedder-worker-client.ts:55–99,158–192, M/embedder/embedder-worker.ts:148–178,215–245,271–305, M/embedder/embed-batches.ts:11–43
- Dependencies — Provider contracts and registry
- Contract — Export shared local descriptor from the worker protocol. Both loaders emit tagged progress. Use CLS, normalized q8 output, idle teardown and bounded download handling above.
- Acceptance — Fake timers prove reuse through 29 minutes, teardown at 30 after last work, no teardown in flight. Assert pooling, input order, progress targets, timeout cleanup and failure retry.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/embedder/embed-batches.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts`

#### Settings default

Required Skills: typescript-advanced-types

- Write set — `K/file-settings-keys.ts`, `K/file-settings-keys.spec.ts`
- Read set — K/file-settings-keys.ts:214–216,441–460, K/file-settings-keys.spec.ts:814–822, R/decisions.md:9–15
- Dependencies — Local inference descriptor value
- Contract — Align memory.embeddingModel with the selected HF ID without importing memory-curator into platform-core.
- Acceptance — Slash-bearing ID validates, stale default is absent and unrelated settings stay unchanged.
- Verify — `npx jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/file-settings-keys.spec.ts`

#### Shared code storage

Required Skills: typescript-advanced-types

- Write set — `M/code-symbol.store.ts`, `M/code-symbol.store.spec.ts`, `+M/code-vector-keys.ts`, `+M/code-vector-keys.spec.ts`, `+M/code-vector-backfill.ts`, `+M/code-vector-backfill.spec.ts`
- Read set — M/code-symbol.store.ts:357–359,453–586,608–784,825–946,1553–1610,1673–1769, R/decisions.md:14–15
- Dependencies — Vector schema and publication, Candidate selection contract
- Contract — replaceFileSymbols and insertBatch share textHash, resolveMisses, publish and releaseUnreferenced. Backfill returns one representative per hash. vecSearchSymbols resolves the returned query route.
- Acceptance — Ten roots with equal text cause one inference and vector. Race two replacements, purge nine then the last, change text mid-flight, recover after outage. Assert scoped and unscoped symbol IDs and fingerprints.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/code-symbol.store.spec.ts libs/backend/memory-curator/src/lib/code-vector-keys.spec.ts libs/backend/memory-curator/src/lib/code-vector-backfill.spec.ts`

#### Candidate selection

Required Skills: typescript-advanced-types

- Write set — `M/scoped-vector-search.ts`, `M/scoped-vector-search.spec.ts`, `+M/vector-storage-comparison.spec.ts`
- Read set — M/scoped-vector-search.ts:33–108, M/code-symbol.store.ts:1553–1610, R/decisions.md:14–15
- Dependencies — Vector schema and publication
- Contract — Accept validated handles. Memory prefilters eligible chunks. Code prefilters vector IDs and expands to eligible symbol rowids before final limit. Add disposable paired float/int8 comparison.
- Acceptance — Out-of-scope nearest hits cannot starve scoped results. Verify shared-hash fan-out and stable ties. Record comparison procedure, native support, recall, time and space as specified above.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/scoped-vector-search.spec.ts libs/backend/memory-curator/src/lib/vector-storage-comparison.spec.ts`

#### Memory publication

Required Skills: typescript-advanced-types

- Write set — `M/memory.store.ts`, `M/memory.store.spec.ts`, `M/memory.store.ownership.spec.ts`, `+M/memory-vector-backfill.ts`, `+M/memory-vector-backfill.spec.ts`
- Read set — M/memory.store.ts:450–499,632–733,1500–1577, H/memory-rpc.handlers.ts:445–462
- Dependencies — Vector schema and publication, coordinator API signature only
- Contract — Embed documents locally, preserve ownership, dirty-mark mutations, expose keyset snapshots and conditional publish. Delegate manual rebuild to the same coordinator, retaining {rebuiltFts,rebuiltVec}.
- Acceptance — Delete or reuse a rowid mid-batch, modify text, cross owner boundaries and retry. No stale publish. Manual failure stays observable and owned/unowned FTS remain correct.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory.store.spec.ts libs/backend/memory-curator/src/lib/memory.store.ownership.spec.ts libs/backend/memory-curator/src/lib/memory-vector-backfill.spec.ts`

#### Graph and health

Required Skills: typescript-advanced-types

- Write set — `M/memory-graph.ts`, `M/memory-graph.spec.ts`, `M/diagnostics.service.ts`, `M/diagnostics.service.spec.ts`, `M/diagnostics.types.ts`
- Read set — M/memory-graph.ts:34–36,210–307, M/diagnostics.service.ts:31–33,101–166, M/diagnostics.types.ts:37–40
- Dependencies — Vector schema and publication, Shared code storage
- Contract — Read one pinned local space for semantic edges. Preserve physical counts and compare eligible distinct-key coverage, with missing-reference detection.
- Acceptance — Valid 768-d graph edges survive, malformed and wrong-generation vectors are ignored. Shared hashes are healthy. An orphan or missing physical vector is detected.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-graph.spec.ts libs/backend/memory-curator/src/lib/diagnostics.service.spec.ts`

#### Memory retrieval and rerank

Required Skills: typescript-advanced-types

- Write set — `M/memory-search.service.ts`, `M/memory-search.service.spec.ts`, `M/memory-search.budget.spec.ts`, `M/memory-rerank.ts`, `M/memory-rerank.spec.ts`
- Read set — M/memory-search.service.ts:234–279,451–497,560–604,738–768,1111–1125, M/memory-rerank.ts:13–70, M/search-deadline.ts:19–59
- Dependencies — Candidate selection, Provider contracts and registry
- Contract — Use a scoped query result in both search paths. Replace concrete reranker checks with IReranker capability. Key caches by route and preserve degraded flags. Bound pair count and retain tail.
- Acceptance — Test limits 1, 20 and >24, 1,000 ms floor, 200 ms reserve, unavailable capability, same-dimension switch, partition isolation, no stale or partial cache hits.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-search.service.spec.ts libs/backend/memory-curator/src/lib/memory-search.budget.spec.ts libs/backend/memory-curator/src/lib/memory-rerank.spec.ts`

#### Worker routing

Required Skills: typescript-advanced-types

- Write set — `M/search-worker.protocol.ts`, `M/search-worker.client.ts`, `M/search-worker-runtime.ts`, `M/search-worker-host-embedder.ts`, `M/search-worker-host-calls.ts`, `M/search-worker-host-calls.spec.ts`
- Read set — M/search-worker.protocol.ts:16–33,94–171, M/search-worker.client.ts:155–161,428–457, M/search-worker-runtime.ts:201–218,338–347, M/search-worker-host-embedder.ts:48–88, M/search-worker-host-calls.ts:75–111,146–190
- Dependencies — Provider contracts and registry, Memory retrieval and rerank
- Contract — Bind request ID, scope, input type, remaining budget and returned route to host calls. Validate wire shapes. Replace concrete checks for availability, warmup and rerank. Preserve concurrency and local-only worker initialization.
- Acceptance — Concurrent scopes cannot share a cache entry or spoof a request. Reject late/wrong-width results, expiry and busy rerank. Test fake capability implementations and old local calls.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/search-worker-host-calls.spec.ts`

#### Coordinator and registration

Required Skills: typescript-advanced-types

- Write set — `+M/reembed-coordinator.ts`, `+M/reembed-coordinator.spec.ts`, `M/di/register.ts`, `M/di/tokens.ts`, `M/../index.ts`, `M/di/register.spec.ts`
- Read set — M/di/register.ts:50–101,190–205, M/di/tokens.ts:42–48, M/retention/retention-run-budget.ts:67–95, M/retention/memory-retention.service.ts:187–190, M/../index.ts:129–152,197
- Dependencies — Registry services, backfill module signatures, Local inference
- Contract — Register one coordinator with start, ensure, retry, snapshot, change subscription and dispose. Depend on backfill functions and connection, never on stores that call ensure. Export via memory-curator barrel. Own job state machine and local query resolver.
- Acceptance — Exercise crash after each commit, duplicate startup, empty sources, lease expiry, dirty writes, governor timeout/resume and shutdown. DI resolves without a cycle and no read-only worker schedules writes.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts libs/backend/memory-curator/src/lib/di/register.spec.ts`

#### Progress state

Required Skills: typescript-advanced-types

- Write set — `M/embedder/embedder-status.service.ts`, `M/embedder/embedder-status.service.spec.ts`, `S/rpc/rpc-persistence.types.ts`
- Read set — M/embedder/embedder-status.service.ts:16–35,34–120,139–155, S/rpc/rpc-persistence.types.ts:121–155, S/messages/payload-map.ts:196–198,498–499
- Dependencies — Coordinator and registration, Local inference
- Contract — Project immutable status with optional reembed and download target. Subscribe by progress capability, include latest job on status, route retry and release subscriptions.
- Acceptance — Ready, download and job states coexist. Late progress cannot reverse completion, errors are sanitized, missing optional coordinator works.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/embedder/embedder-status.service.spec.ts` then `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`

#### Host startup and pushes

Required Skills: typescript-advanced-types

- Write set — `T/boot-thoth-runtime.ts`, `T/diagnostics.ts`, `C/bootstrap/wire-thoth-push-bridges.ts`, `+T/reembed-bridge.spec.ts`
- Read set — T/boot-thoth-runtime.ts:265–292,425–446, T/diagnostics.ts:47–71, C/bootstrap/wire-thoth-push-bridges.ts:104–115,162–185, apps/ptah-electron/src/activation/boot-heavy-services.ts:264–278
- Dependencies — Progress state, Coordinator and registration
- Contract — Start after migrations, attach disposal to host lifetime, preserve both explicit projections. CLI startup must safely skip unavailable facilities.
- Acceptance — Boot returns before work, duplicate bridge installation emits once, shutdown aborts, missing factory is safe. Check CLI serializer by focused type check.
- Verify — `npx jest --config libs/backend/thoth-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/thoth-runtime/src/lib/reembed-bridge.spec.ts` then `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`

#### Progress RPC

Required Skills: typescript-advanced-types

- Write set — `H/embedder-rpc.handlers.ts`, `H/embedder-rpc.handlers.spec.ts`
- Read set — H/embedder-rpc.handlers.ts:35–80, S/rpc/rpc-persistence.types.ts:121–155, H/memory-rpc.handlers.ts:445–462
- Dependencies — Progress state
- Contract — Keep embedder:status nonthrowing and retry response compatible. Explicitly project safe fields identical to the push shape.
- Acceptance — Assert cold, retry, unavailable and active snapshots. Compare projection to expected push fixture and exclude raw failure details.
- Verify — `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/embedder-rpc.handlers.spec.ts`

#### Memory progress UI

Required Skills: angular-developer, frontend-design, tailwind-css-patterns

- Write set — `A/advanced-settings.component.ts`, `+A/memory-index-progress.component.ts`, `+A/memory-index-progress.component.spec.ts`, `+A/memory-index-status.service.ts`, `+A/memory-index-status.service.spec.ts`
- Read set — A/advanced-settings.component.ts:48–51,86–107,193–224, libs/frontend/memory-curator-ui/src/lib/services/vec-embedder-recovery.service.ts:34–113, S/messages/message-constants.ts:334–335
- Dependencies — Progress RPC, Host startup and pushes
- Contract — Subscribe then hydrate, reconcile sequence, tear down on destroy. Render only inside memory-upkeep and preserve deferred loading.
- Acceptance — Test pre-mount events, stale snapshot, zero totals, failure/retry and teardown. Coordinator verifies PR 4 scenarios in both Electron themes.
- Verify — `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/memory-index-progress.component.spec.ts libs/frontend/chat/src/lib/settings/memory-index-status.service.spec.ts`

### PR 5 — Workspace providers and fallback

#### Provider wire contract

Required Skills: typescript-advanced-types

- Write set — `S/rpc/rpc-persistence.types.ts`, `S/rpc.types.ts`, `+S/rpc/embedding-settings.contract.spec.ts`
- Read set — S/rpc/rpc-persistence.types.ts:121–155, S/rpc.types.ts:884–888,2967–2977,4348–4351, libs/shared/src/index.ts:19–20,100–101
- Dependencies — PR 4 status
- Contract — Add the three typed methods above to method map and registry. Include opaque workspace revision on all writes. Separate config, secret ingress and safe responses.
- Acceptance — Contract fixtures cover all provider kinds, local default, revision conflict and non-secret snapshots. Registry includes only intended new methods.
- Verify — `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/embedding-settings.contract.spec.ts`

#### Secret slot

Required Skills: typescript-advanced-types

- Write set — `K/provider-key-slots.ts`, `K/provider-key-slots.spec.ts`
- Read set — K/provider-key-slots.ts:4–75, libs/backend/vscode-core/src/services/auth-secrets.service.ts:82–109,262–326, R/research-report.md:193–197
- Dependencies — PR 4
- Contract — Register embedding. and derive validated slots for native and endpoint-specific compatible credentials.
- Acceptance — Save, rotate and delete leave isSdkAuthSecretKey false. Ordinary SDK identities still match. Distinct compatible destinations have distinct slots.
- Verify — `npx jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/provider-key-slots.spec.ts`

#### Workspace persistence

Required Skills: typescript-advanced-types

- Write set — `+P/migrations/0099_embedding_workspace.ts`, `P/migrations/index.ts`, `P/migration-runner.spec.ts`, `P/vector-index-schema.service.ts`, `P/vector-index-schema.service.spec.ts`, `P/../index.ts`
- Read set — P/migrations/index.ts:615–630, P/migration-runner.ts:254–320, P/migrations/0019_memory_chunks_vec_cleanup.ts:13–18, R/decisions.md:8–14
- Dependencies — PR 4 registry and publication
- Contract — Next free version after PR 4. Add workspace selection and consent fields. Allocate extra per-kind vec0 tables, delete triggers and cleanup via registry-only names.
- Acceptance — Upgrade retains local vectors. Switch 768→1536→768 and equal-width provider change without mixing. Concurrent roots, trigger cleanup, invalid widths and restart covered.
- Verify — `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migration-runner.spec.ts libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts`

#### Consent and endpoint policy

Required Skills: typescript-advanced-types

- Write set — `+M/providers/workspace-embedding-settings.ts`, `+M/providers/workspace-embedding-settings.spec.ts`, `+M/providers/embedding-endpoint.ts`, `+M/providers/embedding-endpoint.spec.ts`
- Read set — H/memory-rpc.handlers.ts:200–203,217–263,629–633, K/provider-key-slots.ts:33–75, R/context.md:57–63
- Dependencies — Workspace persistence, Provider wire contract, Secret slot
- Contract — Implement read, compare-and-set configure, authorize and revoke. Normalize endpoint and pin connection targets. Supply immutable authorization snapshot to job and query callers.
- Acceptance — No request before consent. Test localhost, IPv4/IPv6, lookalike domains, redirects, private DNS answers, rebinding, stale saves, root switches, imported values, revocation during inference and restart.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.spec.ts libs/backend/memory-curator/src/lib/providers/embedding-endpoint.spec.ts`

#### HTTP transport and compatible adapter

Required Skills: typescript-advanced-types

- Write set — `+M/providers/embedding-http.ts`, `+M/providers/embedding-http.spec.ts`, `+M/providers/openai-compatible.ts`, `+M/providers/openai-compatible.spec.ts`, `+M/providers/provider-response.ts`, `+M/providers/provider-response.spec.ts`
- Read set — M/search-deadline.ts:19–59, M/memory-rerank.ts:13–70, P/embedder/embedder.interface.ts:12–32, R/decisions.md:8–10
- Dependencies — Consent and endpoint policy, Secret slot
- Contract — Submit bounded abortable JSON from main with an authorized connection and just-in-time key. Decode validated indexed arrays and normalize. Compatible adapter implements embedding only.
- Acceptance — Mock Ollama, LM Studio, OpenAI and Mistral shapes, keyless loopback, no duplicated /v1, shuffled indices, mismatched dimension, oversized responses, 429, abort and sanitized failures.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/providers/embedding-http.spec.ts libs/backend/memory-curator/src/lib/providers/openai-compatible.spec.ts libs/backend/memory-curator/src/lib/providers/provider-response.spec.ts`

#### Native adapters

Required Skills: typescript-advanced-types

- Write set — `+M/providers/voyage.ts`, `+M/providers/voyage.spec.ts`, `+M/providers/cohere.ts`, `+M/providers/cohere.spec.ts`, `+M/providers/jina.ts`, `+M/providers/jina.spec.ts`
- Read set — M/memory-rerank.ts:17–24, P/embedder/embedder.interface.ts:12–32, R/research-report.md:134–135,175–181, R/decisions.md:8–10
- Dependencies — HTTP transport and compatible adapter
- Contract — Each adapter implements fixed-space embedding and IReranker with explicit native model, task and index mapping. Use shared validation and abort propagation.
- Acceptance — Fixture tests per vendor cover both input types, batch limits, score ordering, invalid IDs, 429, malformed data and teardown. No test uses a real API credential.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/providers/voyage.spec.ts libs/backend/memory-curator/src/lib/providers/cohere.spec.ts libs/backend/memory-curator/src/lib/providers/jina.spec.ts`

#### Provider router and deadline policy

Required Skills: typescript-advanced-types

- Write set — `+M/providers/embedding-provider-router.ts`, `+M/providers/embedding-provider-router.spec.ts`, `M/di/register.ts`, `M/di/tokens.ts`, `M/../index.ts`, `M/di/register.spec.ts`
- Read set — M/di/register.ts:18–32,68–101, M/search-deadline.ts:19–59, M/search-worker-host-calls.ts:75–111,146–190, M/memory-rerank.ts:32–70
- Dependencies — Native adapters, Consent and endpoint policy
- Contract — Bind the scoped resolver in main. Keep local singleton. Resolve workspace policy and secrets through optional host services. Return actual route with query and separate degradation outcome for rerank.
- Acceptance — Clock-controlled timeout, offline, key missing, 401 and 429 fall back within the original deadline. No second timeout budget or wrong-namespace publish. Minimal CLI/VS Code containers still resolve.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/providers/embedding-provider-router.spec.ts libs/backend/memory-curator/src/lib/di/register.spec.ts`

#### BYO ingestion and catch-up

Required Skills: typescript-advanced-types

- Write set — `M/reembed-coordinator.ts`, `M/reembed-coordinator.spec.ts`, `M/memory.store.ts`, `M/code-symbol.store.ts`, `+M/providers/workspace-indexing.spec.ts`, `+M/providers/workspace-vector-targets.ts`
- Read set — M/memory.store.ts:450–499,632–733,1500–1577, M/code-symbol.store.ts:608–784,922–977,1727–1769, R/decisions.md:10–14
- Dependencies — Provider router and deadline policy, Workspace persistence
- Contract — Fan out dirty jobs for local and authorized target. Reconcile both indexes on selection changes, reusing verified coverage. Abort superseded work and release revoked references. Keep document inference out of source transactions.
- Acceptance — Switch model during commit, simulate remote downtime and restart. Local sees new writes, remote resumes missing work, revoked roots stay excluded and ten authorized roots share a vector.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts libs/backend/memory-curator/src/lib/providers/workspace-indexing.spec.ts`

#### BYO search integration

Required Skills: typescript-advanced-types

- Write set — `M/search-worker-host-calls.ts`, `M/search-worker-host-calls.spec.ts`, `M/memory-search.service.ts`, `M/memory-search.budget.spec.ts`, `M/memory-rerank.ts`, `M/memory-rerank.spec.ts`
- Read set — M/search-worker-host-calls.ts:36–43,75–111,146–190, M/memory-search.service.ts:234–279,451–497,560–604,1111–1125, M/memory-rerank.ts:13–70
- Dependencies — Provider router and deadline policy, PR 4 Worker routing
- Contract — Resolve via host for both memory and code. Validate scoped rerank provenance. Return the actual local route on fallback and make partial results uncached. Code store consumes the PR 4 route unchanged.
- Acceptance — Test host bridge and direct execution, two simultaneous workspaces, same-width different models, switching mid-flight, low budget, unsupported rerank, busy gate and local failure. No remote text on ambiguous scope.
- Verify — `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/search-worker-host-calls.spec.ts libs/backend/memory-curator/src/lib/memory-search.budget.spec.ts libs/backend/memory-curator/src/lib/memory-rerank.spec.ts`

#### Settings RPC

Required Skills: typescript-advanced-types

- Write set — `H/embedder-rpc.handlers.ts`, `H/embedder-rpc.handlers.spec.ts`, `+H/embedding-settings.handlers.ts`, `+H/embedding-settings.handlers.spec.ts`
- Read set — H/embedder-rpc.handlers.ts:35–80, H/auth-rpc.handlers.ts:117–121,195–200, H/memory-rpc.handlers.ts:200–203,258–263,629–633, R/research-report.md:193–197
- Dependencies — Provider wire contract, Secret slot, BYO ingestion and catch-up
- Contract — Register dedicated handlers and validate unknown payloads. Resolve active workspace, consent, revision and dotted slots in main. Apply, revoke or retry without echoing secrets. Refresh scoped status after generic invalidation.
- Acceptance — Deny forged root, stale token, unsupported storage and malformed endpoint. Verify hasKey only, redacted exceptions, no chat reinitialization and zero calls before affirmative consent.
- Verify — `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/embedder-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.spec.ts`

#### Providers key editor

Required Skills: angular-developer, frontend-design, tailwind-css-patterns

- Write set — `A/providers/providers-settings.component.ts`, `+A/providers/embedding-key.component.ts`, `+A/providers/embedding-key.component.spec.ts`
- Read set — A/providers/providers-settings.component.ts:198–207,881–893, H/auth-rpc.handlers.ts:117–121,195–200, R/research-report.md:195–197
- Dependencies — Settings RPC
- Contract — Use existing Providers patterns for write-only save, rotate and delete against the displayed destination. Refresh key presence on entry and mutation. Keep curator chat assignments independent.
- Acceptance — Clipboard input never repopulates or persists. Clear on success, error and destroy. Check keyboard focus, long endpoint and both Electron themes.
- Verify — `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/embedding-key.component.spec.ts`

#### Workspace provider UI

Required Skills: angular-developer, frontend-design, tailwind-css-patterns

- Write set — `A/advanced-settings.component.ts`, `+A/embedding-provider.component.ts`, `+A/embedding-provider.component.spec.ts`, `+A/embedding-settings.service.ts`, `A/memory-index-status.service.ts`, `A/memory-index-status.service.spec.ts`
- Read set — A/advanced-settings.component.ts:48–51,193–224, S/rpc/rpc-persistence.types.ts:121–155, R/context.md:57–63
- Dependencies — Settings RPC, PR 4 Memory progress UI
- Contract — Render one selection in memory-upkeep, endpoint, models, dimension, workspace warning, affirmative opt-in and revocation. Use typed signals and scoped refresh on pushes. Show effective local fallback and reuse migration progress.
- Acceptance — Test local default, localhost without warning, changed destination resetting consent, key missing, cancel, revoke, stale response, offline fallback and ready transition. Coordinator verifies all PR 5 scenarios in light/dark Electron.
- Verify — `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/embedding-provider.component.spec.ts libs/frontend/chat/src/lib/settings/memory-index-status.service.spec.ts`

## Lane-introduced constraints

- The proposed initial settings are a 120 s download inactivity timeout, 10 min absolute cap, 256-row hash pages, 32-text inference batches, 5 s governor defer, four progress updates per second, 30 s background HTTP timeout and a 1 s interactive fallback reserve. Tune against measured latency, responsiveness and WAL pressure. The existing 200 ms return reserve stays intact.
- Start with float32 storage, 32–4096 validated dimensions and a proposed 0.98 overlap threshold for the optional int8 experiment. No storage compression rollout or Matryoshka truncation is required to obtain D10 sharing.
- Keep local coverage current alongside BYO. This spends additional local CPU and disk to make fallback useful. Prefer local for mixed scopes. Restrict remote endpoints to validated public HTTPS or loopback, with no redirects. Bind compatible keys to endpoint identity and consent to the exact workspace configuration.
- Proposed authoring choices include the Memory upkeep disclosure, additive status DTO, explicit registry leases, dirty work table and two next-free migration slots. Keep static DDL in migrations and variable-width vec DDL in a validated runtime service. No additional dependency or renderer polling loop is planned.

## Decisions

| Decision | Alternatives and evidence | Reversible |
|---|---|---|
| Shared normalized CLS ModernBERT pair and 30 min idle | D5, D11 and research §4 favor ~294 MB q8 over separate code weights or a short idle cycle. | Yes, model changes require rebuilding. |
| D10 canonical text hash plus namespace keys | Rowid donors save computation but duplicate blobs. D10 and M/code-symbol.store.ts:616–660 show the storage multiplier. Full-width int8 is the preferred compression experiment over unverified prefix truncation. | Yes, derived tables can be rebuilt from source text. |
| One table per kind and space plus persistent local coverage | A single rebuilt global pair conflicts with D6, concurrent workspace selections and bounded fallback. Existing vec0 widths are fixed in P/migrations/0007_fix_vec0_rowid.ts:7–10. | Yes, with a new schema migration. |
| Separate backfill from parsing and file indexing | Persisted code text and chunk text allow resumable distinct-key work. Indexing file counters would misstate D10 progress. Existing status push reaches both hosts. | Yes, additive wire fields. |
| Main-host adapters, dotted slots and scoped consent | D4/D6 and research §5.7 exclude dot-free SDK slots. Native adapters support hosted reranking. Generic compatible endpoints get local rerank. One provider drives both stores. | Yes, disable BYO or revoke consent. Previously transmitted data cannot be recalled. |
| Fixed provider plus capability-based host routing | M/search-worker.client.ts:155–161,456–457 and M/search-worker-host-calls.ts:97–175 hardwire concrete clients and initial dimensions. A request-pinned route prevents stale cache and dimension races. | Yes, internal contract with paired worker changes. |

## Open questions

None requiring a new user decision. The existing implementation approval gate in decisions.md:6,15 remains in force.
