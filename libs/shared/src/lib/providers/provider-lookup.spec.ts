/**
 * Provider registry — the lookup accessors.
 *
 * The sibling spec (`provider-registry.spec.ts`) covers the user-defined entry
 * merge layer. This one covers the read side that every surface goes through,
 * where the failure modes are quiet rather than loud:
 *
 *  - `getProviderBaseUrl` FALLS BACK rather than throwing, so a typo'd id
 *    silently sends traffic to the default provider's host. That fallback must
 *    be deliberate and pinned, not incidental.
 *  - `getProviderAuthEnvVar` defaults to `ANTHROPIC_AUTH_TOKEN`; a provider
 *    that needs a different variable and does not declare one gets its key
 *    exported under the wrong name and simply fails to authenticate.
 */
import {
  ANTHROPIC_PROVIDERS,
  DEFAULT_PROVIDER_ID,
  clearCustomProviderEntries,
  customEntryToAnthropicProvider,
  getAnthropicProvider,
  getProviderAuthEnvVar,
  getProviderBaseUrl,
  setCustomProviderEntries,
  CustomProviderEntrySchema,
  type AnthropicProvider,
} from './provider-registry';

/** The shipped registry, widened from its literal tuple type. */
const PROVIDERS: readonly AnthropicProvider[] = ANTHROPIC_PROVIDERS;

describe('getProviderBaseUrl', () => {
  afterEach(() => clearCustomProviderEntries());

  it('returns the declared base URL for a known provider', () => {
    const provider = PROVIDERS[0];
    expect(getProviderBaseUrl(provider.id)).toBe(provider.baseUrl);
  });

  it('falls back to the default provider for an unknown id', () => {
    const fallback = getAnthropicProvider(DEFAULT_PROVIDER_ID);
    expect(fallback).toBeDefined();
    expect(getProviderBaseUrl('no-such-provider')).toBe(fallback?.baseUrl);
  });

  it('resolves a user-defined provider rather than falling back', () => {
    setCustomProviderEntries([
      CustomProviderEntrySchema.parse({
        id: 'my-box',
        name: 'My Box',
        baseUrl: 'http://192.168.1.50:8000',
        lane: 'openai',
      }),
    ]);

    expect(getProviderBaseUrl('my-box')).toBe('http://192.168.1.50:8000');
  });

  it('keeps a custom provider that a user already saved as unsloth', () => {
    const { accepted, rejected } = setCustomProviderEntries([
      CustomProviderEntrySchema.parse({
        id: 'unsloth',
        name: 'My Unsloth',
        baseUrl: 'http://127.0.0.1:9999',
        lane: 'openai',
      }),
    ]);

    expect(rejected).toEqual([]);
    expect(accepted).toHaveLength(1);
    expect(getProviderBaseUrl('unsloth')).toBe('http://127.0.0.1:9999');
  });
});

describe('getProviderAuthEnvVar', () => {
  it('returns the declared variable for every shipped provider', () => {
    for (const provider of PROVIDERS) {
      expect(getProviderAuthEnvVar(provider.id)).toBe(provider.authEnvVar);
    }
  });

  it('defaults to ANTHROPIC_AUTH_TOKEN for an unknown id', () => {
    expect(getProviderAuthEnvVar('no-such-provider')).toBe(
      'ANTHROPIC_AUTH_TOKEN',
    );
  });
});

describe('customEntryToAnthropicProvider', () => {
  it('renders a key placeholder from the declared prefix', () => {
    const provider = customEntryToAnthropicProvider(
      CustomProviderEntrySchema.parse({
        id: 'prefixed',
        name: 'Prefixed',
        baseUrl: 'https://api.example.com/v1',
        lane: 'openai',
        keyPrefix: 'sk-ex-',
      }),
    );

    expect(provider.keyPlaceholder).toBe('sk-ex-…');
  });

  it('falls back to a generic placeholder when no prefix is declared', () => {
    const provider = customEntryToAnthropicProvider(
      CustomProviderEntrySchema.parse({
        id: 'unprefixed',
        name: 'Unprefixed',
        baseUrl: 'https://api.example.com/v1',
        lane: 'anthropic',
      }),
    );

    expect(provider.keyPlaceholder).toBe('API key');
  });
});
