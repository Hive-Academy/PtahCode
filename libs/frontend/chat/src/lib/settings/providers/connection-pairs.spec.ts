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
].map((id) => ({ id }));

const ids = (list: readonly { id: string }[]) => list.map((entry) => entry.id);

describe('connection pairs', () => {
  it('pairs the Claude and Gemini connections, API key first', () => {
    expect(CONNECTION_PAIRS).toEqual([
      ['anthropic', 'claude-cli'],
      ['gemini-api', 'antigravity-cli'],
    ]);
  });

  it('orders the pairs first, then the other connections in registry order', () => {
    expect(ids(orderConnectionsByPair(REGISTRY, null))).toEqual([
      'anthropic',
      'claude-cli',
      'gemini-api',
      'antigravity-cli',
      'openrouter',
      'openai-codex',
    ]);
  });

  it('moves the active pair to the top with the active card first', () => {
    expect(ids(orderConnectionsByPair(REGISTRY, 'antigravity-cli'))).toEqual([
      'antigravity-cli',
      'gemini-api',
      'anthropic',
      'claude-cli',
      'openrouter',
      'openai-codex',
    ]);
  });

  it('moves an active unpaired connection to the top', () => {
    expect(ids(orderConnectionsByPair(REGISTRY, 'openai-codex'))).toEqual([
      'openai-codex',
      'anthropic',
      'claude-cli',
      'gemini-api',
      'antigravity-cli',
      'openrouter',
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
      'gemini-api',
    ]);
  });

  it('adds no pair member unless the caller asks for pairs', () => {
    expect(settingsProviderConnections(entries, () => false)).toEqual([]);
  });

  it('keeps unconfigured pair members out of the pickers', () => {
    expect(settingsProviderConnections(entries)).toEqual([]);
  });
});
