import type { ProvidersConnection } from '@ptah-extension/core';
import {
  CONNECTION_PAIRS,
  isPairedConnection,
  orderConnectionsByPair,
} from './connection-pairs';
import { settingsProviderConnections } from './provider-connection-options';

const REGISTRY = [
  'anthropic',
  'openrouter',
  'antigravity-cli',
  'openai-codex',
  'gemini-api',
  'claude-cli',
  'codex-api',
].map((id) => ({ id }));

const ids = (list: readonly { id: string }[]) => list.map((entry) => entry.id);

describe('connection pairs', () => {
  it('pairs the Claude, Gemini and Codex connections, API key first', () => {
    expect(CONNECTION_PAIRS).toEqual([
      ['anthropic', 'claude-cli'],
      ['gemini-api', 'antigravity-cli'],
      ['codex-api', 'openai-codex'],
    ]);
  });

  it('orders the pairs first, then the other connections in registry order', () => {
    expect(ids(orderConnectionsByPair(REGISTRY, null))).toEqual([
      'anthropic',
      'claude-cli',
      'gemini-api',
      'antigravity-cli',
      'codex-api',
      'openai-codex',
      'openrouter',
    ]);
  });

  it('moves the active pair to the top with the active card first', () => {
    expect(ids(orderConnectionsByPair(REGISTRY, 'antigravity-cli'))).toEqual([
      'antigravity-cli',
      'gemini-api',
      'anthropic',
      'claude-cli',
      'codex-api',
      'openai-codex',
      'openrouter',
    ]);
  });

  it.each([
    ['openai-codex', 'codex-api'],
    ['codex-api', 'openai-codex'],
  ])('leads with %s and its partner', (active, partner) => {
    expect(ids(orderConnectionsByPair(REGISTRY, active))).toEqual([
      active,
      partner,
      'anthropic',
      'claude-cli',
      'gemini-api',
      'antigravity-cli',
      'openrouter',
    ]);
  });

  it('moves an active unpaired connection to the top', () => {
    expect(ids(orderConnectionsByPair(REGISTRY, 'openrouter'))).toEqual([
      'openrouter',
      'anthropic',
      'claude-cli',
      'gemini-api',
      'antigravity-cli',
      'codex-api',
      'openai-codex',
    ]);
  });

  it('adds no partner that the list does not hold', () => {
    const list = [{ id: 'openrouter' }, { id: 'antigravity-cli' }];

    expect(ids(orderConnectionsByPair(list, null))).toEqual([
      'antigravity-cli',
      'openrouter',
    ]);
  });

  it('does not change the input list', () => {
    const list = [...REGISTRY];

    orderConnectionsByPair(list, 'claude-cli');

    expect(list).toEqual(REGISTRY);
  });
});

describe('settingsProviderConnections with connection pairs', () => {
  const entries = REGISTRY.map(
    ({ id }) =>
      ({
        id,
        configured: false,
        authMode: 'apiKey',
        hasKey: false,
      }) as ProvidersConnection,
  );

  it('keeps both cards of a pair on the grid without a key or sign-in', () => {
    const shown = settingsProviderConnections(entries, () => false, {
      includePairs: true,
    });

    expect(shown.every((entry) => isPairedConnection(entry.id))).toBe(true);
    expect(ids(shown).sort()).toEqual([
      'anthropic',
      'antigravity-cli',
      'claude-cli',
      'codex-api',
      'gemini-api',
      'openai-codex',
    ]);
  });

  it('adds no pair member unless the caller asks for pairs', () => {
    expect(settingsProviderConnections(entries, () => false)).toEqual([]);
  });

  it('keeps unconfigured pair members out of the pickers', () => {
    expect(settingsProviderConnections(entries)).toEqual([]);
  });
});
