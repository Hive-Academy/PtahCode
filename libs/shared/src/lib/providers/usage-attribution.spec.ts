import {
  USAGE_PROVIDER_ALIASES,
  canonicalUsageProviderId,
} from './usage-attribution';

describe('canonicalUsageProviderId', () => {
  it.each(['gemini-api', ' Gemini-API ', 'antigravity-cli', 'antigravity'])(
    'reports %j under the Antigravity usage family',
    (providerId) => {
      expect(canonicalUsageProviderId(providerId)).toBe('antigravity');
    },
  );

  it('keeps the family of a Gemini connection when the model is a Claude model', () => {
    expect(canonicalUsageProviderId('gemini-api', 'claude-opus-5-5')).toBe(
      'antigravity',
    );
  });

  it('publishes the gemini-api alias for the SQL readers', () => {
    expect(USAGE_PROVIDER_ALIASES['gemini-api']).toBe('antigravity');
  });

  it('keeps the Codex connections apart', () => {
    expect(canonicalUsageProviderId('codex-api')).toBe('codex-api');
    expect(canonicalUsageProviderId('codex-cli')).toBe('openai-codex');
  });
});
