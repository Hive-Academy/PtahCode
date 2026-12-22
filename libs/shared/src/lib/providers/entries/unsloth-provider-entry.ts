/**
 * Unsloth Studio, a local server that speaks the Anthropic Messages API and
 * always needs its own API key.
 *
 * `isLocal` stays unset on purpose. In the registry that flag means a local
 * server without a key, which would hide the key field and the key check.
 */

import type { AnthropicProvider } from '../provider-registry';

export const UNSLOTH_PROVIDER_ENTRY: AnthropicProvider = {
  id: 'unsloth',
  name: 'Unsloth',
  // IPv4 literal: `localhost` can resolve to `::1` first.
  baseUrl: 'http://127.0.0.1:8888',
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
  authType: 'apiKey',
  requiresProxy: false,
  keyPrefix: '',
  helpUrl: 'https://unsloth.ai/docs/new/studio',
  description: 'Run local models via Unsloth Studio',
  keyPlaceholder: 'Enter Unsloth API key...',
  maskedKeyDisplay: '••••••••••••',
  modelsEndpoint: 'http://127.0.0.1:8888/v1/models',
};
