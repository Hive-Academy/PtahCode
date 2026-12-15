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

  it.each(['codex-api', 'codex', 'codex-cli', 'openai-codex'])(
    'attributes %s to the same usage family as Codex rollout replay',
    (providerId) => {
      expect(canonicalUsageProviderId(providerId)).toBe('openai-codex');
    },
  );

  it('publishes the codex-api alias for the SQL readers', () => {
    expect(USAGE_PROVIDER_ALIASES['codex-api']).toBe('openai-codex');
  });
});
