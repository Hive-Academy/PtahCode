import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
import type { ProvidersConnection } from '@ptah-extension/core';
import { mainAgentProviderOptions } from './main-agent-options';

const sentinel = 'SENTINEL_NEVER_DISPLAY';
function connection(id: string): ProvidersConnection {
  return {
    id, name: 'Shared catalogue', authMode: 'apiKey', configured: true,
    hasKey: true, keyHint: sentinel, tokenStale: false,
    accountLabel: sentinel, custom: false, defaultsResolvable: true,
  };
}

describe('main agent connection identity', () => {
  it('shows each Claude connection once without appending the credential type', () => {
    const rows = [connection('anthropic'), { ...connection('claude-cli'), authMode: 'cli' as const }];
    const options = mainAgentProviderOptions(
      rows, rows.map(({ id }) => ({ id, status: 'connected' })), 'claude-cli',
    );
    expect(options.map(({ label }) => label)).toEqual([CONNECTION_DISPLAY_NAMES['anthropic'], CONNECTION_DISPLAY_NAMES['claude-cli']]);
    expect(JSON.stringify(options)).not.toContain(sentinel);
  });

  it('keeps all four ids even when the catalogue and reported modality match', () => {
    const rows = ['antigravity-cli', 'gemini-api', 'openai-codex', 'codex-api'].map(connection);
    const options = mainAgentProviderOptions(
      rows, rows.map(({ id }) => ({ id, status: 'connected' })), 'antigravity-cli',
    );
    expect(options.map(({ id, label }) => [id, label])).toEqual([
      ['antigravity-cli', CONNECTION_DISPLAY_NAMES['antigravity-cli']],
      ['gemini-api', CONNECTION_DISPLAY_NAMES['gemini-api']],
      ['openai-codex', CONNECTION_DISPLAY_NAMES['openai-codex']],
      ['codex-api', CONNECTION_DISPLAY_NAMES['codex-api']],
    ]);
    expect(JSON.stringify(options)).not.toContain(sentinel);
  });

  it.each([
    ['needs-key', {}],
    ['unauthenticated', {}],
    ['not-installed', {}],
    ['connected', { keyUnreadable: true }],
    ['connected', { nativeUnavailable: true }],
    ['authentication-deferred', { runtimeInstalled: false }],
    ['authentication-deferred', { hasKey: false }],
  ] as const)('keeps blocked gemini-api only as the current driver (%s, %j)', (status, overrides) => {
    const id = 'gemini-api';
    const rows = [{ ...connection(id), ...overrides }];
    const providers = [{ id, status }, { id: 'antigravity-cli', status: 'connected' }];
    expect(mainAgentProviderOptions(rows, providers, '')).toEqual([]);
    const [current] = mainAgentProviderOptions(rows, providers, id);
    expect(current).toMatchObject({ id, eligible: false });
    expect(current.label).toContain(status === 'not-installed' ? 'Not installed' : 'Needs attention');
    expect(JSON.stringify(current)).not.toContain(sentinel);
  });

  it('retains the missing driver alongside its eligible sibling', () => {
    const id = 'antigravity-cli';
    expect(mainAgentProviderOptions([connection(id)], [{ id, status: 'unknown' }], 'gemini-api'))
      .toMatchObject([
        { id: 'gemini-api', eligible: false, label: `${CONNECTION_DISPLAY_NAMES['gemini-api']} · Needs attention` },
        { id, eligible: true, uncheckable: true },
      ]);
  });
});
