import {
  CODEX_API_PROVIDER_ENTRY,
  CODEX_DEFAULT_TIERS,
  CODEX_PROVIDER_ENTRY,
} from './codex-provider-entry';
import { isSubscriptionCoveredProvider } from '../provider-registry';

describe('CODEX_PROVIDER_ENTRY', () => {
  it('shares its default tier mappings with the provider registry', () => {
    expect(CODEX_PROVIDER_ENTRY.defaultTiers).toBe(CODEX_DEFAULT_TIERS);
    expect(Object.keys(CODEX_DEFAULT_TIERS).sort()).toEqual([
      'haiku',
      'opus',
      'sonnet',
    ]);
    const models = Object.values(CODEX_DEFAULT_TIERS);
    expect(models.every((model) => model.trim().length > 0)).toBe(true);
    expect(new Set(models).size).toBe(models.length);
  });

  it('keeps ChatGPT sign-in and API billing separate on App Server', () => {
    expect(CODEX_PROVIDER_ENTRY).toMatchObject({
      id: 'openai-codex',
      authType: 'oauth',
      baseUrl: '',
      requiresProxy: true, // D-68: C1c changes it with the strategy route
      pricingModel: 'subscription',
    });
    expect(CODEX_API_PROVIDER_ENTRY).toMatchObject({
      id: 'codex-api',
      name: 'Codex (API)',
      authType: 'apiKey',
      baseUrl: '',
      requiresProxy: false,
      pricingModel: 'usage',
    });
    expect(CODEX_API_PROVIDER_ENTRY.defaultTiers).toBe(CODEX_DEFAULT_TIERS);
    expect(isSubscriptionCoveredProvider('codex-api')).toBe(false);
    expect(isSubscriptionCoveredProvider('openai-codex')).toBe(true);
  });
});
