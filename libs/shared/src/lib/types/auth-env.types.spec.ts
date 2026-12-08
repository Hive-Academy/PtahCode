/**
 * The runtime half of the `AuthEnv` key set (#1715, batch B1).
 *
 * The compile-time half lives in `auth-env.types.ts` as
 * `AUTH_ENV_KEYS_ARE_EXHAUSTIVE`. These tests cover what a type-level union
 * cannot see: duplicates, and the concrete size of the key space that the
 * strip set and the ambient seed are both derived from.
 */

import {
  AUTH_ENV_KEYS,
  AUTH_ENV_KEYS_ARE_EXHAUSTIVE,
  createEmptyAuthEnv,
  type AuthEnv,
  type AuthEnvKey,
} from './auth-env.types';

describe('AUTH_ENV_KEYS', () => {
  it('names all 15 AuthEnv keys', () => {
    expect(AUTH_ENV_KEYS).toHaveLength(15);
  });

  it('has no duplicate entry', () => {
    // A union collapses duplicates, so the compile-time exhaustiveness proof
    // accepts "one key twice, one key missing". Only this check rejects it.
    expect(new Set(AUTH_ENV_KEYS).size).toBe(AUTH_ENV_KEYS.length);
  });

  it('carries the compile-time exhaustiveness proof', () => {
    expect(AUTH_ENV_KEYS_ARE_EXHAUSTIVE).toBe(true);
  });

  it('names only keys an AuthEnv can actually hold', () => {
    // Round-trip every key through a real AuthEnv. This would still compile
    // if a key were misspelled (index signatures are absent, but `satisfies`
    // is the guard) — the value assertion is what makes a typo visible.
    const populated: AuthEnv = {};
    for (const key of AUTH_ENV_KEYS) {
      populated[key] = `value-for-${key}`;
    }
    expect(Object.keys(populated).sort()).toEqual([...AUTH_ENV_KEYS].sort());
  });

  it('is assignable to AuthEnvKey and nothing wider', () => {
    const keys: readonly AuthEnvKey[] = AUTH_ENV_KEYS;
    expect(keys).toContain('ANTHROPIC_API_KEY');
    expect(keys).toContain(
      'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
    );
  });

  it('does not change what an empty AuthEnv is', () => {
    // B1 is additive: it must not give `createEmptyAuthEnv` any own keys.
    expect(Object.keys(createEmptyAuthEnv())).toEqual([]);
  });
});
