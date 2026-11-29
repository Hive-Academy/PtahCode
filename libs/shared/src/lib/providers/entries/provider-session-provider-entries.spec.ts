import {
  ANTIGRAVITY_CLI_PROVIDER_ENTRY,
  KIMI_CLI_PROVIDER_ENTRY,
} from './provider-session-provider-entries';
import {
  getAnthropicProvider,
  getProviderSessionProfile,
  isBuiltInProviderId,
  isProviderSessionProviderId,
  isSubscriptionCoveredProvider,
  providerRuntimeFor,
} from '../provider-registry';

describe('ANTIGRAVITY_CLI_PROVIDER_ENTRY', () => {
  it('is a provider-session entry with no endpoint, proxy or key', () => {
    expect(ANTIGRAVITY_CLI_PROVIDER_ENTRY).toMatchObject({
      id: 'antigravity-cli',
      authType: 'oauth',
      baseUrl: '',
      requiresProxy: false,
      pricingModel: 'subscription',
      providerSession: 'antigravity',
    });
  });

  it('is registered as a built-in provider-session provider', () => {
    expect(getAnthropicProvider('antigravity-cli')).toBe(
      ANTIGRAVITY_CLI_PROVIDER_ENTRY,
    );
    expect(isBuiltInProviderId('antigravity-cli')).toBe(true);
    expect(getProviderSessionProfile('antigravity-cli')).toBe('antigravity');
    expect(isProviderSessionProviderId('antigravity-cli')).toBe(true);
    expect(providerRuntimeFor('antigravity-cli')).toBe('provider-session');
  });

  it('is subscription-covered', () => {
    expect(isSubscriptionCoveredProvider('antigravity-cli')).toBe(true);
  });
});

describe('KIMI_CLI_PROVIDER_ENTRY', () => {
  it('is a provider-session entry with no endpoint, proxy or key', () => {
    expect(KIMI_CLI_PROVIDER_ENTRY).toMatchObject({
      id: 'kimi-cli',
      authType: 'oauth',
      baseUrl: '',
      requiresProxy: false,
      pricingModel: 'subscription',
      providerSession: 'kimi',
    });
  });

  it('is registered as a built-in provider-session provider', () => {
    expect(getAnthropicProvider('kimi-cli')).toBe(KIMI_CLI_PROVIDER_ENTRY);
    expect(isBuiltInProviderId('kimi-cli')).toBe(true);
    expect(getProviderSessionProfile('kimi-cli')).toBe('kimi');
    expect(isProviderSessionProviderId('kimi-cli')).toBe(true);
    expect(providerRuntimeFor('kimi-cli')).toBe('provider-session');
  });

  it('is subscription-covered', () => {
    expect(isSubscriptionCoveredProvider('kimi-cli')).toBe(true);
  });

  it('is a distinct id from the retired kimi-code provider', () => {
    // The fail-closed guard in ProviderAuthResolver must keep refusing any
    // stale `anthropicProviderId: 'kimi-code'` setting. Reusing that id here
    // would silently resurrect it.
    expect(getAnthropicProvider('kimi-code')).toBeUndefined();
  });
});
