/**
 * The complete name space of provider authentication, routing and identity
 * environment variables (#1715, batch B2's membership source).
 *
 * ## Why this module exists
 *
 * The redesign composes every child environment as
 * `delete(hostEnv, stripSet)` + `pick(ambientSeed, stripSet)` +
 * `resolve(scope).vars`. Both the strip set and the ambient seed must span the
 * *same* names: a name stripped at step 1 but absent from the seed is silently
 * deleted from the user's own environment, and a name in the seed but not the
 * strip set can carry a stale Ptah-written value into a child. One list,
 * consumed by both, is what keeps that invariant checkable.
 *
 * ## Why the registry is not the only source
 *
 * `implementation-plan.md` B2 says the strip set is "derived from the provider
 * registry (the `authEnvVar` / base-URL fields)". That is necessary but **not
 * sufficient**, and the plan overstated it: `ProviderAuthEnvVar` is a
 * two-value union (`provider-registry.ts:390` constrains the schema to
 * `ANTHROPIC_AUTH_TOKEN | ANTHROPIC_API_KEY`), so the registry can never yield
 * `OPENAI_API_KEY` or any other third-party name. Those names live in three
 * unrelated places today:
 *
 * - `opencode-cli.adapter.ts` `OPENCODE_PROVIDER_ENV_KEYS`
 * - `pi-cli.adapter.ts` `PI_PROVIDER_ENV_KEYS`
 * - `llm-rpc-app.handlers.ts` `PROVIDER_INFO[*].envVar`
 *
 * Neither `agent-sdk` (which owns the strip set) nor `cli-agent-runtime`
 * imports the other, so `libs/shared` is the only place all three can share.
 * `THIRD_PARTY_PROVIDER_KEY_ENV_VARS` below is that shared list. Re-pointing
 * the three duplicates at it belongs to the batches that already own those
 * files (B7/B9 for the adapters, B11 for the handler). Until then
 * `provider-env-vars.spec.ts` guards them against drift by parsing the three
 * declarations out of their **live source** and failing when a name they
 * declare is missing from the list below.
 */

import { ANTHROPIC_PROVIDERS, type ProviderAuthEnvVar } from './provider-registry';

/**
 * The routing variable every Anthropic-compatible provider is reached
 * through. Routing, not a credential — which is why
 * `AuthManager.forgetAmbientCredential` refuses to take it.
 */
export const ANTHROPIC_ROUTING_ENV_VAR = 'ANTHROPIC_BASE_URL' as const;

/**
 * The variables that together name **one** Anthropic-compatible backend.
 *
 * They are **mutually exclusive**: a bearer token and an API key belong to
 * different backends, and a base URL points at one host. Carrying one from
 * the user's shell while another is set by a resolution points the run at
 * neither cleanly — and worse, sends a credential to a host it was not
 * issued for.
 *
 * This is the same group the retiring `PROVIDER_IDENTITY_ENV_KEYS`
 * (`sdk-query-runner.service.ts:140-144`) and `clearLeakedProviderIdentity`
 * (`:160-171`) already act on; named here so the composition can enforce the
 * exclusion in one place instead of a conditional three-key blanker.
 */
export const PROVIDER_IDENTITY_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
] as const;

/**
 * The identity group minus the routing variable: the two **credential**
 * spellings an Anthropic-compatible backend accepts.
 *
 * Separated from {@link PROVIDER_IDENTITY_ENV_VARS} because the two halves
 * compose differently. Two credentials are mutually exclusive — a resolution
 * that sets either must exclude both from the ambient seed, or the child
 * carries a bearer token for one backend and an API key for another and the
 * SDK's own precedence decides. A credential and a *route*, by contrast, are
 * a legitimate pair: a user who exports `ANTHROPIC_BASE_URL` for a corporate
 * Anthropic gateway and lets Ptah supply the key is the case Gate 2 refused
 * to remove (O-7). So routing is withheld only when the resolution declares
 * a route of its own.
 */
export const PROVIDER_CREDENTIAL_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
] as const;

/**
 * Third-party provider credential names Ptah may write or forward, none of
 * which the Anthropic provider registry can produce.
 *
 * A user's own export of any of these keeps reaching the opencode and pi
 * lanes (the user refused that removal at Gate 2 — O-5). That works only
 * because every name here is also captured by the ambient seed; see the
 * module comment.
 */
export const THIRD_PARTY_PROVIDER_KEY_ENV_VARS = [
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'MISTRAL_API_KEY',
  'DEEPSEEK_API_KEY',
  'XAI_API_KEY',
  'Z_AI_API_KEY',
] as const;

/**
 * Provider credential names deliberately **absent** from the strip set, with
 * the reason, so a later reader does not "complete" the list above.
 *
 * - `CURSOR_API_KEY` — the Cursor SDK runs **in-process**
 *   (`cursor-cli.adapter.ts:253-257` reads `process.env` directly), so no
 *   composed child env can reach it, and its shell-first precedence is
 *   documented to users in `cursor-credential-popover.component.html:57`.
 *   The user declined changing that precedence at Gate 2 (removal #4, B16,
 *   unscheduled). Stripping it would create a path for a resolved value to
 *   override the shell one — the exact reversal that was refused.
 * - `CODEX_API_KEY` — Codex is an **allowlist**-model path
 *   (`codex-app-server-process.ts` filters and adds back explicitly), not a
 *   strip-model path, so membership here would have no effect. Its only other
 *   read is a redaction lookup (`codex-app-server-lane-rejection.ts:67`).
 *
 * Asserted in `provider-env-vars.spec.ts` so removing a reason requires
 * removing the test too.
 */
export const PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP = [
  'CURSOR_API_KEY',
  'CODEX_API_KEY',
] as const;

/**
 * Provider **config-location** variables. Neither credentials nor identity:
 * lane children legitimately read them, and stripping one would silently
 * relocate an ambient-OAuth user's config directory.
 *
 * Exported so both artifacts can assert they exclude these, rather than each
 * re-listing them. NEVER add one of these to the strip set.
 */
export const PROVIDER_CONFIG_LOCATION_ENV_VARS = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'GROK_HOME',
  'KIMI_CODE_HOME',
] as const;

/**
 * Every `authEnvVar` the registry can currently produce, read from the
 * registry rather than transcribed, so widening `ProviderAuthEnvVar` or
 * adding a provider flows through without a second edit here.
 *
 * Custom providers are covered by construction: their schema default and
 * their only permitted values are already members of this union.
 */
export function registryAuthEnvVars(): readonly ProviderAuthEnvVar[] {
  return [...new Set(ANTHROPIC_PROVIDERS.map((p) => p.authEnvVar))].sort();
}

/**
 * Every provider credential / routing name, from all sources.
 *
 * Does **not** include the per-tier model variables; those come from
 * `AUTH_ENV_KEYS` and are unioned in by the strip set itself, which is the
 * one place the two key spaces meet.
 */
export function providerCredentialEnvVars(): readonly string[] {
  return [
    ...new Set<string>([
      ...registryAuthEnvVars(),
      ANTHROPIC_ROUTING_ENV_VAR,
      ...THIRD_PARTY_PROVIDER_KEY_ENV_VARS,
    ]),
  ].sort();
}
