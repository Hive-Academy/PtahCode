# Comparison — Claude named accounts versus the Codex (API) home

Task: `TASK_2026_2479_bef6` · Phase: `p2b-compare` (research) · Role: software-architect
Status: complete. Read-only analysis. No source file was changed.

## Summary

Claude runs named accounts end to end with one shared base: the managed directory, the route
fingerprint, the account store, the selection table, the RPC schema and the renderer state
service. Most of that base is already provider-generic and already accepts `codex-api`. The Codex
side also has dormant pieces that mirror Claude one to one, but no production code calls them:

| Dormant Codex piece | Mirrors on the Claude side | Evidence that no production caller exists |
| --- | --- | --- |
| `ProviderAccountService.addCodexAccount` (`provider-account.service.ts:228-231`) | `add` → `addNamedAccount` (`provider-account.service.ts:224-226,239-264`) | Callers only in `provider-account.service.spec.ts` (search for `addCodexAccount`) |
| `registerAmbient`, `rememberPick`, `readLastPick` (`provider-account.service.ts:317-353`) | Claude ambient row and last picks | Callers only in `provider-account.service.spec.ts` |
| `CodexHomeCoordinator.reserve` / `acquireLease` / `isCurrent` (`codex-home-coordinator.ts:84-119,148-190,213-227`) | `ProviderAccountStore.reserveAuth` / `acquireRunLease` / `unoccupied` (`provider-account.store.ts:706-731,610-653,851-857`) | Callers only in `codex-home-coordinator.spec.ts`. Production uses only `currentEpoch` through the registry (`register-providers.ts:147-158`) |
| `CodexAccountAdmissionPort.admitCodexRoute` returning `CodexAdmittedRoute.codexHome` (`codex-account-admission.port.ts:25-47`) | `ProviderAccountAdmissionPort.admitClaudeRoute` returning `canonicalConfigDir` (`provider-account.service.ts:123-177`) | Search found only the declaration (`codex-account-admission.port.ts:41`) |
| `ProviderAccountRpcHandlers` serves `provider:*Account*` with a provider-keyed schema (`provider-account-rpc.schema.ts:66-141`) | Same handler | Handler refuses every provider except Claude: `SERVED_PROVIDER = 'claude'` (`provider-account-rpc.handlers.ts:175,363,448,478`) |
| `ProviderAccountsStateService` keeps one slot per provider (`libs/frontend/core/src/lib/services/provider-accounts-state.service.ts`, `slots` built from `PROVIDER_ACCOUNT_PROVIDERS`) | Same service | The Accounts tab fixes `PROVIDER = 'claude'` (`accounts-tab.component.ts:52`) |

Result: 12 concerns compared. Findings: 5 reuse (F4, F7, F8, F9, F10), 4 adapt (F1, F2, F3, F6),
0 new. F5 is settled by the user (`decisions.md` D9).

The comparison changes four task decisions: D-P1, D-P4, D-P7 (its definition of the legacy state)
and D-P9 (made precise). See Part 3.

## Inconsistencies in `task-description.md` (requirements of record)

I treat `task-description.md` as the requirements of record. I found these inconsistencies with
`decisions.md` and with the source. I did not edit the file.

| Location | Inconsistency | Evidence |
| --- | --- | --- |
| `task-description.md:109` | The out-of-scope row "A new settings surface or a redesign" cites D4. D9 overturns D4. | `decisions.md:16` |
| `task-description.md:96-97,245,283,303-327` | Q1 and AC-7.8 are still "pending" and the handoff skips `design`. The user chose option A (D10), and D9 adds `design` before `architecture`. | `decisions.md:16-17` |
| `task-description.md:32-44` | The consumer table misses the second Codex lane composition of the headless CLI host. It resolves the ambient home in the same way. `CLAUDE.md` requires that `cli-engine` keeps working. | `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:140-155,165-172` |
| `task-description.md:32-44` | The consumer table misses the plan-limit owner keys. Both Codex owner keys default to the ambient home when no home is passed. | `provider-owner.resolver.ts:492-531`; `plan-limit-owner-discovery.service.ts:717-736`; `lane-owner.resolver.ts:146-148` |
| `task-description.md:46-48` | It records `admitCodexRoute` as unimplemented, but not the other dormant pieces in the Summary table. | See Summary table |

## Part 1 — Comparison table

| # | Concern | How Claude does it | What Codex has or lacks | Verdict | Note |
| --- | --- | --- | --- | --- | --- |
| 1 | Account identity and route resolution | A profile row holds `canonical_route`, `route_fingerprint` and `physical_identity` (`provider-account.store.ts:393-396`). `admitClaudeRoute` reads the profile, resolves the route and leases it (`provider-account.service.ts:136-141`). `revalidateProviderAccountRoute` runs again before each launch (`provider-account-route.ts:49-61`). | The same store and route functions. `CodexHomeRegistry.resolve({kind:'named', provider, profileId})` binds a named home and refuses aliases and replaced directories (`codex-home-registry.ts:63-79,255-269`). No production caller resolves a named Codex home: every caller resolves the ambient home (`api-key-methods.ts:309`, `workspace-provider-profile-resolver.ts:328`, `codex-lane-composition.ts:131-140`). | reuse | Implement `admitCodexRoute` (`codex-account-admission.port.ts:40-47`) in the order of `admitClaudeRoute`: resolve profile route, lease, check, return the route. The Codex "check" is `CodexHomeAuthService.admit` (`codex-home-auth.service.ts:116-123`), not the Claude certifier. |
| 2 | Provisioning: when the managed directory is created | On an explicit **Accounts tab "Add account"**, before any credential. `accounts-tab.component.ts:450` → `provider:addAccount` (`provider-account-rpc.handlers.ts:267-274`) → `add` (`provider-account.service.ts:224-226`) → `addNamedAccount` (`:239-264`) → `store.addManaged` (`provider-account.store.ts:358-363`) → `withManagedAccountDirectory` (`provider-account-route.ts:68-109`). The new row has state `not-signed-in` (`0058_provider_accounts.ts:21`). Claude never creates the directory on the first credential and never creates it lazily at launch. A `requestId` makes Add idempotent across restarts (`provider-account.service.ts:233-255`). | `addCodexAccount('codex-api', …)` uses the same path and is tested (`provider-account.service.spec.ts:109` "creates a private home under %s"). No production caller. D-P1 plans creation on the first key save (`task-description.md:84-86`). | adapt | Claude's invariant is "the directory exists before a credential reaches it, and the account exists without a credential". Codex keeps its key in a home-independent Ptah slot, so the first moment a home is needed is the first **activation**, not the first save. See F3 and D-P1. |
| 3 | Directory passed to every process | Each named run gets the directory from the admitted route. See the process table below this table. | Every Codex consumer resolves the ambient home. See the process table below. | reuse | Claude: one admitted route object carries the directory to every child of the run. Codex already has the matching field `CodexAdmittedRoute.codexHome` (`codex-account-admission.port.ts:25-34`). |
| 4 | Activation, and the one-account-per-home rule | One account per directory by construction: an Add refuses a used route (`provider-account.store.ts:401-406`) and never adopts a directory (`provider-account-route.ts:111-123`). Sign-in writes into that account's own directory through a per-account operation (`provider-account-actions.service.ts:353-375,412-436`). The account state lives on the row (`provider-account.store.ts:706-769`). | Codex keeps one account per home, so a key activation replaces the home's occupant. Activation is `CodexHomeAuthService.transition` (`codex-home-auth.service.ts:143-219`). Its ownership marker is per home digest (`codex-activation-state.ts:57-71`), but the slot generation is global: `invalidateSlot` clears the markers of every home (`codex-activation-state.ts:73-78`, called at `codex-home-auth.service.ts:166-167`). The account row `state` column is never written for Codex: `reserveAuth` and `completeAuth` hard-code `provider = 'claude'` (`provider-account.store.ts:721-726,755-757`). | adapt | Codex differs: (a) one credential source (the slot) can feed two homes, so a slot change must clear every marker fed by that slot, which is correct. (b) The Codex state comes from a live App Server probe plus a Ptah marker, not from a stored row state. Keep the Codex marker model. Use the API home's marker as the account's activation state. |
| 5 | Session resume with the correct account (F1) | The stored run binding decides the account. The chat gate returns the bound profile and refuses an explicit ambient or another named selection with `conflict` (`chat-slash-command-router.service.ts:139-152`). A legacy session without a binding resumes on the default route, and a named selection never binds it later (`:141-145`, test `chat-session.account-binding.spec.ts:416`). The SDK run re-admits with the stored `runId` and refuses a route mismatch (`session-query-executor.service.ts:1041-1048,1062,1095-1103`). Lanes do the same (`claude-cli.adapter.ts:523-567`; `agent-process-manager.service.ts:1071-1105`). | The thread identity stores `normalizedHome` and `providerId` (`workspace-provider-profile-resolver.ts:362-380`). The resume compares the stored home with the **current ambient** home and refuses a mismatch. The lane resume compares only `providerId` and infers the connection from the account type of the ambient home (`codex-lane-composition.ts:151-183`). | adapt | Reuse the Claude rule "the stored binding decides; a session never moves to another route; a new default never rebinds a legacy session". Codex adaptation: its binding is the thread identity (`normalizedHome` + `providerId`), and Codex has two connections, so the unselected-lane rule needs a connection step that Claude never needed. See F1. |
| 6 | Partial failure and recovery (F2) | **Provision first, then sign in, as two separate operations.** Add commits the row and the directory in one synchronous call and removes only its own empty directory on failure (`provider-account-route.ts:114-157`). Sign-in is a later operation: `reserveAuth` sets `pending` and stores `prior_state` (`provider-account.store.ts:706-731`). On failure the account **stays**, with state `failed` (or `disconnected` when it was signed in, `cancelled` on cancel) (`provider-account-actions.service.ts:693-696`). The row offers Sign in again for `not-signed-in`, `failed` and `cancelled` (`accounts-tab.component.ts:55-59`). A host that ends mid-operation leaves `pending`, and the next process restores the prior state (`provider-account.store.ts:897-930`). Run admission refuses a profile that is not `signed-in` (`:626-628`), so a failed sign-in never routes a run. The default route is not touched. | The legacy state is defined by "no Codex (API) account exists" (`task-description.md:56-58`). A provisioned account with a failed activation therefore loses legacy eligibility, which is F2. Codex has no persisted per-account operation state. | adapt | Claude keys recovery on the **account state**, never on account existence. Codex adaptation: key the legacy state on "the API home has no Ptah activation marker", which is already persistent (`codex-activation-state.ts:5,93-105`). See F2. |
| 7 | A credential saved but never activated (F3) | Claude has no Ptah-side credential slot. The equivalent is an account that exists with state `not-signed-in`, with Sign in offered on its row (`0058_provider_accounts.ts:21`, `accounts-tab.component.ts:55-59`). | A key can sit in Ptah's slot with no home (store-only save, `api-key-methods.ts:338-341`). Activation is a separate command (`api-key-methods.ts:289-295,344-357`). No path provisions on activation. | adapt | Provision in the activation path, through the same idempotent Add. See F3. |
| 8 | Transition queue and locking scope (F4) | **Per route.** An operation or a run lease blocks only its own `route_fingerprint` (`provider-account.store.ts:851-857`). Sign-in on account A never blocks account B (test `provider-account.store.spec.ts:943` "three routes hold run leases at once and settle independently"). A status read is not blocked by live runs (`provider-account.store.ts:655-678`). | **Global per host.** `HostQueue` keeps one `pending`, one `revision` and one `accountEvidence` per `IStateStorage` (`codex-home-auth.service.ts:72-87,107-110`). Admission refuses while any transition is pending or when the revision moved (`:116-119`). Alternate reads of two homes change `accountEvidence` and bump the revision (`:264-270`). The status cache marks all Codex reads stale during any transition (`auth-status-cache.ts:96-105,248,262`). A per-route port exists but is not called: `CodexHomeCoordinator` (`codex-home-coordinator.ts:84-227`, test `codex-home-coordinator.spec.ts:87-104` "allows simultaneous changes on different homes"). | reuse | See F4. |
| 9 | Per-account usage and plan-limit attribution | Usage import roots: default directory plus each named profile's `projects` directory (`usage-source-registry.ts:9-14`, `usage-profile-roots.adapter.ts:10-15`). Plan limits: one owner per signed-in named account, keyed by its identity reference, read only with that account's directory (`plan-limit-owner-discovery.service.ts:605-620`). The reader refuses when route and stored profile disagree (`claude-cli-plan-usage.reader.ts:22-31,49`). | Usage import is already per home: named profile roots from the store plus the ambient root (`codex-home-registry.ts:147-187`, `codex-account-ref.service.ts:47-62`, `codex-usage-roots.ts:109-170`). Plan limits: the subscription card reads only the default home (`plan-limit-owner-discovery.service.ts:723-736`). The API card is spend-only (`:717-721`), keyed by `codexApiSpendOwnerKey(home?)`, which defaults to the ambient home (`provider-owner.resolver.ts:505-531`). An explicit home is supported only through the shared core client (`codex-account-usage.service.ts:347-367`). | reuse | API keys have no plan windows, so the API card stays spend-only and cannot show a ChatGPT window. The owner functions already take a `home`. Pass the API home. See F7. |
| 10 | Accounts tab UI and the connection-kind tab list | Six components under `accounts/`. The tab fixes `PROVIDER = 'claude'` (`accounts-tab.component.ts:52`). Its state service is provider-keyed. The default row is `ambient-account-row.component.ts:27-36` with its own status RPC `provider:getAmbientClaudeStatus` (`provider-account-rpc.handlers.ts:264-266`). "Used by" chips come from the selection snapshot (`account-presentation.ts:351-363`). Only kind `claude-cli` gets the Accounts tab (`connection-kind.ts:49-55`). | `codex-api` is kind `api-key`, so it has no Accounts tab (`connection-kind.ts:59,66`, test `overview-tab.component.spec.ts:758`). The RPC handler refuses `codex-api` (`provider-account-rpc.handlers.ts:363,448,478`). The Codex row state must come from the home snapshot, because the Codex row `state` column is never written (row 4). | adapt | Parameterize, do not fork. See Part 3 items S2 to S4. The UI design phase (D9) owns the layout. |
| 11 | Migration of an existing credential | Claude never imports or adopts an existing credential directory (`provider-account.store.ts:365`, `provider-account-route.ts:111-123`). A new account starts empty, and the user signs in. The default (ambient) login is never changed by an Add or a named sign-in. | D10: activate the key from Ptah's own slot into the new API home. The ambient `~/.codex` is unchanged. The existing `activate` action already does this for one target home and does not call `invalidateSlot` (`codex-home-auth.service.ts:168-172,210-212`). | adapt | Same shape as Claude: empty home, then a credential from the user's own source (here the Ptah slot), never a copy of ambient files (D-P5). The only Codex-specific step is the Ptah-side legacy-state rule (F2). |
| 12 | Tests that pin each concern | See the test table below. | See the test table below. | reuse | Codex already has a spec for each primitive. The gaps are the cross-home cases that the review asks for. |

### Row 3 detail — the directory for each process kind

| Process kind | Claude: where the route supplies the directory | Codex today: where the home is resolved |
| --- | --- | --- |
| Chat start | `NamedAccountQueryAdmission.bootstrap` admits (`session-query-executor.service.ts:1056-1064`), builds options from the route (`:1120-1124`). The child env sets both Claude directory keys to `canonicalConfigDir` (`claude-certified-launch.ts:374-397`). | `workspace-provider-profile-resolver.ts:328` (`this.codexHome.path`). Chat open admits that home (`codex-runtime-composition.ts:857-867`). |
| Resumed session | The chat gate returns the bound profile (`chat-slash-command-router.service.ts:139-152`). The SDK run re-admits with the stored `runId` (`session-query-executor.service.ts:1041-1062`). | Stored `normalizedHome` compared with the current ambient home (`workspace-provider-profile-resolver.ts:333-381`). |
| CLI lane (background lane) | `laneAccountAdmission` (`agent-process-manager.service.ts:1116-1168`) or `boundLaneAdmission` (`:1071-1105`) → `prepareNamed` (`claude-cli.adapter.ts:558-567`) → `runSdk` passes `claudeConfigDir: named.route.canonicalConfigDir` (`claude-cli.adapter.ts:279`). | `home()` (`codex-lane-composition.ts:131-140`); connection inferred from the home's account (`:151-183`); catalog (`:238-247`); admit (`:328-333`); credential check (`:402-407`); adapter ambient fallbacks (`codex-app-server-lane.adapter.ts:309,333,361,400-402`). Headless CLI host copy: `codex-lane-runtime-composition.ts:140-155`. |
| Lane model catalog | Not applicable: no Claude lane catalog child was found in this read. | `openCatalog` (`codex-lane-composition.ts:238-258`), defaulting to `home()`. |
| Background run | **Unconfirmed.** No Claude background-run path that consumes a named route was found. I would need to read the agent-sdk background query callers. | `capturePaths` uses `electronCodexAccountHome()` (`codex-runtime-composition.ts:1120-1139`); `readAccount` admits it (`:1153-1165`). |
| Account status probe | `ProviderAccountActionsService.runStatus` runs with `certifier.authContext({ route })` (`provider-account-actions.service.ts:585-648`). | `CodexHomeAuthService.snapshot(home)` with `home = resolveCodexHome()` (`api-key-methods.ts:309-316`, `auth-status-cache.ts:254-259`, `interactive-login-methods.ts:67-69`). |
| Usage and plan-limit probe | `claude-cli-plan-usage.reader.ts:22-31,46-50` with the account's `canonicalConfigDir`; discovery per named account (`plan-limit-owner-discovery.service.ts:605-620`). | Subscription: default home only (`plan-limit-owner-discovery.service.ts:723-736`). API: spend owner key at the ambient address (`provider-owner.resolver.ts:505-515`). |
| Usage import | `usage-source-registry.ts:9-14`. | Registry roots plus launched homes (`codex-usage-roots.ts:88-170`). Already per home. |
| History read | `jsonl-reader.service.ts:62` reads `context.route.canonicalConfigDir`. | Codex history uses the thread identity home. Not changed by this task. |
| Ptah CLI instance | No account admission exists in `libs/backend/cli-agent-runtime/src/lib/ptah-cli` (search for `accountAdmission`, `accountSelection` and `canonicalConfigDir` returned zero hits). | Not applicable: a Ptah CLI instance cannot use `openai-codex` or `codex-api` (`add-cli-instance-modal.component.ts:47-55`). |

### Row 12 detail — tests that pin each concern

| Concern | Claude spec and test names | Codex spec and test names |
| --- | --- | --- |
| 1 Identity and route | `provider-account-route.spec.ts:13` "recognizes aliases and Windows junctions by physical identity", `:48` "refuses directory replacement and alias retargeting" | `codex-home-registry.spec.ts:173` "binds a live named profile and reads the current revision by physical fingerprint", `:199` "refuses a replacement directory at the same named path", `:215` "refuses a named home that aliases another registered profile", `:222` "refuses named resolution when the ambient override selects the same physical home" |
| 2 Provisioning | `provider-account.service.spec.ts:48` "preserves the exact Claude directory layout for a legacy add"; `provider-account-actions.service.spec.ts:896` "adds label-only beside the profile DB without selecting"; `accounts-tab.component.spec.ts:651` "success with focus still in the form: …" | `provider-account.service.spec.ts:109` "creates a private home under %s" (both Codex IDs), `:161` "replays a request for the original provider and rejects changed labels, providers, and removed profiles", `:181` "preserves the store alias refusal and never adopts an existing leaf" |
| 3 Directory to every process | `session-query-executor.accounts.spec.ts` (admission with `workingDirectory`, lines 1060, 1072); `claude-cli.adapter.spec.ts:1684-1685`; `agent-process-manager.account-binding.spec.ts:774` "keeps an explicit ambient selection on today's route", `:792` "stays ambient when the stored lane selection is the default route" | `codex-lane-composition.spec.ts:299` "admits only the requested chat connection before forwarding the original profile". No spec asserts a non-ambient `CODEX_HOME` for any process kind (the AC-4.1 gap). |
| 4 Activation, one account per home | `provider-account-actions.service.spec.ts:463` "signs out only when status proves loggedIn:false and clears the identity reference" | `codex-home-auth.service.spec.ts:193` "requires successful login and a fresh API read, then clears ownership even on unknown", `:293` "rejects a changed home, a stale probe and a changed slot generation"; `codex-activation-state.spec.ts:20` "persists only digest-indexed flags and generation across two restarts", `:44` "never combines explicit consent with a saved activation" |
| 5 Resume | `chat-session.account-binding.spec.ts:416` "does not retroactively attach an explicit named account to a legacy session", `:569` "explicit resume with activate forwards the original binding to the SDK resume"; `agent-process-manager.account-binding.spec.ts:870` "keeps the session's stored account on an omitted resume", `:356` "resumes an over-budget lane on the original named account with selection omitted" | `workspace-provider-profile-resolver.spec.ts:1205` "keeps the API connection pinned on resume under ChatGPT", `:1356` "normalizes the stored home before comparing it"; `codex-lane-composition.spec.ts:321` "preserves the API connection for history and rejects a different session" |
| 6 Partial failure | `provider-account-route.spec.ts:86` "failed Add removes only its own empty directory", `:92` "failed Add preserves external directories and newly written content", `:107` "failed Add never deletes a replacement empty directory"; `provider-account.store.spec.ts:1187` "deletes the operation of a gone host and restores the profile state it replaced with pending"; `provider-account-actions.service.spec.ts:819` "restores a profile an ended host left pending, notifies, then reads its status" | `codex-activation-state.spec.ts:64` "does not trust speculative memory after failed persistence", `:78` "fails closed on read failure and silently dropped updates". No spec covers a provisioned home whose activation failed. |
| 7 Saved, never activated | `accounts-tab.component.spec.ts:280` "Manage chevron on every named row; Sign in only for not-signed-in, failed and cancelled; no row button" | `codex-sign-in-block.component.spec.ts:85` "distinguishes unsaved and inactive accounts without exposing unmasked hints" |
| 8 Locking scope | `provider-account.store.spec.ts:943` "three routes hold run leases at once and settle independently", `:1300` "reserves status while a run lease is live; sign-in and sign-out stay busy"; `provider-account-actions.service.spec.ts:777` "reads status while a run lease is live; sign-in stays busy" | `codex-home-coordinator.spec.ts:87` "allows simultaneous changes on different homes", `:106` "permits two leases on a home and blocks credential changes until both end"; `codex-home-auth.service.spec.ts:278` "blocks both routes across windows through terminal cancellation" (pins the **global** behavior that F4 must change) |
| 9 Usage and plan limits | `plan-limit-owner-discovery.service.spec.ts:282` "reads each stored named account without a session and skips malformed references", `:360` "prefers the stored read to a named session entry for the same owner" | `plan-limit-owner-discovery.service.spec.ts:1460` "a Codex home signed in with an API key gets its spend and no plan read", `:1494` "a ChatGPT-subscription Codex home is still plan-read with no spend attached"; `codex-usage-roots.spec.ts:95`, `:153`, `:198`; `codex-home-registry.spec.ts:86` "uses named usage ownership when the default points to the registered home" |
| 10 Accounts tab and tab list | `accounts-tab.component.spec.ts:193`, `:252` "empty: the ambient row and Add only, no paragraph"; `connection-kind.spec.ts:84` "claude-cli puts Accounts second, after Overview, and has no Advanced tab" | `overview-tab.component.spec.ts:758` "an API id is always api-key: no Accounts and no Advanced tab" (this test must change when the Codex Accounts view lands) |
| 11 Migration | `provider-account.service.spec.ts:181` "preserves the store alias refusal and never adopts an existing leaf" | None. |

## Part 2 — Per-finding classification

### F1 (Serious) — An API lane or resumed session can still use the wrong home

**Verdict: (b) adapt.**

- Claude pattern: the stored binding decides the account on resume. A session never moves to
  another route. A new default never rebinds a legacy session. An unselected start follows the
  stored selection, never the credential type.
  - Chat: `chat-slash-command-router.service.ts:139-152` (bound), `:141-145` (legacy stays on
    the default route), `:162-166` (omitted follows the stored `main` selection).
  - Lane: `agent-process-manager.service.ts:1107-1168` (omitted follows the stored `lane`
    selection, no reader means ambient, a reader failure refuses) and `claude-cli.adapter.ts:543-567`.
- Why Codex differs:
  1. The Codex binding is the thread identity (`normalizedHome`, `providerId`), not a store row
     (`workspace-provider-profile-resolver.ts:362-380`).
  2. Codex has two connections. A lane must choose a connection before it chooses a home. Claude
     never needed that step. Today the lane infers the connection from the account type of the
     ambient home (`codex-lane-composition.ts:151-183`). After separation, two homes can both
     report `apiKey`, so the type alone does not name the payer.
- Smallest adaptation:
  1. **Resume:** open the stored `normalizedHome` with the stored `providerId`, and admit that
     home for that connection. Never substitute the connection's current home. This is the Claude
     rule unchanged. A legacy API session therefore continues in the ambient home only while
     `admit(ambient, 'codex-api')` passes (`codex-home-auth.service.ts:116-123`). Otherwise Ptah
     refuses it with the existing fixed message (`codex-runtime-composition.ts:864-866`).
  2. **Unselected start:** resolve the connection first, then resolve the home **from that
     connection's route**, never from the ambient home for `codex-api` once the API home is
     activated. Before activation (legacy state), keep today's inference so current lanes keep
     working (`CLAUDE.md` lane rule).
  3. **Explicit API lane:** carry the connection on the spawn request. Today `nativeConnectionId`
     accepts only Gemini connections (`agent-lane-resume.service.ts:27-50`). Extending that
     validator to `codex-api` for `cli: 'codex'` is the smallest transport. The architecture phase
     owns this choice.
- Consequence for the requirements: AC-7.3 ("every process of the API connection uses the API
  home") must read "every new start". A resume follows its binding, as in Claude.

### F2 (Serious) — Partial migration can destroy its own recovery condition

**Verdict: (b) adapt.**

- Claude pattern: provision first, authenticate second, and key the recovery on the persisted
  account state, not on account existence.
  - Provision: `provider-account-route.ts:114-157` (own empty directory removed on failure).
  - Authenticate: `provider-account.store.ts:706-731` (`pending` plus `prior_state`),
    `:747-769` (terminal state), `provider-account-actions.service.ts:693-696` (`failed`,
    `disconnected`, `cancelled`), `:713-723` (release only after every child closed).
  - Crash recovery: `provider-account.store.ts:897-930`.
  - Run admission requires `signed-in` (`provider-account.store.ts:626-628`).
- Why Codex differs:
  1. Codex does not write the account row state (`provider-account.store.ts:721-726,755-757`
     hard-code Claude). Its activation evidence is the per-home marker in
     `CodexActivationState` (`codex-activation-state.ts:42-71`).
  2. One slot feeds every home. `save` and `delete` call `invalidateSlot`, which clears every
     home's marker (`codex-home-auth.service.ts:166-167`, `codex-activation-state.ts:73-78`). This
     is correct, because the old key no longer matches the slot. But it also ends legacy
     admission in the ambient home.
- Smallest adaptation (no new store, no new state machine):
  1. Define the states from evidence that is already persistent:
     - **Legacy**: the API home has no `ptahActivated` marker, and the ambient home has one
       (or `activeAccountConfirmed`). The API connection keeps the ambient home.
     - **Separated**: the API home has the `ptahActivated` marker. The API connection uses the
       API home for every new start.
     - **Neither**: no marker on either home. The API connection is not admitted. The card offers
       activation.
  2. A provisioned account with a failed activation stays **Legacy**, as a Claude account stays
     `failed` and the default route keeps working. Retry is the same `activate` command. It is
     idempotent, because provisioning replays the same row (`provider-account.service.ts:250-255`)
     and `activate` re-runs the login when no marker exists (`api-key-methods.ts:344-345`).
  3. Restart: the row (SQLite) and the markers (`IStateStorage`) both persist
     (`codex-activation-state.ts:93-105`). A crash before the marker write leaves Legacy. A crash
     after it leaves Separated. No pending state needs a restore, because `transition` writes the
     marker last (`codex-home-auth.service.ts:210-212`).
  4. A new key save during Legacy clears both markers (existing slot rule). The result is
     "Neither", and the state is shown truthfully. Option A of D10 needs no save, so the
     migration itself does not trigger this.
- Consequence: the legacy definition at `task-description.md:56-58` must change from "no Codex
  (API) account exists" to the marker rule above. This changes D-P7's precondition (Part 3).

### F3 (Serious) — A saved but inactive key can miss provisioning entirely

**Verdict: (b) adapt.**

- Claude pattern: an account exists without a credential, and the account row offers the action
  that completes it (`0058_provider_accounts.ts:21`, `accounts-tab.component.ts:55-59`). The
  directory exists before any credential reaches it (`provider-account.store.ts:358-363`).
- Why Codex differs: the Codex credential lives in Ptah's slot, which belongs to no home. A
  store-only save therefore needs no home. The first moment a home is needed is the first
  **activation** (`api-key-methods.ts:363-369`). Claude has no slot, so its first credential
  action is the sign-in into an already added account.
- Smallest adaptation: call the existing idempotent Add (`addCodexAccount('codex-api', label,
  requestId)`, `provider-account.service.ts:228-264`) inside every command that activates a key
  in a home: `activate`, `save` with `store-and-activate`, and the migration. Use one fixed opaque
  request ID, so a replay returns the same row and a cross-process race fails safe on `mkdir`
  (`provider-account-route.ts:117-121`). A store-only save provisions nothing.
- Effects: a store-only user with ChatGPT in the ambient home activates without a second save.
  AC-1.8 becomes "activation failed at provisioning; the key stays stored; the next activation
  provisions". No ambient activation happens, because the target home is the API home.

### F4 (Serious) — RK-1 can pass AC-3.3 while blocking the other connection

**Verdict: (a) reuse.**

- Claude pattern: per-route exclusion. An auth operation or a run lease blocks only its own
  `route_fingerprint` (`provider-account.store.ts:851-857`). Sign-in reserves per route
  (`:706-731`). Run admission leases per route (`:610-653`). A status read is not blocked by runs
  (`:655-678`).
- The Codex port of this pattern exists unchanged: `CodexHomeCoordinator` keys reservations,
  leases and the credential revision by route fingerprint (`codex-home-coordinator.ts:36-63`),
  and its spec already proves two homes change in parallel (`codex-home-coordinator.spec.ts:87-104`).
- What the Codex side must call:
  1. `coordinator.reserve({ routeFingerprint, kind, ownerId })` before each
     `CodexHomeAuthService.transition`, and `releaseReservation` after it.
  2. `coordinator.acquireLease` / `releaseLease` around each chat, lane and background run, and
     `isCurrent(routeFingerprint, revision)` for admission, in place of the global
     `queue.revision` comparison (`codex-home-auth.service.ts:118`).
  3. Key the in-process `HostQueue` fields (`pending`, `revision`, `accountEvidence`,
     `slotEvidence`, `chatgptHome`) by home digest instead of one per storage
     (`codex-home-auth.service.ts:72-87,107-110`).
  4. Make `AuthStatusCache.pendingCodexTransitions` per connection or per home
     (`auth-status-cache.ts:96-105,248,262`).
- The slot rule stays global on purpose (F2). It is a credential-source rule, not a lock.

### F5 (Serious) — Codex Accounts view and the design exemption

**Settled by the user** (`decisions.md` D9). Not classified. Row 10 and Part 3 record the reuse
evidence that the design phase needs.

### F6 (Moderate) — Confirmation rules can hide a real replacement

**Verdict: (b) adapt.**

- Claude pattern: an account action describes only its own account, and "Used by" lists only the
  scopes bound to that account (`account-presentation.ts:351-363`).
- Why Codex differs: one account per home means a key action can replace a real occupant of the
  target home, for example an external ChatGPT sign-in in the API home. A Claude dialog never
  describes a replacement, because a Claude sign-in targets an account that Ptah added empty.
- Smallest adaptation: keep the existing Codex copy branches A, B, C, E, F, H
  (`codex-connection-confirmation.ts:130-220`). Feed them the snapshot of the **target** home,
  and compute the consumer lists from the connections bound to that home. The input already has
  `home`, `apiConsumers` and `subscriptionConsumers` (`codex-connection-confirmation.ts:134`). A
  real occupant then still produces its true replacement copy. A false cross-home consequence
  disappears, because the other home is not the target.

### F7 (Moderate) — The usage evidence points to the wrong discovery and cache paths

**Verdict: (a) reuse.**

- Claude pattern: one owner per account, read only from that account's directory, refused on a
  route or profile mismatch (`plan-limit-owner-discovery.service.ts:605-620`,
  `claude-cli-plan-usage.reader.ts:22-31,49`). Usage import lists named roots from the store next
  to the default root (`usage-source-registry.ts:9-14`).
- Codex already has the same shape: named roots plus the ambient root
  (`codex-home-registry.ts:147-187`), per-claim refs (`codex-account-ref.service.ts:36-70`), and
  home-parameterized owner functions (`provider-owner.resolver.ts:492-531`).
- What the Codex side must call: pass the API home to `ownerForCodexApiHome(home)` and
  `codexApiSpendOwnerKey(home)` in discovery (`plan-limit-owner-discovery.service.ts:717-721`),
  session owners (`provider-owner.resolver.ts:655`) and lane owners (`lane-owner.resolver.ts:146-148`).
  Keep the subscription card on the ambient home only.
- The API card is spend-only by design (`plan-limit-owner-discovery.service.ts:752-764`), so no
  plan window can appear under both connections. No new cache is needed. Spend recorded before the
  migration stays under the ambient address, which matches D-P6.

### F8 (Moderate) — D-P9 permits a silent return to shared-home activation

**Verdict: (a) reuse.**

- Claude pattern: two distinct cases.
  - A host that never had account storage gets fail-closed ports: admission refuses with
    `unavailable-storage`, and the selection reader returns the default route
    (`register.ts:360-402`). An omitted selection then runs on the default route, and a named
    selection refuses (`chat-slash-command-router.service.ts:134-138,156-158`). The renderer is
    inert outside Electron, and the drawer drops the Accounts tab (`connection-kind.ts:42`).
  - A host with storage that fails to read refuses and never falls back
    (`agent-process-manager.service.ts:1146-1154`).
- Codex already separates these two codes: `named-unavailable` when no store exists, and
  `unavailable-storage` when a read fails (`codex-home-registry.ts:236-241,334-340`).
- What the Codex side must do: map `named-unavailable` to today's single-home behavior, and map
  `unavailable-storage` to a refusal of the API connection. Never fall back to the ambient home
  for `codex-api` on a capable host.

### F9 (Moderate) — Some failure assertions cannot distinguish success from damage

**Verdict: (a) reuse.**

- Claude pattern: bounded cleanup. A failed Add removes only its own empty leaf with the same
  identity, and keeps any replaced, non-empty or inaccessible path
  (`provider-account-route.ts:147-156`, tests `provider-account-route.spec.ts:86,92,107`).
  Sign-out reports a verified result only when a status child proves `loggedIn: false`
  (`provider-account-actions.service.ts:555-583`).
- Codex provisioning through `addCodexAccount` → `addManaged` → `withManagedAccountDirectory`
  uses this cleanup unchanged (`provider-account.store.ts:358-363`). The Codex command result
  already separates storage, activation and logout outcomes (`api-key-methods.ts:400-420`).
- What the Codex side must do: nothing new in code. Bound AC-1.7 and NFR-4 to "an owned, empty,
  accessible leaf", and assert on the existing result fields.

### F10 (Minor) — Correct the remaining source attributions

**Verdict: (a) reuse.**

- This finding is a citation correction. Its code consequence is the ambient callers it names
  (`codex-app-server-lane.adapter.ts:309,333,361,400-402`, `codex-lane-composition.ts:423`).
- Claude pattern: the admitted route carries the directory to every child of the run
  (`claude-cli.adapter.ts:279`, `claude-certified-launch.ts:396`).
- What the Codex side must call: give the adapter the admitted route's `codexHome`
  (`codex-account-admission.port.ts:25-34`) in place of the injected `home()` function. The same
  change applies to the headless CLI host copy (`codex-lane-runtime-composition.ts:140-155`).

## Part 3 — Shared abstraction assessment

### Already shared — reuse unchanged (no Claude code change)

| Shared piece | Location | Claude behavior change |
| --- | --- | --- |
| Managed directory creation, owner-only mode, no adoption, own-leaf cleanup | `provider-account-route.ts:68-157` | None |
| Route resolution, fingerprint and revalidation | `provider-account-route.ts:31-61` | None |
| Profile store, provider-keyed (`find`, `list`, `addManaged`, ambient-route collision for non-Claude) | `provider-account.store.ts:198-220,358-399` | None |
| Idempotent Add by request ID | `provider-account.service.ts:228-264` | None |
| Selection table keyed by workspace, provider and scope | `provider-account.service.ts:299-314`, `provider-account.store.ts:840-847` | None |
| RPC wire schema with a provider field | `provider-account-rpc.schema.ts:66-141` | None |
| Renderer account state, one slot per provider | `provider-accounts-state.service.ts` (`slots` from `PROVIDER_ACCOUNT_PROVIDERS`) | None |
| Host liveness and lease reclaim helpers | `provider-account-host.ts` (used by both `provider-account.store.ts:875,914` and `codex-home-coordinator.ts:5-12`) | None |

### Build once for both providers — small generalizations of Claude code paths

Each item below touches a Claude code path. None is meant to change Claude's observable behavior.
**Each one is flagged.** The orchestrator must clear with the user whether a change of Claude code
without a change of Claude behavior is inside "no change to the Claude account model"
(`context.md:77`).

| ID | Change | Claude code paths touched | Claude observable behavior |
| --- | --- | --- | --- |
| S1 | Let `ProviderAccountRpcHandlers` serve `codex-api` for `listAccounts` (and `addAccount` if design wants an explicit Add). Keep Claude-only methods (`getAmbientClaudeStatus`, `revealAccountEmail`, sign-in console) on Claude. | `provider-account-rpc.handlers.ts:175` (`SERVED_PROVIDER`), `:363`, `:448`, `:478`, `snapshot` `:714-725` (calls `accounts.list()` and `selection(root, scope)`, both Claude defaults), `scopeSelection` `:727-745` | **FLAG: touches Claude.** Intended unchanged. Needs regression runs of the existing handler specs for Claude. |
| S2 | Make the Accounts tab take the provider as an input with default `claude`. | `accounts-tab.component.ts:52,296-299,391,396,450,493-547` | **FLAG: touches Claude.** Intended unchanged. Needs the Claude Accounts tab in the mandatory Electron visual check, both themes. |
| S3 | Give `codex-api` an Accounts tab in the drawer without giving it to `gemini-api`. | `connection-kind.ts:49-55,63-78` (the `api-key` kind is shared by both native API IDs) | **FLAG: touches the shared tab table.** Claude's `claude-cli` row stays `[OVERVIEW, ACCOUNTS, CREDENTIALS, MODELS]`. The test `overview-tab.component.spec.ts:758` changes for `codex-api` only. |
| S4 | A default-account row for Codex beside the named rows. Reuse the presentation helpers (`orderedAccounts`, `usedByChips`) with a Codex status source. | `account-presentation.ts:66,351-363`, `ambient-account-row.component.ts:27-36` (Claude-worded cues at `account-presentation.ts:374-375`) | **FLAG: touches Claude UI code** if the row is generalized. Alternative without a Claude touch: a separate Codex row component. Design phase decides. |

### Stays per provider — do not unify in this task

| Piece | Claude | Codex | Reason |
| --- | --- | --- | --- |
| Admission port | `admitClaudeRoute` with a CLI certifier and a launch digest (`provider-account.service.ts:123-177`) | `admitCodexRoute`, declared (`codex-account-admission.port.ts:40-47`) | Different proof: Claude certifies a CLI status child, Codex reads the App Server account plus a Ptah marker. A generic port would change Claude's port. |
| Operation and lease store | `provider_account_operations`, `provider_account_run_leases` with `provider = 'claude'` hard-coded (`provider-account.store.ts:648,673,689,721-726,869,906`) | `CodexHomeCoordinator`, separate database file (`register-providers.ts:131-139`) | Unification would change Claude's store and SQL. **FLAG: Claude behavior risk.** Not proposed. A later refactor needs user clearance. |
| Account state source | Row `state` column, written by `completeAuth` / `completeStatus` | Live home snapshot plus `CodexActivationState` markers | Codex state is per home and probe-driven (row 4). |
| Credential source | The account's own directory | One Ptah slot for all homes, with a global generation (`codex-activation-state.ts:73-78`) | D-P2 keeps one slot. |
| Usage roots | `UsageProfileRootsAdapter` (`usage-profile-roots.adapter.ts:10-27`) | `CodexHomeRegistry.distinctUsageRoots` (`codex-home-registry.ts:147-187`) | Both already work per account. |

### Decisions in `task-description.md` that this comparison changes

| Decision | Change | How |
| --- | --- | --- |
| D-P1 | **Changes.** | Trigger moves from "first key save" to "first activation of a key in a home", through the same idempotent Add that Claude uses (F3). Store-only save provisions nothing. An explicit Add in the Codex Accounts view stays optional and design-owned. Reason against the old (b): the D4 argument is gone (D9), and the RPC schema and renderer service already accept `codex-api`. |
| D-P2 | No change. | One slot, one API account. |
| D-P3 | No change. | Matches Claude: the default route stays the default. |
| D-P4 | **Changes.** | Replace "unselected lane keeps the current inference" with: before activation of the API home, keep the inference. After it, the home comes from the connection's route, never the ambient home for `codex-api`. Resume follows the stored identity (F1). |
| D-P5 | No change. | Matches Claude "never adopt or import" (`provider-account.store.ts:365`). |
| D-P6 | No change. | Supported by the home-keyed spend owner key (F7). |
| D-P7 | **Changes its precondition.** | Legacy continuity stays. The legacy state is redefined by the API home marker, not by account existence (F2). |
| D-P8 | No change. | Matches Claude: sign-out keeps the account row (`provider-account-actions.service.ts:581`). |
| D-P9 | **Made precise.** | No store (`named-unavailable`) keeps today's single-home behavior. A store read failure refuses the API connection (F8). This is Claude's split at `register.ts:360-402` and `agent-process-manager.service.ts:1146-1154`. |

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| C1 | Provision the API home at the first activation, through `addCodexAccount` with one fixed request ID. | (a) first save (D-P1 today); (b) explicit Add only; (c) first activation | F3 evidence. `provider-account.service.ts:228-264`; `api-key-methods.ts:338-345,363-369`. (c) closes F3 without a re-save and keeps Claude's "directory before credential" invariant. | Yes |
| C2 | Key the legacy, separated and neither states on the API home's Ptah marker, not on account existence. | (a) account existence; (b) API home marker; (c) a new persisted migration record | F2 evidence. `codex-activation-state.ts:42-105`; `codex-home-auth.service.ts:210-212`. (b) needs no new store and survives restart. | Yes |
| C3 | A resume always runs in its stored home with its stored connection, or is refused. It never moves. | (a) move to the connection's current home; (b) stay on the stored home | Claude rule at `chat-slash-command-router.service.ts:139-152` and `claude-cli.adapter.ts:543-567`. | Yes |
| C4 | Reuse `CodexHomeCoordinator` for per-home exclusion, and key `HostQueue` by home digest. | (a) keep one global queue; (b) per-home queue plus the existing coordinator | F4 evidence. `codex-home-coordinator.spec.ts:87-104`. | Yes |
| C5 | Keep the admission ports, stores and state sources per provider. Generalize only S1 to S4. | (a) one generic account-home abstraction; (b) per provider plus S1 to S4 | Part 3. (a) would change Claude's port, store and SQL. | Yes |
| C6 | Flag S1 to S4 to the orchestrator for user clearance, because they touch Claude code paths. | — | `context.md:77` | Yes |

## Unconfirmed items

| Item | What I would need to read |
| --- | --- |
| Whether any Claude background run (title generation, curator, compaction helper) consumes a named route | The agent-sdk callers of SDK queries outside `NamedAccountQueryAdmission`. |
| Whether two Electron windows share one `IStateStorage` instance, so that the `WeakMap` queue in `codex-home-auth.service.ts:87,108-109` is one queue per host or per window | The Electron `PLATFORM_TOKENS.STATE_STORAGE` registration. |
| Whether the headless CLI host registers the provider-account store, so the `named-unavailable` versus `unavailable-storage` split applies there | `libs/backend/cli-engine/src/lib/cli-account-database.ts` and its DI bootstrap. |
| RK-4 (keyring separation per home) | Codex documentation. Not in scope of this comparison. |
| Whether `nativeConnectionId` is the right transport for an explicit API lane, or whether `accountSelection` should carry it | The `ptah_agent_spawn` schema and `agent-namespace.builder.ts:359`. The architecture phase owns it. |
