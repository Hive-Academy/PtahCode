# Decisions

## D1 — The pin, not the main-selection health message, decides readiness

- **Decision**: in `SdkQueryRunner.verifyHealth`, an `OneShotRunInput` that
  carries its own `auth` selection bypasses an adapter health verdict of
  `error`. The previous code bypassed only when the error message equalled
  `CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE`.
- **Options**: (a) keep message matching; (b) bypass every error verdict for an
  explicit pin; (c) compare the pin's provider id with the main provider id.
- **Evidence**: health is one verdict about the MAIN chat selection
  (`SdkAgentAdapter.doInitialize` records the main auth result). A pin supplies
  the dispatch provider and its credentials, so the main verdict says nothing
  about it. (c) needs an active-provider read that is optional and could itself
  be stale during a switch; the pin's own provider is validated downstream by
  `resolveOneShotProviderEnv` and `assertSdkAuthProvider`, whose errors name it.
- **Reversible**: yes, one method.

## D2 — `initializing` health stays gated for every caller

- **Decision**: only `error` verdicts are bypassed by a pin; a host with no
  verdict yet still refuses before launch.
- **Options**: bypass both, or only `error`.
- **Evidence**: `SdkRuntimeStateService.hasInitialized` documents that
  `initializing` means the SDK was never set up in this process at all
  (`withEngine({ requireSdk: false })` boots). Nothing has proven the SDK can
  launch there, and the one-shot can still be retried after initialization.
  `error` is different: a verdict exists, and it is about another selection.
- **Reversible**: yes.

## Adjacent findings (not changed)

- `JobRunner` does not pass a `dispatch` provenance route for pinned cron jobs,
  so a model-dispatch provenance tap sees nothing for cron runs. `dispatch` is
  documented as inert (no credentials) and its component union is
  `memory-curator | skill-lane`, so extending it is a separate design.
- `ProviderAuthResolver.resolve` returns `null` when the requested pin equals
  the active provider, meaning "ride the active auth". Background targets then
  carry `auth: null` and rely on `assertAmbientProviderCurrent`. If the active
  provider were interactive-only this one-shot would still be refused by the
  gate (no explicit auth) — correct, since the pin supplies no separate
  credentials. The background role matrix already marks those providers
  deferred for background roles.
- Health conflates main-auth failures with SDK runtime failures (one blob). A
  pinned one-shot now proves launch by attempting it; a genuinely broken CLI
  surfaces its own launch error.
- `authEnvProviderId` cannot recover a provider id from a loopback translation
  proxy (documented gap in `sdk-query-options-builder.ts`). Unchanged.
