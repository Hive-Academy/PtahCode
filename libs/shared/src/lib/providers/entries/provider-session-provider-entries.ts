import { CONNECTION_DISPLAY_NAMES } from '../connection-display-names';
/**
 * Provider-session provider entries
 *
 * Registry entries for providers that run as a native chat runtime through
 * `@ptah-extension/provider-session-contracts` (one entry per admitted
 * profile). Such an entry never serves the Claude SDK: it has no base URL, no
 * proxy and no API key; the CLI's own sign-in is the credential.
 */

import type { AnthropicProvider } from '../provider-registry';

/**
 * Google Antigravity (`agy`) as a main-chat provider, driven over ACP by the
 * `antigravity` provider-session profile. The renderer offers it only when the
 * host reports an `antigravity` row in `auth:getAuthStatus`
 * (`providerSessionStatus`).
 */
export const ANTIGRAVITY_CLI_PROVIDER_ENTRY: AnthropicProvider = {
  id: 'antigravity-cli',
  name: CONNECTION_DISPLAY_NAMES['antigravity-cli'],
  baseUrl: '',
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
  authType: 'oauth',
  requiresProxy: false,
  keyPrefix: '',
  helpUrl: 'https://antigravity.google',
  description: 'Gemini models via the Antigravity CLI sign-in',
  keyPlaceholder: 'Authenticated via Antigravity CLI',
  maskedKeyDisplay: `${CONNECTION_DISPLAY_NAMES['antigravity-cli']} (connected)`,
  pricingModel: 'subscription',
  providerSession: 'antigravity',
};

export const GEMINI_API_PROVIDER_ENTRY: AnthropicProvider = {
  id: 'gemini-api',
  name: CONNECTION_DISPLAY_NAMES['gemini-api'],
  baseUrl: '',
  // Legacy descriptor metadata only. The native runtime owns key injection.
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
  authType: 'apiKey',
  requiresProxy: false,
  keyPrefix: '',
  helpUrl: 'https://aistudio.google.com/apikey',
  description: 'Gemini models via Antigravity with a Gemini API key',
  keyPlaceholder: 'Enter your Gemini API key',
  maskedKeyDisplay: `${CONNECTION_DISPLAY_NAMES['gemini-api']} key saved`,
  pricingModel: 'usage',
  providerSession: 'antigravity',
};

/** GitHub Copilot CLI as a native ACP main-chat provider. */
export const COPILOT_CLI_PROVIDER_ENTRY: AnthropicProvider = {
  id: 'copilot-cli',
  name: 'GitHub Copilot',
  baseUrl: '',
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
  authType: 'oauth',
  requiresProxy: false,
  keyPrefix: '',
  helpUrl:
    'https://docs.github.com/en/copilot/how-tos/copilot-cli/install-copilot-cli',
  description: 'Models via the GitHub Copilot CLI sign-in',
  keyPlaceholder: 'Sign in via Copilot CLI',
  maskedKeyDisplay: 'Copilot CLI',
  pricingModel: 'subscription',
  providerSession: 'copilot',
};

/**
 * Kimi Code (`kimi`) as a main-chat provider, driven over ACP by the `kimi`
 * provider-session profile (TASK_2026_2350). The renderer offers it only when
 * the host reports a `kimi` row in `auth:getAuthStatus`
 * (`providerSessionStatus`). A distinct id from the retired `kimi-code`
 * Anthropic-compatible provider: that id stays unknown to the registry so the
 * fail-closed guard in `ProviderAuthResolver` keeps covering stale settings.
 */
export const KIMI_CLI_PROVIDER_ENTRY: AnthropicProvider = {
  id: 'kimi-cli',
  name: 'Kimi Code',
  baseUrl: '',
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
  authType: 'oauth',
  requiresProxy: false,
  keyPrefix: '',
  helpUrl: 'https://www.kimi.com/code',
  description: 'Kimi K-series models via the Kimi Code CLI sign-in',
  keyPlaceholder: 'Authenticated via Kimi Code CLI',
  maskedKeyDisplay: 'Kimi Code (connected)',
  pricingModel: 'subscription',
  providerSession: 'kimi',
};

/**
 * Pi, the chat loop built into Ptah. The renderer offers it only when the host
 * reports a `pi` row in `auth:getAuthStatus` (`providerSessionStatus`). The
 * host owns the key of the selected model source. `apiKey` keeps a missing
 * source fail-closed: `none` means an always-connected local provider.
 */
export const PI_PROVIDER_ENTRY: AnthropicProvider = {
  id: 'ptah-pi',
  name: 'Pi',
  baseUrl: '',
  // Legacy descriptor metadata only. The host sends the model requests.
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
  authType: 'apiKey',
  requiresProxy: false,
  keyPrefix: '',
  helpUrl: '',
  description: 'Built-in Pi chat using the selected model source',
  keyPlaceholder: '',
  maskedKeyDisplay: '',
  pricingModel: 'usage',
  providerSession: 'pi',
};
