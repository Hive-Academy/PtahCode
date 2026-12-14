import { PROVIDER_ACCOUNT_PROVIDERS } from './provider-account.types';

describe('provider account vocabulary', () => {
  it('lists Claude and both Codex provider IDs in order', () => {
    expect(PROVIDER_ACCOUNT_PROVIDERS).toEqual(['claude', 'openai-codex', 'codex-api']);
  });
});
