# Implementation Plan - TASK_2026_2444_0645

Issue #1733: multiple Codex accounts, one `CODEX_HOME` each. Planning only. No source change in this
phase.

> [!NOTE]
> **Gate 2 APPROVED** (scoped re-review round 6). The open items were closed in rounds 4-6; see
> Revision log. The plan was re-checked against `main` 4ac417cf42 (#1758 one provider id per
> connection, #1730 Codex sign-in mode card). Startable batches and the #1732 split: decisions.md
> D-15.

## Summary

- Each Codex account is a connection instance under one provider id: `openai-codex` (ChatGPT
  sign-in) or `codex-api` (API key). Each named instance has its own Ptah-created home
  `<db parent>/provider-accounts/<provider id>/<profileId>`.
- The plan reuses the named Claude account model (profiles and selections) and those SQLite
  tables. The tables already carry a `provider` column. The Claude-only parts are literals in code,
  not in the schema (`0058_provider_accounts.ts:11-87`, `provider-account.store.ts:48,189,345`).
  Codex does not use the main operations or leases tables: reservations, run leases and the
  credential revision live in the per-user coordination record (R1-A).
- The ambient home stays virtual: it has no profile row. The additive table
  `provider_account_ambient_routes` holds one row per ambient home, keyed by `route_fingerprint`
  (retained path, registered provider, label, label revision). The schema is in R1-B. The last
  pick has its own table (R1-B). The credential revision is in R1-A, not in the main database.
- A new `CodexHomeRegistry` resolves an instance to a validated home. The singleton
  `SDK_CODEX_HOME_RESOLVER` stays for callers that pass no account (FR-15, AC-27).
- Sign-in, cancel and sign-out of every named home use App Server JSON-RPC. One exception: the
  ambient home keeps the CLI device-auth flow (A-10, approved FR-5 exception, user decision U-6). Every
  credential mutation follows R1-H: a new `CodexAccountActionsService` reserves the physical home
  in the per-user coordination record (R1-A) and bumps the home's credential revision there.
- D-6 resolved: a named `codex-api` instance keeps its key only in its home. Ptah sends the key once
  in `account/login/start` and does not store it. The `codex` slot stays as #1732 sets it.
- Gates: #1758 gates every batch. #1732 gates the batches marked `API`. Re-check D-5 when #1732
  merges.

All paths below are repository-relative to the worktree
`/home/<user>/projects/PtahCode/.claude-worktrees/feat-codex-multi-account-c8cc756369d8`.
"Verified" means the architect opened the line. "R1" means the line comes from
`research/r1-codex-homes.md` and the implementer must re-open it before the edit.

## Inputs and constraints

- Requirements used: `task-description.md` (APPROVED, binding), `decisions.md` (U-1, U-2, D-2,
  D-5, D-6, D-9..D-11), `research-report.md`, `research/r1-codex-homes.md`, `context.md`,
  sibling `TASK_2026_2437_229f/decisions.md` (D-2, D-5, D-8, D-11).
- Corrections applied: none.
- Design handoff used: none exists. UI batches B12 and B13 need `ui-ux-designer` output first.
- Missing decision-critical input: the literal id and the `codex` slot owner rule of #1732 are not
  in code yet (no `'codex-api'` literal under `libs/`, verified by search). All `API` batches wait
  for #1732. The plan uses `codex-api` as D-5 names it.
- Project rules: Electron first; renderer is `apps/ptah-extension-webview` with libs under
  `libs/frontend`; `platform-cli` and `cli-engine` keep their interfaces; verification is
  memory-safe (`CLAUDE.md`).

## Requirements trace

| Id | Component | Batch (owner of the test) |
| --- | --- | --- |
| FR-1, FR-5, FR-5a, AC-1, AC-2 | C5, C4, R1-H (mutation path; ambient device-auth exception) | B5, B6 |
| FR-2, FR-6a, FR-24, AC-3, AC-39, AC-42 | API sign-in port | API-1, API-3 |
| FR-3, AC-23, AC-24, D-11 | C2, C3 | B3, B4 |
| FR-4, FR-23, AC-4, AC-26 | C1, C11, C12 | B3, B6, B14a |
| FR-4a, G-5, AC-5 | C12 (accounts), C13 (pickers, history), R1-F (usage view, MCP directory) | B14a, B14b, B14c |
| FR-27, AC-36 | C1 ambient label, R1-B | B2, B3, B14a |
| FR-6, AC-6 | all; security review check | every batch |
| FR-7, FR-25, AC-7 | C5 | B5 |
| FR-8, FR-9, AC-8 | C5 status, C3 kind check | B4, B5 |
| FR-10, FR-10a, FR-12, FR-12a, FR-12b, G-1, AC-9, AC-11, AC-28 (b, c, e1), AC-29, AC-30 (openai-codex) | R1-B admission, preview binding | B7a, B14b |
| AC-28 (a, d, e2), AC-30 (codex-api) | R1-B admission, codex-api cases | API-1 |
| FR-11, AC-10, AC-31, AC-27 | R1-C lane route | B8a, B8b |
| G-2, AC-12 (chat, lane, schedule, reset) | R1-B (no rotation), R1-C | B7a, B8a |
| G-3, AC-13 (chat), AC-14 (chat) | R1-B | B7a |
| G-3, AC-14 (lane), AC-32 | R1-C | B8a |
| FR-13, FR-14, FR-14a, AC-19, AC-38 | R1-D resume and history | B7b, B8b |
| AC-37 | R1-D copy; C12 text | B7b (backend text), B14a (UI text) |
| FR-15, AC-40 | C3 ambient resolver, R1-B no-store rule | B4, B7a |
| FR-16, AC-15 (backend), AC-17 | R1-E usage | B9a, B9b |
| AC-15 (screen: no total) | R1-F usage view | B14c |
| FR-18, G-4, AC-16, AC-43 (ChatGPT) | R1-E owners, lane debit | B9b |
| FR-17, AC-18, AC-43 (API spend) | R1-E API owner (spend only, no plan limits) | API-2 |
| FR-19, FR-20, FR-20a, FR-21, AC-20, AC-21, AC-35 | C10, C4 | B4, B5, B10 |
| AC-21 (screen) | R1-F MCP directory labels | B14c |
| FR-22, AC-22, AC-41 (analytics) | R1-G analytics reference | B11a, B11b |
| AC-41 (usage screens) | R1-F | B14c |
| FR-26, AC-25, AC-33, AC-34 | R1-A coordination | B4b, B5, B9b |
| G-4 (no combined value, no cross-account debit) | R1-E, R1-F | B9b, B14c |

`B4`, `B5`, `B6` in older text mean the a/b pair. `B12`/`B13` UI names in earlier sections map to B14a/B14b/B14c1-B14c3.

AC-28 (e) has two parts. (e1) The ambient kind changes from ChatGPT to API key: the ambient home
leaves the `openai-codex` default, and an omitted `openai-codex` start is refused
(`unconfirmed-default`, wrong-kind). This is testable before #1732 (B7a). (e2) The ambient home
shows under `codex-api` only. This needs the `codex-api` id and runs after #1732 (API-1).

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| Account tables already key on a `provider` TEXT column; selections key on `(workspace_root, provider, scope)`. | `libs/backend/persistence-sqlite/src/lib/migrations/0058_provider_accounts.ts:11-41` (Verified) | No table rebuild. Codex rows use the provider id as `provider`. |
| Operations hold `route_fingerprint UNIQUE`: one operation per physical route. Profile FK is nullable, so ambient routes can hold an operation. | `0058_provider_accounts.ts:43-55` (Verified) | Claude only. Codex does not use it: one main database is not shared by all hosts, so the per-home credential lock is the R1-A coordination record. |
| Run bindings need `profile_id NOT NULL`. | `0058_provider_accounts.ts:58-71` (Verified) | Ambient Codex runs cannot bind there; add a separate evidence table. |
| Leases allow `profile_id` NULL (ambient). | `0058_provider_accounts.ts:74-87` (Verified) | Claude only. Codex run leases are in the R1-A coordination record, for ambient and named homes. |
| Last migration is 94. | `libs/backend/persistence-sqlite/src/lib/migrations/index.ts:606-608` (Verified) | New migration is `0095`. |
| Store hard-codes `'claude'` in the profile schema, list, insert, selection and lease SQL. | `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:48,189,223,345,371,410,462,487,538,636,655` (Verified) | Replace literals with a `provider` parameter. Claude callers pass `'claude'`. |
| Add creates `<db parent>/provider-accounts/claude/<profileId>`; checks each parent is not a symlink; mode 0700. | `provider-account.service.ts:220-250` (Verified) | Generalize the segment to the provider id. |
| New directory is created, never adopted; owned-identity check; real path and fingerprint of dev, ino, birthtime. | `provider-account-route.ts:32-62,67-107` (Verified) | Reuse for alias and physical identity checks (AC-24). |
| `setDefault` writes both scopes of one workspace in one transaction; profile must not hold an operation. | `provider-account.service.ts:274-322` (Verified) | "Mark default" reuses this per workspace. |
| Admission schema accepts `provider: 'claude'` only. | `provider-account.service.ts:36-46` (Verified) | Codex admission is a sibling method, not a change to Claude admission. |
| Shared vocabulary lists `['claude', 'codex']`; `'codex'` has no consumer in the RPC handler, state service or providers settings (search). | `libs/shared/src/lib/types/provider-account.types.ts:12` (Verified) | Replace `'codex'` by `'openai-codex'` (and `'codex-api'` in API-1). |
| Summary, binding and selection shapes. | `provider-account.types.ts:251-261,296-329` (Verified) | Reused; snapshot gets an additive `ambient` field. |
| Account RPC methods `provider:listAccounts` ... `provider:getAmbientClaudeStatus`. | `libs/shared/src/lib/types/rpc/rpc-provider-accounts.types.ts:37-50` (Verified) | Reuse every method for Codex. Add one method for the ambient label. |
| RPC schema validates `provider` with `z.enum(PROVIDER_ACCOUNT_PROVIDERS)`. | `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.schema.ts:28` (Verified) | The schema follows the shared tuple; no schema fork. |
| Renderer state service is already keyed by `ProviderAccountProvider`. | `libs/frontend/core/src/lib/services/provider-accounts-state.service.ts:199-232,260-311,385` (Verified) | No new renderer state service. |
| Renderer components fix `'claude'`. | `accounts-tab.component.ts:52`, `claude-lane-account-cell.component.ts:196,215,279`, `main-agent-reassign-popover.component.ts:324,405,626,830,847`, `agent-card-header.component.ts:69,73`, `session-list-row.component.ts:407,411,428-429` (Verified) | Pass the provider as an input. |
| Lane request carries `accountSelection?: ProviderAccountSelection`. | `libs/shared/src/lib/types/agent-process.types.ts:691` (Verified) | No new lane wire field; FR-11 reuses it. |
| Lane admission returns `undefined` unless `cli === 'claude'`. | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:1072,1116` (Verified) | Add a Codex branch; keep the Claude branch. |
| Singleton home: `resolve(override \|\| env.CODEX_HOME \|\| ~/.codex)` once. | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-resolver.ts:15,25` (Verified) | Keep for ambient; truthy override and symlink stay accepted (AC-40). |
| DI registers `SDK_CODEX_HOME_AUTH`, `SDK_CODEX_USAGE_CLIENT`, `SDK_CODEX_HOME_RESOLVER`. | `libs/backend/auth-providers/src/lib/providers/register-providers.ts:82,88-91,101` (Verified) | Register the registry next to them. |
| Chat route reads the singleton path per request. | `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:254-255,324` (Verified) | Resolve the selected instance instead. |
| Plan-usage table passes home `undefined` for `openai-codex`. | `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:258` (Verified) | Reader must take the owner's home. |
| Electron `profileForHome` throws when no live session owns the home. | `apps/ptah-electron/src/di/codex-runtime-composition.ts:491-497` (Verified) | Build an idle profile from the registry. |
| ChatGPT sign-in spawns `codex login` / `codex login --device-auth`. | `libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts:201-216` (Verified) | Named homes use RPC. Device auth: see Proposed Removals. |
| Login client sends `account/login/start` and `account/logout` on a short-lived child. | `libs/backend/codex-runtime/src/lib/codex-account-login-client.ts:36,67,76` (Verified) | Extend for ChatGPT (open until completion or cancel). |
| App Server schema has no device-code login type. | `codex-app-server-protocol.schema.json` search for `deviceCode` returns nothing (Verified) | Named homes get browser sign-in only. |
| Usage client calls `account/rateLimits/read`; probe class exists. | `codex-account-usage-client.ts:325,367,532`, `codex-account-probe.ts:98,167` (Verified) | Reuse; both already key state by home (R1). |
| API key is pushed to the default home after save. | `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:233-243` (Verified) | Leave for the `codex` slot owner (FR-24). |
| Lane adapter falls back to `resolveCodexHome()`; MCP scan uses `resolved.lane.identity.normalizedHome`. | `codex-app-server-lane.adapter.ts:362,501` (Verified) | Inject the bound home; drop no fallback for unselected lanes. |
| cli-engine refuses explicit empty `CODEX_HOME` and reads env. | `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:131-138` (Verified) | Keep; add a selection input. |
| Harness writes no MCP config; lanes get the gateway inline. | `harness-sync/.../rival-targets.ts:19-28`, `codex-lane-config.builder.ts:138-153` (R1, spot-checked by orchestrator) | Read-only per home. |
| `initialize` reply home check. | `codex-app-server-process.ts:273` (R1) | Every account RPC client must keep it (FR-20a). |
| Identity digest = hash(normalized home + account id, else email). | `codex-runtime/src/lib/codex-account-identity.ts:20-35` (R1) | Plan owners are already per home. |

## Architecture

### Overview

```
renderer (accounts tab, pickers) --RPC provider:*Account*--> rpc-handlers
   -> ProviderAccountService (generic, provider-keyed) -> ProviderAccountStore -> SQLite (0058 + 0095)
   -> CodexAccountActionsService -> R1-A coordinator (reservation, revision)
                                 -> CodexHomeRegistry -> CodexAccountLoginClient (App Server)
chat start  -> WorkspaceProviderProfileResolver -> CodexAccountAdmissionService (R1-B)
                -> CodexHomeRegistry, R1-A coordinator (lease)
lane start  -> AgentProcessManager (codex branch) -> CodexAccountAdmissionPort -> same service
                -> lane adapter (admitted route, R1-C)
usage       -> PlanUsageService / CodexAccountUsageService -> CodexHomeRegistry.list() -> usage client
analytics   -> CodexHomeRegistry.distinctRoots() -> codex.source per root
```

Dependency direction: `shared` <- `persistence-sqlite` <- `auth-providers` (store, registry, actions,
admission, coordinator) <- `rpc-handlers`, `cli-agent-runtime`, `usage-analytics` <- `apps/ptah-electron`,
`cli-engine`. Ports for `cli-agent-runtime` live in `auth-providers-tokens`, as the Claude
`ProviderAccountAdmissionPort` does (`libs/backend/auth-providers-tokens/src/lib/provider-account-admission.port.ts:293`, Verified).
No `codex-runtime` import enters `shared`. No new `vscode-core` import enters a host-neutral lib.

### C1 Account instance model (provider-keyed store)

- Purpose: one store for named accounts of `claude`, `openai-codex`, `codex-api`.
- Storage key: the `provider` column holds the account provider value. Claude rows keep
  `'claude'` (no rewrite). Codex rows hold the connection id (`'openai-codex'`, `'codex-api'`).
  `'claude'` is the account-provider name of the `claude-cli` connection; a pure function
  `accountProviderForConnection(id)` maps `claude-cli -> claude`, `openai-codex -> openai-codex`,
  `codex-api -> codex-api`. This follows #1758 D-2 (one id per connection) without a data rewrite
  (#1758 D-11).
- Store change: every query takes a `provider` argument. The zod profile schema accepts
  `z.enum(PROVIDER_ACCOUNT_PROVIDERS)`. Label uniqueness (`provider-account.store.ts:371`) is per
  provider. Selection reads and writes (`:410,:655`) take the provider. The lease and operation
  queries (`:462,:487,:538`) stay Claude only; Codex reservations and leases use R1-A.
- Ambient instance: virtual (no `provider_account_profiles` row). Stored facts live in the new
  table `provider_account_ambient_routes` (B2). Its schema is defined only in R1-B (keyed by
  `route_fingerprint`, retained `canonical_path`, `registered_provider NOT NULL`, `label`,
  `label_revision`). The credential revision is in R1-A, not in this table.
- Why virtual: (1) `canonical_route` and `route_fingerprint` are UNIQUE in profiles
  (`0058:15-16`); the ambient path follows `$CODEX_HOME` and can change between launches, so a
  stored route would go stale and block D-11 checks; an ambient row exists per fingerprint
  instead (R1-B). (2) Claude already models ambient as a
  null profile in leases and `'ambient'` selections (`0058:77`, `provider-account.types.ts:253`).
  (3) FR-23/DEC-4 forbid removal; a virtual row cannot be removed by the generic path.
- Summary rows: the snapshot gets an additive `ambient` field (see Contracts). The ambient instance
  shows only under its `registered_provider` (D-9 c, DEC-7). The row is created only after a
  successful `account/read` (R1-B). When the reported kind changes, the next status read updates
  `registered_provider`; a user-marked named default stays.
- Initial ambient label (FR-27): a non-empty constant from shared, e.g. "Default Codex account".
  The exact copy is a design choice (B12). Rename writes `label` with a CAS on `label_revision`.

### C2 Home allocation and canonicalization

- `ProviderAccountService.add(provider, label, requestId?)` creates
  `<dirname(dbPath)>/provider-accounts/<provider>/<profileId>` with the loop at
  `provider-account.service.ts:235-244` (segment list becomes `['provider-accounts', provider]`).
  `withNewProviderAccountDirectory` creates the leaf with mode 0700 and never adopts an existing
  directory (`provider-account-route.ts:67-76`).
- D-11 alias check: before commit, the Codex add resolves the ambient home with
  `resolveProviderAccountRoute` and refuses `conflict` with the duplicate-route summary when the
  fingerprint matches the new route. The same check runs at every launch in C3.
- Physical identity: `revalidateProviderAccountRoute` (`provider-account-route.ts:51-62`) runs
  before every launch and every account RPC on a named home. Failure is `route-changed`. No
  fallback to ambient (AC-24).
- Ambient keeps today's resolution (`codex-home-resolver.ts:25`): symlinks and truthy overrides
  are accepted (AC-40, D-9 g). Its fingerprint is computed on each read for the D-11 compare and
  for the credential lock key only.
- Codex homes get no extra files from Ptah. The directory is empty until the App Server writes
  its state (D-9 e).

### C3 CodexHomeRegistry

- Purpose: map an account reference to a validated home; list registered homes.
- Location: `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts`; token
  `AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY` in `auth-providers-tokens/src/lib/tokens.ts`.
- Responsibilities: `resolve(ref)` returns `CodexBoundHome` (canonical path, fingerprint,
  provider, profileId or null, label, credential revision); `list(provider?)` returns ambient plus
  live named instances; `distinctRoots()` returns one entry per physical fingerprint;
  `checkKind(home, reportedKind)` enforces FR-9.
- It depends on `ProviderAccountStore` and on the ambient `CodexHomeResolver`. It does not start
  processes. The singleton `SDK_CODEX_HOME_RESOLVER` stays registered and unchanged for callers
  that pass no account (FR-15).
- Failure: missing or removed profile -> `missing-profile`; wrong kind -> `wrong-provider`;
  identity change or alias -> `route-changed` / `conflict`. Every message names the label
  (FR-12b), never the path.

### C4 App Server account client (codex-runtime)

- Extend `CodexAccountLoginClient` (`codex-account-login-client.ts:36`) with
  `startChatgpt(home, signal)` that keeps the child open until `account/login/completed` with the
  same `loginId`, a `cancel(loginId)` that sends `account/login/cancel`, or a timeout. Keep the
  existing `loginWithApiKey(home, apiKey)` and `logout(home)` (`codex-account-login-client.ts:64,74`,
  Verified) unchanged.
- Every client (`login`, `probe`, `usage`) keeps the `initialize` home check (R1 `:273`) and
  returns `home-mismatch` before any `account/*` request (FR-20a, AC-35). B4 adds one shared
  helper `assertInitializedHome(expected, reported)` so the check is one code path.
- No client reads `auth.json` or the keyring (FR-6). The key is a request parameter only and is
  never logged; error mapping returns fixed sentences (pattern `codex-login.service.ts:35`).

### C5 CodexAccountActionsService (sign-in, cancel, sign-out, status)

- Location: `libs/backend/auth-providers/src/lib/accounts/codex-account-actions.service.ts`.
  Sibling of `ProviderAccountActionsService` (Claude, `provider-account-actions.service.ts:206`).
  It does not use the store's operation table and does not change the Claude service.
- Per-home serialization, credential revision, crash recovery and run exclusion: defined only in
  R1-A (reservation row per `route_fingerprint`, `credential_revision`, local-death reclaim,
  manual release) and R1-H (every mutation, including the ambient device-auth exception). A second
  action on the same home in any host gets `busy` (AC-25). A credential change refuses `busy`
  while a live R1-A lease holds the home.
- Status: `account/read` with `refreshToken: false`; maps to `signed-in` / `signed-out` / `failed`
  and the reported kind; `checkKind` gives "not ready" with a reason (FR-8, FR-9, AC-8).
- ChatGPT start returns `authUrl`; the host opens it with the existing browser port used by
  `codex-login.service.ts:319`. Cancel sends `account/login/cancel` (AC-2).
- API key (API-1): `signInWithApiKey(ref, key)` sends `account/login/start` type `apiKey` to the
  instance's home only. It writes nothing to the secret store (D-6).
- Failure isolation: each action touches one route row; other instances are untouched (FR-25).

### C6 Route selection (chat)

- Every start goes through `CodexAccountAdmissionService.admit(request)` (R1-B). The selection
  order, the no-store rule, the refusal codes, the preview binding and the lease step are defined
  only in R1-B (steps 0-5). No caller reads a stored selection or falls back to ambient outside
  that service. The marked default is the only stored selection admission reads; the last pick is
  a UI pre-selection sent as an explicit selection (R1-B).
- `WorkspaceProviderProfileResolver` (`workspace-provider-profile-resolver.ts:254-255,324`) calls
  the admission service for new runs. The start captures the result once; later selection writes
  do not change it (FR-10a, AC-30). The resolved label goes into the launch preview (FR-12a).
- Guards: the admission service is the only place that picks an instance. It reads no usage,
  limit or health value, so no rotation or failover can enter (G-2, G-3, G-4). On a limit or auth
  error the run fails with the bound label; nothing calls admission again for that run (AC-13,
  AC-14).

### C7 Lane threading (Electron and cli-engine)

- `AgentProcessManager` (`agent-process-manager.service.ts:1110-1140`) gains a Codex branch that
  calls a new port `CodexAccountAdmissionPort.admitCodexRoute(request)` from
  `auth-providers-tokens`. The port delegates to the R1-B admission service; it passes
  `request.accountSelection` (`agent-process.types.ts:691`) as the explicit selection and never
  reads a stored selection itself. The Claude branch is unchanged. Details: R1-C.
- The admitted route flows to `codex-app-server-lane.adapter.ts` as R1-C defines. No lane spawns
  without admission: with no account store (benchmark, isolated CLI) admission still runs R1-B
  steps 0-1 (coordinator required, explicit named refused, ambient only with an ambient lease)
  (AC-27, D-13 a).
- Electron `codex-lane-composition.ts` and cli-engine `codex-lane-runtime-composition.ts` register
  the port from the same `auth-providers` implementation, and each host registers the R1-A
  coordinator independently of the account store. cli-engine keeps its explicit-empty refusal
  (`codex-lane-runtime-composition.ts:131-138`). `platform-cli` is untouched.
- Background runner (`codex-background-runner.ts:171-206`, R1) receives the captured home from
  the run, never a fresh default.

### C8 Run binding and resume evidence

- New table `provider_account_codex_run_evidence` (B2). Its columns are defined only in R1-D
  (retained `canonical_path`, `route_fingerprint`, `credential_revision` from R1-A,
  `label_at_start`, and the rest). Written once at run start (FR-14). Every run, ambient or
  named, holds an R1-A lease; Codex runs take no lease in the main `0058` leases table.
- Resume: admission is bypassed. `CodexRunEvidenceGate` applies the R1-D execution check (live
  profile, fingerprint, `account/read` kind and identity hash, R1-A revision). Else it blocks with
  the bound label (AC-19). It never selects another instance (G-3).
- History: the Electron history path (`codex-runtime-composition.ts:653-665,866-876`, R1) reads
  the sessions tree of the bound home only (FR-14a, AC-38), also when execution is blocked.
- Renderer label: named Codex runs attach a `ProviderAccountBinding` (`provider-account.types.ts:320`)
  with `provider` = connection id. Ambient runs carry no binding. Their label resolves by the bound
  `route_fingerprint` of the evidence row (the ambient row of that fingerprint), with
  `label_at_start` as fallback. It never uses the current ambient snapshot, which can point to
  another home.
- AC-37: UI and docs state that Ptah does not detect a key replaced outside Ptah.

### C9 Usage, quota owners, stale drop

- Electron idle profile: `profileForHome` (`codex-runtime-composition.ts:491-497`) builds a
  profile from `CodexHomeRegistry.resolve` when no live session owns the home, instead of
  throwing (AC-17).
- Plan reader: the `openai-codex` entry at `plan-usage.service.ts:258` gets a home callback that
  resolves the owner's home from the registry (`codex-plan-usage.reader.ts:59-75`, R1).
- Probe set: `rateLimits/read` runs only for instances that are signed in with kind `chatgpt`
  (FR-16). Signed-out and wrong-kind homes show status only.
- Owner keys: ChatGPT plan owners keep the identity digest per home
  (`codex-account-identity.ts:20-35`, R1). Two homes on one subscription stay two owners
  (AC-16). `codex-api` spend owner (API-2) = `accountOwnerKey('codex-api', profileId)`, i.e.
  `codex-api#account:<fingerprint>` (`provider-owner.resolver.ts:200-206`); a bare
  `codex-api:<profileId>` fails the owner-key grammar of `quotaOwnerRefFromKey` (`:246-259`).
  The provider part goes through `normaliseOwnerProviderId`, which since #1758 maps through
  `toCatalogueProviderId` (`:232-240`); Codex ids map to themselves
  (`libs/shared/src/lib/providers/claude-connection-ids.ts:11-19`). `ownerForCodexHome(home)`
  already takes a home (`provider-owner.resolver.ts:461-485`). The ambient instance keeps
  today's key unchanged so single-account figures stay equal (AC-41).
- Stale drop (FR-26): each probe captures the R1-A `credential_revision` at start and re-reads it before it
  publishes. A different revision or a live reservation drops the result. The record is shared by both hosts,
  so the rule holds across hosts (AC-34).
- No combined value: the usage view lists rows per instance; no Codex total (G-4, AC-15).

### C10 Harness reads per home

- `codex-user-mcp-servers.ts` and the trust read (`codex-project-trust.ts:103-123`, R1) take the
  launch home from the admitted route (R1-C) (`codexHome` input, `codex-home.ts:33-58` explicit wins, R1). Builder
  stays independent of storage (`codex-lane-config.builder.ts`). Ptah gateway stays inline.
- MCP directory: `mcp-install.service.ts:209-211` (R1) builds one read-only facet per
  `distinctRoots()` entry and labels each row with the instance label and its `config.toml` path
  (FR-21, AC-21). No writer path is called (FR-20, AC-20).

### C11 Analytics and RPC

- Analytics: `codex.source.ts:26,40,73` (R1) becomes one source per distinct physical root;
  composition (`apps/ptah-electron/src/di/phase-2-libraries.ts:327`, `cli-engine/src/lib/container.ts:752`,
  R1) passes `distinctRoots()`. Each record carries the root's `accountRef`. Dedup by fingerprint
  makes a duplicate reference count once. The importer's existing record key applies only to the
  ambient root that claims the legacy key scope; every other root uses the prefixed key. Key rules,
  root record and worker protocol: R1-G only (AC-22). Labels are joined at read time, so relabel
  shows the new label.
- RPC: reuse all `provider:*Account*` methods with `provider` in the Codex ids. The handler
  dispatches Codex providers to `CodexAccountActionsService` and Claude to the existing service.
  New method `provider:renameAmbientAccount` (C1 label). `provider:getAccountStatus` for Codex
  returns kind and readiness reason. Method prefix stays `provider:` so
  `rpc-allowlist.spec.ts` and `rpc-surface.spec.ts` keep passing.

### C12 / C13 Renderer (Electron first)

- C12 Accounts tab: `AccountsTabComponent` (`accounts-tab.component.ts:52,94`) gets
  `provider` as an input. The Codex connection drawer shows one tab per Codex id with add,
  sign in, cancel, sign out, relabel, remove, set default. The ambient row shows its label and
  a rename action, no remove (AC-26). `codex-api` add asks for a key (API-3).
- C13 Pickers: `main-agent-reassign-popover.component.ts` (chat) and the lane cell
  (rename `claude-lane-account-cell.component.ts` to a provider-input cell, `ptah-lane-account-cell`)
  accept the provider; `agent-card-header.component.ts` and `session-list-row.component.ts` look up
  the label for the binding's provider (AC-5). The launch preview shows the label before start.
- Gate: both batches need `ui-ux-designer` output and a visual review in Electron, dark and light.

### Antigravity (out of scope, U-2)

Antigravity keeps one consumer sign-in. R2 showed that `agy --app-data-dir` does not isolate
sign-in: a fresh data dir with an empty `HOME` still signed in through the shared OS keyring, and
`agy logout` clears every profile. R3 rated Google consumer multi-account risk HIGH (Antigravity
Terms cl. 6). So no account model can give one isolated Google identity per instance on official
surfaces. Several Google identities go through `gemini-api` keys (#1732). This plan adds no code
for Antigravity.

## Revision 1 design

This section is the single definition of the items below.

### R1-A Cross-host coordination record (finding 1, D-12 a)

- Purpose: one authority per PHYSICAL Codex home for credential reservations, run leases and the
  credential revision, shared by Electron, cli-engine and benchmarks whatever database they open.
- Location: a separate SQLite file `~/.ptah/state/codex-home-coordination.sqlite`, built from
  `os.homedir()` in each host composition. It does not use `resolvePtahDbPath()`, `PTAH_DB_PATH`,
  the profile (`db-path.ts:11-15,54-64`) or the CLI `userDataPath` (`container.ts:446`). Precedent
  for a fixed per-user Ptah file: `cli-token-vault.ts:28-30` (`~/.ptah/state/gateway-vault.salt`).
  It is not inside a Codex home (D-9 e). Isolated databases stay isolated; only this record is common.
- Key: `route_fingerprint` from `resolveProviderAccountRoute` (`provider-account-route.ts:32-42`).
  The hash covers only the filesystem identity (volume id, file id) and the birth time (`:42`).
  The real path is resolved separately (`realpathSync.native`, `:35`) and is not part of the hash.
  Ambient homes compute it at each use. Two paths to one directory give one key. A replaced
  directory at the same path gives a new key.
- Tables (owned by the coordinator, created with `CREATE TABLE IF NOT EXISTS` and a
  `user_version` check; a newer version refuses with `unavailable-storage`):
  `codex_home_state(route_fingerprint PK, credential_revision INTEGER NOT NULL, updated_at)`,
  `codex_home_reservations(route_fingerprint PK, reservation_id UNIQUE, kind, owner_id, host_pid,
  host_machine, child_pid, created_at)`, `codex_home_leases(lease_id PK, route_fingerprint, run_id,
  host_pid, host_machine, child_pid, credential_revision, acquired_at)`.
- Connection rules: WAL and `busy_timeout = 5000`, as `sqlite-connection.service.ts:102-111`. Every
  write is one `BEGIN IMMEDIATE` transaction.
- Reclaim (D-13 b): a row is reclaimed only when `leaseOwnerGone` (`provider-account-host.ts:92-98`)
  proves LOCAL death: the recorded machine equals `CURRENT_LEASE_HOST.machine` (`:53-56`), the
  host pid is not alive, and the recorded child pid is null or not alive (`:94-97`). A holder on
  another machine, a holder with a null pid or machine, or a live recorded child stays `busy`. The
  coordinator never infers remote death from a local PID check. WAL (`sqlite-connection.service.ts:
  105-111`) proves only local database safety; it is no evidence of cross-machine coordination.
- Manual release (D-13 b): for a home held by a foreign or unknown holder, the accounts UI shows the
  holder (machine, pid, age) and offers "Release lock" behind a confirm dialog. The new method
  `provider:releaseCodexHomeHold { route, holdId, kind: 'reservation' | 'lease', confirm: true }`
  deletes only that one row by its id in one `BEGIN IMMEDIATE` transaction and bumps the revision.
  Without `confirm: true` it refuses. It never deletes a row that this host holds.
- Child ownership: a lease row gets `child_pid` before the run does work. The manager records it
  through `coordinator.recordLeaseChild(leaseId, pid)`. PID source rules (extra round, finding 3).
  Today `whenSpawned` is optional and can give `null` (`codex-app-server-process.ts:288-291`), so
  B5a adds one read-only method `CodexAppServerProcess.spawnedPid(): Promise<number | null>`:
  1. Synchronous spawn: use the direct child `child.pid` when it is a positive safe integer. This
     is the order that `terminate` already uses (`codex-app-server-process.ts:877`,
     `child.pid ?? await child.whenSpawned`).
  2. Off-thread spawn (no `pid` yet): wait for `whenSpawned`. Accept only a positive safe integer.
     The same rule as `spawnedChildPid` (`agent-sdk/src/lib/helpers/child-exit-proof.ts:24-28`);
     B5a copies the rule locally and does not import `agent-sdk`.
  3. Work waits for the PID: `initialize` and every `account/*` request start only after
     `spawnedPid()` gives a valid PID and the manager has recorded it.
  4. Failed spawn is a separate path: `null`, a rejected `whenSpawned`, or a non-integer value ->
     no `recordLeaseChild`, the start fails (`observeExit` stays as at `:289-291`), and the lease is
     released at release point 1 (R1-C). It is never recorded as a live child.
  Tests (B5a): synchronous spawner with `pid` -> PID recorded before the first `initialize` write;
  off-thread spawner whose `whenSpawned` resolves later -> no stdin write before it resolves;
  `whenSpawned` gives `null` or rejects -> start fails, no `recordLeaseChild`, lease released.
- Reservation: reclaim proven-dead local holders first (rule above). Refuse `busy` when
  any reservation or live lease holds the key. Insert the reservation and increment
  `credential_revision`. Kinds: `sign-in`, `sign-out`, `api-key`, `device-auth`, `slot-key-push`.
  The Claude store kinds stay unchanged (`provider-account.store.ts:521,524`); Codex does not use
  the main operations table.
- Release: commit or cancel deletes the row only when `reservation_id` matches, and increments the
  revision again. A completion whose reservation is gone or whose revision moved is dropped (stale).
- Lease (D-13 b): `acquireLease({ routeFingerprint, expectedRevision, runId, owner })` runs in one
  `BEGIN IMMEDIATE` transaction. It refuses `busy` when a reservation holds the key. It refuses
  `stale-revision` when the current revision is not `expectedRevision` (the revision that the
  admission checks read). Else it inserts the row and returns `leaseId`. Several leases per home
  are allowed (two chats on one account). Release deletes only the row with that `leaseId`.
  Proven-dead local holders are reclaimed as above.
- Stale results: a status, probe or cache value carries the revision read at its start. It is
  published, written to a cache or reused only when the revision is unchanged AND no reservation
  exists at publish time. A probe started during a mutation is dropped because release bumps again.
- Status reads (`account/read`, `rateLimits/read`) never change the revision.
- Failure: cannot create the directory, open, migrate or commit -> `unavailable-storage`. Every
  credential change and every launch that needs a lease is refused with a clear message. No
  fallback to the main database or to an unlocked path.
- Registration (D-13 a): every host that can launch Codex registers the coordinator and
  `CodexAccountAdmissionService`, whether or not it registers the account store. Electron passes the
  file path in `codex-login-composition.ts` (B6b); cli-engine and the benchmark (which uses the
  cli-engine container) pass it in `container.ts` (B12). `register-providers.ts` (B4b) registers
  the coordinator outside the account-store branch; the store is an optional dependency of the
  admission service. A Codex launch with no coordinator registered is refused
  (`unavailable-storage`). "No account store" (FR-15) changes only which selections are allowed
  (R1-B step 1); it never removes the lease.
- Location in code: new `libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.ts`,
  token `AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_COORDINATOR`. The host passes the file path.
  Factory (verified by the orchestrator): no DI token exists for the database factory.
  `SqliteConnectionService` holds a private `factory` defaulting to `defaultBetterSqlite3Factory`
  (`sqlite-connection.service.ts:137,873`). The package index exports only the type
  `SqliteDatabaseFactory` (`persistence-sqlite/src/index.ts:11-16`). The coordinator takes a
  `SqliteDatabaseFactory` constructor argument; B11h (round 6: before B4c and B4b) adds
  `defaultBetterSqlite3Factory` and `CodexUsageScopeRepository` to the `persistence-sqlite` index
  exports so each host composition passes the factory and B4c can import the repository. `auth-providers`
  already imports `@ptah-extension/persistence-sqlite` (`provider-account.store.ts:3`), so no new
  dependency edge.
- Rejected: (1) shared main database (fails for different profiles or `PTAH_DB_PATH`, review 1);
  (2) JSON record under `withFileLock` of `harness-sync` (`file-lock.ts:17-33`): age-based stale
  break can take a slow live holder's lock and needs a new auth-providers -> harness-sync edge;
  (3) the kernel lock of `worker-runtime` (`file-lock.ts:32-39`): `worker-runtime` imports
  `rpc-handlers` (`worker-capabilities.ts:4`), which depends on `auth-providers`: a cycle.
- Main database keeps labels, selections, last picks, bindings and evidence only.

### R1-B Selection and admission (finding 2, D-12 b)

- Storage: the existing `provider_account_selections` row of `(workspace, provider, scope)` holds
  the MARKED DEFAULT only; only "Mark default" writes it (`provider-account.service.ts:298-306`
  pattern). A new table `provider_account_last_picks(workspace_root, provider, scope, account_ref,
  updated_at, PK(workspace_root, provider, scope))` (0095, additive) holds the remembered pick. A
  new method `provider:rememberAccountPick` writes it. Removal clears both (store `:386` pattern).
- The last pick is a UI pre-selection only. The renderer shows it before launch and sends it as an
  EXPLICIT selection. Admission never reads it.
- Ambient row: `provider_account_ambient_routes` is keyed by `route_fingerprint` (not `family`):
  `(route_fingerprint PK, canonical_path, registered_provider TEXT NOT NULL, label, label_revision,
  updated_at)`. The row is created only after a successful `account/read` on that home:
  `chatgpt` -> `openai-codex`; `apiKey` -> `codex-api`; signed out -> `openai-codex` (D-9 c). No
  NULL registration. Two hosts with different ambient homes on one database get two rows.
- One admission path: `CodexAccountAdmissionService.admit(request)` in `auth-providers`. Callers:
  chat resolver (`workspace-provider-profile-resolver.ts:254-255,324`), lane manager through the
  port, schedules, benchmarks. Order:
  0. No coordinator registered or coordinator unavailable -> refuse `unavailable-storage` (D-13 a).
  1. No account store registered (benchmark, isolated CLI; FR-15): an explicit named selection is
     refused with the new code `named-unavailable` and the requested reference; it is never
     replaced by ambient. Omitted or `ambient` -> the ambient home, with the same checks and the
     same ambient lease as any other launch (D-13 a).
  2. Explicit named or `ambient`: run the home check and `account/read` (kind check) on that home.
     Removed, signed out, wrong kind, home mismatch or coordinator failure -> refuse with the label.
  3. Omitted: marked default for the scope -> same checks; a default whose kind is not confirmed by
     this read is refused (`unconfirmed-default`), never replaced. No marked default -> ambient if its
     confirmed registration equals the provider; else `selection-required`.
  4. Store registered but any read fails -> refuse `unavailable-storage`. No ambient fallback.
  5. Lease (D-13 b): `acquireLease` with `expectedRevision` = the revision read before steps 2-3
     (and before the resume check of R1-D). `stale-revision` -> run steps 2-5 once more; a second
     `stale-revision` or `busy` -> refuse `busy` with the label. No spawn happens without a lease.
- Preview binding (D-13 c, G-1, `task-description.md:151`): `provider:previewAccountAdmission`
  runs steps 0-4 without a lease and returns `{ accountRef, label, expectedRevision }`.
  `accountRef` is the stable non-secret reference (`{ kind: 'ambient' }` or
  `{ kind: 'named', profileId }`); `expectedRevision` is the R1-A credential revision of that home.
  The chat start sends `expectedAdmission: { accountRef, expectedRevision }`. Admission then admits
  exactly that `accountRef` (as an explicit selection) and uses `expectedRevision` in step 5. It
  never resolves the default again. A changed default after the preview does not change the run.
  A moved revision or a now unusable account -> refuse `preview-stale`; the renderer previews
  again and shows the new label before any start. Lane and CLI starts: admission runs before
  spawn and the lane start event carries the label before the child starts (FR-12a); errors carry
  the label.
- Chat start path (extra round, finding 1). Today the chat start carries only the selection:
  `ChatStartParams.accountSelection` (`rpc-chat.types.ts:150-155`); the schema validates only that
  field and passes other fields through unchecked (`chat-rpc.schema.ts:69-80`); `chat:start` sends
  only workspace and selection to the gate (`chat-session.service.ts:1279-1282,4228-4235`); and the
  gate looks up Claude bindings only, refuses a non-Claude binding (`wrong-provider`) and returns
  nothing for a non-Claude provider (`chat-slash-command-router.service.ts:139-147,154-161`).
  Changes (batches B7c and B7d):
  - Contract (B7c): `ChatStartParams` gets `expectedAdmission?: { accountRef; expectedRevision }`,
    the same shared type that `provider:previewAccountAdmission` returns (B1). The schema
    validates it strictly: `accountRef` is `{ kind: 'ambient' }` or `{ kind: 'named', profileId }`;
    `expectedRevision` is a non-negative safe integer; unknown keys are refused. When both fields
    are present, a named `accountSelection` with another `profileId`, or an ambient selection with
    a named reference, is refused as `conflict`.
  - Gate (B7d): `chat:start` passes `expectedAdmission` and the session id to the gate. The gate
    branches once on the provider of the workspace route. Claude: the code at `:133-165` stays as
    it is, and `expectedAdmission` is ignored. Codex, new start: the gate calls the Codex admission
    port (B4a) with the selection and `expectedAdmission` (R1-B steps 0-5). It never resolves the
    default itself and never returns "no selection" for Codex. Codex, resume (`sessionId` set): the
    gate calls the R1-D execution check, then `acquireLease` with `expectedRevision` = the saved
    revision snapshot of the evidence row (R1-D). It does not call the Claude lookup at `:139-140`
    and does not refuse `wrong-provider` for a Codex binding.
  - The gate returns the admitted route and the `leaseId`. `chat-session.service.ts` keeps the
    `leaseId` for the session and releases it by id when the chat Codex process ends or the start
    fails after admission. Assumption: the chat Codex session has an end hook in
    `chat-session.service.ts`; B7d confirms with `ptah_code_search_symbols "codex chat session
    exit"` before the edit and stops if the hook is outside its write set.
  - Assumption: the gate can tell a Codex workspace route from `activeProvider`
    (`chat-slash-command-router.service.ts:161` reads `resolveActiveAuthForPath(...).authMethod`).
    B7d checks with `ptah_grep authMethod` in that file; if the Codex value is not visible there,
    the lane stops and reports.
  - Tests through chat RPC (B7c schema spec, B7d gate spec): preview A, then default changed to B,
    then start with `expectedAdmission` A -> A runs; stale revision -> `preview-stale`, no spawn;
    valid named Codex resume -> R1-D passes, lease taken with the saved snapshot, no
    `wrong-provider`; a malformed `expectedAdmission` -> schema refusal; Claude start and resume
    specs unchanged and passing.
- Schedules (G-1..G-3): Codex cron jobs cannot be saved today. `cron-job.service.ts:65-66,288-307`
  rejects a provider with no background route (Codex). This task keeps that rule; no schedule
  persistence changes. The AC-12 schedule case is the existing save refusal (no new writer).
  Retries and limit resets reuse the route and lease of the run; they never call `admit` again
  (AC-12, AC-13, AC-14).
- Tests (B7a): marked A + last pick B -> omitted start uses A, picker pre-selects B; cold start (no
  ambient row) reads `account/read` first; no store + omitted -> ambient with a lease; no store +
  explicit named -> `named-unavailable`, no spawn; no coordinator -> refuse; store present + read
  failure -> refuse; wrong kind -> refuse (AC-28 e1); three omitted starts use the same default;
  default changed between preview and start -> the previewed account runs; revision moved between
  preview and start -> `preview-stale`; credential mutation between the checks and `acquireLease`
  -> `stale-revision`, no spawn on the old checks; retry after limit never calls `admit` again.

### R1-C Lane route threading (finding 3)

- One port method: `CodexAccountAdmissionPort.admitCodexRoute(request)` (Contracts).
- Manager: `laneAccountAdmission` (`agent-process-manager.service.ts:1110-1116`) returns a union:
  Claude request as today, or for `cli === 'codex'` the captured `CodexAdmittedRoute`. `runSdk`
  passes it as `:1576-1578` passes the Claude field.
- Typed option (D-13 d): `ClaudeCliCommandOptions.accountAdmission` belongs to Claude only
  (`cli-adapter.interface.ts:139-145`); `CliCommandOptions` (`:180`) carries only the binding
  fields (`:39-42`); the Codex adapter takes `CliCommandOptions` (`codex-app-server-lane.adapter.ts:
  481`). B8a adds `CodexCliCommandOptions extends CliCommandOptions { readonly codexAccount?:
  CodexLaneAccountOption }` in `cli-adapter.interface.ts`, with `CodexLaneAccountOption =
  { provider: 'openai-codex' | 'codex-api'; accountRef: CodexHomeRef; route: CodexAdmittedRoute }`.
  `runSdk` of the Codex adapter takes `CodexCliCommandOptions`.
- Source of the provider id: `ProviderAccountSelection` carries no provider
  (`provider-account.types.ts:251-254`), and `SpawnAgentRequest.accountSelection` is documented as
  Claude only (`agent-process.types.ts:684-691`). The provider id comes from the lane connection,
  not from the selection: `cli: 'codex'` -> `openai-codex`. B8a also maps the #1732 `codex-api`
  connection to `codex-api`; that branch is inert until #1732 adds the connection, and API-1 only
  tests it (Assumption: #1732 exposes the connection id on the spawn request; checked at the D-5
  re-check; if it does not, the D-5 re-check stops API-1 and reports). Omitted: provider from the connection, selection
  `omitted`. Explicit: `accountSelection` from the request plus the same connection provider.
  B1b updates the doc comment at `agent-process.types.ts:684-691` (no shape change; A-14 stays: no
  new wire field).
- Launch checks get the admitted home: inside `runSdk`, the credential check calls
  `checkCredentials(route.codexHome)` (`codex-app-server-lane.adapter.ts:337-356`), and
  `readAccountStatus` (`:358-362`) receives that home. Ambient detection stays separate: `detect()`
  (`:310`) and `ensureTokensFresh()` (`:333-335`) keep `this.home()` and the `resolveCodexHome()`
  fallback (`:362`). They report CLI install and ambient state only; they are never a launch check
  for a named run.
- Profile resolvers: both receive the same `options` (`:489-492`). Electron
  (`apps/ptah-electron/src/di/codex-lane-composition.ts:145-146`) and cli-engine
  (`codex-lane-runtime-composition.ts:154-156,175`) set `normalizedHome` from
  `options.codexAccount.route.codexHome`, else from the env home as today (ambient lease only). cli-engine keeps its
  empty-override refusal (`:129-144`).
- The same captured route feeds trust and MCP reads (`:498-501`), the background runner, retries and
  resume (resume takes the route from evidence, R1-D). Nothing re-admits inside one run.
- Leases (D-13 b): `admitCodexRoute` acquires the R1-A lease (R1-B step 5) for ambient and named
  runs. The lease lives until the run really ends, not until `spawn` returns: the manager returns
  the tracked handle at `agent-process-manager.service.ts:1701-1722`, before the child completes
  (`sdkHandle.done` callbacks at `:2196` and `:2260-2264`). Release points, each by `leaseId`:
  (1) start failure before the handle is tracked; (2) `sdkHandle.done` settles (resolve or reject)
  and `handleExit` runs; (3) host stop after the child exit is confirmed. A kill releases only at
  (2). No spawn-level `finally` releases a lease. Chat runs release at the end of the chat
  session process (owner and Assumption in R1-B "Chat start path", batch B7d).
- Tests (B8a/B8b): Electron and cli-engine each spawn two lanes with different selections; assert
  child `CODEX_HOME` and label; a failed start releases the lease; a retry keeps the route; the
  lease is still held after `spawn` returns and until `done` settles; a sign-in on that home
  during the run gets `busy`; host death with a live recorded child -> not reclaimed; the PID is
  recorded through `spawnedPid()` for a synchronous and an off-thread spawn, and a failed spawn
  (`null` PID) releases the lease without a child record (R1-A PID source rules); both
  provider ids go through the real manager entry (`openai-codex` in B8a; `codex-api` in API-1).

### R1-D Resume and history lookup (finding 5)

- Evidence row (`provider_account_codex_run_evidence`) stores `canonical_path` (backend only),
  `route_fingerprint`, `provider`, `profile_id`, `credential_kind`, `identity_hash`,
  `credential_revision`, `label_at_start`. `credential_revision` here is a saved snapshot: a copy
  of the R1-A live counter, read once when the run starts. The row never updates it. The live
  counter itself exists only in the R1-A coordination file.
- History reads the sessions tree at the retained `canonical_path` of the run. A removed profile is a
  tombstone (`removed_at`, store `:384`) and its evidence row stays, so history still resolves.
- Physical identity before any read (AC-38): before history or execution reads the retained
  `canonical_path`, recompute `resolveProviderAccountRoute` on it and compare with the stored
  `route_fingerprint`. Missing path or another fingerprint (a replacement directory) -> no read;
  history shows "unavailable" with the label; never search another home.
- Execution check: the profile must be live. A tombstoned profile (`removed_at` set) allows history
  only; execution is blocked with the label (AC-19), even though removal keeps its home and
  credentials. Then the fingerprint must match, `account/read` must match kind and identity hash,
  and the R1-A revision must equal the stored one. Else block with the label.
- Older ambient runs (no evidence row): reuse Electron's saved-home check
  (`codex-runtime-composition.ts:656-665`): history and execution only when the saved normalized home
  equals today's ambient home; else `homeMismatch` as today. CLI runs follow the same rule.
- Never search another home on failure. Duplicate thread ids in two homes resolve by path only.
- Tests (B7b, B8b): relabel then resume; removed profile -> history shows, resume execution is
  blocked (AC-19); directory replaced at the retained path (new birth time) -> no history read;
  changed `CODEX_HOME` override blocks old ambient runs; same thread id in A and B shows only A
  (AC-19, AC-36, AC-38).

### R1-E Owners, lane debit, idle reads (finding 6)

- ChatGPT owner discovery and lane debit bind to the selected home in B9b, before API-2:
  `lane-owner.resolver.ts:128-129,162-164` and `plan-limit-owner-discovery.service.ts:217-219,657-661`
  take the run's `CodexAdmittedRoute` (home + revision) instead of the single default owner; the
  single cached owner becomes a map keyed by fingerprint.
- CLI idle reads: cli-engine passes a real usage reader instead of `usage: null`
  (`codex-lane-runtime-composition.ts:365`), and `register-providers.ts:87-93` keeps the null default
  only for containers without Codex; both hosts register `CodexAccountUsageClient`.
- Cache: `codex-account-usage-client.ts:495-500` reuses a cached value only when its stored revision
  equals the current R1-A revision; `:543-547` writes the cache only under the same check.
- Tests: two homes on one subscription keep two owners and no cross debit (AC-16); warm cache in CLI,
  Electron signs out A, CLI reuse is refused (AC-34).

### R1-F Renderer usage and MCP surfaces (finding 8, G-5)

- Usage view and MCP directory rows show the instance label (AC-5, AC-21); usage view model has no
  total, remaining or balance across Codex accounts (AC-15, G-4); single-account screens keep their
  figures (AC-41). Owners: B14c1 (history rows), B14c2 (plan-limit tile, MCP directory), B14c3
  (usage dashboard rows).

### R1-G Analytics account reference (finding 7)

- `ReconciliationSources.listCodexRoots` (`usage-reconciliation.types.ts:67`) returns
  `{ root, accountRef }` entries, one per distinct fingerprint, from `CodexHomeRegistry.distinctRoots()`
  in both hosts (`container.ts:752`, `phase-2-libraries.ts:327`). `accountRef` is a stable
  non-secret id: `ambient` for the ambient home (existing keys unchanged), else `profileId`.
- Collector event key: `codex:${threadId}:0:${lineOffset}` stays for `ambient`
  (`codex-rollout-usage.reader.ts:171`); named roots use `codex:${accountRef}:${threadId}:0:${lineOffset}`.
- Report dedup (`usage-summary.service.ts:395`), ledger matching (`:528-536`,
  `provider-turn-queries.ts:194-215`) and model lookup take `accountRef`. The ledger records it
  in the turn-to-account table below, not in `session_usage_turns`.
- Ledger account table (extra round, finding 2). Today no ledger row maps a turn to an account:
  the insert at `session-stats-repository.ts:305-311` has no such column, and the match at
  `provider-turn-queries.ts:200-213` finds live `codex-checkpoint` and `cli-lane` rows by thread
  id only. So a live turn in A can hide an imported turn in B with the same thread id.
  - Table `session_usage_turn_accounts(session_id TEXT NOT NULL, producer TEXT NOT NULL,
    event_key TEXT NOT NULL, account_ref TEXT NOT NULL, PRIMARY KEY (session_id, producer,
    event_key))` in session-store migration S0014 (Data and migration). The key is the existing
    turn identity: the primary key of `session_usage_turns` without `model_id`
    (`session-store-migrations.ts:68`), because one turn has one account for all its model rows.
  - Contract: `SessionUsageContribution` gets optional `accountRef?: string` in both definitions
    (`platform-core/src/interfaces/session-usage-sink.interface.ts:33` and the schema
    `sessionUsageContributionSchema`, which ends at `session-stats-repository.ts:61`; 1..128
    chars). The repository write that inserts the turn
    rows (`session-stats-repository.ts:302-311`) upserts the account row in the same transaction.
  - Legacy ambient rule: a turn with no account row belongs to the legacy owner (the one ambient
    fingerprint that holds the legacy key scope, "Usage reference resolver" below). Writers write
    no row only when `accountRef` is `'ambient'` (the legacy owner) or absent (an older caller
    without the resolver). Every other home writes its row (`profileId` or
    `ambient:<fingerprint>`). Existing rows, keys and figures stay unchanged (AC-41).
    The match reads `COALESCE(a.account_ref, 'ambient')` through a `LEFT JOIN` on
    `(session_id, producer, event_key)`.
  - Usage reference resolver (round 4, Gate 2 item 1). One resolver,
    `CodexUsageRefResolver.resolve({ routeFingerprint, profileId })` in
    `auth-providers/src/lib/providers/codex/codex-usage-ref.resolver.ts` (new, B4c), gives the
    `accountRef` for chat, lane and import alike:
    - Named home -> `profileId`.
    - Ambient home -> claim the legacy owner, then `'ambient'` when this fingerprint is the
      owner, else `'ambient:' + routeFingerprint`.
    - Claim authority (round 5): the SESSION LEDGER database (`sessions.sqlite`), not the main
      database and not the account store. Reason: `PTAH_DB_PATH` (`db-path.ts:54-64`) and
      `PTAH_SESSIONS_DB_PATH` (`session-store-db-path.ts:20-31`) are independent, so two main
      files can share one ledger; and the account store is optional (no-store CLI). The table
      `codex_import_key_scope` is created by session-store migration S0014 (B11e). The new
      repository `CodexUsageScopeRepository`
      (`persistence-sqlite/src/lib/session-store/codex-usage-scope.repository.ts`, B11h) runs one
      `INSERT INTO codex_import_key_scope(route_fingerprint, legacy_keys, claimed_at)
      SELECT ?, 1, ? WHERE NOT EXISTS (SELECT 1 FROM codex_import_key_scope WHERE legacy_keys = 1)`
      plus `INSERT OR IGNORE` of the caller's row with `legacy_keys = 0`, and a read of the owner
      row, in one transaction. `registerSessionStoreServices` constructs it and registers it by
      class (`register-session-store.ts:62-64` pattern), so every host that has a ledger has the
      claim, with or without the account store. The first ambient fingerprint resolved on that
      ledger wins and stays the owner for good: no release, no re-claim, no reassignment on host
      removal. The first call is
      normally the ambient registration in R1-B (after `account/read`), but every caller runs the
      same claim, so the order of chat, lane and import does not matter (live usage first is
      covered). Other ambient fingerprints are recorded with `legacy_keys = 0`.
    - The resolver keeps an in-process memo per fingerprint only after a committed claim read.
      The database row is the authority; a restart returns the same value.
    - Failure: a ledger error -> admission refuses `unavailable-storage` (chat and lane, R1-B
      step 0); the importer skips that root for this pass with a logged diagnostic and never
      imports under a guessed reference. A missing account store is NOT a failure: the resolver
      depends only on the ledger repository, so an ambient CLI launch without the account store
      still gets its reference.
    - Callers: admission (B7a) puts the result on `CodexAdmittedRoute.usageRef` (Contracts), so
      chat and lane read the value admitted for that run. Root listing (`listCodexRoots`, B11b in
      Electron `phase-2-libraries.ts`, B12 in `cli-engine/src/lib/container.ts`) resolves each
      distinct root through the same resolver.
    - The earlier pairing assumption (main database and ledger one-to-one) is withdrawn (round 5):
      the claim and the turn rows live in the same ledger, so the invariant holds whatever main
      database a host opens.
  - Writers: live chat turns: `checkpointTurnContribution`
    (`agent-sdk/src/lib/session-metadata-store.ts:345-351,416-422`) sets `accountRef` from its
    `CodexUsageAttribution` input (B11f) for every billing mode; `ownerKey` stays API-key only
    (`:418-420`). Producer (Verified, round 4): `CodexUsageAttribution` has only `billingMode` and
    `ownerKey` (`agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts:89-93`); the
    adapter builds it at `codex-chat-adapter.ts:1091-1097` from the session fields set by
    `publishSession` (`:744-765`, called at `:571-579`), which come from the host port result
    (`resolveBilling`, `:114-121`). Contract (round 5, replaces the earlier billing-result path and
    its Assumption): `resolveBilling` takes only context, home and signal
    (`codex-chat-adapter.ts:114-121,652-671`) and its result replaces the prepared fallback at
    `:484-486`, so it cannot carry a session-specific value. Instead: (1) B7a puts the admitted
    `usageRef` on the resolved execution that `workspace-provider-profile-resolver.ts` returns,
    and B7d keeps that execution for both start and resume; (2) the execution reaches the host
    `profile()` through `chat-runtime-profile.service.ts:144-153` and
    `codex-chat-host-ports.ts:380-386`; B11g returns `usageRef` there, next to the prepared
    profile; (3) B11f stores it as its own session field when the session is prepared or opened,
    independent of billing: a billing result never sets or clears it. Path: admitted route
    `usageRef` -> resolved execution (B7a/B7d) -> host `profile()` (B11g) -> adapter session field
    (B11f) -> `persistUsage` attribution `accountRef` -> checkpoint writer. Lane turns:
    `recordLaneUsageOutcome`
    (`cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:224-234`) sets it from the
    admitted lane route `usageRef` (B11b). Assumption: the lane `info` there carries the route that
    B8a threads; B11b checks with `ptah_grep codexAccount` in that file and stops if not. Imported
    turns: the collector sets it from the root `accountRef` (B11b, `codex-rollout-usage.reader.ts`).
  - Match: `hasWorkspaceCodexRun(workspaceKey, nativeThreadId, accountRef, fromMs, untilMs)` adds
    `COALESCE(a.account_ref, 'ambient') = ?` to both arms of the query
    (`provider-turn-queries.ts:200-213`). The lookup cache key at `usage-summary.service.ts:530`
    adds the contribution `accountRef` (`'ambient'` when absent), and the call at `:536` passes it.
  - Tests: provider-turn-queries spec (B11e): a live `codex-checkpoint` row with account A and a
    legacy row with no account row; the match for A is true, for B false, for `'ambient'` true only
    for the legacy row. Usage-summary spec (B11d): live turn in A, plus imported turns in A and B
    with equal thread ids -> A counted once, B kept. Round 4 case (G-4, AC-43): ambient A holds the
    legacy scope; a live turn in ambient B (`accountRef = 'ambient:<fp B>'`, account row written);
    then imports from A (legacy key, no row) and B (prefixed key, `ambient:<fp B>`) with equal
    thread ids -> B counted once, A kept. Resolver spec (B4c): first claim wins and persists across
    a new resolver instance; a second ambient fingerprint gets `ambient:<fp>`; live-first and
    import-first orders give the same values; named -> `profileId`; ledger error -> no value.
    Round 5 cases: two main database files (different `PTAH_DB_PATH`) that share one ledger ->
    exactly one legacy owner (B11h repository spec with two repository instances on one ledger
    file); restart -> same owner; ambient CLI launch with no account store -> reference resolved
    (B4c, B12). Adapter cases (B11f/B11g): two concurrent sessions opened with different
    `usageRef` values keep their own; a billing result without an owner key keeps the session
    `usageRef`.
- Root record and worker protocol (D-13 e). Today the roots are plain strings at every step:
  `listCodexRoots(): Promise<readonly string[]>` (`usage-reconciliation.types.ts:67`,
  `usage-reconciliation.service.ts:492-494`); Electron forwards them at `usage-import-start.ts:85`;
  the worker schema accepts only absolute strings (`usage-import-worker-protocol.ts:14-27`) for
  both `init` and `roots` (`:39-44`); the client keys roots by the string lists
  (`usage-import-worker-client.ts:71,314`); the worker runtime stores them
  (`usage-import-worker-runtime.ts:106,140,157`); the repository passes only workspace, thread and
  time (`session-stats-repository.ts:200-201`). Changes:
  - New type `CodexImportRoot = { root: string; accountRef: string; routeFingerprint: string }`.
    `root` stays a separate absolute path; `accountRef` is the non-secret reference.
  - Worker schema: `codexRoots: z.array(z.union([absolutePath, codexImportRootSchema])).max(64)`,
    `accountRef` 1..128 chars, `routeFingerprint` lower-case hex. A plain string is normalized to
    `{ root, accountRef: 'ambient', routeFingerprint: '' }` (old hosts and old messages stay
    valid). Same schema for `init` and `roots`. The client root key includes `accountRef`.
  - `listCodexRoots()` returns `readonly CodexImportRoot[]`. Reconciliation lists files with
    `root` and passes `accountRef` to the collector for each file of that root. The collector
    sets it on the contribution, and the repository writes it to `session_usage_turn_accounts`.
    `hasWorkspaceCodexRun(workspaceKey, nativeThreadId, accountRef, fromMs, untilMs)` and
    `provider-turn-queries.ts:194-215` match on it (Ledger account table above).
  - Key scope (D-13 e, ambient rows at R1-B): the first ambient fingerprint resolved on a
    database (any of chat, lane, import; "Usage reference resolver" above) claims the legacy scope
    in the new table `codex_import_key_scope(route_fingerprint PK, legacy_keys INTEGER NOT NULL,
    claimed_at)` (B11e, session-store S0014 in the ledger database, round 5; one
    `INSERT ... WHERE NOT EXISTS` in one transaction through `CodexUsageScopeRepository`, B11h). The table name
    is kept; it governs live and imported usage alike. That root uses `accountRef = 'ambient'` and
    today's keys
    (`codex:${threadId}:0:${lineOffset}`), so a single-home user sees no key change. Another
    ambient fingerprint on the same database uses `accountRef = 'ambient:' + fingerprint` and the
    prefixed key. Named roots use `profileId` and the prefixed key.
- Tests: real worker schema (not a mock) parses old string roots and new records, and rejects a
  relative root inside a record (B11c); equal thread id and offset in two homes give two ledger
  rows and two report rows (B11a, B11b); two distinct ambient homes on one database keep separate
  keys and the first keeps the legacy key (B11b); duplicate root counted once; two imports per host
  add zero; relabel shows the new label; all-provider totals keep per-account rows (D-10).

### R1-H Credential mutations (finding 4, D-12 c)

- Every mutation goes through home check + R1-A reservation + revision bump: RPC sign-in, cancel,
  sign-out, API key sign-in, the ambient device flow (`codex-login.service.ts:211-216`) and the
  slot-owner key push (`api-key-methods.ts:205-210,237-243`).
- Device flow: kept for the ambient home only (user decision U-6). It reserves `device-auth`, runs
  the CLI as today, then runs `account/read` on the home and releases. Approved FR-5 exception, not
  removed.
- Slot-owner push: reserves `slot-key-push` on the default home; `busy` returns the existing fixed
  sentence and keeps the stored key (store first, push second, as today).
- Tests (B5): status between start and resume does not bump; device flow vs RPC sign-in on one home
  -> `busy`; slot push vs named sign-in on the ambient home -> `busy`; late completion dropped.

## Contracts

Signatures only. Names marked "new" do not exist yet.

```ts
// libs/shared/src/lib/types/provider-account.types.ts (modify)
export const PROVIDER_ACCOUNT_PROVIDERS = ['claude', 'openai-codex', 'codex-api'] as const; // B1 writes both ids (A-15); no API batch edits this file
export type CodexAccountProvider = Extract<ProviderAccountProvider, 'openai-codex' | 'codex-api'>; // new
export type CodexCredentialKind = 'chatgpt' | 'apiKey'; // new
export const PROVIDER_ACCOUNT_RESULT_CODES = [/* existing */, 'selection-required', 'home-mismatch',
  'named-unavailable', 'preview-stale', 'stale-revision'] as const; // B1
export const CODEX_AMBIENT_DEFAULT_LABEL: string; // new, copy from design
export interface ProviderAmbientAccountSummary { // new
  readonly label: string;
  readonly labelRevision: number;
  readonly state: ProviderAccountState;
  readonly kind: CodexCredentialKind | null;
  readonly readiness: 'ready' | 'not-ready';
}

// libs/shared/src/lib/types/rpc/rpc-provider-accounts.types.ts (modify, additive)
export interface ProviderAccountsSnapshot { /* existing */ readonly ambient?: ProviderAmbientAccountSummary; }
export interface ProviderRenameAmbientAccountParams
  extends ProviderAccountWorkspaceTarget, ProviderAccountWriteRequest {
  readonly label: string; readonly expectedLabelRevision: number;
}
export type ProviderRenameAmbientAccountResult = ProviderAccountRpcResult<ProviderAccountCommittedWrite>;
export interface ProviderStartAccountSignInParams { /* existing */ readonly apiKey?: string; } // B1 declares; B6a schema refuses it for every provider until API-1 wires codex-api sign-in through E-1
export interface ProviderStartAccountSignInResult /* existing union */ { readonly authUrl?: string; }
export interface ProviderAccountPreview { // B1, new (D-13 c)
  readonly accountRef: { readonly kind: 'ambient' } | { readonly kind: 'named'; readonly profileId: string };
  readonly label: string;
  readonly expectedRevision: number;
}
export interface ProviderReleaseCodexHomeHoldParams extends ProviderAccountWorkspaceTarget { // B1, new (D-13 b)
  readonly holdId: string; readonly kind: 'reservation' | 'lease'; readonly confirm: true;
}

// libs/backend/auth-providers-tokens/src/lib/codex-account-admission.port.ts (new)
export interface CodexAccountAdmissionRequest {
  readonly provider: 'openai-codex' | 'codex-api';
  readonly scope: ProviderAccountScope;
  readonly selection: ProviderAccountSelection;
  readonly workspaceRoot: string;
  readonly runId: string;
  readonly resume?: { readonly runId: string };
  readonly expectedAdmission?: { readonly accountRef: CodexHomeRef; readonly expectedRevision: number }; // D-13 c
}
export interface CodexAdmittedRoute {
  readonly codexHome: string;          // canonical path; backend only, never on the wire
  readonly routeFingerprint: string;
  readonly profileId: string | null;   // null = ambient
  readonly label: string;
  readonly credentialRevision: number; // R1-A revision
  readonly leaseId: string;            // R1-A lease row; not a reservation id
  readonly usageRef: string;           // round 4: CodexUsageRefResolver value ('ambient' = legacy owner, 'ambient:<fp>', or profileId); non-secret
}
export type CodexAccountAdmissionOutcome =
  | { readonly ok: true; readonly route: CodexAdmittedRoute }
  | { readonly ok: false; readonly code: ProviderAccountResultCode; readonly label?: string };
export interface CodexAccountAdmissionPort {
  admitCodexRoute(request: CodexAccountAdmissionRequest): Promise<CodexAccountAdmissionOutcome>;
  recordRunEvidence(route: CodexAdmittedRoute, evidence: CodexRunEvidence): Promise<void>;
  previewCodexRoute(request: Omit<CodexAccountAdmissionRequest, 'runId' | 'resume' | 'expectedAdmission'>):
    Promise<{ ok: true; preview: ProviderAccountPreview } | { ok: false; code: ProviderAccountResultCode; label?: string }>; // no lease
  recordLeaseChild(leaseId: string, childPid: number): Promise<void>;
  releaseCodexRoute(leaseId: string, reason: ClaudeAccountReservationRelease['reason']): Promise<void>; // deletes only that lease row
}
export interface CodexRunEvidence {
  readonly runId: string;
  readonly kind: CodexCredentialKind;
  readonly identityHash: string | null;
}
export const CODEX_ACCOUNT_ADMISSION: unique symbol; // Symbol.for token in tokens.ts

// libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts (new)
export interface CodexBoundHome {
  readonly provider: CodexAccountProvider;
  readonly profileId: string | null;
  readonly label: string;
  readonly canonicalPath: string;
  readonly routeFingerprint: string;
  readonly credentialRevision: number; // R1-A revision
}
export type CodexHomeRef =
  | { readonly kind: 'ambient' }
  | { readonly kind: 'named'; readonly provider: CodexAccountProvider; readonly profileId: string };
export interface CodexHomeRegistry {
  resolve(ref: CodexHomeRef): CodexBoundHome;                    // throws ProviderAccountStoreError
  list(provider?: CodexAccountProvider): readonly CodexBoundHome[];
  distinctRoots(): readonly CodexBoundHome[];                    // one per routeFingerprint
  currentEpoch(routeFingerprint: string): number;
}

// libs/backend/codex-runtime/src/lib/codex-account-login-client.ts (modify)
export type CodexChatgptLoginStart =
  | { readonly ok: true; readonly loginId: string; readonly authUrl: string; readonly completion: Promise<CodexAccountLoginResult> }
  | { readonly ok: false; readonly code: 'home-mismatch' | 'unavailable' | 'timeout' };
export interface CodexAccountLoginClient {
  startChatgpt(codexHome: string, signal: AbortSignal): Promise<CodexChatgptLoginStart>;
  cancel(loginId: string): Promise<void>;
  loginWithApiKey(home: string, apiKey: string): Promise<CodexAccountLoginResult>; // existing, codex-account-login-client.ts:64-70
  logout(codexHome: string): Promise<CodexAccountLoginResult>;                     // existing
}
export function assertInitializedHome(expected: string, reported: string | undefined): void; // new

// libs/backend/auth-providers/src/lib/accounts/codex-account-actions.service.ts (new)
export interface CodexAccountActions {
  readStatus(ref: CodexHomeRef): Promise<ProviderAccountActionResult & { readonly kind: CodexCredentialKind | null }>;
  startChatgptSignIn(ref: CodexHomeRef, requestId: string): Promise<ProviderStartAccountSignInResult>;
  cancelSignIn(ref: CodexHomeRef, operationId: string): Promise<ProviderAccountActionResult>;
  signOut(ref: CodexHomeRef, requestId: string): Promise<ProviderAccountActionResult>;
  releaseHomeHold(ref: CodexHomeRef, holdId: string, kind: 'reservation' | 'lease'): Promise<ProviderAccountActionResult>; // B5b, D-13 b
}
// libs/backend/auth-providers/src/lib/accounts/codex-api-sign-in.ts (new, API-1 only; B5b does not edit for API)
export interface CodexApiSignIn {
  signInWithApiKey(ref: CodexHomeRef, apiKey: string, requestId: string): Promise<ProviderAccountActionResult>;
}

// libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts (modify)
list(provider: ProviderAccountProvider): readonly StoredProviderAccount[];
add(provider: ProviderAccountProvider, profileId: string, label: string, directory: string): StoredProviderAccount;
selection(workspaceRoot: string, provider: ProviderAccountProvider, scope: ProviderAccountScope): StoredAccountSelection;
// Claude call sites pass 'claude'; signatures of the Claude admission port stay unchanged.
```

## Data and migration

- New migration `libs/backend/persistence-sqlite/src/lib/migrations/0095_provider_account_codex.ts`,
  static SQL, idempotent (`CREATE TABLE IF NOT EXISTS`), same rules as `0058:1-9`. It adds only
  the tables that R1 defines; the column lists live there and are not repeated here:
  - `provider_account_ambient_routes`: R1-B (key `route_fingerprint`, retained `canonical_path`,
    `registered_provider NOT NULL`, `label`, `label_revision`).
  - `provider_account_last_picks`: R1-B.
  - `provider_account_codex_run_evidence`: R1-D (retained `canonical_path`, `route_fingerprint`,
    `credential_revision` snapshot, `label_at_start`), plus an index on `profile_id`.
- `codex_import_key_scope` is NOT in 0095 (round 5). It is in session-store migration S0014 in the
  ledger database, next to `session_usage_turn_accounts` (B11e; claim repository B11h; R1-G).
- The live credential revision counter, reservations and leases are not stored in the main
  database. They live in the separate per-user coordination file of R1-A, which the coordinator
  creates itself (not 0095). The evidence row holds only a read-only snapshot of that counter,
  taken at run start (R1-D); R1-D compares the snapshot with the live counter.
- Turn-to-account ledger (extra round, finding 2): a new session-store migration
  `S0014_usage_turn_accounts` in `persistence-sqlite/src/lib/session-store/session-store-migrations.ts`
  adds the table `session_usage_turn_accounts`, not migration 0095. Reason: `session_usage_turns`
  lives in `sessions.sqlite`, whose migrations are separate from `ptah.sqlite`
  (`session-store-migrations.ts:4-5,48-69`), and the match query joins in that database
  (`provider-turn-queries.ts:200-213`). The latest version is 13 (`:301`). Columns and rules are in
  R1-G "Ledger account table". Additive only: no ALTER of `session_usage_turns` or of any existing
  table; existing rows and keys are unchanged.
- No ALTER of existing tables. Existing Claude rows are not read-modified-written. The store only
  changes literals to parameters; Claude callers pass `'claude'`.
- The ambient row is created only after a successful `account/read` on that home (R1-B), with the
  initial label. No ambient home data moves (out of scope).
- Credentials: no column holds a key, token, email or path of a credential file. `identity_hash`
  is the existing digest kind. Label and fingerprint only.
- Removal: a profile becomes a tombstone (`removed_at`, `provider-account.store.ts:379-386`),
  selections to it reset to NULL. The home directory stays on disk and is not signed out
  (user decision U-4: keep the folder on removal).
- None of the above deletes user data. No external directory can become a home (user decision
  U-5).

## Batches

Rules for every batch (finding 9, 10, `CLAUDE.md` "Verification commands"):

- Paths are relative to `libs/backend/` unless they start with `libs/`, `apps/`. `X(+spec)` means
  `X` and its adjacent `.spec.ts`; both count. Each batch writes at most 6 files. Each file is in
  exactly one batch, except exception E-1 (Decisions). If a listed spec does not exist, the lane
  creates it; if a Claude caller in the same project must change, the lane stops and reports it.
- Lanes run only `npx jest --config <project>/jest.config.ts --runInBand --coverage=false
  --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`.
- The coordinator alone runs `npm run verify -- --related -p <projects>` and then
  `npm run verify -- -t lint,typecheck -p <projects>`, after the lane stops editing that project.
- Affected Electron checks (`CLAUDE.md` "Product focus"): a batch that changes `shared`,
  `auth-providers`, `auth-providers-tokens`, `rpc-handlers`, `cli-agent-runtime`, `codex-runtime`,
  `usage-analytics`, `persistence-sqlite` or `harness-sync` adds `ptah-electron` to the
  coordinator's projects. A batch that changes `shared` or `libs/frontend` also adds
  `ptah-extension-webview` and runs `npm run verify -- -t typecheck-templates -p
  ptah-extension-webview`. A batch that changes a lib the benchmark loads (`cli-agent-runtime`,
  `codex-runtime`, `auth-providers`, `usage-analytics`) also adds `cli-engine`. The Projects column
  below already lists these.
- UI batches: `Required Skills: angular-developer, angular-frontend-patterns`; the design step
  before them: `Required Skills: ui-ux-designer`; Electron screenshots, dark and light, by
  `visual-reviewer`.

| Batch | Depends on | Write set | Projects | Required Skills | Acceptance |
| --- | --- | --- | --- | --- | --- |
| B1 | #1758 | `libs/shared/src/lib/types/provider-account.types.ts(+spec)`, `.../provider-account.schemas.ts(+spec)`, `.../rpc/rpc-provider-accounts.types.ts(+spec)` | shared, ptah-electron, ptah-extension-webview | none | contract shapes; tuple holds both ids (A-15); codes `named-unavailable`, `preview-stale`, `stale-revision`; `ProviderAccountPreview`; `ProviderReleaseCodexHomeHoldParams` (`confirm: true` required); `apiKey` field declared, no API behavior |
| B1b | #1758 | `libs/shared/src/lib/types/agent-process.types.ts` (doc comment of `accountSelection`, `:684-691`; no shape change) | shared, ptah-electron, ptah-extension-webview | none | comment states Codex lanes take a selection and the provider comes from the lane connection (R1-C) |
| B2 | #1758 | `persistence-sqlite/src/lib/migrations/0095_provider_account_codex.ts(+spec)`, `.../migrations/index.ts` | persistence-sqlite, ptah-electron | none | idempotent; Claude rows unchanged; last-pick and ambient tables (`codex_import_key_scope` moved to session-store S0014, B11e, round 5) |
| B3a | B1, B2 | `auth-providers/src/lib/accounts/provider-account.store.ts(+spec)`, `.../usage-profile-roots.adapter.ts(+spec)` | auth-providers, ptah-electron, cli-engine | none | AC-23 (dir), AC-26; Claude specs unchanged (the legacy usage-scope claim is NOT in the account store, round 5: B11h) |
| B3b | B3a | `.../accounts/provider-account.service.ts(+spec)` | auth-providers, ptah-electron, cli-engine | none | AC-4, AC-36 (label), default vs last pick write split |
| B4a | B3b | `.../providers/codex/codex-home-registry.ts(+spec)`, `auth-providers-tokens/src/lib/tokens.ts`, `auth-providers-tokens/src/lib/codex-account-admission.port.ts`, `auth-providers-tokens/src/index.ts` | auth-providers, auth-providers-tokens, ptah-electron, cli-engine | none | AC-24, AC-40; `CodexAdmittedRoute.usageRef` declared (Contracts) |
| B4c | B4a, B11h | `auth-providers/.../providers/codex/codex-usage-ref.resolver.ts(+spec)` (no registration; B4b registers it, round 5) | auth-providers, ptah-electron, cli-engine | none | round 5: R1-G "Usage reference resolver"; injects `CodexUsageScopeRepository` by class, no account-store dependency; resolver spec cases listed in R1-G tests incl. no-store ambient |
| B4b | B4a, B4c | `.../providers/codex/codex-home-coordinator.ts(+spec)`, `.../providers/register-providers.ts(+spec)` (registers the coordinator AND `CodexUsageRefResolver`) | auth-providers, ptah-electron, cli-engine | none | single writer of `register-providers.ts` before API-1 (E-1 unchanged); resolver registered outside the account-store branch; R1-A matrix (AC-25, AC-33, AC-34 store level); coordinator registered outside the account-store branch (D-13 a); `acquireLease` compares `expectedRevision` atomically; `recordLeaseChild`; reclaim only proven local death; `releaseHold` deletes one row by id and bumps the revision |
| B5a | B4b | `codex-runtime/src/lib/codex-account-login-client.ts(+spec)`, `codex-runtime/src/lib/codex-app-server-process.ts(+spec)` | codex-runtime, ptah-electron, cli-engine | none | AC-2, AC-35; `spawnedPid()` per the R1-A PID source rules (synchronous `child.pid`, else a valid `whenSpawned` value; no `initialize` before it; failed spawn separate), tests for both spawn paths and the failed spawn |
| B5b | B5a | `auth-providers/.../accounts/codex-account-actions.service.ts(+spec)`, `.../providers/codex/codex-login.service.ts(+spec)` | auth-providers, ptah-electron, cli-engine | none | AC-1, AC-7, AC-8, AC-25, R1-H tests; `releaseHomeHold` refuses this host's own rows; no API-key sign-in code (API-1 owns it) |
| B6a | B5b | `rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts(+spec)`, `.../provider-account-rpc.schema.ts(+spec)`, `.../handlers/auth/interactive-login-methods.ts` | rpc-handlers, ptah-electron | none | AC-1, AC-2, AC-4, AC-26, AC-36 at RPC; `provider:previewAccountAdmission` returns `ProviderAccountPreview`; `provider:releaseCodexHomeHold` refuses without `confirm: true`; schema refuses `apiKey`; allowlist spec |
| B6b | B6a | `rpc-handlers/.../auth/api-key-methods.ts(+spec)`, `apps/ptah-electron/src/di/codex-login-composition.ts`, `apps/ptah-electron/src/di/expected-resolvable.ts` | rpc-handlers, ptah-electron | none | slot push reserves (R1-H); Electron registers coordinator + admission service with the coordination file path (D-13 a); `container.smoke.spec.ts`, `rpc-surface.spec.ts` pass |
| B7a | B6b, B4b | `auth-providers/.../accounts/codex-account-admission.service.ts(+spec)`, `.../auth/workspace-provider-profile-resolver.ts(+spec)` | auth-providers, ptah-electron, cli-engine | none | admitted route carries `usageRef` from `CodexUsageRefResolver` (resolver error -> `unavailable-storage`); round 5: the resolved execution returned by `workspace-provider-profile-resolver.ts` carries the admitted `usageRef` for start and resume (R1-G Writers contract); R1-B tests incl. preview binding, admission-gap mutation, no-store rules; AC-9, AC-11, AC-12, AC-13, AC-14 (chat), AC-28 b/c/e1, AC-29, AC-30 (openai-codex); pre-#1732 cases only |
| B7c | B1, B7a | `libs/shared/src/lib/types/rpc/rpc-chat.types.ts`, `rpc-handlers/src/lib/handlers/chat-rpc.schema.ts(+spec)` | shared, rpc-handlers, ptah-electron, ptah-extension-webview, cli-engine | none | `ChatStartParams.expectedAdmission` (R1-B "Chat start path"); strict schema; `conflict` on a mismatched selection; malformed value refused; existing Claude schema cases unchanged; template check per batch rules |
| B7d | B7c, B7b | `rpc-handlers/src/lib/chat/session/chat-session.service.ts(+spec)`, `rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts(+spec)` | rpc-handlers, ptah-electron | none | Codex start through R1-B admission with `expectedAdmission`; Codex resume through R1-D and a lease with the saved snapshot; round 5: the resolved execution with its admitted `usageRef` is kept for both start and resume and reaches `chat-runtime-profile.service.ts:144-153`; lease kept per session and released by id at session end or failed start; Claude path at `chat-slash-command-router.service.ts:133-165` unchanged; chat RPC tests: preview A + default B -> A, stale revision -> `preview-stale`, valid named resume passes; end hook and `authMethod` Assumptions resolved before edit |
| B7b | B7a | `.../accounts/codex-run-evidence.gate.ts(+spec)`, `apps/ptah-electron/src/di/codex-runtime-composition.ts(+spec)` | auth-providers, ptah-electron, cli-engine | none | AC-17 (Electron), AC-19 (removed profile: history yes, execution blocked), AC-37 text, AC-38 (fingerprint re-check before any read of the retained path) |
| B8a | B7b | `cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts(+spec)`, `.../cli-adapters/codex/codex-app-server-lane.adapter.ts(+spec)`, `.../cli-adapters/cli-adapter.interface.ts`, `cli-agent-runtime/src/lib/background-run/codex-background-runner.ts` | cli-agent-runtime, ptah-electron, cli-engine | none | `CodexCliCommandOptions` (D-13 d); provider from the lane connection; launch checks use the admitted home, detection stays ambient; lease held until `done` settles, released by `leaseId` on failed start or confirmed exit; child pid recorded; AC-12, AC-14 (lane), AC-32; `openai-codex` through the real manager entry |
| B8b | B8a | `apps/ptah-electron/src/di/codex-lane-composition.ts(+spec)`, `cli-engine/src/lib/codex-lane-runtime-composition.ts(+spec)` | ptah-electron, cli-engine | none | AC-10, AC-31, AC-19 (lanes) |
| B9a | B7b | `auth-providers/.../quota/plan-usage.service.ts(+spec)`, `.../quota/readers/codex-plan-usage.reader.ts(+spec)`, `.../providers/codex/codex-account-usage.service.ts(+spec)` | auth-providers, ptah-electron, cli-engine | none | AC-15 (backend), AC-17 |
| B9b | B9a, B8a | `codex-runtime/src/lib/codex-account-usage-client.ts(+spec)`, `cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts(+spec)`, `.../limits/plan-limit-owner-discovery.service.ts(+spec)` | codex-runtime, cli-agent-runtime, ptah-electron, cli-engine | none | AC-16, AC-33, AC-34, AC-43 (ChatGPT), no cross debit |
| B9c | B9b | `auth-providers/.../quota/provider-owner.resolver.ts(+spec)`, `.../providers/codex/codex-readiness.reader.ts(+spec)` | auth-providers, ptah-electron, cli-engine | none | owners per home; AC-8 readiness |
| B10 | B8b | `cli-agent-runtime/.../codex/codex-user-mcp-servers.ts(+spec)`, `cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts(+spec)`, `harness-sync/src/lib/targets/mcp/mcp-facet.registry.ts(+spec)` | cli-agent-runtime, harness-sync, ptah-electron, cli-engine | none | AC-20, AC-21 (backend), AC-35 |
| B11a | B4a | `usage-analytics/src/lib/usage-reconciliation.types.ts`, `usage-analytics/src/lib/usage-reconciliation.service.ts`, `usage-analytics/src/lib/usage-reconciliation.spec.ts`, `usage-analytics/src/lib/sources/codex.source.ts(+spec)` | usage-analytics, ptah-electron, cli-engine | none | `CodexImportRoot` through `listCodexRoots`, `listRoots`, file listing and collector input (R1-G); equal thread ids in two homes stay apart |
| B11c | B11a | `usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts(+spec)`, `.../import-worker/usage-import-worker-runtime.ts(+spec)`, `.../import-worker/usage-import-worker-client.ts(+spec)` | usage-analytics, ptah-electron, cli-engine | none | real schema accepts string roots and records for `init` and `roots`; strings normalize to `ambient`; client root key includes `accountRef` (D-13 e) |
| B11d | B11c, B11e | `usage-analytics/src/lib/usage-summary.service.ts(+spec)`, `apps/ptah-electron/src/activation/usage-import-start.ts`, `apps/ptah-electron/src/usage-import/usage-import-worker-composition.ts` | usage-analytics, ptah-electron, cli-engine | none | report dedup by `accountRef`; lookup cache key at `usage-summary.service.ts:530` includes `accountRef` and `:536` passes it; test: live A + imported A and B with equal thread ids -> A counted once, B kept; round 4: A holds the legacy scope, live B (`ambient:<fp B>`), imports A and B with equal thread ids -> B counted once, A kept (G-4, AC-43); Electron forwards records to the worker (`usage-import-start.ts:85`) and back (`usage-import-worker-composition.ts:73`) |
| B11e | B11a | `persistence-sqlite/src/lib/session-store/session-store-migrations.ts(+spec)`, `persistence-sqlite/src/lib/session-store/provider-turn-queries.ts(+spec)`, `persistence-sqlite/src/lib/session-store/session-stats-repository.ts`, `platform-core/src/interfaces/session-usage-sink.interface.ts` | persistence-sqlite, platform-core, ptah-electron, cli-engine | none | S0014 `session_usage_turn_accounts` and `codex_import_key_scope` (round 5; additive, no ALTER); B11e does not edit `session-stats-repository.spec.ts` (D-15: #1732 G-COST uses it); the account-row repository tests are in the NEW file `session-stats-repository.account-ref.spec.ts`, written by B11h; optional `accountRef` on `SessionUsageContribution`; account row written in the turn transaction, none for ambient; `hasWorkspaceCodexRun` takes `accountRef` with the legacy `'ambient'` rule (R1-G "Ledger account table"); existing session-store specs pass |
| B11h | B11e | `persistence-sqlite/src/lib/session-store/codex-usage-scope.repository.ts(+spec)` (new), `persistence-sqlite/src/lib/session-store/register-session-store.ts` (construct, register by class, `RegisteredSessionStore` field), `persistence-sqlite/src/lib/session-store/session-stats-repository.account-ref.spec.ts` (new), `libs/backend/persistence-sqlite/src/index.ts` (round 6: export lines `defaultBetterSqlite3Factory` and `CodexUsageScopeRepository`; single writer of this file) | persistence-sqlite, ptah-electron, cli-engine | none | round 6: the package exports exist before B4c imports the repository and before B4b passes the factory; round 5: legacy-owner claim in the ledger database, one transaction (R1-G "Usage reference resolver"); two repository instances on one ledger file -> exactly one legacy owner; restart -> same owner; account-row repository tests for B11e; no edit to `session-stats-repository.spec.ts` (D-15); `register-session-store.ts` is not in #1732's write set |
| B11b | B11e, B10, B8a, B4b | `cli-agent-runtime/.../codex/codex-rollout-usage.reader.ts(+spec)`, `cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts(+spec)`, `apps/ptah-electron/src/di/phase-2-libraries.ts` | cli-agent-runtime, ptah-electron, cli-engine | none | AC-22 (Electron), AC-41; imported and lane turns set `accountRef` (writers in R1-G); roots and lane routes take `accountRef` from `CodexUsageRefResolver` (one claim per database, any order) |
| B11f | B11e, B7d | `agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts(+spec)`, `agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts(+spec)`, `agent-sdk/src/lib/session-metadata-store.ts(+spec)` | agent-sdk, ptah-electron, cli-engine | none | round 4: `CodexUsageAttribution` gains `accountRef?` (`codex-session-usage-owner.ts:89-93`); round 5: the adapter keeps `usageRef` as its own session field, set from the host `profile()` result when the session is prepared or opened (not from `resolveBilling`, which never sets or clears it), and passes it at `:1091-1097`; `checkpointTurnContribution` sets `accountRef` for every billing mode, `ownerKey` still API-key only. Tests: named subscription without owner key -> `accountRef = profileId`, no `ownerKey`; second ambient home -> `ambient:<fp>`; legacy owner -> `'ambient'`; no `usageRef` -> no `accountRef` (older host); two concurrent sessions with different `usageRef` keep their own; billing result without owner key keeps the session `usageRef` |
| B11g | B11f, B7d | `rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts`, `rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts` | rpc-handlers, ptah-electron, cli-engine | none | round 5: host `profile()` (`codex-chat-host-ports.ts:380-386`) returns the admitted `usageRef` from the resolved execution (B7a/B7d) next to the prepared profile; `resolveBilling` (`:296-303`) unchanged for `usageRef`; test: named and second-ambient sessions return their `usageRef` through `profile()` |
| B12 | B8b, B9c, B11b, B11d, B11g (root wiring) | `cli-engine/src/lib/container.ts`, `cli-engine/src/lib/container.codex-accounts.spec.ts` (new CLI import test: coordinator, registry, admission port, usage client, roots resolve) | cli-engine | none | AC-22 (CLI), AC-27, AC-34 (CLI side); coordinator registered without the account store; through the cli-engine container (benchmark interface): no coordinator -> refuse, busy ambient -> `busy`, valid ambient -> leased start, explicit named with no store -> `named-unavailable`; round 5: valid ambient launch with no account store gets its `usageRef` from the ledger claim |
| B13-core | B6b | `libs/frontend/core/src/lib/services/provider-accounts-state.service.ts(+spec)` | core, ptah-extension-webview | angular-developer, angular-frontend-patterns | last pick, ambient field; keeps the preview result and sends it as `expectedAdmission`; re-previews on `preview-stale`; calls `provider:releaseCodexHomeHold` only after confirm |
| B13 design | B6b, #1730 | design handoff only (`ui-ux-designer`) | none | ui-ux-designer | covers B14a..B14c3 and API-3, incl. the busy-holder notice and the release confirm dialog |
| B14a | B13-core, B13 design | `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.ts(+spec)`, `.../accounts/account-detail-view.component.ts(+spec)`, `.../accounts/account-presentation.ts`, `.../providers/providers-settings.component.ts` | chat, ptah-extension-webview | angular-developer, angular-frontend-patterns | AC-4, AC-5 (accounts), AC-26, AC-36, AC-37 text; foreign/unknown holder shown busy with confirmed "Release lock"; dark/light review |
| B14b | B14a, B8b | `main-agent-reassign-popover.component.ts(+spec)`, `ptah-ai/claude-lane-account-cell.component.ts(+spec)` (renamed provider-input cell) | chat, ptah-extension-webview | angular-developer, angular-frontend-patterns | AC-5 (pickers), AC-9, AC-10, AC-28 prompt; label shown before start; dark/light review |
| B14c1 | B14b | `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.ts(+spec)`, `libs/frontend/chat/src/lib/components/molecules/session-list-row/session-list-row.component.ts(+spec)` | chat, ptah-extension-webview | angular-developer, angular-frontend-patterns | AC-5 (history labels, retained label after removal); dark/light review |
| B14c2 | B14b | `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/lane-usage-tile.component.ts(+spec)`, `libs/frontend/chat-ui/src/lib/molecules/setup-plugins/mcp-directory-browser.component.ts(+spec)` | chat-ui, ptah-extension-webview | angular-developer, angular-frontend-patterns | AC-15 (no total across Codex accounts), AC-21 (MCP rows show the instance label), AC-41 single-account figures; component spec per screen; dark/light review |
| B14c3 | B14b, B11d | `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-breakdown-table.component.ts(+spec)`, `.../usage-dashboard/usage-kpi-strip.component.ts(+spec)` | dashboard, ptah-extension-webview | angular-developer, angular-frontend-patterns | per-account Codex rows (D-10), no combined Codex balance (G-4), AC-41; Assumption: these two components render Codex rows; the lane checks with `ptah_grep codex` and stops if another file must change |
| API-1 | #1732, D-5 re-check, B12 | `auth-providers/.../accounts/codex-api-sign-in.ts(+spec)`, `.../accounts/codex-api-routing.spec.ts`, `.../providers/register-providers.ts` (E-1: one registration line) | auth-providers, ptah-electron, cli-engine | none | AC-3, AC-39, AC-42, AC-28 a/d/e2, AC-30 (codex-api); all API sign-in tests (`account/login/start` type `apiKey` on the fake App Server, cancel, wrong kind, no key in logs or errors); `codex-api` lane through the real manager entry (test only; B8a code), wrong-kind and external-replacement cases |
| API-2 | API-1, B9c | `auth-providers/.../quota/codex-api-spend-owner.ts(+spec)` | auth-providers, ptah-electron, cli-engine | none | FR-17, AC-18, AC-43 (API), spend-only, no plan limits, AC-41 ambient key unchanged |
| API-3 | API-1, B14a, design handoff for the form | `libs/frontend/chat/.../accounts/add-account-form.component.ts(+spec)` | chat, ptah-extension-webview | angular-developer, angular-frontend-patterns (+ ui-ux-designer design step) | AC-3 (UI), AC-4, AC-42; dark/light Electron review like B14a |

Merge gates: #1758 first for every batch. #1730 before B13 design and every card UI. #1732 before
API-1..API-3. No `codex-api` case is tested before API-1.

## Test strategy

- Unit, fake App Server: a fake `CodexAppServerProcess` that answers `initialize` with a chosen
  home and scripts `account/*` replies. Used by B5 (ChatGPT login, cancel, logout; pre-#1732
  cases only), B7 (resume evidence), B9 (probe) and API-1 (`apiKey` login, after the #1732 gate).
  Home-mismatch cases assert zero `account/*` requests (AC-35).
- Coordination specs (B4b, R1-A): a matrix of two hosts (two coordinator instances with different
  `CURRENT_LEASE_HOST` values) x same or different main database file x same or different physical
  home, run in both directions: same home -> `busy` for the second credential change and a dropped
  stale probe in either direction; different homes -> both proceed; same home through two paths
  (symlink) -> one key. Also: lease blocks a reservation; `acquireLease` with an old
  `expectedRevision` -> `stale-revision`; unavailable file -> refuse, no fallback (AC-25, AC-33,
  AC-34). Reclaim cases: a holder proven dead on THIS machine (same `machine`, host pid and child
  pid gone) is reclaimed; a holder with another `machine` value, a null pid or machine, or a live
  recorded child stays `busy`; manual release without `confirm` refuses, with `confirm` deletes
  only that row and bumps the revision. B12 repeats the CLI side through the real container:
  no coordinator, busy ambient, valid ambient, explicit named with no store.
- Filesystem specs (B3, B4): temp dirs; symlinked home, alias to ambient, replaced directory
  (birthtime change), mode 0700 (AC-23, AC-24, AC-40).
- Selector table spec (B7a): one row per default-table cell and per pre-#1732 AC-28 case (b, c,
  e1). AC-28 a, d and e2 sit in API-1 after the #1732 gate. Three unselected
  starts give the same instance (AC-12); concurrent starts capture distinct homes (AC-30).
- Guard specs: a limit error and an auth error on A never call admission again and never touch
  B (AC-13, AC-14, AC-32). Usage view model has no total field (AC-15).
- Lane specs (B8): Electron composition and cli-engine composition each spawn two lanes with
  different selections at once; assert each child env `CODEX_HOME` (AC-10, AC-31). No-account
  caller follows the default table (AC-27).
- Lease lifetime specs (B8a): fake handle whose `done` stays pending -> lease row exists after
  `spawn` returns; resolve and reject `done` -> row gone; spawn throws -> row gone; credential
  mutation between admission checks and `acquireLease` -> no spawn.
- Preview specs (B7a, B7c, B7d, B13-core): default changed between preview and start -> previewed
  account runs; revision moved -> `preview-stale` and a new preview before start. B7c and B7d
  repeat both cases through the chat RPC start path, plus a valid named Codex resume.
- PID specs (B5a): synchronous spawn, off-thread spawn and failed spawn (R1-A PID source rules).
- Ledger specs (B11e, B11d): legacy turn with no account row matches only `'ambient'`; live A +
  imported A and B with equal thread ids -> A counted once, B kept.
- Analytics specs (B11a, B11b, B11c, B11d): two references to R1 plus R2, two imports per host (AC-22);
  real worker schema with string and record roots (B11c); equal thread ids in two homes; two
  ambient homes on one database (legacy key kept by the first).
- Resume specs (B7b): removed profile blocks execution, keeps history; replaced directory at the
  retained path -> no read (AC-19, AC-38).
- Security review (all batches, AC-6, AC-42): search for `auth.json`, keyring APIs and key
  values in logs, owner keys and errors; the only key transfer is `account/login/start`.
- Renderer specs (B13-core, B14a, B14b, B14c1-B14c3, API-3) plus Electron screenshots dark and
  light, after the `ui-ux-designer` handoff. B14c2 specs assert no total field on the plan-limit
  tile and the instance label on MCP rows; B14c3 specs assert per-account Codex rows.
- Lane, admission, resume, owner and analytics tests: listed in R1-B to R1-H; each sits in the batch
  that owns the spec (Batches table).

## Risks

| Risk | Mitigation |
| --- | --- |
| The coordination file is unavailable (permissions, disk, newer schema). | Refuse credential changes and launches with `unavailable-storage`; no fallback (R1-A). |
| ChatGPT login child stays open long; host exit leaves an R1-A reservation row. | Timeout on the login child. The R1-A reclaim rule frees the row only on proven local death; a foreign or unknown holder needs the confirmed manual release (R1-A). |
| `account/login/completed` arrives after cancel. | Match `loginId` and the R1-A `reservation_id` and credential revision; drop late completions (R1-A, R1-H). |
| Generalizing store literals breaks a Claude path. | Claude specs unchanged and green in B3; Claude admission signatures untouched. |
| Ambient kind flips between reads and moves the default. | Registration moves only on a successful `account/read`; runs bound to the old id block on resume (DEC-7). |
| Upstream keyring key scheme changes. | `initialize` home check before every account RPC (C4). |
| Renderer rename of the lane cell touches imports elsewhere. | B13 uses `ptah_lsp_references` before the rename. |

## Rollback

- Each batch is one or more commits on the task branch; revert by commit.
- Migration 0095 only adds the tables listed in "Data and migration" (R1-B, R1-D, R1-G). A revert
  of code leaves them unused; no down migration is needed and no data is lost.
- The R1-A coordination file is separate from the main database. A revert of code leaves it
  unused; no host reads it after the revert. Delete it only by hand; it holds no credential.
- Named homes stay on disk after a rollback; the ambient path never changed.
- RPC additions are additive; an older renderer ignores `snapshot.ambient`.

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| A-1 | Store Codex rows with the connection id in the existing `provider` column; Claude rows keep `'claude'`. | New `connection_id` column; rewrite Claude rows to `claude-cli`. | `0058:13,33` (TEXT, no CHECK); #1758 D-11 (no rewrite); selections key on provider. | Yes |
| A-2 | Ambient instance is virtual plus one row per ambient fingerprint (R1-B: retained path, registered provider, label, label revision). The credential revision is in R1-A. | Stored profile row. | `0058:15-16` UNIQUE route; ambient path can change; Claude ambient is a null profile (`0058:77`). | Yes |
| A-3 | "Mark default" reuses the per-workspace `setDefault` (both scopes). No host-wide default. | Host-wide default table. | `provider-account.service.ts:274-322`; same UI action as Claude; FR-12 still never picks silently. | Yes |
| A-4 | Codex run evidence in a new table, not in `provider_account_run_bindings`. | Alter bindings. | Bindings need `profile_id NOT NULL` (`0058:62`); ambient runs need evidence; additive only. | Yes |
| A-5 | Per-home serialization uses R1-A reservations, not the main operations table. | Main operations table (database-bound). | Review 1; `provider-account.store.ts:521-524` (Claude kinds only). | Yes |
| A-6 | Credential revision = `credential_revision` in the R1-A record, for named and ambient homes alike. Codex does not use the profile `auth_epoch`. | Profile `auth_epoch` (one database only). | Review 1. | Yes |
| D-6 | A named `codex-api` instance keeps its key only in its home. Ptah sends it once in `account/login/start` and does not persist it. The `codex` slot is untouched and stays with its #1732 owner. | Per-instance secret slot `codex-api:<profileId>`; home only. | Smaller disclosure surface (one copy, in the vendor's store); D-9 b says Ptah MAY hold, not must; FR-24 slot unchanged either way; #1732 owns the slot model. Cost: after an external logout the user enters the key again (UI says so). Upgrades keep home state (Codex stores state under `CODEX_HOME`, R1). | Yes (slots can be added later) |
| A-7 | Key replacement inside a `codex-api` instance keeps its spend owner (`accountOwnerKey('codex-api', profileId)`, C9) and bumps the R1-A credential revision; runs bound before block on resume. Answers open question 6. | New owner per key. | FR-18 (owner per instance, never by key); FR-14. | Yes |
| A-8 | Ambient keeps today's owner keys. Analytics keeps today's keys only for the ambient root that claims the legacy key scope (R1-G). | Re-key ambient. | AC-41 (same figures). | Yes |
| A-9 | Codex lane admission is a new port beside the Claude port. | Widen the Claude port. | Claude port is Claude-typed (`provider-account-admission.port.ts:226,293`); keeps Claude untouched. | Yes |
| A-10 | Device-auth stays for the ambient home only, routed through R1-H (reservation, revision bump, `account/read` check). Approved FR-5 exception (user decision U-6). | Remove device auth; keep CLI for named homes. | No device-code type in the App Server schema; FR-5; removal is user-reserved (Q3). | Yes |
| A-1r | (Finding 1, D-12 a) Reservations, leases and the credential revision live in the per-user coordination file of R1-A, keyed by physical fingerprint. | Shared main database; JSON + `harness-sync` file lock; `worker-runtime` kernel lock. | `db-path.ts:11-15,54-64`; `cli-token-vault.ts:28-30`; `file-lock.ts:17-33`; `worker-capabilities.ts:4`. | Yes |
| A-12 | Marked default and remembered last pick are stored apart; admission reads only the default. | One row for both. | `provider-account.service.ts:298-306`; D-12 b. | Yes |
| A-13 | Ambient registration row is keyed by fingerprint and created only after `account/read`. | `family` key; NULL kind. | Review 1, 2; D-9 c. | Yes |
| A-14 | Lane route travels inside the manager as the admitted route and reaches the adapter as `CodexCliCommandOptions.codexAccount` (R1-C). | New wire field on `SpawnAgentRequest`. | `agent-process-manager.service.ts:316,1576-1578`; adapter `:489-492`. | Yes |
| A-15 | B1 writes both ids in the shared tuple once (D-5 name). All `codex-api` behavior and tests sit in API batches. If #1732 picks another literal, the D-5 re-check renames it before API-1. | Widen the tuple in API-1 (second writer of B1's file). | D-5; finding 9 (one writer per file). | Yes |
| A-16 | Analytics records carry `accountRef`; only the ambient root that claims the legacy key scope keeps today's keys (R1-G). | Root path as key. | `codex-rollout-usage.reader.ts:84-85,171`; `usage-summary.service.ts:395`. | Yes |
| E-1 | Exception to one-writer-per-file: API-1 adds one registration line to `register-providers.ts` after B4b merged. Sequential, behind the #1732 gate. | New DI file called by both hosts (would put API work into B6b and B12). | Finding 9 "shared edits behind their last gate". | Yes |
| A-17 | (Extra round, finding 2) The turn-to-account ledger table is a new additive table in session-store migration S0014 (`sessions.sqlite`), keyed by `(session_id, producer, event_key)`. No row = legacy ambient. | Table in main migration 0095 (direction text); ALTER `session_usage_turns` to add a column. | `session_usage_turns` and its match query live in `sessions.sqlite`, with migrations separate from `ptah.sqlite` (`session-store-migrations.ts:4-5,48-69`; `provider-turn-queries.ts:200-213`), so a 0095 table cannot be joined there. The direction requires an additive table and no ALTER; S0014 keeps both. | Yes |
| A-18 | (Extra round, finding 1) The chat gate branches once by provider: Codex goes to the admission port (start) or R1-D plus a lease (resume); the Claude code path stays as it is. | Widen the Claude binding lookup to Codex. | `chat-slash-command-router.service.ts:139-147` is Claude-typed; A-9 keeps Claude untouched. | Yes |
| A-11 | Open question 7: the user can move the per-workspace selection of the ambient's id to a named instance (A-3 covers it). | Forbid. | FR-10a; selection already per workspace. | Yes |

## Open questions

None. The user closed the three earlier questions:

- Removal of an account (was 1): keep the folder on removal; delete nothing, sign nothing out
  (U-4).
- External directory as a home (was 2): no external folder can be a home (U-5, DEC-3).
- Device-auth sign-in (was 3): keep device-auth for the ambient home only; this is the approved
  FR-5 exception (U-6, A-10).

## Proposed Removals

| Capability | Today | After | Preserve mapping |
| --- | --- | --- | --- |
| ChatGPT browser sign-in via `codex login` spawn | `codex-login.service.ts:201-216` | Browser sign-in via `account/login/start` type `chatgpt`, cancel via `account/login/cancel` | Same user flow; AC-1, AC-2. The spawn path is replaced, not dropped. |
| Device-auth sign-in | `codex-login.service.ts:214-215` | Kept for the ambient home; now reserves `device-auth` in R1-A, bumps the revision and runs a post-sign-in `account/read` home check (R1-H) | None removed. Approved FR-5 exception (U-6). Named homes never use it. |

No other capability is removed.

## Revision log

Revision 1 (review `implementation-plan-review.md`, direction D-12):

| Finding | Change |
| --- | --- |
| 1 | New R1-A (per-user coordination file keyed by fingerprint, reservations, leases, revision, stale rules, refuse on failure). A-1r, A-5, A-6 rows. Risk A1 replaced. Test strategy matrix. |
| 2 | New R1-B (default vs last pick table, ambient row by fingerprint after `account/read`, one admission path, no-store rule, refuse rule, preview label, schedules/resets/retries, tests). A-12, A-13. |
| 3 | New R1-C (`admitCodexRoute` only, `codexAccountRoute` option through manager, adapter fallback, both profile resolvers, trust/MCP/background/resume, lease release on all exits, tests). A-14. |
| 4 | New R1-H (all mutations incl. device flow and slot push through reservation and revision; status reads never bump). A-10, Proposed Removals row. |
| 5 | New R1-D (retained canonical path, tombstones, older ambient runs via `codex-runtime-composition.ts:656-665`, never search another home, tests). |
| 6 | New R1-E (owner discovery and lane debit per home in B9b, before API-2, corrected `cli-agents/limits/` paths, CLI idle reads, revision-guarded cache). |
| 7 | New R1-G (`accountRef` through collection, reconciliation, ledger, model lookup, reporting; ambient keys kept). A-16. |
| 8 | Requirements trace rewritten with AC-12/13/14/32 and every AC; R1-F for usage and MCP screens; all `codex-api` cases in API-1/API-2; owners for AC-5/15/37/41. |
| 9 | Batches re-cut: every source and spec listed, max 6 files, one writer per file (exception E-1), CLI root wiring and import test in B12 after B8b/B9c/B11b. A-15, E-1. |
| 10 | Batch rules: coordinator-only `npm run verify`, lane focused checks, affected `ptah-electron` and template checks, no checks during edits; design + dark/light review for B14a-B14c and API-3 with `angular-developer` / `ui-ux-designer`. |


### Round 2 part A

Review `implementation-plan-review.md` § Re-review round 1; direction D-13 (a)-(e). Design fixes
only; the stale-text cleanup of earlier sections (D-13 f) is part B.

| Finding | Change |
| --- | --- |
| R1-1 (D-13 a) | R1-A "Registration": coordinator and admission service in every host, outside the account-store branch (B4b, B6b, B12). R1-B step 0 (no coordinator -> refuse) and step 1 (no store: omitted/ambient take an ambient lease; explicit named -> `named-unavailable`, never replaced). B12 tests through the cli-engine container. |
| R1-2 (D-13 b) | R1-A "Lease": `acquireLease` compares `expectedRevision` atomically (`stale-revision`). R1-B step 5. R1-C "Leases": held until `sdkHandle.done` settles (`agent-process-manager.service.ts:1701-1722,2196,2260-2264`), released by `leaseId` on failed start or confirmed exit; no spawn-level `finally`. R1-A "Child ownership" (`codex-app-server-process.ts:289`). Tests in R1-B, R1-C, Test strategy. |
| R1-3 (D-13 c) | R1-B "Preview binding": preview returns `accountRef` + `expectedRevision`; start admits exactly that choice or refuses `preview-stale`. Contracts: `ProviderAccountPreview`, `expectedAdmission`, `previewCodexRoute`. Writers: B1, B6a, B7a, B13-core. Schedules: Codex cron jobs are refused at save (`cron-job.service.ts:65-66,288-307`); no schedule writer. |
| R1-4 (D-13 d) | R1-C "Typed option": `CodexCliCommandOptions` in `cli-adapter.interface.ts` (B8a), evidence `cli-adapter.interface.ts:39-42,139-145,180`, `codex-app-server-lane.adapter.ts:481`. Provider id from the lane connection (`provider-account.types.ts:251-254`, `agent-process.types.ts:684-691`; B1b doc comment). Launch checks use the admitted home; detection stays ambient (`codex-app-server-lane.adapter.ts:310,333-362`). |
| R1-5 (D-13 e) | R1-G "Root record and worker protocol": union schema of strings and records (`usage-import-worker-protocol.ts:14-27,39-44`), reference through reconciliation (`usage-reconciliation.service.ts:492-494`), Electron forwarding (`usage-import-start.ts:85`), client and runtime, ledger and `hasWorkspaceCodexRun` (`session-stats-repository.ts:200-201`). Key scope table keeps legacy keys for the first ambient fingerprint. Batches B11a-B11d. |
| Status row 2, 3 | Covered by R1-1 to R1-4 above. |
| Status row 5 | R1-D: live profile required for execution (AC-19); fingerprint re-check before any read of the retained path (AC-38); tests. |
| Status row 7 | R1-5 above. |
| Status row 8 | Requirements trace: FR-17 moved to API-2; AC-28 split into e1 (B7a, pre-gate wrong-kind refusal) and e2 (API-1). |
| Status row 9 | B14c split into B14c1-B14c3 with named files and specs; new writers B1b, B11c, B11d; every batch still at most 6 files. |
| Status row 10 | Batch rules: `angular-frontend-patterns` in every UI batch; affected `ptah-electron`, `ptah-extension-webview` and `cli-engine` checks listed in the Projects column (B5a and all shared runtime batches). |
| Coordination spot checks | R1-A "Key": hash is volume id, file id and birth time; real path resolved separately (`provider-account-route.ts:35,42`). R1-A "Reclaim": only proven LOCAL death (`provider-account-host.ts:53-56,92-98`); foreign or unknown holders stay busy; confirmed manual release (`provider:releaseCodexHomeHold`, B1, B4b, B5b, B6a, B13-core, B14a). |
| Conflicting text (batch area) | R1-F owner B13b -> B14c1-B14c3. Contracts: tuple and `apiKey` field written by B1 only; `signInWithApiKey` moved to `codex-api-sign-in.ts` (API-1), out of B5b's file; `loginApiKey` -> `loginWithApiKey` (`codex-account-login-client.ts:64-70`); `CodexAdmittedRoute.leaseId` and `releaseCodexRoute(leaseId)` replace the reservation id. |

### Round 2 part B

Stale text only. The design did not change. Earlier text now points to the matching R1 subsection.

| Location (section) | What was removed or rewritten |
| --- | --- |
| Summary | Removed "reuses operations and leases" for Codex; Codex uses the R1-A coordinator. Ambient table described as one row per fingerprint (R1-B), revision in R1-A. Sign-in bullet now names R1-H and the ambient device-auth exception (A-10), not "RPC only". |
| Requirements trace | FR-1/FR-5 row: mutation path R1-C -> R1-H with the ambient device-auth exception. |
| Codebase evidence | Operations and leases rows: "reuse for Codex" -> Claude only; Codex uses R1-A. |
| Architecture, Overview | Diagram and dependency line: `CodexRouteSelector` -> `CodexAccountAdmissionService` (R1-B), admission port (R1-C), R1-A coordinator. |
| C1 | Removed the `family` key, NULL registration and `auth_epoch` columns; points to R1-B for the ambient schema and R1-A for the revision. Lease and operation queries stay Claude only. Ambient row created only after `account/read`. |
| C4 | `loginApiKey` -> existing `loginWithApiKey` (`codex-account-login-client.ts:64`, Verified); `logout` at `:74`. |
| C5 | Removed operation-row reservation, `auth_epoch` bump, `reclaimAbandonedOperations` and main-lease run exclusion; points to R1-A and R1-H. |
| C6 | Removed the selector order with stored-selection read and ambient fallback; every start uses the R1-B admission service (steps 0-5, D-13 a). |
| C7 | Removed the "port absent keeps today's ambient path" fallback and the stored `lane` selection read; no-store lanes follow R1-B steps 0-1; coordinator registered per host independently of the store. |
| C8 | Evidence columns now point to R1-D (no `auth_epoch`); Codex runs use R1-A leases, not `0058` leases. Resume check points to R1-D. Ambient run label resolves by the bound fingerprint, `label_at_start` as fallback, never the current ambient snapshot. |
| C9 | Removed the "Assumption A1" reference. |
| C10 | Launch home source C6/C7 -> admitted route (R1-C). |
| C11 | Existing importer key limited to the ambient root that claims the legacy key scope; points to R1-G. |
| Revision 1 design | Removed the "supersedes / this section wins" paragraph and `admitCodexLane` mention; replaced with one line. R1-C: removed the `admitCodexLane` sentence. |
| Data and migration | Removed the obsolete `family` / `auth_epoch` SQL; 0095 lists R1-B, R1-D, R1-G tables by reference; coordination file stated as separate (R1-A). |
| Test strategy | Guard spec: "selector" -> "admission". |
| Risks | Operation row and `reclaimAbandonedOperations` -> R1-A reservation, local-death reclaim and manual release; late completion matches `reservation_id` and revision, not epoch. |
| Rollback | "Two unused tables" -> 0095 tables by reference plus the separate R1-A file. |
| Decisions | A-2 (fingerprint row, revision in R1-A), A-7 (R1-A revision, not epoch), A-8 and A-16 (legacy analytics key only for the claiming ambient root), A-1r (A1 reference removed), A-14 (`codexAccountRoute` -> `CodexCliCommandOptions.codexAccount`, R1-C). |

### Extra round (U-3)

Review `implementation-plan-review.md` "Re-review round 2". Line numbers refer to this file after
this round.

| Finding | Change (line refs) |
| --- | --- |
| 1 (chat start path), R1-3 row 2 | R1-B "Chat start path" (503-537): `expectedAdmission` in `ChatStartParams`, strict schema, gate branches by provider, Codex start through R1-B, Codex resume through R1-D plus a lease with the saved snapshot, Claude path unchanged, chat RPC tests. New batches B7c and B7d (939-940). Chat lease release moved from B7a to B7d (R1-C release text, B7a row). Decision A-18. |
| 2 (ledger), R1-5 row 7 | R1-G "Ledger account table" (661-694): table `session_usage_turn_accounts` keyed by `(session_id, producer, event_key)`, legacy ambient rule, writers for chat, lane and imported turns, match and cache key with `accountRef`, tests. Data and migration (880-888): session-store migration S0014, not 0095, with evidence. New batches B11e and B11f; B11b re-cut; B11d acceptance (cache key, A-once/B-kept test). Decision A-17. |
| 3 (PID source) | R1-A child ownership (398-416): `spawnedPid()` rules, synchronous `child.pid`, valid `whenSpawned`, no work before the PID, failed spawn path, tests. R1-C tests and B5a acceptance updated. |
| 4, Conflict 1 | R1-D evidence row and Data and migration: the evidence `credential_revision` is a saved snapshot; the live counter is only in R1-A. |
| 4, Row 10 | Projects: B3a, B3b, B4a add `ptah-electron`, `cli-engine`; B11c, B11d add `cli-engine`. |
| 4, Row 8 | Test strategy: B5 limited to pre-#1732 cases, `apiKey` login moved to API-1; selector spec limited to AC-28 b, c, e1; API-1 row names all API sign-in tests and AC-28 a, d, e2. B7a row says pre-#1732 cases only. |
| Row 9 | Chat writers (B7c, B7d, B11f) and ledger migration (B11e) assigned; each batch at most 6 files. |
| Open questions 1-3 | Closed with U-4, U-5, U-6; section now "None". Summary, R1-H device flow, Data and migration, A-10 and Proposed Removals say "approved FR-5 exception (U-6)". |

### Round 4 (post-#1758)

Base: `main` 4ac417cf42 (#1758 via PR #1767, #1730). Gate 2 items from
`implementation-plan-review.md` § "Re-review round 3 (extra, U-3)" and a re-check of every plan
claim that cites a file changed in `git diff 9dd5f545e1 4ac417cf42 -- libs apps`.

| Item / claim | Result | Plan change |
| --- | --- | --- |
| Gate 2 item 1 (Serious): second ambient home loses its usage reference on live turns | Closed | R1-G "Usage reference resolver": one `CodexUsageRefResolver` (B4c) for chat, lane and import; first ambient fingerprint resolved on a database claims the legacy owner in `codex_import_key_scope` (persisted, never reassigned, order-independent); only `'ambient'` (legacy owner) omits the account row; other ambient homes write `ambient:<fp>`; `CodexAdmittedRoute.usageRef` added (Contracts); store claim method in B3a; B7a, B11b, B12 read the resolver; B11d and B4c tests incl. A legacy + live B + imports A/B equal thread ids -> B once, A kept |
| Gate 2 item 2 (Moderate): B11f omits producer and type | Closed | B11f = `codex-session-usage-owner.ts(+spec)`, `codex-chat-adapter.ts(+spec)`, `session-metadata-store.ts(+spec)` (6 files); host port moved to new B11g (`codex-chat-host-ports.ts`, `codex-chat-native-contract.spec.ts`). Verified type `codex-session-usage-owner.ts:89-93`, producer `codex-chat-adapter.ts:1091-1097`, port `:114-121`, session publish `:571-579,744-765`, host port `codex-chat-host-ports.ts:296-303`. Tests: named subscription without owner key, second ambient home |
| `workspace-provider-profile-resolver.ts:252-253,322` (singleton home) | Updated: `:254-255` (injected `CodexHomeResolver`), `:324` (`this.codexHome.path`) | Citations replaced (Codebase evidence, C6, R1-B). #1758 `sameStoredProvider` (`:422`, `:516-519`, `:535`) relaxes only Claude ids; Codex resume still exact. No design change |
| `plan-usage.service.ts:257` (`openai-codex` reader, home `undefined`) | Updated: `:258`; behavior unchanged | Citations replaced (Codebase evidence, C9) |
| `provider-owner.resolver.ts` (B9c owners per home) | Changed behavior: `normaliseOwnerProviderId` maps through `toCatalogueProviderId` (`:232-240`); Codex ids unaffected (`claude-connection-ids.ts:11-19`) | C9 and A-7: `codex-api` spend owner is `accountOwnerKey('codex-api', profileId)` (`:200-206`); the old `codex-api:<profileId>` text failed the key grammar (`:246-259`). `ownerForCodexHome(home)` (`:461-485`) confirmed |
| `session-runtime-identity.ts` (resume identity) | Still valid: Claude-only reconcile (`:65-70`); Codex compares strictly | None (R1-D unchanged) |
| Provider ids / catalogue ids (`claude-connection-ids.ts`, `ai-provider.types.ts`) | Still valid: Codex ids not in `CATALOGUE_PROVIDER_IDS` (`:11-13`); account vocabulary `provider-account.types.ts:12` untouched by #1758 | None: account-store provider `'claude'` stays separate from connection ids `anthropic` / `claude-cli`; B1 tuple unchanged |
| `account-presentation.ts` (B14a) | Still valid: #1758 adds only `ACCOUNT_COPY.apiKeyRouteNote` (`:177-179`) | None; B14a keeps the new copy key |
| `codex-sign-in-mode.ts` (#1730) | New: `codexSignInLabels` derives the mode from `openai-codex` + `signInMode` with `TODO(#1732, #1758)` to switch to `codex-api` | None in this plan's core batches; the API-1/API-3 owner replaces this derivation when `codex-api` lands (#1732) |
| `active-provider-resolver.ts`, `background-target-resolver.ts`, `codex-api-key-block.component.ts` | Not cited by the plan | None |

### Round 5 (orchestrator, scoped re-review round 4 findings)

| Finding | Change |
| --- | --- |
| 1 (Serious): two main files can share one ledger; the optional account store cannot own the claim | R1-G "Usage reference resolver": claim authority moved to the ledger database. `codex_import_key_scope` moved from 0095 (B2) to session-store S0014 (B11e). New batch B11h: `CodexUsageScopeRepository` (one-transaction claim) registered by class in `registerSessionStoreServices`, so it exists with or without the account store. B3a no longer has a claim method. B4c injects the repository; pairing assumption withdrawn. Data and migration section updated. Tests: two main files on one ledger -> one owner (B11h), restart, no-store ambient CLI (B4c, B12) |
| 2 (Moderate): host check too late for the adapter contract | R1-G Writers: `resolveBilling` no longer carries `usageRef`. B7a puts the admitted `usageRef` on the resolved execution; B7d keeps it for start and resume; B11g returns it from host `profile()` (`codex-chat-host-ports.ts:380-386`) next to the prepared profile; B11f stores it as its own session field at prepare/open, never set or cleared by billing. Tests: concurrent sessions with different refs; billing without owner key |
| 3 (Moderate): duplicate `register-providers.ts` writer | B4c writes only the resolver and its spec (depends B4a, B11h). B4b depends on B4c and registers both the coordinator and the resolver; B4b is the only writer before API-1 (E-1 unchanged). B7a and B11b depend on B4b |

Batch order of the startable set after round 5: B1, B2, B3a, B3b, B4a, B11a, B11e, B11h, B4c, B4b, B11c, B11d.

### Round 6 (orchestrator, scoped re-review round 5 finding)

| Finding | Change |
| --- | --- |
| New Serious: B4c imports `CodexUsageScopeRepository`, which B4b (a successor) first exported | `persistence-sqlite/src/index.ts` and both export lines (`defaultBetterSqlite3Factory`, `CodexUsageScopeRepository`) moved from B4b to B11h, which runs before B4c and B4b. R1-A "Factory" text updated. B11h writes 5 files, B4b writes 4. Batch order unchanged. |

> Note (2026-12-13): main took migration 0095 (`0095_session_organization_origin`) while this branch was open. The Codex account tables (B2 row, "Data and migration") shipped as `0096_provider_account_codex`.
