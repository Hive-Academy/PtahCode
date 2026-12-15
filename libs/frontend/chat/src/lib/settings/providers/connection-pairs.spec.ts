import type { ProvidersConnection } from '@ptah-extension/core';
import { PROVIDER_BRAND_SLUGS } from '@ptah-extension/ui';
import {
  CONNECTION_PAIRS,
  groupConnectionsByPair,
  isPairedConnection,
  orderConnectionsByPair,
  pairedConnectionLabels,
  pairMarkProviderId,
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

  it('moves the active Antigravity pair to the top with its API card first', () => {
    expect(ids(orderConnectionsByPair(REGISTRY, 'antigravity-cli'))).toEqual([
      'gemini-api',
      'antigravity-cli',
      'anthropic',
      'claude-cli',
      'codex-api',
      'openai-codex',
      'openrouter',
    ]);
  });

  it.each(['openai-codex', 'codex-api'])('leads with the API card when %s is active', (active) => {
    expect(ids(orderConnectionsByPair(REGISTRY, active))).toEqual([
      'codex-api',
      'openai-codex',
      'anthropic',
      'claude-cli',
      'gemini-api',
      'antigravity-cli',
      'openrouter',
    ]);
  });

  it('puts the Claude API card first when its subscription is active', () => {
    const list = [{ id: 'openrouter' }, { id: 'claude-cli' }, { id: 'anthropic' }];
    expect(ids(orderConnectionsByPair(list, 'claude-cli'))).toEqual([
      'anthropic',
      'claude-cli',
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

describe('paired connection marks and labels', () => {
  it.each([
    ['anthropic', 'anthropic', 'Claude', 'API'],
    ['claude-cli', 'anthropic', 'Claude', 'Subscription'],
    ['gemini-api', 'antigravity-cli', 'Antigravity', 'API'],
    ['antigravity-cli', 'antigravity-cli', 'Antigravity', 'Subscription'],
    ['codex-api', 'openai-codex', 'Codex', 'API'],
    ['openai-codex', 'openai-codex', 'Codex', 'Subscription'],
  ])('derives the mark and labels for %s', (id, mark, vendor, modality) => {
    expect(pairMarkProviderId(id)).toBe(mark);
    expect(pairedConnectionLabels(id)).toEqual({ vendor, modality });
  });

  it.each(['openrouter', 'constructor', 'toString', '__proto__'])(
    'returns no pair mark for %s',
    (id) => {
      expect(pairMarkProviderId(id)).toBeNull();
    },
  );

  it('returns no paired labels for an unpaired connection', () => {
    expect(pairedConnectionLabels('z-ai')).toBeNull();
  });

  it.each(CONNECTION_PAIRS.flat())('has labels and an existing brand slug for every paired id (%s)', (id) => {
    const mark = pairMarkProviderId(id);
    expect(mark).not.toBeNull();
    expect(Object.hasOwn(PROVIDER_BRAND_SLUGS, mark ?? '')).toBe(true);
    expect(pairedConnectionLabels(id)).not.toBeNull();
  });
});

describe('groupConnectionsByPair', () => {
  const connections = [
    'copilot-cli',
    'antigravity-cli',
    'claude-cli',
    'gemini-api',
    'kimi-cli',
    'openai-codex',
    'anthropic',
    'codex-api',
  ].map((id) => Object.freeze({ id }));

  it('renders three vendor pairs and two singles as five top-level items', () => {
    const input = Object.freeze([...connections]);
    const items = groupConnectionsByPair(input);

    expect(items).toHaveLength(5);
    expect(items.map((item) => item.key)).toEqual([
      'single:copilot-cli',
      'group:gemini-api',
      'group:anthropic',
      'single:kimi-cli',
      'group:codex-api',
    ]);
    expect(items.map((item) =>
      item.kind === 'group'
        ? item.members.map(({ connection, label }) => [connection.id, label])
        : item.connection.id,
    )).toEqual([
      'copilot-cli',
      [['gemini-api', 'API'], ['antigravity-cli', 'Subscription']],
      [['anthropic', 'API'], ['claude-cli', 'Subscription']],
      'kimi-cli',
      [['codex-api', 'API'], ['openai-codex', 'Subscription']],
    ]);
  });

  it('keeps the pair order of the ordered six-member list', () => {
    const paired = connections.filter(({ id }) => isPairedConnection(id));
    const ordered = orderConnectionsByPair(paired, null);
    expect(groupConnectionsByPair(ordered).map((item) => item.key)).toEqual([
      'group:anthropic',
      'group:gemini-api',
      'group:codex-api',
    ]);
  });

  it.each([
    ['claude-cli', 'anthropic', 'anthropic', 'Claude'],
    ['antigravity-cli', 'gemini-api', 'antigravity-cli', 'Antigravity'],
    ['openai-codex', 'codex-api', 'openai-codex', 'Codex'],
  ])('keeps the vendor header and mark when only %s matches the filter', (id, apiId, mark, vendor) => {
    const filtered = connections.filter((connection) => connection.id === id);
    expect(groupConnectionsByPair(filtered)).toEqual([
      {
        kind: 'group',
        key: `group:${apiId}`,
        vendorLabel: vendor,
        markProviderId: mark,
        members: [{ connection: { id }, label: 'Subscription' }],
      },
    ]);
  });

  it('omits groups with no visible member and preserves single-card order', () => {
    const filtered = connections.filter(({ id }) => !isPairedConnection(id));
    expect(groupConnectionsByPair(filtered)).toEqual([
      { kind: 'single', key: 'single:copilot-cli', connection: { id: 'copilot-cli' } },
      { kind: 'single', key: 'single:kimi-cli', connection: { id: 'kimi-cli' } },
    ]);
    expect(groupConnectionsByPair([])).toEqual([]);
  });

  it('keeps group keys distinct from custom connection ids', () => {
    const items = groupConnectionsByPair([{ id: 'anthropic' }, { id: 'group:anthropic' }]);
    expect(items.map((item) => item.key)).toEqual(['group:anthropic', 'single:group:anthropic']);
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
