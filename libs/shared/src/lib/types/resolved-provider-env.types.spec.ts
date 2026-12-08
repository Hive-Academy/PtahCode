/**
 * The resolved-env value object (#1715, batch B4).
 *
 * The round-trip tests are the explicit retirement of the four break-modes
 * of the old present-`undefined` contract: an `undefined` value is a
 * PRESENT key to spread, `Object.keys`, `JSON.stringify` and
 * `structuredClone`, so "blank this out" meant different things on the two
 * sides of the off-thread spawner boundary.
 */

import {
  InvalidResolvedProviderEnvError,
  createResolvedProviderEnv,
  emptyResolvedProviderEnv,
} from './resolved-provider-env.types';

describe('createResolvedProviderEnv', () => {
  it('carries the variables it is given', () => {
    const env = createResolvedProviderEnv({
      providerId: 'openrouter',
      scopeKind: 'lane',
      vars: { ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', X: '1' },
    });
    expect(env.vars).toEqual({
      ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
      X: '1',
    });
    expect(env.providerId).toBe('openrouter');
    expect(env.scopeKind).toBe('lane');
  });

  it('rejects an undefined value instead of carrying it', () => {
    expect(() =>
      createResolvedProviderEnv({
        providerId: 'p',
        scopeKind: 'lane',
        vars: { ANTHROPIC_BASE_URL: undefined },
      }),
    ).toThrow(InvalidResolvedProviderEnvError);
  });

  it('names the offending variable in the error', () => {
    expect(() =>
      createResolvedProviderEnv({
        providerId: 'p',
        scopeKind: 'lane',
        vars: { ANTHROPIC_AUTH_TOKEN: undefined },
      }),
    ).toThrow(/ANTHROPIC_AUTH_TOKEN/);
  });

  it('rejects a blank variable name', () => {
    expect(() =>
      createResolvedProviderEnv({
        providerId: 'p',
        scopeKind: 'lane',
        vars: { '  ': 'x' },
      }),
    ).toThrow(InvalidResolvedProviderEnvError);
  });

  it('is frozen, vars included', () => {
    const env = createResolvedProviderEnv({
      providerId: 'p',
      scopeKind: 'lane',
      vars: { A: '1' },
    });
    expect(Object.isFrozen(env)).toBe(true);
    expect(Object.isFrozen(env.vars)).toBe(true);
  });

  it('round-trips losslessly through structuredClone', () => {
    const env = createResolvedProviderEnv({
      providerId: 'z-ai',
      scopeKind: 'chat-session',
      vars: { ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'https://z' },
    });
    expect(structuredClone(env).vars).toEqual(env.vars);
  });

  it('round-trips losslessly through JSON', () => {
    const env = createResolvedProviderEnv({
      providerId: 'z-ai',
      scopeKind: 'chat-session',
      vars: { ANTHROPIC_AUTH_TOKEN: 't' },
    });
    expect(JSON.parse(JSON.stringify(env)).vars).toEqual(env.vars);
  });

  it('does not alias the caller’s object', () => {
    const vars: Record<string, string> = { A: '1' };
    const env = createResolvedProviderEnv({
      providerId: 'p',
      scopeKind: 'lane',
      vars,
    });
    vars['A'] = 'mutated';
    vars['B'] = 'added';
    expect(env.vars).toEqual({ A: '1' });
  });

  it('treats an absent vars as empty', () => {
    const env = createResolvedProviderEnv({
      providerId: 'codex',
      scopeKind: 'lane',
    });
    expect(env.vars).toEqual({});
    expect(Object.keys(env.vars)).toEqual([]);
  });

  it('omits emptyReason entirely when not given', () => {
    const env = createResolvedProviderEnv({
      providerId: 'p',
      scopeKind: 'lane',
      vars: { A: '1' },
    });
    expect('emptyReason' in env).toBe(false);
  });
});

describe('emptyResolvedProviderEnv', () => {
  it('is a first-class result carrying its reason', () => {
    // Codex and the native-subscription Ptah-CLI providers resolve to no
    // variables on purpose; the reason is what separates that from a
    // resolution that silently produced nothing.
    const env = emptyResolvedProviderEnv(
      'codex',
      'lane',
      'Codex authenticates through its own app-server session.',
    );
    expect(env.vars).toEqual({});
    expect(env.emptyReason).toMatch(/app-server/);
  });
});
