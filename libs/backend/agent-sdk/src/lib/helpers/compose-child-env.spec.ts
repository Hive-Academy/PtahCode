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

// The tier key list lives in `sdk-model-service`, a tsyringe `@injectable`.
import 'reflect-metadata';
import { createResolvedProviderEnv } from '@ptah-extension/shared';
import { AmbientEnvSeed } from './ambient-env-seed';
import {
  ambientRoutingNotice,
  composeChildEnv,
  composeNamedRouteChildEnv,
  describeAmbientRouting,
  resetReportedAmbientRoutesForTests,
  shouldReportAmbientRouting,
} from './compose-child-env';
import { hostEnvAllowlist } from './host-env-allowlist';

const resolvedFor = (providerId: string, vars: Record<string, string> = {}) =>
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

describe('composeChildEnv identity exclusion (review finding 1)', () => {
  it('does not send the user’s Anthropic key to a resolved third-party host', () => {
    // A Z.ai-style route sets BASE_URL + AUTH_TOKEN. Before this rule, the
    // user's own ANTHROPIC_API_KEY rode along in step 2 and was transmitted
    // to api.z.ai — the credential-disclosure class of research §3.3.
    const userShell = {
      ANTHROPIC_API_KEY: 'sk-ant-users-real-key',
      PATH: '/bin',
    };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('z-ai', {
        ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'zai-token',
      }),
      'linux',
    );
    expect(child).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(child['ANTHROPIC_BASE_URL']).toBe('https://api.z.ai/api/anthropic');
    expect(child['PATH']).toBe('/bin');
  });

  it('withholds the user’s credentials from a base-URL-only route', () => {
    // A resolution may declare a route and no credential of its own. The
    // user's real Anthropic credential must still not be sent to that
    // endpoint — ollama.com here — so a declared route withholds both
    // credential spellings as well as the route.
    const userShell = {
      ANTHROPIC_API_KEY: 'sk-ant-users-real-key',
      ANTHROPIC_AUTH_TOKEN: 'users-bearer',
    };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('ollama-cloud', {
        ANTHROPIC_BASE_URL: 'https://ollama.com',
      }),
      'linux',
    );
    expect(child).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(child).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
  });

  it('withholds the other credential spelling, not just the declared one', () => {
    // Mutually exclusive: a stored API key must not be paired with the
    // user's bearer token, or the SDK's own precedence picks the backend.
    const userShell = { ANTHROPIC_AUTH_TOKEN: 'users-bearer' };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('anthropic', { ANTHROPIC_API_KEY: 'sk-ant-stored' }),
      'linux',
    );
    expect(Object.keys(child)).toEqual(['ANTHROPIC_API_KEY']);
  });

  it('keeps the user’s gateway for a direct key (O-7, CodeRabbit #1721)', () => {
    // A direct Anthropic resolution declares a CREDENTIAL and no route, so
    // the user's own ANTHROPIC_BASE_URL still routes it — their corporate
    // gateway dialled with the key Ptah holds. `buildSafeEnv` behaves the
    // same way today by letting the host value through when `authEnv` sets
    // none. An earlier draft withheld the whole identity group whenever any
    // member was declared, which silently removed that capability.
    const userShell = { ANTHROPIC_BASE_URL: 'https://gateway.corp' };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('anthropic', { ANTHROPIC_API_KEY: 'sk-ant-stored' }),
      'linux',
    );
    expect(child).toEqual({
      ANTHROPIC_BASE_URL: 'https://gateway.corp',
      ANTHROPIC_API_KEY: 'sk-ant-stored',
    });
  });

  it('drops the user’s gateway as soon as a route is resolved', () => {
    // The other side of the same rule: once Ptah names a host, the user's
    // gateway is not a second opinion to be merged in.
    const userShell = { ANTHROPIC_BASE_URL: 'https://gateway.corp' };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('z-ai', {
        ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'zai',
      }),
      'linux',
    );
    expect(child['ANTHROPIC_BASE_URL']).toBe('https://api.z.ai/api/anthropic');
  });

  it('still restores the identity group when nothing was resolved (O-7)', () => {
    // Claude OAuth / the Claude CLI resolve to an EMPTY env, so Ptah has
    // declared no route and there is nothing to conflict with. This is the
    // case the user chose to keep.
    const userShell = {
      ANTHROPIC_BASE_URL: 'https://gateway.corp',
      ANTHROPIC_AUTH_TOKEN: 'users-bearer',
    };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('claude-cli'),
      'linux',
    );
    expect(child).toEqual(userShell);
  });

  it('keeps third-party keys flowing even when a route is declared (O-5)', () => {
    // The withheld set is the Anthropic identity group and the tier keys.
    // A user's OPENAI_API_KEY is neither, so it survives: opencode and pi
    // keep working, which is the removal the user refused.
    const userShell = { OPENAI_API_KEY: 'sk-user', GROQ_API_KEY: 'gsk-user' };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('z-ai', { ANTHROPIC_AUTH_TOKEN: 'zai' }),
      'linux',
    );
    expect(child['OPENAI_API_KEY']).toBe('sk-user');
    expect(child['GROQ_API_KEY']).toBe('gsk-user');
  });

  it('does not let an ambient tier mapping override a resolved provider', () => {
    // TASK_2026_180 R7: an ambient ANTHROPIC_DEFAULT_HAIKU_MODEL describes a
    // DIFFERENT provider's catalogue. The legacy buildLaneEnv blanked all
    // tier keys unconditionally, so withholding them is parity.
    const userShell = {
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-from-user-shell',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-from-user-shell',
    };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('openrouter', {
        ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'some/model',
      }),
      'linux',
    );
    expect(child).not.toHaveProperty('ANTHROPIC_DEFAULT_HAIKU_MODEL');
    expect(child).not.toHaveProperty('ANTHROPIC_DEFAULT_OPUS_MODEL');
    expect(child['ANTHROPIC_DEFAULT_SONNET_MODEL']).toBe('some/model');
  });

  it('withholds the identity group case-insensitively on Windows', () => {
    const userShell = { anthropic_api_key: 'sk-ant-users-real-key' };
    const seed = new AmbientEnvSeed(userShell, 'win32');
    seed.capture();
    const child = composeChildEnv(
      userShell,
      seed,
      resolvedFor('z-ai', { ANTHROPIC_AUTH_TOKEN: 'zai' }),
      'win32',
    );
    expect(
      Object.keys(child).filter((k) => k.toUpperCase() === 'ANTHROPIC_API_KEY'),
    ).toEqual([]);
  });

  it('withholds every tier name when the resolution declares only one (D-057)', () => {
    // A provider that declares ANY tier mapping owns the whole mapping: a
    // partial declaration cannot be completed from another provider's
    // exports (TASK_2026_180 R7).
    const userShell = { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-user' };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('openrouter', {
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'openrouter/model',
      }),
      'linux',
    );
    expect(child).not.toHaveProperty('ANTHROPIC_DEFAULT_HAIKU_MODEL');
    expect(child['ANTHROPIC_DEFAULT_SONNET_MODEL']).toBe('openrouter/model');
  });

  it('keeps the user’s own tier exports for a direct-Anthropic resolution (D-055 part 1, D-057)', () => {
    // Direct Anthropic declares a credential and deliberately NO tier
    // values (buildTierEnvDefaults returns {} so the CLI is not pinned to
    // Ptah's hardcoded defaults). A resolution that expresses no opinion on
    // tiers must not withhold the user's own exports.
    const userShell = {
      ANTHROPIC_API_KEY: 'sk-ant-user',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-user',
    };
    const child = composeChildEnv(
      userShell,
      seedFrom(userShell),
      resolvedFor('anthropic', { ANTHROPIC_API_KEY: 'sk-ant-resolved' }),
      'linux',
    );
    expect(child['ANTHROPIC_DEFAULT_HAIKU_MODEL']).toBe('claude-haiku-user');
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

  it('collapses two casings of one name inside the resolved vars', () => {
    // `resolved.vars` is a plain object, not `process.env`, so it can carry
    // both casings. Writing both would leave the child's own resolution
    // order to decide which wins.
    const child = composeChildEnv(
      { PATH: 'C:\\bin' },
      new AmbientEnvSeed({}, 'win32'),
      createResolvedProviderEnv({
        providerId: 'p',
        scopeKind: 'lane',
        vars: {
          anthropic_base_url: 'http://first',
          ANTHROPIC_BASE_URL: 'http://second',
        },
      }),
      'win32',
    );
    const routingKeys = Object.keys(child).filter(
      (k) => k.toUpperCase() === 'ANTHROPIC_BASE_URL',
    );
    expect(routingKeys).toHaveLength(1);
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

// B15 / D-016: the user's own gateway is reported, never removed.
describe('ambientRoutingNotice', () => {
  const gateway = 'https://u:sk-B15-SENTINEL-0123456789@gateway.corp:8443/v1';

  it('fires for a seed-sourced base URL, host only, and does not remove it', () => {
    const userShell = { ANTHROPIC_BASE_URL: gateway };
    const seed = seedFrom(userShell);
    const resolved = resolvedFor('anthropic', {
      ANTHROPIC_API_KEY: 'sk-ptah-resolved-key',
    });

    const notice = ambientRoutingNotice(seed, resolved, 'linux');
    const child = composeChildEnv(userShell, seed, resolved, 'linux');

    expect(notice).toEqual({
      variable: 'ANTHROPIC_BASE_URL',
      host: 'gateway.corp',
      source: 'user-shell',
    });
    if (!notice) throw new Error('expected routing notice');
    resetReportedAmbientRoutesForTests();
    expect(shouldReportAmbientRouting(notice, 'chat')).toBe(true);
    expect(shouldReportAmbientRouting(notice, 'chat')).toBe(false);
    expect(shouldReportAmbientRouting(notice, 'codex lane base')).toBe(true);
    expect(
      shouldReportAmbientRouting({ ...notice, host: 'other.example' }, 'chat'),
    ).toBe(true);
    const line = describeAmbientRouting(notice, 'chat');
    expect(line).toContain('ANTHROPIC_BASE_URL');
    expect(line).toContain("user's shell");
    expect(line).not.toContain('gateway.corp');
    expect(line).not.toContain('SENTINEL');
    expect(line).not.toContain('8443');
    // Non-removing: the child still carries the full value.
    expect(child['ANTHROPIC_BASE_URL']).toBe(gateway);
  });

  it('stays silent when the resolution declares its own route', () => {
    const seed = seedFrom({ ANTHROPIC_BASE_URL: gateway });
    const resolved = resolvedFor('openrouter', {
      ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
    });
    expect(ambientRoutingNotice(seed, resolved, 'linux')).toBeNull();
  });

  it('stays silent when the user exported no base URL', () => {
    const seed = seedFrom({ ANTHROPIC_API_KEY: 'sk-user-own' });
    expect(
      ambientRoutingNotice(seed, resolvedFor('anthropic'), 'linux'),
    ).toBeNull();
  });
});
