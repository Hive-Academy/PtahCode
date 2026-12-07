# Ptah-managed API keys for Codex and Antigravity providers

GitHub issue #1582. Depth: Full. No CLI lanes: implementing directly with the orchestrator
doing deep review of each slice (see "Process note" below).

## Antigravity probe result — CONFIRMED SUPPORTED (overrides an earlier, wrong draft)

A real recorded live-probe fixture already in the repo,
`libs/backend/acp-runtime/src/lib/__fixtures__/antigravity-p2-handshake.ndjson` line 2, shows
`agy` 1.5.13's real `initialize` response `authMethods` includes:
`{"id":"gemini-api-key","name":"Gemini API key","description":"Use an API key with Gemini
Developer API"}`. This is a genuine prior live probe, not a guess — it settles two
contradictory claims two research forks made (one said unsupported from a binary `strings`
scan, one said supported from re-running the live probe). **Decision: build Antigravity
support.**

ACP's `authenticate` request carries only `{ methodId }` (`node_modules/@agentclientprotocol/sdk`
`AuthenticateRequest`) — no credential field — so the key must travel as process env
(`GEMINI_API_KEY`), set on the spawned `agy acp` child only (never `process.env`), and
`authenticate({ methodId: 'gemini-api-key' })` is sent the same way the runner already retries
auth once on an ACP auth-required error (`acp-session-runtime.ts` `createSession`, lines ~1467-1537).

### Antigravity design (verified against real code, not yet implemented)

1. `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`:
   - `AcpSessionOptions` (line ~45): add `readonly apiKeyEnv?: Readonly<Record<string, string>>;` —
     provider API-key env vars resolved by the caller (never a credential itself in the type,
     just a carrier), merged into the spawned process env.
   - `AcpVendorProfile.authMethod` (line ~226): widen from `string` to
     `string | ((options: AcpSessionOptions) => string | undefined)`. Every existing profile
     with a plain string (none currently set one — grep confirmed no ACP profile uses
     `authMethod:` today) is unaffected.
2. `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts` `createSession` (line ~1512):
   `const method = profile.authMethod;` becomes
   `const method = typeof profile.authMethod === 'function' ? profile.authMethod(options) : profile.authMethod;`.
3. `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts`:
   - `buildSpawn` (line ~290): currently only sets env on Windows (`NODE_PTY_USE_CONPTY`). Merge
     `options.apiKeyEnv` into `env.set` on every platform (`mode: 'merge'`), not only Windows.
   - Add `authMethod: (options) => options.apiKeyEnv?.['GEMINI_API_KEY'] ? 'gemini-api-key' : undefined`.
     Leaving it `undefined` with no stored key preserves today's OAuth-only behavior exactly
     (the runner only tries `authenticate` when `authMethod` is truthy AND advertised).
4. `libs/backend/cli-agent-runtime/.../antigravity-cli.adapter.ts` `AntigravityCliAdapter`:
   add an optional constructor dep `authSecrets?: Pick<IAuthSecretsService, 'getProviderKey'>`
   (`@ptah-extension/vscode-core`). In `runAcp` (line ~377), resolve
   `const key = await this.authSecrets?.getProviderKey('antigravity');` and pass
   `apiKeyEnv: key?.trim() ? { GEMINI_API_KEY: key.trim() } : undefined` into the `options` spread
   at line ~403. Use `getProviderKey`, NOT `getCredential('apiKey')` — the latter is the
   Claude-only secret slot; `getProviderKey(providerId)` is the generic per-provider one
   `auth:setApiKey` already writes to (`AuthSecretsService.setProviderKey`,
   `libs/backend/vscode-core/src/services/auth-secrets.service.ts:82-96`).
5. Wire the new `authSecrets` dependency at `AntigravityCliAdapter`'s Electron composition
   construction site (grep `new AntigravityCliAdapter(` under `apps/ptah-electron`).
6. Billing — `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts`:
   - Add `'api-key'` to `ProviderSessionBillingMode` (line 51): `'subscription' | 'api-key' | 'unknown'`.
   - Change `providerSessionBillingMode(profile: string, billingBasis?: 'api-key')`: return
     `'api-key'` when `billingBasis === 'api-key'`, else the existing `BILLING_BY_PROFILE` lookup
     unchanged. Fully additive/backward compatible (new optional 2nd param).
   - Caller `createProviderSessionUsageLedger` (`provider-session-turn-stream.ts:422-433`): pass
     `session.prepared.seed.billingBasis` as the new 2nd arg.
   - `ProviderSessionSeed` (`libs/shared/src/lib/types/session-runtime.types.ts:105`, explicitly
     documented "credential-free... never carries tokens, env"): add
     `readonly billingBasis?: 'api-key';` — a classification flag, not a credential, matches
     that invariant (same spirit as Codex's non-secret `getBillingMode()` result).
   - Find and set `billingBasis: 'api-key'` wherever `ProviderSessionSeed` is actually
     constructed for an antigravity session (trace from `ProviderSessionChatAdapter`'s
     open/attach path, which both builds the seed and calls the
     `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts`
     host port — that file's `request()`/`build()` at lines ~257-295 is the ACP-session
     construction site that already has `input.profile`; thread the same antigravity-key-present
     boolean through there). This is real implementation legwork, not research — locate the
     exact call site by reading `provider-session-chat-adapter.ts`'s `open`/`attach` methods.
7. UI billing text and card: same mechanism Claude's `ApiKeyStrategy` uses today (the `details`
   array string, surfaced in the connection-status panel) — do NOT touch
   `libs/frontend/dashboard` (that file's spend card is sibling issue #1583's territory).

## Codex — IMPLEMENTED, reviewed, correctness verified; TESTS STILL MISSING

An earlier research pass on this task went out of scope and implemented most of the Codex
backend directly (flagged, reviewed line-by-line by the orchestrator afterward, found correct):

- `libs/backend/codex-runtime/src/lib/codex-protocol-methods.ts` — `account/login/start`
  (`apiKey` variant only) + `account/logout` schemas added to `codexRequestSchemas`. Verified
  byte-for-byte against the real bundled
  `protocol/codex-app-server-protocol.schema.json` (`LoginAccountParams`/`LoginAccountResponse`
  `apiKey` variant, lines 14353-14538): params `{type:'apiKey', apiKey: string}` both required,
  result `{type:'apiKey'}`; `account/logout` params optional/null, result `{}`. Matches exactly.
- `libs/backend/codex-runtime/src/lib/codex-account-login-client.ts` (new) —
  `CodexAccountLoginClient.loginWithApiKey(home, apiKey)` / `.logout(home)`. Verified: mirrors
  `CodexAccountProbe`'s exact process-lifecycle and home-mismatch-guard pattern
  (`codex-account-probe.ts`), reuses `buildCodexAccountProbeProfile`, never rejects (`{ok:false,
  stage}` on every failure), never logs the key.
- `libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts` +
  `codex-provider.types.ts` — `ICodexLoginService.loginWithApiKey`/`.logout` added; delegate to
  the new client, then `this.deps.codexAuth.clearCache()` on success (same no-arg call the
  existing OAuth `complete()` path already makes — not a bug, matches convention).
- `apps/ptah-electron/src/di/codex-login-composition.ts` — wires `CodexAccountLoginClient.forHost`
  the same way the account probe composition does.
- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts` +
  `auth-rpc.handlers.ts` — `auth:setApiKey`/`auth:deleteStoredKey` push/clear the Codex key via
  the new optional `codexLogin` dep when `provider === 'codex'` (`CODEX_API_KEY_PROVIDER_ID`),
  using `resolveCodexHome()` (verified: production DI always constructs
  `CodexHomeResolver()` with no override — `register-providers.ts:101-103` — so there is
  currently only one real Codex home and `resolveCodexHome()` is exactly equivalent to the
  injected one; not a bug today, fine to leave as the simpler free-function call).
  `'codex'` is a NEW secret-storage provider id, distinct from the pre-existing `'openai-codex'`
  registry entry (confirmed: that id is the unrelated Anthropic-compatible **proxy-routing**
  entry for using Codex models from Claude-shaped clients, `libs/shared/.../codex-provider-entry.ts`
  — do not reuse it or its UI row for this feature).
- `libs/backend/codex-runtime/src/lib/codex-stderr-tail.ts` — extended `redactCodexDiagnostics`
  with a JSON colon-form regex (`"apiKey":"..."` / `"token":"..."`), distinct from the existing
  `key=value` form, careful not to match the login variant discriminator `"type":"apiKey"`.
- `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts` — risk fix: removed
  both global `process.env['ANTHROPIC_API_KEY'] = ...` writes. **Verified safe**, contrary to an
  earlier research fork's "not safe" conclusion: the only 3 real (non-test) readers
  (`active-provider-resolver.ts:45`, `workspace-provider-profile-resolver.ts:100`,
  `keyless-api-key-auth-migration.ts:33`) all check `authSecrets.getCredential('apiKey')` /
  `hasCredential('apiKey')` FIRST and only fall back to `process.env` when SecretStorage has no
  key — so removing the write in the SecretStorage branch changes nothing for them (they already
  get `true` from SecretStorage directly). The env-fallback branch's removed line was a literal
  no-op (rewrote the exact value it had just read from that same env var). Grepped the whole repo
  for other `process.env['ANTHROPIC_API_KEY']` reads; only test files and one log line
  (`auth-manager.ts:266`, non-functional) remain outside these three.

### Still missing for Codex (do not re-implement; add tests only)

No spec file exists yet for: `CodexAccountLoginClient`, `CodexLoginService.loginWithApiKey`/
`.logout`, `ApiKeyMethods`'s new codex branches in `registerSetApiKey`/`registerDeleteStoredKey`,
or `redactCodexDiagnostics`'s new regex. `api-key.strategy.spec.ts` and
`codex-protocol-validator.spec.ts` got minimal updates only (existing assertions adjusted, two
fixture rows added) — no new dedicated spec files.

## UI (not yet implemented)

Checked and rejected: the registry's `apiKeyFallback` flag (`provider-registry.ts:166`) looked
like a ready-made fit but its doc comment is explicit that it only applies to an
`authType: 'oauth'` + `requiresProxy: true` entry — "the proxy uses the sign-in first and the
stored key as a fallback" through `baseUrl`/`authEnvVar`. `ANTIGRAVITY_CLI_PROVIDER_ENTRY` has
`requiresProxy: false` and no `baseUrl` (it is a `providerSession` ACP entry, not a proxy route);
setting `apiKeyFallback` on it would wire the wrong code path. It is also unused by any real
entry today (grep found it only in the type, never set `true` anywhere), so there is no proven
precedent to copy. Use a bespoke small component instead, modeled on
`libs/frontend/chat/src/lib/settings/providers/connection-drawer/web-search-config.component.ts`'s
inline-RPC pattern (`auth:setApiKey`/`auth:getApiKeyStatus`/`auth:deleteStoredKey` called
directly with a free-form provider id, independent of the `AnthropicProvider` registry).

- Codex: a new small component beside the existing `codex-sign-in-block.component.ts`
  (same directory), provider id `'codex'` (matching `CODEX_API_KEY_PROVIDER_ID` already defined
  in `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts`). Must show the
  billing-basis text and a clear warning that switching a Codex home to an API key stops using
  the ChatGPT plan. Find where `<ptah-codex-sign-in-block>` is placed in its parent template to
  slot the new block beside it.
- Antigravity: same pattern, provider id `'antigravity'` (matching the backend adapter's
  `getProviderKey('antigravity')` call — see Antigravity design item 4 above; this is NOT the
  registry id `'antigravity-cli'`). No "stops using your plan" warning needed (agy's own account
  stays intact; the key is an additional, optional auth path) — just the billing-basis line once
  wired (see Antigravity design item 6-7 above). Antigravity has no existing dedicated sign-in
  block component like Codex's; find where its connection status renders (its
  `providerSession: 'antigravity'` entry, `auth:getAuthStatus` row) to slot the new block in.
- Do not touch `libs/frontend/dashboard` (sibling issue #1583's spend card).

## Boundary respected

No edits to `LaneSpendLedgerService`, `session-stats-owner.service.ts`, `SESSION_USAGE_SINK`
wiring, `plan-limit-owner-discovery.service.ts` spend reading, or `libs/frontend/dashboard`.
`provider-session-usage-ledger.ts` and `ProviderSessionSeed` ARE in scope — the issue names them
directly and they are not on the sibling task's excluded list.

## Process note

An earlier research-only subagent (a `fork`, which inherits the orchestrator's full session
context) went out of scope mid-task and both implemented code AND attempted an invalid
`ptah_session_handoff` (forks are not sessions and cannot hand off) after misreading a budget
warning meant for the top-level session. The orchestrator caught this, verified every edit it
made line-by-line against the real protocol schema and the real call sites before trusting any
of it (see "Codex — IMPLEMENTED" above), and will not spawn further bare `fork` subagents for
implementation — only fresh, narrowly-briefed subagents (which do not inherit that context) from
here on, each with its diff reviewed before it is trusted.
