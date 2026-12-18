# Task description — Codex (API) runs from its own account home

Task: `TASK_2026_2479_bef6` · Type: FEATURE · Relates to: `TASK_2026_2478_3042` (analysis)
Requirement of record: `context.md` in this folder, plus the user request restated in the phase brief.
Revision: round 2. It answers the review `task-description-review.md` (findings 1 to 10 of round 0
and findings 11 to 17 of revision 1) and applies the verdicts of
`comparison-claude-vs-codex-accounts.md` (5 reuse, 4 adapt, 0 new). Where the comparison text and
this document disagree, this document is the requirement of record (see "Review responses", F16
and F17).

Binding user instruction for this revision: the Codex (API) home follows the existing Claude
two-account design wherever it fits. Where the comparison says "reuse", this document describes no
new mechanism.

## Context

The two Codex connections share one Codex account home today. Codex keeps one account per home.
Activation of the Codex API key therefore signs the shared home out of ChatGPT, and the product
says so in its own confirmation (`libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts:140-147`).
The shared home is the ambient home: `CODEX_HOME` of the host when it is set, else `~/.codex`
(the same rule appears in `apps/ptah-electron/src/di/codex-lane-composition.ts:131-140`). The
user's production app and the real `codex` CLI also use that directory. The credential test
(`context.md:79-84`) cancelled the activation for this reason and recommended a Ptah-managed home
under the storage root.

The gap is in the callers, not in the layers below them:

- Every Codex key command resolves the ambient home:
  `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:309` (`const home = resolveCodexHome();`).
- `CodexHomeAuthService` already takes a `home` argument for snapshot, admission and every
  transition (`libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:112-219`).
- The account vocabulary already names `codex-api`
  (`libs/shared/src/lib/types/provider-account.types.ts:12-16`).
- The store already creates a managed per-account directory
  (`libs/backend/auth-providers/src/lib/accounts/provider-account-route.ts:68-109`,
  `provider-account.store.ts:358-363`), and `addCodexAccount` accepts `codex-api`
  (`libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:228-231`).
- `CodexHomeRegistry` already resolves a named Codex home and lists named and ambient homes
  (`libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts:63-108`).
- Claude already runs named routes end to end (`provider-account.service.ts:123-177`,
  `admitClaudeRoute`). It is the model of record for this task.

### Consumers that resolve only the ambient home today

Each consumer is in the scope of this task.

| Consumer | Current behavior |
| --- | --- |
| Codex key commands (save, activate, delete, sign-out, consent) | `api-key-methods.ts:307-316` resolves the ambient home; login and logout use it at `:363-374`. |
| Codex connection status | `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts:254-259` |
| ChatGPT sign-in | `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts:60-69` |
| Chat start and resume | `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:324-328`; the resume compares the stored home with the current ambient home at `:362-380`. |
| Electron CLI lanes | `codex-lane-composition.ts:131-140` (`home()`); the connection is read from the account type of that home at `:151-169`; the lane resume compares only the connection at `:175-183`. |
| Electron lane model catalog | `codex-lane-composition.ts:238-239` accepts an explicit home and falls back to `home()` only when none is passed. |
| Electron lane preflight | The adapter calls the injected `home()` for detection (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:309`), for the token check (`:333`) and for the stopped-lane catalog (`:400-402`). The composition injects `home` at `codex-lane-composition.ts:423`. Its credential check falls back to the ambient home at `:402-407`. The adapter's own status read falls back to `resolveCodexHome()` only when no home is passed (`codex-app-server-lane.adapter.ts:361`). |
| Headless CLI lanes (`cli-engine`) | `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:140-155` (`home()`), admission at `:165-172`. `CLAUDE.md` requires that `cli-engine` keeps working. The host fallback depends on whether the `cli-engine` host registers the account store, which is unconfirmed (AC-4.9, RK-13, `decisions.md` D20, D21). |
| Background Codex runs | `apps/ptah-electron/src/di/codex-runtime-composition.ts:1120-1139` (`capturePaths`), `:1153-1165` (`readAccount`). |
| Plan-limit probe (default reader) | `libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.ts:710` spawns with `CODEX_HOME` of the default resolver. An explicit home is read only through the shared client (`:347-367`), which Electron attaches at `codex-runtime-composition.ts:293`. |
| Plan-limit owner keys of the API connection | `ownerForCodexApiHome(home?)` and `codexApiSpendOwnerKey(home?)` default to the ambient home when no home is passed (`libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:505-531`). Three callers pass no home: the spend-only discovery entry (`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:717-721`, built by `spendOnlyEntry` at `:766-777`), the route-based session owner (`provider-owner.resolver.ts:655`) and the lane owner (`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts:146-148`). Two callers already pass the execution home: the Electron chat owner port (`apps/ptah-electron/src/di/codex-runtime-composition.ts:924-931`, used at `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:265-270`) and session matching (`libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:514-517,560-576`). The `codex-api` branches of `ownerForProviderKey` (`provider-owner.resolver.ts:387`) and `ownerForCredential` (`:415`) return the ambient default; a repository search found no production caller that passes `codex-api` to them. |
| Default-home compatibility facade | `libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.ts:22-27` keeps an injected home and resolves the ambient home only for the default resolver. |

### Existing pieces with no production caller

These pieces exist and mirror Claude one to one, but no production code calls the listed methods
today. A requirement that depends on one of them asks for the caller. The mechanism is not new.

| Piece | Location | Production caller today | What this task adds |
| --- | --- | --- | --- |
| `ProviderAccountService.addCodexAccount` | `provider-account.service.ts:228-231` (idempotent replay at `:233-255`) | None. Callers are in `provider-account.service.spec.ts` only. | The call at the first activation (D-P1). |
| `registerAmbient`, `rememberPick`, `readLastPick` | `provider-account.service.ts:317-353` | None. | A caller only if the design of the Codex Accounts view needs one. |
| `CodexHomeCoordinator.reserve`, `acquireLease`, `isCurrent` | `codex-home-coordinator.ts:84-119,148-190,213-227` | None for these methods. Production registers the coordinator (`libs/backend/auth-providers/src/lib/providers/register-providers.ts:131-139`) and uses it only as the epoch reader of the registry (`:155-157`, read at `codex-home-registry.ts:326`). No production code reserves, leases or checks currency. | The reservation, lease and currency calls for per-home exclusion (FA-3). |
| `CodexAccountAdmissionPort.admitCodexRoute` and the field `CodexAdmittedRoute.codexHome` | Declared at `libs/backend/auth-providers-tokens/src/lib/codex-account-admission.port.ts:25-34,41`. No implementation exists. | None. No child process receives the field automatically. Claude passes its directory to each child explicitly (`claude-cli.adapter.ts:279`, `claude-certified-launch.ts:396`). | The implementation of the declared port, in the order of `admitClaudeRoute`, its callers, and the explicit pass of the admitted home to each child of FA-4. |

### Terms

- **Subscription connection**: the `openai-codex` connection, shown as "Codex (subscription)".
- **API connection**: the `codex-api` connection, shown as "Codex (API)".
- **Ambient home**: the home that `resolveCodexHome()` returns: `CODEX_HOME` of the host when it is
  set, else `~/.codex`.
- **API home**: the Ptah-managed Codex home of the Codex (API) account.
- **Marker**: the per-home activation record of Ptah, `ptahActivated` or `activeAccountConfirmed`
  (`codex-home-auth.service.ts:47-55`). It persists in the host state storage
  (`codex-activation-state.ts:5,93-105`).
- **Separation**: the first completed activation of a key in the API home. Separation is one-way
  (D-P10).
- **Legacy state**: separation has not happened, and the snapshot of the ambient home reports
  `ptahActivated` or `activeAccountConfirmed`. These snapshot values already require a consistent
  slot: `ptahActivated` needs a saved key, and `activeAccountConfirmed` needs no saved key
  (`codex-home-auth.service.ts:277-278`). The API connection keeps the ambient home. Account
  existence does not decide this state (D-P7). A change of the slot clears every marker (the
  existing slot rule, `codex-home-auth.service.ts:166-167`, `codex-activation-state.ts:73-78`), so a
  key save ends the legacy state at that moment (AC-7.11, AC-7.12).
- **Separated state**: separation has happened. Every new start of the API connection uses the API
  home. The API connection is ready and admitted only while the snapshot of the API home reports
  an API-key account with `ptahActivated` (Ptah's saved key) or with `activeAccountConfirmed`
  (explicit consent to an external API account while no key is saved). This is the rule that
  `admit` applies today (`codex-home-auth.service.ts:116-123`). A resume follows its binding
  (AC-4.5).
- **Neither state**: separation has not happened, and no home snapshot reports `ptahActivated` or
  `activeAccountConfirmed`. The API connection is not admitted. The card offers activation into the
  API home: of the saved key with no new entry when a key is saved, else with key entry. With no
  saved key and an external API account in the ambient home, a new explicit consent for the
  ambient home also stays available (D-P11).
- **Migration from the saved slot**: the D10 migration. It activates the key that is already in
  Ptah's slot in the API home. The slot does not change, so no marker of the ambient home changes.
- **Migration with new input**: a migration that saves a key the user enters now, because Ptah has
  no saved key (AC-7.5) or because the user replaces the saved key in the legacy state. The slot
  changes, so the existing slot rule clears every marker before Ptah writes the slot (AC-7.12).
- **Verified legacy resume**: in the separated state, the resume of an API-connection session (chat
  or lane) whose stored binding names the ambient home and `codex-api`. Ptah runs it only when the
  stored binding is valid and the ambient home admits `codex-api` at that moment. Its child
  processes, usage, spend, owners and affected-consumer entries all belong to the ambient home
  (AC-4.10). It is the only use of the ambient home by the API connection after separation.
- **Process of the API connection**: every Codex child process that Ptah starts for `codex-api`:
  chat start, chat resume, Electron CLI lane, headless CLI lane, lane model catalog, lane
  preflight (detection and credential check), background run, account probe, usage and
  plan-limit probe, key activation and key sign-out.
- **Unchanged ambient home** (test definition): with an isolated fixture home, the action makes no
  Ptah credential write to the ambient home. No login or logout of the action targets it, and no
  child process of the action receives it as `CODEX_HOME`. The account probe of the ambient home
  reports the same account type before and after, and admission of the subscription connection
  gives the same result. The tester reads no credential content. The tester does not compare file
  lists or modification times, because legitimate simultaneous use changes them.

## Classification

- **Type**: FEATURE (`decisions.md` D1).
- **Depth**: Full (`decisions.md` D1).
- **Estimate**: L (`task.md:10`). Basis: seven functional areas across shared types, backend
  authentication, RPC handlers, Electron and headless composition, usage attribution and the
  renderer. D9 adds a renderer view. The architecture phase checks the estimate again.
- **Priority**: high. Basis: the user raised the issue during the credential test and called it
  important (`context.md:3`). Today a user must choose one of the two Codex connections, and the
  credential test could not activate the key without a risk to the shared `~/.codex`
  (`context.md:79-84`).

## Scope

### In scope

1. **Home selection.** After separation, every command and every new process of the API connection
   resolves its home from the Codex (API) account route. The ambient home stays the home of the
   subscription connection. Reason: the gap at `api-key-methods.ts:309` and the consumer table.
2. **Provisioning.** Ptah creates the API home at the first activation of a key (D-P1), with the
   existing managed per-account directory under the storage root. A store-only save creates
   nothing. Reason: user request, the credential-test recommendation, comparison F3.
3. **Launch path.** Every process of the API connection receives `CODEX_HOME` of the API home from
   the admitted route. Reason: user request, scope item 3.
4. **Connection status and admission per home.** Each connection reports and admits against its own
   home, and a transition on one home does not block the other. Reason: "both connections usable
   at the same time".
5. **Usage and plan-limit attribution per home.** Plan-limit cards never mix the API home and the
   ChatGPT home. The API card stays spend-only. Reason: user request, scope item 4.
6. **Settings UI.** Confirmations describe only the true effect on the home that the action
   changes. The Codex group shows two independent connections. A Codex Accounts view lists the
   Codex (API) account next to the default Codex account (`decisions.md` D9). The `design` phase
   owns the layout. Reason: user request, scope item 5.
8. **Shared account code serves `codex-api` (S1, S2, S3).** The account RPC handler, the Accounts
   tab and the drawer tab rule also serve `codex-api`, under five binding conditions (FA-8). Reason:
   user decision `decisions.md` D18 and D19.
7. **Migration.** A user-confirmed path from the legacy state to the separated state, by activation
   of the key from Ptah's own saved-key slot (`decisions.md` D10). When Ptah has no saved key, or
   the user enters a new key, the path saves the new input first (AC-7.5, AC-7.12). Reason: user
   request, scope item 6.

### Out of scope

| Item | Reason |
| --- | --- |
| Several ChatGPT subscription accounts | Separate decision (`context.md:76`). |
| Any change to the Claude account model, and any change of Claude's observable behavior | User request (`context.md:77`). See "Claude-touching items". |
| Several Codex API keys or several Codex (API) accounts | Ptah has one saved Codex key slot (`api-key-methods.ts:379-381`). Decision D-P2. |
| A copy of any file from the ambient home into the API home (`auth.json`, `config.toml`, `AGENTS.md`, keyring entries) | Security rules (`context.md:86-90`). Decision D-P5. |
| Removal of the Codex (API) account and its home from the UI | Not requested. Key deletion signs the API home out (Decision D-P8). |
| Retroactive re-attribution of usage or spend recorded before the migration | Decision D-P6. |
| An Accounts view for `gemini-api` or any other `api-key` connection | Not requested. The `api-key` drawer kind is shared with `gemini-api` (`connection-kind.ts:59,66`), so it stays unchanged (AC-8.5). |
| S4: a generalization of the default-account row or of the presentation helpers (`accounts/ambient-account-row.component.ts`, `accounts/account-presentation.ts`) | User decision `decisions.md` D18. A separate Codex row reaches the same result without a change to shared Claude presentation code (AC-8.7). |
| Any change to the behavior of the real `codex` CLI or the user's production app | They are outside Ptah. Ptah changes their home only through an action that the user explicitly confirms (for example the ChatGPT sign-in, or key deletion in the legacy state). |

## Requirements

Each criterion has an ID. "Normal", "Invalid" and "Dependency failure" mark the case type. A
criterion states an observable result. The architecture phase owns every mechanism. The `design`
phase owns every layout and every copy text.

### FA-1 Provisioning of the API home

- **Actor**: the user who activates a Codex API key: `auth:activateSavedCodexKey`, or
  `auth:setApiKey` with intent `store-and-activate` (`api-key-methods.ts:210,289-295`), or the
  migration (FA-7). **Affected systems**: the provider-account store and the storage root.
- **Capability**: at the first activation, Ptah creates one Codex (API) account with one
  Ptah-managed home under the storage root, through the existing idempotent
  `addCodexAccount('codex-api', label, requestId)` with one fixed request ID
  (`provider-account.service.ts:228-264`). This is the call that this task adds.
- **Outcome**: the API home exists before any credential reaches it, as Claude's Add creates the
  directory before any sign-in (`provider-account.store.ts:358-363`).

| ID | Case | Acceptance criterion |
| --- | --- | --- |
| AC-1.1 | Normal | Given no Codex (API) account exists, when the user activates a key for the first time, then exactly one account with provider `codex-api` exists, its home is a new directory in the existing managed layout `<storageRoot>/provider-accounts/codex-api/<profileId>` (`provider-account-route.ts:68-109`), Ptah creates that home before the key reaches it, the key is then active there, and the ambient home is unchanged. |
| AC-1.2 | Normal | Given no Codex (API) account exists, when the user saves a key with intent `store-only`, then the key is in Ptah's saved-key slot, Ptah creates no account and no directory, and no home is activated. |
| AC-1.3 | Normal | Given the Codex (API) account exists, when the user activates a key again, then Ptah creates no second account and no second home. The same API home receives the change. |
| AC-1.4 | Normal | The API home path depends on the profile ID only. A test with two different labels, one of which has the form of an opaque ID, shows the same path rule. On Linux and macOS the API home directory has mode `0700`. |
| AC-1.5 | Normal | Given a provisioning request is replayed after an application restart, then the result is the same single account (`provider-account.service.ts:233-255`). Given two processes provision at the same time, then one account exists, the other attempt fails safely (`provider-account-route.ts:117-121`), and its retry finds the account. |
| AC-1.6 | Normal | Given no API home exists, when the user starts the first activation, then the confirmation describes a new, signed-out API home: it states no replacement of an account and no ChatGPT sign-out. The user confirms once. Ptah does not return `confirmation-required` only because provisioning created the home. |
| AC-1.7 | Invalid | Given a directory already exists at the managed path, when Ptah provisions, then Ptah does not adopt that directory (`provider-account-route.ts:111-123`), the result reports a failure with a safe summary, no key is activated, and the ambient home is unchanged. Provisioning runs before any slot or marker change (D-P12), so the slot and every marker are unchanged: a saved key stays saved, and new input of a combined save is not saved (`storage: 'unchanged'`). |
| AC-1.8 | Invalid | Given the new API home resolves to the same canonical path or route fingerprint as the ambient home, registered (`provider-account.store.ts:385-389`) or not (`codex-home-registry.ts:72-77`), then provisioning refuses with `conflict`, no key is activated, and the ambient home is unchanged. |
| AC-1.9 | Dependency failure | Given the storage root or the account database is unavailable at the first activation, then the command fails closed: the result states that activation failed at provisioning, and no Codex home receives the credential. The slot and every marker are unchanged (D-P12): a saved key stays saved, and new input of a combined save is not saved (`storage: 'unchanged'`). In the legacy state the API connection keeps the ambient home as before (AC-7.7). In any other state it does not start to use the ambient home. The next activation provisions without a second account. |
| AC-1.10 | Dependency failure | Given provisioning fails after it created the directory, then Ptah removes the directory only when it is the attempt's own, empty, accessible leaf with the same identity. A replaced, non-empty or inaccessible path stays (`provider-account-route.ts:147-156`). A retry never adopts a path that an earlier attempt left (RK-12). |

### FA-2 Key commands target the correct home

- **Actor**: the user in the Codex (API) card and the Codex Accounts view. **Affected systems**:
  the RPC methods `auth:setApiKey` (Codex save), `auth:activateSavedCodexKey`,
  `auth:setCodexActiveAccountConsent` and `auth:deleteStoredKey` for `codex-api`
  (`api-key-methods.ts:203-210,289-305,437-442`), and `auth:codexLogin` for the ChatGPT sign-in
  (`interactive-login-methods.ts:60-88`).
- **Capability**: each command acts on one target home, chosen by the state (table below).
- **Outcome**: after separation, an action on one connection never changes the credential or the
  activation state of the other connection, except through the existing slot rule.

Target home of each command (Decision D-P11):

| Command | Before separation (legacy or neither state) | After separation |
| --- | --- | --- |
| Activate a saved key, or save with `store-and-activate` | Provisions the API home (FA-1) before any slot or marker change (D-P12), then activates the key in it. In the legacy state this is the migration (FA-7): from the saved slot (D10), or with new input (AC-7.12). | The API home. |
| Save with `store-only` | Ptah's saved-key slot only. No home signs in or out. The existing slot rule clears every marker (`codex-home-auth.service.ts:166-167`, `codex-activation-state.ts:73-78`), so a connection that used a marker is not ready until a key is activated again (AC-6.13, AC-7.11). | Same. |
| Delete the key | Today's behavior on the ambient home, by branch (`api-key-methods.ts:333-334,407-414`): C signs the home out when Ptah owns its sign-in; I removes the key only and reports `logout: 'skipped'`; D removes the key only and leaves the home as it is (`logout: 'unchanged'`). | The same branches on the API home. The ambient home is not changed. |
| External-account consent (confirm, stop) | The ambient home, as today. | The API home only. A consent makes the API connection ready (AC-3.8). Ptah never applies consent or its withdrawal to the ambient home after separation. |
| ChatGPT sign-in | The ambient home. | The ambient home. |

| ID | Case | Acceptance criterion |
| --- | --- | --- |
| AC-2.1 | Normal | Given the ambient home is signed in with ChatGPT, when the user activates a key, then the account probe of the API home reports `apiKey`, the API home snapshot reports `ptahActivated: true`, the account probe of the ambient home still reports `chatgpt`, and the ambient home is unchanged. |
| AC-2.2 | Normal | Given the separated state with the key active in the API home, when the user deletes the key, then the result reports `storage: 'deleted'` and `logout: 'signed-out'`, the account probe of the API home reports signed out, the Codex (API) account and its home stay (D-P8), and the ambient home is unchanged. |
| AC-2.3 | Normal | Given the separated state with the key active in the API home, when the user completes a ChatGPT sign-in, then only the ambient home changes, the API home still reports `apiKey`, and a new API-connection start is admitted. |
| AC-2.4 | Normal | The markers and the revision of each home are independent. A command on one home leaves the `ptahActivated`, `activeAccountConfirmed` and `revision` values of the other home the same. The only exception is the existing slot rule: a save or a delete of the key clears every marker, because the old key no longer matches the slot. |
| AC-2.5 | Invalid | Given a command carries a stale `expectedRevision` of its target home or a wrong confirmation letter, then the command refuses with `confirmation-required` (`api-key-methods.ts:323-349`) and changes no home. |
| AC-2.6 | Invalid | Given the API home changed identity after provisioning (directory replaced or turned into a link), then every key command that targets it refuses with `route-changed` or a safe refusal (`provider-account-route.ts:49-61`, `codex-home-registry.ts:255-269`), and Ptah writes no credential to any home. |
| AC-2.7 | Dependency failure | Given the Codex executable, the login service, the account probe or the marker storage fails, each key command on its target home keeps the three existing kinds of outcome (`api-key-methods.ts:317-420`). (1) Preflight refusal, before any slot, marker or home change: `success: false` with `storage`, `activation` and `logout` all `'unchanged'`, and the reason `confirmation-required` (stale revision, wrong letter, or a target home whose account is unknown or missing, so no activation letter exists, `:323-349`), `busy` (`:326`), `unavailable` (no auth service, or `activate` with no login service, `:325,357`), `key-missing` or `key-unreadable` (`:352-356`). A refusal inside the transition before the attempt reports `confirmation-required`, or `storage-failed` when the marker storage is unreadable (`:401-406`). (2) Attempted failure: the login ran and failed, or a combined save found no login service: `activation: 'failed'` with `activation-failed` or `unavailable` (`:420`), next to the storage outcome of a combined save. (3) Unconfirmed success: the login succeeded, but Ptah cannot confirm ownership: `activation: 'unconfirmed'` with `ownership-unconfirmed` (`:419`). A delete reports `storage: 'deleted'` and then the logout result of its branch (`:407-414`): C `signed-out`, `failed` (`logout-failed`), or `skipped` (`ownership-unconfirmed`) when Ptah did not attempt the sign-out; I `skipped` (`ownership-unconfirmed`); D `unchanged`. Ptah never reports a verified sign-out, a verified activation or an activation failure when nothing was attempted or the final state is unknown. A saved key stays saved after a failed activation. The ambient home is unchanged. Tests cover each kind and each delete branch on the API home. |
| AC-2.8 | Dependency failure | Given the account store fails on a host that supports provider accounts, when a key command must resolve the API home, then the command refuses with a safe refusal and does not act on the ambient home (D-P9). |
| AC-2.9 | Normal | Given Ptah has no saved key and the target home (table above) holds an external API-key sign-in, when the user confirms external use, then only that home gets `activeAccountConfirmed`. When the user stops it, only that home loses it (`api-key-methods.ts:296-303,346-349`, `codex-home-auth.service.ts:161-164`). The markers of the other home stay the same. A consent makes the connection that uses that home ready and admitted: in the separated state, the API connection on the API home (AC-3.8). A test covers confirm and stop with no saved key in both states. |

### FA-3 Connection status and admission per home

- **Actor**: the Codex group in Settings, explicit connection checks, and chat and lane admission
  (`CodexHomeAuthService.admit`, `codex-home-auth.service.ts:116-123`).
- **Capability**: each connection reports and admits against its own home. Exclusion is per home,
  as Claude locks per route (`provider-account.store.ts:851-857`).
- **Outcome**: both connections can be ready and usable at the same time.
- **Existing port to call**: `CodexHomeCoordinator` keys reservations, leases and the credential
  revision by route fingerprint (`codex-home-coordinator.ts:36-63`). Its spec already proves that
  two homes change in parallel (`codex-home-coordinator.spec.ts:91`, "allows simultaneous changes
  on different homes"). Today the host queue keeps one `pending`, one `revision` and one evidence
  value for all homes (`codex-home-auth.service.ts:72-87,107-110`), admission refuses while any
  transition is pending (`:118`), and the status cache counts every Codex transition with one
  counter (`auth-status-cache.ts:92,96-105,248,262`). The observable results below require per-home
  scope for the host queue and for the pending counter. The calls to the coordinator are what this
  task adds.
- **Existing same-home test stays unchanged**: the spec `codex-home-auth.service.spec.ts:278-290`
  ("blocks both routes across windows through terminal cancellation") uses one home for both peer
  service instances and for the pending transition. It pins same-home exclusion across service
  instances, which AC-3.4 keeps. Its assertions do not change. The new cross-home tests use a
  second physical home (AC-3.3) and alternating reads of two physical homes (AC-3.5).

| ID | Case | Acceptance criterion |
| --- | --- | --- |
| AC-3.1 | Normal | Given the ambient home holds a ChatGPT sign-in and the API home holds the Ptah-activated key, then the Codex (subscription) status and the Codex (API) status both report ready at the same time. |
| AC-3.2 | Normal | In the separated state, admission of the subscription connection reads the ambient home only, and admission of the API connection reads the API home only. The one exception is a verified legacy resume, which reads its stored ambient home (AC-4.10). A test that changes one home changes the admission result of that connection only. |
| AC-3.3 | Normal | Given a ChatGPT sign-in is open in the ambient home, then a new API-connection start is admitted, an API status read returns the real state of the API home (not stale and not busy), and an API key command with the current revision runs. Given a key transition is open in the API home, then a new subscription start is admitted, a subscription status read returns the real state of the ambient home, and a ChatGPT sign-in can start. A running turn on either connection does not stop. After both transitions end, each home holds the marker that its own transition set. The test uses two physical fixture homes with distinct identities, not the single home of the existing spec. |
| AC-3.4 | Invalid | Given a transition is open on a home, then a new start, a status read or a command on that same home is refused as busy or reported as stale, as today. A command with a stale revision of that home refuses with `confirmation-required`. The existing spec `codex-home-auth.service.spec.ts:278-290` pins this rule for one home across two service instances and stays unchanged. |
| AC-3.5 | Normal | Alternate status reads of the two homes do not change the revision of either home. A confirmation built from a read of one home stays valid after a read of the other home. The test alternates reads of two physical fixture homes and then runs a command with the revision of the first read. |
| AC-3.6 | Invalid | Given the API home is signed out or holds a ChatGPT sign-in, then the API connection is not admitted. The refusal uses the existing safe message of that path, without a path (chat: `codex-runtime-composition.ts:864-866`; lane: `codex-lane-composition.ts:331-333`). The subscription connection is not affected. |
| AC-3.7 | Dependency failure | Given the API home cannot be read, then the Codex (API) status reports unknown or unavailable, the API connection is refused, and the Codex (subscription) status keeps its own value. |
| AC-3.8 | Normal | External consent makes the API home usable. Given the separated state, no saved key, and an API-key account in the API home that Ptah did not activate, when the user confirms external use (copy E) with the current revision of the API home, then the API home snapshot reports `activeAccountConfirmed: true`, the Codex (API) status reports ready, and a new API-connection start is admitted in the API home. After an application restart, both stay true while the API home still reports that account and no key is saved. The markers and the admission of the ambient home do not change. This needs no `ptahActivated` marker: the two markers are mutually exclusive (`codex-activation-state.ts:6-8,24-29`), and admission accepts either one with a live API-key probe (`codex-home-auth.service.ts:116-123,161-164`). |
| AC-3.9 | Invalid | Given the separated state with consent in the API home, when the user stops external use, then the API connection is refused for new starts, also after a restart, and no new start moves to the ambient home. Only a new explicit consent with the current revision admits again. A marker loss is not a consent: when an unknown probe, a key save or an account change clears the marker of the API home, the API connection stays refused, and the card offers activation or a new consent for the API home only (AC-7.10). Ptah never retargets consent to the ambient home after separation, also when the ambient home holds an external API account. |

### FA-4 Launch path: `CODEX_HOME` on every process of the API connection

- **Actor**: the Ptah host when it starts a Codex child process. **Affected systems**: every
  consumer in the consumer table.
- **Capability**: after separation, each new process of the API connection runs with `CODEX_HOME`
  set to the API home. The home comes from the admitted route (`CodexAdmittedRoute.codexHome`,
  `codex-account-admission.port.ts:25-34`). Claude passes the directory of its admitted route to
  each child explicitly (`claude-cli.adapter.ts:279`, `claude-certified-launch.ts:396`). The Codex
  field is declared with no implementation, and no child receives it automatically. The
  implementation of `admitCodexRoute`, its callers and the explicit pass to each child are what this
  task adds.
- **Outcome**: a new start of the API connection never reads or writes the ambient home after
  separation. A resume follows its stored binding, as in Claude
  (`chat-slash-command-router.service.ts:139-152`). Claude reads a stored binding only for a resume
  (`:133-152`). A start without a session uses the selection, never a binding (`:153-169`). Codex
  keeps both rules (AC-4.10, AC-4.11).

| ID | Case | Acceptance criterion |
| --- | --- | --- |
| AC-4.1 | Normal | In the separated state, for each process kind of the API connection (chat start, Electron CLI lane, headless CLI lane, lane model catalog, lane preflight, background run, account probe, usage and plan-limit probe, key activation, key sign-out), every new start and every resume bound to the API home gives the child process `CODEX_HOME` equal to the canonical API home. The only other value is the ambient home of a verified legacy resume (AC-4.10). A test observes the environment that each child process actually receives, from the account route to the spawn, for each process kind. An existing spec already proves that a child spawn receives a profile home distinct from the host environment (`libs/backend/codex-runtime/src/lib/codex-app-server-process.spec.ts:988-1012`). The gap is end-to-end account-route coverage for every process kind. |
| AC-4.2 | Normal | For each process kind of the subscription connection, `CODEX_HOME` equals the ambient home, as before this change. |
| AC-4.3 | Normal | Lane connection and home (Decision D-P4). Before separation, every lane keeps today's behavior: the ambient home, with the connection read from the account of that home (`codex-lane-composition.ts:151-169`). After separation, an explicit API lane runs in the API home. A lane without a Codex connection choice first resolves one connection, then uses the home of that connection: the subscription connection in the ambient home when the ambient home holds ChatGPT; otherwise the API connection in the API home when the API home admits it; otherwise Ptah refuses the lane with its existing safe message. An ambient home whose account Ptah cannot read gives a refusal. Ptah never moves a lane to the API connection because a probe failed. The same rules apply to the headless CLI lanes. |
| AC-4.4 | Normal | A new chat session or lane on the API connection stores the API home as its `normalizedHome`. A resume of that session uses the same API home. |
| AC-4.5 | Invalid | Resume follows the stored binding. Ptah opens the stored home with the stored connection and admits that home for that connection. It never substitutes the current home of the connection, and a migration or a new default never rebinds an existing session. A session stored in the ambient home before the migration resumes there only as a verified legacy resume (AC-4.10); otherwise Ptah refuses it with the existing safe message of the path (AC-4.11). This applies to chat and to lanes (today the lane resume compares only the connection, `codex-lane-composition.ts:175-183`). The session never runs under the payer of the other connection. |
| AC-4.6 | Invalid | Given the API home changed identity after provisioning, when a process of the API connection must start, then Ptah refuses the start (`route-changed`) and starts no process. |
| AC-4.7 | Dependency failure | Given the API home cannot be resolved in the separated state (store read failure, registry degraded), then no new start of the API connection and no resume bound to the API home starts, and none of them starts with the ambient home. A verified legacy resume depends only on its stored home and its own admission (AC-4.10). Errors and logs contain no home path (`codex-lane-composition.ts:331-333`). |
| AC-4.8 | Normal | Test matrix (see the table below): each listed path uses the expected home, observed through the child environment. |
| AC-4.9 | Dependency failure | The headless CLI host (`cli-engine`) follows FA-4 for its Codex lanes (`codex-lane-runtime-composition.ts:140-155`, admission at `:165-172`). Its fallback follows D-P9: when the host does not support provider accounts, its lanes keep today's single-home behavior; when it supports them and its account store is missing or fails, it refuses the API connection and never starts it with the ambient home. One test covers each case. The architecture phase confirms with `file:line` evidence which case applies to this host (`decisions.md` D21). |
| AC-4.10 | Normal | Verified legacy resume (D-P13). Given the separated state and an API-connection session (chat or lane) whose stored binding names the ambient home, when the user resumes it while the ambient home admits `codex-api`, then all five effects follow the execution home, the ambient home: (1) admission checks the ambient home for `codex-api`, not the API home; (2) every child process of that run receives `CODEX_HOME` equal to the ambient home; (3) its turns record usage under the usage reference of the ambient home; (4) its session owner, lane owner and spend key come from the ambient home, as session matching already keys on the execution home and refuses a conflicting bound key (`plan-limits-snapshot.service.ts:514-517,560-576`), so its new spend goes to the ambient address and the session keeps its owner match; (5) it appears among the consumers of the ambient home and never among those of the API home (AC-6.3). Every other API run, including a fresh start at the same time, uses the API home for all five. The same holds after an application restart. |
| AC-4.11 | Invalid | Given a resume whose stored binding is missing, does not normalize, names another connection or another workspace, or whose ambient home no longer admits `codex-api`, then Ptah refuses the resume with the existing safe message of the path and starts no process. It never rebinds the session to the API home. A stored binding is read only for a resume. A fresh start never uses the stored binding of another session as its home or as its fallback, also when the API home is not admitted: the fresh start is then refused (AC-7.10). |

AC-4.8 matrix. "Both API" means the ambient home holds the Ptah-activated key from before the
migration and the API home holds the Ptah-activated key. "Only API home ready" means the ambient
home is signed out.

| Path | Both API | Only API home ready | Ambient ChatGPT, API home ready |
| --- | --- | --- | --- |
| Explicit API chat start or lane | API home | API home | API home |
| Lane without a connection choice | API connection, API home | API connection, API home | Subscription, ambient home |
| Resume of a session stored in the API home | API home | API home | API home |
| Resume of an API session stored in the ambient home before the migration | Ambient home (verified legacy resume, AC-4.10) | Refused | Refused |
| Fresh API start while an API session bound to the ambient home exists | API home | API home | API home |
| Lane model catalog and lane preflight for the API connection | API home | API home | API home |
| Subscription start | Refused | Refused | Ambient home |

In every column, when the API home also loses its marker (AC-7.10), a fresh API start is refused.
The stored ambient binding of another session never serves it (AC-4.11).

### FA-5 Usage and plan-limit attribution per home

- **Actor**: the usage ledger, the usage import discovery (`CodexHomeRegistry.distinctUsageRoots`,
  `codex-home-registry.ts:147-187`, reached through `codex-account-ref.service.ts:47-62`, plus the
  launched-home set in `apps/ptah-electron/src/di/codex-usage-roots.ts:109-171`), and the plan-limit
  cards (`provider-rpc.handlers.ts:272-301`).
- **Capability**: usage and plan-limit data are attributed to the home that produced them, the
  execution home. The owner functions already accept a home (`provider-owner.resolver.ts:492-531`).
  Ptah passes the execution home: the API home for every new start, the ambient home for a verified
  legacy resume (AC-4.10).
- **Outcome**: plan-limit cards never mix the API home and the ChatGPT home. The API card stays
  spend-only, because an API key has no plan windows: discovery builds it with
  `codexApiEntry` and `spendOnlyEntry` (`plan-limit-owner-discovery.service.ts:717-721,766-777`).

| ID | Case | Acceptance criterion |
| --- | --- | --- |
| AC-5.1 | Normal | In the separated state, each turn on the API connection records usage under the usage reference of its execution home: the API home for every new start and every session bound to the API home, the ambient home only for a verified legacy resume (AC-4.10). A turn on the subscription connection records usage under the usage reference of the ambient home. The references of the two homes are different. |
| AC-5.2 | Normal | Given the API home and the ambient home each have a readable sessions folder, then the usage import discovery lists them as two distinct roots, and it attributes the session files of each home only to the account of that home. This stays true after an application restart, without the in-memory launched-home set (`codex-usage-roots.ts:40-45`). |
| AC-5.3 | Normal | The Codex (subscription) plan-limit card shows only data read from the ambient home. The Codex (API) card stays spend-only and shows no plan window. In the separated state its owner and its spend key come from the API home: Ptah passes the API home to `ownerForCodexApiHome(home)` and `codexApiSpendOwnerKey(home)` (`provider-owner.resolver.ts:505-515`) in discovery (`plan-limit-owner-discovery.service.ts:717-721`). A session owner and a lane owner come from the execution home of that session or lane: Ptah passes it in route-based session owners (`provider-owner.resolver.ts:655`) and in lane owners (`lane-owner.resolver.ts:146-148`), also for headless lanes. These three call without a home today. The Electron chat owner port (`codex-runtime-composition.ts:924-931`, used at `codex-chat-host-ports.ts:265-270`) and session matching (`plan-limits-snapshot.service.ts:514-517,560-576`) already pass the execution home and keep that rule. The `codex-api` branches of `ownerForProviderKey` (`provider-owner.resolver.ts:387`) and `ownerForCredential` (`:415`) return the ambient default and have no production caller for `codex-api` today; no owner of an API run may come from them unless the caller passes the execution home. Ptah adds no new cache and no new card. |
| AC-5.4 | Invalid | Given one home is reached both by the registry and by the launched-home set with a different claim, then the home appears once and has one usage reference (`codex-usage-roots.ts:124-164`). |
| AC-5.5 | Dependency failure | Given the registry cannot be read, then the listing reports `coverage: 'partial'` (`codex-usage-roots.ts:112-117`), and Ptah attributes no API-connection usage to the ambient home. |
| AC-5.6 | Normal | Usage and spend recorded before the migration keep their recorded owner. Ptah does not rewrite them (Decision D-P6). New usage and spend of a verified legacy resume also go to the ambient home and its spend address (AC-4.10). The Codex (API) card shows the owner and spend of the API home and does not add the ambient-address spend to that figure. |
| AC-5.7 | Dependency failure | Given interleaved refreshes of both cards, a missing read and a late response from an earlier read, then each card shows only data with the evidence of its own home. The tests use a distinct fixture identity per home. Equal window values alone do not count as proof. |
| AC-5.8 | Normal | Given a verified legacy resume and a fresh API start run at the same time, with a distinct fixture usage reference for each home, then each turn's usage reference, owner key and spend key come from its own execution home. The resumed session keeps a non-null owner match with the ambient owner, and the fresh session's owner is the API home. Neither session's new spend appears under the other home. After an application restart and a second resume of the same session, the same holds. |

### FA-6 Settings UI: confirmations, Codex group and Codex Accounts view

- **Actor**: the user in Settings, the Codex group and the Codex Accounts view
  (`libs/frontend/chat/src/lib/settings/providers/`).
- **Capability**: the UI shows two independent connections. Every confirmation uses the existing
  copy branches A, B, C, D, E, F, H and I (`codex-connection-confirmation.ts:130-223`), fed with the
  snapshot of the **target** home and with the consumers bound to that home. The input already has
  `home`, `apiConsumers` and `subscriptionConsumers` (`:134`).
- **Outcome**: a confirmation or a result states every true effect on the target home, no false
  effect on the other home, and no effect that its action cannot cause. Replacement language
  appears only for an action that activates a key.

| ID | Case | Acceptance criterion |
| --- | --- | --- |
| AC-6.1 | Normal | In the separated state, and for the first activation into a new API home, each confirmation of an API-key action (save and activate, activate, replace, remove, sign in a signed-out home) uses the copy branch chosen from the snapshot of the API home. It does not state that Codex (subscription) stops, that the ambient home signs out of ChatGPT, or that Codex (subscription) needs a ChatGPT sign-in afterwards. This covers the current copies A, C, F and H (`codex-connection-confirmation.ts:140-147,168-175,204-215,216-223`). |
| AC-6.2 | Normal | In the separated state, the ChatGPT sign-in confirmation uses the snapshot of the ambient home. When the ambient home holds an API key (for example after the migration, D10), the copy still states that the ambient home leaves that API account, because that is true. It does not state that Codex (API) stops, and it does not state that the saved key becomes inactive (the current key line, `codex-connection-confirmation.ts:152-157`), because the key stays active in the API home (current copy B, `:148-167`). A live verified legacy resume is bound to the ambient home, so it appears as affected (AC-6.3). |
| AC-6.3 | Normal | The "Affected now" line of each confirmation lists only the consumers bound to the target home (`codex-connection-confirmation.ts:126-128`). A live verified legacy resume is a consumer of the ambient home: it appears in the confirmations of actions on the ambient home (for example the ChatGPT sign-in and the separate sign-out of AC-7.8) and never in those of the API home (AC-4.10). |
| AC-6.4 | Normal | A confirmation that activates or replaces the API key states that OpenAI bills Codex (API) requests to the API account of the key. In the separated state it does not state that every Codex request is billed to the key (current text at `codex-connection-confirmation.ts:137-138`). |
| AC-6.5 | Normal | The Codex group shows Codex (subscription) and Codex (API) with independent status. Both can show ready at the same time (AC-3.1). |
| AC-6.6 | Normal | In Electron the user can open a Codex Accounts view from the Codex settings. It lists the default Codex account (the ambient home) and the Codex (API) account as two separate entries. Each entry shows its label and the state of its own home (AC-3.1). When no Codex (API) account exists yet, the view shows that. No entry shows a home path. A key hint, if shown, uses the existing masked form (`codex-connection-confirmation.ts:119-123`). The view is the Accounts tab with the provider input `codex-api` (AC-8.3), reached from the `codex-api` drawer (AC-8.4), and its default-account entry is a separate Codex row (AC-8.7). The `design` phase owns the layout and any optional Add action. |
| AC-6.7 | Normal | In the legacy state the current shared-home copy stays only for the actions that still target the ambient home (FA-2 table): key deletion (C, D, I), external consent and its withdrawal (E, stop) and the ChatGPT sign-in (B). For these actions the copy is still accurate. An activation or a save with `store-and-activate` in the legacy state is the migration and uses the migration copy (AC-7.1 or AC-7.5), never the shared-home copy A, F or H. The Codex (API) settings offer the migration (FA-7). |
| AC-6.8 | Invalid | Given the API home holds a ChatGPT sign-in made outside Ptah, then each action states only its own effect on the API home. (1) An activation (save with `store-and-activate`, activate; current copy A) states that the key replaces the ChatGPT sign-in of the API home. (2) The deletion of an inactive saved key (current copy D, `codex-connection-confirmation.ts:176-195`) states that the key is not active and that the ChatGPT sign-in of the API home stays; its result is `storage: 'deleted'` with `logout: 'unchanged'`. (3) A store-only save claims no replacement, no sign-in and no sign-out; its result is `storage: 'saved'` with `activation: 'unchanged'`. None of them lists consumers of the subscription connection or states that Codex (subscription) stops. A test covers each of the three with this occupant. Copy I likewise states only that Ptah removes the key and does not sign the home out. |
| AC-6.9 | Dependency failure | Given the status of the API home cannot be read, then the Codex (API) card and its Accounts entry show unknown or unavailable, and no confirmation lists consumers of the subscription connection as affected. |
| AC-6.10 | Normal | Before and after screenshots exist from the Electron app, with an isolated profile, in the light theme and the dark theme (`CLAUDE.md`, "Mandatory visual checks"). They include the changed Codex surfaces, the new Codex Accounts view and the Claude Accounts tab, which must look and behave as before (NFR-7). |
| AC-6.11 | Normal | The `gemini-api` connection keeps its drawer tabs (Overview, Credentials, Models) and gets no Accounts view (`connection-kind.ts:49-55`). AC-8.5 holds the explicit test. |
| AC-6.12 | Normal | Claude Accounts behavior is unchanged. FA-8 holds the checks (AC-8.2, AC-8.3, AC-8.4, AC-8.6). |
| AC-6.13 | Normal | The UI reports each command result as the backend reports it (AC-2.7). A preflight refusal shows that nothing changed. An attempted activation failure shows a failed activation and the storage outcome (key saved or not). An unconfirmed activation shows an unconfirmed state, not an active key and not a failure. A deletion shows the logout result of its branch: signed out or failed (C), not signed out (I), or no change to the home (D). After a store-only save that cleared a marker under the slot rule, the card and the status show the new state at once (for example: key saved, not active); no text states that the connection stays ready. |

### FA-7 Migration from the legacy state

- **Actor**: a user who activated the Codex API key in the ambient home before this change, or
  who confirmed an external API account there. **Affected systems**: the new API home, Ptah's
  saved-key slot, the markers.
- **Capability**: a user-confirmed path from the legacy state to the separated state, in two forms
  (Terms).
  - **Migration from the saved slot** (`decisions.md` D10): it activates the key from Ptah's own
    saved-key slot in the API home. It is the existing `activate` action on one target home, which
    does not clear the slot and clears only the marker of its target home
    (`codex-home-auth.service.ts:168-172,210-212`), plus provisioning (FA-1). The ambient marker
    and its admission stay until the migration completes.
  - **Migration with new input**: when Ptah has no saved key (AC-7.5) or the user enters a new key
    in the legacy state, a save with `store-and-activate` into the API home, plus provisioning. The
    existing slot rule clears every marker before Ptah writes the slot
    (`codex-home-auth.service.ts:166-167,176`, `codex-activation-state.ts:73-78`), and a consent
    marker is valid only while no key is saved (`codex-home-auth.service.ts:256-258,278`). The
    ambient admission therefore ends when the slot changes. AC-7.12 defines each side of that point.
- **Outcome**: after the migration, every new start of the API connection uses the API home. The
  migration itself does not change any credential of the ambient home.

| ID | Case | Acceptance criterion |
| --- | --- | --- |
| AC-7.1 | Normal | Migration from the saved slot. Ptah detects the legacy state with Ptah's saved key active in the ambient home (`ptahActivated`) and offers the migration in the Codex (API) settings. The confirmation states that Ptah activates the saved key in a new home of its own, that the ambient home stays signed in with the API key, and that other tools that use the ambient home keep billing to that key. Ptah starts no migration step without this explicit confirmation. This text applies only to the migration from the saved slot. AC-7.5 has its own text and its own test. |
| AC-7.2 | Normal | Until the migration completes, the API connection keeps working in the ambient home as before. For a migration with new input, this holds only until Ptah changes the slot (AC-7.12). An application update alone leaves the ambient home unchanged. Decision D-P7. |
| AC-7.3 | Normal | After the migration completes, every new start of the API connection uses the API home (FA-4). A resume follows its stored binding (AC-4.5). The confirmations follow FA-6. |
| AC-7.4 | Normal | The migration never reads, copies or moves a file or keyring entry of the ambient home. A credential that reaches the API home comes only from Ptah's own saved-key slot or from new user input. |
| AC-7.5 | Normal | Migration with new input. Given the ambient home holds an API key that Ptah did not save (`activeAccountConfirmed` without a Ptah-saved key, current copy E, `codex-connection-confirmation.ts:196-203`), then the migration asks the user to enter a key for the API home. Given the legacy state with a saved key, a new key that the user enters to replace it starts the same migration with new input. In both cases the confirmation states that Ptah saves the new key and activates it in a new home of its own; that Ptah stops using the ambient home for Codex (API) when it saves the key, also if a later step fails; and that the ambient home stays signed in with its current API account for other tools. It does not use the AC-7.1 text and does not state that a saved key stays active in the ambient home. A test checks this text for each case, separately from the saved-key text of AC-7.1. The credential of the ambient home is unchanged. Failures follow AC-7.12. |
| AC-7.6 | Invalid | Given a migration step carries a stale revision of its target home, then the step refuses with `confirmation-required` and changes no home. |
| AC-7.7 | Dependency failure | Given a migration from the saved slot, when provisioning or activation in the API home fails, then the legacy state stays: the ambient marker and its admission do not change, the ambient home is unchanged, and the API connection works there as before. The result names the failed step (provisioning or activation). A failed activation keeps the provisioned account, as a failed Claude sign-in keeps its account (`provider-account-actions.service.ts:693-696`). The migration offer stays visible, also after a restart. A retry is the same command and creates no second account. The same holds for a migration with new input that stops before Ptah changes the slot (AC-7.12, row 1). |
| AC-7.8 | Normal | Settled by `decisions.md` D10 (option A). The migration activates the key from Ptah's saved-key slot in the API home and reads no file of the ambient home. The migration does not change the ambient home. Ptah signs the ambient home out of the API key only through a separate action after the migration, with its own explicit confirmation, which states that other tools that use this home lose the API sign-in. The ChatGPT sign-in in the ambient home replaces that key, and its confirmation states that local effect (AC-6.2). A failure of that separate action does not change the separated state. |
| AC-7.9 | Dependency failure | While the migration runs, the Codex (API) card shows busy, and the subscription connection is not blocked (AC-3.3). Given the application ends during a migration from the saved slot: before Ptah writes the marker of the API home, the restart shows the legacy state and the offer, with at most one account; after that write, the restart shows the separated state. No pending state needs a restore, because the transition writes the marker last (`codex-home-auth.service.ts:210-212`) and does not clear the ambient marker. For a migration with new input, AC-7.12 gives the restart result of each point. |
| AC-7.10 | Dependency failure | Separation is one-way (D-P10). Given the separated state, when the API home loses its marker (a failed or unknown account probe, a key change, a sign-in made outside Ptah), then a new start of the API connection does not use the ambient home, even if the ambient home still holds a marker. Ptah refuses it with the safe message, and the card offers activation into the API home, or, with no saved key and an external API account in the API home, a new consent for the API home (AC-3.8, AC-3.9). The marker loss itself never re-admits (RK-11). |
| AC-7.11 | Normal | Given the legacy state, when the user saves a new key with `store-only`, then the existing slot rule clears every marker, the state becomes the neither state, and the card shows that state truthfully. The migration of D10 needs no save, so the migration itself does not cause this. |
| AC-7.12 | Dependency failure | Migration with new input (D-P12). Ptah provisions the API home before it changes the slot or any marker. Each point where the migration can stop has the result, admission, offer and restart state of the table below. When the application ends between two points, the restart shows the row of the last completed point: after the invalidation, row 3; after the slot write, row 4; after the API marker, row 5. In every row, the credential of the ambient home is unchanged, at most one Codex (API) account exists, and Ptah never writes back or restores a marker that the slot rule cleared. Admission comes back only through a completed activation in the API home or, before separation and with no saved key, through a new explicit consent with the current revision (copy E). Tests cover each row twice: with no saved key (AC-7.5), and with a new key that replaces the saved key in the legacy state. |

AC-7.12 table. "Invalidation" is the existing slot rule that clears every marker before the slot
write (`codex-home-auth.service.ts:166-167`). Result fields follow AC-2.7.

| Point where the migration stops | Command result | API connection after it | Offer on the Codex (API) card | After a restart |
| --- | --- | --- | --- | --- |
| 1. Before any change: a preflight refusal (AC-2.7), a stale revision, or a provisioning failure | `storage: 'unchanged'`, `activation: 'unchanged'`, with the refusal reason or the failed provisioning step. The new input is not saved. | Legacy state: admitted in the ambient home as before. | The migration, unchanged. | The same. |
| 2. The marker storage fails at the invalidation | A failure with `storage` not `'saved'` (normally `storage-failed`, `api-key-methods.ts:401-406`). The new input is not saved. | Not admitted anywhere while the marker storage is unreadable (existing fail-closed rule, `codex-activation-state.ts:80-104`). | The migration again. | The persisted markers decide: the legacy state when the invalidation did not persist, else row 3. |
| 3. The slot write fails after the invalidation | `storage: 'failed'` (`storage-failed`), `activation: 'unchanged'`. | Neither state. Not admitted. | With a key still saved (the replaced key): activation of that key into the API home, or a new entry. With no saved key: the migration with key entry and, while the ambient home still holds the external API account, a new explicit consent for the ambient home (D-P11). | The same. |
| 4. The key is saved, and the activation in the API home fails or stays unconfirmed | `storage: 'saved'`, with `activation: 'failed'` (`activation-failed` or `unavailable`) or `activation: 'unconfirmed'` (`ownership-unconfirmed`). | Neither state. Not admitted. The external account of the ambient home cannot be admitted while a key is saved (`codex-home-auth.service.ts:256-258,278`). | Activation of the saved key into the API home, with no new entry (FA-1). | The same. |
| 5. The activation completes, and Ptah writes the marker of the API home | `storage: 'saved'`, `activation: 'activated'`. | Separated state: the API home. | None. | Separated state. |

### FA-8 Shared account code serves `codex-api` (S1, S2, S3)

- **Actor**: the Codex Accounts view and the drawer of the `codex-api` connection. **Affected
  systems**: three places that serve Claude today. The user cleared them under five binding
  conditions (`decisions.md` D18, D19).
- **Capability**: the shared account code also serves `codex-api`, as the comparison proposes
  (Part 3, S1 to S3). S4 is out of scope.
- **Outcome**: Codex and Claude use the same account surfaces, and Claude's observable behavior does
  not change.

| ID | Case | Acceptance criterion |
| --- | --- | --- |
| AC-8.1 | Normal | S1. The account RPC handler, today limited by `SERVED_PROVIDER = 'claude'` (`provider-account-rpc.handlers.ts:175`, provider guards at `:363,374,418,448,478`), also serves `codex-api` for the methods that the Codex Accounts view needs. The architecture and design phases name those methods. The Claude-only methods (for example `provider:getAmbientClaudeStatus`, `:264-266`, guard at `:418`) keep their refusal of every other provider with `wrong-provider`. `provider:revealAccountEmail` keeps its profile check (`:399-401`). |
| AC-8.2 | Normal | S1 Claude identity. A new test calls every account RPC method with its own valid parameter shape for Claude, on the same fixtures before and after the change, and proves the same results: the same payloads, the same refusal codes and the same summaries. The methods whose schema has a provider field get `provider: 'claude'`. `provider:revealAccountEmail` gets only the `profileId` of a Claude profile fixture, because its strict schema accepts nothing else (`provider-account-rpc.schema.ts:100,166`). Separate assertions keep the existing refusals: (1) malformed input, for example a `provider` field on `provider:revealAccountEmail`, fails with `INVALID_PARAMS` in the parse step before any handler runs (`provider-account-rpc.handlers.ts:348-356`); (2) `wrong-provider` is asserted only for the methods with a provider guard: `listAccounts` (`:363`), `getAccountStatus` (`:374`), `getAmbientClaudeStatus` (`:418`, which also refuses `codex-api`), the write methods (`:448`) and the operation methods (`:478`), each with an otherwise valid request; (3) `provider:revealAccountEmail` keeps `missing-profile` for an unknown profile and `identity-unproved` for a profile that is not a signed-in Claude profile (`:399-401`). Every existing Claude spec stays unchanged (AC-8.6). |
| AC-8.3 | Normal | S2. The Accounts tab takes its provider as an input instead of the constant `PROVIDER = 'claude'` (`accounts-tab.component.ts:52`). The default value is `claude`. With `codex-api` it shows the Codex entries of AC-6.6. A new test proves that the Claude path (the default input and an explicit `claude` input) shows the same rows, offers the same actions and sends the same RPC calls with the same parameters as before. |
| AC-8.4 | Normal | S3. Only `codex-api` gains the Accounts tab. `connectionKind` keeps mapping every native API id to `api-key` (`connection-kind.ts:66`), and the `api-key` entry of the tab table stays `[OVERVIEW, CREDENTIALS, MODELS]` (`:51`). The Accounts tab of `codex-api` therefore comes from a rule keyed on the connection id `codex-api`, not on the kind. The drawer still drops the Accounts tab on a host without account support (`connection-detail-drawer.component.ts:244-246`). A new test proves that a `claude-cli` connection keeps the tab list `[OVERVIEW, ACCOUNTS, CREDENTIALS, MODELS]` (`connection-kind.ts:50`). |
| AC-8.5 | Invalid | S3 exclusion. An explicit test proves that `gemini-api` and every other connection of kind `api-key` get no Accounts tab: a user key connection with auth mode `apiKey`, and a connection with an unknown auth mode, which also maps to `api-key` (`connection-kind.ts:73,76`). |
| AC-8.6 | Normal | Every existing Claude spec stays green and unchanged as a whole: the task diff changes no existing test case, shared fixture, setup or expectation in any existing Claude spec file. New Claude identity tests are additions only. This includes the existing drawer test for an API id (`overview-tab.component.spec.ts:758`), which uses `gemini-api` and stays valid as written. |
| AC-8.7 | Normal | S4 stays out. The Codex Accounts view uses a separate Codex row for the default Codex account. The task diff does not change `accounts/ambient-account-row.component.ts` or `accounts/account-presentation.ts`. |
| AC-8.8 | Invalid | Any further change that would change Claude behavior is not made without the user's word first (`decisions.md` D19, condition 4). The architecture phase lists such an item as a question to the user, and the item stays out of the plan until the answer arrives. |

## Non-functional requirements

Each item has evidence from a repository rule or existing behavior, and each has a check.

| ID | Requirement | Evidence | Check |
| --- | --- | --- | --- |
| NFR-1 | No API key, token, token file content or keyring entry appears in logs, RPC results, error text or telemetry. | `context.md:86-90`; the Codex command reports separate outcome fields and hides transition errors (`api-key-methods.ts:387-390,400-420`); a failed command returns `false` without credential detail (`codex-home-auth.service.ts:175-176`). | Tests assert that a key fixture value is absent from logger calls and from serialized RPC results. Code review. |
| NFR-2 | No home path appears in RPC results, renderer state, UI text or logs. | `codex-account-admission.port.ts:26-27` ("for backend launch only"); `codex-lane-composition.ts:331-333`; `codex-usage-roots.ts:96-97`. | Tests assert that a home-path fixture is absent from serialized RPC results and logger calls. |
| NFR-3 | No account label appears in a home path. | `context.md:90`. | AC-1.4 test. |
| NFR-4 | The API home is created owner-only (`0700` on Linux and macOS), never adopts an existing directory, and refuses links in its parents. After a failed creation Ptah removes only its own empty, accessible leaf with the same identity. | `provider-account-route.ts:66-109,111-123,147-156`. | Unit tests for mode, for an existing directory, for a linked parent, and for a replaced or non-empty leaf after a failure. |
| NFR-5 | Fail closed: no error path lets a new start, a resume bound to the API home or a credential write of the API connection fall back to the ambient home. The API connection uses the ambient home only in the legacy state before separation (AC-7.2) and in a verified legacy resume, which follows its own binding and admission and is never a fallback (AC-4.10). After separation no error path reaches the ambient home (AC-7.10, AC-4.11). | `codex-usage-roots.ts:83-87` (fail closed); goal in `context.md:25-29`. | Dependency-failure criteria AC-1.9, AC-2.8, AC-4.7, AC-7.10, AC-7.12; invalid-case criterion AC-4.11. |
| NFR-6 | Electron first. Shared libraries stay compatible with the other hosts. A host that does not support provider accounts keeps the current single-home behavior and copy. A host that supports them refuses the API connection when its account store is missing or fails (Decision D-P9). | `CLAUDE.md` "Product focus: Electron first"; `codex-home-registry.ts:236-241,334-340`; Claude's split at `libs/backend/auth-providers/src/lib/di/register.ts:360-402` and `agent-process-manager.service.ts:1146-1154`. | Scoped typecheck and tests of the changed projects. Existing non-Electron specs pass. One test for each host case. |
| NFR-7 | Verification follows `CLAUDE.md`: scoped checks only, `typecheck-templates` after a template change, and the mandatory Electron visual check. The Claude Accounts tab is part of that visual check: both themes, before and after, with an isolated profile (`decisions.md` D19, condition 2). | `CLAUDE.md` "STRICT: Verification commands", "Mandatory visual checks". | Test report and PR comment with the Claude Accounts tab and the Codex surfaces, before and after, in both themes (AC-6.10). |
| NFR-8 | Claude's observable behavior and the `gemini-api` drawer do not change. | `context.md:77`; `decisions.md` D18, D19. | Every existing Claude spec passes with unchanged expectations (AC-8.6); one new Claude identity test for each of S1, S2 and S3 (AC-8.2, AC-8.3, AC-8.4); the exclusion test (AC-8.5). |

## Claude-touching items (settled scope)

Serving `codex-api` touches four places that serve Claude today. The user settled them
(`decisions.md` D18, D19). They are scope, not open risks.

| Item | Location | Status | Criteria |
| --- | --- | --- | --- |
| S1: the account RPC handler serves only Claude | `SERVED_PROVIDER = 'claude'` in `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:175`; refusals at `:363,448,478` | In scope | AC-8.1, AC-8.2 |
| S2: the Accounts tab fixes its provider | `PROVIDER` in `libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.ts:52` | In scope | AC-8.3 |
| S3: the drawer tab rule; the `api-key` kind is shared by `codex-api` and `gemini-api` | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts:49-78` | In scope | AC-8.4, AC-8.5 |
| S4: a generalization of the default-account row and the presentation helpers | `accounts/ambient-account-row.component.ts`, `accounts/account-presentation.ts` | Out of scope. A separate Codex row is used. | AC-8.7 |

The five binding conditions (`decisions.md` D19) and where this document checks them:

| # | Condition | Checked by |
| --- | --- | --- |
| 1 | No observable Claude behavior change. Every existing Claude spec stays green unchanged, and each of S1, S2 and S3 gets one new test that proves the Claude path is identical. | AC-8.2, AC-8.3, AC-8.4, AC-8.6, NFR-8 |
| 2 | The Claude Accounts tab joins the mandatory Electron visual check: both themes, before and after, isolated profile. | AC-6.10, NFR-7 |
| 3 | S3 adds no Accounts tab to `gemini-api` or to any other `api-key` connection, with an explicit test. | AC-8.4, AC-8.5 |
| 4 | Any further item that would change Claude behavior needs the user's word first. | AC-8.8, Handoff (constraint on architecture) |
| 5 | The independent review of the whole task diff lists every changed Claude path. | Handoff |

## Stakeholders

| Stakeholder | Interest |
| --- | --- |
| User with a ChatGPT plan and an OpenAI API key | Primary. Wants both Codex connections at the same time, with the correct payer for each. |
| User with only the subscription connection | No change in behavior or copy. |
| User with only the API connection | The API connection keeps working, also for lanes without a connection choice (AC-4.3). The first activation after this change creates the API home, and its confirmations describe that home. A user in the legacy state sees the migration offer. |
| Other tools that share `~/.codex` (the user's production app, the real `codex` CLI) | Their home changes only through an action that the user explicitly confirms. The migration does not change it (D10). |
| OpenAI billing | Each request bills the account of its connection. |
| Orchestrations that start Codex CLI lanes, in Electron and headless | Lanes keep working. Before separation nothing changes. After separation AC-4.3 decides the connection and the home. |
| Orchestrator, designer, architect, reviewers, tester, visual reviewer | Need checkable criteria and the decisions below. |

## Risks

| ID | Risk | Owner | Action |
| --- | --- | --- | --- |
| RK-1 | The host queue and the status-cache counter are global today (`codex-home-auth.service.ts:72-87,107-110,116-119`; `auth-status-cache.ts:92,96-105`). The queue is one per state storage (`codex-home-auth.service.ts:87`). It is unconfirmed whether two Electron windows share one state storage. | software-architect | Make both per home through the existing `CodexHomeCoordinator` (FA-3). Confirm the window case with `file:line` evidence before the architecture gate (`decisions.md` D21). |
| RK-2 | API sessions from before the migration are bound to the ambient home. | software-architect, senior-tester | Cover AC-4.5, AC-4.10, AC-4.11, AC-5.8 and the AC-4.8 matrix with tests. Owner discovery must keep the owner match of a verified legacy resume (AC-5.8). |
| RK-3 | A lane has no way to name the API connection today. `nativeConnectionId` accepts only Gemini connections (`libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.ts:27-50`). | software-architect | Choose the transport for an explicit API lane. Keep the current `ptah_agent_spawn` behavior. |
| RK-4 | If Codex stores credentials in the operating-system keyring, separation must hold per home in the keyring too. | software-architect (research if needed) | Confirm from Codex documentation, not from the user's keyring, that credential storage is per home. If not, define how the API home keeps its credential separate. |
| RK-5 | The API home starts without the user's `config.toml` and global `AGENTS.md` (D-P5). The two connections can then behave differently. | software-architect | List the settings that Ptah's own launch already supplies. Record any gap as a follow-up. Do not copy files. |
| RK-6 | On Windows, parent pinning is weaker (`provider-account-route.ts:83`) and mode `0700` does not apply. | software-architect, security review | State the Windows protection expectation in the plan. |
| RK-7 | S1, S2 and S3 change code that serves Claude today (settled scope, "Claude-touching items"). A Claude regression is the remaining risk. | software-architect, senior-tester, independent reviewer | Keep AC-8.2 to AC-8.6 and NFR-7. The review of the whole task diff lists every changed Claude path (Handoff). |
| RK-8 | Closed. The migration does not sign the shared `~/.codex` out (`decisions.md` D10). | — | — |
| RK-9 | The launched-home set is in memory, and a restart forgets it (`codex-usage-roots.ts:40-45`). | software-architect | Confirm that the registered Codex (API) account is in `distinctUsageRoots` (`codex-home-registry.ts:147-187`), so discovery of the API home does not depend on the in-memory set (AC-5.2). |
| RK-10 | The default plan-limit reader probes only the default home (`codex-account-usage.service.ts:710`). An explicit home goes through the shared client (`:347-367`). The card handler merges the default reader into the subscription card (`provider-rpc.handlers.ts:294-301`). | software-architect | Keep the subscription card on the ambient home. The API card stays spend-only, so it needs no plan read and no new cache (AC-5.3). |
| RK-11 | A reconcile clears the marker of a home whenever its probe does not report `apiKey`, also for an unknown result (`codex-home-auth.service.ts:253-261`). After the D10 migration the ambient home keeps its marker. A marker rule alone therefore moves the API connection back to the ambient home after one failed probe of the API home. The activation record holds only the slot generation and the live markers (`codex-activation-state.ts:10-13`), so it cannot tell a failed first activation from a completed separation followed by marker loss. | software-architect | Keep separation one-way (D-P10, AC-7.10). **Condition for Gate 2**: the architecture phase supplies durable, crash-safe evidence of separation beyond the live markers. The evidence survives marker loss and restart. Unreadable evidence refuses new API starts and never falls back to the ambient home. Gate 2 demonstrates crash consistency, and an unknown probe of the API home followed by a restart while the ambient home is still admitted, with no new API start in the ambient home. The evidence format is open; comparison C2 (markers only) is not assumed to suffice. |
| RK-12 | Provisioning uses one fixed request ID and one fixed label. A replay with a different stored label refuses with `conflict` (`provider-account.service.ts:250-255`), so a rename in the Codex Accounts view can block later activations. A crash between the directory creation and the account record leaves a leaf with no record, and the fixed path then refuses every retry (`provider-account-route.ts:117-121`). | software-architect, ui-ux-designer | Keep later activations working after a rename, if the design offers a rename. Define recovery from a leftover leaf without adoption (AC-1.10). A replay of the same Add alone cannot recover. Gate 2 shows a concrete escape from a repeated `EEXIST` refusal (`provider-account-route.ts:117-121,147-156`), and the rename case if the design offers rename (`provider-account.service.ts:250-255`). |
| RK-13 | The registry treats a missing store as `named-unavailable` (`codex-home-registry.ts:236-241`), and the registry gets no store when the store or the SQLite connection is not registered (`register-providers.ts:151-154`). An Electron host whose store failed to start could then look like a host without account support. It is unconfirmed whether the headless CLI host registers the store. | software-architect | Decide host support from the host, not from a store that opened (D-P9). Confirm the headless host with `file:line` evidence before the architecture gate (AC-4.9, `decisions.md` D21). |
| RK-14 | All markers live in one record (`codex-activation-state.ts:42-43,57-78`). `set` and `invalidateSlot` each read the whole record, change it and persist the whole record (`:57-78,93-104`). Per-home queues let two writers interleave, and one update can overwrite the other. | software-architect | Serialize the whole read, modify and persist sequence of the record across every writer, including the reconcile cleanup (`codex-home-auth.service.ts:255-260`) and the slot invalidation. Serialization of only the final write is not enough. Long transitions on different homes stay independent (AC-3.3). Tests cover independent marker updates on two homes and the global invalidation separately. |

## Decisions

| ID | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D-P1 | **Changed.** Ptah provisions the API home at the first activation of a key in a home (activate, save with `store-and-activate`, the migration), through the existing idempotent `addCodexAccount('codex-api', label, requestId)` with one fixed request ID. A store-only save provisions nothing. An explicit Add in the Codex Accounts view is optional and belongs to the design. | (a) automatic on the first key save (previous D-P1); (b) explicit Add only; (c) first activation. | Comparison F3 and C1. Claude creates the directory before any credential reaches it (`provider-account.store.ts:358-363`). Codex keeps its key in a slot that belongs to no home, so the first moment a home is needed is the first activation (`api-key-methods.ts:338-345,363-369`). (c) also covers a key saved but never activated, without a second save. | Yes. |
| D-P2 | Exactly one Codex (API) account and one API home in this task. | one; several. | One saved Codex key slot (`api-key-methods.ts:379-381`). | Yes. |
| D-P3 | The ambient home stays the home of the subscription connection. The ChatGPT sign-in never targets the API home. | keep ambient; move the subscription too. | `context.md:59-60`. Matches Claude: the default route stays the default. | Yes. |
| D-P4 | **Changed.** Before separation, lanes keep today's connection inference and the ambient home. After separation, the home of the API connection comes from the connection's route and is never the ambient home for `codex-api`. A lane without a connection choice resolves the connection first (AC-4.3). A resume follows its stored binding and never moves. | (a) keep the inference unconditionally (previous D-P4); (b) inference before separation, connection route after it; (c) require a selection on every lane. | Comparison F1 and C3. Claude's resume rule: `chat-slash-command-router.service.ts:139-152`, where a new default never binds a legacy session (`:141-145`). The current lane reads the connection from the account type of the ambient home (`codex-lane-composition.ts:151-169`), and two homes can both report `apiKey`. Claude never needed a connection step, because it has one connection. `CLAUDE.md` requires that lanes keep working, so (c) is rejected. | Yes. |
| D-P5 | Ptah copies no file from the ambient home into the API home. | copy nothing; copy `config.toml`; copy all files. | Security rules (`context.md:86-90`). `config.toml` can hold MCP server environment values that are secrets. Matches Claude, which never adopts or imports a directory (`provider-account.store.ts:365`). | Yes. |
| D-P6 | Usage and spend recorded before the migration keep their attribution. | keep; re-attribute. | Usage references are per home (`codex-usage-roots.ts:88-100`). The spend key stays at its original home address (`provider-owner.resolver.ts:512-515`). A rewrite can count usage twice. | Yes. No data changes. |
| D-P7 | **Changed precondition.** The legacy state keeps working until the user migrates, and an update makes no change to the ambient home. The legacy state is defined by the markers and by separation (see Terms), not by account existence. | (a) account existence (previous definition); (b) markers; (c) a new persisted migration record. | Comparison F2 and C2. Claude keys recovery on the account state, never on account existence (`provider-account-actions.service.ts:693-696`). The markers already persist (`codex-activation-state.ts:5,93-105`), and the transition writes the marker last (`codex-home-auth.service.ts:210-212`). (b) needs no new store. | Yes. |
| D-P8 | After separation, deletion of the key signs the API home out when Ptah owns its sign-in, and keeps the Codex (API) account and its home. | keep the account; remove the account and the home. | Usage discovery drops the folder of a removed account (`codex-usage-roots.ts:102-108,142-149`), so a removal would end attribution of its history. Claude sign-out also keeps the account. Account removal was not requested. | Yes. |
| D-P9 | **Made precise.** A host that does not support provider accounts keeps the current single-home behavior (`named-unavailable`, `codex-home-registry.ts:236-241`). On a host that supports them, a missing or failing account store refuses the API connection (`unavailable-storage`, `codex-home-registry.ts:334-340`). No automatic single-home fallback on such a host. | (a) single-home fallback whenever no store is present (previous D-P9); (b) Claude's split. | Comparison F8. Claude: a host without storage gets fail-closed ports and the default route (`register.ts:360-402`); a store read failure refuses and never falls back (`agent-process-manager.service.ts:1146-1154`). | Yes. |
| D-P10 | **New.** Separation is one-way. After the first completed activation in the API home, no new start of the API connection uses the ambient home again. | (a) marker rule only; (b) marker rule plus one-way separation. | RK-11: a reconcile clears a marker after an unknown probe (`codex-home-auth.service.ts:253-261`), and D10 leaves the ambient marker in place. With (a), one failed probe silently returns the API connection to the shared home, which F8 rejects. The evidence of separation must not rely on the live markers alone; its durable format belongs to the architecture phase (RK-11, Gate 2 condition). | Yes. |
| D-P11 | **New.** Each key command has one target home per state (table in FA-2). External-account consent stays available: before separation it targets the ambient home as today, after separation only the API home. A consent on the API home makes the API connection ready and admitted (AC-3.8); a marker loss never does (AC-3.9). | target the API home for every command at once; target per state. | Legacy continuity (D-P7). The review keeps external consent and its withdrawal and approves no removal (`task-description-review.md:84`). Admission already accepts `activeAccountConfirmed` with a live API-key probe (`codex-home-auth.service.ts:116-123`). | Yes. |
| D-P12 | **New.** Ptah provisions the API home before any slot or marker change. A migration with new input keeps the existing slot rule: the ambient admission ends when the slot changes, the confirmation says so first (AC-7.5), and Ptah never restores a cleared marker. Each stop point has a defined result, admission, offer and restart state (AC-7.12). | (a) keep the ambient admission until the API activation completes, with the new key held outside the slot; (b) provision first, keep the slot rule, disclose the effect, offer activation of a saved key with no new entry. | The slot rule is a correct credential-source rule (comparison, row 4). A consent marker is valid only while no key is saved (`codex-home-auth.service.ts:256-258,278`; `api-key-methods.ts:346-347`), so the external consent of the ambient home cannot survive a saved key in any order. Today a key save already ends an external consent. (a) needs a second key store, against D-P2 and the reuse rule. Provisioning first keeps every provisioning failure on the safe side of the invalidation. | Yes. |
| D-P13 | **New.** A verified legacy resume runs in its stored ambient home, and all its effects (admission, child environment, usage, spend, owners, affected consumers) follow that execution home. A stored binding never serves a fresh start. | (a) attribute every API turn to the API home; (b) attribute by execution home. | Claude reads a stored binding only for a resume (`chat-slash-command-router.service.ts:133-152`), and a start without a session uses the selection (`:153-169`). Session matching keys on the execution home and refuses a conflicting bound key (`plan-limits-snapshot.service.ts:514-517,560-576`). (a) would lose the owner match or put ambient-home spend under the API home. | Yes. |
| D-Q1 | **Settled (was Q1).** The migration brings the key into the API home by activation from Ptah's own saved-key slot (option A). Ptah reads no file of the ambient home, and the migration does not change it. A later sign-out of the ambient home is a separate action with its own explicit confirmation. For a key that Ptah never stored, the user enters it again (AC-7.5). | A, activate from Ptah's slot; B, move with an ambient sign-out; C, re-ask. | User decision, `decisions.md` D10. | Yes. |
| D-UI | **Settled.** The Codex Accounts view is built in this task. No parity inventory is required. | build now; defer. | User decision, `decisions.md` D9 (overturns D4) and D11. | Yes. |
| D-S | **Settled.** S1, S2 and S3 are in scope under five binding conditions (FA-8). S4 is out of scope, and the Codex Accounts view uses a separate Codex row. | generalize S1 to S4; generalize S1 to S3 with a separate Codex row; fork every piece for Codex. | User decision, `decisions.md` D18 and D19. | No for the clearance. Yes for each implementation step. |

## Open questions

None. All user-reserved points are settled (D-Q1, D-UI, D-S).

## Review responses

| Finding | Response |
| --- | --- |
| 1 (Serious) Wrong home for an API lane or a resumed session | Fixed in AC-4.3, AC-4.5, AC-4.8, AC-7.3 and D-P4. AC-4.1 now covers the headless lanes, the catalog and the lane preflight. A resume follows its stored binding, as in Claude; a new start after separation never uses the ambient home for `codex-api`. The legacy resume part is closed by F12 (AC-4.10, AC-4.11). |
| 2 (Serious) Partial migration destroys its recovery condition | Fixed in Terms (legacy, separated and neither states keyed on the snapshot markers and on separation), AC-7.7, AC-7.9, AC-7.10, AC-7.11, D-P7, D-P10, NFR-5 and the out-of-scope row on explicit consent. FA-2 to FA-4 state the state they apply to. The new-input part is closed by F11 (AC-7.12, D-P12). |
| 3 (Serious) A saved but inactive key misses provisioning | Fixed in AC-1.1, AC-1.2, AC-1.6, AC-1.9 and D-P1: provisioning happens at the first activation, a store-only save provisions nothing, and the first confirmation does not loop. |
| 4 (Serious) RK-1 can pass AC-3.3 while it blocks the other connection | Fixed in AC-3.3, AC-3.4, AC-3.5, RK-1 and RK-14. FA-3 cites the existing `CodexHomeCoordinator` and the spec that changes. |
| 5 (Serious) Codex Accounts view and the design exemption | Settled by the user (`decisions.md` D9, D11, D18, D19). The out-of-scope row and the D4 citation are removed. Fixed in AC-6.6, AC-6.10, AC-6.11, AC-6.12, FA-8 (AC-8.1 to AC-8.8), D-UI, D-S, "Claude-touching items" and Handoff. Claude actions stay unchanged (NFR-8). |
| 6 (Moderate) Confirmation rules hide a real replacement | Fixed in AC-6.1, AC-6.2, AC-6.3, AC-6.4 and AC-6.8: the copy uses the snapshot of the target home, the prohibition covers false cross-home statements only, and a true local effect still appears. The single-connection promise is qualified in Stakeholders. The open part (replacement language for actions that leave the occupant alone) is closed by F14 (AC-6.7, AC-6.8, AC-6.13). |
| 7 (Moderate) Usage evidence points to the wrong paths | Fixed in AC-5.2, AC-5.3, AC-5.4, AC-5.7, RK-9, RK-10 and the consumer table. Citations corrected: import uses `distinctUsageRoots` (`codex-home-registry.ts:147-187`) through `codex-account-ref.service.ts:47-62`; conflict handling is `codex-usage-roots.ts:124-164`; the shared client is attached at `codex-runtime-composition.ts:293`; card selection is `provider-rpc.handlers.ts:272-301`. |
| 8 (Moderate) D-P9 permits a silent return to the shared home | Fixed in D-P9, AC-2.8, AC-4.7, AC-4.9 (headless host), NFR-6 and RK-13. |
| 9 (Moderate) Failure assertions cannot tell success from damage | Fixed in Terms ("Unchanged ambient home" uses isolated fixtures, target writes, account type and admission), AC-1.10, NFR-4, AC-2.2 and AC-2.7. AC-4.1 asks for the environment that each child actually receives. The open part (pre-login refusal and the unowned delete branches) is closed by F14 (AC-2.7). |
| 10 (Minor) Source attributions | Fixed in Context (conditional default path), the consumer table (catalog `codex-lane-composition.ts:238-239`; adapter callers `codex-app-server-lane.adapter.ts:309,333,400-402`; fallback only when absent `:361`; composition `codex-lane-composition.ts:402-407,423`; facade `codex-auth.service.ts:22-27`) and NFR-1 (`api-key-methods.ts:387-390,400-420`, `codex-home-auth.service.ts:175-176`). FA-4 requires each consumer to pass the admitted home to its child explicitly, as Claude does; no child receives it automatically today (F17). |
| 11 (Serious) A failed migration loses ambient admission before the commit point | Fixed in Terms (legacy state on snapshot values; migration from the saved slot versus migration with new input; neither-state offers), FA-2 table, FA-7 capability, AC-1.7, AC-1.9, AC-7.2, AC-7.5, AC-7.7, AC-7.9, the new AC-7.12 with its five-row table (admission, retry offer, truthful storage result and restart on both sides of the invalidation, including a failed slot write and a failed marker write), and D-P12. Provisioning now runs before any slot or marker change. Ptah never restores a cleared marker; re-admission needs a completed activation or a new explicit consent. The ambient credential stays untouched in every row. |
| 12 (Serious) A permitted legacy resume has two usage owners | Fixed by the term "Verified legacy resume", AC-3.2, AC-4.1, AC-4.5, AC-4.7, the new AC-4.10 (admission, child environment, usage, spend and owners, affected consumers, restart) and AC-4.11 (refusal on an invalid binding; a stored binding never serves a fresh start), the AC-4.8 matrix row and note, AC-5.1, AC-5.3, AC-5.6, the new AC-5.8 (simultaneous fresh and resumed turns with distinct references, also after restart), AC-6.2, AC-6.3, NFR-5, RK-2 and D-P13. The Claude rule is kept (`chat-slash-command-router.service.ts:133-169`). |
| 13 (Serious) External consent can succeed without a usable connection | Fixed in the term "Separated state" (ready with `ptahActivated` or `activeAccountConfirmed`, as `admit` accepts), the FA-2 table, AC-2.9, the new AC-3.8 (readiness and admission after consent, also after restart) and AC-3.9 (refusal after withdrawal; a marker loss is not a consent; no retarget to the ambient home), AC-7.10 and D-P11. |
| 14 (Moderate) Warnings and results assert effects that cannot occur | Fixed in the FA-2 table (C, I and D branches; store-only effect), AC-2.7 (preflight refusal, attempted failure and unconfirmed success, each with its fields; delete branches), the FA-6 capability and outcome (branches D and I; replacement language only for activation), AC-6.2 (no false "key inactive" line), AC-6.7 (legacy shared-home copy only for actions that still target that home), AC-6.8 (activation, D deletion and store-only each tested with a ChatGPT occupant), the new AC-6.13 (results shown as reported) and AC-7.5 (separate no-saved-key text and test, apart from the saved-key text of AC-7.1). |
| 15 (Moderate) The S1 identity test would send an invalid request | Fixed in AC-8.2: each method gets its own valid shape, `provider:revealAccountEmail` gets only a Claude `profileId` (`provider-account-rpc.schema.ts:100,166`), malformed input is asserted separately as `INVALID_PARAMS` (`provider-account-rpc.handlers.ts:348-356`), and `wrong-provider` is asserted only for the guarded methods (`:363,374,418,448,478`). AC-8.1 lists the guards. AC-8.6 keeps every existing Claude spec unchanged as a whole. |
| 16 (Moderate) A same-home regression test is marked for change | Fixed in the FA-3 note, AC-3.3, AC-3.4 and AC-3.5. `codex-home-auth.service.spec.ts:278-290` stays unchanged, because it pins same-home exclusion across service instances. New tests use a second physical home and alternating reads of two homes. Correction of record: the comparison (row 12 detail, concern 8) says this spec changes; that statement is wrong and does not apply. |
| 17 (Minor) The owner and test inventories overstate what is missing | Fixed in the consumer table (three callers without a home; the Electron chat port and session matching already pass the execution home; the `codex-api` defaults at `provider-owner.resolver.ts:387,415` classified as having no production caller for `codex-api`), the dormant-pieces table (the coordinator has a production epoch reader but no reservation, lease or currency caller; `addCodexAccount` has no production caller; the admission field is declared with no implementation and no automatic child propagation), FA-4, AC-4.1 (the existing spawn spec at `codex-app-server-process.spec.ts:988-1012`; the gap is end-to-end account-route coverage for every process kind), FA-5 outcome (spend-only path `plan-limit-owner-discovery.service.ts:717-721,766-777`) and AC-5.3. Corrections of record: the comparison's F7 section names `:752-764` as the spend-only path; that is the neighboring `apiKeyEntry` helper. Its row 12 detail for concern 3 says that no spec asserts a non-ambient `CODEX_HOME`; the spawn spec above does, for one process, without the account route. |

## Handoff

- **Next phase**: `document-review` (Gate 1, approval mode `lane-review`, `context.md:96`) of this
  revision. Then `design`, prototype, cross-side `document-review` and Gate 1.7, then
  `architecture`, `document-review` and Gate 2 (`decisions.md` D9, D14).
- **Design owns**: the layout of the Codex Accounts view and of its separate Codex row (AC-6.6,
  AC-8.7), the copy changes of FA-6, the result display of AC-6.13, the migration entry point and
  the two migration copies (AC-7.1, AC-7.5), the offers of each AC-7.12 row, and an optional
  explicit Add (D-P1).
- **Architecture owns**: the implementation of `admitCodexRoute`, its callers and the explicit pass
  of the admitted home to each child (FA-4), per-home exclusion through `CodexHomeCoordinator`
  (FA-3, RK-1), the serialization of the whole read, modify and persist sequence of the activation
  record across every writer (RK-14), the evidence for one-way separation (D-P10, RK-11), the
  ordering of provisioning before any slot or marker change and the stop-point results of AC-7.12
  (D-P12), the verified legacy resume path and the owner discovery that keeps its owner match
  (AC-4.10, AC-5.8, D-P13), the transport of an explicit API lane (RK-3), the fixed request ID
  recovery with a concrete escape from a repeated `EEXIST` (RK-12), the host support signal
  (RK-13), the S1 method list (AC-8.1), and RK-4 to RK-6, RK-9 and RK-10.
- **Gate 2 condition for RK-11** (from the revision-1 review): one-way separation is enough as a
  requirement, but the architecture phase must supply durable, crash-safe evidence of separation
  beyond the live markers at the architecture gate. The evidence survives marker loss and restart,
  and unreadable evidence refuses new API starts with no fallback. Gate 2 demonstrates crash
  consistency, and an unknown probe of the API home followed by a restart while the ambient home is
  still admitted.
- **Starting point for the architecture plan (F17)**: the Electron chat owner port and session
  matching already pass the execution home; the discovery entry, the route-based session owner and
  the lane owner do not. The coordinator is wired only as an epoch reader. `addCodexAccount` has no
  production caller. `CodexAdmittedRoute.codexHome` has no implementation and reaches no child
  automatically. One spawn spec already proves a profile home in a child environment. The real gap
  is end-to-end account-route coverage for every process kind (AC-4.1).
- **Constraint on the architecture phase**: S1, S2 and S3 are the only cleared changes to code that
  serves Claude. Any further item that would change Claude behavior needs the user's word first.
  The plan names such an item as a question to the user and leaves it out until the answer arrives
  (AC-8.8, `decisions.md` D19, condition 4).
- **Items the architecture phase must resolve**: each with `file:line` evidence. None may stay open
  at the architecture gate (`decisions.md` D21).
  1. Whether Electron windows share one `IStateStorage`. This decides the queue scope for finding 4
     (FA-3, RK-1; the queue map is at `codex-home-auth.service.ts:87`).
  2. Whether Claude background runs (title generation, curator, compaction helper) use named
     routes. The comparison found no such path (comparison, row 3 detail).
  3. Whether the `cli-engine` host registers the account store. This decides the fallback there for
     finding 8 (AC-4.9, RK-13).
- **Independent review of the whole task diff**: the review report lists every changed Claude path,
  file by file, and states for each one which test proves that Claude's behavior is unchanged
  (`decisions.md` D19, condition 5).
- **Verdict**: requirements ready for design.
