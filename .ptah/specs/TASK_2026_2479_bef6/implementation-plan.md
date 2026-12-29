# Implementation plan — Codex (API) runs from its own account home

Task: `TASK_2026_2479_bef6` · Phase: `architecture` · Revision: 2 (author family: `antigravity`)
Inputs of record: `decisions.md` (D1 to D27, binding), `task-description.md` (revision 2, approved),
`comparison-claude-vs-codex-accounts.md`, `design-spec.md` (revision 2, approved),
`implementation-plan-review.md`, `implementation-plan-review-r1.md` (findings R1-F1 to R1-F18),
`plan-anchor-recheck.md`, `context.md`, `CLAUDE.md`.

All paths are relative to the worktree root. Every line anchor `file:N` is verified at `HEAD 14e35572ed`.
No real home path or user name appears in this document; examples use `<user>` or `dev`.

---

## 0. Summary

The Codex account mechanism exists and is dormant. Revision 2 simplifies cross-host durability by making the
shared coordination database (`~/.ptah/state/codex-home-coordination.sqlite`, `register-providers.ts:131-139`)
the **sole durable authority** for API-home separation, per-route credential authorization, launch fencing,
scoped command outcomes, and cross-process live consumers. There is no two-phase `pending-commit` state and
no cross-store recovery protocol.

| Piece | Verdict | Where |
| --- | --- | --- |
| Managed per-account directory | reuse | `provider-account-route.ts:68-157` through `addCodexAccount` (`provider-account.service.ts:228-231`) |
| Single-store separation, route auth & launch fence | adapt | `CodexHomeCoordinator` Schema v2 (`codex-home-coordinator.ts:35-65`) |
| Cross-process transition lock & spawn fencing | reuse + adapt | `CodexHomeCoordinator.reserve`, `markReservationSpawning`, `recordReservationChild`, `releaseReservation` (`:84-146`) |
| Cross-process CLI state storage | adapt | `CliStateStorage` SQLite sidecar lock (`${filePath}.lock.sqlite`, matching `cli-secret-storage.ts:194-229`), strict read-merge-write, pre-rename validation (`cli-state-storage.ts:26-87`) |
| Electron atomic state storage | adapt | `ElectronStateStorage` `updateAtomic`, strict `loadFailed` write refusal, pre-rename validation, disk `readFresh` (`electron-state-storage.ts:186-247,400-457`) |
| Per-home & slot queues | adapt | `HomeQueue` per home digest + `SlotQueue` per storage (`codex-home-auth.service.ts:72-87,107-109`) |
| Route admission & launch fence | adapt | `CodexAccountAdmissionService` implementing additive `CodexAccountAdmissionPort` (`codex-account-admission.port.ts:40-47`) |
| Owner keys, metadata discovery & spend addresses | reuse + adapt | `ownerForCodexApiHome(home)` / `codexApiSpendOwnerKey(home)` (`provider-owner.resolver.ts:505-515`) |
| Usage roots | reuse | `CodexHomeRegistry.distinctUsageRoots` (`codex-home-registry.ts:147-187`) |
| Remote-access policy & redactions | adapt | `remote-capability-registry.ts:109-118`, `remote-redactions.ts:70-93` |
| S1, S2, S3 (Claude-touching, D18/D19) | adapt | `provider-account-rpc.handlers.ts:175`, `accounts-tab.component.ts:52`, `connection-kind.ts:49-78` |

Key architectural decisions (see `## Decisions`): short launch-window fences instead of whole-run leases (AR-2),
one-transaction SQLite separation and route authorization removing `pending-commit` (AR-3), P0-before-P1
provisioning with unbounded `generation >= 0` and lost-history detection (AR-4), explicit host capability
separate from startup readiness (AR-6), and SQLite sidecar locking for `CliStateStorage` (AR-13).

---

## 1. Architecture summary — the home-selection path

### 1.1 One decision point and explicit host capability

One new service, `CodexApiHomeService`, owns host capability, separation phase, provisioning, and home
selection for `codex-api`. Every consumer calls it. No consumer resolves the ambient home for `codex-api`
on its own.

Host capability is declared explicitly by `AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNTS_SUPPORTED`:

- Electron (`apps/ptah-electron/src/di/phase-2-libraries.ts`) registers `true`.
- Headless CLI (`libs/backend/cli-engine/src/lib/container.ts`) registers `true` before
  `registerAuthProvidersServices` (`:764`) and `registerThothLibraries` (`:966`).
- Hosts without provider account support omit the token (default `false`).

Before its first account lookup, `CodexApiHomeService` awaits an optional
`AUTH_PROVIDERS_TOKENS.SDK_ENSURE_ACCOUNT_STORE_OPEN` port. In `cli-engine`, this port calls
`createCliAccountDatabaseOpener(container)` (`cli-account-database.ts:61-90`).

Phase computed by `CodexApiHomeService.phase()`:

| Phase | Sub-reason | Condition | `codex-api` fresh start |
| --- | --- | --- | --- |
| `unsupported` | — | `SDK_PROVIDER_ACCOUNTS_SUPPORTED !== true` | ambient home, as today (NFR-6) |
| `unavailable` | `registration-failed` | Supported host, but `SQLITE_CONNECTION` or `ProviderAccountStore` is not registered | refuse (NFR-5, AC-4.9) |
| `unavailable` | `store-open-failed` | Supported host, opener finished, but DB is closed or store query fails | refuse (NFR-5, AC-4.9) |
| `unavailable` | `separation-unreadable` | Coordinator read fails, lost history (`ptah.sqlite` has a `codex-api` row with no matching `codex_api_home` row or `pending_profile_id`), or >1 `codex-api` profiles exist | refuse (NFR-5, AC-7.10) |
| `not-separated` | — | Coordinator readable, `codex_api_home.separated_at IS NULL` (or no row and 0 `codex-api` profiles) | ambient home; admission decides legacy or neither |
| `separated` | — | Coordinator readable, `codex_api_home.separated_at IS NOT NULL` | API home only; never ambient home |

`openai-codex` always uses the ambient home (D-P3, AC-4.2). When phase is `unavailable`, a proven ChatGPT
subscription start still proceeds through the degraded subscription path (section 4.D). Legacy and neither
are not separate phases; they come from `CodexHomeAuthService.admit(ambient, 'codex-api')` while phase is
`not-separated`.

### 1.2 Numbered flow — account route to every Codex child

1. **Key command arrives.** `auth:setApiKey`, `auth:activateSavedCodexKey`,
   `auth:setCodexActiveAccountConsent`, `auth:deleteStoredKey`, and `auth:signOutSharedCodexHome` enter
   `ApiKeyMethods.codexCommand` (`api-key-methods.ts:203-210,289-305`).
2. **Isolated command preflight.** `codexCommand` calls `CodexApiHomeService.preflightCommandState()`, never
   `view()`. It reads phase, target revision, and durable proof without probing the non-target home (section 3.4).
3. **Provisioning (first activation only).** For `target: 'new-api-home'`, `CodexApiHomeService.provision()`
   checks the candidate leaf against the ambient path before leaf creation, commits P0 (`pending_profile_id`),
   calls `addCodexAccount` (P1), resolves, and commits P2 (`profile_id`, `home_digest`, `route_fingerprint`)
   under `BEGIN IMMEDIATE` (section 4.B).
4. **Ordered exclusion with child tracking.** `CodexHomeAuthService.transition(home, ...)` puts
   `lock.reserve()` inside `try/finally` on `HomeQueue`, serializes slot-dependent checks with `SlotQueue`,
   and runs read-only preflight before any mutating write (sections 5.1–5.2).
5. **Fenced login or logout.** `CodexAccountLoginClient` revalidates route identity, registers `childPid`
   BEFORE sending credential RPCs, and waits for real `exited` / `forceKill` on exit or error. Interactive
   `codex login` marks `spawn_state = 'spawning'` BEFORE `spawnProcess()` (section 5.2).
6. **Single atomic separation commit.** After post-login verification, `commitApiHomeActivation()` runs ONE
   SQLite `BEGIN IMMEDIATE` transaction. It waits for zero live `'not-separated'` launch fences, verifies
   reservation ownership, sets `separated_at`, writes `codex_route_auth`, bumps `credential_revision`, and
   releases the reservation atomically (section 4.A).
7. **Chat start and resume.** `WorkspaceProviderProfileResolver` resolves via `CodexApiHomeService.selectHome()`
   with explicit `intent` (`'fresh' | 'resume'`) and `expectedWorkspaceId` (`workspace-provider-profile-resolver.ts:324-381`).
   Resumes never fall through to fresh selection and preserve N4 mismatch handling (`:428,966-993`).
8. **Chat admission and launch fence.** `createElectronCodexHomeAuth().guardChatRuntime`
   (`codex-runtime-composition.ts:853-873`) admits through `admitCodexRoute`, wraps `runtime.open` in
   `withLaunchGate` (`acquireLaunchFence` + `beforeSpawn` revalidation), carries `admittedRoute.usageRef`
   into `codexExecution`, and binds a dedicated idempotent disposer independent of `releasePtahCredential`.
9. **Public spawn & Electron CLI lanes.** `AgentSpawnArgsSchema` (`agent-spawn-args.schema.ts:69-97,130,192`)
   accepts explicit `codex-api` and `openai-codex` for `cli: 'codex'`. `AgentProcessManager`,
   `CliDetectionService`, and `AgentMessageCoordinatorService` pass explicit connection, `intent`, and
   `expectedWorkspaceId` into route-scoped detection, catalog, preflight, launch fence, and handle ack.
10. **Headless CLI lanes.** `codex-lane-runtime-composition.ts` (`:140-210`) awaits `openAccountDatabase()`,
    runs `selectCodexLaneHome`, uses `withLaunchGate` + `beforeSpawn`, carries `admittedRoute.usageRef`
    without a second lookup, and supports the proven subscription degraded path on store/coordinator failure.
11. **Background runs.** `CodexBackgroundRunnerPorts.capturePaths` (`codex-background-runner.ts:60-63,175-176`)
    takes `providerId`, admits via `admitCodexRoute`, runs `withLaunchGate` + `beforeSpawn`, and releases in `finally`.
12. **Usage, cold-ledger discovery, and owners.** Persisted `codexExecution.codex.usageRef` and
    `CodexThreadIdentity.usageRef` carry admitted usage refs. Discovery resolves cold-ledger sessions from
    validated `SessionMetadata.codexExecution` before `ownerForSession` and separates the managed API card
    from execution-owner matching without mixing spend (section 4.E).
13. **Status and UI.** `AuthStatusCache` (`auth-status-cache.ts:254-262`) exposes `codexApiHome: CodexApiHomeView`
    with safe peer consumer labels, `consumersComplete`, `canSignOutSharedHome`, and storage-scoped `lastOutcome`.
    Remote redaction allowlists `codexApiHome` (`remote-redactions.ts:70-93`). No path reaches RPC, UI, or logs (NFR-2).

---

## 2. Files to change or create

One file per row. Every row maps to exactly one batch in section 8.

### 2.1 Shared contracts

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | `libs/shared/src/lib/types/rpc/rpc-auth.types.ts` | `@ptah-extension/shared` | Add discriminated command unions (`CodexHomeTarget`, `CodexSaveOnlyTarget`, `M1`/`M2`/`X`, `expectedApiOccupant`, `d23WarningAcknowledged`), `CodexApiHomeView` (with `canSignOutSharedHome`), `CodexBoundConsumerDescriptor`, `CodexPersistedOutcomeSummary`, `codexApiHome` on `AuthGetAuthStatusResponse` (`:313-314`), `target`/`failedStep` on `CodexCommandResult` (`:138-156`), and `target` on `AuthSetApiKeyParams`/`AuthDeleteStoredKeyParams` (`:752-771`). | AC-1.6, FA-2, AC-6.3, AC-6.9, AC-7.1, AC-7.5, AC-7.8, AC-7.12, NFR-2 | adapt |
| 2 | `libs/shared/src/lib/types/rpc.types.ts` | `@ptah-extension/shared` | Register `'auth:signOutSharedCodexHome'` in `RpcMethodMap` (`:1585-1592`) and `RPC_METHOD_NAME_RECORD` (`:3999-4000`). | AC-7.8 | adapt |
| 3 | `libs/shared/src/lib/types/agent-process.types.ts` | `@ptah-extension/shared` | Add `NativeLaneConnectionId = GeminiConnectionId \| CodexConnectionId` and widen `nativeConnectionId` at `:365`, `:601`, `:779`, `:996`. | AC-4.3, RK-3 | adapt |
| 4 | `libs/shared/src/lib/types/session-runtime.types.ts` | `@ptah-extension/shared` | Add optional `usageRef?: string` on `codex-app-server` branch (`:32-34`); allow one-time backfill when prior binding omitted `usageRef` in `sessionRuntimeIdentityMismatch` (`:54-69`). | AC-4.10, AC-5.1, AC-5.3 | adapt |
| 5 | `libs/shared/src/lib/types/session-runtime.schemas.ts` | `@ptah-extension/shared` | Validate optional `usageRef` on `codex-app-server` branch (`:49-54`) against safe ref pattern (max 128 chars; never path or secret). | AC-4.10, AC-5.1, NFR-2 | adapt |
| 6 | `libs/backend/auth-providers-tokens/src/lib/codex-account-admission.port.ts` | `@ptah-extension/auth-providers-tokens` | **Additive only (zero removals, zero upward imports):** keep all existing exported types and methods (`:11-53`); add `CodexRunConsumer`, `CodexStoredBinding`, optional `intent`/`consumer`/`storedBinding` on request, optional `admittedPhase`/`origin`/`admissionId`/`degradedCoordination`/`degradedUnattributedUsage` on route, and additive `withLaunchGate`, `isRouteCurrent`, `recordConsumerChild` on port. | FA-4, AC-4.1, AC-4.6 | adapt |
| 7 | `libs/backend/auth-providers-tokens/src/lib/tokens.ts` | `@ptah-extension/auth-providers-tokens` | Add `SDK_CODEX_API_HOME`, `SDK_PROVIDER_ACCOUNTS_SUPPORTED`, and `SDK_ENSURE_ACCOUNT_STORE_OPEN`. | FA-4, AC-4.9 | adapt |
| 8 | `libs/backend/auth-providers-tokens/src/index.ts` | `@ptah-extension/auth-providers-tokens` | Export new additive admission types and DI tokens (`:45-51`). | FA-4 | adapt |

### 2.2 Platform storage isolation

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 9 | `libs/backend/platform-cli/src/implementations/cli-state-storage.ts` | `@ptah-extension/platform-cli` | Create parent dir first; OS-safe SQLite sidecar lock (`${filePath}.lock.sqlite` `BEGIN IMMEDIATE`, matching `cli-secret-storage.ts:57-98,194-229`) + in-process per-path queue; strict disk read-merge-write (no `{}` on error); pre-rename `persistedStateSchema.parse`; unique temp names; atomic rename with Windows retry; preserve newer `keyGenerations`; indeterminate post-rename handling; `readFresh()`, `updateAtomic()`, `storageIdentityKey()`. | AC-2.4, RK-14, NFR-5 | adapt |
| 10 | `libs/backend/platform-electron/src/implementations/electron-state-storage.ts` | `@ptah-extension/platform-electron` | Strict `loadSync()` distinguishing `ENOENT` from read/parse/non-object errors (`loadFailed`, `:400-411`); refuse BOTH async `persist()` and `persistSync()` when `loadFailed`; pre-rename `persistedStateSchema.parse` (`:428-429,446-447`); disk-backed `readFresh()`; `updateAtomic()` with `AsyncLock`, disk read-merge-write, unique temp file, `renameSync`, `updateSync` serialization, and indeterminate post-rename handling; `storageIdentityKey()`. | RK-11, RK-14, NFR-5 | adapt |

### 2.3 Backend core (`codex-runtime`, `auth-providers`, `agent-sdk`)

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 11 | `libs/backend/codex-runtime/src/lib/codex-runtime.types.ts` | `@ptah-extension/codex-runtime` | Add optional `usageRef?: string` on `CodexThreadIdentity` (`:120-126`) for persisted lane usage attribution. | AC-4.10, AC-5.1 | adapt |
| 12 | `libs/backend/codex-runtime/src/lib/codex-app-server-process.ts` | `@ptah-extension/codex-runtime` | Expose public `get childPid(): number \| undefined` (`:169-172`); add optional `beforeSpawn?: () => void` (sync physical revalidation immediately before `spawnProcess`) and `onSpawned?: (pid: number) => void`. | AC-2.6, AC-4.1, AC-4.6 | adapt |
| 13 | `libs/backend/codex-runtime/src/lib/codex-account-probe.ts` | `@ptah-extension/codex-runtime` | Add optional `beforeSpawn?: () => void` / launch-fence wrapper option on `probe()` (`:280-332`) so fresh `codex-api` admission probes serialize with separation commit and leaf swaps. | AC-4.1, AC-4.6, AC-7.3 | adapt |
| 14 | `libs/backend/codex-runtime/src/lib/codex-account-login-client.ts` | `@ptah-extension/codex-runtime` | Widen `CodexAccountLoginProcess` (`:32-35`) to include `childPid`, `exited`, `forceKill`; add `revalidateHome`, `onChildSpawned(pid)` BEFORE `send(child)`, `forceKill` on failed registration, await real `exited` / `forceKill` on success/error/cancel, return `childExitUnconfirmed` if exit times out (`:73-136`). | AC-2.6, AC-4.1, AC-4.6 | adapt |
| 15 | `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts` | `@ptah-extension/auth-providers` | Add narrow Codex-only read helpers `inspectCodexRequestOrphan(requestId)` and `previewCodexManagedLeafPath(requestId)` reusing existing `profileIdForRequest` (`:62-66,246`). Zero Claude methods or behavior touched. | AC-1.7, AC-1.8, AC-1.10 | adapt |
| 16 | `libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts` | `@ptah-extension/auth-providers` | Thread `revalidateHome`, `markChildSpawning`, `onChildSpawned(pid)`, `markSpawnFailed` through `loginWithApiKey`, `logout`, and interactive ChatGPT `launch` (`:177-250`); await real child exit on cancel/error/dispose and report `childExitUnconfirmed` on timeout. | AC-2.3, AC-2.6, AC-3.3 | adapt |
| 17 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.ts` | `@ptah-extension/auth-providers` | Schema version 2 (`codex_api_home`, `codex_route_auth`, `codex_store_launch_leases`, `codex_live_consumers`, `codex_command_outcomes`, plus `spawn_state` on `codex_home_reservations`). Add `commitApiHomeActivation`, `recordRouteAuth`/`clearRouteAuth`/`readRouteAuth`, `acquireLaunchFence`/`releaseLaunchFence`, `markReservationSpawning`/`markReservationSpawnFailed` (uncertain hold preserved on `spawn_state = 'spawning'`), P0/P2 `provisionApiHome`, `recordMigratedSharedProof`, scoped outcomes, live-consumer CRUD. | AC-1.5, AC-1.7, AC-1.10, AC-6.3, AC-7.8, AC-7.9, AC-7.10, RK-11, RK-12 | adapt |
| 18 | `libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.ts` | `@ptah-extension/auth-providers` | Per-storage `AsyncLock`, cross-process `updateAtomic`/`readFresh` integration, pre-write strict v1 validation, `readCommittedDigest`, `currentSlotGeneration`. Record shape and `valid()` (`:19-31`) unchanged. | AC-2.4, RK-14 | adapt |
| 19 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts` | `@ptah-extension/auth-providers` | Per-home `HomeQueue` + per-storage `SlotQueue`; `reserve()` inside `try/finally`; `codex_route_auth` credential-revision binding & peer-mutation invalidation (with v1 rev-0 upgrade rule); read-only pre-check before mutating `reconcile`; `saveSlotOnly` without home reconciliation; `peekHomeState`; `beforeMutate` under ordered exclusion; `childExitUnconfirmed` hold preservation; release-failure retry queue. | AC-3.3, AC-3.4, AC-3.5, AC-7.11, RK-1 | adapt |
| 20 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts` | `@ptah-extension/auth-providers` | Accept `providerAccountsSupported` flag (unsupported host returns `[]` in `usageProfiles()`, `:206-209`); add `resolveAmbientForSubscriptionDegraded()` for proven subscription starts when store or coordinator fails (`:63-71,302-332`). | AC-4.2, AC-4.9, NFR-6 | adapt |
| 21 | `libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts` | `@ptah-extension/auth-providers` | Add `ambientRefForVerifiedResume(canonicalAmbientHome, knownApiHomeDigest?)` to recover verified ambient usage ref during `ProviderAccountStore` outages without guessing. | AC-4.7, AC-4.10, AC-5.1 | adapt |
| 22 | `libs/backend/auth-providers/src/lib/providers/codex/codex-api-home.service.ts` | `@ptah-extension/auth-providers` | `CodexApiHomeService`: host capability vs readiness, `ensureAccountStoreOpen`, single-store SQLite phase & lost-history detection, P0->P1->P2 provisioning with pre-leaf ambient alias check & contender check on both branches, `selectHome` with explicit `intent` + `expectedWorkspaceId`, `view()` with safe peer consumer labels & `canSignOutSharedHome`, isolated `preflightCommandState()`, scoped `lastOutcome` & `consent_withdrawn`. | FA-1, FA-3, FA-4, FA-7, AC-2.8, AC-4.7, AC-4.10, AC-4.11 | new |
| 23 | `libs/backend/auth-providers/src/lib/providers/codex/codex-account-admission.service.ts` | `@ptah-extension/auth-providers` | `CodexAccountAdmissionService implements CodexAccountAdmissionPort`: internal `CanonicalProviderAccountRoute` map, explicit `intent`/`expectedWorkspaceId` validation before any probe, launch-fenced admission probe & `withLaunchGate` (`acquireLaunchFence` + `beforeSpawn`), proven subscription degraded path with safe unattributed usage & incomplete consumer flag, dedicated idempotent `releaseCodexRoute`. | AC-2.6, AC-4.1, AC-4.2, AC-4.6, AC-4.10, AC-5.1 | new |
| 24 | `libs/backend/auth-providers/src/lib/providers/codex/codex-lane-home.ts` | `@ptah-extension/auth-providers` | Four-branch `selectCodexLaneHome()` (`unsupported`, `not-separated`, `separated`, `unavailable` with subscription-only inference), explicit `intent: 'fresh' \| 'resume'` + `expectedWorkspaceId`, returning full `CodexAdmittedRoute`. | AC-4.3, AC-4.5, AC-4.8, AC-4.9 | new |
| 25 | `libs/backend/auth-providers/src/lib/providers/register-providers.ts` | `@ptah-extension/auth-providers` | Wire `SDK_CODEX_API_HOME`, `CODEX_ACCOUNT_ADMISSION`, `CodexHomeRegistry` capability flag, and coordinator lock/auth reader (`:103-161`). | AC-4.9, NFR-6 | adapt |
| 26 | `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts` | `@ptah-extension/auth-providers` | Chat start and resume resolve through `CodexApiHomeService.selectHome` with explicit `intent` and `expectedWorkspaceId` (`:324-381`), preserving workspace checks and N4 `provider-mismatch` handling (`:428,966-993`). | AC-4.4, AC-4.5, AC-4.10, AC-4.11 | adapt |
| 27 | `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts` | `@ptah-extension/auth-providers` | Route-based session owner (`:655`) uses `route.codexExecutionHome`; returns unattributed unknown owner instead of guessing ambient when missing. | AC-5.3, AC-5.8 | adapt |
| 28 | `libs/backend/auth-providers/src/index.ts` | `@ptah-extension/auth-providers` | Export new Codex API home services, helpers, and types. | — | adapt |
| 29 | `libs/backend/agent-sdk/src/lib/helpers/plan-limits/session-quota-probe.service.ts` | `@ptah-extension/agent-sdk` | Add backend-only `codexExecutionHome?: string` on `SessionQuotaRoute` (`:81-86,249-273`), populated from live session record / validated `codexExecution` metadata. Never serialized to RPC or logs. | AC-5.3, AC-5.8, NFR-2 | adapt |

### 2.4 Public spawn schema, lane runtime, and owner discovery

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 30 | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts` | `@ptah-extension/vscode-lm-tools` | Widen `AGENT_SPAWN_NATIVE_CONNECTION_IDS` and `agentSpawnConnectionRefusal` (`:65-97,130,192`) to accept `'openai-codex'` and `'codex-api'` for `cli === 'codex'` only (automatically enforced by `agent-namespace.builder.ts:400`). | AC-4.3, RK-3 | adapt |
| 31 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts` | `@ptah-extension/cli-agent-runtime` | Widen `nativeConnectionId` (`:183,277`), add backend-only `codexExecutionHome` on `SdkHandle`, add optional route context (`nativeConnectionId`, `resumeSessionId`, `expectedWorkspaceId`) to `detect`, `ensureTokensFresh`, `stoppedLaneCatalog`. | AC-4.1, AC-4.3, AC-5.3 | adapt |
| 32 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts` | `@ptah-extension/cli-agent-runtime` | Accept optional `{ nativeConnectionId }` in `getDetection` (`:412`), scope in-flight and result caches by `${cli}:${nativeConnectionId ?? 'default'}`, pass per-connection route context in `refreshCliTokens` (`:657`). | AC-4.1, AC-4.3, AC-4.8 | adapt |
| 33 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-coordinator.service.ts` | `@ptah-extension/cli-agent-runtime` | Pass lane record's persisted `{ nativeConnectionId, resumeSessionId, expectedWorkspaceId }` into `adapter.stoppedLaneCatalog` (`:657`) and scope `catalogs` cache by route. | AC-4.1, AC-4.3, AC-4.5 | adapt |
| 34 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` | `@ptah-extension/cli-agent-runtime` | Forward `nativeConnectionId` to `cliDetection.getDetection(cli, { nativeConnectionId })` (`:920-943`), forward explicit `intent`/`expectedWorkspaceId`, verify Codex handle acknowledgement (`:1601-1603,1671-1675`), pass `sdkHandle.codexExecutionHome` to `laneOwners.ownerForLane` (`:2039-2049`). | AC-4.1, AC-4.3, AC-5.3, AC-5.8 | adapt |
| 35 | `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts` | `@ptah-extension/cli-agent-runtime` | Pass `providerId` to `capturePaths` (`:60-63,175-176`), use admitted route + `withLaunchGate` + `beforeSpawn`, release consumer in `finally`. | AC-4.1, AC-6.3 | adapt |
| 36 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts` | `@ptah-extension/cli-agent-runtime` | Connection-aware `detect`/`ensureTokensFresh`/`stoppedLaneCatalog` with launch fence (`:304-309,332-334,394-402`); validate explicit `intent` + resume binding BEFORE any probe (`:1489-1508`); use `resolved.admittedRoute.usageRef` directly instead of redundant second `usageRefForHome` lookup (`:473-486`); persist `usageRef` on `CodexThreadIdentity`; emit `nativeConnectionId` ack (explicit only) and `codexExecutionHome` (`:1402-1406`). | AC-4.1, AC-4.3, AC-4.5, AC-5.3 | adapt |
| 37 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.ts` | `@ptah-extension/cli-agent-runtime` | Accept `CodexConnectionId` for `cli: 'codex'` (`:27-50`), reject cross-family IDs, keep Gemini rules unchanged. | AC-4.3, RK-3 | adapt |
| 38 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts` | `@ptah-extension/cli-agent-runtime` | Accept `codexExecutionHome` and pass it to `ownerForCodexApiHome` (`:140-148`). | AC-5.3, AC-5.8 | adapt |
| 39 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts` | `@ptah-extension/cli-agent-runtime` | Separate `codexApiCardEntry` (managed home only) from `codexApiEntryForKey`/`codexApiEntryForHome` (both managed and ambient spend addresses); resolve cold-ledger sessions from validated `SessionMetadata.codexExecution` BEFORE `ownerForSession` (`:623-654,718-722,918-921`). | AC-5.3, AC-5.6, AC-5.7, AC-5.8 | adapt |

### 2.5 RPC handlers, chat host ports, and remote-access policy

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 40 | `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts` | `@ptah-extension/rpc-handlers` | Isolated preflight (no `view()`); complete command matrix (provisioned `slot-only`, ordinary neither-state retry after M2 invalidation, M2 reserved for legacy, `X` with route-revision-bound `migrated_shared_*` proof); single-store atomic separation commit; storage-scoped persisted outcomes; unsupported-host payload compatibility. Replaces `:309`. | FA-1, FA-2, FA-7, AC-6.13, NFR-1, NFR-2 | adapt |
| 41 | `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts` | `@ptah-extension/rpc-handlers` | Discriminated strict schemas for activate (`:53-56`), consent (`:58-61`), save (`:63-75`), delete (`:173-181`), and `AuthSignOutSharedCodexHomeSchema`. | FA-2, AC-7.8, AC-7.11 | adapt |
| 42 | `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts` | `@ptah-extension/rpc-handlers` | Per-home pending counter (`:91-105,241-262`) and `readCodexApiHome()`. | AC-3.3, AC-3.7, AC-6.9 | adapt |
| 43 | `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts` | `@ptah-extension/rpc-handlers` | Add `'auth:signOutSharedCodexHome'` to `METHODS` (`:74-95`, auto-consumed by `manifest.ts:217-221`); pass `CodexApiHomeService` to `AuthStatusCache` (`:207`) and `ApiKeyMethods` (`:254`). | FA-2, AC-7.8 | adapt |
| 44 | `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts` | `@ptah-extension/rpc-handlers` | Count ChatGPT sign-in on shared-home counter (`:60-88`) and wire `markChildSpawning`/`onChildSpawned`/`markSpawnFailed` to transition reservation. | AC-2.3, AC-3.3 | adapt |
| 45 | `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts` | `@ptah-extension/rpc-handlers` | Carry `admittedRoute.usageRef` into `execution.codex.usageRef` and return it directly without redundant `usageRefForHome` lookup (`:656-671`); attach dedicated idempotent `releaseAdmittedRoute` disposer completely independent of optional `releasePtahCredential` (`:421-440,672-685`). | AC-4.10, AC-5.1, AC-6.3 | adapt |
| 46 | `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts` | `@ptah-extension/rpc-handlers` | Match cold-ledger and restarted ambient `codex-api` sessions via discovery without mixing managed card spend, refusing conflicting bound keys (`:350,520-528,571-588`). | AC-5.3, AC-5.6, AC-5.7, AC-5.8 | adapt |
| 47 | `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts` | `@ptah-extension/remote-access` | Add `'auth:signOutSharedCodexHome': HOST_ONLY` (`:118`). | AC-7.8 | adapt |
| 48 | `libs/backend/remote-access/src/lib/policy/remote-redactions.ts` | `@ptah-extension/remote-access` | Add `codexApiHome` zod allowlist projection (including `canSignOutSharedHome`) and `homeMissing`/`home-missing` support (`:70-93`). | AC-6.9, NFR-2 | adapt |
| 49 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts` | `@ptah-extension/rpc-handlers` | **S1, Claude-touching (D18/D19).** `provider:listAccounts` also serves `codex-api`. All other provider guards stay `claude` only; `revealAccountEmail` keeps strict parse, `missing-profile`, and `identity-unproved` untouched (`:348-356,395-401`). | AC-8.1, AC-8.2 | adapt |

### 2.6 Host compositions (Electron and headless `cli-engine`)

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 50 | `apps/ptah-electron/src/di/phase-2-libraries.ts` | `ptah-electron` | Register `SDK_PROVIDER_ACCOUNTS_SUPPORTED = true` (`:528-529`). | AC-4.9, NFR-6 | adapt |
| 51 | `apps/ptah-electron/src/di/codex-login-composition.ts` | `ptah-electron` | Wire `revalidateHome`, `markChildSpawning`, `onChildSpawned`, `markSpawnFailed` through `CodexAccountLoginClient.forHost` (`:61-64`) and `CodexLoginService`. | AC-2.6, AC-4.1 | adapt |
| 52 | `apps/ptah-electron/src/di/codex-lane-composition.ts` | `ptah-electron` | Use `selectCodexLaneHome` (explicit `intent` + `expectedWorkspaceId`), `withLaunchGate` + `beforeSpawn`, connection-aware `home(connection?)` (`:131-183,240-260,328-335,404-409,425`), carry `admittedRoute.usageRef`, release live consumer in dedicated idempotent disposer (`:384-389`). | AC-4.1, AC-4.3, AC-4.5, AC-4.8, AC-6.3 | adapt |
| 53 | `apps/ptah-electron/src/di/codex-runtime-composition.ts` | `ptah-electron` | Chat guard via `admitCodexRoute` + `withLaunchGate` + `beforeSpawn` (`:853-873`); invoke dedicated `releaseAdmittedRoute` on failed gate/open/cancel/dispose independent of `releasePtahCredential` (`:899-915`); wire `sessionMetadataReader` into `PlanLimitOwnerDiscoveryService`; background `capturePaths` (`:1120-1139`). | AC-4.1, AC-4.2, AC-4.10, AC-5.1, AC-6.3 | adapt |
| 54 | `libs/backend/cli-engine/src/lib/container.ts` | `@ptah-extension/cli-engine` | Register `SDK_PROVIDER_ACCOUNTS_SUPPORTED = true` and `SDK_ENSURE_ACCOUNT_STORE_OPEN` before `registerAuthProvidersServices` (`:764`). | AC-4.9, NFR-6 | adapt |
| 55 | `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts` | `@ptah-extension/cli-engine` | Await `openAccountDatabase()` before first lookup; use `selectCodexLaneHome` (explicit `intent` + `expectedWorkspaceId`) + `withLaunchGate` + `beforeSpawn`; proven subscription degraded path on registration/open/coordinator failure; carry `admittedRoute.usageRef` without second lookup; release live consumer on every exit (`:140-210`). | AC-4.2, AC-4.3, AC-4.9, AC-5.3, AC-6.3 | adapt |

`apps/ptah-electron/src/di/codex-usage-roots.ts` needs no change (`distinctUsageRoots` reads registered
profiles directly from the store, `codex-home-registry.ts:172-185`). `manifest.ts:217-221` consumes
`AuthRpcHandlers.METHODS` automatically. `agent-namespace.builder.ts:400` calls `agentSpawnConnectionRefusal`
from row 30 automatically. `host-source-registry.baseline.ts` needs no change (`host-source-registry.contract.spec.ts:17-34`).

### 2.7 Renderer

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 56 | `libs/frontend/core/src/lib/services/auth-state.service.ts` | `@ptah-extension/core` | Add `codexApiHome` signal; preserve `target` and `failedStep` in `recordCodexCommandOutcome` (`:193-206`); compare revisions only within the same home (`:1322-1326`); keep shared and API busy gating independent. | AC-6.5, AC-6.9, AC-6.13 | adapt |
| 57 | `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts` | `@ptah-extension/chat` | Target-home selection (design §8.0); branches M1, M2 (legacy only; ordinary neither-state `A`/`F`/`H` after invalidation), X (gated on `canSignOutSharedHome`), consumer filtering by `descriptor.home` with `consumersComplete: false` wording, unsupported-host compatibility. | AC-1.6, AC-6.1 to AC-6.4, AC-6.7, AC-6.8, AC-7.1, AC-7.5, AC-7.8 | adapt |
| 58 | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts` | `@ptah-extension/chat` | Migration callout, D23 warning, recovery rows from scoped `lastOutcome` + slot-state-aware neutral fallback (`saved` vs `missing` vs `unreadable`), `slot-only` store-only, bound consumers + `consumersComplete` (`:174-194`), shared-home sign-out `X` gated on `canSignOutSharedHome`, unsupported-host compatibility. | AC-6.3, AC-6.13, AC-7.1, AC-7.5, AC-7.7, AC-7.12 | adapt |
| 59 | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts` | `@ptah-extension/chat` | Consume `codexApiHome` (`phase`, `boundConsumers`, `consumersComplete`) for prompt B (`:161-202`). | AC-6.2, AC-6.3 | adapt |
| 60 | `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts` | `@ptah-extension/chat` | Codex (API) card reads `codexApiHome`; host-only write controls respect `isRemoteClient` (N6). | AC-3.1, AC-6.5, AC-6.9 | adapt |
| 61 | `libs/frontend/chat/src/lib/settings/providers/accounts/codex-account-presentation.ts` | `@ptah-extension/chat` | Pure word, dot, and hint model for states A to I and default row. | AC-6.6, AC-6.9, AC-3.9, NFR-2 | new |
| 62 | `libs/frontend/chat/src/lib/settings/providers/accounts/codex-default-account-row.component.ts` | `@ptah-extension/chat` | Separate default Codex account row (S4 excluded by D18). | AC-6.6, AC-8.7 | new |
| 63 | `libs/frontend/chat/src/lib/settings/providers/accounts/codex-api-account-row.component.ts` | `@ptah-extension/chat` | Codex (API) row: only `Open credentials`, `Check`, or `Try again` by state. | AC-6.6, AC-3.8, AC-3.9 | new |
| 64 | `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.ts` | `@ptah-extension/chat` | **S2, Claude-touching (D18/D19).** `provider = input<'claude' \| 'codex-api'>('claude')`; reads keyed on it; writes stay `claude`; Codex branch renders rows 62 and 63; `openCredentials` output. | AC-8.3, AC-6.6, AC-6.12 | adapt |
| 65 | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts` | `@ptah-extension/chat` | **S3, Claude-touching (D18/D19).** Id-keyed rule adds `ACCOUNTS` after `OVERVIEW` for `codex-api` only; `TABS_BY_KIND` and `connectionKind` stay unchanged (`:49-78`). | AC-8.4, AC-8.5 | adapt |
| 66 | `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts` | `@ptah-extension/chat` | **Claude-touching (D18/D19).** Use id-keyed tab helper (`:241-247`); explicit provider binding and `(openCredentials)` at `:103`. | AC-8.4, AC-6.6 | adapt |

Files that the diff must not touch (AC-8.7, design §1): `accounts/ambient-account-row.component.ts`,
`accounts/account-presentation.ts`, `accounts/account-detail-view.component.ts`. No existing Claude spec
file changes (AC-8.6).

Count: **66 production files** total — **60 existing files modified**, **6 new files created** (rows 22,
23, 24, 61, 62, 63), **0 conditional rows**. Section 7 lists all new spec files and the 2 non-Claude
existing spec updates.

---

## 3. Contracts

TypeScript is strict. No `any`. Every contract below is enforced at compile time and runtime boundaries.

### 3.1 Shared RPC types and discriminated command matrix — `rpc-auth.types.ts`, `rpc.types.ts`

```ts
/** Physical home targeted by a home-mutating Codex command. Only the host resolves paths. */
export type CodexHomeTarget = 'shared-home' | 'api-home' | 'new-api-home';
/** Target for store-only saves on a supporting host. Never provisions or mutates a home. */
export type CodexSaveOnlyTarget = 'slot-only';
export type CodexVerifiedOccupant = 'signedOut' | 'apiKey' | 'chatgpt';
export type CodexSeparationPhase = 'unsupported' | 'unavailable' | 'not-separated' | 'separated';

/** Safe, path-free consumer descriptor for "Affected now:" prompts (NFR-2). */
export interface CodexBoundConsumerDescriptor {
  readonly kind: 'chat' | 'lane' | 'background';
  readonly label: string;
  readonly connection: CodexConnectionId;
  readonly home: 'shared-home' | 'api-home';
  readonly processScope: 'local' | 'other-process';
}

/** Safe, secret-free outcome evidence scoped per (store_key, storage_key) for restart recovery. */
export interface CodexPersistedOutcomeSummary {
  readonly slotGeneration: number;
  readonly action: 'activate' | 'save-and-activate' | 'save-only' | 'delete' | 'shared-sign-out';
  readonly target: CodexHomeTarget | CodexSaveOnlyTarget;
  readonly storage: 'unchanged' | 'saved' | 'deleted' | 'failed';
  readonly activation: 'unchanged' | 'activated' | 'failed' | 'unconfirmed';
  readonly failedStep?: 'provisioning' | 'activation';
  readonly reason?: CodexCommandResult['reason'];
  readonly recordedAt: number;
}

/** Safe projection for the renderer. No path, digest, fingerprint, key, or profile ID. */
export interface CodexApiHomeView {
  readonly phase: CodexSeparationPhase;
  /** Absent for 'unsupported' and 'unavailable'. */
  readonly apiHome?:
    | { readonly kind: 'not-provisioned' }
    | { readonly kind: 'provisioned'; readonly snapshot: CodexHomeSnapshot };
  readonly consentWithdrawn: boolean;
  /** True only when separated and route-revision-bound proof confirms original Ptah shared account. */
  readonly canSignOutSharedHome: boolean;
  readonly boundConsumers: readonly CodexBoundConsumerDescriptor[];
  /** False when cross-process consumer evidence could not be read or recorded. */
  readonly consumersComplete: boolean;
  /** Present only when matching this storage's durable slotGeneration and not superseded. */
  readonly lastOutcome?: CodexPersistedOutcomeSummary;
}

/** auth:activateSavedCodexKey — NEVER permits M2. */
export type AuthActivateSavedCodexKeyParams =
  | { readonly target?: 'shared-home'; readonly expectedRevision: number; readonly confirmation: 'A' | 'F' | 'H' }
  | { readonly target: 'new-api-home'; readonly expectedRevision: number; readonly confirmation: 'H' }
  | { readonly target: 'api-home'; readonly expectedRevision: number; readonly confirmation: 'A' | 'F' | 'H' }
  | {
      readonly target: 'new-api-home';
      readonly expectedRevision: number;
      readonly expectedSharedRevision: number;
      readonly confirmation: 'M1';
    }
  | {
      readonly target: 'api-home';
      readonly expectedRevision: number;
      readonly expectedSharedRevision: number;
      readonly confirmation: 'M1';
      readonly expectedApiOccupant: CodexVerifiedOccupant;
    };

/** Codex branch of auth:setApiKey — NEVER permits M1. M2 is valid ONLY in proven legacy state. */
export type CodexSetApiKeyParams =
  | {
      readonly provider: 'codex';
      readonly apiKey: string;
      readonly intent: 'store-only';
      readonly target?: 'shared-home' | CodexSaveOnlyTarget;
      readonly expectedRevision: number;
    }
  | {
      readonly provider: 'codex';
      readonly apiKey: string;
      readonly intent: 'store-and-activate';
      readonly target?: 'shared-home';
      readonly expectedRevision: number;
      readonly confirmation: 'A' | 'F' | 'H';
    }
  | {
      readonly provider: 'codex';
      readonly apiKey: string;
      readonly intent: 'store-and-activate';
      readonly target: 'new-api-home';
      readonly expectedRevision: number;
      readonly confirmation: 'H';
    }
  | {
      readonly provider: 'codex';
      readonly apiKey: string;
      readonly intent: 'store-and-activate';
      readonly target: 'api-home';
      readonly expectedRevision: number;
      readonly confirmation: 'A' | 'F' | 'H';
    }
  | {
      readonly provider: 'codex';
      readonly apiKey: string;
      readonly intent: 'store-and-activate';
      readonly target: 'new-api-home';
      readonly expectedRevision: number;
      readonly expectedSharedRevision: number;
      readonly confirmation: 'M2';
      readonly d23WarningAcknowledged: true;
    }
  | {
      readonly provider: 'codex';
      readonly apiKey: string;
      readonly intent: 'store-and-activate';
      readonly target: 'api-home';
      readonly expectedRevision: number;
      readonly expectedSharedRevision: number;
      readonly confirmation: 'M2';
      readonly expectedApiOccupant: CodexVerifiedOccupant;
      readonly d23WarningAcknowledged: true;
    };

/** Codex branch of auth:deleteStoredKey. */
export interface CodexDeleteStoredKeyParams {
  readonly providerId: 'codex';
  readonly target?: 'shared-home' | 'api-home';
  readonly expectedRevision: number;
  readonly confirmation: 'C' | 'D' | 'I';
}

export type AuthSetCodexActiveAccountConsentParams = {
  readonly target?: 'shared-home' | 'api-home';
  readonly expectedRevision: number;
} & (
  | { readonly use: true; readonly confirmation: 'E' }
  | { readonly use: false; readonly confirmation?: never }
);

/** Separate shared-home sign-out (AC-7.8). Valid only when phase === 'separated' with safe proof. */
export interface AuthSignOutSharedCodexHomeParams {
  readonly target: 'shared-home';
  readonly expectedRevision: number;
  readonly confirmation: 'X';
}
```

`CodexCommandResult` (`rpc-auth.types.ts:138-156`) gains `readonly target?: CodexHomeTarget | CodexSaveOnlyTarget`
and `readonly failedStep?: 'provisioning' | 'activation'`. `AuthGetAuthStatusResponse` (`:313-314`) gains
`readonly codexApiHome?: CodexApiHomeView`.

**Backend command validation matrix** (enforced in `ApiKeyMethods` after Zod schema parse, before any mutation):

| Host / Phase / State | Command | Allowed `target` | Confirmation | Required revisions | Extra preconditions |
| --- | --- | --- | --- | --- | --- |
| `unsupported` | `save` (`store-only`) | omitted or `shared-home` | none | `expectedRevision` = shared rev | Existing guard (`api-key-methods.ts:338-341`) |
| `unsupported` | `save` (`store-and-activate`), `activate` | omitted or `shared-home` | `A`/`F`/`H` | `expectedRevision` = shared rev | Existing single-home guard |
| `unsupported` | `delete`, `consent`/`stop` | omitted or `shared-home` | `C`/`D`/`I`, `E`/none | `expectedRevision` = shared rev | Existing single-home guard |
| `unsupported` | `shared-sign-out` or `M1`/`M2`/`api-home`/`new-api-home` | — | — | — | Always refuse (`confirmation-required`) |
| `unavailable` | Any Codex key command | — | — | — | Always refuse (`unavailable`) |
| `not-separated` (neither, unprovisioned) | `save` (`store-only`) | `slot-only` | none | `expectedRevision` = shared rev | No provisioning, no home reconciliation (AC-1.2) |
| `not-separated` (neither, provisioned) | `save` (`store-only`) | `slot-only` | none | `expectedRevision` = API rev | Clears markers via slot rule; no home reconciliation (R1-F12) |
| `not-separated` (neither, unprovisioned) | `save` (`store-and-activate`), `activate` | `new-api-home` | `H` | `expectedRevision` = shared rev | Fresh provisioned home must probe `signedOut` (AC-1.6) |
| `not-separated` (neither, provisioned) | `save` (`store-and-activate`), `activate` | `api-home` | `A`/`F`/`H` | `expectedRevision` = API rev | Letter must match verified API occupant; also used for post-invalidation retry after M2 (R1-F12) |
| `not-separated` (legacy, unprovisioned) | `save` (`store-only`) | `slot-only` | none | `expectedRevision` = shared rev | Clears markers via slot rule -> neither state (AC-7.11); no provisioning |
| `not-separated` (legacy, provisioned) | `save` (`store-only`) | `slot-only` | none | `expectedRevision` = shared rev | Clears markers via slot rule -> neither state (AC-7.11); no home reconciliation (R1-F12) |
| `not-separated` (legacy, unprovisioned) | `activate` (M1) | `new-api-home` | `M1` | `expectedRevision` = shared rev, `expectedSharedRevision` = shared rev | Proven `ptahActivated` on shared home; fresh API home `signedOut` |
| `not-separated` (legacy, provisioned) | `activate` (M1 retry, F3) | `api-home` | `M1` | `expectedRevision` = API rev, `expectedSharedRevision` = shared rev | Proven `ptahActivated` on shared home; `expectedApiOccupant` matches live API probe |
| `not-separated` (legacy, unprovisioned) | `save` (`store-and-activate`, M2) | `new-api-home` | `M2` + `d23WarningAcknowledged: true` | `expectedRevision` = shared rev, `expectedSharedRevision` = shared rev | Proven legacy state (`ptahActivated` or `activeAccountConfirmed`); D23 validated BEFORE invalidation |
| `not-separated` (legacy, provisioned) | `save` (`store-and-activate`, M2 retry, F3) | `api-home` | `M2` + `d23WarningAcknowledged: true` | `expectedRevision` = API rev, `expectedSharedRevision` = shared rev | Proven legacy state ONLY (never after invalidation); `expectedApiOccupant` matches live API probe; D23 validated BEFORE invalidation |
| `not-separated` (legacy or neither, provisioned or not) | `delete`, `consent`/`stop` | `shared-home` | `C`/`D`/`I`, `E`/none | `expectedRevision` = shared rev | Existing branch rules on shared home; `C` requires matching `owner_storage_key` |
| `separated` | `save` (`store-only`) | `slot-only` | none | `expectedRevision` = API rev | Clears markers & route auth via slot rule; no home reconciliation (AC-6.8, AC-6.13) |
| `separated` | `save` (`store-and-activate`), `activate` | `api-home` | `A`/`F`/`H` | `expectedRevision` = API rev | Letter must match verified API occupant |
| `separated` | `delete`, `consent`/`stop` | `api-home` | `C`/`D`/`I`, `E`/none | `expectedRevision` = API rev | Never touches shared home; `C` requires matching `owner_storage_key` |
| `separated` | `auth:signOutSharedCodexHome` | `shared-home` | `X` | `expectedRevision` = shared rev | Requires route-revision-bound `migrated_shared_*` proof matching `callerStorageKey` & live `apiKey` (AC-7.8, R1-F12) |

Any omitted `target` on a supporting host (`phase !== 'unsupported'`) is refused with `confirmation-required`.

### 3.2 Durable records — `codex-home-coordinator.ts` (Schema version 2)

**Local activation record** (`IStateStorage` key `codex.connectionActivation.v1`). Shape stays
`{ slotGeneration: number; homes: Record<digest, Marker> }` (`codex-activation-state.ts:5-13`).
`valid()` (`:19-31`) and `codex-activation-state.spec.ts` stay unchanged. It holds only `slotGeneration` and
legacy/unsupported-host ambient markers — **never** the separation decision or API-home authority.

**Coordination database** (`~/.ptah/state/codex-home-coordination.sqlite`, `register-providers.ts:131-139`)
is the **sole durable authority** for API-home state, per-route authorization, launch fencing, and outcomes:

```sql
-- SCHEMA_VERSION = 2. Applied when user_version < 2 inside the existing BEGIN IMMEDIATE migration.
-- Existing table codex_home_reservations gains:
ALTER TABLE codex_home_reservations ADD COLUMN spawn_state TEXT NOT NULL DEFAULT 'not-spawned'
  CHECK (spawn_state IN ('not-spawned', 'spawning', 'spawned'));

CREATE TABLE IF NOT EXISTS codex_api_home (
  store_key TEXT NOT NULL PRIMARY KEY CHECK (length(store_key) = 64),
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  pending_profile_id TEXT,
  profile_id TEXT,
  home_digest TEXT CHECK (home_digest IS NULL OR length(home_digest) = 64),
  route_fingerprint TEXT,
  separated_at INTEGER,
  consent_withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (consent_withdrawn IN (0, 1)),
  migrated_shared_fingerprint TEXT,
  migrated_shared_revision INTEGER CHECK (migrated_shared_revision IS NULL OR migrated_shared_revision >= 0),
  migrated_shared_storage_key TEXT CHECK (migrated_shared_storage_key IS NULL OR length(migrated_shared_storage_key) = 64),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS codex_route_auth (
  route_fingerprint TEXT NOT NULL PRIMARY KEY,
  auth_kind TEXT NOT NULL CHECK (auth_kind IN ('ptah', 'external')),
  credential_revision INTEGER NOT NULL CHECK (credential_revision >= 0),
  owner_store_key TEXT NOT NULL CHECK (length(owner_store_key) = 64),
  owner_storage_key TEXT NOT NULL CHECK (length(owner_storage_key) = 64),
  slot_generation INTEGER CHECK (slot_generation IS NULL OR slot_generation >= 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS codex_store_launch_leases (
  lease_id TEXT NOT NULL PRIMARY KEY,
  store_key TEXT NOT NULL CHECK (length(store_key) = 64),
  route_fingerprint TEXT NOT NULL,
  phase_guard TEXT NOT NULL CHECK (phase_guard IN ('not-separated', 'separated')),
  host_pid INTEGER NOT NULL,
  host_machine TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS codex_store_launch_leases_store ON codex_store_launch_leases(store_key);

CREATE TABLE IF NOT EXISTS codex_command_outcomes (
  store_key TEXT NOT NULL CHECK (length(store_key) = 64),
  storage_key TEXT NOT NULL CHECK (length(storage_key) = 64),
  slot_generation INTEGER NOT NULL CHECK (slot_generation >= 0),
  target_home_digest TEXT CHECK (target_home_digest IS NULL OR length(target_home_digest) = 64),
  attempt_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  storage_result TEXT NOT NULL,
  activation_result TEXT NOT NULL,
  failed_step TEXT,
  reason TEXT,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (store_key, storage_key)
);

CREATE TABLE IF NOT EXISTS codex_live_consumers (
  admission_id TEXT NOT NULL PRIMARY KEY,
  home_digest TEXT NOT NULL CHECK (length(home_digest) = 64),
  connection TEXT NOT NULL CHECK (connection IN ('openai-codex', 'codex-api')),
  consumer_kind TEXT NOT NULL CHECK (consumer_kind IN ('chat', 'lane', 'background')),
  host_pid INTEGER NOT NULL,
  host_machine TEXT NOT NULL,
  child_pid INTEGER,
  started_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS codex_live_consumers_home ON codex_live_consumers(home_digest);
```

- `store_key` is `sha256(normalizePathKey(realpathOrResolve(dbPath)))` from `SqliteConnectionService.dbPath`
  (`db-path.ts:54-65`). Production, dev, test, and `PTAH_DB_PATH` databases are isolated.
- `storage_key` is `sha256(normalizePathKey(realpathOrResolve(stateFilePath)))` from `IStateStorage`.
  No raw path, key, or label is stored anywhere in SQLite (NFR-1, NFR-2, NFR-3).
- `generation >= 0` has no permanent ceiling of 15.
- `codex_live_consumers` is observational only: `reserve()` ignores it so live runs never block transitions (AR-2).

### 3.3 Additive admission port and launch fence — `codex-account-admission.port.ts`

Package `@ptah-extension/auth-providers-tokens` is private (`package.json:4`) and has zero external callers
of `CodexAccountAdmissionPort`. To preserve every existing symbol and keep zero upward dependency on
`@ptah-extension/auth-providers` (R1-F15), all changes are **strictly additive**:

- Keep existing `CodexHomeRef`, `CodexRunEvidence`, `admitCodexRoute`, `recordRunEvidence`,
  `previewCodexRoute`, `recordLeaseChild`, and `releaseCodexRoute` on `CodexAccountAdmissionPort`.
- Keep `CanonicalProviderAccountRoute` **internal** to `CodexAccountAdmissionService` (indexed by
  `admissionId`), never referencing `auth-providers` from `auth-providers-tokens`.
- Add:

```ts
export type CodexRunConsumer =
  'chat' | 'lane' | 'lane-catalog' | 'lane-preflight' | 'background' | 'probe';

export interface CodexStoredBinding {
  readonly normalizedHome: string;
  readonly providerId: CodexConnectionId;
  readonly workspaceId: string;
  /** Optional persisted ambient usage ref for outage-resilient verified legacy resume. */
  readonly codexUsageRef?: string;
}

// Additive optional fields on CodexAccountAdmissionRequest:
//   readonly intent?: 'fresh' | 'resume';
//   readonly consumer?: CodexRunConsumer;
//   readonly storedBinding?: CodexStoredBinding;
//   readonly expectedWorkspaceId?: string;
//
// Additive optional fields on CodexAdmittedRoute:
//   readonly admittedPhase?: CodexSeparationPhase;
//   readonly origin?: 'new-start' | 'bound-resume' | 'verified-legacy-resume';
//   readonly admissionId?: string;
//   readonly degradedCoordination?: true;
//   readonly degradedUnattributedUsage?: true;
//
// Additive methods on CodexAccountAdmissionPort:
//   withLaunchGate<T>(
//     route: CodexAdmittedRoute,
//     spawn: (beforeSpawn: () => void) => Promise<{ readonly result: T; readonly childPid?: number }>,
//   ): Promise<T>;
//   isRouteCurrent(route: CodexAdmittedRoute): Promise<boolean>;
//   recordConsumerChild(admissionId: string, childPid: number): void;
```

Order inside `admitCodexRoute(request)`:
1. Refuse if disposed.
2. **Validate `intent` and binding BEFORE any probe or child (R1-F11):**
   - If `intent === 'resume'` and `storedBinding === undefined` -> refuse immediately (`not-admitted`).
   - If `intent === 'resume'` and (`storedBinding.workspaceId !== expectedWorkspaceId` or
     `storedBinding.providerId !== request.provider`) -> refuse immediately (`not-admitted`).
   - If `intent === 'fresh'` and `storedBinding !== undefined` -> refuse immediately (`not-admitted`, AC-4.11).
3. Await `ensureAccountStoreOpen()` (if registered) and call `selectHome(request)`.
4. Resolve and revalidate physical route (`CodexHomeRegistry.resolve(ref)` normally, or
   `resolveAmbientForSubscriptionDegraded()` on proven `openai-codex` during store/coordinator outage, or
   physical ambient verification on verified legacy resume). Changed leaf refuses with `route-changed` (AC-2.6, AC-4.6).
   Store `CanonicalProviderAccountRoute` internally under `admissionId`.
5. Reclaim stale holds (`reclaimStaleHolds`) and check `lock.isFree(home)` + per-home queue (skipped only for
   proven `openai-codex` when `degradedCoordination === true`, where in-process `HomeQueue` still enforces busy).
6. Certify account via `CodexHomeAuthService.admit(home, connection)`:
   - For fresh `codex-api` when `phase === 'not-separated'`, wrap the admission probe's spawn in
     `acquireLaunchFence(storeKey, routeFingerprint, 'not-separated', ...)` + `beforeSpawn` revalidation so
     even an admission probe cannot start on the ambient home after separation (R1-F2)!
7. Resolve `usageRef`:
   - Normal path: `CodexAccountRefService.refForHome(home)`.
   - Verified legacy resume during `ProviderAccountStore` outage: `ambientRefForVerifiedResume(...)`, or
     validated persisted `storedBinding.codexUsageRef` (ambient format only) if `ptah.sqlite` is also down;
     otherwise fail closed.
   - Proven `openai-codex` subscription during store outage (`degradedCoordination` / `store-open-failed`):
     try `refForHome`; if unavailable, set `usageRef = ''` and `degradedUnattributedUsage = true` (safe
     unattributed usage — never blocks ChatGPT start, never invents a profile ID, R1-F9).
8. Register live consumer (for `'chat' | 'lane' | 'background'`) in local map and (best-effort on degraded
   subscription) `codex_live_consumers`; record `consumersIncomplete = true` if SQLite insert fails.
9. Return frozen `CodexAdmittedRoute`.

Refusal logs emit only a fixed stage word and code (`provider-account.service.ts:217-222`). No path, digest,
or label is logged (NFR-2).

### 3.4 `CodexApiHomeService` — `codex-api-home.service.ts`

```ts
export interface CodexApiHomeSelection {
  readonly home: CodexHomeRef;
  readonly origin: 'new-start' | 'bound-resume' | 'verified-legacy-resume';
  readonly phase: CodexSeparationPhase;
}

export interface CodexCommandPreflightState {
  readonly phase: CodexSeparationPhase;
  readonly apiRecord: CodexApiHomeRecord | null;
  readonly apiHomePath: string | null;
  readonly sharedRevision: number;
  readonly sharedCredentialRevision: number;
  readonly sharedBusy: boolean;
  readonly sharedProof: 'ptah' | 'external' | 'none' | 'unreadable';
  readonly slotGeneration: number | undefined;
  readonly canSignOutSharedHome: boolean;
}
```

- **`view()` (display read only):** Called ONLY by `AuthStatusCache.readCodexApiHome()`. Never called by
  command preflight. Reads `phase()`, probes the API home only when provisioned, reads live consumers from
  `codex_live_consumers` (reclaiming dead owners and building safe distinct peer labels, section 5.3),
  computes `canSignOutSharedHome`, and projects `lastOutcome` from `codex_command_outcomes` ONLY when
  `(store_key, storage_key)` and `slot_generation === currentLocalSlotGeneration` match (R1-F13).
- **`preflightCommandState()` (side-effect-free command validation):** Never calls `view()` and never
  probes the non-target home. Reads `phase()`, `codex_api_home`, `codex_route_auth`, `codex_home_state`,
  `CodexHomeAuthService.peekHomeState(sharedHome)` (in-memory revision/busy only), and local durable
  `slotGeneration` via `readFresh` with zero ambient child spawns and zero marker clearing.
- **`selectHome(request)` rules:**

| Request (`intent`, connection) | `unsupported` | `not-separated` | `separated` | `unavailable` |
| --- | --- | --- | --- | --- |
| `openai-codex`, any | ambient | ambient | ambient | ambient (degraded subscription path, section 4.D) |
| `codex-api`, `fresh` | ambient | ambient | API home; refuse if unresolvable (AC-4.7) | refuse |
| `codex-api`, `resume` bound to API home | refuse | API home | API home | refuse |
| `codex-api`, `resume` bound to ambient home | ambient | ambient | ambient (`verified-legacy-resume`) if `admit(ambient, 'codex-api')` passes (AC-4.10); else refuse | ambient (`verified-legacy-resume`) if stored ambient binding + `admit(ambient, 'codex-api')` pass and ambient is proved not the API home (AC-4.7, AC-4.10); else refuse |
| `codex-api`, `resume` with missing/wrong workspace/other home | refuse | refuse | refuse | refuse |

### 3.5 Per-home exclusion, slot queue, and reservation handle — `codex-home-auth.service.ts`

```ts
export interface CodexHomeReservationHandle {
  readonly reservationId: string;
  readonly routeFingerprint: string;
  readonly revision: number;
  markChildSpawning(): void;
  recordChildPid(childPid: number): void;
  markSpawnFailed(): void;
  release(): boolean;
}

export interface CodexHomeTransitionLock {
  reserve(canonicalHome: string, kind: 'api-key' | 'sign-in' | 'sign-out'): CodexHomeReservationHandle;
  isFree(canonicalHome: string): boolean;
  flushPendingReleases(): void;
}
```

- `queues` becomes `WeakMap<IStateStorage, Map<string /* codexHomeDigest */, HomeQueue>>`.
- `slotQueues` becomes `WeakMap<IStateStorage, SlotQueue>` serializing all slot-mutating and slot-dependent
  commits (`save`, `delete`, `activate`, `M1`, `M2`, `slot-only`) without blocking independent ChatGPT sign-ins.
- `saveSlotOnly(expectedRevision, targetHome, saveFn)` runs ONLY inside `slotQueue` without calling `reconcile`
  or spawning any probe child (R1-F8).
- Lock failure policy (AR-10): if `reserve` or `isFree` throws `unavailable-storage`, shared-home `openai-codex`
  transitions fall back to the in-process `HomeQueue` (preserving AC-4.2), while API-home transitions and
  starts always fail closed (NFR-5).

### 3.6 Transactional state storage contract — `cli-state-storage.ts`, `electron-state-storage.ts`

```ts
export interface TransactionalStateStorage extends IStateStorage {
  /** SHA-256 hex digest of canonical state file path (never raw path). */
  storageIdentityKey(): string;
  /** Strict committed disk read: ENOENT -> { ok: true, value: undefined }; error/non-object -> { ok: false }. */
  readFresh<T>(key: string): { readonly ok: true; readonly value: T | undefined } | { readonly ok: false };
  /** Locked disk read-merge-write with pre-rename validation, unique temp file, and atomic rename. */
  updateAtomic<T>(
    key: string,
    mutate: (current: T | undefined) => Promise<{ readonly commit: true; readonly next: T } | { readonly commit: false }>,
  ): Promise<boolean>;
}
```

Both `CliStateStorage` and `ElectronStateStorage` implement `TransactionalStateStorage` (section 4.C).
`CodexActivationState` uses `readFresh` and `updateAtomic` when present, validates v1 schema before every
write, and keeps its per-storage `AsyncLock` for in-process serialization and test fakes.

### 3.7 Explicit lane home helper and public spawn path — `codex-lane-home.ts`, `agent-spawn-args.schema.ts`, `cli-detection.service.ts`

`selectCodexLaneHome(deps, request)` takes `{ intent: 'fresh' | 'resume', expectedWorkspaceId: string, connection?: CodexConnectionId, stored?: CodexStoredBinding, runId: string }` and returns `Promise<CodexAdmittedRoute>`.

1. **Resume (`request.intent === 'resume'`):** Require `request.stored !== undefined`,
   `stored.workspaceId === expectedWorkspaceId`, and (if `request.connection` is set)
   `stored.providerId === request.connection` BEFORE any probe or child spawn (R1-F11). Missing or conflicting
   resume throws `CodexLaneResumeIdentityError` immediately. Valid resume calls `admitCodexRoute({ intent: 'resume', ... })`.
2. **Explicit fresh connection (`request.intent === 'fresh'` and `request.connection` present):**
   Call `admitCodexRoute({ intent: 'fresh', provider: connection, consumer: 'lane', runId, expectedWorkspaceId })`.
   If `phase === 'unavailable'` and `connection === 'codex-api'`, refuse immediately with zero ambient probe.
3. **Implicit fresh connection (`request.intent === 'fresh'` and `request.connection === undefined`):**
   - `phase === 'unsupported'` or `'not-separated'`: probe ambient home (fenced if `apiKey`); `chatgpt` ->
     `openai-codex`, `apiKey` -> `codex-api`; admit ambient route.
   - `phase === 'separated'`: probe ambient home; if `chatgpt` -> admit ambient `openai-codex`; if `unreadable`
     -> throw `'Codex lane account unavailable.'` (never fall over to API on probe failure); else admit API home `codex-api`.
   - `phase === 'unavailable'`: probe ambient home ONLY for proven `chatgpt` -> admit ambient `openai-codex`
     via degraded subscription path (section 4.D). Any other result (`apiKey`, `signedOut`, `unreadable`)
     throws `'Codex lane account unavailable.'` (never infers `codex-api` on failure).

**Public entry & caller wiring (R1-F11):**
- `agent-spawn-args.schema.ts:65-97,130,192` accepts `'openai-codex' | 'codex-api'` for `cli === 'codex'`
  (with `!ptahCliId`) and rejects cross-family IDs; `agent-namespace.builder.ts:400` inherits the exact check.
- `AgentProcessManager` (`:920-943`) calls `cliDetection.getDetection(cli, { nativeConnectionId })`, forwards
  `intent` and `expectedWorkspaceId`, verifies `SdkHandle.nativeConnectionId` ack (`:1671-1675`, set ONLY when
  explicitly requested), and passes `sdkHandle.codexExecutionHome` to `laneOwners.ownerForLane` (`:2041-2049`).
- `CliDetectionService` (`:412,657`) scopes in-flight/result/model caches per `${cli}:${nativeConnectionId ?? 'default'}`.
- `AgentMessageCoordinatorService` (`:657`) passes `{ nativeConnectionId, resumeSessionId, expectedWorkspaceId }`
  to `adapter.stoppedLaneCatalog` and scopes `catalogs` by route.
- `CodexAppServerLaneAdapter.runSdk` (`:473-486`) uses `resolved.admittedRoute.usageRef` directly instead of
  calling `this.profiles.usageRefForHome(normalizedHome)` a second time after admission (R1-F10).

---

## 4. Gate 2 blockers

### A. RK-11 — single-store separation commit & route credential-version binding (R1-F1, R1-F3, R1-F12)

**Eliminating the cross-store split.** Revision 1 spread separation over host-local `global-state.json` (C1)
and SQLite (C2) with a `pending-commit` state. Revision 2 removes C1/C2 and `pending-commit` completely:
`codex-home-coordination.sqlite` is the **sole durable authority** for separation (`codex_api_home.separated_at`)
and per-route authorization (`codex_route_auth`).

**Single-store write order of first API-home activation (or M1 / M2):**

| Step | Durable write | Store | Failure behavior |
| --- | --- | --- | --- |
| P0 | `pending_profile_id = profileIdForRequest(requestIdFor(g))` | `codex_api_home` (SQLite `BEGIN IMMEDIATE`) | Aborts before leaf creation; legacy intact |
| P1 | Profile row + `0700` leaf | `ptah.db` + filesystem | Legacy intact; no slot/marker change (AC-1.9) |
| P2 | `profile_id`, `home_digest`, `route_fingerprint`, `pending_profile_id = NULL` | `codex_api_home` (SQLite `BEGIN IMMEDIATE`) | Next locked call repairs P2 using matching `pending_profile_id` (section 4.B) |
| T0 (M2 2b only) | Record `migrated_shared_fingerprint`, `migrated_shared_revision`, `migrated_shared_storage_key` while `ptahActivated` is still proven | `codex_api_home` (SQLite `BEGIN IMMEDIATE`) | Refusal stops before `invalidateSlot`; legacy intact |
| T1 | Clear API `codex_route_auth` (or `invalidateSlot` on M2 — bumps `slotGeneration`, clears local markers, deletes `ptah` `codex_route_auth` for `myStorageKey`) | SQLite + local activation file | Failure stops before login (AC-7.12 row 2 on M2) |
| T2 | Login writes credential into API home (`recordChildPid` committed BEFORE RPC) | Codex child (`CODEX_HOME` = API home) | Legacy intact on M1; AC-7.12 row 4 on M2 |
| **C (single commit)** | In **ONE** SQLite `BEGIN IMMEDIATE` transaction (`commitApiHomeActivation`): (1) verify caller holds `reservationId` on `apiRouteFingerprint` and `codex_api_home` binding matches; (2) verify zero live `'not-separated'` rows in `codex_store_launch_leases(storeKey)` (bounded backoff wait up to 2 s); (3) set `separated_at = COALESCE(separated_at, now)`, `consent_withdrawn = 0`, and (for M1) `migrated_shared_*`; (4) delete reservation and bump `codex_home_state.credential_revision` to `R_new`; (5) upsert `codex_route_auth(apiRouteFingerprint, auth_kind='ptah', credential_revision=R_new, owner_store_key=storeKey, owner_storage_key=myStorageKey, slot_generation=currentSlotGen)`; (6) clear `codex_command_outcomes(storeKey, myStorageKey)` | `codex-home-coordination.sqlite` (ONE transaction) | On failure/rollback: `separated_at` stays `NULL` (or prior value), reservation released in `finally` -> returns `activation: 'failed'`, legacy intact on M1 (AC-7.7, AC-7.9), Row 4 on M2. On commit: returns `activation: 'activated'` (AC-7.12 Row 5) and EVERY host immediately sees `separated`! |

**Invariant S (single-store, cross-host).** Before transaction **C** commits, `separated_at IS NULL` and
every host sees `not-separated` (legacy intact, AC-7.2, AC-7.7, AC-7.9). The instant transaction **C**
commits, `separated_at IS NOT NULL` and `codex_route_auth` is valid at `R_new`, so every host (Electron and
headless `cli-engine`) immediately sees `separated`. Once `separated_at` is set, no SQL statement can ever
clear it (one-way separation, AC-7.10).

**Shared credential-version binding & peer-mutation invalidation (R1-F3):**
- Every credential mutation on ANY physical route `F` by ANY process bumps `codex_home_state.credential_revision`
  (via `reserve`, `releaseReservation`, `reclaim`, `releaseHold`, `commitApiHomeActivation`, `recordRouteAuth`,
  `clearRouteAuth`).
- `codex_route_auth(F)` is valid ONLY when `auth.credential_revision === codex_home_state.credential_revision`!
- **Logout / delete branch `C` authorization:** `ptahActivated` for a key-owning host (`myStorageKey`) is
  true ONLY when:
  `auth.auth_kind === 'ptah' && auth.credential_revision === currentRev && auth.owner_storage_key === myStorageKey && auth.slot_generation === localSlotGen && localSlot === 'saved'`.
  Therefore, if Profile B replaces key A with key B on a shared physical route `F`, `owner_storage_key`
  changes to `storageB` and `credential_revision` advances -> Profile A sees `ptahActivated = false`,
  immediately invalidates any stale local marker, and **cannot sign B out**!
- **Admission authorization (`codex-api`):**
  1. `auth.credential_revision === currentRev` AND live probe === `'apiKey'`.
  2. If `auth.auth_kind === 'ptah'`:
     - If caller owns the activating storage (`auth.owner_storage_key === myStorageKey`): requires `localSlot === 'saved'` and `auth.slot_generation === localSlotGen` (if `localSlot === 'missing'`, clears `codex_route_auth` and refuses!).
     - If caller has a **different** storage (`auth.owner_storage_key !== myStorageKey`):
       - If caller has a competing local saved key (`localSlot === 'saved'`) OR belongs to a different account store (`auth.owner_store_key !== myStoreKey`): **REFUSE!** (Profile A with key A can NEVER admit Profile B's key B — R1-F3!)
       - If caller belongs to the **same account store** (`auth.owner_store_key === myStoreKey`) AND holds no competing local key (`localSlot === 'missing'`, i.e., headless `cli-engine` sharing `~/.ptah/ptah.sqlite` with Electron): **ADMIT** for execution without transferring any secret or credential file (positive AC-4.3 / AC-4.8 headless matrix)!
  3. If `auth.auth_kind === 'external'`: requires `auth.owner_store_key === myStoreKey`, `localSlot === 'missing'`, and `auth.credential_revision === currentRev` (any peer mutation bumps `credential_revision` and invalidates consent immediately!).
- **Legacy v1 reader upgrade compatibility (AC-7.2):**
  On `not-separated` ambient home ONLY, when `codex_route_auth` has no row for `ambientFingerprint` AND
  `codex_home_state.credential_revision === 0` (zero mutations since upgrade), `CodexHomeAuthService` honors
  the existing v1 marker in `codex.connectionActivation.v1`. The first mutation on that route bumps
  `credential_revision >= 1` and transitions it permanently onto `codex_route_auth`.
- **Unknown probe after separation (AC-7.10):**
  `reconcile` clears `codex_route_auth` for `apiRouteFingerprint` (and bumps `credential_revision`, leaving
  `consent_withdrawn = 0`), while `codex_api_home.separated_at` stays untouched. Fresh `codex-api` starts
  still route only to the API home and fail closed, never falling back to the ambient home.
- **Occupied, uncommitted API home retry (F3) & post-invalidation retry (R1-F12):**
  - On M1 failure after T2 before commit **C**: `separated_at` is still `NULL`, legacy admission stays valid,
    and retry uses `M1` on `target: 'api-home'` with `expectedApiOccupant` (showing truthful API-home
    replacement copy when occupied, creating no second account).
  - On M2 failure AFTER `invalidateSlot()` (Row 3 or Row 4): legacy proof is gone, state is **neither**, and
    retry uses **ordinary neither-state activation** (`target: 'api-home'`, `A`/`F`/`H`, NOT `M2`).
- **Safe `X` eligibility after M1 AND M2 case 2b (AC-7.8, R1-F12):**
  `canSignOutSharedHome` and `auth:signOutSharedCodexHome` (`X`) succeed ONLY when `phase === 'separated'`,
  `migrated_shared_fingerprint === currentSharedFingerprint`, `migrated_shared_revision === currentSharedCredentialRevision`,
  `migrated_shared_storage_key === callerStorageKey`, and live shared probe === `'apiKey'`. Works after M1
  and M2 case 2b (originally `ptahActivated`), never after M2 case 2a (external account), and auto-invalidates
  the instant any peer or external change mutates the shared home.

### B. RK-12 — P0/P1/P2 provisioning lock, lost-history detection, pre-leaf alias check, and unbounded generation (R1-F7, R1-F15)

**Zero-profile reads are strictly read-only:** `phase()`, `view()`, `preflightCommandState()`, and
`selectHome()` NEVER call `addCodexAccount` or insert P0.

**Every provisioning or repair runs inside `CodexHomeCoordinator.provisionApiHome(storeKey, attempt)`:**
1. Enter `BEGIN IMMEDIATE` in `codex-home-coordination.sqlite` and re-list live `codex-api` rows via
   `ProviderAccountService.list('codex-api')`.
2. If `rows.length > 1` -> refuse with `conflict` (D-P2).
3. If `rows.length === 1`:
   - Inspect `codex_api_home` for `storeKey`:
     - **Row ABSENT, OR (`profile_id IS NULL` AND `pending_profile_id !== row.profileId`), OR (`profile_id IS NOT NULL` AND `profile_id !== row.profileId`):**
       **Lost history or foreign profile!** Refuse fail-closed (`unavailable-storage` / `conflict`). NEVER
       silently adopt or treat as `not-separated` (closes coordinator-DB-loss history wipe!).
     - **`profile_id IS NULL` AND `pending_profile_id === row.profileId` (proven crash between P1 and P2):**
       Resolve via `CodexHomeRegistry.resolve({ kind: 'named', provider: 'codex-api', profileId })` (refuses
       ambient alias, AC-1.8), write `profile_id`, `home_digest`, `route_fingerprint`, `pending_profile_id = NULL`,
       and commit P2!
     - **`profile_id === row.profileId`:** verify `home_digest` and `route_fingerprint` match (else refuse `route-changed`).
   - **Contender check on BOTH repaired and already-bound branches (R1-F7):**
     If caller requested `expectNew: true` (`target: 'new-api-home'`) AND `callerProfileId !== row.profileId`
     (or `profile_id` was already committed before this request), refuse as losing contender (`conflict` /
     `confirmation-required`, AC-1.5)!
4. If `rows.length === 0`:
   - If `codex_api_home.profile_id IS NOT NULL` (vanished profile row) -> refuse `conflict`.
   - Read current `generation = g`, derive `requestId = requestIdFor(storeKey, g)`, and call
     `ProviderAccountService.previewCodexManagedLeafPath(requestId)` (row 15, B2).
   - **Pre-leaf ambient alias check (R1-F7):** Compare the candidate leaf path against the normalized ambient
     path (`normalizeCodexHomeKey(resolve(ambientResolver.path), process.platform)` with symlink resolution on
     longest existing parent — works even when the ambient path does not exist on disk yet!). If equal or
     aliased, refuse `conflict` **BEFORE creating any directory** (AC-1.8)!
   - **Commit P0** (`INSERT/UPDATE codex_api_home` setting `pending_profile_id = candidateProfileId`, `profile_id = NULL`).
   - **Run P1:** Call `ProviderAccountService.addCodexAccount('codex-api', 'Codex (API)', requestId)`.
   - Resolve via `CodexHomeRegistry.resolve` (verifies `0700` leaf identity and no ambient alias).
   - **Commit P2:** Update `codex_api_home` setting `profile_id`, `home_digest`, `route_fingerprint`, `pending_profile_id = NULL`.
5. On `ProviderAccountStoreError('conflict')` from `addCodexAccount`:
   - Call authoritative `ProviderAccountService.inspectCodexRequestOrphan(requestId)` (row 15, B2 — no private
     helper call outside its owning batch, R1-F15).
   - If `!hasDbRow && leafExistsOnDisk` (proven orphan): commit `generation = g + 1`, `pending_profile_id = NULL`
     (never adopts or deletes the leaf, AC-1.10), and return `failedStep: 'provisioning'` (`conflict`, AC-1.7).
   - Unbounded `generation >= 0`, bounded per-request `maxAttemptsPerRequest` (default `1`, max `4`); exhaustion
     preserves committed advance and logs only `provisioning-attempt-budget-exhausted`.

### C. RK-14 — OS-safe CLI storage lock and Electron atomic storage (R1-F4, R1-F6)

**All 8 direct writers** of `codex.connectionActivation.v1` remain at `codex-home-auth.service.ts:162,164,167,172,178,208,212,259`.

**Changes in `libs/backend/platform-cli/src/implementations/cli-state-storage.ts` (row 9):**
1. **Parent directory first + OS-safe SQLite sidecar lock (`${this.filePath}.lock.sqlite`):**
   - Calls `await fsPromises.mkdir(path.dirname(this.filePath), { recursive: true })` BEFORE opening the lock.
   - Acquires a SQLite `BEGIN IMMEDIATE` transaction on `${this.filePath}.lock.sqlite` using the exact
     `resolveLockOpener()` (`node:sqlite` `DatabaseSync` with `better-sqlite3` Node-API 10 fallback, `timeout: 0`,
     `LOCK_WAIT_MS = 5_000`, `LOCK_RETRY_MS = 25`) proven in `cli-secret-storage.ts:57-98,194-229`.
   - **Never deletes `.lock.sqlite`** — its inode outlives every holder and contender, eliminating every
     takeover/replacement race across 3+ processes!
   - **OS kernel automatically releases the lock on process death at any point**, including death before any
     metadata write!
   - Explicit lock-acquire failure (timeout or SQLite open error) rejects without modifying memory or disk.
   - Nested inside a static in-process per-canonical-path promise queue so multiple instances in one process
     serialize cleanly.
2. **Strict disk read-merge-write + pre-rename validation:**
   - Inside the lock, `readDiskStrict()` maps `ENOENT` to `{}` and **throws** on corrupt JSON, non-plain-object
     JSON (`null`, array, primitive), `EACCES`, or I/O errors.
   - Constructor `loadSync()` stays non-throwing for `cli-state-storage.spec.ts:201-209`, but sets `this.loadFailed = true`
     on non-`ENOENT` / non-object errors so `readFresh()` returns `{ ok: false }` and `update()`/`updateAtomic()` refuse.
   - Merges ONLY the mutated key(s), validates `persistedStateSchema.parse(JSON.parse(serialized))` **BEFORE**
     writing/renaming (never after!), writes to `${this.filePath}.${process.pid}.${++seq}.${randomUUID()}.tmp`,
     renames atomically (with Windows `EPERM`/`EACCES`/`EBUSY` retry), preserves newer `keyGenerations` when
     refreshing `this.data`, and treats any post-rename error as indeterminate (re-reading disk on next access).

**Blast radius — every consumer of `CliStateStorage` in the repository:**

| Consumer | File | Impact of `CliStateStorage` changes |
| --- | --- | --- |
| Headless global state (`STATE_STORAGE`) | `libs/backend/platform-cli/src/registration.ts:104` | Gains OS-safe cross-process SQLite sidecar lock & merge safety for `codex.connectionActivation.v1`, diagnostics consent, and all global CLI keys. |
| Headless workspace state (`WORKSPACE_STATE_STORAGE`) | `libs/backend/platform-cli/src/registration.ts:107` | Gains cross-process merge safety on `workspace-state.json`. |
| `cli-engine` workspace-aware state factory | `libs/backend/cli-engine/src/lib/container.ts:595,597,657,1102` | Gains cross-process merge safety for workspace storage. |
| `cli-engine` diagnostics override spec | `libs/backend/cli-engine/src/lib/container-diagnostics-override.spec.ts:172` | Direct construction covered in B2/B6 verification. |
| Public export | `libs/backend/platform-cli/src/index.ts:7` | Interface compatible (`implements IStateStorage, TransactionalStateStorage`). |
| Unit spec | `libs/backend/platform-cli/src/implementations/cli-state-storage.spec.ts` | `:94-117,163-175,201-209` stay green unchanged; `:132` updated in B2 for unique temp names. |

**Changes in `libs/backend/platform-electron/src/implementations/electron-state-storage.ts` (row 10, R1-F6):**
- Keeps single-process per-object `AsyncLock` (`app.requestSingleInstanceLock()`, `main.ts:83`).
- `loadSync()` (`:400-411`) distinguishes `ENOENT` (clean empty) from read errors, corrupt JSON, and
  non-plain-object JSON (`loadFailed = true`).
- **Protects unreadable file from ALL writers:** when `loadFailed === true`, BOTH async `persist()` (`:413`)
  AND `persistSync()` (`:437`, called by `updateSync()` at `:216-247`) throw and refuse to overwrite disk.
- **Pre-rename validation:** moves `persistedStateSchema.parse(JSON.parse(serialized))` BEFORE `fs.renameSync`
  in `persist()`, `persistSync()`, and `updateAtomic()`.
- **`readFresh<T>(key)`:** reads the **actual committed file** from disk (never cached `this.data` or stale
  `this.persistedData`), so peer writes and `updateSync` are always observed (`ENOENT` -> `{ ok: true, value: undefined }`;
  non-object/error -> `{ ok: false }`).
- **`updateAtomic<T>(key, mutate)`:** acquires `AsyncLock`, awaits any in-flight `pendingWrite`, checks
  `!loadFailed`, reads actual committed file from disk, applies `mutate`, merges ONLY `key`, validates with
  `persistedStateSchema.parse` BEFORE write, writes unique temp file `${this.filePath}.${process.pid}.${++seq}.${randomUUID()}.tmp`,
  commits via `fs.renameSync`, updates `this.persistedData` and `this.data` (preserving newer `keyGenerations`),
  increments `commitGeneration`, and serializes against `updateSync`. Any post-rename error sets
  `persistedStateUncertain = true` and verifies from disk rather than assuming no write occurred.
- Hold-time reality: debounced `update()` uses 300 ms / 1 s timers (`:196-213`); `updateAtomic()` commits
  immediately without debounce and never runs child processes under the storage lock.

### D. The three D21 items, host capability split, and degraded subscription path (R1-F9)

| Item | Answer | Verified evidence (`HEAD 14e35572ed`) | Consequence |
| --- | --- | --- | --- |
| D21-1: Do Electron windows share one `IStateStorage`? | **Yes. One instance per main process.** | `platform-electron/src/registration.ts:146-155`, `apps/ptah-electron/src/di/container.ts:34-39`, `main.ts:83`, `main-window.ts:48`, `create-child-window.ts:8`. | One per-storage lock and per-home queue map cover all Electron windows. `codex-home-auth.service.spec.ts:278-290` stays unchanged. |
| D21-2: Do Claude background runs use named routes? | **No.** | `internal-query.service.ts:126`, `session-title.service.ts:70`, `session-query-executor.service.ts:1059`, `claude-cli.adapter.ts:558`. | Codex background runs pass `providerId` (`codex-background-runner.ts:163-165`), routing through `admitCodexRoute` without touching Claude. |
| D21-3: Does `cli-engine` register the account store? | **Yes, as a supporting host with lazy DB open.** | `cli-engine/src/lib/container.ts:764,966`, `auth-providers/src/lib/di/register.ts:336-342,379-385`, `register-thoth-libraries.ts:110,131-135`, `cli-account-database.ts:38-90`, `db-path.ts:54-65`, `phase-2-libraries.ts:528-529`. | `cli-engine` registers `SDK_PROVIDER_ACCOUNTS_SUPPORTED = true` and `SDK_ENSURE_ACCOUNT_STORE_OPEN`. Registration failure, open failure, or coordinator failure yields `unavailable` (refuses fresh `codex-api`), NEVER `unsupported`. |

**End-to-end proven subscription (`openai-codex`) path during failures (R1-F9):**
When registration fails, `openAccountDatabase()` fails (`cli-account-database.ts:61-88`), or
`codex-home-coordination.sqlite` fails:
1. `CodexApiHomeService.phase()` returns `unavailable` (`registration-failed` / `store-open-failed` / `separation-unreadable`).
   Fresh `codex-api` is refused with zero ambient probe.
2. `selectCodexLaneHome` (implicit or explicit `openai-codex`) probes ambient home -> proceeds ONLY if
   proven `homeAccount === 'chatgpt'`.
3. `CodexHomeRegistry.resolveAmbientForSubscriptionDegraded()` resolves physical ambient directory without
   failing on missing/closed `store` (`:303`) or failing `revisionReader` (`:326`), setting `degradedCoordination = true`.
4. `CodexAccountAdmissionService` checks in-process `HomeQueue`, skips coordinator lock if coordinator threw,
   attempts `refForHome(ambient)` (falling back to safe unattributed `usageRef = ''`, `degradedUnattributedUsage = true`
   if store/ledger is closed), inserts consumer into local map (setting `consumersIncomplete = true` if SQLite
   insert fails), and runs `beforeSpawn` physical revalidation before `spawnProcess`.
5. **Positive headless `cli-engine` matrix (AC-4.3, AC-4.8):** Because Electron and `cli-engine` share
   `~/.ptah/ptah.sqlite` (`store_key`) and `~/.ptah/state/codex-home-coordination.sqlite` (`codex_api_home` +
   `codex_route_auth`), a supported `cli-engine` lane sharing `store_key` with no competing local saved key
   validates `codex_route_auth` (`owner_store_key === storeKey`, `credential_revision === currentRev`) + live
   API-home probe `'apiKey'` — meeting the full positive matrix with zero credential import or copying.

### E. Verified-resume attribution, cold-ledger discovery, and outage recovery (R1-F10, N3)

1. **Card selection (`plan-limit-owner-discovery.service.ts:718-722`):**
   - `codexApiCardEntry(origin)` builds the single spend-only Codex (API) card using the **managed API home**
     when `phase === 'separated'` (`ownerForCodexApiHome(apiHome)` + `codexApiSpendOwnerKey(apiHome)`),
     ambient when `not-separated` or `unsupported`, and omits/marks unavailable on `unavailable`.
   - Ambient spend is NEVER added to the managed API card (AC-5.6).
2. **Cold-ledger session discovery & execution-owner matching (`:623-654,918-921` & `plan-limits-snapshot.service.ts:350,520-528,571-588`):**
   - `codexApiEntryForKey(key, origin)` and `codexApiEntryForHome(home, origin)` resolve against **both**
     managed API home AND ambient home (each with distinct `ownerForCodexApiHome(h)` and `codexApiSpendOwnerKey(h)`).
   - **Cold-ledger restarted session (no ledger link):** In `PlanLimitOwnerDiscoveryService.sessions(sessionIds)`
     (`:623-654`), BEFORE calling `this.owners.ownerForSession(sessionId)`, read validated
     `SessionMetadata.codexExecution` (`execution.runtime === 'codex-app-server' && execution.sessionId === sessionId`
     and `!metadata.providerSessionExecution`, matching `plan-limits-snapshot.service.ts:522-535`). Supply
     `execution.codex.normalizedHome` directly to `codexApiEntryForHome(home, 'session')` (so it carries
     `origin: 'session'`, not ledger-only `configured: false` of N3!).
   - **Live session & lane routes:** `SessionQuotaRoute` (`session-quota-probe.service.ts:81-86,249-273`)
     carries backend-only `codexExecutionHome` for `ProviderOwnerResolver.ownerForSession` (`:655`), which
     returns an unattributed unknown owner when missing (never guesses ambient). `SdkHandle`
     (`cli-adapter.interface.ts:272-278`) carries `codexExecutionHome` through `AgentProcessManager`
     (`:2039-2049`) to `LaneOwnerResolver.ownerForLane` (`:140-148`).
   - `PlanLimitsSnapshotService` (`:520-528,571-588`) refuses any conflicting bound ledger key and keeps
     restarted ambient `codex-api` session match non-null while card selection stays managed-only.
3. **Persisted `usageRef` round-trip & outage orders (AC-4.7, AC-4.10, AC-5.5, R1-F10):**
   - **Persistence & validation:** `SessionRuntimeIdentity.codex.usageRef` (`session-runtime.types.ts:32-34`,
     `session-runtime.schemas.ts:49-54`) and `CodexThreadIdentity.usageRef` (`codex-runtime.types.ts:120-126`)
     persist the admitted `usageRef` on chat open (`codex-chat-host-ports.ts:656-671`) and lane start
     (`codex-app-server-lane.adapter.ts:473-486`). Both writers carry `admittedRoute.usageRef` directly —
     eliminating the redundant second `usageRefForHome` lookup at `codex-app-server-lane.adapter.ts:485`!
   - **Old bindings without `usageRef`:** Optional in both schemas so existing sessions stay valid; one-time
     backfill writes `usageRef` on first verified resume without triggering a mismatch error.
   - **Order 1 (admitted before outage):** Running chat/lane keeps its immutable `admittedRoute.usageRef` and `codexHome`.
   - **Order 2 (verified legacy resume admitted DURING store/DB outage):** `ambientRefForVerifiedResume` resolves
     ambient ref via `CodexUsageScopeRepository` without `ProviderAccountStore`; if `ptah.sqlite` is also down,
     `admitCodexRoute` accepts validated persisted ambient `storedBinding.codexUsageRef` (`'ambient'` or
     `'ambient:' + routeFingerprint` only); if absent on an old binding during full outage, fails closed.
   - **Import discovery (`distinctUsageRoots`):** Independent of live routes; reports `coverage: 'partial'`
     during a store outage without attributing API-home files to ambient.

---

## 5. Concurrency, launch boundary, and crash-safety model

### 5.1 Locks, fences, and lock order

| Primitive | Scope | Holds during | Implementation |
| --- | --- | --- | --- |
| Slot queue | per `IStateStorage` | slot-mutating/dependent check & write | `SlotQueue` (`codex-home-auth.service.ts`) |
| Home queue | per home digest per `IStateStorage` | whole transition (including child) | `HomeQueue` (`codex-home-auth.service.ts`) |
| Coordinator reservation | per `route_fingerprint`, across processes | whole transition (`spawn_state` + `child_pid`) | `CodexHomeCoordinator.reserve` + `markReservationSpawning` + `recordReservationChild` |
| Store launch fence (R1-F2) | `(store_key, route_fingerprint)`, across processes | narrow child-creation window ONLY (ms) | `CodexHomeCoordinator.acquireLaunchFence` -> `beforeSpawn` revalidate -> `spawnProcess` -> `releaseLaunchFence` |
| Storage atomic lock | per state file (+ `${filePath}.lock.sqlite` on CLI) | strict disk read-merge-write | `AsyncLock` (Electron) / SQLite `BEGIN IMMEDIATE` sidecar (CLI) |
| Provisioning transaction | `codex-home-coordination.sqlite` | P0 / P2 sync checks & repair | `BEGIN IMMEDIATE` in `provisionApiHome` |

**Lock order (deadlock-free):**
- Transitions: `homeQueue` -> `coordinator reservation` (acquired inside `try/finally`) -> `slotQueue` (fast
  check/write before first durable mutation, never held across child spawn!) -> `storage atomic lock` ->
  `SQLite transaction`.
- `slot-only` save: `slotQueue` -> `storage atomic lock` -> `SQLite transaction` (no home queue, no probe child).
- Launch fence: runs ONLY on run/probe/catalog starts, never inside a transition. Never blocks `openai-codex`.

### 5.2 Transition sequence, spawn fencing, and child exit contract (R1-F5, R1-F8)

1. Refuse synchronously if `homeQueue.pending > 0` (`codex-home-auth.service.ts:152`).
2. `homeQueue.pending++`.
3. **Enter `try` BEFORE `reserve()`** so `reserve()` failure ALWAYS runs `homeQueue.revision++; homeQueue.pending--;` in `finally`!
4. Inside `homeQueue.run`:
   - Check `revision !== homeQueue.revision` BEFORE any mutating `reconcile()` (stale revision leaves markers untouched, R1-F8).
   - Acquire `reservation = lock.reserve(home, kind)` (reclaims dead holds first, bumps coordinator revision, throws `busy` if held by live owner, live child, or dead host with `spawn_state = 'spawning'`).
   - Run read-only pre-check (`beforeMutate` under `slotQueue` verifying both revisions, phase, legacy proof, slot generation, and target occupant) BEFORE the first durable write (R1-F8).
5. **Child-spawning actions (durable hold precedes credential mutation, R1-F5):**
   - **API login / logout (`CodexAccountLoginClient`):**
     1. Call `revalidateHome()` before `child.start()`, and pass `beforeSpawn: revalidateHome` to `CodexAppServerProcess`.
     2. After `child.start()` verifies `verifiedCodexHome`, call `reservation.recordChildPid(child.childPid)` **BEFORE** `send(child)`. If missing PID or registration throws, call `await child.forceKill()` and NEVER send the credential RPC.
     3. In `finally` (on success, error, AND cancel): call `await child.close()`, then await real `child.exited` (escalating to `await child.forceKill()` if `close()` hit its 1000 ms timer without `exitObserved`). If exit remains unconfirmed after `forceKill()`, return `childExitUnconfirmed: true`.
   - **Interactive ChatGPT login (`CodexLoginService.launch`):**
     1. Call `reservation.markChildSpawning()` (`spawn_state = 'spawning'` in SQLite `BEGIN IMMEDIATE`) **BEFORE** `spawner.spawnProcess()`. Abort without spawning if this throws.
     2. Spawn `codex login` and await `const pid = await child.whenSpawned`.
     3. If `pid === null`, call `reservation.markSpawnFailed()` (`spawn_state = 'not-spawned'`).
     4. Otherwise call `reservation.recordChildPid(pid)` (`child_pid = pid, spawn_state = 'spawned'`); if this throws, immediately `stopProcessTree(child)` and await exit.
     5. On cancel, error, or `dispose()`, call `stopProcessTree(child)` and await real child exit; if exit times out, set `childExitUnconfirmed = true`.
6. **Commit:** On first API activation / M1 / M2, run `beforeMutate` under `slotQueue` again if slot-dependent,
   then execute single atomic `commitApiHomeActivation()` (which also releases the reservation atomically).
7. **`finally` (release-failure & unconfirmed-exit safe):**
   - If `childExitUnconfirmed === true`: **DO NOT release the reservation** (leave `child_pid` / `spawn_state` held until the child actually dies and `leaseOwnerGone` proves it dead!).
   - Otherwise, if reservation was not already released by `commitApiHomeActivation`, call `reservation.release()`
     inside an inner `try/catch`; on throw, enqueue in `pendingReleases` retry queue (flushed on next lock op, timer, dispose).
   - Outer `finally` ALWAYS runs `homeQueue.revision++; homeQueue.pending--;`.

### 5.3 Launch-boundary serialization and safe live consumers (R1-F2, R1-F14)

- Whole-run leases remain unused (AR-2) so live runs never block key actions or ChatGPT sign-ins (AC-6.2, AC-6.3).
- **Store-scoped launch fence (`withLaunchGate`, closes R1-F2 for probe, catalog, preflight, chat, lane, background):**
  1. `acquireLaunchFence({ storeKey, routeFingerprint, expectedPhase, expectedCredentialRevision, runId })` in
     ONE SQLite `BEGIN IMMEDIATE` transaction:
     - Reclaims dead rows in `codex_home_reservations` and `codex_store_launch_leases`.
     - Verifies `codex_api_home(storeKey)` still matches `expectedPhase` (`separated_at IS NULL` for
       `'not-separated'`, or `separated_at IS NOT NULL` + matching `route_fingerprint` for `'separated'`).
     - Verifies zero active reservations on `routeFingerprint`, matching `credential_revision`, and valid `codex_route_auth`.
     - Inserts short row into `codex_store_launch_leases` + `codex_home_leases`.
  2. Calls `revalidateProviderAccountRoute(canonicalRoute)` AND passes `beforeSpawn` into `CodexAppServerProcess` /
     `CodexAccountProbe` so `revalidateProviderAccountRoute` runs synchronously IMMEDIATELY before `spawner.spawnProcess()`
     (catching any leaf swap during async binary resolution or `open()`!).
  3. After `spawnProcess` returns, records `childPid` on `codex_live_consumers`.
  4. Immediately calls `releaseLaunchFence` in `finally` (held only for milliseconds around child creation!).
- **Separation commit serialization:** `commitApiHomeActivation()` waits inside `BEGIN IMMEDIATE` retry loop
  until zero live `'not-separated'` rows exist in `codex_store_launch_leases(storeKey)`, then sets
  `separated_at` atomically. A fresh ambient API launch paused after its last phase check therefore either
  spawns BEFORE separation commits or is refused by `acquireLaunchFence` AFTER separation commits.
- **Safe, distinct consumer labels without paths, session text, or raw IDs (R1-F14):**
  - Local consumers: `"Current chat"`, `"Agent lane"`, `"Background run"` (with ordinal suffix `" 1"`, `" 2"` when >1 of same kind).
  - Peer-process consumers (`codex_live_consumers` where host PID/machine differs): derived strictly from closed
    enum `consumer_kind` + deterministic order `(started_at, admission_id)`:
    `"Chat (another process)"`, `"Agent lane (another process)"`, `"Background run (another process)"`, or
    numbered `"Agent lane 1 (another process)"`, `"Agent lane 2 (another process)"` when >1 of the same kind exist.
- **Dedicated idempotent consumer disposer (R1-F14):**
  - Chat (`codex-chat-host-ports.ts`, `codex-runtime-composition.ts`): `releaseAdmittedRoute` is created
    unconditionally on admission, completely independent of optional `releasePtahCredential`, and called on
    failed gate, failed open, cancel, runtime close, and tab dispose.
  - Lanes & background runs: dedicated idempotent disposer in `catch`, `scope.dispose`, and `finally`.
  - Dead-process consumers reclaimed on read via `leaseOwnerGone`.

### 5.4 Crash recovery matrix

| Crash point | Durable state after restart | Behavior |
| --- | --- | --- |
| Reservation held, `spawn_state = 'not-spawned'` | Dead host PID, `child_pid IS NULL` | `reclaim()` deletes hold and bumps revision before next admission. |
| Interactive login parent dies before PID write | Dead host PID, `spawn_state = 'spawning'`, `child_pid IS NULL` | **Uncertain hold preserved** (`busy`); never auto-reclaimed while an unrecorded child may be writing (R1-F5). |
| Reservation held, `spawn_state = 'spawned'`, child alive | Dead host PID, live `child_pid` | `leaseOwnerGone` returns `false`; stays busy until child exits. |
| After P1, before P2 | `codex-api` row in `ptah.db`, `codex_api_home.pending_profile_id === row.profileId`, `profile_id IS NULL` | Next locked call repairs P2 binding, then applies contender check on both branches (R1-F7). |
| Coordinator SQLite lost/recreated while `codex-api` row exists | `codex-api` row in `ptah.db`, no matching `codex_api_home` row | **Lost history detected:** `phase()` returns `unavailable` (`separation-unreadable`); never falls back to ambient (R1-F7). |
| After T2 login, before single atomic commit **C** | `separated_at IS NULL`, API home probes `apiKey` | Every host sees `not-separated` (legacy intact, AC-7.9); confirmed M1 retry on `target: 'api-home'` with `expectedApiOccupant: 'apiKey'` succeeds with no second account. |
| After single atomic commit **C** | `separated_at IS NOT NULL`, `codex_route_auth` at `R_new` | Every host (Electron and `cli-engine`) immediately sees `separated` with valid API-home auth. |
| Between `invalidateSlot` and `codex_command_outcomes` write (M2) | Cleared markers, no matching outcome row for `(store_key, storage_key, slotGeneration)` | UI branches on live proven `slot.status` (`saved` vs `missing` vs `unreadable`) and never guesses replacement (R1-F13). |

---

## 6. Migration plan

### 6.1 Entry condition and offer

The migration offer appears when `phase === 'not-separated'` and the shared home reports proven `ptahActivated`
or `activeAccountConfirmed` (design §8).

### 6.2 M1 — migration from the saved slot (D10, F3, R1-F8)

Command: `auth:activateSavedCodexKey` with `confirmation: 'M1'`, `expectedSharedRevision`, and either
`target: 'new-api-home'` (unprovisioned) or `target: 'api-home'` + `expectedApiOccupant` (provisioned).

1. **Isolated preflight:** Verify `phase === 'not-separated'`, shared `ptahActivated` from durable proof,
   `expectedSharedRevision === sharedQueue.revision`, and slot `saved` — zero ambient probes.
2. **Provision (if `new-api-home`):** Pre-leaf ambient alias check + P0 -> P1 -> P2. Failure returns
   `failedStep: 'provisioning'`, `storage: 'unchanged'`, `activation: 'unchanged'`; legacy stays intact (AC-7.7).
3. **Target occupant check:** Probe ONLY the API home. Require `signedOut` for `new-api-home`, or matching
   `expectedRevision` + `expectedApiOccupant` for `api-home`.
4. **Ordered recheck & transition:** Inside `apiHomeQueue` + API reservation, run `beforeMutate` under
   `slotQueue` (rechecking phase, both revisions, shared `ptahActivated`, slot generation, and target occupant),
   run fenced `loginWithApiKey` with `recordChildPid` before RPC, then execute single atomic
   `commitApiHomeActivation()` (recording `migrated_shared_*` for `X`). Slot and ambient home are untouched (D10, AC-7.4).
5. **Outcome:** On commit, clears `codex_command_outcomes(storeKey, myStorageKey)` and returns `activation: 'activated'`.
   On failure, records safe scoped outcome and leaves `separated_at` `NULL` (legacy intact, AC-7.7).

### 6.3 M2 — migration with new input (D-P12, D23, R1-F12, R1-F13)

Command: `auth:setApiKey` with `intent: 'store-and-activate'`, `confirmation: 'M2'`,
`d23WarningAcknowledged: true`, `expectedSharedRevision`, and `target: 'new-api-home'` or
`target: 'api-home'` + `expectedApiOccupant`. Valid **ONLY in proven legacy state**.

1. **Isolated preflight + D23 check:** Validate `phase === 'not-separated'`, proven legacy state, both
   revisions, and `d23WarningAcknowledged === true` BEFORE provisioning or invalidation (AC-7.12 row 1).
2. **Provision (if `new-api-home`):** Locked P0 -> P1 -> P2 before invalidation (AC-7.12 row 1).
3. **Ordered recheck + pre-invalidation shared proof (T0):** Under `slotQueue`, recheck both revisions,
   phase, legacy proof, and target occupant. If shared home was `ptahActivated` (case 2b), record
   `migrated_shared_*` in `codex_api_home` (never for external case 2a).
4. **Invalidation (point of no return):** `invalidateSlot()` clears local markers and deletes `ptah`
   `codex_route_auth` for `myStorageKey`. Failure records Row 2 in `codex_command_outcomes` (`storage: 'failed'`).
5. **Slot write:** `nativeKeys.save('codex', apiKey)`. Failure records Row 3 in `codex_command_outcomes`
   (`storage: 'failed', activation: 'unchanged'`). State is now **neither**; retries use ordinary neither-state
   activation (`A`/`F`/`H`, NOT `M2`).
6. **Login into API home + single atomic commit:** Login failure records Row 4 (`storage: 'saved', activation: 'failed'`).
   Single atomic `commitApiHomeActivation()` clears `codex_command_outcomes` and returns Row 5 (`storage: 'saved', activation: 'activated'`).

**Scoped recovery & neutral fallback (R1-F13):** `codex_command_outcomes` is keyed by `(store_key, storage_key)`
and matched only when `slot_generation === currentLocalSlotGeneration`. Subsequent commands supersede it.
If a crash occurs before `codex_command_outcomes` writes, UI branches on live proven `slot.status`:
`saved` -> saved-key neutral sentence; `missing` -> no-key neutral sentence; `unreadable` -> Row 2c copy.

### 6.4 After separation, neither-state activation, and consent history

- **After separation:** Fresh `codex-api` starts use the API home. Stored ambient bindings run only as
  verified legacy resumes (AC-4.10). `auth:signOutSharedCodexHome` (`X`) is authorized by route-revision-bound
  `migrated_shared_*` proof (M1 and M2 case 2b only; never external accounts; invalidated on any shared-home
  mutation); failures never change `separated_at` (AC-7.8).
- **Consent history (`consent_withdrawn`):** Set to `1` ONLY on explicit `stop` in the API home (state E3,
  survives restart while API home still holds external `apiKey` and slot is `missing`). Reset to `0` on
  explicit `E` confirm, key activation, account change, or unknown-probe marker loss (returns to E2, never
  falsely claims user stopped, AC-3.9, R1-F13).
- **Neither state:** `target: 'new-api-home'` (`H`, unprovisioned) or `target: 'api-home'` (`A`/`F`/`H`,
  provisioned — including post-invalidation retry after M2).
- **`slot-only` store-only:** Runs in `SlotQueue` without home reconciliation or provisioning (AC-1.2, AC-7.11).

---

## 7. Test strategy and acceptance coverage

Rules (`CLAUDE.md:63-66`):
- Tests fail first in every batch (including B1 contract specs).
- Lanes run focused checks only: `npx jest --config <config> --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>`, and `npx eslint <changed files>`.
- **Zero existing Claude spec files change** (AC-8.6). New Claude identity tests are new files.
- Existing Codex specs `api-key-methods.spec.ts` (`:334-351`) and `codex-api-key-block.component.spec.ts`
  (`:398-423`) stay **green unchanged** via unsupported-host compatibility.
- Two existing non-Claude specs have explicit narrow updates in **B2**:
  1. `libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.spec.ts:405,409,414`
     (future `user_version` literal `2` -> `3`, restore `1` -> `2`).
  2. `libs/backend/platform-cli/src/implementations/cli-state-storage.spec.ts:132` (write-error seam compatible
     with unique temp names; `:94-117,163-175,201-209` stay green unchanged).
- All tests use isolated temporary fixture directories and fake credentials only (NFR-1, NFR-2, NFR-3).

### 7.1 Spec inventory and batch ownership

| Owner | Spec file | Key scenarios proved |
| --- | --- | --- |
| B1 | `libs/shared/src/lib/types/rpc/rpc-auth.codex-api-home.spec.ts` | Fails before B1: validates `CodexHomeTarget`, `CodexSaveOnlyTarget`, `M1`/`M2`/`X` discriminated unions, `CodexApiHomeView.canSignOutSharedHome`, `NativeLaneConnectionId`, and `'auth:signOutSharedCodexHome'` RPC registration. |
| B1 | `libs/shared/src/lib/types/session-runtime.codex-usage-ref.spec.ts` | Fails before B1: `SessionRuntimeIdentitySchema` accepts valid optional `codex.usageRef`, rejects paths/secrets, accepts old bindings without `usageRef`, and `sessionRuntimeIdentityMismatch` allows one-time backfill only (R1-F10). |
| B2 | `libs/backend/platform-cli/src/implementations/cli-state-storage.cross-process.spec.ts` | R1-F4/R1-F6: three concurrent processes on one file preserve unrelated keys; owner death immediately after lock acquisition (before any write); lock timeout failure; attempted release/write by old owner; parent directory creation; pre-rename validation; unreadable & non-object JSON throws on write and returns `readFresh: { ok: false }`; preserves newer `keyGenerations`; indeterminate post-rename handling. |
| B2 | `libs/backend/platform-electron/src/implementations/electron-state-storage.committed.spec.ts` | R1-F6: `updateAtomic` against concurrent `update()` and `updateSync()` and peer disk writes; pre-rename validation; unreadable and non-object JSON (`[]`, `null`, `"str"`) followed by unrelated async `update()`, unrelated `updateSync()`, and restart preserves original file; disk-backed `readFresh` never sees speculative pre-flush `this.data`; indeterminate post-rename error verification. |
| B2 | `libs/backend/codex-runtime/src/lib/codex-account-login-client.revalidate.spec.ts` | R1-F2/R1-F5: `revalidateHome` & `beforeSpawn` before `spawnProcess`; `onChildSpawned(pid)` runs BEFORE `account/login/start` and `account/logout`; failed PID registration kills child before RPC; close timeout awaits real `exited` / `forceKill` and reports `childExitUnconfirmed` when exit cannot be confirmed; actual child `CODEX_HOME` captured. |
| B2 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.api-home.spec.ts` | Schema v1 -> v2; `store_key` isolation; single atomic `commitApiHomeActivation` (no `pending-commit`); `codex_route_auth` credential-revision binding; `codex_store_launch_leases` serialization with separation commit (R1-F2); P0/P2 provisioning, lost-history detection on absent row, orphan advance with no cap of 15 + per-request exhaustion (R1-F7, F14); `spawn_state = 'spawning'` uncertain-hold preservation on parent death before PID publication (R1-F5); scoped `codex_command_outcomes`; `codex_live_consumers` cross-process reclaim. |
| B2 | `libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.write-lock.spec.ts` | RK-14: concurrent `set` on two homes + `invalidateSlot` race; pre-write strict v1 validation; `codex-activation-state.spec.ts` unchanged. |
| B2 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.per-home.spec.ts` | AC-3.3 parallel two homes; AC-3.4 same-home busy (`codex-home-auth.service.spec.ts:278-290` unchanged); AC-3.5 alternating reads; **R1-F3** two state/key paths sharing one physical route with consecutive API accounts (A cannot charge or sign out B, stale local proof invalidated, v1 rev-0 upgrade preserved); **R1-F5** `reserve()` failure cleanup (no wedged `queue.pending`), death before PID publication, failed registration, close timeout keeping hold; **R1-F8** stale revision never clears markers, `saveSlotOnly` without home reconciliation, slot-writer interleavings without blocking independent ChatGPT sign-ins; release-failure retry queue. |
| B3 | `libs/backend/auth-providers/src/lib/providers/codex/codex-separation.crash.spec.ts` | **R1-F1/R1-F2/R1-F7/R1-F17:** app update alone keeps legacy v1 ambient admission (AC-7.2); Electron->CLI and CLI->Electron host orders; crash after P1 before P2 (repaired + contender check on both branches); coordinator SQLite lost after separation -> `unavailable` (never ambient fallback); crash after T2 before commit **C** -> legacy intact + confirmed occupied-home M1 retry; after commit **C** -> both hosts immediately see `separated`; pause after last phase read / admission observed at actual spawn -> launch fence serializes with separation commit; leaf swap during async `open()` refused before `spawnProcess` (R1-F2); unknown probe + restart with ambient admitted -> refuses (AC-7.10); instrumented ambient fixtures prove zero ambient file or keyring access during migration (AC-7.4). |
| B3 | `libs/backend/auth-providers/src/lib/providers/codex/codex-api-home.service.spec.ts` | Capability vs readiness (`unsupported`, `registration-failed`, `store-open-failed`, `separation-unreadable`); pre-leaf ambient alias refusal (missing unregistered ambient path, R1-F7); zero-profile read free of Add; POSIX mode `0700`, linked parents refused, failed-Add cleanup preserves replaced/non-empty/inaccessible leaves (AC-1.10, NFR-4, R1-F17); `preflightCommandState` zero ambient probes; safe distinct peer-process consumer labels (R1-F14); equal `slotGeneration` across two `storage_key`s isolated (R1-F13); AC-1.1–1.4, AC-1.8–1.9, AC-2.8, AC-4.7, AC-4.11. |
| B3 | `libs/backend/auth-providers/src/lib/providers/codex/codex-account-admission.service.spec.ts` | Explicit `intent` + `expectedWorkspaceId` validation before any probe (missing/conflicting resume refused with zero children, R1-F11); **R1-F17:** change one home only changes that connection's admission (AC-3.2), refuse signed-out and ChatGPT API occupants (AC-3.6), restart with external consent in API home then `stop` or marker loss -> refused and requires new consent `E` on API home only (AC-3.8, AC-3.9); `withLaunchGate` + `beforeSpawn` catches M1 separation and leaf swap (R1-F2); degraded proven subscription path when registration/open/coordinator fails with safe unattributed usage and `consumersComplete: false` (R1-F9); verified legacy resume `usageRef` during `ProviderAccountStore` outage and full DB outage (persisted ref vs old binding, R1-F10); unsupported host end-to-end; NFR-2 check. |
| B3 | `libs/backend/auth-providers/src/lib/providers/codex/codex-lane-home.spec.ts` | Four-branch phase rules (subscription-only inference on `unavailable`, zero ambient API probe on failure); explicit `intent: 'resume'` missing record never falls through to fresh; AC-4.3 and AC-4.8 matrix. |
| B3 | `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.codex-api-home.spec.ts` | AC-4.4, AC-4.5, AC-4.10, AC-4.11 (missing/wrong workspace/provider bindings) + N4 mismatch compatibility. |
| B3 | `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.codex-api-home.spec.ts` | Route-based session owner uses `SessionQuotaRoute.codexExecutionHome` and fails unattributed when absent (R1-F10, AC-5.3, AC-5.8). |
| B5 | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.codex-connection.spec.ts` | **R1-F11:** public `AgentSpawnArgsSchema` and `agentSpawnConnectionRefusal` (used by `agent-namespace.builder.ts:400`) accept `'openai-codex'` and `'codex-api'` for `cli: 'codex'`, reject cross-family/ptahCliId/auto-detected, keep Gemini unchanged. |
| B5 | `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.connection.spec.ts` | `capturePaths` connection routing, launch fence + `beforeSpawn`, child `CODEX_HOME`, consumer release on completion/error/abort (AC-4.1, R1-F14). |
| B5 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.home.spec.ts` | Connection-aware `detect`, `ensureTokensFresh`, `stoppedLaneCatalog` with route-scoped caches; explicit `intent` + resume validated before probes; uses `admittedRoute.usageRef` with zero second `usageRefForHome` lookup (R1-F10); `CodexThreadIdentity.usageRef` round-trip; explicit vs implicit `nativeConnectionId` ack (R1-F11, AC-4.1, AC-4.5). |
| B5 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.codex-connection.spec.ts` | Explicit `codex-api`/`openai-codex` accepted for `cli: 'codex'`; cross-family rejected; Gemini unchanged. |
| B5 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.codex-connection.spec.ts` | **R1-F11/R1-F10:** public spawn -> `AgentProcessManager` -> route-scoped `CliDetectionService` & `AgentMessageCoordinatorService` -> adapter: explicit `codex-api`, implicit lane, missing/conflicting resume refused before any child, handle ack abort on mismatch, `codexExecutionHome` -> `laneOwners.ownerForLane`, unchanged Gemini. |
| B5 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.codex-api-home.spec.ts` | Lane owner from execution home (AC-5.3, AC-5.8). |
| B5 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.codex-api-home.spec.ts` | **R1-F10:** card entry uses managed home only; cold-ledger session resolved from validated `SessionMetadata.codexExecution` before `ownerForSession`; preserves both managed and ambient spend addresses; interleaved refreshes (AC-5.3, AC-5.6–5.8). |
| B4 | `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.codex-api-home.spec.ts` | Full command matrix (R1-F12: provisioned `slot-only` pre/post-separation, ordinary neither-state retry after M2 invalidation, M2 refused outside legacy, `X` authorized via `migrated_shared_*` for M1 & M2 case 2b and refused for external/mutated shared home); **R1-F17:** independent stale `expectedRevision` and `expectedSharedRevision` refusals (AC-7.6), no command mutates wrong home; **R1-F8:** concurrent shared sign-in/stop/slot-only/delete interleavings during API probe without blocking independent sign-in; D23 before invalidation; occupied-home M1 retry (F3); isolated preflight with ambient probe failure; AC-2.1–2.9; AC-7.12 rows 1–5 twice; scoped `lastOutcome` + `consent_withdrawn` updates (R1-F13); unsupported-host compatibility; NFR-1/NFR-2 scans. |
| B4 | `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.codex-per-home.spec.ts` | Per-home pending counters (AC-3.3); unknown/unavailable view (AC-3.7, AC-6.9); safe distinct peer consumer labels + `consumersComplete` + `canSignOutSharedHome`. |
| B4 | `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.api-home.spec.ts` | **R1-F10/R1-F14:** persists `admittedRoute.usageRef` into `codexExecution.codex.usageRef` with zero second `usageRefForHome` lookup; dedicated `releaseAdmittedRoute` disposer releases consumer when chat has NO Ptah MCP credential hook (`ptahSessionUrl === undefined`) across failed gate, failed open, cancel, and finish. |
| B4 | `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.codex-api-home.spec.ts` | **R1-F10/R1-F16 (wired with real B5 `PlanLimitOwnerDiscoveryService`!):** real snapshot match for cold-ledger restarted ambient `codex-api` session (non-null ambient owner) + fresh API session (managed owner) simultaneously, conflicting bound ledger key refused, both outage orders through real snapshot, distinct spend keys, unmixed managed card spend (AC-5.3, AC-5.6–5.8). |
| B4 | `libs/backend/remote-access/src/lib/policy/remote-codex-api-home.policy.spec.ts` | N1/N2: `auth:signOutSharedCodexHome` is `HOST_ONLY`; `redactAuthStatus` preserves safe `codexApiHome` fields (`canSignOutSharedHome`, safe descriptors) and strips unknown/secret fields. |
| B6 | `apps/ptah-electron/src/di/codex-lane-composition.api-home.spec.ts` | End-to-end child `CODEX_HOME` from public spawn schema through `AgentProcessManager` for Electron lane, catalog, preflight across full AC-4.8 matrix + missing resume refusal + live-consumer release (AC-4.1, AC-4.3, R1-F11, R1-F14). |
| B6 | `apps/ptah-electron/src/di/codex-runtime-composition.api-home.spec.ts` | End-to-end child `CODEX_HOME` for chat start, resume, verified legacy resume, background run, login/logout/usage probe; subscription unchanged; dedicated consumer release with no MCP hook on open failure/cancel/dispose (AC-4.1, AC-4.2, AC-4.10, AC-5.8 after restart, R1-F14). |
| B6 | `apps/ptah-electron/src/di/codex-usage-roots.api-home.spec.ts` | AC-5.2 after restart without launched set; AC-5.4; AC-5.5; Blocker E both outage orders while import stays `partial`. |
| B6 | `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.api-home.spec.ts` | **R1-F9/R1-F11:** `unsupported` host keeps single home; supported `cli-engine` awaits `openAccountDatabase()`; failed Thoth registration, failed DB open, and failed coordinator refuse `codex-api` and STILL succeed end-to-end for proven `chatgpt` subscription with safe unattributed usage and `consumersComplete: false`; positive headless AC-4.3/AC-4.8 matrix through public spawn entry using shared `codex_route_auth` without importing Electron secrets; missing resume refusal; `container-diagnostics-override.spec.ts` green. |
| B7 | `libs/frontend/core/src/lib/services/auth-state.service.codex-api-home.spec.ts` | `codexApiHome` signal; `recordCodexCommandOutcome` preserves `target` and `failedStep`; revision comparison scoped per home; independent busy state. |
| B7 | `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.target-home.spec.ts` | Design §8.0 tuple table; AC-1.6; AC-6.1–6.4, AC-6.7, AC-6.8; AC-7.1, AC-7.5; occupied-home M1 retry copy; ordinary neither-state retry after M2 invalidation; X copy gated on `canSignOutSharedHome`; forbidden claims (§9.2); bound consumer filtering + two same-kind peer consumers + `consumersComplete: false` (R1-F14). |
| B7 | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.migration.spec.ts` | Callout + D23 warning before field; fresh instances from scoped `lastOutcome` for rows 2a–2c, 3, 3b, 4, 4b; slot-state-aware neutral fallback (`saved` vs `missing` vs `unreadable`, R1-F13); AC-6.13; simultaneous ambient resume + API lane + two peer headless lanes + `consumersComplete: false` on A/F/H/X (R1-F14); unsupported-host compatibility. |
| B7 | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.target-home.spec.ts` | Prompt B with simultaneous ambient verified legacy resume, API-home lane, two peer headless lanes, and `consumersComplete: false` (R1-F14). |
| B7 | `libs/frontend/chat/src/lib/settings/providers/accounts/codex-account-presentation.spec.ts` | States A–I and default row words; no path in any string (NFR-2). |
| B7 | `libs/frontend/chat/src/lib/settings/providers/accounts/codex-default-account-row.component.spec.ts` | Default row words, `Check` rule, focus rule B-2. |
| B7 | `libs/frontend/chat/src/lib/settings/providers/accounts/codex-api-account-row.component.spec.ts` | Only `Open credentials`, `Check`, or `Try again` per state; E1/E2/E3 distinct (AC-3.9). |
| B8 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.claude-identity.spec.ts` | **D19 S1 identity test (AC-8.2):** every account RPC with Claude fixtures, same payloads/codes/summaries; `INVALID_PARAMS` before handlers; `wrong-provider` on guarded methods only; `revealAccountEmail` keeps strict parse, `missing-profile`, and `identity-unproved`. |
| B8 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.codex-api.spec.ts` | **R1-F18 (AC-8.1):** `listAccounts` serves `codex-api` without paths; guarded methods (`getAccountStatus`, `getAmbientClaudeStatus`, add/rename/remove/sign-in/cancel/sign-out/selection/default) refuse `codex-api` with `wrong-provider`; `revealAccountEmail` returns `INVALID_PARAMS` on extra `provider`, `missing-profile` on unknown ID, and `identity-unproved` on valid `codex-api` profileId (zero Claude handler change). |
| B8 | `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.claude-identity.spec.ts` | **D19 S2 identity test (AC-8.3):** compares default input and explicit `claude` input against a pre-change Claude fixture snapshot (rows, actions, RPC calls/params, `aria-label`s). |
| B8 | `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.codex.spec.ts` | Codex branch: two rows, no `Add`/`Manage`, no detail view, `provider:listAccounts` for `codex-api` only, no `getAmbientClaudeStatus` (AC-6.6, AC-8.1). |
| B8 | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.codex-accounts.spec.ts` | **D19 S3 identity + exclusion test (AC-8.4, AC-8.5, AC-6.11):** `claude-cli` and `codex-api` keep/get Accounts tab; `gemini-api`, user key `apiKey`, and unknown auth mode get NO Accounts tab. |
| B8 | `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.codex-accounts.spec.ts` | Explicit provider binding, `accountsAvailable` drop kept, `openCredentials` switches to Credentials. |

### 7.2 Acceptance-coverage table

| AC / NFR | Named tests covering it |
| --- | --- |
| AC-1.1, AC-1.3, AC-1.4 | `codex-api-home.service.spec.ts`, `api-key-methods.codex-api-home.spec.ts` |
| AC-1.2 | `api-key-methods.codex-api-home.spec.ts` (`slot-only`, zero provisioning) |
| AC-1.5 | `codex-home-coordinator.api-home.spec.ts`, `codex-separation.crash.spec.ts` (replay + losing contender on both branches) |
| AC-1.6 | `api-key-methods.codex-api-home.spec.ts`, `codex-connection-confirmation.target-home.spec.ts` |
| AC-1.7, AC-1.10 | `codex-home-coordinator.api-home.spec.ts` (orphan advance, exhaustion, non-adoption), `codex-api-home.service.spec.ts` (`0700`, linked parents, replaced/non-empty/inaccessible cleanup) |
| AC-1.8, AC-1.9 | `codex-api-home.service.spec.ts` (pre-leaf ambient alias), `api-key-methods.codex-api-home.spec.ts` (storage/DB failure, unchanged slot/markers, retry) |
| AC-2.1–AC-2.9 | `api-key-methods.codex-api-home.spec.ts`, `codex-home-auth.per-home.spec.ts`, `codex-account-login-client.revalidate.spec.ts`, `codex-account-admission.service.spec.ts` |
| AC-3.1–AC-3.9 | `codex-home-auth.per-home.spec.ts`, `codex-home-auth.service.spec.ts:278-290` (unchanged), `auth-status-cache.codex-per-home.spec.ts`, `codex-separation.crash.spec.ts`, `codex-account-admission.service.spec.ts` (single-home flip, signed-out/ChatGPT refusal, consent restart/stop/loss), `codex-api-account-row.component.spec.ts` |
| AC-4.1–AC-4.11 | `agent-spawn-args.codex-connection.spec.ts`, `codex-lane-home.spec.ts`, `codex-account-admission.service.spec.ts`, `workspace-provider-profile-resolver.codex-api-home.spec.ts`, `codex-background-runner.connection.spec.ts`, `codex-app-server-lane.adapter.home.spec.ts`, `agent-lane-resume.codex-connection.spec.ts`, `agent-process-manager.codex-connection.spec.ts`, `codex-lane-composition.api-home.spec.ts`, `codex-runtime-composition.api-home.spec.ts`, `codex-lane-runtime-composition.api-home.spec.ts`, `codex-account-login-client.revalidate.spec.ts` |
| AC-5.1–AC-5.8 | `session-runtime.codex-usage-ref.spec.ts`, `codex-account-admission.service.spec.ts`, `provider-owner.resolver.codex-api-home.spec.ts`, `lane-owner.resolver.codex-api-home.spec.ts`, `plan-limit-owner-discovery.codex-api-home.spec.ts`, `codex-chat-host-ports.api-home.spec.ts`, `plan-limits-snapshot.codex-api-home.spec.ts`, `codex-usage-roots.api-home.spec.ts`, `codex-runtime-composition.api-home.spec.ts` |
| AC-6.1–AC-6.13 | `codex-connection-confirmation.target-home.spec.ts`, `codex-api-key-block.migration.spec.ts`, `codex-sign-in-block.target-home.spec.ts`, `auth-state.service.codex-api-home.spec.ts`, `codex-account-presentation.spec.ts`, `codex-default-account-row.component.spec.ts`, `codex-api-account-row.component.spec.ts`, `accounts-tab.component.codex.spec.ts`, `connection-detail-drawer.codex-accounts.spec.ts`, section 7.3 visual check |
| AC-7.1–AC-7.12 | `rpc-auth.codex-api-home.spec.ts`, `api-key-methods.codex-api-home.spec.ts`, `codex-separation.crash.spec.ts` (update-only, launch fence pause, zero ambient file/keyring access), `codex-connection-confirmation.target-home.spec.ts`, `codex-api-key-block.migration.spec.ts` |
| AC-8.1–AC-8.8 | `provider-account-rpc.handlers.claude-identity.spec.ts`, `provider-account-rpc.handlers.codex-api.spec.ts`, `accounts-tab.component.claude-identity.spec.ts`, `connection-kind.codex-accounts.spec.ts`, all existing Claude specs unchanged, whole-diff Claude path inventory |
| NFR-1–NFR-8 | `api-key-methods.codex-api-home.spec.ts`, `codex-api-home.service.spec.ts`, `codex-account-admission.service.spec.ts`, `remote-codex-api-home.policy.spec.ts`, `codex-account-presentation.spec.ts`, `codex-lane-runtime-composition.api-home.spec.ts`, section 7.3 visual check + template typecheck |

### 7.3 Visual check and template typecheck (NFR-7, D19 condition 2, R1-F17)

1. **Before B7 and B8 renderer edits begin (baseline capture):** Coordinator captures Electron **before**
   screenshots (isolated profile, both `ptah-glass` and `ptah-glass-light` themes) of:
   - Codex group cards,
   - Claude Accounts tab (D19 condition 2),
   - `gemini-api` drawer tab bar (3 tabs, no Accounts tab, D:763).
2. **After B6 and B8 complete (integrated verification):** Coordinator / `visual-reviewer` subagent runs:
   - `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
   - Electron **after** screenshots in both themes (`ptah-glass` and `ptah-glass-light`, isolated profile),
     comparing before and after across every design §12 item (`design-spec.md:753-765`):
     - Codex group, both cards, in **all three states**: `Ready`/`Ready`, `Ready`/`Not set up`, and `Ready`/`Status unknown`,
     - `codex-api` drawer tab bar (Accounts in position 2),
     - Codex Accounts view across states A, B, C/D, E1/E2/E3, F, G, plus **`loading`** and **`stale`**,
     - Migration callout (both path-2 cases, including row-3 and row-3b recovery states + slot-aware neutral fallback),
     - Confirmations A, B, H (first activation), M1, M2, and X (target-bound consumers, zero paths),
     - Negative control: `codex-api` Accounts view renders NO `Manage` control and NO detail view, while Claude
       Accounts view still renders both,
     - **Claude Accounts tab before vs after** (unchanged behavior and visuals, D19 condition 2),
     - **`gemini-api` drawer before vs after** (still 3 tabs, AC-8.5).

---

## 8. Batch decomposition

Every batch owns a strictly disjoint file set. No two parallel batches edit the same Nx project (`CLAUDE.md:70`).

| Batch | Production rows (section 2) | Depends on | Required Skills |
| --- | --- | --- | --- |
| **B1 Contracts** | 1, 2, 3, 4, 5, 6, 7, 8 | — | `none` |
| **B2 Durable storage, SQLite lock, coordinator & spawn fencing** | 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19 (+ existing non-Claude spec updates: `cli-state-storage.spec.ts:132`, `codex-home-coordinator.spec.ts:405,409,414`) | B1 | `none` |
| **B3 Home service, admission, registry & session/owner resolvers** | 20, 21, 22, 23, 24, 25, 26, 27, 28, 29 | B2 | `none` |
| **B5 Public spawn schema, lane runtime & owner discovery** | 30, 31, 32, 33, 34, 35, 36, 37, 38, 39 | B3 | `none` |
| **B4 Key commands, status, chat ports, snapshot & remote-access** | 40, 41, 42, 43, 44, 45, 46, 47, 48 | B3, B5 | `none` |
| **B6 Host compositions (Electron & headless `cli-engine`)** | 50, 51, 52, 53, 54, 55 | B4, B5 | `none` |
| **B7 Codex renderer (state, confirmations, both blocks, Codex rows)** | 56, 57, 58, 59, 60, 61, 62, 63 | B1 (after baseline visual capture) | `angular-frontend-patterns`, `ui-ux-designer` |
| **B8 Claude-touching S1, S2, S3** | 49, 64, 65, 66 | B4, B7 | `angular-frontend-patterns`, `ui-ux-designer` |

Parallel schedule:
`Baseline visual capture` + `B1` -> (`B2` ∥ `B7`) -> `B3` -> `B5` -> `B4` -> (`B6` ∥ `B8`) -> `Final visual check + template typecheck`.
Because `B4` runs after `B5`, B4's integrated `plan-limits-snapshot.codex-api-home.spec.ts` tests directly
against the real B5 `PlanLimitOwnerDiscoveryService` (R1-F16). No two parallel batches ever share an Nx project:
`B2` (`platform-cli`, `platform-electron`, `codex-runtime`, `auth-providers`) ∥ `B7` (`core`, `chat`), and
`B6` (`ptah-electron`, `cli-engine`) ∥ `B8` (`rpc-handlers`, `chat`).

**Executable focused verify commands per batch (CLI lanes; `CLAUDE.md:63-66`; zero placeholders):**

- **B1:**
  ```bash
  npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/rpc-auth.codex-api-home.spec.ts libs/shared/src/lib/types/session-runtime.codex-usage-ref.spec.ts && \
  npx tsc --noEmit --project libs/shared/tsconfig.lib.json && \
  npx tsc --noEmit --project libs/backend/auth-providers-tokens/tsconfig.lib.json && \
  npx eslint libs/shared/src/lib/types/rpc/rpc-auth.types.ts libs/shared/src/lib/types/rpc.types.ts libs/shared/src/lib/types/agent-process.types.ts libs/shared/src/lib/types/session-runtime.types.ts libs/shared/src/lib/types/session-runtime.schemas.ts libs/backend/auth-providers-tokens/src/lib/codex-account-admission.port.ts libs/backend/auth-providers-tokens/src/lib/tokens.ts libs/backend/auth-providers-tokens/src/index.ts
  ```
- **B2:**
  ```bash
  npx jest --config libs/backend/platform-cli/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-cli/src/implementations/cli-state-storage.spec.ts libs/backend/platform-cli/src/implementations/cli-state-storage.cross-process.spec.ts && \
  npx jest --config libs/backend/platform-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-electron/src/implementations/electron-state-storage.committed.spec.ts && \
  npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-account-login-client.revalidate.spec.ts && \
  npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.api-home.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.write-lock.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.per-home.spec.ts && \
  npx tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json && \
  npx tsc --noEmit --project libs/backend/platform-electron/tsconfig.lib.json && \
  npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json && \
  npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json && \
  npx eslint libs/backend/platform-cli/src/implementations/cli-state-storage.ts libs/backend/platform-electron/src/implementations/electron-state-storage.ts libs/backend/codex-runtime/src/lib/codex-runtime.types.ts libs/backend/codex-runtime/src/lib/codex-app-server-process.ts libs/backend/codex-runtime/src/lib/codex-account-probe.ts libs/backend/codex-runtime/src/lib/codex-account-login-client.ts libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.ts libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts
  ```
- **B3:**
  ```bash
  npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-separation.crash.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-api-home.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-admission.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-lane-home.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.codex-api-home.spec.ts libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.codex-api-home.spec.ts && \
  npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json && \
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json && \
  npx eslint libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-api-home.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-admission.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-lane-home.ts libs/backend/auth-providers/src/lib/providers/register-providers.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts libs/backend/auth-providers/src/index.ts libs/backend/agent-sdk/src/lib/helpers/plan-limits/session-quota-probe.service.ts
  ```
- **B5:**
  ```bash
  npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.codex-connection.spec.ts && \
  npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.connection.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.home.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.codex-connection.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.codex-connection.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.codex-api-home.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.codex-api-home.spec.ts && \
  npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json && \
  npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json && \
  npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-coordinator.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts
  ```
- **B4:**
  ```bash
  npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.codex-api-home.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.codex-per-home.spec.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.api-home.spec.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.codex-api-home.spec.ts && \
  npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-access/src/lib/policy/remote-codex-api-home.policy.spec.ts libs/backend/remote-access/src/lib/policy/remote-capability-registry.spec.ts && \
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json && \
  npx tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json && \
  npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts libs/backend/remote-access/src/lib/policy/remote-redactions.ts
  ```
- **B6:**
  ```bash
  npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-lane-composition.api-home.spec.ts apps/ptah-electron/src/di/codex-runtime-composition.api-home.spec.ts apps/ptah-electron/src/di/codex-usage-roots.api-home.spec.ts && \
  npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.api-home.spec.ts libs/backend/cli-engine/src/lib/container-diagnostics-override.spec.ts && \
  npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json && \
  npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json && \
  npx eslint apps/ptah-electron/src/di/phase-2-libraries.ts apps/ptah-electron/src/di/codex-login-composition.ts apps/ptah-electron/src/di/codex-lane-composition.ts apps/ptah-electron/src/di/codex-runtime-composition.ts libs/backend/cli-engine/src/lib/container.ts libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts
  ```
- **B7:**
  ```bash
  npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/auth-state.service.codex-api-home.spec.ts && \
  npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.target-home.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.migration.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.target-home.spec.ts libs/frontend/chat/src/lib/settings/providers/accounts/codex-account-presentation.spec.ts libs/frontend/chat/src/lib/settings/providers/accounts/codex-default-account-row.component.spec.ts libs/frontend/chat/src/lib/settings/providers/accounts/codex-api-account-row.component.spec.ts && \
  npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json && \
  npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json && \
  npx eslint libs/frontend/core/src/lib/services/auth-state.service.ts libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts libs/frontend/chat/src/lib/settings/providers/accounts/codex-account-presentation.ts libs/frontend/chat/src/lib/settings/providers/accounts/codex-default-account-row.component.ts libs/frontend/chat/src/lib/settings/providers/accounts/codex-api-account-row.component.ts
  ```
- **B8 (includes existing unchanged Claude regression specs!):**
  ```bash
  npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.claude-identity.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.codex-api.spec.ts && \
  npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.claude-identity.spec.ts libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.codex.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.codex-accounts.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.codex-accounts.spec.ts && \
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json && \
  npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json && \
  npx eslint libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts
  ```

**Changed Claude / shared-account paths inventory (D19 condition 5):**
1. `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts` (S1, B8)
2. `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.ts` (S2, B8)
3. `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts` (S3, B8)
4. `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts` (S3 drawer binding, B8)
5. `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts` (Codex-only additive read helpers `inspectCodexRequestOrphan` / `previewCodexManagedLeafPath`; zero Claude methods touched, B2)

---

## Requirements impact

Neither `task-description.md` nor `design-spec.md` is edited in this phase. Revision 2 **eliminates** the
AC-7.2/7.7/7.9 unresolved-restart outage, the AC-7.12 Row 5 `unconfirmed` mismatch, the AC-7.8 M2 exclusion,
and the AC-4.3/4.8 headless gap from revision 1. Three narrow specification alignments remain:

| Item | Document & anchor | Alignment required |
| --- | --- | --- |
| Occupied uncommitted API home M1 retry copy (F3) | `design-spec.md:348,545-546`; `task-description.md:408` (AC-7.7) | `design-spec.md` §9.1 defines M1 for a new signed-out API home. When an earlier M1 crashed after T2 before commit **C**, the existing API home probes as `apiKey` (or externally `chatgpt`). M1 retry adds one truthful target-home replacement sentence when `expectedApiOccupant` is `'apiKey'` or `'chatgpt'`, following §9.1's verified-occupant rule. |
| Ambiguous-crash slot-state-aware neutral recovery copy (F12, R1-F13) | `design-spec.md:439-442`; `task-description.md:413-424` (AC-7.12) | When `codex_command_outcomes` is persisted, design §8.3 Row 3 / Row 4 exact strings apply. If a crash kills the host between `invalidateSlot` and persisting `codex_command_outcomes`, Ptah branches strictly on live proven `slot.status`: `"A key is saved in Ptah, and Codex (API) is not active in its own home yet."` (`saved`), `"No key is saved in Ptah, and Codex (API) is not active in its own home yet."` (`missing`), or Row 2c's unreadable-slot copy (`unreadable`). |
| Deterministic per-generation request ID (F14) | `task-description.md:193,204,209,519` (AC-1.5, AC-1.10, D-P1, RK-12) | Because `provider-account-route.ts:117-121` refuses `EEXIST` and AC-1.10 forbids removing unowned leaves, provisioning derives deterministic `requestIdFor(storeKey, generation)` with unbounded `generation >= 0` and bounded per-request orphan advances. |

---

## 9. Remaining risks

| ID | Risk | Mitigation |
| --- | --- | --- |
| R1 | Downgrading to an older build sees coordination schema v2 as a future version and refuses coordinator reads (`codex-home-coordinator.ts:358-364`). | Fail-closed by design. Subscription starts use the degraded subscription path (section 4.D). Note in release notes. |
| R2 | `cli-engine` has no standalone CLI subcommand to enter or save a Codex API key today (only RPC hosts expose `ApiKeyMethods`). A standalone headless `cli-engine` with a separate `PTAH_DB_PATH` (`store_key`) that has never activated refuses `codex-api` fail-closed; one sharing Electron's `ptah.sqlite` (`store_key`) admits via `codex_route_auth` without importing Electron's secrets. | Matches AC-4.3, AC-4.8, AC-4.9, and AC-7.10 with zero secret transfer. Adding a standalone CLI key-entry command is a separate follow-up. |
| R3 | RK-4: OS keyring keying per `CODEX_HOME` (`cli_auth_credentials_store`) is unconfirmed in Codex docs. | Verify from Codex documentation (never from user keyring). Fixture tests assert unchanged ambient account type and admission (`task-description.md:118-123`). |
| R4 | RK-5: API home has no copied `config.toml` or global `AGENTS.md` (D-P5). | Ptah's execution profile supplies sandbox, approvals, model, and budgets (`buildCodexExecutionProfile`). |
| R5 | RK-6: Windows lacks `O_NOFOLLOW` parent pinning (`provider-account-route.ts:83`) and POSIX mode `0700`. | User profile ACL protects the storage root; managed-path and no-adoption rules still hold. |
| R6 | Parent death in the microsecond window between `markChildSpawning()` and `recordChildPid()` during interactive ChatGPT sign-in leaves `spawn_state = 'spawning'` held until explicit operator `releaseHold({ confirm: true })`. | Intentional fail-closed safety (R1-F5): never auto-reclaim while an unrecorded interactive login child may still mutate credentials. |
| R7 | Shared-home sign-out (`X`) entry point sits in Codex (API) Credentials block after separation (AR-9). | Covered by visual review and `HOST_ONLY` remote-access policy (N1, N6). |

---

## 10. NFR compliance notes

- **NFR-1 (no key in output):** Key flows only from `nativeKeys.forCodexActivation` to `codexLogin.loginWithApiKey`. `codex_command_outcomes` stores closed enums, `slot_generation`, and digests only. Specs assert key fixtures are absent from logs, DB rows, and RPC results.
- **NFR-2 (no path in RPC/UI/logs):** `codexHome`, `codexExecutionHome`, and `CanonicalProviderAccountRoute` stay backend-only. Peer consumer labels use closed enum words and ordinals only. `remote-redactions.ts` allowlists only safe `codexApiHome` fields.
- **NFR-3 (no label in path):** `addCodexAccount` uses `profileIdForRequest(requestId)` as directory leaf name.
- **NFR-4 (permissions):** `withManagedAccountDirectory` creates parents and leaf with `0o700` (POSIX) and refuses symlinks; verified in B3.
- **NFR-5 (fail closed):** Unreadable store, failed registration, failed open, lost coordinator history, unreadable state storage, lock timeout, or unknown probe refuses fresh `codex-api` and never falls back to ambient.
- **NFR-6 (unsupported host):** `SDK_PROVIDER_ACCOUNTS_SUPPORTED !== true` preserves single-home behavior end-to-end.
- **NFR-7 & NFR-8:** Both themes, baseline before renderer edits, integrated comparison after B6 and B8, template typecheck, and Simplified Technical English throughout.

---

## Decisions

| ID | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| AR-2 | Use short launch-window fences (`codex_store_launch_leases` + `codex_home_leases`), not whole-run leases. | (a) Whole-run leases; (b) short launch-window fences + observational `codex_live_consumers` | AC-6.2, AC-6.3 forbid live runs from blocking sign-ins/key actions; launch fence serializes child creation with separation commit (R1-F2). | Yes |
| AR-3 | Make `codex-home-coordination.sqlite` the sole durable authority for separation (`codex_api_home`) and per-route auth (`codex_route_auth`), removing `pending-commit` and C1/C2. | (a) Two-phase C1/C2 across `global-state.json` and SQLite; (b) single-transaction SQLite authority | `register-providers.ts:131-139` opens one SQLite file across both hosts; eliminates cross-store recovery windows, preserves AC-7.2/7.7/7.9/7.12 Row 5, binds peer mutations to `credential_revision` (R1-F1, R1-F3), and satisfies AC-4.3/4.8 headless matrix without secret transfer. | Yes |
| AR-4 | Commit P0 (`pending_profile_id`) before P1 (`addCodexAccount`), repair P2 only on matching `pending_profile_id`, detect absent-row lost history, check ambient alias pre-leaf, and keep `generation >= 0` unbounded with bounded per-request orphan advances. | (a) Fixed cap of 15 / blind repair; (b) P0/P1/P2 + lost-history fail-closed + pre-leaf check | `provider-account-route.ts:117-121`, `codex-home-registry.ts:290-294`, R1-F7, F14. | Yes |
| AR-6 | Separate host capability (`SDK_PROVIDER_ACCOUNTS_SUPPORTED`) from startup readiness (`SDK_ENSURE_ACCOUNT_STORE_OPEN`) and provide a degraded subscription path on store/coordinator failure. | (a) Infer from `isRegistered(SQLITE_CONNECTION)`; (b) explicit capability token + degraded subscription path | `cli-account-database.ts:61-90`, `codex-home-registry.ts:302-332`, AC-4.2, AC-4.9, R1-F9. | Yes |
| AR-9 | Place `X` (`auth:signOutSharedCodexHome`, `HOST_ONLY`) in Codex (API) Credentials block after separation, authorized by route-revision-bound `migrated_shared_*` proof. | (a) Require retained local marker (breaks M2); (b) infer from `apiKey` type (unsafe); (c) route-revision-bound `migrated_shared_*` proof | `decisions.md` D10, AC-7.8, `design-spec.md:547`, R1-F12. | Yes |
| AR-10 | Lock/coordinator failure falls back to `HomeQueue` for shared-home `openai-codex` only; API-home starts and transitions always fail closed. | (a) Fail closed on both; (b) subscription-only degraded fallback | AC-4.2, AC-4.9, NFR-5, R1-F9. | Yes |
| AR-11 | Widen `NativeLaneConnectionId` across shared types, `AgentSpawnArgsSchema`, `CliDetectionService`, `AgentMessageCoordinatorService`, `AgentProcessManager`, and `CodexAppServerLaneAdapter` with explicit `intent` and `expectedWorkspaceId`. | (a) Adapter-only change; (b) full public-to-child contract with route-scoped caches | `agent-spawn-args.schema.ts:69-97`, `cli-detection.service.ts:412,657`, `agent-message-coordinator.service.ts:657`, R1-F11. | Yes |
| AR-12 | Persist safe outcome evidence per `(store_key, storage_key)` in `codex_command_outcomes`, and branch ambiguous-crash fallback on live proven `slot.status`. | (a) One row per DB; (b) `(store_key, storage_key)` scoped + slot-state-aware neutral fallback | `design-spec.md:438-442`, AC-7.12, R1-F13. | Yes |
| AR-13 | Reuse `CliSecretStorage`'s OS-safe SQLite sidecar lock (`${filePath}.lock.sqlite`, `BEGIN IMMEDIATE`) in `CliStateStorage` instead of hand-built lockfile takeover. | (a) Custom `.lock` unlink takeover; (b) SQLite `BEGIN IMMEDIATE` sidecar lock | `cli-secret-storage.ts:57-98,194-229`, R1-F4. | Yes |
| AR-14 | Keep `CodexAccountAdmissionPort` strictly additive with `CanonicalProviderAccountRoute` internal to `CodexAccountAdmissionService`. | (a) Drop unused methods & expose `CanonicalProviderAccountRoute`; (b) additive port + internal physical route map | `auth-providers-tokens/package.json:4`, `codex-account-admission.port.ts:15-53`, R1-F15. | Yes |
