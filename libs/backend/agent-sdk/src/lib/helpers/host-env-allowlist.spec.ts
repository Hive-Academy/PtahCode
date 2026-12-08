/**
 * The two env models (#1715, batch B2).
 *
 * The tests that matter most here are the two that encode a Gate 2 decision:
 * - **must-flow** — the user's own non-provider environment survives the
 *   strip, including the variables BD-1 showed an allowlist would have eaten;
 * - **disjointness** — the allowlist and the strip set can never contradict.
 */

// `buildSafeEnv` reaches `sdk-model-service`, which is a tsyringe
// `@injectable`, so the polyfill is required as in every other spec here.
import 'reflect-metadata';
import {
  AUTH_ENV_KEYS,
  PROVIDER_CONFIG_LOCATION_ENV_VARS,
} from '@ptah-extension/shared';
import { CLAUDE_CERTIFIED_ENV_KEYS } from './claude-certified-launch';
import {
  BUILD_SAFE_ENV_PLATFORM_NAMES,
  hostEnvAllowlist,
  hostEnvAllowlistNames,
  providerEnvStripSet,
  stripProviderEnv,
} from './host-env-allowlist';
import { buildSafeEnv } from './build-safe-env';

/** Every provider name a host could plausibly have exported. */
const ALL_PROVIDER_NAMES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'Z_AI_API_KEY',
  'GROQ_API_KEY',
  'MISTRAL_API_KEY',
  'DEEPSEEK_API_KEY',
  'XAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  ...AUTH_ENV_KEYS,
] as const;

describe('hostEnvAllowlist', () => {
  it('derives its names mechanically from the two existing sources', () => {
    // B2 criterion 3. A hand-copied union is the drift this module exists to
    // prevent, so the test reads both sources rather than a literal.
    const expected = new Set<string>([
      ...BUILD_SAFE_ENV_PLATFORM_NAMES.map((n) => n.toUpperCase()),
      ...CLAUDE_CERTIFIED_ENV_KEYS.map((n) => n.toUpperCase()),
    ]);
    expect(hostEnvAllowlistNames('win32')).toEqual(expected);
  });

  it('admits no provider auth, identity or tier name', () => {
    // B2 criterion 2.
    const hostEnv: NodeJS.ProcessEnv = { PATH: '/bin' };
    for (const name of ALL_PROVIDER_NAMES) hostEnv[name] = 'secret';
    const out = hostEnvAllowlist(hostEnv, 'linux');
    for (const name of ALL_PROVIDER_NAMES) {
      expect(out).not.toHaveProperty(name);
    }
    expect(out).toEqual({ PATH: '/bin' });
  });

  it('admits no provider config-location name', () => {
    // Three categories, not two (R-K / SR-2): a config-location variable is
    // neither a credential nor identity, and must be added back explicitly
    // by the consumer that needs it.
    const hostEnv: NodeJS.ProcessEnv = {};
    for (const name of PROVIDER_CONFIG_LOCATION_ENV_VARS) {
      hostEnv[name] = '/somewhere';
    }
    expect(hostEnvAllowlist(hostEnv, 'linux')).toEqual({});
  });

  it('preserves the host spelling of a matched name', () => {
    // The certified list says SYSTEMROOT; Windows spells it SystemRoot. A
    // child reading `SystemRoot` must find `SystemRoot`.
    const out = hostEnvAllowlist(
      { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows' },
      'win32',
    );
    expect(Object.keys(out).sort()).toEqual(['SystemRoot', 'windir']);
  });

  it('is case-sensitive off Windows', () => {
    expect(hostEnvAllowlist({ path: '/bin' }, 'linux')).toEqual({});
    expect(hostEnvAllowlist({ PATH: '/bin' }, 'linux')).toEqual({
      PATH: '/bin',
    });
  });

  it('omits an unset name rather than emitting undefined', () => {
    const out = hostEnvAllowlist({ PATH: '/bin', HOME: undefined }, 'linux');
    expect(Object.keys(out)).toEqual(['PATH']);
  });
});

describe('providerEnvStripSet', () => {
  it('contains every provider credential, routing and tier name', () => {
    const strip = providerEnvStripSet('linux');
    for (const name of ALL_PROVIDER_NAMES) {
      expect(strip.has(name)).toBe(true);
    }
  });

  it('contains all 15 AuthEnv keys', () => {
    const strip = providerEnvStripSet('linux');
    for (const key of AUTH_ENV_KEYS) expect(strip.has(key)).toBe(true);
  });

  it('never contains a config-location name', () => {
    const strip = providerEnvStripSet('linux');
    for (const name of PROVIDER_CONFIG_LOCATION_ENV_VARS) {
      expect(strip.has(name)).toBe(false);
    }
  });

  it('is disjoint from the allowlist', () => {
    // B2 criterion 4 — the invariant that keeps the two models from drifting
    // into contradiction. Checked on both platforms because both sets fold.
    for (const platform of ['win32', 'linux'] as const) {
      const allow = hostEnvAllowlistNames(platform);
      const strip = providerEnvStripSet(platform);
      const overlap = [...strip].filter((name) => allow.has(name));
      expect(overlap).toEqual([]);
    }
  });
});

describe('stripProviderEnv', () => {
  /** R1's must-flow list: the user's environment that has to survive. */
  const MUST_FLOW: Record<string, string> = {
    GH_TOKEN: 'gh',
    GITHUB_TOKEN: 'ghp',
    SSH_AUTH_SOCK: '/tmp/ssh',
    AWS_PROFILE: 'default',
    GIT_SSH_COMMAND: 'ssh -i key',
    NPM_TOKEN: 'npm',
    CLAUDE_CONFIG_DIR: '/home/u/.claude-alt',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_USE_VERTEX: '1',
    ANTHROPIC_VERTEX_PROJECT_ID: 'proj',
    CLOUD_ML_REGION: 'us-east5',
    ENABLE_TOOL_SEARCH: '1',
    MAX_THINKING_TOKENS: '2048',
    CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: '30000',
    USERNAME: 'u',
    GROK_HOME: '/home/u/.grok',
  };

  it('preserves every variable that must keep flowing', () => {
    // B2 criterion 5. The Bedrock/Vertex, CLAUDE_CONFIG_DIR and GROK_HOME
    // cases are the ones an allowlist model silently broke (BD-1).
    const out = stripProviderEnv(MUST_FLOW, 'linux');
    expect(out).toEqual(MUST_FLOW);
  });

  it('removes every provider name', () => {
    const base: Record<string, string> = { ...MUST_FLOW };
    for (const name of ALL_PROVIDER_NAMES) base[name] = 'provider-value';
    const out = stripProviderEnv(base, 'linux');
    for (const name of ALL_PROVIDER_NAMES) {
      expect(out).not.toHaveProperty(name);
    }
    // and nothing else was touched
    expect(out).toEqual(MUST_FLOW);
  });

  it('removes a provider name in any casing on Windows', () => {
    // R2: a lower-case variant left beside the real one lets the child's
    // own resolution order decide, non-deterministically.
    const out = stripProviderEnv(
      {
        anthropic_base_url: 'http://stale',
        Anthropic_Auth_Token: 'stale',
        PATH: '/bin',
      },
      'win32',
    );
    expect(Object.keys(out)).toEqual(['PATH']);
  });

  it('keeps a provider name of the wrong casing off Windows', () => {
    // Case matters on Linux: `anthropic_base_url` is a different variable
    // and is not ours to delete.
    const out = stripProviderEnv(
      { anthropic_base_url: 'http://x', ANTHROPIC_BASE_URL: 'http://y' },
      'linux',
    );
    expect(out).toEqual({ anthropic_base_url: 'http://x' });
  });

  it('returns a positive record with no undefined value', () => {
    // The whole point of retiring the present-`undefined` contract: an
    // `undefined` value survives a structured clone as a PRESENT key.
    const out = stripProviderEnv({ PATH: '/bin', HOME: undefined }, 'linux');
    expect(Object.keys(out)).toEqual(['PATH']);
    expect(Object.values(out).every((v) => typeof v === 'string')).toBe(true);
  });

  it('does not mutate its input', () => {
    const base = { ANTHROPIC_API_KEY: 'k', PATH: '/bin' };
    stripProviderEnv(base, 'linux');
    expect(base).toEqual({ ANTHROPIC_API_KEY: 'k', PATH: '/bin' });
  });
});

describe('buildSafeEnv after the rewire', () => {
  it('still presents every legacy platform name as a key', () => {
    // B2 criterion 1. Callers may test presence with `in`, so an unset
    // legacy name stays present-with-undefined as before.
    const out = buildSafeEnv({});
    for (const name of BUILD_SAFE_ENV_PLATFORM_NAMES) {
      expect(Object.prototype.hasOwnProperty.call(out, name)).toBe(true);
    }
  });

  it('emits exactly the legacy platform key set, no wider', () => {
    // The rewire sources its names from the shared module but must NOT adopt
    // the full allowlist: that union adds HTTPS_PROXY / HTTP_PROXY /
    // SSL_CERT_* / NODE_EXTRA_CA_CERTS, and forwarding those to these lanes
    // could route a 127.0.0.1 translation-proxy request through a corporate
    // proxy. PR-1 changes no behaviour; the widening needs its own batch.
    const previous = process.env['NO_PROXY'];
    process.env['NO_PROXY'] = 'localhost';
    try {
      expect(buildSafeEnv({})).not.toHaveProperty('NO_PROXY');
    } finally {
      if (previous === undefined) delete process.env['NO_PROXY'];
      else process.env['NO_PROXY'] = previous;
    }
  });

  it('emits no duplicate casing of a platform name', () => {
    // A `Path` from the host beside a `PATH` from an allowlist pass would
    // leave a spawner that does not de-duplicate seeing both.
    const out = buildSafeEnv({});
    const folded = Object.keys(out).map((k) => k.toUpperCase());
    expect(new Set(folded).size).toBe(folded.length);
  });

  it('still lets authEnv win over the host for a provider variable', () => {
    const previous = process.env['ANTHROPIC_BASE_URL'];
    process.env['ANTHROPIC_BASE_URL'] = 'https://stale.example';
    try {
      const out = buildSafeEnv({ ANTHROPIC_BASE_URL: 'https://real.example' });
      expect(out['ANTHROPIC_BASE_URL']).toBe('https://real.example');
    } finally {
      if (previous === undefined) delete process.env['ANTHROPIC_BASE_URL'];
      else process.env['ANTHROPIC_BASE_URL'] = previous;
    }
  });

  it('does not let the host leak a provider key the allowlist excludes', () => {
    const previous = process.env['OPENAI_API_KEY'];
    process.env['OPENAI_API_KEY'] = 'sk-leak';
    try {
      expect(buildSafeEnv({})).not.toHaveProperty('OPENAI_API_KEY');
    } finally {
      if (previous === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = previous;
    }
  });
});
