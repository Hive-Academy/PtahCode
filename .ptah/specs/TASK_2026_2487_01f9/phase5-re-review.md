# Phase 5 Re-Review — `TASK_2026_2487_01f9` (PR 5 Fix Commit `4a02e26fd1`)

## Verdict

- **Verdict:** **APPROVED**
- **Blocking defects:** 0
- **Non-blocking defects:** 6 (3 moderate, 3 minor)
- **Scope reviewed:** `git diff HEAD~1..HEAD -- libs apps` (commit `4a02e26fd1`, 33 code/spec files) against `phase5-code-logic-review.md` and `phase5-fix-report.md`, plus surrounding host files (`electron-secret-storage.ts`, `cli-secret-storage.ts`, `vector-index-registry.ts`, `code-vector-keys.ts`, `ipc-bridge.ts`, `workspace-authorization.ts`, `reembed-coordinator.ts`).

Both blocking findings (B1, B2), all 4 serious findings (S3–S6), and all 7 moderate/minor findings (M1–M7) are verified closed. No blocking defects were introduced by the fix commit. Six verified non-blocking edge-case defects remain and are recorded below for optional follow-up.

---

## Disposition of prior findings

| ID | Status | Verification summary |
| --- | --- | --- |
| **B1** | **CLOSED** | `0099_embedding_workspace.ts` keys rows by `realpathSync.native(root)` and stores `source_root` + `directory_id` (`stat.dev + ':' + stat.ino`). `consent_digest` binds `canonical`, `identity`, `source`, destination, and `revision`. `readSelection` verifies both requested and stored `source_root` against the live directory (`canonical` + `identity` + `row.directory_id`), failing closed to `local` on missing paths, retargeted links, or replaced directories. `router.current` rechecks before dispatch and publication. `EmbeddingSettingsHandlers.active()` rotates `token` when `canonical` or `identity` changes; revoking via either alias updates the single canonical row and refreshes both `previous.root` and `root`. |
| **B2** | **CLOSED** | `EmbeddingSettingsHandlers` calls `secrets.setProtectedProviderKey?.()` only, rejecting missing/false results with `StorageUnavailable` (`RpcUserError`). `registerExtensionContextShim` exposes `secrets.storeProtected` requiring `secretStorage.getStorageBackend?.() === 'protected'` and delegating to `secretStorage.storeProtected` (never falling back to `store()`). `ElectronSecretStorage` rejects `unavailable`, `basic_text`, and `unknown`, and double-checks `'protected'` before and after `safeStorage.encryptString`. `CliSecretStorage` omits `getStorageBackend` and fails closed. `AuthSecretsService.setProtectedProviderKey` permits `storage.store` only when native `this.context.extension` is present. |
| **S3** | **CLOSED** | `SearchWorkerClient` records `reply.fallbackRoute ?? reply.binding?.route` in `slot.embeddedRoute` (`search-worker.client.ts:636-639`). `MemorySearchService` distinguishes `localFallback = degraded && route.selectionRevision === 0`, clears `degraded` while keeping `partial = true` (uncached), and runs local rerank within the original deadline (`memory-search.service.ts:581-618, 751-758`). |
| **S4** | **CLOSED** | `embeddingBatches` validates all items eagerly before the first POST (`embedding-http.ts:162-192`). `planPage` skips empty / >80,000-byte rows and legacy hash mismatches (`workspace-vector-targets.ts:194-210`). `processPage` sends one batch per lease, commits vectors in a separate `registry.publish` from cursor/dirty checkpointing, checks `live(row)` per row under the write lock so unchanged siblings are kept, caches one uncommitted batch per router in `unpublished` WeakMap across transient publish deferral, and throws on deferral/source-change so `ReembedCoordinator` applies `IDLE_MS` (30 s) backoff (`workspace-vector-targets.ts:212-364`). |
| **S5** | **CLOSED** | `pinEmbeddingEndpoint` validates every DNS answer and returns all unique validated literals (`embedding-endpoint.ts:123-141`). `postJson` tries each pinned literal under one deadline with `signal.throwIfAborted()` + `beforeDispatch?.()` per attempt, failing over only on pre-connect errors (`syscall === 'connect'` + `ECONNREFUSED`/`ENETUNREACH`/`EHOSTUNREACH`) without ever replaying an HTTP response (`embedding-http.ts:89-132`). |
| **S6** | **CLOSED** | `snapshot()` derives `effectiveProvider` from live `selectedEmbeddingRoute(..., 'memory') || selectedEmbeddingRoute(..., 'code')`, ignores expired backoff states (`state.until > Date.now()`), and maps `reembed.reasonCode` (`rate-limited` → `busy`, `timeout` → `offline`, others → `failed`). `retry()` resolves the active workspace via `this.active()` and refreshes `auth.root`; `EmbedderRpcHandlers.handleRetry()` treats workspace resume as `ok: true` independently of local model state (`embedding-settings.handlers.ts:161-212`, `embedder-rpc.handlers.ts:115-147`). |
| **M1** | **CLOSED** | All 7 `CodeSymbolStore.changed` paths pass `workspace_root`; `queueWorkspaceVectors` scopes code dirty entries to `auth.root === root` (`code-symbol.store.ts:432-445`, `workspace-vector-targets.ts:35-65`). |
| **M2** | **CLOSED** | `embedder:key` refreshes `root` plus every authorized workspace in `embeddingSelections(this.db)` matching the normalized key slot (`embedding-settings.handlers.ts:261-265`). |
| **M3** | **CLOSED** | `MemoryStore.restoreQuarantined` uses `RETURNING id` and queues restored chunk IDs via `queueWorkspaceVectors` inside the transaction (`memory.store.ts:1508-1531`). |
| **M4** | **CLOSED** | `sanitized()` throws coded `RpcUserError(..., 'INVALID_PARAMS')`, keeping expected refusals out of unexpected-error/Sentry paths (`embedding-settings.handlers.ts:76-92`). |
| **M5** | **CLOSED** | `HostBridgeEmbedder` and `SearchWorkerHostCalls` allow bound `selectionRevision > 0` rerank calls to reach `router.reranker(partition)` even without a local reranker (`search-worker-host-embedder.ts:133-137, 203`, `search-worker-host-calls.ts:179-185`). |
| **M6** | **CLOSED** | `planPage` skips `textHash(row.text) !== row.text_hash` so cursor advances past legacy mismatched rows without publishing wrong hashes (`workspace-vector-targets.ts:200-201`). |
| **M7** | **CLOSED** | `ReplayRecorder.recordRpcCall` and `recordRpcResult` return immediately on `method === 'embedder:key'` or `methodFallback === 'embedder:key'` before `cloneJson` or any property access (`apps/ptah-electron/src/replay/replay-recorder.ts:322-375`). |

---

## Audit of requested areas

1. **Consent identity on network drives, case-insensitive filesystems, and Windows:**
   - Local POSIX, macOS APFS/HFS+ (`F_GETPATH`), and Windows local NTFS (`GetFinalPathNameByHandleW`) canonicalize symlinks, junctions, drive letter case, and on-disk path case cleanly; missing/replaced directories and retargeted links fail closed.
   - Network drives where `stat.dev` changes on remount (NFS/SMB/FUSE) fail closed to `local` (safe, requires re-consent).
   - Verified non-blocking edge cases: Linux case-insensitive mounts & Windows UNC server/share casing (Defect #1), filesystems returning `stat.ino === 0n` / bare Windows UNC share roots breaking read-only `embedder:settings` (Defect #2), and alias-path job lookups in `MemorySearchService` (Defect #3).
2. **Billing and checkpoint logic:**
   - Verified clean. Every `processPage` exit path releases the exact active lease `sequence` (either via `processPage`'s `finally` or `pendingWorkspacePage`'s `finally`). Eager `embeddingBatches` validation prevents partial-batch throws after billing. Worst-case 6× JSON escaping on 80,000-byte batches (`480,000` bytes) stays below `MAX_REQUEST` (`524,288` bytes). Separating vector `publish` from cursor/dirty checkpoint ensures stale dirty revisions or concurrent row edits never roll back already-paid unchanged vectors, and `unpublished` recovers paid survivors across transient lease deferral without reusing vectors across revisions/namespaces/generations.
3. **Address failover:**
   - Verified clean for standard dual-stack hosts (both `http` and `https` emit `syscall: 'connect', code: 'ECONNREFUSED'` on refused literal connections; HTTP errors never fail over; single DNS lookup; `beforeDispatch` and `signal` rechecked per literal).
   - Minor non-blocking gap: IPv6-disabled Linux hosts/containers emitting `EADDRNOTAVAIL`/`EAFNOSUPPORT` on `::1` (Defect #5).
4. **Recorder redaction:**
   - Verified clean. `embedder:key` is excluded before `cloneJson` and before reading `params` / `paramsFallback` on both `recordRpcCall` and `recordRpcResult`, `recordPush` excludes `rpc:response`, and production builds strip the recorder entirely.

---

## Verified defects (all non-blocking)

### 1. Case-insensitive mounts where `realpathSync.native` preserves input casing bypass alias lookup and revocation

- **Severity:** Moderate
- **Blocking:** NO
- **File:** `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts:64-75, 114-121, 238-241`, `libs/backend/persistence-sqlite/src/lib/migrations/0099_embedding_workspace.ts:5`
- **Scenario:** `embedding_workspace` keys rows strictly on binary `workspace_root = directory.canonical` and `readSelection` queries only `WHERE workspace_root = directory.canonical`. On Linux case-insensitive mounts (WSL `/mnt/c/...`, CIFS/SMB, NTFS-3g, VFAT/exFAT, ext4 `casefold`), POSIX `realpath(3)` preserves the caller's letter case (`realpathSync.native('/mnt/c/Work/Repo') !== realpathSync.native('/mnt/c/work/repo')`) even though both resolve to the identical `directory_id` (`dev:ino`). The same happens for Windows UNC server/share casing (`\\SERVER\Share\Repo` vs `\\server\share\Repo`) where `GetFinalPathNameByHandleW` preserves the caller's server/share casing. If a user consents under one casing and later opens the same directory under another casing, Settings displays `"Built-in local model"`, and revoking from that spelling inserts a separate `provider_id = 'local'` row while the original hosted row remains active in `selections(db)`. (Standard macOS APFS/HFS+, Windows local NTFS `C:\...`, and case-sensitive Linux filesystems are unaffected.)

### 2. Filesystems reporting `stat.ino === 0n` break read-only `embedder:settings` even for local-only users; bare Windows UNC share roots fail `resolve(root) !== root`

- **Severity:** Moderate
- **Blocking:** NO
- **File:** `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts:64-75`, `libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:121-126`, `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:22-32`
- **Scenario:**
  1. `embeddingDirectory()` returns `undefined` when `!stat.ino` (which occurs on some WebDAV, SMB1, and virtual/FUSE network mounts). While failing closed for hosted BYO authorization/configuration is appropriate, `EmbeddingSettingsHandlers.active()` requires `embeddingDirectory(root)` unconditionally even on read-only `embedder:settings`, causing Settings to throw `RpcUserError('Embedding settings unavailable or outdated')` for local-only users on such workspaces.
  2. On Windows, `path.win32.resolve('\\\\server\\share')` returns `'\\\\server\\share\\'` (`!== '\\\\server\\share'`). If a mapped drive root (`Z:\`) resolves via `realpathSync.native` to a bare UNC share root without a trailing backslash, `selections(db)` passes stored `workspace_root` back into `authorize()` → `embeddingDirectory()`, where `resolve(root) !== root` rejects it.

### 3. `MemorySearchService` looks up `embedding_index_jobs` by `partition.root` instead of `auth.root`, degrading alias-path searches

- **Severity:** Moderate
- **Blocking:** NO
- **File:** `libs/backend/memory-curator/src/lib/memory-search.service.ts:341-348, 743-758`
- **Scenario:** `selectedRoute()` (`workspace-embedding-settings.ts:197`) looks up the index job using `auth.root` (the stored `source_root`, e.g., `/work/link` or Windows `c:\Repo`). However, `MemorySearchService.vecSearchInner` (`memory-search.service.ts:743-746`) and `MemorySearchService.indexVersion` (`memory-search.service.ts:345-348`) query `registry.job(route.namespaceId, partition.root)` using the caller's path spelling (e.g., `/work/real` or `C:\Repo`). When a search runs via an alias spelling that differs from `source_root`, `selectedRoute` returns the BYO route, but `registry.job(...)` returns `null`, setting `degraded = true` (with `localFallback = false`), silently skipping reranking and preventing cache hits.

### 4. `HostBridgeEmbedder.reranker()` attempts host rerank on BYO providers without `rerankModel` (and on local fallback) when `canRerank === false`

- **Severity:** Minor
- **Blocking:** NO
- **File:** `libs/backend/memory-curator/src/lib/search-worker-host-embedder.ts:133-137, 203-204`, `libs/backend/memory-curator/src/lib/search-worker-host-calls.ts:252-253`, `libs/backend/memory-curator/src/lib/memory-search.service.ts:602-618`
- **Scenario:**
  1. When the local embedder cannot rerank (`canRerank === false`) and a workspace uses a BYO provider without a `rerankModel` (e.g. `openai-compat` or Voyage with embedding only), `HostBridgeEmbedder.reranker()` returns `this` solely because `route.selectionRevision > 0`. `searchRichInner` dispatches a worker `rerank` IPC call that fails in `SearchWorkerHostCalls` with `'No reranker'`, causing `rerankFused` to log a warning and mark `degraded = true`, disabling caching for every search.
  2. On `localFallback === true` with `canRerank === false`, `memory-search.service.ts:602-605` checks `isReranker(this.embedder)` (always `true` for `HostBridgeEmbedder` because it defines `.rerank`), triggering `'host reranker unavailable'` warnings on every fallback search.

### 5. `postJson` address failover omits `EADDRNOTAVAIL` / `EAFNOSUPPORT` on IPv6-disabled Linux hosts

- **Severity:** Minor
- **Blocking:** NO
- **File:** `libs/backend/memory-curator/src/lib/providers/embedding-http.ts:122-129`
- **Scenario:** On Linux hosts/containers with IPv6 disabled (`net.ipv6.conf.lo.disable_ipv6=1` or `ipv6.disable=1`) whose `/etc/hosts` still lists `::1 localhost`, Node's `dns.lookup('localhost', { all: true })` returns `['::1', '127.0.0.1']`. Connecting to `::1` fails with `EADDRNOTAVAIL` (or `EAFNOSUPPORT` on socket creation), which is outside `['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH']`, aborting before trying `127.0.0.1`.

### 6. Mid-write encryption failure in `ElectronSecretStorage.storeProtected()` maps to generic RPC error text instead of `StorageUnavailable`

- **Severity:** Minor
- **Blocking:** NO
- **File:** `libs/backend/vscode-core/src/di/register-storage-shims.ts:71-81`, `libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:76-92, 255-260`
- **Scenario:** If `secretStorage.getStorageBackend()` returns `'protected'` at line 75 and `ElectronSecretStorage.storeProtected()` then throws `'Protected secret encryption failed'` / `'Protected secret storage is unavailable'` (e.g., keychain locks mid-write), the error rejects out of `setProtectedProviderKey` rather than returning `false`, so `sanitized()` throws `'Embedding settings unavailable or outdated'` instead of the keychain-specific `StorageUnavailable` message. No plaintext is persisted, no secret leaks, and the Angular UI still displays its keychain guidance message.

---

## Verification run (isolated temp `HOME`, no network calls, no `~/.ptah` writes)

- **Focused Jest suites (14 suites, 294 tests passed, 0 failed):**
  - `memory-curator`: 8 suites, 230 tests (`code-symbol.store.spec.ts`, `memory-search.budget.spec.ts`, `embedding-endpoint.spec.ts`, `embedding-http.spec.ts`, `embedding-provider-router.spec.ts`, `workspace-embedding-settings.spec.ts`, `workspace-indexing.spec.ts`, `search-worker.client.spec.ts`)
  - `rpc-handlers`: 2 suites, 15 tests (`embedding-settings.handlers.spec.ts`, `embedder-rpc.handlers.spec.ts`)
  - `vscode-core`: 1 suite, 6 tests (`embedding-secret-storage.spec.ts`)
  - `ptah-electron`: 1 suite, 23 tests (`replay-recorder.spec.ts`)
  - `chat`: 1 suite, 4 tests (`embedding-key.component.spec.ts`)
  - `persistence-sqlite`: 1 suite, 16 tests (`vector-index-schema.service.spec.ts`)
- **Focused `tsc --noEmit` (6 projects, 0 errors):**
  - `libs/backend/persistence-sqlite/tsconfig.lib.json`
  - `libs/backend/vscode-core/tsconfig.lib.json`
  - `libs/backend/memory-curator/tsconfig.lib.json`
  - `libs/backend/rpc-handlers/tsconfig.lib.json`
  - `libs/frontend/chat/tsconfig.lib.json`
  - `apps/ptah-electron/tsconfig.app.json`
