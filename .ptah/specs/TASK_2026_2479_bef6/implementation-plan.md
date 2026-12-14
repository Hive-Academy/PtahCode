# Implementation plan — Codex (API) runs from its own account home

Task: `TASK_2026_2479_bef6` · Phase: `architecture` · Role: software-architect
Inputs of record: `decisions.md` (D1 to D26, binding), `task-description.md` (revision 2, approved),
`comparison-claude-vs-codex-accounts.md`, `design-spec.md` (revision 2, approved) and
`design-spec-review.md`, `context.md`, `CLAUDE.md`.

All paths are relative to the worktree root. A line anchor `file:N` refers to the file at the
branch point of this worktree (`a4f6b7e7bd`).

## 0. Summary

The Codex account mechanism exists and is dormant. This plan supplies its callers. It adds no
second key store, no second lock manager and no new account model.

| Piece | Verdict | Where |
| --- | --- | --- |
| Managed per-account directory | reuse | `provider-account-route.ts:68-157` through `addCodexAccount` (`provider-account.service.ts:228-231`) |
| Per-home transition exclusion across processes | reuse | `CodexHomeCoordinator.reserve` / `releaseReservation` / `isCurrent` (`codex-home-coordinator.ts:84-119,139-146,213-227`) |
| Per-home in-process queue | adapt | `HostQueue` becomes one queue per home digest (`codex-home-auth.service.ts:72-87,107-109`) |
| Activation record and markers | adapt | `CodexActivationState` gains one write lock and one marker guard (`codex-activation-state.ts:43-105`) |
| Durable separation evidence | adapt | one new table in the existing Codex coordination database (`codex-home-coordinator.ts:35-63`) |
| Route admission | adapt | implement `CodexAccountAdmissionPort.admitCodexRoute` (`codex-account-admission.port.ts:40-47`) in the order of `admitClaudeRoute` (`provider-account.service.ts:123-177`) |
| Owner keys per execution home | reuse | `ownerForCodexApiHome(home)` / `codexApiSpendOwnerKey(home)` (`provider-owner.resolver.ts:505-515`) |
| Usage roots | reuse | `CodexHomeRegistry.distinctUsageRoots` (`codex-home-registry.ts:147-187`) already lists a registered `codex-api` profile |
| S1, S2, S3 | adapt (Claude-touching, cleared by D18) | `provider-account-rpc.handlers.ts:175`, `accounts-tab.component.ts:52`, `connection-kind.ts:49-78` |

Three explicit deviations from the Claude pattern are justified in section 4 and in `## Decisions`:
no run leases (AR-2), a provisioning generation (AR-4), and a durable separation record (AR-3).

---

## 1. Architecture summary — the home-selection path

### 1.1 One decision point

One new service, `CodexApiHomeService`, owns the separation phase and the home of the
`codex-api` connection. Every consumer asks it. No consumer resolves the ambient home for
`codex-api` on its own after this change.

Phase (computed by `CodexApiHomeService.phase()`):

| Phase | Condition | `codex-api` new start uses |
| --- | --- | --- |
| `unsupported` | The host registers no account database (AR-6) | the ambient home, as today (NFR-6) |
| `unavailable` | The separation record or the activation record cannot be read | nothing: refuse (NFR-5) |
| `not-separated` | `separatedAt` is null and the API home has no marker | the ambient home; admission decides legacy or neither |
| `separated` | `separatedAt` is set, or the API home has a marker (repair path, section 4.A) | the API home only; never the ambient home |

The `openai-codex` connection always uses the ambient home (D-P3, AC-4.2). Legacy and neither are
not separate phases. They are the result of `CodexHomeAuthService.admit(ambient, 'codex-api')`
(`codex-home-auth.service.ts:116-123`) while the phase is `not-separated`.

### 1.2 Numbered flow — account route to every Codex child

1. **Key command arrives.** `auth:setApiKey`, `auth:activateSavedCodexKey`,
   `auth:setCodexActiveAccountConsent`, `auth:deleteStoredKey` and the new
   `auth:signOutSharedCodexHome` enter `ApiKeyMethods.codexCommand`
   (`api-key-methods.ts:203-210,289-305,437-442`). Today it resolves the ambient home at
   `api-key-methods.ts:309`. After the change it reads `CodexApiHomeService.view()` and computes
   the target home from the FA-2 table. It refuses with `confirmation-required` when the target
   in the command does not match (section 3.4).
2. **Provisioning (first activation only).** When the target is `new-api-home`,
   `CodexApiHomeService.provision()` runs `CodexHomeCoordinator.provisionApiHome` in one
   `BEGIN IMMEDIATE` transaction (`codex-home-coordinator.ts:338-356`). Inside it,
   `ProviderAccountService.addCodexAccount('codex-api', CODEX_API_ACCOUNT_LABEL, requestId(g))`
   (`provider-account.service.ts:228-264`) creates the row and the `0700` leaf through
   `withManagedAccountDirectory` (`provider-account-route.ts:68-109`). Then
   `CodexHomeRegistry.resolve({ kind: 'named', provider: 'codex-api', profileId })`
   (`codex-home-registry.ts:63-79`) refuses an alias of the ambient home (AC-1.8). No slot and no
   marker change before this step completes (D-P12).
3. **Per-home exclusion.** `CodexHomeAuthService.transition(home, …)`
   (`codex-home-auth.service.ts:143-219`) now runs on the queue of that home only, and holds a
   coordinator reservation on the route fingerprint of that home (section 5).
4. **Login into the target home.** The existing closures pass the target home to
   `codexLogin.loginWithApiKey(home, key)` and `codexLogin.logout(home)`
   (`api-key-methods.ts:363-374`). Electron canonicalizes it at `codex-login-composition.ts:72`.
   The child receives `CODEX_HOME` of the target home.
5. **Commit.** The marker write of the target home stays the commit point
   (`codex-home-auth.service.ts:208,212`). When the target is the API home, the marker guard of
   `CodexActivationState` records separation in the same write lock (section 4.A).
6. **Chat start and resume.** `WorkspaceProviderProfileResolver` replaces `this.codexHome.path`
   (`workspace-provider-profile-resolver.ts:328`) with `CodexApiHomeService.selectHome()`. A resume
   keeps its stored `normalizedHome` and `providerId` (`:362-380`) and never moves (AC-4.5).
7. **Chat admission.** `createElectronCodexHomeAuth().guardChatRuntime`
   (`codex-runtime-composition.ts:853-870`) calls `admitCodexRoute` instead of
   `CodexHomeAuthService.admit` directly. `admitCodexRoute` returns `CodexAdmittedRoute.codexHome`
   (`codex-account-admission.port.ts:25-34`). The runtime spawns with that home.
8. **Electron CLI lanes.** `codex-lane-composition.ts` replaces the ambient `home()`
   (`:131-140`) and the account-type inference (`:151-169`) with `selectCodexLaneHome()`
   (AC-4.3). The model catalog (`:238-258`), the lane admission (`:326-333`), the credential check
   (`:402-407`) and the adapter port (`:423`) receive the selected lane home.
9. **Headless CLI lanes.** `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts`
   does the same at `:140-155` and `:165-193` (AC-4.9).
10. **Lane preflight.** `CodexAppServerLaneAdapter` calls the injected home port for detection
    (`codex-app-server-lane.adapter.ts:309`), the token check (`:333`) and the stopped-lane catalog
    (`:400-402`). The port now takes the lane connection and returns the lane home.
11. **Background runs.** `CodexBackgroundRunnerPorts.capturePaths` gains the connection
    (`codex-background-runner.ts:60-63`, called at `:175-176`). Electron resolves the home through
    `selectHome` instead of `electronCodexAccountHome()` (`codex-runtime-composition.ts:1122`).
12. **Usage and owners.** The admitted route carries `usageRef` from
    `CodexAccountRefService.refForHome(codexHome)`. The execution home goes to
    `ownerForCodexApiHome(home)` and `codexApiSpendOwnerKey(home)` from the route-based session
    owner (`provider-owner.resolver.ts:655`), the lane owner (`lane-owner.resolver.ts:146-148`) and
    discovery (`plan-limit-owner-discovery.service.ts:717-721`).
13. **Status.** `AuthStatusCache` reads the ambient snapshot as today (`auth-status-cache.ts:254-262`)
    and adds `codexApiHome: CodexApiHomeView`. The renderer gets no path (NFR-2).

---

## 2. Files to change or create

Project names come from each `project.json`. "AC" lists the acceptance criteria that the change
serves. Verdict: reuse (call an existing piece), adapt (change an existing piece), new (new file).

### 2.1 Shared contracts

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | `libs/shared/src/lib/types/rpc/rpc-auth.types.ts` | `@ptah-extension/shared` | Add `CodexHomeTarget`, `CodexApiHomeView`, the `M1`/`M2`/`X` confirmations, the `target` fields and `codexApiHome` on `AuthGetAuthStatusResponse` (`:313-314`). | AC-1.6, FA-2, AC-6.9, AC-7.1, AC-7.5, AC-7.8, NFR-2 | adapt |
| 2 | `libs/backend/auth-providers-tokens/src/lib/codex-account-admission.port.ts` | `@ptah-extension/auth-providers-tokens` | Replace the unused request and lease members with the admission contract of section 3.3. | FA-4, AC-4.1 | adapt |
| 3 | `libs/backend/auth-providers-tokens/src/lib/tokens.ts` and `src/index.ts` | `@ptah-extension/auth-providers-tokens` | Add the token `SDK_CODEX_API_HOME` and export the new types. | FA-4 | adapt |

### 2.2 Backend core (`auth-providers`)

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 4 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.ts` | `@ptah-extension/auth-providers` | Schema version 2 with table `codex_api_home`; add `readApiHome`, `provisionApiHome`, `markSeparated`, `setConsentWithdrawn`. | AC-1.5, AC-1.7, AC-1.10, AC-7.9, AC-7.10, RK-11, RK-12 | adapt |
| 5 | `libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.ts` | `@ptah-extension/auth-providers` | One async write lock per `IStateStorage`; a marker guard hook; `readDigest`. Record shape unchanged. | AC-2.4, RK-11, RK-14 | adapt |
| 6 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts` | `@ptah-extension/auth-providers` | One `HomeQueue` per home digest; optional `CodexHomeTransitionLock`; `forHost` wires the guard and the lock. | AC-3.3, AC-3.4, AC-3.5, RK-1 | adapt |
| 7 | `libs/backend/auth-providers/src/lib/providers/codex/codex-api-home.service.ts` | `@ptah-extension/auth-providers` | `CodexApiHomeService`: phase, view, provisioning, `selectHome`, marker guard, live-binding registry. | FA-1, FA-3, FA-4, FA-7, AC-2.8, AC-4.7, AC-4.10, AC-4.11 | new |
| 8 | `libs/backend/auth-providers/src/lib/providers/codex/codex-account-admission.service.ts` | `@ptah-extension/auth-providers` | `CodexAccountAdmissionService implements CodexAccountAdmissionPort`. | AC-2.6, AC-4.1, AC-4.6, AC-4.10, AC-5.1 | new |
| 9 | `libs/backend/auth-providers/src/lib/providers/codex/codex-lane-home.ts` | `@ptah-extension/auth-providers` | Pure `selectCodexLaneHome()` for both lane compositions (AC-4.3 rules). | AC-4.3, AC-4.5, AC-4.8 | new |
| 10 | `libs/backend/auth-providers/src/lib/providers/register-providers.ts` | `@ptah-extension/auth-providers` | Register `SDK_CODEX_API_HOME` and `CODEX_ACCOUNT_ADMISSION` with the host-support rule of AR-6 (`:103-161`). | AC-4.9, NFR-6 | adapt |
| 11 | `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts` | `@ptah-extension/auth-providers` | Chat start and resume take the home from `selectHome` (`:324-381`). | AC-4.4, AC-4.5, AC-4.10, AC-4.11 | adapt |
| 12 | `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts` | `@ptah-extension/auth-providers` | The route-based session owner passes the route home (`:655`). | AC-5.3, AC-5.8 | adapt |
| 13 | `libs/backend/auth-providers/src/index.ts` | `@ptah-extension/auth-providers` | Export the new service, the lane helper and the types. | — | adapt |

### 2.3 RPC handlers

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 14 | `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts` | `@ptah-extension/rpc-handlers` | Target home per command, provisioning, migration letters, the shared-home sign-out. Replaces `:309`. | FA-1, FA-2, FA-7, AC-6.13, NFR-1, NFR-2 | adapt |
| 15 | `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts` | `@ptah-extension/rpc-handlers` | `target` fields and the `M1`/`M2`/`X` letters (`:50-75`); the schema of `auth:signOutSharedCodexHome`. | FA-2, AC-7.8 | adapt |
| 16 | `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts` | `@ptah-extension/rpc-handlers` | Pending counter per target home (`:91-105,241-262`); `readCodexApiHome()`. | AC-3.3, AC-3.7, AC-6.9 | adapt |
| 17 | `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts` | `@ptah-extension/rpc-handlers` | Pass `CodexApiHomeService` to `AuthStatusCache` (`:207`) and `ApiKeyMethods` (`:254`); register the new method. | FA-2 | adapt |
| 18 | `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts` | `@ptah-extension/rpc-handlers` | The ChatGPT sign-in counts as a shared-home transition (`:60-88`). Target stays ambient. | AC-2.3, AC-3.3 | adapt |
| 19 | `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts` | `@ptah-extension/rpc-handlers` | List `auth:signOutSharedCodexHome` beside the other Codex key methods. UNCONFIRMED whether the manifest lists `auth:*` methods; the implementer checks it and skips this row when it does not. | AC-7.8 | adapt |
| 20 | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts` | `@ptah-extension/rpc-handlers` | **S1, Claude-touching.** `provider:listAccounts` also serves `codex-api`. Every other guard stays `claude` only. | AC-8.1, AC-8.2 | adapt |

### 2.4 Lane runtime, headless host and Electron composition

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 21 | `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts` | `@ptah-extension/cli-agent-runtime` | `capturePaths(cwd, providerId, signal)` (`:60-63,175-176`). | AC-4.1 | adapt |
| 22 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts` | `@ptah-extension/cli-agent-runtime` | The home port takes the lane connection (`:309,333,361,400-402`). | AC-4.1 | adapt |
| 23 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.ts` | `@ptah-extension/cli-agent-runtime` | `laneNativeConnection` accepts a `CodexConnectionId` for `cli: 'codex'` (`:27-50`). | AC-4.3, RK-3 | adapt |
| 24 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts` | `@ptah-extension/cli-agent-runtime` | Pass the lane execution home to `ownerForCodexApiHome` (`:146-148`). | AC-5.3 | adapt |
| 25 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts` | `@ptah-extension/cli-agent-runtime` | `codexApiEntry` passes the API home when the phase is `separated` (`:717-721`). | AC-5.3, AC-5.6, AC-5.7 | adapt |
| 26 | `apps/ptah-electron/src/di/codex-lane-composition.ts` | `ptah-electron` | Lane home and connection through `selectCodexLaneHome` (`:131-183,238-258,326-333,402-407,423`). | AC-4.1, AC-4.3, AC-4.5, AC-4.8 | adapt |
| 27 | `apps/ptah-electron/src/di/codex-runtime-composition.ts` | `ptah-electron` | Chat guard through `admitCodexRoute` (`:853-870`); background `capturePaths` (`:1120-1139`); owner port keeps the execution home (`:918-931`). | AC-4.1, AC-4.2, AC-4.10, AC-5.1 | adapt |
| 28 | `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts` | `@ptah-extension/cli-engine` | Same lane rules as row 26 (`:140-201`). | AC-4.9, AC-4.3 | adapt |

`apps/ptah-electron/src/di/codex-usage-roots.ts` needs no change. The registered `codex-api`
profile enters `distinctUsageRoots` through the store (`codex-home-registry.ts:172-185`), so
discovery does not depend on the in-memory launched-home set (RK-9, AC-5.2).

### 2.5 Renderer

| # | Path | Nx project | Change | AC | Verdict |
| --- | --- | --- | --- | --- | --- |
| 29 | `libs/frontend/core/src/lib/services/auth-state.service.ts` | `@ptah-extension/core` | Signal `codexApiHome` beside `codexHome` (`:184-185`). | AC-6.5, AC-6.9, AC-6.13 | adapt |
| 30 | `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts` | `@ptah-extension/chat` | Target-home selection (design §8.0), branches M1, M2, X, copy keyed on the target. | AC-1.6, AC-6.1 to AC-6.4, AC-6.7, AC-6.8, AC-7.1, AC-7.5, AC-7.8 | adapt |
| 31 | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts` | `@ptah-extension/chat` | Migration callout, D23 warning, recovery rows, field guidance, consumers by home binding (`:174-194`), shared-home sign-out entry (AR-9). | AC-6.3, AC-6.13, AC-7.1, AC-7.5, AC-7.7, AC-7.12 | adapt |
| 32 | `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts` | `@ptah-extension/chat` | The Codex (API) card reads `codexApiHome`. | AC-3.1, AC-6.5, AC-6.9 | adapt |
| 33 | `libs/frontend/chat/src/lib/settings/providers/accounts/codex-account-presentation.ts` | `@ptah-extension/chat` | Pure word, dot and hint model for states A to I and the default row. | AC-6.6, AC-6.9, AC-3.9, NFR-2 | new |
| 34 | `libs/frontend/chat/src/lib/settings/providers/accounts/codex-default-account-row.component.ts` | `@ptah-extension/chat` | S4 of the design: the default Codex account row. | AC-6.6, AC-8.7 | new |
| 35 | `libs/frontend/chat/src/lib/settings/providers/accounts/codex-api-account-row.component.ts` | `@ptah-extension/chat` | The Codex (API) entry. Only control: `Open credentials`, or `Check` / `Try again` by state. | AC-6.6, AC-3.8, AC-3.9 | new |
| 36 | `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.ts` | `@ptah-extension/chat` | **S2, Claude-touching.** `provider = input<'claude' \| 'codex-api'>('claude')`; reads keyed on it; writes keep the `claude` constant; Codex branch renders rows 34 and 35; `openCredentials` output. | AC-8.3, AC-6.6, AC-6.12 | adapt |
| 37 | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts` | `@ptah-extension/chat` | **S3, Claude-touching.** A rule keyed on the id `codex-api` adds `ACCOUNTS` after `OVERVIEW`. `TABS_BY_KIND` and `connectionKind` stay unchanged (`:49-78`). | AC-8.4, AC-8.5 | adapt |
| 38 | `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts` | `@ptah-extension/chat` | Tab source from the id rule (`:241-247`); explicit provider binding and `(openCredentials)` at `:103`. | AC-8.4, AC-6.6 | adapt |

Files that the diff must not touch (AC-8.7, design §1): `accounts/ambient-account-row.component.ts`,
`accounts/account-presentation.ts`, `accounts/account-detail-view.component.ts`. No existing Claude
spec file changes (AC-8.6).

Count: 38 rows. 32 existing files change and 6 files are new (rows 7, 8, 9, 33, 34, 35). Row 19 is
conditional. Section 7 adds the new spec files.

---

## 3. Contracts

TypeScript is strict. No `any`. Every type below is new or changed.

### 3.1 Shared types — `rpc-auth.types.ts`

```ts
/** The home that a Codex command changes. Only the host resolves the path. */
export type CodexHomeTarget = 'shared-home' | 'api-home' | 'new-api-home';

/** Activation letters. M1 and M2 exist only in the legacy state. */
export type CodexActivationConfirmation = 'A' | 'F' | 'H' | 'M1' | 'M2';

export type CodexSeparationPhase = 'unsupported' | 'unavailable' | 'not-separated' | 'separated';

/** Safe projection for the renderer. No path, digest, fingerprint or profile ID. */
export interface CodexApiHomeView {
  readonly phase: CodexSeparationPhase;
  /** Absent for 'unsupported' and 'unavailable'. */
  readonly apiHome?:
    | { readonly kind: 'not-provisioned' }
    | { readonly kind: 'provisioned'; readonly snapshot: CodexHomeSnapshot };
  /** True after a consent on the API home was withdrawn or lost (design state E3). */
  readonly consentWithdrawn: boolean;
  /** Live `codex-api` runs bound to the shared home (verified legacy resumes, AC-4.10). */
  readonly sharedHomeApiRuns: number;
  /** Live `codex-api` runs bound to the API home. */
  readonly apiHomeApiRuns: number;
}

export interface AuthActivateSavedCodexKeyParams {
  readonly target: CodexHomeTarget;
  readonly expectedRevision: number;
  /** Required for M1 and M2: the revision of the shared home that the migration prompt read. */
  readonly expectedSharedRevision?: number;
  readonly confirmation: CodexActivationConfirmation;
}

export type AuthSetCodexActiveAccountConsentParams = {
  readonly target: Exclude<CodexHomeTarget, 'new-api-home'>;
  readonly expectedRevision: number;
} & (
  | { readonly use: true; readonly confirmation: 'E' }
  | { readonly use: false; readonly confirmation?: never }
);

/** The separate shared-home sign-out of AC-7.8. Valid only in the separated phase. */
export interface AuthSignOutSharedCodexHomeParams {
  readonly target: 'shared-home';
  readonly expectedRevision: number;
  readonly confirmation: 'X';
}

export interface AuthGetAuthStatusResponse {
  readonly codexHome?: CodexHomeSnapshot;          // unchanged: the shared home
  readonly codexApiHome?: CodexApiHomeView;        // new
  // … existing fields unchanged
}
```

`CodexCommandResult` (`rpc-auth.types.ts:138-156`) keeps its fields. Its `codexHome` now holds the
snapshot of the **target** home, read after the attempt. It gains one optional field:

```ts
export interface CodexCommandResult {
  // … existing fields unchanged
  readonly target?: CodexHomeTarget;
  /** Which step stopped a first activation or a migration. */
  readonly failedStep?: 'provisioning' | 'activation';
}
```

The save and delete schemas (`auth-rpc.schema.ts:63-75` and the delete schema) gain
`target: z.enum(['shared-home', 'api-home', 'new-api-home'])`. `new-api-home` is valid only for
`store-and-activate` and `activate`. `expectedRevision` of a `new-api-home` command is the
revision of the shared home, because the prompt read the shared snapshot and the slot (design §8.0).

### 3.2 Durable records

**Activation record** (`IStateStorage` key `codex.connectionActivation.v1`, host-local file). The
shape stays `{ slotGeneration: number; homes: Record<digest, Marker> }`
(`codex-activation-state.ts:5-13`). No field is added, so `valid()` (`:19-31`) and the existing
spec `codex-activation-state.spec.ts:20` stay unchanged.

**API home record** (new table in `~/.ptah/state/codex-home-coordination.sqlite`, the file of
`register-providers.ts:131-139`; both hosts share it):

```sql
-- SCHEMA_VERSION 2. Applied when user_version < 2, in the same BEGIN IMMEDIATE as v1.
CREATE TABLE IF NOT EXISTS codex_api_home (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation BETWEEN 0 AND 15),
  profile_id TEXT,
  home_digest TEXT CHECK (home_digest IS NULL OR length(home_digest) = 64),
  route_fingerprint TEXT,
  separated_at INTEGER,
  consent_withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (consent_withdrawn IN (0, 1)),
  updated_at INTEGER NOT NULL
);
```

```ts
export interface CodexApiHomeRecord {
  readonly generation: number;
  readonly profileId: string | null;
  /** codexHomeDigest(API home). Never a path. */
  readonly homeDigest: string | null;
  readonly routeFingerprint: string | null;
  /** One-way. No statement sets it back to NULL. */
  readonly separatedAt: number | null;
  readonly consentWithdrawn: boolean;
}

export type CodexApiProvisionAttempt =
  | { readonly kind: 'created'; readonly profileId: string; readonly homeDigest: string;
      readonly routeFingerprint: string }
  | { readonly kind: 'orphan' }
  | { readonly kind: 'refused'; readonly code: ProviderAccountResultCode };

// New CodexHomeCoordinator members. All throw ProviderAccountStoreError('unavailable-storage')
// on a database failure, as read()/write() do today (codex-home-coordinator.ts:330-345).
readApiHome(): CodexApiHomeRecord;
/** Runs attempt(generation) synchronously inside one BEGIN IMMEDIATE transaction. */
provisionApiHome(attempt: (generation: number) => CodexApiProvisionAttempt): CodexApiHomeRecord;
/** UPDATE … SET separated_at = COALESCE(separated_at, ?) WHERE home_digest = ?. Idempotent. */
markSeparated(homeDigest: string): void;
setConsentWithdrawn(homeDigest: string, withdrawn: boolean): void;
```

No column stores a path or a label (NFR-2, NFR-3). The table holds one row.

### 3.3 Admission port — `codex-account-admission.port.ts`

The declared port has no implementation and no caller (search found only the declaration at
`:41` and the re-export in `auth-providers-tokens/src/index.ts:46-51`). It changes as follows.

```ts
export type CodexHomeRef =
  | { readonly kind: 'ambient' }
  | { readonly kind: 'named'; readonly provider: CodexAccountProvider; readonly profileId: string };

export type CodexRunConsumer =
  'chat' | 'lane' | 'lane-catalog' | 'lane-preflight' | 'background' | 'probe';

export interface CodexAccountAdmissionRequest {
  readonly connection: CodexConnectionId;
  readonly consumer: CodexRunConsumer;
  readonly runId: string;
  /** Present only for a resume. A fresh start never carries a stored binding (AC-4.11). */
  readonly storedBinding?: { readonly normalizedHome: string; readonly providerId: CodexConnectionId };
}

export interface CodexAdmittedRoute {
  /** Canonical path for backend launch only. Never logged, never serialized (NFR-2). */
  readonly codexHome: string;
  readonly homeRef: CodexHomeRef;
  readonly routeFingerprint: string;
  readonly profileId: string | null;
  readonly label: string;
  readonly credentialRevision: number;
  readonly usageRef: string;
  /** Handle for the in-memory live-binding registry. Not a coordinator lease (AR-2). */
  readonly admissionId: string;
  readonly origin: 'new-start' | 'bound-resume' | 'verified-legacy-resume';
}

export type CodexAccountAdmissionOutcome =
  | { readonly ok: true; readonly route: CodexAdmittedRoute }
  | { readonly ok: false; readonly code: CodexAdmissionRefusal };

export type CodexAdmissionRefusal =
  | 'not-admitted' | 'route-changed' | 'unavailable-storage' | 'conflict' | 'busy' | 'stale-revision';

export interface CodexAccountAdmissionPort {
  admitCodexRoute(request: CodexAccountAdmissionRequest): Promise<CodexAccountAdmissionOutcome>;
  /** Re-checks the revision right before spawn. False refuses the spawn. */
  isRouteCurrent(route: CodexAdmittedRoute): boolean;
  /** Removes the run from the live-binding registry. Idempotent. */
  releaseCodexRoute(admissionId: string): void;
}
```

Removed members: `scope`, `selection`, `workspaceRoot`, `expectedAdmission`, `recordRunEvidence`,
`previewCodexRoute`, `recordLeaseChild`, `leaseId` and `CodexRunEvidence`. Nothing uses them, and
the approved design has no Codex picker (design §6.3). This follows the rule "replace, do not
accumulate".

Order inside `admitCodexRoute`, mirroring `admitClaudeRoute` (`provider-account.service.ts:123-177`):

1. Refuse when the service is disposed.
2. `selectHome(request)` gives a `CodexHomeRef` and an origin (section 3.4).
3. `CodexHomeRegistry.resolve(ref)` revalidates the route (`codex-home-registry.ts:63-79,255-269`).
   A changed leaf refuses with `route-changed` (AC-2.6, AC-4.6).
4. `CodexHomeTransitionLock.isFree(home)` and the per-home queue state must allow a start (AC-3.4).
5. `CodexHomeAuthService.admit(home, connection)` is the Codex "certify" step
   (`codex-home-auth.service.ts:116-123`). The comparison names this mapping (row 1).
6. `CodexAccountRefService.refForHome(home)` gives `usageRef` of the execution home (AC-5.1).
7. Register the run in the live-binding registry. Return the frozen route.

The refusal log has a fixed stage word and the code only, as `admissionRefusal` does
(`provider-account.service.ts:217-222`). No path, digest or label is logged.

### 3.4 `CodexApiHomeService`

```ts
export interface CodexApiHomeSelection {
  readonly home: CodexHomeRef;
  readonly origin: CodexAdmittedRoute['origin'];
}

export interface CodexHomeSelectionRequest {
  readonly connection: CodexConnectionId;
  readonly storedBinding?: CodexAccountAdmissionRequest['storedBinding'];
}

export class CodexApiHomeService implements CodexApiHomeMarkerGuard {
  phase(): CodexSeparationPhase;
  /** For the renderer. Reads both snapshots through CodexHomeAuthService. */
  view(): Promise<CodexApiHomeView>;
  /** Throws ProviderAccountStoreError with a safe summary. Never returns a path. */
  selectHome(request: CodexHomeSelectionRequest): Promise<CodexApiHomeSelection>;
  /** Canonical path of a ref, for backend launch only. */
  resolvePath(ref: CodexHomeRef): string;
  /** The FA-2 target for a command in the current phase. */
  targetFor(action: CodexCommandAction): CodexHomeTarget;
  provision(): CodexApiHomeRecord;
  // CodexApiHomeMarkerGuard (section 4.A)
  apiHomeDigest(): string | undefined;
  beforeApiMarkerRemoved(removed: CodexMarker): void;
  afterApiMarkerSet(owner: 'ptah' | 'external'): void;
  // live-binding registry (design §9, "Affected now")
  registerLiveRun(admissionId: string, home: CodexHomeRef, connection: CodexConnectionId): void;
  releaseLiveRun(admissionId: string): void;
}

export type CodexCommandAction =
  'save-and-activate' | 'save-only' | 'activate' | 'delete' | 'consent' | 'stop' | 'chatgpt-login' | 'shared-sign-out';
```

`selectHome` rules (the single source of truth for every consumer):

| Request | Phase `unsupported` | `not-separated` | `separated` | `unavailable` |
| --- | --- | --- | --- | --- |
| `openai-codex`, any | ambient | ambient | ambient | ambient |
| `codex-api`, fresh start | ambient | ambient | API home; refuse when it cannot resolve (AC-4.7) | refuse |
| `codex-api`, resume bound to the API home | refuse | API home | API home | refuse |
| `codex-api`, resume bound to the ambient home | ambient | ambient | ambient as `verified-legacy-resume`, only when `admit(ambient, 'codex-api')` passes now (AC-4.10); else refuse (AC-4.11) | refuse |
| `codex-api`, resume bound to another home | refuse | refuse | refuse | refuse |

`targetFor` encodes the FA-2 table (`task-description.md:224-230`): before separation, delete,
consent and stop target `shared-home`; activate and save-and-activate target `new-api-home` or
`api-home`. After separation, every key command targets `api-home`. `chatgpt-login` and
`shared-sign-out` always target `shared-home`.

### 3.5 Per-home exclusion — `codex-home-auth.service.ts`

```ts
/** Cross-process exclusion. Implemented over CodexHomeCoordinator. */
export interface CodexHomeTransitionLock {
  /** Throws ProviderAccountStoreError('busy' | 'unavailable-storage'). Returns the release. */
  reserve(canonicalHome: string, kind: 'api-key' | 'sign-in' | 'sign-out'): () => void;
  /** False while another holder reserves the home. Throws on a database failure. */
  isFree(canonicalHome: string): boolean;
}

class HomeQueue {           // was HostQueue, codex-home-auth.service.ts:72-85; fields unchanged
  private tail: Promise<void>;
  pending: number; chatgptHome?: string; revision: number;
  accountEvidence: string; slotEvidence: string;
  run<T>(work: () => Promise<T>): Promise<T>;
}

// was: const queues = new WeakMap<IStateStorage, HostQueue>();  (:87)
const queues = new WeakMap<IStateStorage, Map<string /* codexHomeDigest */, HomeQueue>>();

export class CodexHomeAuthService implements CodexHomeAuthReader {
  constructor(
    accountProbe: () => Probe,
    storage?: IStateStorage,
    keys?: () => Pick<NativeApiKeyAccess, 'status' | 'revision'>,
    guard?: CodexApiHomeMarkerGuard,          // new, optional
    lock?: CodexHomeTransitionLock,           // new, optional
  );
  // snapshot, admit, transition, forHome keep their signatures.
}
```

Lock failure policy (keeps today's subscription behavior, AC-4.2, NFR-6):

| Home | `reserve` or `isFree` throws `unavailable-storage` |
| --- | --- |
| shared home | proceed with the in-process queue only, as today |
| API home | refuse the transition or the start (NFR-5) |

### 3.6 Marker guard and write lock — `codex-activation-state.ts`

```ts
export type CodexMarker =
  | { readonly ptahActivated: true; readonly activeAccountConfirmed: false }
  | { readonly ptahActivated: false; readonly activeAccountConfirmed: true };

export interface CodexApiHomeMarkerGuard {
  /** Digest of the provisioned API home. Undefined when none exists. Throws when unreadable. */
  apiHomeDigest(): string | undefined;
  /** Runs inside the write lock, BEFORE a persist that removes the API-home marker. Throws to abort. */
  beforeApiMarkerRemoved(removed: CodexMarker): void;
  /** Runs inside the write lock, AFTER a persist that sets the API-home marker. Must not throw. */
  afterApiMarkerSet(owner: 'ptah' | 'external'): void;
}

export class CodexActivationState {
  constructor(storage?: IStateStorage, guard?: CodexApiHomeMarkerGuard);
  read(home: string): { slotGeneration: number; ptahActivated: boolean; activeAccountConfirmed: boolean } | undefined;
  /** Raw marker by digest, without a probe. For the separation repair only. */
  readDigest(digest: string): CodexMarker | null | undefined;
  set(home: string, owner: 'ptah' | 'external' | undefined, force?: boolean): Promise<boolean>;
  invalidateSlot(): Promise<boolean>;
}

// One lock per storage object, so two service instances share it (D21 item 1).
const writeLocks = new WeakMap<IStateStorage, AsyncLock>();
```

`set` and `invalidateSlot` each run load → modify → guard → persist → verify inside
`writeLocks.get(storage)`. `AsyncLock` is a promise chain of the same form as `HostQueue.run`
(`codex-home-auth.service.ts:80-84`). It is private to the file. No dependency is added.

### 3.7 Lane home helper — `codex-lane-home.ts`

```ts
export interface CodexLaneHomeDeps {
  readonly apiHome: Pick<CodexApiHomeService, 'phase' | 'selectHome' | 'resolvePath'>;
  readonly ambientPath: () => Promise<string>;   // today's home(), kept for the not-separated phase
  readonly probeKind: (home: string) => Promise<'chatgpt' | 'apiKey' | 'other' | 'unreadable'>;
  readonly admit: (home: string, connection: CodexConnectionId) => Promise<boolean>;
}

export interface CodexLaneHomeRequest {
  /** From SpawnAgentRequest.nativeConnectionId (row 23). Undefined means no choice. */
  readonly connection?: CodexConnectionId;
  readonly stored?: { readonly normalizedHome: string; readonly providerId: CodexConnectionId };
}

export function selectCodexLaneHome(
  deps: CodexLaneHomeDeps, request: CodexLaneHomeRequest,
): Promise<{ readonly home: string; readonly connection: CodexConnectionId }>;
```

Rules (AC-4.3, AC-4.5): a resume keeps `stored` and goes through `selectHome`. A choice of
connection uses `selectHome`. No choice and phase not `separated`: today's inference on the
ambient home (`codex-lane-composition.ts:151-169`). No choice and phase `separated`: ambient
`chatgpt` → `openai-codex` in the ambient home; else `admit(API home, 'codex-api')` →
`codex-api` in the API home; else throw the existing fixed error `Codex lane account unavailable.`
An `unreadable` ambient probe throws the same error. A failed probe never moves the lane to the
API connection.

---

## 4. Gate 2 blockers

### A. RK-11 — one-way separation survives an unknown probe

**The defect.** `reconcile` clears the marker of a home whenever its probe does not report
`apiKey`, including `unknown` (`codex-home-auth.service.ts:253-261`, the write at `:259`). The
activation record holds only the slot generation and the live markers (`codex-activation-state.ts:10-13`).
With markers alone, one failed probe of the API home erases the only evidence of separation, and
the ambient marker that D10 keeps would admit `codex-api` in the ambient home again.

**The store.** Table `codex_api_home` in the existing Codex coordination database
`~/.ptah/state/codex-home-coordination.sqlite` (`register-providers.ts:131-139`). Reasons:

1. It is shared by both hosts. The headless host uses the same file, because the path is fixed
   at `register-providers.ts:134`. The host-local `global-state.json` is not shared: Electron uses
   its `userData` (`libs/backend/platform-electron/src/registration.ts:146-155`), the headless host
   uses `~/.ptah` (`libs/backend/platform-cli/src/registration.ts:103-105`,
   `libs/backend/cli-engine/src/lib/container.ts:469-470`).
2. It is Codex-only. Claude's store and SQL do not change (comparison Part 3, "Stays per provider").
3. Its writes already run in `BEGIN IMMEDIATE` with WAL and a schema version
   (`codex-home-coordinator.ts:338-392`).

**The record.** `CodexApiHomeRecord` of section 3.2. Field `separated_at` is one-way: the only
statement that writes it is `COALESCE(separated_at, ?)`.

**The code change that makes an `unknown` probe never clear separation.**

1. `reconcile` keeps its marker cleanup at `:256-261`. The existing spec
   `codex-home-auth.service.spec.ts:193` ("… then clears ownership even on unknown") stays
   unchanged. AC-7.10 accepts the marker loss.
2. Separation is no longer derived from the live marker alone. `CodexApiHomeService.phase()` reads
   `separated_at` first.
3. `CodexActivationState.set` and `invalidateSlot` call the guard inside the write lock. When the
   new record no longer holds `homes[apiHomeDigest]` but the old record did, the guard runs
   `beforeApiMarkerRemoved` **before** `storage.update` (`codex-activation-state.ts:96`). The guard
   calls `markSeparated(apiHomeDigest)`. When the removed marker is `activeAccountConfirmed`, it
   also sets `consent_withdrawn = 1` (design state E3). When the guard throws, the mutation returns
   `false` and the marker stays.
4. After a persist that sets `homes[apiHomeDigest]`, `afterApiMarkerSet` calls `markSeparated` and
   clears `consent_withdrawn`. A failure here is logged with a fixed message and does not fail the
   transition, because step 5 repairs it.
5. `phase()` repair: when `separated_at` is null and `readDigest(home_digest)` returns a marker,
   the phase is `separated`, and the service calls `markSeparated` (best effort).

**Invariant S.** For the API home digest `D`, the activation record never loses `homes[D]` unless
`separated_at` is durable. Proof: the only writers of the record are the eight calls at
`codex-home-auth.service.ts:162,164,167,172,178,208,212,259`. Each goes through `set` or
`invalidateSlot`. Both run the guard inside the same lock before `persist`. A search found no
other writer of `codex.connectionActivation.v1` (blocker C).

**(a) Crash consistency.** Write order of an activation in the API home:

| Step | Durable write | Store |
| --- | --- | --- |
| P1 | profile row and `0700` leaf | `ptah.db` and the filesystem |
| P2 | `profile_id`, `home_digest`, `route_fingerprint` | `codex_api_home` (same transaction as the generation read) |
| T1 | `homes[D]` cleared (force) — a no-op for a new home | activation record |
| T2 | login writes the credential into the API home | Codex child, `CODEX_HOME` = API home |
| C1 | `homes[D] = ptah` (commit point, `codex-home-auth.service.ts:208` or `:212`) | activation record |
| C2 | `separated_at` | `codex_api_home` |

| Crash after | State after restart | Correct by |
| --- | --- | --- |
| nothing, or P1 only | no row in `codex_api_home` with a profile: the leaf is an orphan; phase `not-separated` | AC-7.9 legacy; blocker B removes the orphan block |
| P2, T1 or T2 | phase `not-separated`; no API marker; ambient marker untouched | AC-7.7, AC-7.9 legacy; retry reuses the row |
| C1 | `separated_at` null, `homes[D]` present → `phase()` returns `separated` and repairs C2 | AC-7.9 "after that write … separated" |
| C2 | phase `separated` | — |

`ElectronStateStorage` commits each update with a temporary file and `renameSync`
(`electron-state-storage.ts:421-428`), so C1 is atomic. SQLite commits P2 and C2 in WAL
transactions (`codex-home-coordinator.ts:347-356,374`).

**(b) An unknown probe, then a restart, while the ambient home stays admitted.**

Fixture: separated by an M1 migration. The ambient home holds the Ptah key with `ptahActivated`.
The API home holds `ptahActivated`. `separated_at` is set.

1. The probe of the API home returns `unknown`. `reconcile` calls `state.set(api, undefined)`
   (`:259`). The guard sees the removal of `homes[D]`. `separated_at` is already set, so
   `markSeparated` is a no-op. The marker is removed.
2. Restart.
3. A fresh `codex-api` chat start calls `selectHome`. `phase()` reads `separated_at` → `separated`.
   The home is the API home.
4. `admit(API home, 'codex-api')` returns `false`, because the marker is gone
   (`codex-home-auth.service.ts:121-122`). The start is refused with the fixed message
   (`codex-runtime-composition.ts:864-866`).
5. `admit(ambient, 'codex-api')` would return `true`. No code path asks it for a fresh start,
   because `selectHome` returns the ambient home for `codex-api` only for a stored ambient binding.
6. The card shows design state I (key saved, not active) or E3. It offers activation into the API
   home only (AC-7.10).

Variant with the crash window: the same probe happens after a crash between C1 and C2. Step 1
runs the guard with `separated_at` null, so the guard writes `separated_at` before the removal. If
that write fails, the removal aborts and the marker stays, so `phase()` still returns `separated`
through the repair rule. Either way, step 3 holds.

**Unreadable evidence.** `readApiHome()` throws, or the activation record is unreadable
(`codex-activation-state.ts:80-91`) while `separated_at` is unknown → phase `unavailable` → every
fresh `codex-api` start is refused in both homes. No path falls back to the ambient home (NFR-5).

### B. RK-12 — a fixed request ID cannot recover from a leftover leaf

**The defects.** (1) A replay with a stored label that differs refuses with `conflict`
(`provider-account.service.ts:250-255`). (2) A crash between `mkdirSync` (`provider-account-route.ts:117`)
and the row insert leaves a leaf with no row. Every retry derives the same profile ID
(`provider-account.service.ts:62-66,246`), meets `EEXIST`, and refuses with `conflict`
(`provider-account-route.ts:117-121`). AC-1.10 forbids removal of a leaf that is not the
attempt's own, so the replay alone cannot recover.

**Resolution — a provisioning generation (AR-4).**

1. `CodexApiHomeService.provision()` first calls `ProviderAccountService.list('codex-api')`
   (`provider-account.service.ts:271-274`). When exactly one live row exists, it returns that row.
   It never calls `addCodexAccount` again for that account. This removes the rename case: the
   lookup is by provider, not by label. More than one live row → `conflict` (D-P2).
2. Else it calls `CodexHomeCoordinator.provisionApiHome(attempt)`. The coordinator opens one
   `BEGIN IMMEDIATE` transaction. This is the cross-process lock: a second process waits on
   `busy_timeout = 5000` (`codex-home-coordinator.ts:372`).
3. Inside the transaction, the coordinator reads `generation` g and calls `attempt(g)`
   synchronously. `addNamedAccount` is synchronous (`provider-account.service.ts:239-264`).
4. `attempt(g)` calls `addCodexAccount('codex-api', CODEX_API_ACCOUNT_LABEL, requestIdFor(g))`.
   `requestIdFor(g)` is a constant per generation in the opaque-ID format that
   `isProviderAccountOpaqueId` accepts. The label is the constant `Codex (API)`.
5. Success → `created`. The coordinator writes `profile_id`, `home_digest` and
   `route_fingerprint` and commits.
6. `ProviderAccountStoreError('conflict')` → the attempt checks two facts. No row exists for
   `profileIdForRequest(requestIdFor(g))`, and `lstatSync` finds an entry at the managed leaf
   `<dirname(dbPath)>/provider-accounts/codex-api/<profileId>`. Both true → `orphan`. The
   coordinator sets `generation = g + 1`, commits, and the command reports a provisioning failure
   with the safe summary (AC-1.7). The leaf stays. It is never adopted and never removed.
7. Any other conflict → `refused`. The transaction rolls back. Generation does not change.
8. The next activation uses generation g + 1, a new profile ID and a new leaf. This is the
   concrete escape from a repeated `EEXIST`.
9. Generation 15 is the limit (the `CHECK` of section 3.2). At the limit, provisioning refuses
   with `conflict`, and the log carries the fixed word `provisioning-exhausted` only.

Why the orphan check is safe: inside the `BEGIN IMMEDIATE` transaction no other Ptah process can
provision. A leaf without a row is therefore not an in-flight attempt of another process. A crash
inside the transaction rolls back the generation, and the next attempt finds the same orphan.

Idempotency stays. A replay after a restart finds the row through step 1. Two simultaneous
attempts serialize on the transaction. The second one finds the row in step 1 when it retries
(AC-1.5). At most one `codex-api` account exists (AC-7.12).

Rename: the approved design offers no rename for Codex. The Codex (API) row has no `Manage`
control (design D-D5), and `provider:renameAccount` keeps refusing `codex-api` (row 20). Step 1
makes provisioning independent of the stored label anyway.

Deviation from "one fixed request ID": the request ID is fixed per generation, and the generation
advances only after a proven orphan. Evidence that one ID cannot work: `provider-account-route.ts:117-121`
plus AC-1.10.

### C. RK-14 — concurrent writers of the single activation record

**The defect.** All markers live in one record (`codex-activation-state.ts:42-43`). `set`
(`:57-71`) and `invalidateSlot` (`:73-78`) each load, modify and persist the whole record. Today the
one `HostQueue` per storage serializes them by accident. Per-home queues remove that accident.

**Every writer, by file and line.** All are in `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`:

| Line | Call | Context |
| --- | --- | --- |
| `:162` | `state.set(path, 'external')` | consent confirm |
| `:164` | `state.set(path, undefined)` | consent stop |
| `:167` | `state.invalidateSlot()` | key save or delete (slot rule) |
| `:172` | `state.set(path, undefined, true)` | activate or logout pre-clear |
| `:178` | `state.set(path, undefined)` | ChatGPT sign-in success |
| `:208` | `state.set(path, 'ptah')` | combined save commit |
| `:212` | `state.set(path, 'ptah')` | activate commit |
| `:259` | `state.set(path, undefined)` | reconcile cleanup |

A repository search for `CodexActivationState`, `invalidateSlot` and `codex.connectionActivation`
outside specs found no other writer (only the class, its import at `:10` and its construction at `:107`).

**Resolution.** `CodexActivationState` takes one `AsyncLock` per `IStateStorage` object from a
module `WeakMap`. `set` and `invalidateSlot` hold it for the whole load → modify → guard → persist
→ verify sequence (`:57-105`). The guard of blocker A runs inside the same lock. Long transitions
(the login child) run outside this lock, in the per-home queue, so transitions on different homes
stay independent (AC-3.3). The lock covers only the microseconds of the record update and the one
synchronous SQLite statement of the guard.

Scope: Electron registers one `ElectronStateStorage` with `useValue`
(`libs/backend/platform-electron/src/registration.ts:146-155`) in one root container
(`apps/ptah-electron/src/di/container.ts:34-39`) of one main process (`app.requestSingleInstanceLock()`,
`apps/ptah-electron/src/main.ts:83`). One lock therefore covers every window. The headless host has
its own file, so no cross-process writer of one record exists.

### D. The three D21 items

| Item | Answer | Evidence | Consequence |
| --- | --- | --- | --- |
| D21-1: Do Electron windows share one `IStateStorage`? | **Yes. One instance per main process.** | `registration.ts:146-155` registers `STATE_STORAGE` with `useValue: new ElectronStateStorage(…, 'global-state.json', …)`. `container.ts:34-39` builds one static root. `main.ts:83` takes the single-instance lock. Windows create no container (`windows/main-window.ts:48`, `windows/create-child-window.ts:8`, reported by the search lane). `CodexHomeAuthService.forHost` resolves that storage (`codex-home-auth.service.ts:93-99`); the service is cached by `instanceCachingFactory` (`register-providers.ts:103-107`). | The per-home queue map and the record write lock are keyed by that one storage object. Two service instances on one storage share them, so the existing spec `codex-home-auth.service.spec.ts:278-290` keeps its meaning (AC-3.4). Cross-process exclusion uses the coordinator reservation. |
| D21-2: Do Claude background runs use named routes? | **No.** Background inference runs ride the ambient route. | Every background query goes through `InternalQueryService.execute` → `runner.runOneShot` (`libs/backend/agent-sdk/src/lib/internal-query/internal-query.service.ts:126`), which carries a provider auth override and no account field. The session title is an in-process `rename` with no config directory (`session-title.service.ts:70`). Two probes without inference use a named route: the model catalog probe (`sdk-model-service.ts:674`) and the plan-usage probe (`claude-idle-usage-probe.service.ts:69`), reported by the search lane. | Codex deviates on purpose: a Codex background run names its connection (`codex-background-runner.ts:163-165`), and the connection decides the payer. AC-4.1 lists the background run as a process of the API connection. Row 21 gives `capturePaths` the connection, and the home comes from `selectHome`. No Claude code changes. |
| D21-3: Does the `cli-engine` host register the account store? | **Yes.** | `CliContainer.setup` calls `registerAuthProvidersServices` (`libs/backend/cli-engine/src/lib/container.ts:764`), which registers `ProviderAccountStore` as a singleton (`libs/backend/auth-providers/src/lib/di/register.ts:336-342`). It calls `registerThothLibraries` (`container.ts:966`), which registers `SQLITE_CONNECTION` (`register-thoth-libraries.ts:110`) inside a try/catch that only logs (`:131-135`). The database is `~/.ptah/state/…` for both hosts (`persistence-sqlite/src/lib/db-path.ts:54-65`; Electron at `apps/ptah-electron/src/di/phase-2-libraries.ts:526-527`). | Host support follows Claude's own signal (AR-6): `isRegistered(SQLITE_CONNECTION)` (`register.ts:379-385`). The headless host is a supporting host. A failing store there refuses `codex-api` (AC-4.9, case 2). A headless host whose Thoth registration failed has no connection and keeps the single home (AC-4.9, case 1). |

### E. Verified-resume attribution stays separate from partial-import handling

The reviewer note (`task-description-review.md:255`): AC-5.5 must not read as "no ambient
attribution at all" during a registry outage, because a verified legacy resume has its own proof.

Two paths, two sources of truth:

| Path | Source of the owner and usage reference | Behavior during a registry or store outage |
| --- | --- | --- |
| **Live turn of an admitted run** (chat, lane, background) | `CodexAdmittedRoute.usageRef` and `codexHome`, fixed at admission from the execution home (section 3.3, step 6). A verified legacy resume is admitted against its stored ambient binding with a live `admit(ambient, 'codex-api')` (AC-4.10). | A run admitted before the outage keeps its route object. It records usage under its own `usageRef` and owner. A new admission that needs the registry is refused; it never guesses. |
| **Import discovery** (session files on disk) | `CodexHomeRegistry.distinctUsageRoots` (`codex-home-registry.ts:147-187`) through `codex-account-ref.service.ts:47-62` and `codex-usage-roots.ts:109-171`. | `coverage: 'partial'` (`codex-home-registry.ts:153-156`, `codex-usage-roots.ts:112-117`). Discovery attributes no file it cannot prove. It never assigns API-connection usage to the ambient home (AC-5.5). |

Rules for the implementer:

1. The live path never calls `distinctUsageRoots` to decide an owner.
2. The import path never reads the live-binding registry or a route object.
3. `CodexAccountRefService.refForHome` runs once at admission, not per turn.

Test: `apps/ptah-electron/src/di/codex-usage-roots.api-home.spec.ts` runs both paths in the same
outage. A verified legacy resume admitted before the outage records its turn under the ambient
reference. In the same outage, discovery reports `partial` and attributes no API-connection file
to the ambient root.

---

## 5. Concurrency and crash-safety model

### 5.1 Locks and their scope

| Lock | Scope | Holds during | Implementation |
| --- | --- | --- | --- |
| Record write lock | one per `IStateStorage` object (one per process in Electron) | load → modify → guard → persist of the activation record | `AsyncLock` in `codex-activation-state.ts` |
| Home queue | one per home digest per `IStateStorage` | a whole transition, including the login child | `HomeQueue` in `codex-home-auth.service.ts` |
| Coordinator reservation | one per route fingerprint, across processes and hosts | a whole transition | `CodexHomeCoordinator.reserve` / `releaseReservation` (`:84-146`) |
| Provisioning transaction | the coordination database, across processes | the synchronous `addCodexAccount` call | `BEGIN IMMEDIATE` in `provisionApiHome` |

Lock order, to prevent a deadlock: home queue → coordinator reservation → record write lock →
guard SQLite statement. The provisioning transaction runs before the home queue and never inside it.
No code takes the home queue while it holds the record write lock.

### 5.2 Transition sequence (per home)

1. `transition` refuses at once when the home queue has `pending > 0` (`codex-home-auth.service.ts:152`).
2. `pending++` on that home queue only.
3. `lock.reserve(home, kind)` — a `busy` result refuses. The reservation bumps the coordinator
   revision of that route (`codex-home-coordinator.ts:114`).
4. The existing body runs unchanged (`:155-213`).
5. `finally`: release the reservation, then `revision++` and `pending--` on that home queue
   (`:214-217`).

`admit` refuses when the home queue is pending, when its revision moved, or when `lock.isFree`
returns `false` (`:118`, now per home).

### 5.3 Run leases — not used (AR-2)

`CodexHomeCoordinator.acquireLease` exists (`:148-190`). A live lease makes `reserve` refuse with
`busy` (`:94,117`). The approved requirements need the opposite: a key action on a home proceeds
while a run on that home is live, and the confirmation lists that run as affected (AC-6.3, design §9
"Affected now"). A ChatGPT sign-in must stay possible while a verified legacy resume runs in the
shared home (AC-6.2, AC-6.3). Claude's rule ("sign-in and sign-out stay busy" during a run lease,
`provider-account.store.spec.ts:1300`) therefore does not fit Codex. The TOCTOU between admission
and spawn is closed instead by `isRouteCurrent(route)`, which calls
`coordinator.isCurrent(routeFingerprint, credentialRevision)` (`:213-227`) right before the spawn.
Live runs are counted in an in-memory registry for the "Affected now" lists only.

### 5.4 What is durable

| Fact | Store | Atomic unit |
| --- | --- | --- |
| Codex (API) account and its leaf | `ptah.db` + filesystem | `withManagedAccountDirectory` commit (`provider-account-route.ts:111-157`) |
| Provisioning generation, API digest, separation, consent flag | `codex_api_home` | one SQLite transaction per statement group |
| Markers and slot generation | activation record (host-local `global-state.json`) | one `storage.update` (temp file + rename) |
| The saved key | host secret storage (`NativeApiKeyAccess`) | unchanged |
| Live runs per home | memory only | — (fail-safe: a missed release over-warns, never under-warns) |

### 5.5 Crash table of a key transition on any home

| Crash during | After restart |
| --- | --- |
| Reservation held | `reclaim` deletes the reservation of a gone host (`codex-home-coordinator.ts:321-328`) and bumps the revision. |
| Between invalidation and slot write (save) | Markers are cleared; the slot keeps the old value. AC-7.12 row 3. |
| Between login and marker commit | No marker on the target. The snapshot shows the true account; the commit did not happen. AC-7.12 row 4. |
| Between marker commit and `separated_at` (API home) | Repair rule of blocker A. |

---

## 6. Migration plan

### 6.1 Entry condition and offer

The offer appears when `phase === 'not-separated'` and the shared snapshot reports `ptahActivated`
or `activeAccountConfirmed` (design §8). It survives a restart, because both inputs are durable.

### 6.2 M1 — migration from the saved slot (D10)

Command: `auth:activateSavedCodexKey { target: 'new-api-home' | 'api-home', confirmation: 'M1',
expectedRevision, expectedSharedRevision }`.

| # | Transition | Writes | Result on stop |
| --- | --- | --- | --- |
| 1 | Preflight: phase `not-separated`, legacy, slot `saved`, revisions match | none | `confirmation-required`, `key-missing`, `key-unreadable`, `busy` or `unavailable`; legacy kept |
| 2 | Provision (target `new-api-home`) | P1, P2 | `failedStep: 'provisioning'`, `storage: 'unchanged'`, `activation: 'unchanged'`; legacy kept (AC-7.7) |
| 3 | Snapshot of the API home: it must report `signedOut` | none | `confirmation-required`; legacy kept |
| 4 | `transition(apiHome, apiRevision, 'activate', perform)` | T1, T2, C1, C2 | `failedStep: 'activation'`, `activation: 'failed'` or `'unconfirmed'`; legacy kept, because the ambient marker is untouched (`codex-home-auth.service.ts:168-172` clears only the target) |
| 5 | Done | — | phase `separated`; `activation: 'activated'` |

The slot does not change, so `invalidateSlot` never runs, and the ambient marker stays (D10,
AC-7.4). Ptah reads no file of the ambient home. The ambient credential is unchanged.

### 6.3 M2 — migration with new input (D-P12, D23)

Command: `auth:setApiKey { intent: 'store-and-activate', target, confirmation: 'M2', … }`.

| # | Transition | AC-7.12 row on stop |
| --- | --- | --- |
| 1 | Preflight | row 1 |
| 2 | Provision | row 1 (`failedStep: 'provisioning'`, `storage: 'unchanged'`) |
| 3 | `transition(apiHome, …, 'save', perform, activate)` → `invalidateSlot()` (`:167`) | row 2 when the record write fails (`storage-failed`) |
| — | **Point of no return. The ambient admission ends here.** | — |
| 4 | Slot write (`nativeKeys.save`) | row 3 (`storage: 'failed'`) |
| 5 | Login into the API home (`afterStorage`, `:201`) | row 4 (`storage: 'saved'`, `activation: 'failed'` or `'unconfirmed'`) |
| 6 | Marker commit (`:208`) and `separated_at` | row 5 |

**Warning point (D23).** The renderer shows the D23 warning in two places, both before step 3:
the migration callout above the key field, and the M2 confirmation body (design §8.2, D-D8). The
backend accepts `M2` only for a `store-and-activate` command in the legacy state. This proves that
the user saw the M2 prompt, which carries the warning, before Ptah touched the slot. Provisioning
(step 2) runs before the invalidation, so every provisioning failure stays on the safe side.

Ptah never writes back a marker that `invalidateSlot` cleared (AC-7.12). Recovery after row 3 or 4
uses the normal `activate` command with target `api-home` and letter `H`, `A` or `F` from the API
home snapshot. Design §8.3 derives the controls from the slot status and the API home view, so they
survive a restart.

### 6.4 After separation

- Every fresh `codex-api` start uses the API home (`selectHome`).
- A resume bound to the ambient home runs there only as a verified legacy resume (AC-4.10).
- The shared home keeps the Ptah key and its marker. The user can remove it only through
  `auth:signOutSharedCodexHome` with letter `X` (AC-7.8). The backend runs
  `transition(shared, rev, 'logout', perform)`, which requires `ptahActivated` on the shared home
  (`codex-home-auth.service.ts:171`). A failure there does not change the phase.

### 6.5 First activation without the legacy state (neither state)

Target `new-api-home`, letter `H` (design D-D12). The confirmation describes a signed-out new home.
The backend provisions after the approval and runs the transition with the fresh API revision. It
asks for no second confirmation (AC-1.6). When the fresh snapshot is not `signedOut`, the command
stops before any slot or marker change with `confirmation-required`.

---

## 7. Test strategy

Rules:

- Tests fail first. Each batch writes its specs before the production change and records the red run.
- Lanes run focused checks only: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`.
- No existing Claude spec file changes (AC-8.6). New Claude identity tests are new files.
- Existing Codex specs stay unchanged, with one exception: `codex-home-coordinator.spec.ts:404,408`
  uses `user_version = 2` as a future version. Schema version 2 makes that value current, so the
  literal becomes `3`. The test keeps its meaning. This is a Codex spec, not a Claude spec.
- Fixtures use two physical temporary homes with distinct identities. No test reads a real
  `~/.codex`, a key or a token file.

### 7.1 New spec files

| Spec file | Proves |
| --- | --- |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.api-home.spec.ts` | schema v1 → v2 upgrade; `separated_at` one-way; `provisionApiHome` orphan → generation bump → next attempt succeeds (RK-12); generation limit; rollback on refusal; two connections serialize (AC-1.5, AC-1.7, AC-1.10) |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.write-lock.spec.ts` | RK-14: two `set` calls on two homes interleave and both markers persist; `invalidateSlot` racing a `set`; the guard runs before a removal; a throwing guard aborts the removal (AC-2.4) |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-separation.crash.spec.ts` | Blocker A: each crash row of section 4.A; an unknown probe then a restart with the ambient home admitted; unreadable evidence refuses (AC-7.9, AC-7.10, AC-3.9, NFR-5) |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.per-home.spec.ts` | AC-3.3 (two homes in parallel), AC-3.4 (same home stays busy across two instances on one storage), AC-3.5 (alternate reads keep revisions); coordinator `busy` across two coordinator instances; lock failure policy per home |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-api-home.service.spec.ts` | phase table; `selectHome` table; `targetFor` against the FA-2 table; provisioning lookup by provider (rename case); AC-1.1 to AC-1.4, AC-1.8, AC-2.8, AC-4.7, AC-4.11; host support both cases (AC-4.9 unit level) |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-account-admission.service.spec.ts` | admission order; `route-changed` (AC-2.6, AC-4.6); `usageRef` and origin per execution home (AC-4.10, AC-5.1); `isRouteCurrent` after a reservation; no path in a refusal or a log call (NFR-2) |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-lane-home.spec.ts` | AC-4.3 rules and the AC-4.8 matrix at the selection level |
| `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.codex-api-home.spec.ts` | AC-4.4, AC-4.5, AC-4.10, AC-4.11 for chat |
| `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.codex-api-home.spec.ts` | session owner from the route home (AC-5.3) |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.codex-api-home.spec.ts` | FA-2 table per phase; AC-2.1 to AC-2.9 with every result kind and every delete branch on the API home; AC-1.6 one confirmation; M1 rows; AC-7.12 rows 1 to 5, each twice (no saved key, replaced key); `X`; key fixture absent from results and logs (NFR-1); home-path fixture absent (NFR-2) |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.codex-per-home.spec.ts` | a shared-home transition leaves the API view fresh and the reverse (AC-3.3); unknown or unavailable view (AC-3.7, AC-6.9) |
| `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.claude-identity.spec.ts` | **D19 identity test for S1** (AC-8.2): every account method, Claude fixtures, same payloads, codes and summaries; `INVALID_PARAMS` before handlers; `wrong-provider` on each guarded method; `revealAccountEmail` codes |
| `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.codex-api.spec.ts` | AC-8.1: `listAccounts` serves `codex-api` with no path; `getAccountStatus`, writes, operations and `getAmbientClaudeStatus` refuse `codex-api` with `wrong-provider` |
| `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.connection.spec.ts` | `capturePaths` receives the connection (AC-4.1 background) |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.home.spec.ts` | preflight and stopped-lane catalog use the lane home (AC-4.1) |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.codex-connection.spec.ts` | `codex-api` accepted for `cli: 'codex'`; resume cannot change it; Gemini rules unchanged (RK-3) |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.codex-api-home.spec.ts` | lane owner from the lane home (AC-5.3) |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.codex-api-home.spec.ts` | API card spend-only with the API home owner; interleaved refreshes keep per-home evidence (AC-5.3, AC-5.6, AC-5.7, AC-5.8) |
| `apps/ptah-electron/src/di/codex-lane-composition.api-home.spec.ts` | child `CODEX_HOME` for lane, catalog and preflight per AC-4.8 column (AC-4.1, AC-4.3) |
| `apps/ptah-electron/src/di/codex-runtime-composition.api-home.spec.ts` | child `CODEX_HOME` for chat start, resume, verified legacy resume, background run, probe; subscription unchanged (AC-4.1, AC-4.2, AC-4.10, AC-5.8 after restart) |
| `apps/ptah-electron/src/di/codex-usage-roots.api-home.spec.ts` | AC-5.2 after restart without the launched set; AC-5.4; AC-5.5; **blocker E** outage test |
| `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.api-home.spec.ts` | AC-4.9: no `SQLITE_CONNECTION` → single home; connection registered and store failing → `codex-api` refused, never ambient |
| `libs/frontend/core/src/lib/services/auth-state.service.codex-api-home.spec.ts` | `codexApiHome` signal update after status and after a command |
| `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.target-home.spec.ts` | design §8.0 tuple table; AC-1.6; AC-6.1 to AC-6.4, AC-6.7, AC-6.8 (three occupant cases); AC-7.1 text; AC-7.5 text per case; X copy; forbidden claims of design §9.2 |
| `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.migration.spec.ts` | callout and warning before the field; recovery rows 1 to 5 from persisted state; AC-6.13 result display; consumers grouped by home binding (AC-6.3) |
| `libs/frontend/chat/src/lib/settings/providers/accounts/codex-account-presentation.spec.ts` | states A to I and the default row words; no path in any string (NFR-2) |
| `libs/frontend/chat/src/lib/settings/providers/accounts/codex-default-account-row.component.spec.ts` | default row words, Check rule, focus rule B-2 |
| `libs/frontend/chat/src/lib/settings/providers/accounts/codex-api-account-row.component.spec.ts` | only `Open credentials`, `Check` or `Try again` per state; E1, E2, E3 distinct (AC-3.9) |
| `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.claude-identity.spec.ts` | **D19 identity test for S2** (AC-8.3): default input and explicit `claude` give the same rows, actions, RPC calls and parameters, and the same `aria-label` strings |
| `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.codex.spec.ts` | Codex branch: two rows, no `Add`, no `Manage`, no detail view instantiated, `provider:listAccounts` with `codex-api` only, no `getAmbientClaudeStatus` call (AC-6.6, AC-8.1) |
| `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.codex-accounts.spec.ts` | **D19 identity test for S3** (AC-8.4): `claude-cli` keeps `[OVERVIEW, ACCOUNTS, CREDENTIALS, MODELS]`; `codex-api` gets `[OVERVIEW, ACCOUNTS, CREDENTIALS, MODELS]`; **the "no other api-key kind" test** (AC-8.5): `gemini-api`, a user key with auth mode `apiKey` and an unknown auth mode get no Accounts tab |
| `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.codex-accounts.spec.ts` | explicit provider binding; the `accountsAvailable` drop stays; `openCredentials` switches to Credentials |

### 7.2 Visual check (NFR-7, D19 condition 2)

The coordinator or a visual-review subagent runs it after B7. Scope: the Codex group, the
`codex-api` drawer tabs, the Codex Accounts view (states A, B, E3, F, G at least), the migration
callout with the warning, recovery rows 3 and 4, and the **Claude Accounts tab before and after**.
Both themes, isolated profile, Electron only (design §12). Then
`npm run verify -- -t typecheck-templates -p ptah-extension-webview` after the template changes.

---

## 8. Batch decomposition

Each batch owns a disjoint file set. Specs of a batch sit in the same project as its files.

| Batch | Files (rows of section 2) | New specs | Depends on |
| --- | --- | --- | --- |
| **B1 Contracts** | 1, 2, 3 | none (type changes; compiled by later batches) | — |
| **B2 Durable state and per-home exclusion** | 4, 5, 6 | coordinator api-home, activation write-lock, separation crash, home-auth per-home | B1 |
| **B3 Home service and admission** | 7, 8, 9, 10, 11, 12, 13 | api-home service, admission service, lane home, resolver, owner resolver | B2 |
| **B4 Key commands and status** | 14, 15, 16, 17, 18, 19 | api-key-methods, auth-status-cache | B3 |
| **B5 Lane runtime ports** | 21, 22, 23, 24, 25 | background runner, lane adapter, lane resume, lane owner, discovery | B3 |
| **B6 Host compositions** | 26, 27, 28 | three composition specs plus usage-roots | B4, B5 |
| **B7 Codex renderer** | 29, 30, 31, 32, 33, 34, 35 | auth-state, confirmation, key block, presentation, two rows | B1 |
| **B8 Claude-touching S1, S2, S3** | 20, 36, 37, 38 | three D19 identity specs, Codex list spec, Codex tab spec, drawer spec | B7 (rows 34, 35 exist), B1 |

Order: B1 → B2 → B3 → (B4 ∥ B5) → B6. B7 can run after B1, in parallel with B2 to B6. B8 runs
after B7. B4 and B5 touch different projects. B7 touches only renderer projects.

B8 holds every Claude-touching file, so the whole-diff review lists them from one batch
(D19 condition 5): `provider-account-rpc.handlers.ts`, `accounts-tab.component.ts`,
`connection-kind.ts`, `connection-detail-drawer.component.ts`.

Do not start a check of a project while a lane edits files of that project (`CLAUDE.md`).

---

## 9. Remaining risks

| ID | Risk | Mitigation |
| --- | --- | --- |
| R1 | A downgrade to a build before this change sees coordination schema version 2 as a future version and refuses it (`codex-home-coordinator.ts:358-364`). Its registry revision reads then fail (`codex-home-registry.ts:324-332`). | Fail-closed by design. The old build keeps subscription chat admission, which does not use the coordinator. Record it in the release notes. |
| R2 | The headless host has its own slot and markers (`platform-cli/src/registration.ts:103-105`). After separation in Electron, a headless `codex-api` lane needs a marker for the API home in the headless record, so it is refused until the user activates there. | This is the fail-closed reading of AC-4.3 and AC-4.9. The refusal uses the existing fixed message. Document it in the PR. |
| R3 | RK-4: Codex can store credentials in the OS keyring (`cli_auth_credentials_store`). UNCONFIRMED whether the keyring entry is keyed per `CODEX_HOME`. The API home has no `config.toml` (D-P5), so it uses the Codex default store. | Settle from Codex documentation, not from the keyring. The test definition "unchanged ambient home" asserts that the ambient account type and admission are the same after each API-home action (`task-description.md:118-123`). |
| R4 | RK-5: the API home has no user `config.toml` or global `AGENTS.md`. | Ptah's execution profile supplies sandbox, approvals, model and lane budgets (`codex-lane-composition.ts:178-183`, `buildCodexExecutionProfile`). UNCONFIRMED whether MCP servers of the user's `config.toml` are expected in API runs. Record a follow-up; copy no file. |
| R5 | RK-6: Windows has no parent pinning (`provider-account-route.ts:83`) and no mode `0700`. | The storage root sits in the user profile, which the OS ACL protects. The managed path rule and the no-adoption rule still apply. State this in the PR. |
| R6 | The live-binding registry misses a release when a run ends abnormally. | The count over-warns only. It never hides an affected run. It is in memory and resets on restart. |
| R7 | `ElectronStateStorage` does not fsync before `renameSync` (`electron-state-storage.ts:421-428`, as reported). A power loss can drop the last update. | A dropped C1 gives the legacy state (correct). A dropped marker removal leaves a marker, and the guard has already written `separated_at`. Separation does not depend on this file alone. |
| R8 | The shared-home sign-out (`X`) has no placed entry point in the approved design (AR-9). | The plan places it in the Credentials block after separation. The visual review covers it. Reversible. |
| R9 | Generation limit (15 orphans). | Each orphan needs a crash inside one synchronous call. The limit refuses safely and logs a fixed word. |

---

## 10. NFR compliance notes

- **NFR-1 (no key in output).** The key passes only from `nativeKeys.forCodexActivation` to
  `codexLogin.loginWithApiKey` (`api-key-methods.ts:363-369`). No new code logs or returns it. The
  spec of row 14 asserts that a key fixture is absent from every logger call and every result.
- **NFR-2 (no home path in RPC, UI or logs).** `CodexApiHomeView` has no path, digest, fingerprint
  or profile ID. `CodexCommandResult.codexHome` is a snapshot without a path (`rpc-auth.types.ts:100-120`).
  `CodexAdmittedRoute.codexHome` stays in the backend; no RPC returns a route object. Refusals use
  fixed summaries. The `codex_api_home` table stores a digest, not a path. Logs carry a fixed stage
  word and a code only. Specs assert that a home-path fixture is absent from serialized results and
  from logger calls (rows 14, 16, 8, 20).
- **NFR-3 (no account name in a home path).** The leaf is `<storageRoot>/provider-accounts/codex-api/<profileId>`
  (`provider-account-route.ts:68-109`). `profileId` is a hash of the request ID
  (`provider-account.service.ts:62-66`). The label is never part of the path. No committed file
  names a real path with an account name; fixtures use temporary directories.
- **NFR-4 (owner-only, no adoption).** Unchanged code path: `withManagedAccountDirectory` and
  `withNewProviderAccountDirectory` (`provider-account-route.ts:68-157`). Blocker B never removes
  or adopts a leaf it did not create in the same call.
- **NFR-5 (fail closed).** Phase `unavailable`, a failed route resolution and a failed API-home
  lock refuse. Only the shared home keeps today's in-process behavior when the coordinator is down.
- **NFR-6 (Electron first, other hosts).** Host support follows `isRegistered(SQLITE_CONNECTION)`,
  as Claude does (`register.ts:379-385`). A host without it keeps the single home and today's copy.
- **NFR-7 and NFR-8.** Section 7.2 and the three D19 identity specs plus the exclusion spec.

---

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| AR-1 | One service, `CodexApiHomeService`, decides the phase and the home of `codex-api` for every consumer. | (a) one service; (b) a check in each consumer | Eleven consumers resolve the ambient home today (`task-description.md:47-60`). One rule in one place keeps AC-4.8 consistent. | Yes |
| AR-2 | No coordinator run leases. Admission re-checks `isCurrent` before spawn. Live runs are counted in memory for "Affected now". | (a) leases as Claude; (b) no leases plus `isCurrent` | A lease makes `reserve` refuse (`codex-home-coordinator.ts:94,117`). AC-6.2, AC-6.3 and design §9 need key actions during live runs, with a warning. **Deviation from Claude** (`provider-account.store.spec.ts:1300`). | Yes |
| AR-3 | Durable separation in table `codex_api_home` of the coordination database, written by the marker guard inside the record write lock. | (a) a field in the activation record; (b) a second `IStateStorage` key; (c) the coordination database | (a) and (b) are host-local (`platform-electron/src/registration.ts:146-155` vs `platform-cli/src/registration.ts:103-105`), so the headless host could not see separation. (c) is shared and Codex-only. The guard closes the two-store crash window (section 4.A). | Yes |
| AR-4 | A provisioning generation in `codex_api_home` gives the escape from a leftover leaf. Lookup by provider before any Add. | (a) one fixed ID; (b) remove the orphan leaf; (c) generation | (a) cannot recover (`provider-account-route.ts:117-121`). (b) breaks AC-1.10. **Deviation from "one fixed request ID"**, fixed per generation. | Yes |
| AR-5 | The admission port drops its unused selection and lease members. | (a) implement the declared members; (b) adapt the port | No implementation and no caller exist (`codex-account-admission.port.ts:41`, `auth-providers-tokens/src/index.ts:46-51`). The design has no Codex picker (design §6.3). | Yes |
| AR-6 | Host support for the API home is `isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION)`. | (a) the RPC capability `providerAccounts` (`capabilities.ts:87-92`); (b) Claude's DI signal | (a) lives in `rpc-handlers` and gates only RPC methods (`manifest.ts:618-626`). (b) is the signal Claude uses (`register.ts:379-402`) and the registry already uses (`register-providers.ts:151-154`). It separates "no store" from "store failed", as RK-13 requires. | Yes |
| AR-7 | S1 narrows to `provider:listAccounts`. The Codex (API) row reads `codexApiHome` from the auth status. `provider:getAccountStatus` keeps refusing `codex-api`. | (a) both methods; (b) list only | Design §13 allows the architecture to narrow the list. Claude's `readStatus` runs a Claude CLI status child (`provider-account-rpc.handlers.ts:376-380`), so a Codex branch there would add Claude-file code. One source keeps the card, the block and the row consistent (AC-6.13). | Yes |
| AR-8 | In `accounts-tab.component.ts`, reads use `provider()`. Write and operation calls keep the `claude` constant. | (a) all calls keyed on `provider()`; (b) writes stay `claude` | Writes have no Codex entry point (design §6.3). (b) makes that structural and keeps the Claude calls byte-identical (AC-8.3). | Yes |
| AR-9 | The shared-home sign-out `X` is the RPC `auth:signOutSharedCodexHome`, with a ghost control in the Codex (API) Credentials block, shown only when separated and the shared snapshot reports `ptahActivated`. | (a) Credentials block; (b) default account row; (c) no entry point | AC-7.8 requires the action. The default row allows only `Check` (design §7). Design D-D7 puts credential writes in Credentials. | Yes |
| AR-10 | The lock policy is asymmetric: a coordinator failure blocks API-home transitions and starts, but not shared-home ones. | (a) symmetric fail-closed; (b) asymmetric | Today shared-home admission does not use the coordinator. (a) would add a failure mode to the subscription connection, against AC-4.2 and NFR-6. | Yes |
| AR-11 | Explicit API lanes use `nativeConnectionId` (row 23). | (a) `nativeConnectionId`; (b) `accountSelection` | `lane-owner.resolver.ts:140` already types `nativeConnectionId` as `GeminiConnectionId \| CodexConnectionId`. Only the validator at `agent-lane-resume.service.ts:33-34` limits it to Gemini. | Yes |

No item in this plan changes Claude's observable behavior beyond S1, S2 and S3 (AC-8.8, D19
condition 4). No question for the user remains.

## Unconfirmed items (not Gate 2 blockers)

| Item | Evidence that settles it |
| --- | --- |
| How `SpawnAgentRequest.nativeConnectionId` reaches `CodexLaneProfileResolver.resolve(options)` | The lane spawn path from `agent-lane-resume.service.ts` to the Codex adapter. The adapter files contain no `nativeConnectionId` today. B5 traces it. |
| Whether `manifest.ts` lists `auth:*` methods (row 19) | `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts`. |
| RK-4 keyring keying per `CODEX_HOME` | Codex documentation for `cli_auth_credentials_store`. |
| The dispose hook that calls `releaseCodexRoute` for a chat session | The runtime session close path behind `guardChatRuntime` (`codex-runtime-composition.ts:860-870`). B6 traces it. R6 bounds the effect. |
