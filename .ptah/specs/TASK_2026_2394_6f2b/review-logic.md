# Code-logic review of TASK_2026_2394_6f2b

**Request changes.** The upgrade can permanently strand legacy credential entries, including in the production Electron profile.

## Blocking

1. **The shared manifest can be deleted by a host that cannot see the credentials it indexes.** Both bootstraps use the same home-directory manifest. Electron checks its profile’s `secrets.json`, while the CLI checks its own `secrets.enc`, which can even come from `--config`. If a user has Smithery configs in Electron and runs a full CLI command first, the CLI sees the slots as absent and unlinks the manifest. Electron then has no server keys to look up. Electron Dev has its own profile and can cause the same loss. Invalid JSON has the same end state even with a single profile, because cleanup unlinks it without finding the slots. The corrupt-manifest test seeds only the API key, so it misses the stranded configs. **Fix:** give each host a storage-backed operation to remove the exact API-key entry and entries beginning with the exact legacy provider-key prefix. Discover entries from stored keys in the current profile, independent of the shared manifest, then retire the manifest. Test CLI-first and Electron-first ordering with separate stores, an empty alternate profile, and a corrupt or absent manifest with a surviving config slot.

   Evidence: `libs/backend/cli-agent-runtime/src/lib/mcp-directory/legacy-smithery-cleanup.ts:34`, `:130`, `:141`, `:210`; `libs/backend/cli-agent-runtime/src/lib/mcp-directory/legacy-smithery-cleanup.spec.ts:130`; `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:89`; `libs/backend/platform-cli/src/implementations/cli-secret-storage.ts:60`; `apps/ptah-electron/src/main.ts:78`; `libs/backend/cli-engine/src/lib/bootstrap/with-engine.ts:279`.

2. **A locked or failing Electron keyring prevents deletion of stored entries.** `hasProviderKey` reads and decrypts the value. Electron `get()` returns `undefined` if encryption is unavailable or decryption fails. Cleanup interprets that as absence, leaves the ciphertext in storage and can erase the only config-slot index. The API-key check also skips deletion while decryption is unavailable. Electron’s storage delete can remove a key without decrypting it. **Fix:** use stored-key presence and deletion without a value read, and treat a failed write as incomplete. Exercise the real Electron storage adapter with a seeded encrypted entry and `decryptString` failing. Verify the stored entry is removed and the cleanup invokes no decrypt operation.

   Evidence: `libs/backend/cli-agent-runtime/src/lib/mcp-directory/legacy-smithery-cleanup.ts:141`, `:205`; `libs/backend/vscode-core/src/services/auth-secrets.service.ts:322`; `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:100`, `:111`, `:118`, `:172`.

## Should fix

3. **Full CLI teardown can outrun the cleanup.** `withEngine` queues an immediate and drops the completion promise. A fast `requireSdk: false` command can finish and clear DI registrations before the callback resolves the service. If cleanup starts first, teardown still has no way to drain its writes before the host exits. A disposed container also throws from `isRegistered`, which the callback invokes outside its `try`. **Fix:** resolve the dependencies while the container is live and return a guarded completion promise. Drain it before disposal on both the ordinary and SDK-init failure paths. Cover an immediately resolving command and a delayed storage write, and exercise the disposed-container path if the scheduler still accepts a container.

   Evidence: `libs/backend/cli-agent-runtime/src/lib/mcp-directory/legacy-smithery-cleanup.ts:81`–`:105`; `libs/backend/cli-engine/src/lib/bootstrap/with-engine.ts:335`, `:368`, `:438`, `:486`, `:627`.

4. **Parallel CLI startups can overwrite unrelated secret changes.** `CliSecretStorage` loads a snapshot at construction and serializes writes within that instance. Two full commands can both start with the legacy key. A delayed cleanup write from one process can replace the other process’s newer store snapshot, losing an unrelated credential update. Both writers also use the same `.tmp` path. **Fix:** serialize mutations across processes and read the latest file under the same lock before applying the scoped purge or any other writer’s change. Use a unique temporary file for atomic replacement. Test two store instances sharing one path, with a concurrent unrelated key update and a Smithery purge, and confirm both changes persist.

   Evidence: `libs/backend/cli-engine/src/lib/bootstrap/with-engine.ts:335`; `libs/backend/platform-cli/src/implementations/cli-secret-storage.ts:60`, `:76`, `:86`, `:201`.

5. **The host logs exceed the approved debug-only output.** Cleanup logs warnings with raw exceptions, whose messages and stacks are outside the counts-only contract. On a successful delete, `AuthSecretsService` writes an info log containing the provider slot ID, which includes the server key for config slots. Probes also log that ID. The current test checks only a fake logger’s debug calls on success. **Fix:** use a storage operation that emits neither per-slot logs nor raw error text. Keep the cleanup diagnostic at debug level with counts or fixed failure categories, and check both successful and failing host paths across log levels.

   Evidence: `libs/backend/cli-agent-runtime/src/lib/mcp-directory/legacy-smithery-cleanup.ts:97`, `:165`, `:213`, `:231`; `libs/backend/vscode-core/src/services/auth-secrets.service.ts:269`, `:306`; `libs/backend/cli-agent-runtime/src/lib/mcp-directory/legacy-smithery-cleanup.spec.ts:178`.

## Nit

6. **The Marketplace docs describe broader retirement than the approved behavior.** “Ptah no longer supports Smithery” reads as though previously connected Smithery-hosted Google endpoints stop working. The gateway still serves them as generic OAuth records, which the inventory explicitly preserves. **Fix:** name the retired built-in integration and say that existing OAuth connections remain manageable under installed MCP servers. Keep the Smithery dashboard guidance for connections that Ptah created through the retired integration.

   Evidence: `apps/ptah-docs/src/content/docs/marketplace/index.md:40`; `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/server-sources.ts:294`; `inventory.md:66`.

## Review evidence

- Reviewed the uncommitted `git diff main` and both untracked cleanup files outside `.ptah/`. Checked the retired RPCs, registry and origin consumers, gateway precedence, persisted route handling, and removed test cases. The source redirect goes to `/marketplace/servers` as specified in the inventory. The docs redirect goes to `/marketplace/`. The gateway continues to read OAuth, intents, user and project configurations, and plugin declarations. The removed mixed-source tests retain their applicable OAuth and official-registry coverage in revised cases.
- Focused Jest verification used `--runInBand --coverage=false --runTestsByPath`. The cleanup, gateway sources and MCP gateway service suites passed 104 tests across three suites. These tests exercise fake stores and gateway upstreams. The Marketplace routes and connector-links store suites passed 87 tests across two suites. Full Electron startup, rendered appearance and a live upstream round trip remain unverified in this review.
