/**
 * `authViewOf` (#1715, B14a): the auth view must equal what the child runs
 * with, including the seed overlay and the withheld ambient names.
 */

// `compose-child-env` imports the tier key list from `sdk-model-service`, a
// tsyringe `@injectable`.
import 'reflect-metadata';
import { createResolvedProviderEnv } from '@ptah-extension/shared';
import { AmbientEnvSeed } from './ambient-env-seed';
import { authViewOf } from './auth-view';

const resolvedFor = (providerId: string, vars: Record<string, string> = {}) =>
  createResolvedProviderEnv({ providerId, scopeKind: 'chat-session', vars });

const seedFrom = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = 'linux',
) => {
  const seed = new AmbientEnvSeed(env, platform);
  seed.capture();
  return seed;
};

describe('authViewOf', () => {
  it('shows the user’s gateway beside a direct key (O-7)', () => {
    const view = authViewOf(
      seedFrom({ ANTHROPIC_BASE_URL: 'https://gateway.corp' }),
      resolvedFor('anthropic', { ANTHROPIC_API_KEY: 'sk-ant-stored' }),
      'linux',
    );
    expect(view).toEqual({
      ANTHROPIC_BASE_URL: 'https://gateway.corp',
      ANTHROPIC_API_KEY: 'sk-ant-stored',
    });
  });

  it('withholds the user’s ambient credential from a third-party route', () => {
    const view = authViewOf(
      seedFrom({ ANTHROPIC_API_KEY: 'sk-ant-users-real-key' }),
      resolvedFor('z-ai', {
        ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'zai-token',
      }),
      'linux',
    );
    expect(view).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(view.ANTHROPIC_BASE_URL).toBe('https://api.z.ai/api/anthropic');
    expect(view.ANTHROPIC_AUTH_TOKEN).toBe('zai-token');
  });

  it('keeps the ambient values when nothing is resolved', () => {
    const view = authViewOf(
      seedFrom({
        ANTHROPIC_API_KEY: 'sk-ant-users-real-key',
        ANTHROPIC_BASE_URL: 'https://gateway.corp',
      }),
      resolvedFor('anthropic'),
      'linux',
    );
    expect(view).toEqual({
      ANTHROPIC_API_KEY: 'sk-ant-users-real-key',
      ANTHROPIC_BASE_URL: 'https://gateway.corp',
    });
  });

  it('reports a mixed-case Windows name under its canonical spelling', () => {
    const view = authViewOf(
      seedFrom({ Anthropic_Base_Url: 'https://gateway.corp' }, 'win32'),
      resolvedFor('anthropic'),
      'win32',
    );
    expect(view).toEqual({ ANTHROPIC_BASE_URL: 'https://gateway.corp' });
  });

  it('carries only AuthEnv names, and is frozen', () => {
    const view = authViewOf(
      seedFrom({ OPENROUTER_API_KEY: 'or-key', PATH: '/bin' }),
      resolvedFor('anthropic', { ANTHROPIC_API_KEY: 'sk-ant-stored' }),
      'linux',
    );
    expect(view).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-stored' });
    expect(Object.isFrozen(view)).toBe(true);
  });
});
