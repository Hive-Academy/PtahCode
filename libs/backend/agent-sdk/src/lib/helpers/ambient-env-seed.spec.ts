/**
 * The captured ambient provider environment (#1715, batch B2 companion).
 *
 * The invalidation tests here are **parity tests**: they restate the
 * behaviour #1719 merged into `AuthManager.forgetAmbientCredential`, so the
 * later relocation of the capture cannot quietly drop it. Their counterparts
 * live in `auth-manager.spec.ts:907-1010`.
 */

import {
  AmbientEnvSeed,
  resetSharedAmbientEnvSeedForTests,
  sharedAmbientEnvSeed,
} from './ambient-env-seed';

const seedOf = (hostEnv: NodeJS.ProcessEnv) =>
  new AmbientEnvSeed(hostEnv, 'linux');

describe('AmbientEnvSeed capture', () => {
  it('captures only provider names, not the whole environment', () => {
    const seed = seedOf({
      ANTHROPIC_BASE_URL: 'https://gateway.corp',
      OPENAI_API_KEY: 'sk-user',
      PATH: '/bin',
      GH_TOKEN: 'gh',
    });
    expect(seed.values()).toEqual({
      ANTHROPIC_BASE_URL: 'https://gateway.corp',
      OPENAI_API_KEY: 'sk-user',
    });
  });

  it('spans the whole strip set, not just the three Anthropic names (D-017)', () => {
    // A 3-name seed paired with a registry-derived strip set would delete
    // every third-party ambient key — the capability refused at Gate 2 (O-5).
    const seed = seedOf({
      GROQ_API_KEY: 'gsk',
      MISTRAL_API_KEY: 'ms',
      DEEPSEEK_API_KEY: 'ds',
      XAI_API_KEY: 'xai',
      GEMINI_API_KEY: 'gem',
      GOOGLE_GENERATIVE_AI_API_KEY: 'goog',
      OPENROUTER_API_KEY: 'or',
      Z_AI_API_KEY: 'z',
    });
    expect(Object.keys(seed.values()).sort()).toEqual([
      'DEEPSEEK_API_KEY',
      'GEMINI_API_KEY',
      'GOOGLE_GENERATIVE_AI_API_KEY',
      'GROQ_API_KEY',
      'MISTRAL_API_KEY',
      'OPENROUTER_API_KEY',
      'XAI_API_KEY',
      'Z_AI_API_KEY',
    ]);
  });

  it('captures once, so a later write cannot enter the seed', () => {
    // This is the provenance guarantee: whatever Ptah writes after the
    // capture is invisible here, which is what makes the seed a record of
    // the USER's environment rather than of the current one.
    const hostEnv: NodeJS.ProcessEnv = { ANTHROPIC_BASE_URL: 'https://user' };
    const seed = new AmbientEnvSeed(hostEnv, 'linux');
    seed.capture();
    hostEnv['ANTHROPIC_BASE_URL'] = 'https://ptah-wrote-this';
    hostEnv['ANTHROPIC_AUTH_TOKEN'] = 'ptah-placeholder';
    expect(seed.values()).toEqual({ ANTHROPIC_BASE_URL: 'https://user' });
  });

  it('is idempotent across repeated capture calls', () => {
    const hostEnv: NodeJS.ProcessEnv = { OPENAI_API_KEY: 'first' };
    const seed = new AmbientEnvSeed(hostEnv, 'linux');
    seed.capture();
    hostEnv['OPENAI_API_KEY'] = 'second';
    seed.capture();
    expect(seed.values()).toEqual({ OPENAI_API_KEY: 'first' });
  });

  it('hands out a copy, so a consumer cannot corrupt the capture', () => {
    const seed = seedOf({ ANTHROPIC_API_KEY: 'k' });
    const first = seed.values();
    first['ANTHROPIC_API_KEY'] = 'mutated';
    delete first['ANTHROPIC_API_KEY'];
    expect(seed.values()).toEqual({ ANTHROPIC_API_KEY: 'k' });
  });

  it('skips an unset variable rather than capturing undefined', () => {
    const seed = seedOf({ ANTHROPIC_API_KEY: undefined, OPENAI_API_KEY: 'k' });
    expect(seed.values()).toEqual({ OPENAI_API_KEY: 'k' });
  });

  it('ignores a config-location variable', () => {
    const seed = seedOf({ CLAUDE_CONFIG_DIR: '/alt', CODEX_HOME: '/codex' });
    expect(seed.values()).toEqual({});
  });
});

describe('AmbientEnvSeed.forgetAmbientCredential (parity with #1719)', () => {
  it('stops handing out a forgotten credential', () => {
    const seed = seedOf({ ANTHROPIC_API_KEY: 'K', OPENAI_API_KEY: 'other' });
    seed.forgetAmbientCredential(['ANTHROPIC_API_KEY']);
    expect(seed.values()).toEqual({ OPENAI_API_KEY: 'other' });
  });

  it('blocks a credential captured only after the removal', () => {
    // The ordering #1719 had to handle: a removal can run before anything
    // captured. Forgetting must survive the capture that follows it.
    const seed = seedOf({ ANTHROPIC_API_KEY: 'K' });
    seed.forgetAmbientCredential(['ANTHROPIC_API_KEY']);
    seed.capture();
    expect(seed.values()).toEqual({});
  });

  it('refuses to forget the routing variable', () => {
    // ANTHROPIC_BASE_URL is routing, not a credential: an ordinary refresh
    // or provider switch must keep the whole snapshot. #1719 enforced this
    // with a narrow parameter type; the widened key space needs the guard.
    const seed = seedOf({ ANTHROPIC_BASE_URL: 'https://gateway.corp' });
    seed.forgetAmbientCredential(['ANTHROPIC_BASE_URL']);
    expect(seed.values()).toEqual({
      ANTHROPIC_BASE_URL: 'https://gateway.corp',
    });
    expect(seed.isForgotten('ANTHROPIC_BASE_URL')).toBe(false);
  });

  it('leaves the host environment untouched', () => {
    // Touches the capture only. Providers share ANTHROPIC_AUTH_TOKEN, so
    // deleting live would strip a DIFFERENT provider's active credential.
    const hostEnv: NodeJS.ProcessEnv = { ANTHROPIC_AUTH_TOKEN: 'shared' };
    const seed = new AmbientEnvSeed(hostEnv, 'linux');
    seed.forgetAmbientCredential(['ANTHROPIC_AUTH_TOKEN']);
    expect(hostEnv['ANTHROPIC_AUTH_TOKEN']).toBe('shared');
  });

  it('forgets several names at once and reports each', () => {
    const seed = seedOf({ ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'b' });
    seed.forgetAmbientCredential(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']);
    expect(seed.values()).toEqual({});
    expect(seed.isForgotten('ANTHROPIC_API_KEY')).toBe(true);
    expect(seed.isForgotten('OPENAI_API_KEY')).toBe(true);
  });

  it('matches a forgotten name case-insensitively on Windows', () => {
    const seed = new AmbientEnvSeed({ ANTHROPIC_API_KEY: 'K' }, 'win32');
    seed.forgetAmbientCredential(['anthropic_api_key']);
    expect(seed.values()).toEqual({});
  });

  it('is a no-op for a name that was never captured', () => {
    const seed = seedOf({ OPENAI_API_KEY: 'k' });
    seed.forgetAmbientCredential(['GROQ_API_KEY']);
    expect(seed.values()).toEqual({ OPENAI_API_KEY: 'k' });
  });
});

describe('sharedAmbientEnvSeed (review finding: second registration)', () => {
  beforeEach(() => resetSharedAmbientEnvSeedForTests());
  afterEach(() => resetSharedAmbientEnvSeedForTests());

  it('returns one instance for the whole process', () => {
    // `registerAuthProvidersServices` runs once per container, and
    // `cli-engine/container.ts` builds a container per run. A per-container
    // seed would re-capture from an environment Ptah had already written to.
    expect(sharedAmbientEnvSeed()).toBe(sharedAmbientEnvSeed());
  });

  it('captures on the first call, so a later write cannot enter it', () => {
    const name = 'OPENAI_API_KEY';
    const previous = process.env[name];
    process.env[name] = 'users-own-value';
    try {
      const first = sharedAmbientEnvSeed();
      expect(first.values()[name]).toBe('users-own-value');
      // Simulate a provider configuration writing after the capture, then a
      // second container registering. The seed must not pick the write up.
      process.env[name] = 'ptah-wrote-this';
      expect(sharedAmbientEnvSeed().values()[name]).toBe('users-own-value');
    } finally {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    }
  });

  it('carries a forget across callers, since they share the instance', () => {
    sharedAmbientEnvSeed().forgetAmbientCredential(['ANTHROPIC_API_KEY']);
    expect(sharedAmbientEnvSeed().isForgotten('ANTHROPIC_API_KEY')).toBe(true);
  });
});
