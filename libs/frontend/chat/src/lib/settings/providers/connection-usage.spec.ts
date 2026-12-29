import {
  connectionUsage,
  siblingHintConsumers,
  type ConnectionUsageSources,
} from './connection-usage';

const home = {
  homeAccount: 'chatgpt',
  installed: true,
  busy: false,
  revision: 1,
  ptahActivated: false,
  activeAccountConfirmed: false,
} as const;
const loaded: ConnectionUsageSources = {
  codexHome: home,
  mainProviderId: 'anthropic',
  curatorProvider: '',
  enhancementProvider: 'z-ai',
  cliAgents: [{ id: 'one', name: 'One', providerId: 'z-ai' }],
  systemClis: {
    detectedClis: [{ cli: 'codex', installed: true }],
    disabledClis: [],
  },
};

describe('connection usage', () => {
  it('attributes main, curator, Enhancement, CLI agents and the shared Codex connection', () => {
    const result = connectionUsage(loaded);
    expect(result.complete).toBe(true);
    expect(result.byProvider['anthropic'].map((entry) => entry.label)).toEqual([
      'Main agent',
      'Memory curator',
    ]);
    expect(result.byProvider['anthropic'][1].followsMain).toBe(true);
    expect(result.byProvider['z-ai'].map((entry) => entry.label)).toEqual([
      'Enhancement',
      'One (Ptah CLI agent)',
    ]);
    expect(
      result.byProvider['openai-codex'].map((entry) => entry.label),
    ).toEqual(['Codex CLI']);
  });

  it('never assigns a legacy CLI login to the API connection', () => {
    const result = connectionUsage({
      ...loaded,
      mainProviderId: 'openai-codex',
      enhancementProvider: 'codex-api',
      codexHome: { ...home, homeAccount: 'apiKey' },
    });
    expect(result.complete).toBe(true);
    expect(result.byProvider['openai-codex'].map((user) => user.id)).toEqual([
      'main-agent',
      'memory-curator',
    ]);
    expect(result.byProvider['codex-api'].map((user) => user.id)).toEqual([
      'enhancement',
    ]);
  });

  it.each([true, false])(
    'counts the independent API CLI only with a saved key (%s)',
    (codexApiSaved) => {
      const result = connectionUsage({
        ...loaded,
        codexApiSaved,
        systemClis: {
          disabledClis: [],
          detectedClis: [
            { cli: 'codex', installed: true },
            { cli: 'codex-api', installed: true },
          ],
        },
      });
      expect(result.byProvider['openai-codex'].map((user) => user.id)).toEqual([
        'codex-cli',
      ]);
      expect(result.byProvider['codex-api']?.map((user) => user.id)).toEqual(
        codexApiSaved ? ['codex-cli'] : undefined,
      );
    },
  );

  it('keeps API usage complete while subscription sign-in is busy', () => {
    const result = connectionUsage({
      ...loaded,
      codexHome: { ...home, busy: true },
      codexApiSaved: true,
      systemClis: {
        disabledClis: [],
        detectedClis: [
          { cli: 'codex', installed: true },
          { cli: 'codex-api', installed: true },
        ],
      },
    });
    expect(result.complete).toBe(false);
    expect(result.codexApiComplete).toBe(true);
    expect(result.byProvider['codex-api'][0].label).toBe('Codex (API) CLI');
    expect(result.byProvider['codex-api'].map((user) => user.id)).toEqual([
      'codex-cli',
    ]);
  });

  it.each([
    undefined,
    { homeAccount: 'unknown' },
    { reason: 'unknown' },
    { busy: true },
    { reason: 'stale' },
    { installed: false },
    { homeAccount: 'homeMissing', reason: 'home-missing', busy: true },
  ] as const)(
    'keeps attribution incomplete without a settled read (%j)',
    (patch) => {
      const result = connectionUsage({
        ...loaded,
        codexHome: patch && { ...home, ...patch },
      });
      expect(result.complete).toBe(false);
      expect(result.byProvider['openai-codex']).toBeUndefined();
      expect(result.byProvider['codex-api']).toBeUndefined();
    },
  );

  it.each([
    [
      'homeMissing (S1: the Codex home directory does not exist)',
      { homeAccount: 'homeMissing', reason: 'home-missing' },
    ],
    [
      'signedOut (an existing home with nobody authenticated, S2)',
      { homeAccount: 'signedOut' },
    ],
  ] as const)(
    'is complete when the Codex home settled on no owner: %s',
    (_label, patch) => {
      const result = connectionUsage({
        ...loaded,
        codexHome: { ...home, ...patch },
      });
      expect(result.complete).toBe(true);
      expect(result.byProvider['openai-codex']).toBeUndefined();
      expect(result.byProvider['codex-api']).toBeUndefined();
    },
  );

  it('is complete when no connection has ever carried a Codex home (S2: a confirmed, not a pending, answer)', () => {
    const result = connectionUsage({ ...loaded, codexHome: null });
    expect(result.complete).toBe(true);
    expect(result.byProvider['openai-codex']).toBeUndefined();
    expect(result.byProvider['codex-api']).toBeUndefined();
  });

  it('attributes an inherited enhancement assignment to the main provider', () => {
    const result = connectionUsage({ ...loaded, enhancementProvider: '' });
    expect(result.byProvider['anthropic'].map((entry) => entry.id)).toEqual([
      'main-agent',
      'memory-curator',
      'enhancement',
    ]);
    expect(result.byProvider['anthropic'][2].followsMain).toBe(true);
  });

  it('marks an unloaded enhancement section incomplete without attributing it', () => {
    const result = connectionUsage({ ...loaded, enhancementProvider: null });
    expect(result.complete).toBe(false);
    expect(result.partial).toBe(false);
    expect(result.byProvider['z-ai'].map((entry) => entry.id)).toEqual([
      'ptah-cli:one',
    ]);
  });

  it('completes as partial without assuming Enhancement follows main when Enhancement is unavailable', () => {
    const result = connectionUsage({
      ...loaded,
      enhancementProvider: null,
      enhancementUnavailable: true,
    });
    expect(result.complete).toBe(true);
    expect(result.codexApiComplete).toBe(false);
    expect(result.partial).toBe(true);
    expect(result.byProvider['anthropic'].map((entry) => entry.id)).toEqual([
      'main-agent',
      'memory-curator',
    ]);
    expect(result.byProvider['z-ai'].map((entry) => entry.id)).toEqual([
      'ptah-cli:one',
    ]);
  });

  it('does not attribute inherited roles when the main route has no provider', () => {
    const result = connectionUsage({
      ...loaded,
      mainProviderId: null,
      enhancementProvider: '',
    });
    expect(result.complete).toBe(true);
    expect(result.byProvider['anthropic']).toBeUndefined();
  });

  it('waits for every source before marking usage complete', () => {
    expect(
      connectionUsage({ ...loaded, mainProviderId: undefined }).complete,
    ).toBe(false);
    expect(connectionUsage({ ...loaded, curatorProvider: null }).complete).toBe(
      false,
    );
    expect(connectionUsage({ ...loaded, cliAgents: null }).complete).toBe(
      false,
    );
    expect(connectionUsage({ ...loaded, systemClis: null }).complete).toBe(
      false,
    );
  });

  it('does not count a disabled Codex CLI or unassigned Ptah CLI agent', () => {
    const result = connectionUsage({
      ...loaded,
      codexHome: undefined,
      cliAgents: [{ id: 'one', name: 'One', providerId: ' ' }],
      systemClis: {
        detectedClis: [{ cli: 'codex', installed: true }],
        disabledClis: ['codex'],
      },
    });
    expect(result.byProvider['openai-codex']).toBeUndefined();
    expect(result.complete).toBe(true);
    expect(result.byProvider['z-ai'].map((entry) => entry.id)).toEqual([
      'enhancement',
    ]);
  });
  it('keeps readable connection usage when CLI summaries are not an array', () => {
    const malformed = { ...loaded };
    Object.defineProperty(malformed, 'cliAgents', { value: {} });
    const result = connectionUsage(malformed);
    expect(result.complete).toBe(false);
    expect(result.byProvider['openai-codex'].map((entry) => entry.id)).toEqual([
      'codex-cli',
    ]);
  });
});

describe('sibling hint consumers', () => {
  const usage = connectionUsage(loaded);

  it('adds the Setup pin for its own connection only, without changing Used By', () => {
    expect(
      siblingHintConsumers(usage, 'antigravity-cli', ' antigravity-cli '),
    ).toEqual([{ kind: 'background-role' }]);
    expect(siblingHintConsumers(usage, 'antigravity-cli', 'z-ai')).toEqual([]);
    expect(usage.byProvider['antigravity-cli']).toBeUndefined();
  });

  it('is unknown while Used By or the Setup pin is not loaded', () => {
    expect(siblingHintConsumers(usage, 'antigravity-cli', null)).toBeNull();
    expect(
      siblingHintConsumers(
        connectionUsage({ ...loaded, cliAgents: null }),
        'antigravity-cli',
        'antigravity-cli',
      ),
    ).toBeNull();
  });
});
