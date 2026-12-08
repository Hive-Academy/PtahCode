/**
 * The two provider-value derivations shared by the legacy
 * `ProviderAuthResolver` and the new `ProviderEnvResolver` (#1715, batch B5).
 *
 * Extracted rather than duplicated. Both resolvers must agree on what a
 * provider's endpoint and tier mapping are — a second copy of either is how
 * the two would drift, and the tier derivation in particular carries hard-won
 * reasoning (TASK_2026_262, TASK_2026_180 R7) that must not be re-derived
 * from scratch.
 *
 * Neither function reads or writes `process.env`.
 */

import { buildTierCapabilityEnv } from '@ptah-extension/agent-sdk';
import {
  getProviderBaseUrl,
  OLLAMA_CLOUD_DIRECT_BASE_URL,
  type AuthEnv,
  type ProviderTierScope,
} from '@ptah-extension/shared';
import type { ConfigManager, Logger } from '@ptah-extension/vscode-core';
import type { ProviderModelsService } from '../provider-models.service';

/** The host-side saved endpoint for a provider: user override, else registry. */
export function resolveSavedProviderBaseUrl(
  config: ConfigManager,
  providerId: string,
): string {
  const override = config.get<string>(`provider.${providerId}.baseUrl`);
  if (typeof override === 'string' && override.trim().length > 0) {
    return override.trim();
  }
  return getProviderBaseUrl(providerId);
}

/**
 * Base URL for an `apiKey` draft. Ollama Cloud's registry URL is the local
 * daemon, but a key means direct ollama.com access — the same switch
 * `LocalNativeStrategy` makes at runtime. A saved URL override still wins.
 */
export function resolveDraftApiKeyBaseUrl(
  config: ConfigManager,
  providerId: string,
): string {
  if (providerId === 'ollama-cloud') {
    const override = config.get<string>(`provider.${providerId}.baseUrl`);
    if (!override?.trim()) return OLLAMA_CLOUD_DIRECT_BASE_URL;
  }
  return resolveSavedProviderBaseUrl(config, providerId);
}

/**
 * The resolved provider's tier mapping, read the same way the main agent
 * reads its own: the user's persisted override for `scope` wins, the provider
 * entry's `defaultTiers` back it, the provider's own live catalogue backs
 * THAT, and a tier none of the three can justify stays absent.
 *
 * ## Why this path needs its own derivation (TASK_2026_262)
 *
 * The live-catalogue link is **not** inherited from the chat path. The chat
 * path writes the global `authEnv`, and the lane env deliberately strips
 * every tier key out of the ambient env so a background run cannot inherit
 * the chat provider's mapping. The chat fix therefore reaches this path only
 * to be removed by it, and the values have to be derived again from the
 * RESOLVED provider's own catalogue.
 *
 * Without it, the case lanes exist for was the broken one: a user on direct
 * Anthropic who points a background lane at `openrouter` to keep that work
 * off their paid quota. `openrouter`, `lm-studio` and `requesty` declare no
 * `defaultTiers`, which is exactly why the derivation exists.
 *
 * ## An absent haiku tier is NOT benign (TASK_2026_180 R7)
 *
 * With no `ANTHROPIC_DEFAULT_HAIKU_MODEL`, downstream tier resolution falls
 * back to matching provider entries by hostname **substring** of
 * `ANTHROPIC_BASE_URL`, ignoring the port. For a local-proxy provider on
 * `http://127.0.0.1:<ephemeral>` the first entry whose hostname is contained
 * in that is Ollama's `127.0.0.1:11434` — so a caller pinned to LM Studio
 * with no haiku override is asked for *Ollama's* default haiku model. Only
 * where no hostname matches does the literal string `haiku` reach the
 * provider, which then 400s. The mitigation is structural: every caller sets
 * explicit tier values from this function before any identification happens.
 * Hence the warning, which must not claim the benign outcome.
 *
 * Reading a scope never writes globals; only
 * `ProviderModelsService.setModelTier` on the `mainAgent` scope does that,
 * and this function never calls it.
 */
export function buildProviderTierValues(
  providerModels: ProviderModelsService,
  logger: Logger,
  providerId: string,
  scope: ProviderTierScope,
): AuthEnv {
  const overrides = providerModels.getModelTiers(providerId, scope);
  const effective = providerModels.resolveEffectiveTiers(providerId, overrides);

  const tiers: AuthEnv = {};
  const { sonnet, opus, haiku } = effective;
  if (sonnet) tiers.ANTHROPIC_DEFAULT_SONNET_MODEL = sonnet;
  if (opus) tiers.ANTHROPIC_DEFAULT_OPUS_MODEL = opus;
  if (haiku) tiers.ANTHROPIC_DEFAULT_HAIKU_MODEL = haiku;
  Object.assign(
    tiers,
    buildTierCapabilityEnv(providerId, { opus, sonnet, haiku }),
  );

  if (!haiku) {
    logger.warn(
      '[provider-auth] resolved provider has no haiku tier; downstream tier ' +
        'resolution will substitute ANOTHER provider default or send the bare ' +
        'alias — map a haiku model for this provider',
      { providerId, scope },
    );
  }
  return tiers;
}
