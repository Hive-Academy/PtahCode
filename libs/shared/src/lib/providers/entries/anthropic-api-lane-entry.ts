import { CONNECTION_DISPLAY_NAMES } from '../connection-display-names';
import type { AnthropicProvider } from '../provider-registry';
import { CLAUDE_CLI_PROVIDER_ENTRY } from './claude-cli-provider-entry';

/** Direct Claude API lane. Deliberately excluded from main-agent provider lists. */
export const ANTHROPIC_API_LANE_ENTRY: AnthropicProvider = {
  id: 'anthropic-api',
  name: CONNECTION_DISPLAY_NAMES.anthropic,
  baseUrl: 'https://api.anthropic.com',
  authType: 'apiKey',
  authEnvVar: 'ANTHROPIC_API_KEY',
  requiresProxy: false,
  keyPrefix: '',
  helpUrl: 'https://console.anthropic.com/settings/keys',
  description: 'Direct Claude API key for a Ptah CLI lane',
  keyPlaceholder: 'Anthropic API key',
  maskedKeyDisplay: '••••••••••••',
  modelsEndpoint: 'https://api.anthropic.com/v1/models?limit=1000',
  modelsAuthScheme: 'anthropic',
  defaultTiers: CLAUDE_CLI_PROVIDER_ENTRY.defaultTiers,
  imageInputOnEveryModel: true,
};
