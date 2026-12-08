/**
 * The three-step composition (#1715, batch B4).
 *
 * Every test here maps to a Gate 2 decision:
 * - **precedence** (resolved > seed > nothing) is D-016;
 * - **the user's gateway survives** is removal #6 / O-7, refused;
 * - **the user's third-party keys survive** is removal #5 / O-5, refused;
 * - **a Ptah-written value does not survive** is the core fix of #1715;
 * - **mixed-case override** is reviewer input R2.
 */

import { createResolvedProviderEnv } from '@ptah-extension/shared';
import { AmbientEnvSeed } from './ambient-env-seed';
import { composeChildEnv, composeNamedRouteChildEnv } from './compose-child-env';
import { hostEnvAllowlist } from './host-env-allowlist';

const resolvedFor = (
  providerId: string,
  vars: Record<string, string> = {},
) =>
  createResolvedProviderEnv({ providerId, scopeKind: 'lane', vars });

const seedFrom = (env: NodeJS.ProcessEnv) => {
  const seed = new AmbientEnvSeed(env, 'linux');
  seed.capture();
  return seed;
};

describe('composeChildEnv precedence', () => {
  it('lets a resolved value beat the user\u2019s ambient one', () => {
    const userShell = { ANTHROPIC_BASE_URL: 'https://gateway.corp' };
    const seed = seedFrom(userShell);
    const child = composeChildEnv(
      userShell,
      seed,
      resolvedFor('openrouter', {
        ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
      }),
      'linux',
    );
    expect(child['ANTHROPIC_BASE_URL']).toBe('https://openrouter.ai/api');
  });

  it('falls back to the user\u2019s ambient value when nothing is resolved', () => {
    const userShell = { ANTHROPIC_BASE_URL: 'https://gateway.corp' };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('anthropic'),
      'linux',
    );
    // O-7, refused removal #6: the user's own gateway keeps working.
    expect(child['ANTHROPIC_BASE_URL']).toBe('https://gateway.corp');
  });

  it('yields nothing when neither the seed nor the resolution has it', () => {
    const child = composeChildEnv(
      { PATH: '/bin' },
      seedFrom({ PATH: '/bin' }),
      resolvedFor('anthropic'),
      'linux',
    );
    expect(child).not.toHaveProperty('ANTHROPIC_BASE_URL');
  });
});

describe('composeChildEnv provenance', () => {
  it('drops a provider value Ptah wrote after the capture', () => {
    // THE core fix of #1715. The seed was taken from the user's shell; the
    // live host env has since been written by a provider configuration. The
    // stale Ptah value must not reach the child.
    const userShell: NodeJS.ProcessEnv = { PATH: '/bin' };
    const seed = seedFrom(userShell);
    const liveHostEnv = {
      PATH: '/bin',
      // written by ApiKeyStrategy.configureProxyProvider for a DIFFERENT
      // provider earlier in this app run
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:41000',
      ANTHROPIC_AUTH_TOKEN: 'ptah-proxy-placeholder',
    };
    const child = composeChildEnv(
      liveHostEnv,
      seed,
      resolvedFor('anthropic'),
      'linux',
    );
    expect(child).not.toHaveProperty('ANTHROPIC_BASE_URL');
    expect(child).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
    expect(child['PATH']).toBe('/bin');
  });

  it('keeps the user\u2019s value while dropping Ptah\u2019s, for the same name', () => {
    // The provenance distinction in one assertion: same variable name, two
    // origins, only the user's survives.
    const userShell: NodeJS.ProcessEnv = {
      ANTHROPIC_BASE_URL: 'https://gateway.corp',
    };
    const seed = seedFrom(userShell);
    const liveHostEnv = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:41000' };
    const child = composeChildEnv(
      liveHostEnv,
      seed,
      resolvedFor('anthropic'),
      'linux',
    );
    expect(child['ANTHROPIC_BASE_URL']).toBe('https://gateway.corp');
  });

  it('keeps the user\u2019s third-party keys flowing (O-5, refused removal #5)', () => {
    const userShell = {
      OPENAI_API_KEY: 'sk-user-openai',
      GROQ_API_KEY: 'gsk-user',
      PATH: '/bin',
    };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('anthropic'),
      'linux',
    );
    expect(child['OPENAI_API_KEY']).toBe('sk-user-openai');
    expect(child['GROQ_API_KEY']).toBe('gsk-user');
  });

  it('honours a credential removal through the seed', () => {
    const userShell = { ANTHROPIC_API_KEY: 'K', PATH: '/bin' };
    const seed = seedFrom(userShell);
    seed.forgetAmbientCredential(['ANTHROPIC_API_KEY']);
    const child = composeChildEnv(
      userShell,
      seed,
      resolvedFor('anthropic'),
      'linux',
    );
    expect(child).not.toHaveProperty('ANTHROPIC_API_KEY');
  });
});

describe('composeChildEnv non-provider environment', () => {
  it('passes the user\u2019s own non-provider variables straight through', () => {
    const userShell = {
      GH_TOKEN: 'gh',
      SSH_AUTH_SOCK: '/tmp/ssh',
      CLAUDE_CONFIG_DIR: '/home/u/.claude-alt',
      CLAUDE_CODE_USE_BEDROCK: '1',
      ANTHROPIC_VERTEX_PROJECT_ID: 'proj',
      MAX_THINKING_TOKENS: '2048',
      PATH: '/bin',
    };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('anthropic'),
      'linux',
    );
    expect(child).toEqual(userShell);
  });

  it('does not mutate the host env it was given', () => {
    const hostEnv = { ANTHROPIC_API_KEY: 'k', PATH: '/bin' };
    composeChildEnv(hostEnv, seedFrom({}), resolvedFor('p'), 'linux');
    expect(hostEnv).toEqual({ ANTHROPIC_API_KEY: 'k', PATH: '/bin' });
  });
});

describe('composeChildEnv on Windows', () => {
  it('replaces a mixed-case stale variant rather than sitting beside it (R2)', () => {
    const child = composeChildEnv(
      { anthropic_base_url: 'http://stale', PATH: 'C:\\bin' },
      new AmbientEnvSeed({}, 'win32'),
      resolvedFor('openrouter', {
        ANTHROPIC_BASE_URL: 'https://real.example',
      }),
      'win32',
    );
    // Asserted on keys, not by value lookup: a value lookup passes even when
    // BOTH keys are present, which is the bug.
    const routingKeys = Object.keys(child).filter(
      (k) => k.toUpperCase() === 'ANTHROPIC_BASE_URL',
    );
    expect(routingKeys).toEqual(['ANTHROPIC_BASE_URL']);
    expect(child['ANTHROPIC_BASE_URL']).toBe('https://real.example');
  });

  it('replaces a mixed-case variant from the seed too', () => {
    const userShell = { ANTHROPIC_BASE_URL: 'https://gateway.corp' };
    const seed = new AmbientEnvSeed(userShell, 'win32');
    seed.capture();
    const child = composeChildEnv(
      { Anthropic_Base_Url: 'http://stale' },
      seed,
      resolvedFor('anthropic'),
      'win32',
    );
    const routingKeys = Object.keys(child).filter(
      (k) => k.toUpperCase() === 'ANTHROPIC_BASE_URL',
    );
    expect(routingKeys).toEqual(['ANTHROPIC_BASE_URL']);
    expect(child['ANTHROPIC_BASE_URL']).toBe('https://gateway.corp');
  });
});

describe('composeNamedRouteChildEnv', () => {
  it('carries nothing ambient, only the allowlist base and the resolution', () => {
    const base = hostEnvAllowlist(
      { PATH: '/bin', GH_TOKEN: 'gh', ANTHROPIC_API_KEY: 'sk-user' },
      'linux',
    );
    const child = composeNamedRouteChildEnv(
      base,
      resolvedFor('anthropic', { ANTHROPIC_API_KEY: 'sk-resolved' }),
      'linux',
    );
    expect(child).toEqual({ PATH: '/bin', ANTHROPIC_API_KEY: 'sk-resolved' });
    // A named route must not carry the user's own credentials or tokens.
    expect(child).not.toHaveProperty('GH_TOKEN');
  });

  it('does not mutate the base it was given', () => {
    const base = { PATH: '/bin' };
    composeNamedRouteChildEnv(base, resolvedFor('p', { A: '1' }), 'linux');
    expect(base).toEqual({ PATH: '/bin' });
  });
});
