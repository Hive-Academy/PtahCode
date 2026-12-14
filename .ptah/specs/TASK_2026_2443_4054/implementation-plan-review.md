# Implementation plan review — TASK_2026_2443_4054

Gate 2 architecture review of `implementation-plan.md` (revision 1). Cross-side. Artifact not edited.

Reviewer skills: none required. `ui-ux-designer` and `angular-frontend-patterns` are present in this worktree and were not applied; this gate reviews the architecture document, it does not author UI.

Evidence: current `main` in this worktree via Ptah reads. Sibling `#1758` worktree `refactor-flatten-provider-id-d2cb8f7a27a3` via native read after `ptah_read_symbol` rejected `workspaceRoot` outside the open workspace. D-12, D-14 and D-18 were not reopened. No removal is approved here.

VERDICT: REVISE

One Serious finding (S-1). No Blocking finding. No user-reserved decision is taken.

## Findings

| id | severity | component | finding | evidence | required change |
|---|---|---|---|---|---|
| S-1 | Serious | C-ACTION | Shared `auth:setApiKey` and `auth:deleteStoredKey` gain strict `intent` / `expectedRevision` / `confirmation`, and a missing consent returns `confirmation-required` with no write. The plan never says those fields are ignored unless the slot is `codex`. Gemini ships first on the two-field calls, and every other key provider uses the same methods. A strict shared schema stops those writes when the Codex slice lands. | Plan C-ACTION command table and “Validate variants with strict schemas”. Current schema `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts:81-95` (delete is `providerId` only). Writer `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:178-211`. Gemini caller `libs/frontend/chat/src/lib/settings/providers/connection-drawer/antigravity-api-key-block.component.ts:176,189`. G-KEY still requires `auth:setApiKey({provider:'antigravity',apiKey})`. | State that the new fields are optional and have no effect unless `provider` / `providerId` is the `codex` slot. `antigravity` and registry providers, including the Gemini slice, keep today’s two-field success path. Codex-only validation must not return `confirmation-required` for them. |
| M-1 | Moderate | G-ID | `[1758] provider-registry.ts:110` and `:134` are not the id union or the session-id list. Line 110 is `authType`. Line 134 is `pricingModel`. The sites to extend are inside the also-cited range 245–293. | `[1758] libs/shared/src/lib/providers/provider-registry.ts:110,134,263,284`. | Replace 110 and 134 with `AnthropicProviderId` at 263 and `PROVIDER_SESSION_PROVIDER_IDS` at 284. |
| M-2 | Moderate | G-KEY, C-HOME | `[1758] A/di/register.ts:488` is `PlanLimitLedgerService` resolving `PLATFORM_TOKENS.STATE_STORAGE`. It is not a registration site for `native-api-key-access`, and it is not the store implementation. The restart claim is still true: Electron’s global `ElectronStateStorage` loads and writes a file (`loadSync` when no worker options). | `[1758] libs/backend/auth-providers/src/lib/di/register.ts:483-492`. `libs/backend/platform-electron/src/implementations/electron-state-storage.ts:46-88`. Current bootstrap `:465` only verifies the token is resolvable. | Point G-KEY at the auth `register*` function to extend. Point C-HOME at global `ElectronStateStorage` (file-backed `IStateStorage`), and keep the “no key material” rule on `codex.connectionActivation.v1`. |
| M-3 | Moderate | C-RUN | Two of the four cited Electron lines are not `providerId: 'codex'`. Line 235 calls `electronCodexAccountProbe`. Line 361 is that probe’s `.probe(...)`. The literals are 165 and 215. A third literal, `buildCodexAccountProbeProfile`, is not on the modify list. | `apps/ptah-electron/src/di/codex-lane-composition.ts:165,215,235,361`. `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:416-428`. CLI factory lines 176 and 242 are the real literals. | Drop 235 and 361 from the `providerId` edit list. State that `codex-account-probe.ts:428` stays a non-payer probe label, or project it explicitly so usage rows are not a third id `codex`. |
| M-4 | Moderate | G-ACP, G-LANE | N-4 is applied to the two inventory specs (`antigravity-cli.adapter.acp.spec.ts`, `antigravity-acp-profile.spec.ts`): rewrite, positive key case kept on `gemini-api`. `provider-session-open-request.spec.ts` still expects `apiKeyEnv('antigravity')` to inject `GEMINI_API_KEY`. That expectation inverts for `antigravity-cli` and is not marked rewrite. | `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts` (call with `'antigravity'`). Plan G-LANE names only the two specs as **rewrite**. D-15 N-4. | Mark that spec, and any composition spec with the same expectation, **rewrite**. Keep the positive injection assertion on `gemini-api` only. |
| M-5 | Moderate | G-KEY | “Forbid blank-as-delete for these slots” sits in the Gemini slice and can change `auth:setApiKey({provider:'codex'})` before C-ACTION. The Gemini release test says existing Codex storage and login still work. | Plan G-KEY save/delete row. Current blank key deletes inside `api-key-methods.ts:190-196` and does not call `loginWithApiKey`. | Apply the blank-as-delete ban to the `antigravity` slot only until C-ACTION. Leave the Codex auto-login and delete/logout behavior untouched in the Gemini slice. |
| m-1 | Minor | G-KEY | `api-key-methods.ts:141` is `auth:getStatus` reading `hasProviderKey` of `anthropicProviderId`, not `auth:getApiKeyStatus` and not the `antigravity` / `codex` slots. | `api-key-methods.ts:129-141` versus the status method at 354–421. | Drop 141 from the N-2 status anchors. Keep 365–421. |
| m-2 | Minor | C-HOME, C-ACTION | D-18 needs one durable marker record and host commands. The plan adds `codex-home-connection.service.ts`, `codex-activation-state.ts` and `codex-connection-methods.ts` beside `codex-home-auth.service.ts`. | Plan C-HOME and C-ACTION “Create” lines. | Not a merge blocker. Prefer the marker module plus methods on the existing home-auth and auth-handler surfaces unless a file-size split is forced. |
| m-3 | Minor | G-ID, C-ID | `BackgroundTargetResolver.isKnownProvider` is the module function `isKnownProvider`, not a class method. Registry inclusion does feed it, because it calls `getAnthropicProvider`. | `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts:42-46` (same on `[1758]`). | Name the function. Keep the test that both new ids pass it once they are registry entries. |

## No-fallback path inventory

Production paths that read the `antigravity` or `codex` secret slot, or inject `GEMINI_API_KEY` / send the Codex key into `loginWithApiKey`, keyed by profile or family. Tests and redaction-only reads are noted and are not gaps.

| path | covering component |
|---|---|
| `apps/ptah-electron/src/di/provider-session-composition.ts:524-530` — `apiKeyEnv` when `profile === 'antigravity'`, then `getProviderKey('antigravity')` | G-ACP (only `gemini-api` may read this slot) |
| `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts:68,289,307` — `apiKeyEnv(input.profile)` | G-ACP (id-gated launch callback; pool key includes id) |
| `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:306-337` — `GEMINI_API_KEY` and `gemini-api-key` chosen from env presence | G-ACP (auth chosen by id; env added only for Gemini; inherited env sanitized at spawn) |
| `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:281-287` — `profile !== 'antigravity'` then `getProviderKey('antigravity')`; called at 406 | G-ACP (`providerSessionBillingBasis(providerId)` is pure; `'api-key'` only for `gemini-api`) |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts:69,412-421` — `getProviderKey('antigravity')` on every ACP lane spawn. Lines 248–254 are the constructor comment, not the read | G-LANE (bare system lane is `antigravity-cli` and must not touch the slot) |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:369-380` — status read of slots `codex` and `antigravity` | G-KEY (map each physical slot only onto its API card; do not infer CLI auth) |
| `api-key-methods.ts:190-211` and `:237-243` — `setApiKey` for `codex` then `loginWithApiKey(resolveCodexHome(), apiKey)` | C-ACTION (confirm A/F/H or store-only; no login on unknown) |
| `api-key-methods.ts:315-318` — every `codex` delete calls `logout` → `account/logout` | C-ACTION (logout once, only for variant C after Ptah’s own login marker for that slot generation) |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts:177-187` and `libs/backend/codex-runtime/src/lib/codex-account-login-client.ts:64-76` — `account/login/start` `{type:'apiKey',apiKey}` and `account/logout` | C-ACTION (only host paths; activate reads `getProviderKey('codex')` inside the host) |
| `libs/backend/auth-providers/src/lib/quota/plan-credential.source.ts:96-102` — `getProviderKey(ref.providerId)` | G-COST (guard native slots; do not treat `antigravity` / `codex` as generic plan keys) |
| `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:358-359,648-660` — `ownerForProviderKey` → `getProviderKey(slot)` | G-COST (API discovery only through the G-KEY slot map; launch uses `credentialOwnerKey('gemini-api', key)` from the bound secret) |
| Generic `getProviderKey(providerId)` in env, proxy, draft, SDK and model listing (`provider-env-resolver.ts:354`, `provider-auth-resolver.ts:295`, `provider-proxy-pool.ts:242`, `api-key.strategy.ts:352,579`, `draft-verification.service.ts:540`, `provider-rpc.handlers.ts:713`, `lane-model-listing.adapter.ts:267`) | G-ID (refuse native ids before any secret read; early empty env). These callers use registry ids. `'antigravity'` and `'codex'` are slot ids, not registry ids (`auth-rpc.schema.ts:29-36`) |
| Renderer slot writes `antigravity-api-key-block.component.ts:140,176,189` and `codex-api-key-block.component.ts:142,178,192` | G-VIEW and C-VIEW (editors move onto `gemini-api` / `codex-api`; RPC still addresses the physical slot). Activate must not add a key argument |
| Inherited process `GEMINI_API_KEY` on agy spawn | G-ACP and G-LANE tests (sanitize; zero `GEMINI_API_KEY` on CLI children) |
| `codex-app-server-lane-rejection.ts:67` reads `process.env['CODEX_API_KEY']` and `OPENAI_API_KEY` | Not a slot read and not an injection. It passes ambient values into model-rejection redaction. Out of the fallback set. C-RUN still forbids putting the saved slot into a run or spawn env |
| opencode/pi allowlists copy host `OPENAI_API_KEY` / `GEMINI_API_KEY` | Not keyed by the agy or Codex family. Not a Ptah slot read. No component required for D-12 |

No MISSING row. The four N-2 sites (composition 522–531, adapter 409–421, resolver 281–287, open-request 289) each have a component that keys the read by provider id.

`account/logout` has one production caller: `api-key-methods.ts:318`. `provider-account-actions.service.ts:566` is Claude sign-out, not the Codex App Server method.

## Check notes

**D-8.** Catalogue rows are `gemini-api → antigravity-cli` and `codex-api → openai-codex` on `[1758] claude-connection-ids.ts` `CATALOGUE_PROVIDER_IDS` (lines 11–13). `isBuiltInProviderId` follows registry membership (`provider-registry.ts:330-333` here, `:334` on `[1758]`). `ProviderEnvResolver` already returns `emptyResolvedProviderEnv` for `openai-codex`, the `codex` alias, and provider-session ids (`provider-env-resolver.ts:238-249` here; `[1758]:241`). G-ID makes that exit explicit for Gemini; C-ID adds `codex-api` and keeps the alias. `isKnownProvider` (`background-target-resolver.ts:42-46`) is true for any `getAnthropicProvider` hit, so both new registry ids satisfy D-8(d). `planOwnerProviderId` on `[1758]:660-661` collapses a session profile and then `toCatalogueProviderId`; G-ID’s exemption of API ids from that collapse is required and present.

**D-9.** Both merge orders are specified: delete `[1758] codex-sign-in-mode.ts` `codexSignInLabels` (function at line 6) and `signInMode` at `[1758] providers-settings-state.service.ts:717`, or if #1764 is absent apply `credentialLabels(id)` at the three current sites and flag the conflict. Drawer copy is real at `connection-detail-drawer.component.ts:23,238,249` (`"Provider sign-in"` and `"Provider sign-in session"`). Wizard `provider-setup-wizard.component.ts:227` has the same oauth label; D-9 names the drawer, and the plan keeps the wizard mode. That is consistent.

**N-2, N-3, N-4.** N-2 is covered (inventory). N-3 is C-RUN: both lane factories replace `providerId: 'codex'` with the confirmed home account, including confirm E, and the family id cannot authorize a home. M-3 is the leftover probe literal. N-4 is carried for the two named specs; M-4 is the unmarked open-request spec.

**Codex home (check 4).** The marker store is concrete: global `IStateStorage`, key `codex.connectionActivation.v1`, digest of the normalized home, mutually exclusive `ptahActivated` and `activeAccountConfirmed`, non-secret slot generation, no key fingerprint. `ElectronStateStorage` persists that to a file, so it survives restart. Invalid state means no ownership. `account/logout` runs only on delete variant C after Ptah’s own `account/login/start` for that generation; D and I delete locally and do not log out. Confirm A/F/H/B/E/C/D/I map onto `auth:setApiKey` intents, `auth:activateSavedCodexKey` (no key parameter), `auth:codexLogin`, `auth:setCodexActiveAccountConsent`, and `auth:deleteStoredKey`. Activate reads the slot in the host and passes it only to `loginWithApiKey`. That satisfies F4.7 and the “no secret to the renderer” rule, once S-1 scopes the shared schema.

**Gemini slice alone.** G-ID through G-USE do not register `codex-api` and do not depend on C-HOME, C-ACTION, C-RUN, C-COST or C-VIEW. Codex rules are added in C-ID and C-RUN. M-5 is the only Gemini-slice behavior that can touch the Codex slot early.

**Parity.** Every capability row in `parity-inventory.md` is on the ledger: 14–17, 40–43, 51–69, 75–87, 93–106, 112–121, 125–126. Lines 70–74, 88–92, 107–111 and 122–124 are section breaks. Row 125–126 keeps “no removals” and escalation. No silent removal. The two inverted specs are marked rewrite (M-4 adds one more).

**Protocol.** Plan limits Codex mutations to `account/read` (`refreshToken: false`), `account/login/start`, `account/logout`, plus existing `model/list` and `account/rateLimits/read`. All five exist in `libs/backend/codex-runtime/src/lib/codex-protocol-methods.ts`. Gemini auth stays on advertised ACP `gemini-api-key` and `oauth-personal` with documented `GEMINI_API_KEY`. No private endpoint, token file or keyring read. Confirm E does not import another tool’s credential.

**Electron and boundaries.** New modules sit in `libs/shared` (pure ids and restore), `libs/backend/auth-providers` (host key and home), `libs/backend/rpc-handlers` (commands) and `libs/frontend` (cards). Renderer DTOs are separate from the secret-bearing host result. No new edge from a renderer lib to a backend lib is specified. Failure and rollback are in the risk table: stop new dispatches, keep history, roll a slice back without dropping the no-fallback guards, no auto-login and no ledger rewrite.

**Over-engineering.** m-2. The other new modules (`native-connection-ids`, `native-session-restore`, `native-api-key-access`, `connection-pairs`, `connection-credential-labels`, the hint and confirm models) match D-8, D-12, D-14 and D-18 and are not extra frameworks.

## Cites checked

| cite | result |
|---|---|
| `provider-registry.ts:240,249,261,280,330,647,682` (this tree) | OK — Codex entry, Antigravity entry, `'openai-codex'`, `'antigravity-cli'`, `isBuiltInProviderId`, `getProviderSessionProfile`, `providerRuntimeFor` |
| `[1758] provider-registry.ts:245-293,334-337,643-651,660-661,685-689` | OK — entries, both id lists, `isBuiltInProviderId`, profile lookup, `planOwnerProviderId`, `providerRuntimeFor` |
| `[1758] provider-registry.ts:110,134` | WRONG — `authType` and `pricingModel` fields. Unions are at 263 and 284 |
| `[1758] claude-connection-ids.ts:11-18,36-43` | OK — `CATALOGUE_PROVIDER_IDS` / `toCatalogueProviderId`; `sameStoredProvider` / `reconcileStoredProviderId` |
| `[1758] provider-session-provider-entries.ts:18-32` | OK — `ANTIGRAVITY_CLI_PROVIDER_ENTRY`, `providerSession: 'antigravity'` |
| `[1758] codex-sign-in-mode.ts:6` and `providers-settings-state.service.ts:717` | OK — `codexSignInLabels`; `signInMode` from the `codex` key row |
| `provider-env-resolver.ts:238-249` and `[1758]:241-254` | OK — empty env for `openai-codex` / `codex` and provider-session ids |
| `[1758] background-target-resolver.ts:42-46` | OK — `isKnownProvider` |
| `[1758] auth-providers di/register.ts:488` | WRONG as an exposure hook — `STATE_STORAGE` argument of `PlanLimitLedgerService` |
| `auth-rpc.schema.ts:28-36,81-95` | OK — slot ids `codex` and `antigravity`; delete allowlist |
| `api-key-methods.ts:141` | WRONG for the status claim — `auth:getStatus` |
| `api-key-methods.ts:181-223,315-318,365-421` | OK — set, Codex logout, getApiKeyStatus |
| `provider-session-composition.ts:522-531` | OK |
| `provider-session-open-request.ts:68,289,307` | OK |
| `antigravity-acp-profile.ts:65-67,310,330-337` | OK |
| `workspace-provider-profile-resolver.ts:281-287,406` | OK |
| `antigravity-cli.adapter.ts:69,409-421` | OK (read is at 413) |
| `antigravity-cli.adapter.ts:248-254` | WRONG as the lookup — constructor parameter docs; the read is 413 |
| `session-runtime.types.ts:89,106-119` | OK — `CodexProfileSeed.providerId: 'openai-codex'`; `ProviderSessionSeed.billingBasis` |
| `session-runtime.types.ts:57` | WRONG as a seed field — `sessionRuntimeIdentityMismatch` providerId arm |
| `session-metadata-store.ts:567` | OK — `codexUsageCheckpoint` field |
| `session-metadata-store.ts:1696` | WRONG for `billingMode` — binding-change check on `providerId` |
| `codex-provider-entry.ts:34,43-48` | OK — comment and `requiresProxy: true` |
| `connection-check.ts:69,79-80,208,219` | OK |
| `effective-route-method.ts:174,205-207,241` | OK |
| `providers-settings-state.service.ts:698-704,724-736` | OK — key join and `authMode` (no `signInMode` on this tree) |
| `providers-connection-setup.service.ts:628-654` | OK — `activationAuth` |
| `connection-detail-drawer.component.ts:23,238,249` | OK |
| `provider-owner.resolver.ts:189,457-473,526` | OK — `credentialOwnerKey`, `ownerForCodexHome`, `ownerForAntigravity` |
| `pricing.utils.ts:416-443` | OK — includes `providerSessionPricingFallback` at 430 |
| `ai-provider.types.ts:42-47,531,543` | OK — `ProviderId` stays the adapter discriminant (`provider-session`, `codex-app-server`) |
| `codex-lane-composition.ts:165,215` and `codex-lane-runtime-composition.ts:176,242` | OK — `providerId: 'codex'` |
| `codex-lane-composition.ts:235,361` | WRONG — probe call sites |
| `bootstrap.ts:465` | OK only as a token-resolve check, not the store |
