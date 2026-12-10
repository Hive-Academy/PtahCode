import { AUTH_ENV_KEYS } from '../types/auth-env.types';
import {
  PROVIDER_CONFIG_LOCATION_ENV_VARS,
  PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP,
  providerCredentialEnvVars,
} from './provider-env-vars';
import {
  REDACTED_ENV_VALUE,
  baseUrlHost,
  diagnosticEnvNames,
  formatRedactedEnv,
  isProviderIdentityEnvName,
  providerIdentityEnvNames,
  redactEnvValues,
  redactProviderEnvEntry,
  redactResolvedEnv,
} from './redact-resolved-env';

const SENTINEL = 'sk-B15-SENTINEL-0123456789abcdef';
const ROUTE = `https://user:${SENTINEL}@gateway.example.com:8443/v1?key=${SENTINEL}`;

/** An env holding the sentinel under every identity name, plus the route. */
function sentinelEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of providerIdentityEnvNames()) env[name] = SENTINEL;
  env['ANTHROPIC_BASE_URL'] = ROUTE;
  env['ANTHROPIC_DEFAULT_SONNET_MODEL'] = 'claude-sonnet-x';
  env['PATH'] = '/usr/bin';
  return env;
}

describe('redactResolvedEnv (#1715, B15)', () => {
  it('reports presence for the whole strip set, tiers and config locations', () => {
    const names = diagnosticEnvNames();
    for (const name of [
      ...providerCredentialEnvVars(),
      ...AUTH_ENV_KEYS,
      ...PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP,
      ...PROVIDER_CONFIG_LOCATION_ENV_VARS,
    ]) {
      expect(names).toContain(name);
    }
  });

  it('never carries a value, and keeps the base URL host only', () => {
    const summary = redactResolvedEnv(sentinelEnv());
    const text = `${JSON.stringify(summary)} ${formatRedactedEnv(summary)}`;

    expect(text).not.toContain(SENTINEL);
    expect(text).not.toContain('claude-sonnet-x');
    expect(text).not.toContain('8443');
    expect(text).not.toContain('/v1');
    expect(summary.baseUrlHost).toBe('gateway.example.com');
    expect(summary.set).toContain('ANTHROPIC_API_KEY');
    expect(summary.set).toContain('CLAUDE_CONFIG_DIR');
    expect(summary.set).not.toContain('PATH');
  });

  it('matches names case-insensitively and treats empty values as unset', () => {
    const summary = redactResolvedEnv({
      anthropic_api_key: SENTINEL,
      ANTHROPIC_AUTH_TOKEN: '',
    });
    expect(summary.set).toEqual(['ANTHROPIC_API_KEY']);
    expect(summary.unset).toContain('ANTHROPIC_AUTH_TOKEN');
    expect(summary.baseUrlHost).toBeNull();
  });
});

describe('baseUrlHost', () => {
  it.each([
    ['https://api.z.ai/api/anthropic', 'api.z.ai'],
    ['http://127.0.0.1:4000', '127.0.0.1'],
    [`https://u:${SENTINEL}@h.example`, 'h.example'],
    ['not a url', null],
    ['', null],
    [undefined, null],
  ])('%s -> %s', (value, host) => {
    expect(baseUrlHost(value)).toBe(host);
  });
});

describe('redactProviderEnvEntry', () => {
  it('hides every identity value and keeps the route host', () => {
    for (const name of providerIdentityEnvNames()) {
      const shown = redactProviderEnvEntry(name, name === 'ANTHROPIC_BASE_URL' ? ROUTE : SENTINEL);
      expect(String(shown)).not.toContain(SENTINEL);
    }
    expect(redactProviderEnvEntry('ANTHROPIC_BASE_URL', ROUTE)).toBe(
      '[host gateway.example.com]',
    );
    expect(redactProviderEnvEntry('CODEX_HOME', '/home/someone/.codex')).toBe(
      REDACTED_ENV_VALUE,
    );
  });

  it('leaves non-identity names and tier model ids alone', () => {
    expect(redactProviderEnvEntry('PATH', '/usr/bin')).toBe('/usr/bin');
    expect(
      redactProviderEnvEntry('ANTHROPIC_DEFAULT_SONNET_MODEL', 'claude-sonnet-x'),
    ).toBe('claude-sonnet-x');
    expect(isProviderIdentityEnvName('ANTHROPIC_DEFAULT_SONNET_MODEL')).toBe(false);
    expect(isProviderIdentityEnvName('kimi_code_home')).toBe(true);
  });
});

describe('redactEnvValues', () => {
  it.each(["'", '"'])('removes abbreviated Node payloads and free-standing prefixes', (quote) => {
    const value = 'a'.repeat(300) + '\0';
    const prefix = value.slice(0, 127);
    const field = `options.env[${quote}anthropic_api_key${quote}]`;
    const message = `${field} is invalid. Received '${prefix}...' (truncated)\n  at spawn`;
    const env = { ANTHROPIC_API_KEY: value };
    expect(redactEnvValues(message, env)).toBe(field + ' is invalid. Received [redacted]\n  at spawn');
    expect(redactEnvValues(prefix + '...', env)).toBe('[redacted]...');
  });

  it('removes every credential value from free text', () => {
    const env = sentinelEnv();
    const text = `spawn failed: ${SENTINEL} / ${ROUTE}`;
    const out = redactEnvValues(text, env);
    expect(out).not.toContain(SENTINEL);
    expect(out).toContain(REDACTED_ENV_VALUE);
  });

  it('removes the printable runs of a value Node prints escaped', () => {
    const env = { ANTHROPIC_API_KEY: `${SENTINEL}\u0000tail-part` };
    const nodeMessage = `Received '${SENTINEL}\\x00tail-part'`;
    const out = redactEnvValues(nodeMessage, env);
    expect(out).not.toContain(SENTINEL);
    expect(out).not.toContain('tail-part');
  });

  it('masks complete escaped values even when every printable run is short', () => {
    const value = 'a\0b';
    const env = { ANTHROPIC_API_KEY: value };
    expect(redactEnvValues(JSON.stringify(value).slice(1, -1), env)).toBe(REDACTED_ENV_VALUE);
    expect(redactEnvValues('a\\x00b', env)).toBe(REDACTED_ENV_VALUE);
  });

  it('masks config locations quoted in spawn errors', () => {
    expect(redactEnvValues('bad /private/config', { CODEX_HOME: '/private/config' }))
      .toBe('bad ' + REDACTED_ENV_VALUE);
  });

  it('ignores non-secret names and short values', () => {
    expect(redactEnvValues('path /usr/bin', { PATH: '/usr/bin' })).toBe(
      'path /usr/bin',
    );
    expect(redactEnvValues('a b c', { ANTHROPIC_API_KEY: 'a' })).toBe('a b c');
    expect(redactEnvValues('x', undefined)).toBe('x');
  });
});
