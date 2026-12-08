/**
 * The provider env-var name space (#1715, batch B2 membership source).
 *
 * These tests exist because the names are still duplicated in three files
 * that cannot import each other (see the module comment). Until B7/B9/B11
 * re-point those duplicates, the guard against drift is here: the shared list
 * must stay a superset of each duplicate's non-Anthropic names.
 */

import {
  ANTHROPIC_ROUTING_ENV_VAR,
  PROVIDER_CONFIG_LOCATION_ENV_VARS,
  PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP,
  THIRD_PARTY_PROVIDER_KEY_ENV_VARS,
  providerCredentialEnvVars,
  registryAuthEnvVars,
} from './provider-env-vars';
import { ANTHROPIC_PROVIDERS } from './provider-registry';

/**
 * Copies of the three duplicate sites, as of the #1715 baseline. These are
 * intentionally transcribed: the point is to fail when the original changes
 * and this shared list does not. Each carries the path it mirrors.
 */
const OPENCODE_ADAPTER_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'MISTRAL_API_KEY',
  'DEEPSEEK_API_KEY',
  'XAI_API_KEY',
] as const; // opencode-cli.adapter.ts OPENCODE_PROVIDER_ENV_KEYS

const PI_ADAPTER_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'MISTRAL_API_KEY',
  'GROQ_API_KEY',
  'XAI_API_KEY',
  'OPENROUTER_API_KEY',
] as const; // pi-cli.adapter.ts PI_PROVIDER_ENV_KEYS

const LLM_HANDLER_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'Z_AI_API_KEY',
] as const; // llm-rpc-app.handlers.ts PROVIDER_INFO[*].envVar

describe('providerCredentialEnvVars', () => {
  const all = providerCredentialEnvVars();

  it('covers every name the Anthropic provider registry can produce', () => {
    for (const provider of ANTHROPIC_PROVIDERS) {
      expect(all).toContain(provider.authEnvVar);
    }
  });

  it('covers the Anthropic routing variable', () => {
    expect(all).toContain(ANTHROPIC_ROUTING_ENV_VAR);
  });

  it.each([
    ['opencode-cli.adapter.ts', OPENCODE_ADAPTER_KEYS],
    ['pi-cli.adapter.ts', PI_ADAPTER_KEYS],
    ['llm-rpc-app.handlers.ts', LLM_HANDLER_KEYS],
  ])('is a superset of the names still duplicated in %s', (_file, keys) => {
    for (const key of keys) {
      expect(all).toContain(key);
    }
  });

  it('holds no duplicate and is stably ordered', () => {
    expect(new Set(all).size).toBe(all.length);
    expect([...all]).toEqual([...all].sort());
  });

  it('excludes every provider config-location variable', () => {
    // Stripping one of these would silently relocate a user's provider
    // config directory. This is the invariant BD-1 turns on.
    for (const name of PROVIDER_CONFIG_LOCATION_ENV_VARS) {
      expect(all).not.toContain(name);
    }
  });

  it('excludes the credential names held out of the strip set on purpose', () => {
    for (const name of PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP) {
      expect(all).not.toContain(name);
    }
  });

  it('contains no platform variable', () => {
    for (const name of ['PATH', 'HOME', 'USERPROFILE', 'TEMP', 'SHELL']) {
      expect(all).not.toContain(name);
    }
  });
});

describe('registryAuthEnvVars', () => {
  it('reads the registry rather than restating it', () => {
    const fromRegistry = new Set(ANTHROPIC_PROVIDERS.map((p) => p.authEnvVar));
    expect(new Set(registryAuthEnvVars())).toEqual(fromRegistry);
  });

  it('deduplicates providers that share a variable', () => {
    const vars = registryAuthEnvVars();
    expect(new Set(vars).size).toBe(vars.length);
    // Many providers share ANTHROPIC_AUTH_TOKEN, so the registry is larger
    // than its variable set. This is what makes dedup load-bearing.
    expect(ANTHROPIC_PROVIDERS.length).toBeGreaterThan(vars.length);
  });
});

describe('THIRD_PARTY_PROVIDER_KEY_ENV_VARS', () => {
  it('names no Anthropic variable', () => {
    // Anthropic names come from the registry; a copy here would be the same
    // duplication this module removes.
    for (const name of THIRD_PARTY_PROVIDER_KEY_ENV_VARS) {
      expect(name.startsWith('ANTHROPIC_')).toBe(false);
    }
  });

  it('has no duplicate entry', () => {
    expect(new Set(THIRD_PARTY_PROVIDER_KEY_ENV_VARS).size).toBe(
      THIRD_PARTY_PROVIDER_KEY_ENV_VARS.length,
    );
  });
});
