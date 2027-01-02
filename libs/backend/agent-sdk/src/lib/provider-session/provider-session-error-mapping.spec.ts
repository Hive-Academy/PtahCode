import type { ProviderSessionSeed } from '@ptah-extension/shared';
import { toProviderSessionChatAdapterError } from './provider-session-error-mapping';

describe('toProviderSessionChatAdapterError', () => {
  const authRequired = Object.assign(new Error('Sign in first.'), {
    code: 'auth-required',
  });
  const mapped = (providerId: string) =>
    toProviderSessionChatAdapterError(authRequired, 'acquire', {
      providerId,
      profile: 'custom-acp',
      consumer: 'chat',
      workspacePath: '/workspace',
      workspaceId: '/workspace',
    } satisfies ProviderSessionSeed);

  it.each(['acp-my-agent', 'kimi-cli'])(
    'names the provider of a sign-in error: %s',
    (providerId) => {
      expect(mapped(providerId)).toMatchObject({
        code: 'auth-required',
        providerId,
        signInHint: 'Sign in first.',
      });
    },
  );

  it.each(['acp-', 'acp-Not Valid', 'unknown'])(
    'names no provider for %s',
    (providerId) => {
      expect(mapped(providerId).providerId).toBeUndefined();
    },
  );
});
