# TASK_2026_2350_e21a — Kimi Code: run via official `kimi acp`, remove CLI OAuth reuse

Phase P2 of program TASK_2026_2337_6d89. Owner decision (program context.md):

> Run Kimi Code through the official `kimi acp` agent like the other ACP providers in this
> repo (reuse the existing ACP adapter infrastructure). Remove: reuse of the Kimi CLI OAuth
> client, the spoofed `X-Msh-*` headers, and the credential-file rotation/reads. Quota meter:
> add a short subprocess probe over Kimi's official CLI usage surface (no direct HTTP, no
> credential-file reads, no token handling, zero model turns, timeout+cache+backoff, source
> label `provider-cli`); if no official surface exists, add kimi to the no-usage-source list
> and document the gap. Live ACP session events still update the usage ledger.

Source docs (sibling worktree `provider-internal-apis`): `audit/google-github-cursor-kimi-xai.md`
Finding 6 & 8, `replacement-google-github-kimi-xai.md` Finding 6 ("Kimi Code CLI OAuth Token
Reuse...") & Finding 8 ("Kimi Code Undocumented Usage Endpoint").

## Architecture decision (this phase, overrides the audit's two-step suggestion)

The audit's Finding-6 recommendation proposed a two-step migration (Step 1: switch to
`authType: 'apiKey'` against Moonshot's Anthropic-compatible endpoint; Step 2, follow-up:
add `kimi acp`). The owner decision for this phase is final and goes straight to `kimi acp`,
skipping the API-key Anthropic-compatible intermediate step. Consequence: Kimi becomes a pure
ACP system CLI, exactly like Grok and Antigravity — **neither of which has an entry in the
Anthropic-compatible provider registry** (`libs/shared/src/lib/providers/entries/`). So
`KIMI_CODE_PROVIDER_ENTRY` (the `authType: 'oauth', requiresProxy: true` registry entry used by
`KimiCodeTranslationProxy` for Claude-Agent-SDK main chat) is deleted outright, not converted to
`authType: 'apiKey'`.

**Gap this creates / documented migration path**: a user who wants to drive the Claude Agent SDK
main chat against Kimi/Moonshot with a pasted API key (the audit's "Compliant Path A") can no
longer do so through a dedicated "Kimi Code" entry. They can still do it through Ptah's existing
generic user-defined Anthropic-compatible custom provider feature (`lane: 'anthropic'`,
`requiresProxy: false`, TASK_2026_236) pointed at `https://api.moonshot.ai/anthropic` with their
own key. This is an acceptable, already-shipped substitute, not a new feature to build here.

## Scope note: lane-only, not main-chat provider-session

`provider-session-provider-entries.ts` shows a SEPARATE, larger initiative: ACP CLIs admitted as
a selectable MAIN CHAT provider via `@ptah-extension/provider-session-contracts` (currently only
Antigravity, `apps/ptah-electron/src/di/provider-session-composition.ts` comment: "P8:
Antigravity; Grok P10, OpenCode P11c)" — i.e. Grok itself is still lane-only pending its own
future phase, unrelated to program TASK_2026_2337). Giving Kimi that same main-chat treatment is
that initiative's scope, not this compliance phase's. This phase makes Kimi a lane-only system
ACP CLI, matching Grok's CURRENT state (not its eventual P10). Consequence: Kimi stops being
usable as the Claude-Agent-SDK main chat provider at all (previously via the OAuth proxy); it
remains usable only as a `ptah-cli`-style lane (`cli: 'kimi'`). This is the gap already noted
above (Compliant Path A users migrate to a custom Anthropic-compatible entry instead).

## New: Kimi as a system ACP CLI (`'kimi'`)

Modeled directly on Grok (`grok-acp-profile.ts` + `grok-cli.adapter.ts`), the closest sibling:
no Ptah-issued credentials, CLI self-manages its own login, ACP `agent ... stdio`-style spawn.

1. `libs/shared/src/lib/types/agent-process.types.ts`: add `'kimi'` to `SYSTEM_CLI_TYPES` (single
   source of truth per its own doc comment — MCP tool schema, dispatcher zod enum, default-CLI
   selection all follow automatically).
2. `libs/backend/acp-runtime/src/lib/profiles/kimi-acp-profile.ts` (new): `AcpVendorProfile` for
   `vendor: 'kimi'`. `buildSpawn` returns `{ args: ['acp'] }` (kimi-cli's documented ACP entry
   point; no extra flags observed as required — adjust if a live probe shows otherwise).
   `signInHint`: `` `run \`kimi login\`` ``. No OAuth file reads anywhere in this profile.
   Usage/model config: start minimal (no `sessionConfig` model/effort mapping) unless a probe
   shows `session/set_config_option` support; document as a follow-up if unverified rather than
   guessing at config ids.
3. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/kimi-cli.adapter.ts` (new):
   `KimiCliAdapter implements CliAdapter`, modeled on `GrokCliAdapter`. `detect()` resolves the
   `kimi` binary (reuse `KimiCodeHomeResolver.binDir` for the `~/.kimi-code/bin/kimi(.exe)`
   candidate, then PATH). No `ensureTokensFresh()` (no file reads at all — unlike Grok's, which
   reads `~/.grok/auth.json` for a presence check; the owner decision bans Kimi credential-file
   *reads*, not just rotation, so sign-in state is surfaced only through the ACP `auth-required`
   error path, matching `describeError`).
4. Register in `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts`
   (`this.adapters.set('kimi', new KimiCliAdapter(...))`) and export from
   `cli-adapters/index.ts` + the `acp-runtime` profiles barrel.

## Remove: Kimi CLI OAuth proxy stack

Delete (and their `.spec.ts`):
- `libs/backend/auth-providers/src/lib/providers/kimi-code/kimi-code-oauth-refresher.ts`
- `kimi-code-credential-store.ts`, `kimi-code-config.reader.ts`, `kimi-code-credential.schemas.ts`
- `kimi-code-translation-proxy.ts`, `kimi-code-auth.service.ts`
- `libs/backend/auth-providers/src/lib/quota/readers/kimi-code-plan-usage.reader.ts` (+ spec;
  superseded by the CLI probe below, or by the no-usage-source fallback)
- `libs/shared/src/lib/providers/entries/kimi-code-provider-entry.ts` (+ its models/spec files —
  check `kimi-code-models.ts`/`kimi-code-models.spec.ts` usage before deleting; the tier/capability
  constants may still be worth keeping for `kimi-acp-profile.ts`'s model list, moved there)

Keep, simplified:
- `kimi-code-home-resolver.ts` — pure path resolution (`~/.kimi-code/bin` etc.), not a credential
  read. Reused by the new `KimiCliAdapter` and the login service.
- `kimi-code-login.service.ts` — already spawns `kimi login --region <region>` and parses only
  the verification URL/device code from stdout (no credential file touched during login itself).
  Two fixes needed to make it fully compliant:
  - Drop `store.readRegion()` (a `~/.kimi-code/region` file read). Default region to `'global'`
    (document as a UX regression for mainland-CN users who relied on auto-detection; they can
    still switch inside the `kimi login` prompt or via a future explicit setting — out of scope
    here).
  - Drop the post-login `this.deps.kimiAuth.clearCache()` / `getStatus().loggedIn` check (reads
    `~/.kimi-code/credentials`). Treat `kimi login` exit code `0` as success directly — `kimi
    login` already exits non-zero on failure per its own docstring note ("Success is exit code 0
    AND a readable CLI login afterwards" — the second half is the part being removed).
  - Update `KimiCodeLoginServiceDeps` accordingly (drop `kimiAuth`, `store`).

## Wiring cleanup (shared files — edit surgically, minimal diff, to ease rebase against P1)

`oauth-proxy.strategy.ts` is shared with Copilot (P1, parallel, also removing its OAuth-proxy
branch from this same file) and Codex. Remove ONLY the Kimi constructor injections
(`SDK_KIMI_CODE_AUTH`, `SDK_KIMI_CODE_PROXY`), the `configureKimiCode` private method, its call
site in `configure()`, and `stopKimiCode()`/its call in `teardown()`. Do not touch
Copilot/Codex branches or reformat the file.

Other files needing a Kimi-only edit (remove the Kimi-specific branch/injection, nothing else):
- `provider-auth-resolver.ts` (`SDK_KIMI_CODE_AUTH` injection, `KIMI_CODE_PROVIDER_ID` branch)
- `provider-proxy-pool.ts` (`KimiCodeTranslationProxy`, `KIMI_CODE_PROXY_TOKEN_PLACEHOLDER`,
  `SDK_KIMI_CODE_AUTH` injection)
- `workspace-provider-profile-resolver.ts`, `curator-proxy-manager.ts` (Kimi proxy branches)
- `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts`
  (`createKimiConnectionProxy()` and its call sites — kimi-code lanes stop being generic
  `ptah-cli` lanes; they become `cli: 'kimi'` lanes through `KimiCliAdapter`)
- `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts`
  (`registerKimiCodeDynamicFetcher`, `GET /coding/v1/models` with OAuth token, `redirect: 'error'`
  bug noted in the audit — moot once deleted)
- `libs/backend/rpc-handlers/src/lib/handlers/auth/kimi-code-login-methods.ts` — keep (wraps the
  retained `KimiCodeLoginService`), update its deps to match the simplified login service
- `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-probes.ts` (`probeKimiCode`) —
  adapt to report CLI-detected/signed-in status without `IKimiCodeAuthService` (reuse
  `CliDetectionService.getAdapter('kimi')` detection result instead)
- `auth-rpc.handlers.ts`, `libs/shared/src/lib/types/rpc/rpc-auth.types.ts`, `rpc.types.ts` —
  drop dead Kimi OAuth wire types only if nothing above still needs them
- `libs/backend/auth-providers/src/lib/di/register.ts` — drop
  `SDK_KIMI_CODE_AUTH`/`SDK_KIMI_CODE_PROXY` DI registrations; keep whatever the simplified
  login service and the new adapter still need (home resolver, login service, login methods)
- `libs/backend/auth-providers-tokens/src/lib/tokens.ts` — drop the two removed tokens

Frontend (mechanical, once backend RPC shapes settle):
- `credentials-tab.component.ts`, `kimi-code-login-progress.component.ts`,
  `auth-state.service.ts`, `providers-connection-setup.service.ts`,
  `provider-setup-wizard.component.ts`, `providers-settings.component.ts`,
  `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts` (add a `kimi` CLI matrix row
  like `grok`'s, drop the old Kimi-Code-as-ptah-cli-provider row if one exists)
- e2e: `libs/frontend/webview-e2e-harness/.../settings.fixtures.ts`,
  `settings-reachability.table.ts`, `settings-providers.e2e.spec.ts`,
  `settings-visual.e2e.spec.ts`

## Quota meter: CLI usage probe

Kimi Code CLI has a documented `/usage` slash command ("Show token usage, context consumption,
and quota information") and a documented non-interactive print mode: `kimi -p "<prompt>"
--output-format stream-json` (JSONL on stdout; `text` is the other supported format). This is
analogous enough to Antigravity's `agy -p /usage --output-format json` CLI probe
(`antigravity-cli-usage.source.ts`, `num_turns === 0` zero-model-turn guard pattern named in the
program's probe rules) to attempt the same shape:

- New `libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts`, modeled on
  `antigravity-cli-usage.source.ts`: argv array (no shell), `kimi -p "/usage" --output-format
  stream-json`, fresh empty temp working dir, allow-listed environment (no API keys — must read
  the signed-in CLI account's own quota), bounded timeout + kill grace, cache, consecutive-kill
  circuit breaker, backoff. Source label `provider-cli`.
- **Billing-proof requirement is the hard blocker here**: unlike `agy`'s JSON reply, kimi-cli's
  `stream-json` output shape for a built-in `/usage` command (as opposed to a model turn) has not
  been verified against a live `kimi` binary in this session (no internet access to the binary,
  and the docs do not show a `/usage` JSONL sample). Do NOT ship a probe that cannot prove
  zero-model-turn billing safety from its own output. Verification plan before trusting the
  probe in production:
  1. Implement the probe with a strict parser that only accepts a reply when it can positively
     identify a `/usage`-command echo (not a model-turn completion) in the JSONL stream, mirroring
     `TurnProofSchema`'s `num_turns === 0` check — reject (treat as `failed`, never as `windows`)
     on anything it cannot positively classify.
  2. If this cannot be written with confidence from the public docs alone (not falsified yet),
     fall back to the explicit no-usage-source path instead of shipping a probe that might bill:
     add `'kimi'` to `NO_USAGE_SOURCE_PROVIDERS` (`plan-usage.service.ts`) and
     `NO_USAGE_SOURCE_CLIS` (`lane-limit-lookup.service.ts`), and document the gap in this file.
  - **Decision**: no live `kimi` binary is reachable in this session to capture a `/usage`
    stream-json fixture, so there is no way to write the billing-proof parser with the same
    confidence as `antigravity-cli-usage.source.ts` (whose `TurnProofSchema` was built from a
    measured fixture). Per the owner's explicit fallback instruction, this counts as "no
    [verified-safe] official surface": add `'kimi'` to `NO_USAGE_SOURCE_PROVIDERS`
    (`plan-usage.service.ts`) and `NO_USAGE_SOURCE_CLIS` (`lane-limit-lookup.service.ts`), same
    as Cursor/Copilot CLI (`limitReader: { state: 'no-reliable-source' }`, already set on
    `KimiCliAdapter.capabilities()`). A follow-up phase with a live `kimi` binary can revisit this
    once `/usage`'s stream-json shape is captured.
- Either way: delete `kimi-code-plan-usage.reader.ts` (`GET
  https://api.kimi.ai/coding/v1/usages`, undocumented, mislabeled `provider-api`) and its
  registration in `plan-usage.service.ts`.
- Live ACP session events (ACP usage notifications from the `kimi acp` session, 429s) still
  update `PlanLimitLedgerService` reactively regardless of which quota path is chosen.

## Workflow

- Task folder created by hand (`ptah_task_create` timed out 3x with no partial folder left).
- Batches: (1) new ACP profile/adapter/CliType — additive, compiles standalone; (2) delete OAuth
  proxy stack + wiring cleanup; (3) quota probe or no-usage-source fallback; (4) frontend cleanup;
  (5) tests, inner-loop verify (`npm run verify -- --related -p <projects>` then `-t
  lint,typecheck -p <projects>`), independent review, commit, push, PR against `main`, watch CI.
- `oauth-proxy.strategy.ts` is a known conflict surface with P1 (Copilot ACP, parallel). Edit
  only the Kimi lines; expect a rebase before merge if P1 lands first.
- No npm run verify wide runs; scope to touched projects only (`auth-providers`, `auth-providers-tokens`,
  `cli-agent-runtime`, `acp-runtime`, `rpc-handlers`, `shared`, and the touched frontend libs).

## Revision: in-app Kimi sign-in removed

- The `kimi-code` provider card was the only UI home of the in-app `kimi login` flow. With the
  provider entry deleted, the flow has no surface. It is removed (login service, home resolver,
  `auth:kimiCodeLogin` / `auth:kimiCodeLoginCancel`, `auth:kimiCodeLoginStatus`, frontend state
  and components). This supersedes the earlier "keep and simplify the login service" decision.
- Kimi now signs in outside Ptah (`kimi login` in a terminal), the same as the Grok CLI lane. The
  CLI matrix shows a Kimi row with that setup note.
- `AnthropicProvider.apiKeyFallback` stays as a type field. No registry entry sets it now.
  Removal is a follow-up.
- Open decision for the owner: restore an in-app sign-in for CLI lanes (Kimi, Grok) as a
  separate feature, or keep terminal sign-in.

## Revision: Kimi as a main-chat provider-session (owner addition, in scope for this PR)

- Kimi is now also a `providerSession` profile (`PROVIDER_SESSION_PROFILE_IDS`), selectable as
  the main chat provider over ACP, the same mechanism as Antigravity (and, pending its own
  admission, Grok). New provider id `kimi-cli` (`KIMI_CLI_PROVIDER_ENTRY`, no baseUrl, no proxy,
  no API key, CLI sign-in only) is distinct from the retired `kimi-code` id, so the fail-closed
  guard in `ProviderAuthResolver` keeps covering stale `anthropicProviderId: 'kimi-code'`
  settings.
- `ELECTRON_PROVIDER_SESSION_PROFILES` now admits `['antigravity', 'kimi']`. Grok and OpenCode
  stay held back for their own phases (P10/P11c of a different program); this PR does not touch
  them.
- The composition (`apps/ptah-electron/src/di/provider-session-composition.ts`) is table-driven
  (`PROFILE_TABLE` keyed by admitted profile): the pool runtime, pid ledger, auth-status probe,
  renderer capability (`hostCapabilities.providerSessions`) and delete/release are already
  generic over the admitted-profiles array. Adding Kimi needed only a `PROFILE_TABLE.kimi` row
  (`acp: kimiAcpProfile`, `load: false` — no live probe confirms `session/load` for `kimi acp` —
  `ptahMcpToolPrefix: 'mcp_ptah_'`, `ptahMcpServerName: 'ptah'`, both unverified-but-harmless
  defaults) plus one quota-owner-discovery switch case
  (`LaneLimitOwnerDiscoveryService.providerSessionOwner`, `'kimi'` → `ownerForCliStore('kimi')`,
  the same CLI-store owner a Kimi CLI lane's dashboard card reads) and one binary-name map entry
  (`provider-session-orphan-sweep.ts`'s `PROFILE_BINARIES.kimi = 'kimi'`).

## Live ACP usage: Kimi sends no billing-relevant usage today (evidence-based finding)

Tested with a real `kimi acp` turn (kimi-code CLI, model kimi-for-coding), both raw (hand-rolled
JSON-RPC capture) and through the production runtime (`createAcpSession`):

- `PromptResponse`: `{"stopReason":"end_turn"}` — no `usage`, no `_meta` at all.
- One `session/update` `usage_update` notification arrives: `{"used":14194,"size":1048576}` —
  context-window fill only (maps to `contextTokens`/`contextWindow`), no `inputTokens`,
  `outputTokens`, cache counts or cost.
- The production mapper reports a `type: 'usage'` event with `usage: undefined`, matching
  `ProviderUsage`'s contract (`inputTokens`/`outputTokens` are required; "usage absent means the
  provider sent none").

Consequence: the chat side panel's Context fill works for Kimi (via `used`/`size`); Tokens and
Cost stay unset ("—"), correctly, since Kimi reports neither. There is no live-session signal to
feed `PlanLimitLedgerService` for Kimi today, so the generic "no-pre-session-probe CLIs should
still read the ledger" fix (owner-requested, decision 5 of the program's `context.md`) changes
nothing observable for Kimi specifically, though it remains correct in principle and matters for
copilot/cursor/pi and any future Kimi version that starts reporting usage.

Added `libs/backend/acp-runtime/src/lib/live/kimi-acp.live.spec.ts` (gated behind
`PTAH_LIVE_KIMI=1`, never runs in CI), mirroring the existing `agy-acp.live.spec.ts` pattern, so
this is re-verifiable against a live `kimi` binary without re-deriving the raw capture.

## Decision: split the generic ledger architecture work into a second PR

The owner's later asks (NO_USAGE_SOURCE_CLIS → reads the ledger generically; structured 429/quota
recording for every lane; stable owners for no-probe CLIs — pi, copilot, cursor, kimi; classifier
matchers for OpenCode/Pi) are real, but are generic fixes to shared quota infrastructure used by
4+ CLIs and coordinated with PR #1542 (Codex, P4). None of today's evidence for Kimi specifically
exercises them (Kimi has no usage to feed the ledger). Agreed with the coordinator to ship this
Kimi PR now and open a second PR from this worktree, on its own branch and task id
(`relates_to: TASK_2026_2337_6d89`), for that generic work, after this PR opens. `kimi` stays in
`NO_USAGE_SOURCE_CLIS` for THIS PR (truthful given the evidence above); the rename/ledger-read
fix for it is part of the second PR's scope.
