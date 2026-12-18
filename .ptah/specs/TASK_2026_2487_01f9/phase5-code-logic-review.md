# Code Logic Review — `TASK_2026_2487_01f9` (PR 5: Workspace BYO Embedding & Rerank Providers)

## Summary

| Metric              | Value                                |
| ------------------- | ------------------------------------ |
| Overall score       | 5/10                                 |
| Assessment          | NEEDS_REVISION                       |
| Verdict             | REVISE                               |
| Blocking issues     | 2                                    |
| Serious issues      | 4                                    |
| Moderate issues     | 6                                    |
| Failure modes found | 8                                    |

**Scope reviewed:** `git diff adde5e9dad..HEAD -- libs apps` (67 files, +5865/-94) against [implementation-plan.md](file:///home/<user>/projects/PtahCode/.claude-worktrees/memory-models-byo-embeddings/.ptah/specs/TASK_2026_2487_01f9/implementation-plan.md) (PR 5 sections, decisions D4–D6), [decisions.md](file:///home/<user>/projects/PtahCode/.claude-worktrees/memory-models-byo-embeddings/.ptah/specs/TASK_2026_2487_01f9/decisions.md), and the four `phase5-*-report.md` files, plus surrounding host integration files (`rpc-handler.ts`, `auth-secrets.service.ts`, `electron-secret-storage.ts`, `ipc-bridge.ts`, `replay-recorder.ts`, `phase-2-libraries.ts`, `boot-thoth-runtime.ts`, `vector-index-registry.ts`, `scoped-vector-search.ts`, `code-vector-keys.ts`).

**Independent verification run (disposable `HOME`, no network calls, no `~/.ptah` writes):**
- Focused Jest suites: 17 suites, 305 tests passed across `memory-curator` (8 suites, 180 tests), `rpc-handlers` (2 suites, 11 tests), `persistence-sqlite` (2 suites, 67 tests), `platform-core` (1 suite, 22 tests), `shared` (1 suite, 7 tests), and `chat` (3 suites, 18 tests).
- Focused `npx tsc --noEmit --project <lib>/tsconfig.lib.json` passed with 0 errors across all 6 changed libraries (`shared`, `platform-core`, `persistence-sqlite`, `memory-curator`, `rpc-handlers`, `chat`).

**Score justification:** Core isolation invariants are strong — per-space vector namespaces never mix (even at identical dimensions), SSRF/DNS-pinning blocks redirects, userinfo, non-canonical IPv4, private/link-local/metadata IPv4, and IPv4-mapped/ULA/NAT64/Teredo/6to4 IPv6, rerank provenance verifies every candidate against persisted text and partition, deadlines propagate without resetting, and local-only users see no behavioral regressions. That separates this implementation from a 3–4 (foundational rework). However, 2 blocking security/privacy defects (symlinked/renamed workspace roots bypass per-workspace consent and defeat revocation; `embedder:key` does not reject plaintext/unprotected secret storage) and 4 serious functional/cost defects keep it out of 7–8 (sound).

---

## Five logic questions

### 1. How does this fail silently?

1. **Plaintext secret storage fallback succeeds without error** (`libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:203-208`, `libs/backend/vscode-core/src/services/auth-secrets.service.ts:292`, `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:127-146`): `embedder:key` calls `secrets.setProviderKey()` → `secrets.store()`, which silently writes `plain:<key>` (or Chromium `basic_text`) to `secrets.json` when OS keyring encryption is unavailable instead of rejecting the write.
2. **Symlinked or replaced directory silently uploads a different repo's text** (`libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:103`, `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts:97-118`): Consent binds only to the lexical `path.resolve()` string; repointing a symlink or replacing a directory at the same path silently sends the new repository's code and memories off-machine without new consent.
3. **UI claims `Active provider · Built-in local model` while hosted queries are actively leaving the machine** (`libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:151-152`, `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:294-299`, `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts:164`): When `memory` is `dirty` or `ready` while `code` is `embedding`/`dirty`, `selectedRoute` routes memory searches to the hosted provider, but `workspaceProgress` reports `stage !== 'ready'` and `snapshot()` reports `effectiveProvider: 'local'`.
4. **BYO query fallback silently skips reranking** (`libs/backend/memory-curator/src/lib/providers/embedding-provider-router.ts:211`, `libs/backend/memory-curator/src/lib/memory-search.service.ts:583, 601`): Returning `degraded: !!auth` causes `searchRichInner` to skip reranking completely even when local vector fallback succeeded with >1,000 ms remaining.
5. **`embedder:retry` silently does nothing for paused BYO workspaces when `this.binding` is unset or unnormalized** (`libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:164-170`): If `embedder:retry` is called before `embedder:settings` (or `getWorkspaceRoot()` differs lexically from `resolve(folder)`), `settings.retry()` is a silent no-op.
6. **Concurrent row mutation during background indexing silently discards paid vectors and retries in 50 ms** (`libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:251-279`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:461`): `registry.publish` returns `null` when `valid()` fails, throwing no error and immediately scheduling another paid request 50 ms later.

### 2. What user action produces unexpected behaviour?

1. **Opening a consented workspace via its real path after consenting via a symlink (or vice versa)** (`embedding-settings.handlers.ts:103`, `workspace-embedding-settings.ts:97-118`): The user sees "Built-in local model" (or clicks "Use built-in model and revoke access") on the real path while the symlinked path's consent row stays active and background indexing continues uploading its rows.
2. **Saving the UI's default local Ollama URL (`http://localhost:11434/v1/embeddings`) on an IPv6-first host** (`embedding-endpoint.ts:143`, `embedding-provider.component.ts:29`): When `dns.lookup('localhost', { all: true })` returns `::1` before `127.0.0.1` while Ollama binds `127.0.0.1:11434`, every request fails with `ECONNREFUSED` because `pinEmbeddingEndpoint` discards `127.0.0.1`.
3. **Editing code in a large local-only workspace while a different workspace uses BYO** (`code-symbol.store.ts:436-440`, `workspace-vector-targets.ts:34-61`): The unrelated workspace's symbol hashes are queued into every BYO workspace's dirty table, flipping their UI status from `ready` to `embedding` and `Active provider · Built-in local model`.
4. **Deleting or rotating a shared provider key (Voyage/Cohere/Jina or shared OpenAI-compatible endpoint) while multiple workspaces use it** (`embedding-settings.handlers.ts:209`): Only the currently active workspace is invalidated/refreshed; other workspaces keep paused `missing-key` state or un-aborted active providers until separately touched.
5. **Restoring quarantined memories in a BYO workspace** (`memory.store.ts:1508-1533`): Restored memories are not enqueued via `queueWorkspaceVectors`, so they stay absent from the BYO vector table until a provider configuration change bumps `selection_revision`.

### 3. What input data produces a wrong answer rather than an error?

1. **A workspace containing one empty (`""`) or >80,000-byte chunk or code symbol alongside normal rows** (`embedding-http.ts:145-148`, `workspace-vector-targets.ts:220-246`): Because `batches()` validates lazily per batch and `processPage` sends separate requests per `owner_bot_id` group, Batch 1 / Group 1 is sent and billed before Batch 2 / Group 2 throws `Invalid embedding input` / `Oversized embedding input`, discarding the paid vectors and leaving the workspace permanently stuck short of `ready` (re-billing 3× after every restart or Retry).
2. **A `code_symbols` row with a legacy/mismatched `text_hash`** (`workspace-vector-targets.ts:202-217`, `reembed-coordinator.ts:451-466`): `valid()` fails before dispatch without recording a failure in `router.failures`, stalling BYO code indexing forever on a 30 s retry loop without surfacing a failed/repaired state.
3. **A `workspace_root` passed to `embedder:settings` / `embedder:configure` through a symlinked mount** (`embedding-settings.handlers.ts:103`): Lexically distinct aliases for the same directory create independent rows in `embedding_workspace`.

### 4. What happens when a dependency fails, times out, or returns a shape it should not?

- **Hosted provider timeout / 429 / 5xx / malformed JSON / bad vector shape / wrong dimension / non-finite values**: Properly isolated. `embedding-http.ts:165-204` enforces one monotonic deadline across key lookup, DNS, all batches, and body read; `provider-response.ts:17-77` validates exact cardinality, integer unique indices, finite nonzero vectors, and normalizes outputs; `embedding-provider-router.ts:186-211` reserves 1,200 ms for local fallback + 200 ms lookup margin and switches to the local route (`selectionRevision: 0`).
- **Gap on fallback in search worker**: `search-worker.client.ts:636-637` records `reply.binding?.route` (stale BYO route) instead of `reply.fallbackRoute` (actual local route) in `slot.embeddedRoute`, which will reject any post-fallback `rerank` call at `search-worker-host-calls.ts:129-131` with `'Invalid search binding'` (currently hidden only because `memory-search.service.ts:601` skips reranking whenever `degraded === true`).
- **Gap when local reranker is unavailable**: `search-worker-host-calls.ts:179-185` and `search-worker-host-embedder.ts:238-240` reject `rerank` based on local `this.embedder` capability before consulting `router.reranker(partition)`, disabling hosted native reranking if the local reranker is absent.
- **Gap when secure storage encryption is unavailable**: `ElectronSecretStorage.store()` degrades to plaintext `plain:` storage rather than failing closed (`embedding-settings.handlers.ts:207`).

### 5. What is missing that the requirements never mentioned?

1. **Filesystem directory identity (`realpathSync` + `dev:ino`) in workspace consent binding** — required to survive symlink aliases, symlink retargeting, and directory replacement at a recycled path.
2. **Pre-dispatch page validation and per-batch commit/skip semantics for oversized or unembeddable texts** — required to guarantee bounded billing against real user repositories containing generated files or huge symbol/memory chunks.
3. **Happy-eyeballs / multi-address fallback across validated DNS literals** — required so `http://localhost:11434` works reliably on dual-stack hosts without performing a second DNS lookup.
4. **Secret-method exclusion in Electron's dev `ReplayRecorder`** — `apps/ptah-electron/src/replay/replay-recorder.ts:322-389` clones raw RPC params (including `embedder:key`'s `value`) when `__PTAH_REPLAY_RECORDER__` is enabled in dev builds (outside PR 5's read-only `apps/ptah-electron` scope; track as follow-up).

---

## Failure modes

### 1. Symlink retargeting / directory replacement sends unconsented repo text to hosted provider

- **Trigger:** User consents to a hosted provider for workspace `/work/active` (either a symlink to `/work/demo` or a directory later replaced by `/work/confidential`), then repoints the symlink or replaces the directory at the same path.
- **Symptom:** Memory and code text from the new unconsented repository are uploaded to the hosted provider on background indexing and search without prompting or requiring new consent. Opening the real target path shows "Built-in local model", masking active consent on the symlink path.
- **Evidence:** `libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:103`, `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts:60-72, 97-118, 174-190`, `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:21-31`.
- **Current handling:** Lexical `path.resolve(root) === root` check only; no `realpath` or directory `dev:ino` verification.
- **Recommendation:** Resolve canonical realpaths (`fs.realpathSync.native`) and bind `consent_digest` to canonical realpath + directory identity (`dev:ino`); fail closed to local if the path cannot be resolved or its identity no longer matches.

### 2. Unprotected plaintext API key persistence on Linux without OS keyring

- **Trigger:** User saves an embedding API key via `embedder:key` on Electron when `safeStorage.isEncryptionAvailable()` is `false` or `getSelectedStorageBackend()` is `'basic_text'`.
- **Symptom:** `embedder:key` succeeds (`{ hasKey: true }`) and writes `plain:<raw-key>` (or `basic_text` obfuscated key) to `secrets.json` on disk.
- **Evidence:** `libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:203-208`, `libs/backend/vscode-core/src/services/auth-secrets.service.ts:285-292`, `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:46-70, 127-167`.
- **Current handling:** Only checks `!this.router?.enabled || !this.secrets`; never inspects `ISecretStorage.getStorageBackend()` or calls `storeProtected()`.
- **Recommendation:** Require `secretStorage.getStorageBackend?.() === 'protected'` and write via `storeProtected()` (or fail closed with an error when protected storage is unavailable).

### 3. Worker fallback route desynchronization & dropped reranking on BYO fallback

- **Trigger:** Workspace configured for BYO hits an API failure/timeout/429 during memory search (or searches while BYO index is still building), falling back to local embeddings inside the search worker.
- **Symptom:** (a) `searchRichInner` skips reranking completely because `degraded` is `true`; (b) `SearchWorkerClient` stores the stale BYO route in `slot.embeddedRoute` instead of `reply.fallbackRoute`, so any worker `rerank` following a fallback embed is rejected by `SearchWorkerHostCalls` with `'Invalid search binding'`.
- **Evidence:** `libs/backend/memory-curator/src/lib/search-worker.client.ts:636-637`, `libs/backend/memory-curator/src/lib/search-worker-host-calls.ts:127-131, 239-245`, `libs/backend/memory-curator/src/lib/search-worker-host-embedder.ts:275-285`, `libs/backend/memory-curator/src/lib/memory-search.service.ts:582-613, 745-755`.
- **Current handling:** `slot.embeddedRoute = JSON.stringify(reply.binding?.route)` ignores `reply.fallbackRoute`; `searchRichInner` gates reranking on `!degraded`.
- **Recommendation:** Record `reply.fallbackRoute ?? reply.binding?.route` in `slot.embeddedRoute`, and treat local vector fallback as `partial` (uncached, still eligible for local reranking within remaining budget) rather than suppressing rerank.

### 4. Repeated paid API calls discarded on oversized/empty input or concurrent row edit

- **Trigger:** (a) A 32-row page contains normal texts in Group 1 / Batch 1 and one empty or >80 KB text in Group 2 / Batch 2; or (b) one row in a 32-row page is edited/deleted while the hosted embed HTTP call is in flight.
- **Symptom:** Paid vectors from Batch 1 / Group 1 (or all 31 unchanged rows) are discarded, `cursor` does not advance, and the same texts are re-sent and re-billed (up to 3× per restart/Retry for oversized rows, or every 50 ms without backoff for concurrent edits).
- **Evidence:** `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:184-281`, `libs/backend/memory-curator/src/lib/providers/embedding-http.ts:139-159, 260-274`, `libs/backend/memory-curator/src/lib/providers/embedding-provider-router.ts:131-158`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:451-466`.
- **Current handling:** Lazy validation inside `batches()` generator; single `registry.publish` after all groups; `publish() === null` returns 50 ms delay with no backoff; `failures` map is in-memory only.
- **Recommendation:** Validate all inputs in a page before sending any HTTP request, isolate/skip/truncate permanently unembeddable items instead of failing the page, publish completed sub-batches incrementally (or keep still-valid rows on partial mutation), and back off on `publish() === null`.

### 5. Localhost connection failure on IPv6-first dual-stack hosts

- **Trigger:** User configures `http://localhost:11434/v1/embeddings` (the UI default) on a host where `dns.lookup('localhost', { all: true })` returns `::1` before `127.0.0.1` while Ollama/LM Studio listens only on `127.0.0.1`.
- **Symptom:** Every request fails with `ECONNREFUSED` → `'Embedding request failed'`, pausing the local server after 3 failures.
- **Evidence:** `libs/backend/memory-curator/src/lib/providers/embedding-endpoint.ts:126-144`, `libs/backend/memory-curator/src/lib/providers/embedding-http.ts:89-118`, `libs/frontend/chat/src/lib/settings/embedding-provider.component.ts:29`.
- **Current handling:** `pinEmbeddingEndpoint` validates all DNS answers then returns only `answers[0].address`.
- **Recommendation:** Return all validated addresses from `pinEmbeddingEndpoint` and try subsequent validated literals on connection errors (`ECONNREFUSED`/`ENETUNREACH`/`EHOSTUNREACH`) within the same deadline.

### 6. Misleading `effectiveProvider: 'local'` while hosted traffic is active

- **Trigger:** A BYO workspace has `memory` in stage `ready` or `dirty` while `code` is in `embedding` or `dirty` (or vice versa, e.g., right after saving a memory or editing code in any workspace).
- **Symptom:** Searches actively send queries and rerank excerpts to the hosted provider (`selectedRoute` allows `['dirty', 'ready']`), while Settings shows `Active provider · Built-in local model`.
- **Evidence:** `libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:151-152`, `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:294-299`, `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts:164`.
- **Current handling:** `effectiveProvider` checks `reembed?.stage !== 'ready'`, which requires both indexes to be strictly `'ready'`.
- **Recommendation:** Compute `effectiveProvider` from actual live routing eligibility (`selectedRoute` ready/dirty for either index, or expose per-index readiness/fallback clearly so the UI never claims `'local'` while hosted requests are actively dispatched).

### 7. `embedder:retry` fails to unpause BYO workspace jobs

- **Trigger:** User clicks Retry after a BYO failure pauses the workspace (`until = Infinity`) when `embedder:settings` has not yet populated `this.binding`, or when `getWorkspaceRoot()` differs lexically from `resolve(folder)`, or when the local ONNX model is not warm.
- **Symptom:** `settings.retry()` does not call `coordinator.refreshWorkspace()`, or `handleRetry()` returns `ok: false` despite BYO retry succeeding; progress bar also displays `"Check the network connection."` (`reasonCode: 'offline'`) even when the real error is `'missing-key'` or `'rate-limited'`.
- **Evidence:** `libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:157-170`, `libs/backend/rpc-handlers/src/lib/handlers/embedder-rpc.handlers.ts:115-133`, `libs/frontend/chat/src/lib/settings/memory-index-progress.component.ts:22-29`.
- **Current handling:** `retry()` compares raw `getWorkspaceRoot() === this.binding.root`; `snapshot()` hardcodes `reembed.reasonCode = 'offline'`.
- **Recommendation:** Resolve the active authorized root via `this.active()` in `retry()`, factor BYO workspace retry into `handleRetry()`'s `ok` decision, and map `reembed.reasonCode` accurately (e.g., `'failed'` for auth/key/response errors, `'busy'` for rate-limit, `'offline'` only for network/timeout).

### 8. Cross-workspace code dirty queue amplification

- **Trigger:** User indexes, edits, or purges code symbols in Workspace A (even a local-only workspace) while Workspace B uses a BYO provider.
- **Symptom:** Every symbol hash from Workspace A is inserted into `embedding_index_dirty` for Workspace B, flipping Workspace B's job from `ready` to `dirty` and triggering unnecessary background drain ticks and `Active provider · Built-in local model` status flicker. (No Workspace A text is sent to Workspace B's provider because `page()` filters `WHERE workspace_root = ?`.)
- **Evidence:** `libs/backend/memory-curator/src/lib/code-symbol.store.ts:436-440`, `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:34-61`.
- **Current handling:** `queueWorkspaceVectors` ignores workspace scope for `kind === 'code'`.
- **Recommendation:** Pass `workspaceRoot` (when available, or look up affected roots) to `queueWorkspaceVectors` so only authorized workspaces matching the modified root are marked dirty (retaining cross-root cleanup only on deletion of hashes present in a BYO namespace).

---

## Blocking issues

### 1. Symlinked or replaced workspace roots bypass per-workspace hosted consent and defeat revocation

- **Severity:** Blocking (Security / Privacy)
- **Blocking:** YES
- **File:** `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts:60-72, 97-118, 174-190`, `libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:93-109`, `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:21-31`
- **Scenario:**
  1. User opens `/work/current` (a symlink to `/work/public-repo`) and enables a hosted provider. `embedding_workspace` stores `workspace_root = '/work/current'` and `consent_digest = sha256(['/work/current', ...])`. Later `/work/current` is repointed to `/work/private-repo` (or `/work/public-repo` is renamed away and `/work/private-repo` is moved into its path). Because `resolve(root)` is purely lexical and `consent_digest` includes no realpath or directory identity, `authorize()` immediately authorizes hosted uploads and searches for `/work/private-repo`.
  2. User consents via `/work/current`, later opens the real path `/work/public-repo`, and sees "Built-in local model" (or revokes `/work/public-repo`). The `/work/current` row remains authorized in `embedding_workspace` and `pendingWorkspacePage()` continues uploading its rows.
- **Impact:** Directly violates the hard privacy requirement that a hosted provider requires explicit opt-in for each exact workspace; private code and memories can leave the machine without consent or after attempted revocation.
- **Fix:** Canonicalize workspace roots with `fs.realpathSync.native` at configuration, read, and authorization boundaries, and bind `consent_digest` to both the canonical realpath and stable directory identity (`statSync` `dev:ino`, or fail closed when the directory no longer exists or its identity changes). When revoking or reading settings, match canonical realpaths so symlink aliases cannot hold hidden surviving consent rows.

### 2. `embedder:key` does not reject unsupported / plaintext secret storage

- **Severity:** Blocking (Security — Credential Storage)
- **Blocking:** YES
- **File:** `libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:201-208`, `libs/backend/vscode-core/src/services/auth-secrets.service.ts:285-292`, `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:46-70, 127-167`
- **Scenario:** On Electron (e.g., Linux without `gnome_libsecret`/`kwallet`, where `safeStorage.isEncryptionAvailable()` is `false` or `getSelectedStorageBackend()` returns `'basic_text'`), the user saves a hosted embedding API key via `embedder:key`. `EmbeddingSettingsHandlers` only checks `!this.router?.enabled || !this.secrets` and calls `this.secrets.setProviderKey(id, input.value)` → `ElectronSecretStorage.store()`, which silently persists `plain:<API_KEY>` (or `basic_text`-obfuscated value) into `secrets.json` and returns `{ hasKey: true }`.
- **Impact:** Violates the plan's explicit security contract ("Reject unsupported secure storage" / "Deny forged root, stale token, unsupported storage and malformed endpoint") and writes hosted API keys to disk without OS-backed encryption while telling the user the key was safely stored.
- **Fix:** Inject `PLATFORM_TOKENS.SECRET_STORAGE` (or expose protected storage checks/writes on `IAuthSecretsService`), verify `secretStorage.getStorageBackend?.() === 'protected'` before accepting `embedder:key` `action: 'set'`, and persist via `storeProtected()` when available so `unavailable`, `basic_text`, and `unknown` backends fail closed.

---

## Serious issues

### 3. Search worker `embeddedRoute` stores stale BYO route on fallback, and fallback skips reranking

- **Severity:** Serious (Logic / Search Fallback)
- **Blocking:** NO
- **File:** `libs/backend/memory-curator/src/lib/search-worker.client.ts:636-637`, `libs/backend/memory-curator/src/lib/search-worker-host-calls.ts:127-131, 239-245`, `libs/backend/memory-curator/src/lib/search-worker-host-embedder.ts:275-285`, `libs/backend/memory-curator/src/lib/memory-search.service.ts:582-613, 745-755`
- **Scenario:** During a BYO memory search in the search worker, the hosted embed API fails or times out and `router.query` falls back to the local model, returning `{ binding: <BYO>, fallbackRoute: <local> }`. `search-worker.client.ts:637` sets `slot.embeddedRoute = JSON.stringify(reply.binding?.route)` (BYO route) while the worker updates `call.binding.route = reply.fallbackRoute` (local route). Any subsequent `rerank` call fails `search-worker-host-calls.ts:129-131` with `'Invalid search binding'`. Separately, `searchRichInner` (`memory-search.service.ts:583, 601`) treats `result.degraded === true` (returned on every BYO fallback or while BYO index is building) as skipping rerank completely rather than running local rerank within the remaining deadline.
- **Impact:** Every BYO embed fallback loses reranking quality even when local fallback completed with ample budget remaining, and fixing `searchRichInner` to rerank on fallback will immediately trigger `'Invalid search binding'` in Electron's search worker unless `slot.embeddedRoute` is fixed.
- **Fix:** Set `slot.embeddedRoute = JSON.stringify(reply.fallbackRoute ?? reply.binding?.route)` in `search-worker.client.ts:637`, and in `memory-search.service.ts` allow local reranking when local vector fallback succeeded (`!bm25Only`) while still withholding cache insertion (`partial = true`).

### 4. Partial-page failures, oversized/empty rows, and concurrent mutations cause repeated paid API calls

- **Severity:** Serious (Unbounded Cost / Stuck Catch-up)
- **Blocking:** NO
- **File:** `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:184-281`, `libs/backend/memory-curator/src/lib/providers/embedding-http.ts:139-159, 260-274`, `libs/backend/memory-curator/src/lib/providers/embedding-provider-router.ts:131-158`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:451-466`
- **Scenario:**
  1. A 32-row page contains valid rows in Group 1 / Batch 1 and one row >80,000 bytes (or empty `""`) in Group 2 / Batch 2. `batches()` validates lazily, so Batch 1 / Group 1 is posted and billed before Batch 2 / Group 2 throws `Oversized embedding input` / `Invalid embedding input`. All paid vectors are discarded, `cursor` does not advance, `failures` retries 3× (billing 3×), and because `failures` is in-memory only, every restart or Retry bills 3× more forever without ever completing the index.
  2. When `router.documents()` succeeds for 32 rows (resetting `failures`) and 1 row mutates during the HTTP call, `registry.publish` fails `valid()` and rolls back all 32 paid vectors without throwing; `reembed-coordinator.ts:461` immediately retries the page 50 ms later with no backoff.
- **Impact:** Repeatedly bills the user's hosted API account for the same text and permanently prevents backfill completion if a single oversized/empty chunk or symbol exists.
- **Fix:** Pre-validate every item in the batch/page before dispatching any HTTP call; handle oversized/empty records deterministically (truncate or mark skipped so the cursor advances); commit each completed group/batch (or filter out only the mutated row during publish); and back off when `publish()` returns `null`.

### 5. `pinEmbeddingEndpoint` connects only to `answers[0]`, breaking default `localhost` on IPv6-first hosts

- **Severity:** Serious (Reliability — Default Loopback Flow)
- **Blocking:** NO
- **File:** `libs/backend/memory-curator/src/lib/providers/embedding-endpoint.ts:126-144`, `libs/backend/memory-curator/src/lib/providers/embedding-http.ts:89-118`, `libs/frontend/chat/src/lib/settings/embedding-provider.component.ts:29`
- **Scenario:** User selects "OpenAI compatible" with the UI's default `http://localhost:11434/v1/embeddings` against Ollama (default bind `127.0.0.1:11434`) or LM Studio (`127.0.0.1:1234`) on macOS, Windows, or Linux hosts where `getaddrinfo('localhost')` returns `::1` first. `pinEmbeddingEndpoint` validates both `::1` and `127.0.0.1` and then returns only `'::1'`; `postJson` fails with `ECONNREFUSED` and never tries `127.0.0.1`. Same failure occurs for dual-stack hosted APIs when AAAA is unreachable.
- **Impact:** Default Ollama/LM Studio setup fails out of the box on IPv6-first systems.
- **Fix:** Return all validated addresses from `pinEmbeddingEndpoint` (still failing closed if any returned address violates policy) and iterate through those pinned literals on TCP connect errors within the remaining monotonic deadline, with no second DNS lookup.

### 6. Misleading `effectiveProvider: 'local'` during active hosted traffic and broken BYO `embedder:retry`

- **Severity:** Serious (User Visibility / Recovery)
- **Blocking:** NO
- **File:** `libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:151-170`, `libs/backend/rpc-handlers/src/lib/handlers/embedder-rpc.handlers.ts:115-133`, `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:294-299`, `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts:164`
- **Scenario:**
  1. When `memory` is `ready`/`dirty` and `code` is `embedding`/`dirty` (or right after any memory/code write), `selectedRoute` routes searches to the hosted provider while `workspaceProgress` reports `stage: 'embedding'` and `snapshot()` reports `effectiveProvider: 'local'`.
  2. When a BYO workspace pauses after failures (`until = Infinity`), `snapshot()` hardcodes `reembed.reasonCode = 'offline'` (rendering "Check the network connection." even for `'missing-key'` or `'rate-limited'`), and `embedder:retry` fails to call `coordinator.refreshWorkspace()` if `this.binding` has not yet been initialized or `getWorkspaceRoot()` is not lexically identical to `resolve(folder)`.
- **Impact:** Users are told search is running locally while queries are actively going to a hosted provider, and clicking Retry can fail to resume a paused BYO workspace.
- **Fix:** Derive `effectiveProvider` from actual live routing eligibility (or report per-index state), resolve the workspace root via `this.active()` in `retry()`, include BYO resume status in `handleRetry()`'s `ok` flag, and map `reembed.reasonCode` from `failure.reason`.

---

## Moderate and minor issues

1. **Cross-workspace code dirty queue pollution** (`libs/backend/memory-curator/src/lib/code-symbol.store.ts:436-440`, `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:34-61`): `queueWorkspaceVectors` for `kind === 'code'` lacks a `workspaceRoot` filter and inserts dirty rows into every BYO workspace whenever any unrelated workspace edits/indexes/purges code. No cross-workspace text leaks (`page()` still filters `WHERE workspace_root = ?`), but it causes unnecessary DB churn and status flicker.
2. **Key rotation/deletion only invalidates the active workspace** (`libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:209`): Native slots (`embedding.voyage`, `embedding.cohere`, `embedding.jina`) and identical compatible endpoints are shared across workspaces; `embedder:key` only calls `coordinator.refreshWorkspace(root)` for the active root, leaving other workspaces sharing that slot with stale `missing-key` pauses or un-aborted active providers.
3. **Restoring quarantined memories does not enqueue BYO vectors** (`libs/backend/memory-curator/src/lib/memory.store.ts:1508-1533`): `restoreQuarantined()` clears `quarantined_at` without calling `queueWorkspaceVectors`, leaving restored memories missing from BYO vector indexes until a settings change bumps `selection_revision`.
4. **`EmbeddingSettingsHandlers` throws plain `Error` instead of `RpcUserError`** (`libs/backend/rpc-handlers/src/lib/handlers/embedding-settings.handlers.ts:72-79`, `libs/backend/vscode-core/src/messaging/rpc-handler.ts:289-295`): `sanitized()` properly prevents secret/path leakage, but using plain `Error` routes expected validation/conflict refusals through `logger.error` + `reportToSentry` instead of a coded `RpcUserError`.
5. **Hosted reranking disabled in search worker when local embedder cannot rerank** (`libs/backend/memory-curator/src/lib/search-worker-host-calls.ts:179-185`, `libs/backend/memory-curator/src/lib/search-worker-host-embedder.ts:238-240`): Both check local rerank capability before consulting `router.reranker(partition)`.
6. **Legacy `code_symbols.text_hash` mismatch silently stalls BYO code catch-up** (`libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:202-217`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:451-466`): `valid()` returns `false` before dispatch without incrementing `router.failures`, retrying every 30 s indefinitely (no API cost, but BYO code index never finishes).
7. **Follow-up outside PR 5's read-only Electron scope — dev `ReplayRecorder` captures raw `embedder:key` params** (`apps/ptah-electron/src/ipc/ipc-bridge.ts:604-608`, `apps/ptah-electron/src/replay/replay-recorder.ts:322-389`): Compiled out in production (`__PTAH_REPLAY_RECORDER__ = false`), but in dev capture mode `recordRpcCall` clones raw params of all RPC calls including `embedder:key`'s `value`. Add a sensitive-method skip/redaction list in a follow-up PR touching `apps/ptah-electron`.

---

## Data flow

1. **Key ingress (`EmbeddingKeyComponent` → `embedder:key` → `AuthSecretsService`)**
   - Renderer clears DOM `<input #secret>` synchronously before RPC and on selection change / destroy (`embedding-key.component.ts:125-155`) — **OK**.
   - `EmbeddingSettingsHandlers` validates strict schema, checks opaque `workspaceRevision`, derives dotted slot `embedding.<provider>[.<sha256>]` in main, strips errors, returns `{ hasKey }` only (`embedding-settings.handlers.ts:61-79, 197-214`, `provider-key-slots.ts:80-95`) — **OK**.
   - **GAP (Blocking #2):** `secrets.setProviderKey()` calls `ElectronSecretStorage.store()`, which falls back to `plain:` / `basic_text` instead of rejecting unsupported secure storage.
   - **GAP (Moderate #2):** Only active `root` is invalidated on shared key change.
2. **Workspace opt-in & configuration (`EmbeddingProviderComponent` → `embedder:configure` → `embedding_workspace`)**
   - Draft edits reset `allow` checkbox to `false`; loopback sends `allowHosted: false`; compare-and-set on `expectedRevision` prevents stale overwrites; disabling writes a local row preserving monotonic revision (`embedding-provider.component.ts:123-126, 408-430`, `workspace-embedding-settings.ts:170-210`) — **OK**.
   - **GAP (Blocking #1):** Root canonicalization uses lexical `path.resolve` without `realpath` or directory `dev:ino` binding.
3. **Background BYO indexing (`ReembedCoordinator` → `pendingWorkspacePage` → `processPage` → `EmbeddingProviderRouter` → `embedding-http`)**
   - Local indexing has priority; BYO runs outside read transactions; `router.current(auth)` and `valid()` run before dispatch (including `beforeDispatch` after async key + DNS pinning) and inside `registry.publish`; `owner_bot_id` groups never mix in one request (`reembed-coordinator.ts:380-465`, `workspace-vector-targets.ts:184-281`, `embedding-http.ts:89-92`) — **OK**.
   - **GAP (Serious #4):** Multi-group/multi-batch failures, oversized/empty inputs, and concurrent mutations discard paid vectors and re-bill.
   - **GAP (Serious #5):** `pinEmbeddingEndpoint` drops secondary validated IPs, breaking `localhost` on IPv6-first hosts.
4. **Search & rerank (`MemorySearchService` / `CodeSymbolStore` → `SearchWorkerClient` / `HostBridgeEmbedder` → `SearchWorkerHostCalls` → `EmbeddingProviderRouter`)**
   - Ambiguous/conflicting/null/all-roots scopes stay local (`inferenceScope`, `authorize`); rerank validates every candidate's persisted text and partition before hosted dispatch; one monotonic deadline reserves 1,200 ms for local fallback + 200 ms lookup margin; fallback searches only the local table (`memory-search.service.ts:233-240, 720-755`, `embedding-provider-router.ts:176-260`, `search-worker-host-calls.ts:187-265`) — **OK**.
   - **GAP (Serious #3):** `slot.embeddedRoute` records the pre-fallback route instead of `fallbackRoute`, and `searchRichInner` skips rerank whenever query embed fell back to local.
5. **Endpoint validation & HTTP dispatch (`embedding-endpoint.ts` → `embedding-http.ts`)**
   - Fixed native origins, single `/v1/embeddings` suffix, no redirects (`http.request`/`https.request` + non-2xx destroy), no userinfo/query/fragment/backslash, private/metadata/link-local/IPv4-mapped/ULA/NAT64/Teredo/6to4 blocked, every DNS answer checked per POST with `agent: false` and explicit `Host` + TLS `servername` + `rejectUnauthorized: true` — **OK**.
   - **GAP (Serious #5):** Only `answers[0].address` is attempted.

---

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Keys stay in main process; never exposed in logs, errors, RPC results, renderer state, or worker messages | PARTIAL | Plaintext/unprotected secret storage is not rejected on `embedder:key` (Blocking #2); dev-only `ReplayRecorder` logs raw RPC params (follow-up outside PR 5 scope). |
| Explicit opt-in per exact workspace for hosted providers; memory & code text never leave without current consent | PARTIAL | Symlinked or replaced/renamed workspace roots bypass consent and can defeat revocation (Blocking #1); UI shows `effectiveProvider: 'local'` while hosted queries run on ready/dirty indexes (Serious #6). |
| One vector namespace per model, never mixed (including equal-width providers) | COMPLETE | Verified across `embedding_index_meta`, `vector-index-schema.service.ts`, `memory-search.service.ts`, and `code-symbol.store.ts`. |
| Fallback to local model on API failure inside current deadline budget | PARTIAL | Query embed and rerank fall back within original budget without resetting deadlines, but `searchRichInner` skips rerank on embed fallback and `search-worker.client.ts:637` stores stale `embeddedRoute` instead of `fallbackRoute` (Serious #3). |
| SSRF & endpoint policy (no redirects, DNS rebinding, private/metadata/IPv6-mapped/userinfo) | COMPLETE | Policy is fail-closed; only reliability issue is `answers[0]`-only connect breaking IPv6-first `localhost` (Serious #5). |
| Bounded cost (no repeated re-sending / infinite retry billing loops) | PARTIAL | Partial multi-group/multi-batch failure, oversized/empty inputs, and concurrent mutations discard paid vectors and re-bill (Serious #4). |
| No regressions for users who never configure a provider | COMPLETE | Verified local-only path stays on local singleton/indexes with zero external traffic or extra status emissions. |

Implicit requirements not addressed: directory identity binding (`realpath` + `dev:ino`) for workspace consent; deterministic handling of oversized (>80 KB) or empty source rows during BYO backfill; multi-address connect fallback for dual-stack `localhost`.

---

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Symlinked / retargeted / replaced workspace root | NO | Lexical `path.resolve` only | Blocking #1: unconsented upload & broken revocation |
| Electron Linux without keyring (`plain:` / `basic_text`) | NO | Calls `secrets.store` instead of `storeProtected` | Blocking #2: plaintext key written to `secrets.json` |
| Worker memory search: BYO embed fails → local fallback → rerank | NO | `slot.embeddedRoute` keeps BYO route; `degraded` skips rerank | Serious #3: rerank dropped / route-binding mismatch |
| Single chunk >80 KB or `""` in a 32-row BYO page | NO | Lazy batch validation throws after Batch 1 bills | Serious #4: repeated billing & stuck backfill |
| Row edited while 32-row BYO embed call is in flight | PARTIAL | `publish` rolls back all 32 paid vectors; retries in 50 ms | Serious #4: re-bills 31 unchanged rows without backoff |
| `http://localhost:11434` on IPv6-first OS (`::1`, `127.0.0.1`) | NO | `pinEmbeddingEndpoint` returns only `answers[0]` | Serious #5: `ECONNREFUSED` against default Ollama/LM Studio |
| DNS rebinding / mixed public + private DNS answers | YES | Every POST calls `pinEmbeddingEndpoint`, validates all answers, `agent: false` | None |
| IPv4-mapped IPv6 (`::ffff:127.0.0.1`, `::ffff:10.0.0.1`), NAT64, ULA, link-local, metadata IP, userinfo, redirects | YES | `globalV6` (`2000::/3`) minus special subnets; `/[\s\\?#@]/`; `http.request` never follows redirects | None |
| Mixed/forged rerank candidates or conflicting `workspaceRoot` vs `partition.root` | YES | `valid()` verifies persisted text & partition; `inferenceScope` forces local | None |
| Equal-width different providers (e.g. 768 local vs 768 BYO, or two 1024 endpoints) | YES | Distinct `namespace_id` keyed by `(kind, provider_id, endpoint_id, model_id, dim, format_revision)` | None |
| Two workspaces sharing the same BYO code namespace, one revoked | YES | `releaseKeys()` retains shared `code_vector_keys` while any eligible root references `text_hash` | None |
| Local-only user (never configures a provider) | YES | `embedding_workspace` empty; `authorize` returns `undefined`; local path unchanged | None |

---

## Verdict

- **Verdict:** **REVISE**
- **Recommendation:** REVISE
- **Confidence:** HIGH
- **Top risk:** Symlinked or replaced workspace directories silently inherit hosted consent (and survive revocation from the real path), while `embedder:key` silently persists API keys in plaintext when OS-encrypted storage is unavailable.
- **What a robust implementation would add:**
  1. Canonicalize workspace roots via `realpathSync.native` and bind `consent_digest` to canonical realpath + directory identity (`dev:ino`), failing closed on mismatch or missing directory.
  2. Enforce `getStorageBackend() === 'protected'` and `storeProtected()` on `embedder:key` `action: 'set'`, rejecting `unavailable`/`basic_text`/`unknown` backends.
  3. Record `reply.fallbackRoute ?? reply.binding?.route` in `SearchWorkerClient` (`slot.embeddedRoute`) and allow uncached local reranking after local vector fallback within remaining budget.
  4. Pre-validate entire pages before HTTP dispatch, isolate oversized/empty texts without failing sibling rows, publish completed groups/valid rows incrementally, and back off when `publish()` returns `null`.
  5. Return all validated DNS addresses from `pinEmbeddingEndpoint` and try subsequent validated literals on TCP connect failures within the existing monotonic deadline.
  6. Fix `effectiveProvider` truthfulness on `ready`/`dirty` indexes, resolve the active root properly in `EmbeddingSettingsHandlers.retry()`, map `reembed.reasonCode` accurately, scope `queueWorkspaceVectors('code', ...)` by workspace root, and invalidate all workspaces sharing a rotated/deleted key slot.
