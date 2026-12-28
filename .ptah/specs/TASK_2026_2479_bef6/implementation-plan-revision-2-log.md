# Implementation Plan Revision 2 Log — TASK_2026_2479_bef6

Task: `TASK_2026_2479_bef6` · Phase: `architecture` · Revision: round 2 (final revision round; author family: `antigravity`)
Verified at: `HEAD 14e35572ed`
Deliverables written (worktree-relative):
- `.ptah/specs/TASK_2026_2479_bef6/implementation-plan.md` (revision 2, rewritten in place)
- `.ptah/specs/TASK_2026_2479_bef6/implementation-plan-revision-2-log.md` (this file)

---

## 1. Resolution table — R1-F1..R1-F18 and PARTIAL round 0 findings

### 1.1 Round 1 review findings (R1-F1..R1-F18)

| ID | Severity | What changed in revision 2 | Plan section | New / updated test(s) |
| --- | --- | --- | --- | --- |
| R1-F1 | Blocking | Removed the cross-store C1/C2 protocol and `pending-commit` state completely. Made shared `codex-home-coordination.sqlite` (`register-providers.ts:131-139`) the sole durable authority: `commitApiHomeActivation()` sets `codex_api_home.separated_at`, writes `codex_route_auth`, bumps `credential_revision`, and releases the reservation in ONE `BEGIN IMMEDIATE` transaction. Lost coordinator history (`ptah.sqlite` has a `codex-api` row without a matching `codex_api_home` row or `pending_profile_id`) fails closed as `unavailable`. One-way `separated_at` never reverts. | 0, 1.1, 1.2 (step 6), 3.2, 4.A, 5.4, AR-3 | `codex-home-coordinator.api-home.spec.ts` (B2), `codex-separation.crash.spec.ts` (B3: before/after single commit **C**, lost coordinator history, unknown probe + restart) |
| R1-F2 | Blocking | Added store-scoped `codex_store_launch_leases` and `acquireLaunchFence`/`releaseLaunchFence`. Fresh `codex-api` spawns (admission probe via `codex-account-probe.ts`, lane preflight/catalog, chat, Electron lane, headless lane, background run) take a short `'not-separated'` launch fence checked atomically against `codex_api_home.separated_at` and run `beforeSpawn` physical revalidation inside `CodexAppServerProcess` right before `spawnProcess()`. `commitApiHomeActivation()` waits for zero live `'not-separated'` launch fences in the same `BEGIN IMMEDIATE` commit. Subscription starts and live runs stay unblocked. | 1.2 (steps 6, 8–11), 2.3 (rows 12, 13, 17, 23), 3.2, 3.3, 5.1, 5.3, AR-2 | `codex-home-coordinator.api-home.spec.ts` (B2), `codex-account-login-client.revalidate.spec.ts` (B2), `codex-separation.crash.spec.ts` (B3: pause after last check + leaf swap during async `open()`), `codex-account-admission.service.spec.ts` (B3) |
| R1-F3 | Blocking | Added `codex_route_auth` binding activation (`ptah`) and consent (`external`) to `codex_home_state.credential_revision`, `owner_store_key`, `owner_storage_key`, and `slot_generation`. Every peer mutation bumps `credential_revision` and invalidates stale local proof. Logout / delete `C` requires matching `owner_storage_key`, `slot_generation`, and `credential_revision`; a profile holding a competing local saved key (`localSlot === 'saved'`) or a different `store_key` can never admit or sign out a peer's key. Preserved v1 reader upgrade compatibility on `not-separated` ambient routes at `credential_revision === 0`. | 3.2, 4.A, AR-3 | `codex-home-auth.per-home.spec.ts` (B2: two state/key paths on one route with consecutive API accounts A then B; A cannot admit or sign out B; v1 rev-0 upgrade) |
| R1-F4 | Blocking | Replaced hand-built `.lock` unlink takeover in `CliStateStorage` with the OS-safe SQLite sidecar lock (`${filePath}.lock.sqlite`, `BEGIN IMMEDIATE`) proven in `cli-secret-storage.ts:57-98,194-229`, creating parent directories first and never deleting the lock sidecar. Kernel releases the lock automatically on process death at any point. Explicit timeout/open errors reject without mutating memory or disk. Added `container-diagnostics-override.spec.ts:172` to the blast-radius table. | 2.2 (row 9), 3.6, 4.C, AR-13 | `cli-state-storage.cross-process.spec.ts` (B2: three concurrent processes, death immediately after lock acquire, timeout, old-owner release/write, parent dir creation), `container-diagnostics-override.spec.ts` (B6) |
| R1-F5 | Blocking | Put `lock.reserve()` inside `try/finally` in `CodexHomeAuthService.transition`. Widened `CodexAccountLoginProcess` (`codex-account-login-client.ts`) and `CodexAppServerProcess` (`childPid`, `beforeSpawn`, `exited`, `forceKill`): `recordChildPid` commits BEFORE `account/login/start` or `account/logout` (killing child if registration fails), and `finally` awaits real `exited` / `forceKill` on success, error, and cancel. Added `spawn_state` (`'not-spawned' \| 'spawning' \| 'spawned'`) to `codex_home_reservations`: interactive `codex login` persists `'spawning'` BEFORE `spawnProcess()`, and `reclaim()` preserves `'spawning'` holds (never auto-reclaims an unrecorded child). If exit remains unconfirmed, reservation release is skipped. | 2.3 (rows 12, 14, 16, 17, 19), 2.5 (row 44), 2.6 (row 51), 3.2, 3.5, 5.2, 5.4 | `codex-account-login-client.revalidate.spec.ts` (B2), `codex-home-coordinator.api-home.spec.ts` (B2: `spawn_state = 'spawning'` uncertain hold), `codex-home-auth.per-home.spec.ts` (B2: death before PID publication, failed registration, close timeout, `reserve()` failure) |
| R1-F6 | Serious | Assigned `ElectronStateStorage.updateAtomic()`, disk-backed `readFresh()`, strict `loadSync()` refusing BOTH async `persist()` and `persistSync()` (`updateSync()`) on corrupt or non-plain-object files, pre-rename `persistedStateSchema.parse` on both Electron and CLI, preservation of newer `keyGenerations`, and indeterminate post-rename error verification. | 2.2 (rows 9, 10), 3.6, 4.C | `electron-state-storage.committed.spec.ts` (B2: unreadable & non-object state + unrelated async `update()` + `updateSync()` + restart; `updateAtomic` vs `updateSync` & peer writes; pre-rename validation; post-rename indeterminate), `cli-state-storage.cross-process.spec.ts` (B2) |
| R1-F7 | Serious | Added P0 (`pending_profile_id`) committed in `codex_api_home` BEFORE P1 (`addCodexAccount`). Repair runs under `BEGIN IMMEDIATE` ONLY when `profile_id IS NULL && pending_profile_id === row.profileId`; an absent row or mismatched profile is detected as lost history (`unavailable`). Applied the losing-contender check (`expectNew: true`) on BOTH already-bound and repaired branches. Added pre-leaf ambient alias check (including missing unregistered ambient paths) BEFORE `addCodexAccount`. Kept zero-profile reads strictly read-only. | 1.2 (step 3), 3.2, 4.B, 5.4, AR-4 | `codex-home-coordinator.api-home.spec.ts` (B2), `codex-separation.crash.spec.ts` (B3: P1->P2 repair + contender check on both branches + absent-row lost history), `codex-api-home.service.spec.ts` (B3: pre-leaf ambient alias, zero-profile read free of Add) |
| R1-F8 | Serious | Added per-storage `SlotQueue` serializing slot writers and slot-dependent commits without blocking independent ChatGPT sign-ins. Checked stale revision BEFORE any mutating `reconcile()`. Re-checked phase, both revisions, shared legacy proof, `slotGeneration`, and target occupant under ordered exclusion immediately before the first durable write. Defined `saveSlotOnly` inside `SlotQueue` with zero home reconciliation or probe children. | 1.2 (step 4), 2.3 (row 19), 3.5, 5.1, 5.2, 6.2–6.4 | `codex-home-auth.per-home.spec.ts` (B2), `api-key-methods.codex-api-home.spec.ts` (B4: shared sign-in/stop/slot-only/delete interleavings during API probe without blocking independent sign-in; stale revision leaves markers untouched) |
| R1-F9 | Serious | Traced the full proven subscription (`openai-codex`) start path through `CodexHomeRegistry.resolveAmbientForSubscriptionDegraded()`, in-process `HomeQueue` fallback, safe unattributed usage (`degradedUnattributedUsage = true`, never blocking ChatGPT or guessing a profile), and `consumersComplete: false` when registration, store open, or coordinator SQLite fails. Solved positive headless `cli-engine` AC-4.3/AC-4.8 matrix via shared `codex_route_auth` (`owner_store_key === storeKey`, `localSlot === 'missing'`) without importing Electron's secrets. | 1.1, 2.3 (rows 20, 23, 24), 2.6 (row 55), 3.3, 3.7, 4.A, 4.D, AR-6, AR-10 | `codex-account-admission.service.spec.ts` (B3), `codex-lane-runtime-composition.api-home.spec.ts` (B6: failed registration, failed open, failed coordinator still start proven ChatGPT with safe unattributed usage & `consumersComplete: false`; positive headless matrix without secret transfer) |
| R1-F10 | Serious | Supplied cold-ledger execution home from validated `SessionMetadata.codexExecution` inside `PlanLimitOwnerDiscoveryService.sessions()` BEFORE `ownerForSession`. Added optional validated `usageRef` to `SessionRuntimeIdentity.codex` (`session-runtime.types.ts`, `session-runtime.schemas.ts`) and `CodexThreadIdentity` (`codex-runtime.types.ts`) with one-time backfill for old bindings. Assigned chat writer (`codex-chat-host-ports.ts`) and lane writer (`codex-app-server-lane.adapter.ts`), eliminating the redundant second `usageRefForHome` lookup at `codex-app-server-lane.adapter.ts:485`. | 1.2 (step 12), 2.1 (rows 4, 5), 2.3 (rows 11, 21, 27, 29), 2.4 (rows 31, 34, 36, 38, 39), 2.5 (rows 45, 46), 4.E | `session-runtime.codex-usage-ref.spec.ts` (B1), `codex-chat-host-ports.api-home.spec.ts` (B4), `codex-app-server-lane.adapter.home.spec.ts` (B5), `plan-limit-owner-discovery.codex-api-home.spec.ts` (B5), `plan-limits-snapshot.codex-api-home.spec.ts` (B4: real discovery + cold ledger + conflicting bound key + both outage orders) |
| R1-F11 | Serious | Assigned public `AgentSpawnArgsSchema` (`agent-spawn-args.schema.ts`, automatically inherited by `agent-namespace.builder.ts:400`) and real callers (`CliDetectionService`, `AgentMessageCoordinatorService`, `AgentProcessManager`, `CodexAppServerLaneAdapter`). Added explicit `intent: 'fresh' \| 'resume'` and `expectedWorkspaceId` so missing or conflicting resumes refuse before any probe or child. Scoped detection, refresh, and catalog caches per route. | 1.2 (steps 7, 9, 10), 2.4 (rows 30–34, 36, 37), 2.6 (rows 52, 55), 3.3, 3.7, AR-11 | `agent-spawn-args.codex-connection.spec.ts` (B5), `agent-process-manager.codex-connection.spec.ts` (B5), `codex-app-server-lane.adapter.home.spec.ts` (B5), `codex-lane-composition.api-home.spec.ts` (B6), `codex-lane-runtime-composition.api-home.spec.ts` (B6) |
| R1-F12 | Serious | Added provisioned `slot-only` rows (both neither and legacy) to the command matrix. Reserved `M2` strictly for proven legacy state; retries after `invalidateSlot()` use ordinary neither-state activation (`target: 'api-home'`, `A`/`F`/`H`). Defined route-revision-bound `migrated_shared_*` proof (recorded for M1 and M2 case 2b before invalidation; never for external case 2a; invalidated by any shared-home mutation) to authorize `X` (`canSignOutSharedHome`) without inferring from account type. | 3.1, 3.2, 4.A, 6.2–6.4, AR-9 | `api-key-methods.codex-api-home.spec.ts` (B4: provisioned `slot-only`, ordinary neither-state retry after M2 invalidation, M2 refused outside legacy, `X` authorized for M1 & M2 2b and refused for external/mutated shared home) |
| R1-F13 | Serious | Replaced single DB outcome with `codex_command_outcomes` keyed by `(store_key, storage_key)` with `slot_generation`, `target_home_digest`, and `attempt_id`. Defined Row 2 invalidation failure evidence, supersession on subsequent commands, and `consent_withdrawn` update rules (set only on explicit `stop`, reset on `E`/activation/account change/unknown-probe loss). Required positive live `slot.status` branching (`saved` vs `missing` vs `unreadable`) for ambiguous-crash neutral fallback. | 3.1, 3.2, 3.4, 6.3, 6.4, Requirements impact, AR-12 | `codex-api-home.service.spec.ts` (B3: equal `slotGeneration` across two `storage_key`s), `api-key-methods.codex-api-home.spec.ts` (B4), `codex-api-key-block.migration.spec.ts` (B7: `saved` / `missing` / `unreadable` neutral fallback) |
| R1-F14 | Serious | Defined deterministic, safe, distinct consumer labels for peer processes from closed `consumer_kind` + ordinal (`"Agent lane 1 (another process)"`, zero session text/paths/raw IDs). Bound a dedicated idempotent `releaseAdmittedRoute` disposer in `codex-chat-host-ports.ts` and `codex-runtime-composition.ts`, completely independent of optional `releasePtahCredential`, invoked on failed gate, failed open, cancel, and finish. | 2.5 (row 45), 2.6 (row 53), 5.3 | `codex-api-home.service.spec.ts` (B3), `codex-chat-host-ports.api-home.spec.ts` (B4: no MCP hook), `codex-runtime-composition.api-home.spec.ts` (B6), `codex-api-key-block.migration.spec.ts` (B7), `codex-sign-in-block.target-home.spec.ts` (B7: two peer consumers + `consumersComplete: false`) |
| R1-F15 | Moderate | Kept `CanonicalProviderAccountRoute` internal to `CodexAccountAdmissionService` (zero upward dependency from `auth-providers-tokens` to `auth-providers`). Made `CodexAccountAdmissionPort` strictly additive (zero dropped exported methods; private package verified at `auth-providers-tokens/package.json:4`). Added authoritative Codex-only read helpers `inspectCodexRequestOrphan` and `previewCodexManagedLeafPath` on `ProviderAccountService` (row 15, owned by B2, zero Claude methods touched). | 2.1 (row 6), 2.3 (row 15), 3.3, 4.B, AR-14 | `codex-home-coordinator.api-home.spec.ts` (B2), `codex-api-home.service.spec.ts` (B3) |
| R1-F16 | Moderate | Ordered `B5` before `B4` (`B3 -> B5 -> B4 -> (B6 ∥ B8)`) so B4's integrated `plan-limits-snapshot.codex-api-home.spec.ts` runs against real B5 `PlanLimitOwnerDiscoveryService` while preserving disjoint parallel Nx projects. Fixed B6 CLI Jest config to `libs/backend/cli-engine/jest.config.cjs`. Added failing B1 contract tests (`rpc-auth.codex-api-home.spec.ts`, `session-runtime.codex-usage-ref.spec.ts`). Added `tsc` and `eslint` to B2 and wrote fully executable verify commands with zero placeholders across B1–B8, including unchanged Claude regression specs in B8. | 7.1, 8 | B1 contract specs, B4 real snapshot spec, B6 `.cjs` command, B8 existing Claude regression specs |
| R1-F17 | Moderate | Explicitly assigned every missing assertion from the review's test inventory (AC-3.2 single-home flip, AC-3.6 signed-out/ChatGPT refusal, AC-3.8/3.9 consent restart/stop/loss, AC-7.2 update-only, AC-7.3 launch pause, AC-7.4 zero ambient file/keyring access, AC-7.6 independent revision checks, AC-7.11 provisioned `slot-only`, AC-1.10/NFR-4 mode `0700`/linked parents/cleanup). Scheduled baseline visual capture BEFORE B7/B8 and full comparison AFTER B6 and B8 covering all three Codex group states, `loading`, `stale`, Claude before/after, Gemini before/after, and negative `Manage`/detail check. | 7.1, 7.2, 7.3, 8 | `codex-account-admission.service.spec.ts` (B3), `codex-separation.crash.spec.ts` (B3), `codex-api-home.service.spec.ts` (B3), `api-key-methods.codex-api-home.spec.ts` (B4), section 7.3 visual checks |
| R1-F18 | Minor | Scoped `wrong-provider` assertions in `provider-account-rpc.handlers.codex-api.spec.ts` strictly to provider-guarded methods; asserted `INVALID_PARAMS` on extra `provider`, `missing-profile` on unknown ID, and `identity-unproved` on valid `codex-api` profileId for `provider:revealAccountEmail` without modifying the Claude handler. | 2.5 (row 49), 7.1 (B8) | `provider-account-rpc.handlers.codex-api.spec.ts` (B8) |

### 1.2 Round 0 PARTIAL findings closed in revision 2

(Round 0 findings F3, F8, F14, and F16 were already CLOSED in revision 1 and remain closed.)

| Round 0 ID | Linked R1 finding(s) | Final closure in revision 2 |
| --- | --- | --- |
| F1 | R1-F1, R1-F2 | Single-store SQLite commit **C** (`codex_api_home` + `codex_route_auth`) removes C1/C2 and `pending-commit`; `codex_store_launch_leases` serializes fresh spawns with separation. |
| F2 | R1-F7, R1-F15 | P0 (`pending_profile_id`) committed before P1; absent-row lost-history detection; contender check on both branches; pre-leaf ambient alias check; authoritative orphan helper in B2. |
| F4 | R1-F3, R1-F4, R1-F6 | `codex_route_auth` credential-version binding; OS-safe SQLite sidecar lock in `CliStateStorage`; Electron `updateAtomic`, strict `loadFailed` write refusal, and pre-rename validation. |
| F5 | R1-F9 | Full degraded proven-subscription path through registry, admission, unattributed usage, and consumer flag; positive headless matrix via shared `codex_route_auth`. |
| F6 | R1-F10 | Cold-ledger session metadata discovery before `ownerForSession`; persisted & validated `usageRef` on chat and lanes; redundant second lane lookup removed; real B4+B5 snapshot test. |
| F7 | R1-F2 | Store-scoped `codex_store_launch_leases` + `beforeSpawn` physical revalidation cover probe, catalog, preflight, chat, lane, and background spawns. |
| F9 | R1-F11 | Public `AgentSpawnArgsSchema` + `CliDetectionService` + `AgentMessageCoordinatorService` + explicit `intent`/`expectedWorkspaceId` + route-scoped caches. |
| F10 | R1-F12 | Complete provisioned `slot-only` matrix; M2 reserved for proven legacy; ordinary neither-state post-invalidation retry; route-revision-bound `migrated_shared_*` proof for `X`. |
| F11 | R1-F14 | Safe distinct peer-process labels; dedicated idempotent `releaseAdmittedRoute` disposer independent of optional `releasePtahCredential`. |
| F12 | R1-F13 | Outcomes scoped per `(store_key, storage_key)`; Row 2 evidence, supersession, and `consent_withdrawn` rules; slot-state-aware neutral fallback (`saved`/`missing`/`unreadable`). |
| F13 | R1-F5 | `reserve()` inside `try/finally`; `CodexAppServerProcess` `childPid`/`exited`/`forceKill`; `recordChildPid` before RPC; interactive `spawn_state = 'spawning'` uncertain hold preserved. |
| F15 | R1-F16, R1-F17, R1-F18 | `B5` ordered before `B4`; `.cjs` Jest config; B1 failing contract tests; executable zero-placeholder verify commands; full test & visual inventory; `revealAccountEmail` assertions fixed. |

---

## 2. Simplifications (stores or states removed)

1. **Removed `separation_state = 'pending-commit'` and cross-store C1/C2 recovery:** Deleted `separation_state`,
   `commit_reservation_id`, `commit_storage_key`, `commit_host_pid`, `commit_host_machine`, `beginSeparationCommit`,
   `completeSeparationCommit`, `rollbackSeparationCommit`, and `CodexApiHomeMarkerGuard`. Replaced all of them
   with one atomic SQLite `BEGIN IMMEDIATE` transaction (`commitApiHomeActivation`) in `codex-home-coordination.sqlite`.
2. **Removed API-home authority from `global-state.json` (`codex.connectionActivation.v1`):** `global-state.json`
   now holds only `slotGeneration` and legacy/unsupported-host ambient markers. `codex_route_auth` in shared
   SQLite is the sole authority for API-home activation/consent and cross-host credential-version binding.
3. **Removed hand-built lockfile takeover in `CliStateStorage`:** Replaced custom `.lock` PID/unlink takeover
   with the repository's existing OS-safe SQLite sidecar lock (`${filePath}.lock.sqlite`, `BEGIN IMMEDIATE`,
   matching `cli-secret-storage.ts:57-98,194-229`).
4. **Removed breaking removals on `CodexAccountAdmissionPort`:** Kept every existing exported type and method
   intact and kept `CanonicalProviderAccountRoute` internal to `CodexAccountAdmissionService`.
5. **Removed redundant second `usageRefForHome` lookup in `CodexAppServerLaneAdapter.runSdk` (`:485`):** Both
   chat and lanes now carry `admittedRoute.usageRef` directly from admission.

---

## 3. Requirements impact

Revision 2 **resolves all four requirement/matrix regressions** flagged in `implementation-plan-review-r1.md:84-89`:
- **AC-7.2, AC-7.7, AC-7.9 (`task-description.md:403,408,410`):** Preserved completely (no unresolved-restart
  outage; before single commit **C**, legacy stays intact; after **C**, all hosts see `separated`).
- **AC-7.12 Row 5 (`task-description.md:413,421-424`):** Preserved completely (single atomic commit returns
  `activation: 'activated'` on commit or `activation: 'failed'` on rollback, never `unconfirmed` after C1).
- **AC-7.8 (`task-description.md:409`, `design-spec.md:547`, `decisions.md:17`):** Preserved for both M1 and
  M2 case 2b via route-revision-bound `migrated_shared_*` proof without signing out external accounts.
- **AC-4.3 and AC-4.8 (`task-description.md:299,304-305,315-316`):** Preserved for both Electron and headless
  `cli-engine` sharing `store_key` via `codex_route_auth`, with zero credential import or secret transfer.

Three narrow specification alignments remain (neither `task-description.md` nor `design-spec.md` is edited):
1. **Occupied uncommitted API home M1 retry copy (F3):** `design-spec.md:348,545-546`, `task-description.md:408` (AC-7.7) — truthful target-home replacement sentence when retrying M1 on an already-occupied uncommitted API home (`expectedApiOccupant` is `'apiKey'` or `'chatgpt'`).
2. **Ambiguous-crash slot-state-aware neutral recovery copy (F12, R1-F13):** `design-spec.md:439-442`, `task-description.md:413-424` (AC-7.12) — branch strictly on live proven `slot.status` (`saved` vs `missing` vs `unreadable`) when a crash occurs before `codex_command_outcomes` persists.
3. **Deterministic per-generation request ID (F14):** `task-description.md:193,204,209,519` (AC-1.5, AC-1.10, D-P1, RK-12) — `requestIdFor(storeKey, generation)` with unbounded `generation >= 0` and bounded per-request orphan advance.

---

## 4. Decisions

All open design choices were settled from repository evidence (and recorded in `implementation-plan.md` `## Decisions`):

| ID | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| AR-3 (rev 2) | Make `codex-home-coordination.sqlite` the sole durable authority for separation (`codex_api_home`) and per-route authorization (`codex_route_auth`), removing `pending-commit` and C1/C2. | (a) Two-phase C1/C2 across stores; (b) single-store SQLite transaction | `register-providers.ts:131-139` shares one SQLite file across Electron and `cli-engine`; closes R1-F1, R1-F3, Open Questions 1 & 3 without credential transfer. | Yes |
| AR-2 (rev 2) | Add store-scoped `codex_store_launch_leases` + `beforeSpawn` physical revalidation serialized with `commitApiHomeActivation`. | (a) Route-only lease; (b) store-scoped launch fence + `beforeSpawn` | `codex-home-coordinator.ts:148-190`, `codex-app-server-process.ts`, closes R1-F2 for probe/catalog/runtime while keeping subscription & live runs unblocked. | Yes |
| AR-4 (rev 2) | Commit P0 (`pending_profile_id`) before P1, fail closed on absent-row lost history, check ambient alias pre-leaf, and add Codex-only read helpers on `ProviderAccountService`. | (a) Blind repair on null; (b) P0/P1/P2 + lost-history detection + pre-leaf check | `provider-account.service.ts:62-66,246`, `codex-home-registry.ts:290-294`, closes R1-F7 & R1-F15. | Yes |
| AR-9 (rev 2) | Authorize `X` via route-revision-bound `migrated_shared_*` proof recorded for proven `ptahActivated` shared homes on M1 and pre-invalidation M2 case 2b. | (a) Retained local marker only; (b) infer from `apiKey` type; (c) route-revision-bound proof | `decisions.md:17`, AC-7.8, `design-spec.md:547`, closes R1-F12 & Open Question 2 without touching external accounts. | Yes |
| AR-13 | Use SQLite sidecar lock (`${filePath}.lock.sqlite`, `BEGIN IMMEDIATE`) in `CliStateStorage` instead of `.lock` file unlink takeover. | (a) Custom `.lock` takeover; (b) SQLite `BEGIN IMMEDIATE` sidecar | `cli-secret-storage.ts:57-98,194-229` already uses this exact OS-safe pattern in `@ptah-extension/platform-cli`; closes R1-F4. | Yes |
| AR-14 | Keep `CodexAccountAdmissionPort` strictly additive and keep `CanonicalProviderAccountRoute` internal to `CodexAccountAdmissionService`. | (a) Drop unused methods & expose `CanonicalProviderAccountRoute`; (b) additive port + internal route map | `auth-providers-tokens/package.json:4`, `codex-account-admission.port.ts:15-53`, closes R1-F15 with zero API removals. | Yes |
| AR-15 | Order `B5` before `B4` (`B3 -> B5 -> B4 -> (B6 ∥ B8)`) so B4's integrated snapshot spec runs directly against real B5 discovery. | (a) Move snapshot spec to B6; (b) order B5 before B4 | `plan-limits-snapshot.service.ts:295-322`, `CLAUDE.md:70`, keeps parallel batches strictly project-disjoint and closes R1-F16. | Yes |

---

## 5. Clarifications Needed

**None.** All three Open Questions from `implementation-plan-review-r1.md:93-95` are resolved cleanly within
the approved requirements and design spec:
1. **Approved restart and result rows (Open Question 1):** Preserved completely by the single-store SQLite
   commit **C** (`AR-3`), with zero prolonged outage and zero `unconfirmed` state after a durable commit.
2. **`X` authorization after M2 (Open Question 2):** Preserved for M1 and M2 case 2b via route-revision-bound
   `migrated_shared_*` proof (`AR-9`); never expanded to unverified external accounts (case 2a) or mutated
   shared homes, and never removed.
3. **Both hosts meeting the positive matrix (Open Question 3):** Met via shared `codex_route_auth` keyed on
   `store_key` and `credential_revision`, with zero credential transfer, zero new persistent identity data,
   zero API removals, and zero observable Claude changes.

---

## 6. Residual risks

| ID | Risk | Mitigation |
| --- | --- | --- |
| R1 | Downgrading to an older build sees coordination schema v2 as a future version and refuses coordinator reads (`codex-home-coordinator.ts:358-364`). | Fail-closed by design; subscription starts continue via the degraded subscription path (section 4.D). Note in release notes. |
| R2 | Standalone `cli-engine` has no key-entry CLI subcommand today. A headless CLI using a separate `PTAH_DB_PATH` (`store_key`) that has never activated refuses `codex-api` fail-closed; one sharing Electron's `ptah.sqlite` (`store_key`) runs the full positive matrix via `codex_route_auth`. | Matches AC-4.3, AC-4.8, AC-4.9, and AC-7.10 with zero secret transfer. |
| R3 | RK-4: OS keyring keying per `CODEX_HOME` (`cli_auth_credentials_store`) is unconfirmed in Codex docs. | Verify from Codex docs; fixture tests assert unchanged ambient account type and admission. |
| R4 | RK-5: API home has no copied `config.toml` or global `AGENTS.md` (D-P5). | Ptah's execution profile supplies sandbox, approvals, model, and budgets. |
| R5 | RK-6: Windows lacks `O_NOFOLLOW` parent pinning (`provider-account-route.ts:83`) and POSIX mode `0700`. | User profile ACL protects storage root; managed-path and no-adoption rules hold. |
| R6 | Parent death between `markChildSpawning()` and `recordChildPid()` during interactive ChatGPT sign-in leaves `spawn_state = 'spawning'` held until explicit operator `releaseHold({ confirm: true })`. | Intentional fail-closed safety (R1-F5) so an unrecorded interactive child never loses its lock. |
| R7 | Shared-home sign-out (`X`) entry point sits in Codex (API) Credentials block after separation (AR-9). | Covered by visual review and `HOST_ONLY` remote-access policy (N1, N6). |
