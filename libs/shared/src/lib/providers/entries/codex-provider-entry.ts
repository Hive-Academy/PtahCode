import { CONNECTION_DISPLAY_NAMES } from '../connection-display-names';
/**
 * Codex Provider Entry
 *
 * Both Codex connections use App Server for transport and model discovery.
 * Neither uses an Anthropic endpoint.
 */

import type { AnthropicProvider } from '../provider-registry';

/**
 * Default model tier mappings for OpenAI Codex.
 * Auto-applied on first connection so users get the best models mapped immediately.
 */
export const CODEX_DEFAULT_TIERS = {
  sonnet: 'gpt-6-sol',
  opus: 'gpt-6.1-sol',
  haiku: 'gpt-6-luna',
} as const;

export function resolveCodexModel(model: string): string {
  const requested = model.trim();
  const tier = requested.toLowerCase();
  if (tier === 'opus' || tier === 'sonnet' || tier === 'haiku') {
    return CODEX_DEFAULT_TIERS[tier];
  }
  return !requested || tier === 'default' ? CODEX_DEFAULT_TIERS.opus : requested;
}

/**
 * ChatGPT sign-in only. The physical key slot `codex` belongs to `codex-api`.
 * Keep the model list dynamic so App Server can advertise new models.
 */
export const CODEX_PROVIDER_ENTRY: AnthropicProvider = {
  id: 'openai-codex',
  name: CONNECTION_DISPLAY_NAMES['openai-codex'],
  baseUrl: '',
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
  authType: 'oauth',
  // D-68: the stale flag still routes resolveStrategy to 'oauth-proxy'; C1c flips it with the route.
  requiresProxy: true,
  keyPrefix: '',
  helpUrl: 'https://chatgpt.com/codex',
  description: 'GPT models via a ChatGPT subscription',
  keyPlaceholder: 'Authenticated via Codex CLI',
  maskedKeyDisplay: `${CONNECTION_DISPLAY_NAMES['openai-codex']} (connected)`,
  defaultTiers: CODEX_DEFAULT_TIERS,
  pricingModel: 'subscription',
};

/** App Server API-key connection. The registry's authEnvVar is unused. */
export const CODEX_API_PROVIDER_ENTRY: AnthropicProvider = {
  id: 'codex-api',
  name: CONNECTION_DISPLAY_NAMES['codex-api'],
  baseUrl: '',
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
  authType: 'apiKey',
  requiresProxy: false,
  keyPrefix: '',
  helpUrl: 'https://platform.openai.com/api-keys',
  description: 'GPT models via Codex App Server with an API key',
  keyPlaceholder: 'Enter your OpenAI API key',
  maskedKeyDisplay: `${CONNECTION_DISPLAY_NAMES['codex-api']} key saved`,
  defaultTiers: CODEX_DEFAULT_TIERS,
  pricingModel: 'usage',
};
