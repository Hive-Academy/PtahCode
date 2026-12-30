/**
 * PlanLimitOwnerDiscoveryService (TASK_2026_596, Component 10b).
 *
 * F69 every in-scope provider reachable; F70 the selected provider is the
 * first owner; F72 account change; F81 `claude-cli` through a probe handle;
 * F82 a direct Anthropic key is `unsupported-auth` with no read; F83 the Codex
 * account home with no credential reference. A missing Ollama key is still
 * listed and reads `unsupported-config`, a placeholder `unsupported-auth`,
 * with no network. A throwing source drops only that source.
 */
import 'reflect-metadata';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  PlanUsageService,
  quotaOwnerRefFromKey,
  type ActiveAuth,
  type PlanCredentialResolution,
} from '@ptah-extension/auth-providers';
import type { ClaudeUsageProfileRoots } from '@ptah-extension/auth-providers-tokens';
import type { LaneSpendReader } from '@ptah-extension/platform-core';
import {
  LIMIT_LOOKUP_DEADLINE_MS,
  type ApiLaneSpend,
  type CliDetectionResult,
  type PtahCliSummary,
  type QuotaOwnerRef,
} from '@ptah-extension/shared';
import {
  PlanLimitOwnerDiscoveryService,
  type DiscoveredPlanOwner,
  type DiscoveryLedger,
  type DiscoveryOwnerSource,
  type DiscoverySessions,
} from './plan-limit-owner-discovery.service';
import { LaneOwnerResolver } from './lane-owner.resolver';

const ref = (
  providerId: string,
  identityKind: QuotaOwnerRef['identityKind'],
  hex: string,
): QuotaOwnerRef => ({
  providerId,
  identityKind,
  key: `${providerId}#${identityKind}:${hex.padEnd(16, '0')}`,
  label: `${providerId} ${identityKind}`,
});

const CLAUDE_A = ref('anthropic', 'account', 'aa');
const CLAUDE_KEY = ref('anthropic', 'credential', 'ab');
const CLAUDE_UNKNOWN = ref('anthropic', 'unknown', 'ac');
const CODEX_A = ref('openai-codex', 'account', 'ca');
const CODEX_API = ref('codex-api', 'unknown', 'ce');
const CODEX_SPEND = ref('openai-codex', 'unknown', 'ce').key;
const CODEX_B = ref('openai-codex', 'account', 'cb');
const OPENCODE = ref('opencode', 'cli-store', 'dc');
const OPENCODE_GO = ref('opencode-go', 'cli-store', 'dd');
const ANTIGRAVITY = ref('antigravity', 'cli-store', 'ea');
const GROK = ref('grok', 'cli-store', 'eb');
const KIMI = ref('kimi', 'cli-store', 'ec');
const OLLAMA_KEY = ref('ollama-cloud', 'credential', 'fa');
const GLM_LANE = ref('ollama-cloud', 'credential', 'fb');
const GLM_NO_KEY = ref('ollama-cloud', 'unknown', 'fc');

const detected = (...clis: CliDetectionResult['cli'][]): CliDetectionResult[] =>
  clis.map((cli) => ({ cli, installed: true, messagingMode: 'queue' }));

const glmAgent = (id: string, enabled = true): PtahCliSummary =>
  ({
    id,
    name: `Glm ${id}`,
    providerId: 'ollama-cloud',
    enabled,
    hasApiKey: true,
  }) as unknown as PtahCliSummary;

interface Harness {
  service: PlanLimitOwnerDiscoveryService;
  logger: ReturnType<typeof createMockLogger>;
  owners: jest.Mocked<DiscoveryOwnerSource>;
  ledger: jest.Mocked<DiscoveryLedger>;
  activeAuth: { resolveActiveAuth: jest.Mock<ActiveAuth, []> };
  detection: { detectAll: jest.Mock };
  agents: { listAgents: jest.Mock };
  routes: Map<string, 'native' | 'proxy'>;
}

function createHarness(
  active: ActiveAuth,
  usageProfiles?: Pick<ClaudeUsageProfileRoots, 'listSignedInAccounts'>,
  sessions?: DiscoverySessions,
  apiKey: {
    laneSpend?: Pick<LaneSpendReader, 'readSpend'>;
    codexAuth?: { getBillingMode: jest.Mock };
    decision?: { getSelection(): { kind: string } };
  } = {},
): Harness {
  const logger = createMockLogger();
  const owners = {
    ownerForProviderKey: jest.fn(async (id: string) =>
      id === 'anthropic' ? CLAUDE_KEY : GLM_NO_KEY,
    ),
    ownerForPtahCli: jest.fn(async () => GLM_LANE),
    ownerForClaudeAccount: jest.fn(() => CLAUDE_UNKNOWN),
    ownerForCodexApiHome: jest.fn(() => CODEX_API),
    codexApiSpendOwnerKey: jest.fn(() => CODEX_SPEND),
    ownerForCodexHome: jest.fn(() => CODEX_A),
    resolveCodexHomeOwner: jest.fn(async () => CODEX_A),
    ownerForCliStore: jest.fn(() => OPENCODE),
    ownerForOpenCode: jest.fn(() => OPENCODE),
    ownerForAntigravity: jest.fn(() => ANTIGRAVITY),
    ownerForSession: jest.fn(async () => CLAUDE_A),
    detailsFor: jest.fn(() => ({})),
  } as unknown as jest.Mocked<DiscoveryOwnerSource>;
  const ledger = {
    snapshotFor: jest.fn(() => undefined),
    knownOwners: jest.fn(() => []),
    sessionOwners: jest.fn(() => ({})),
  } as unknown as jest.Mocked<DiscoveryLedger>;
  const routes = new Map<string, 'native' | 'proxy'>();
  const activeAuth = { resolveActiveAuth: jest.fn(() => active) };
  const detection = { detectAll: jest.fn(async () => detected()) };
  const agents = { listAgents: jest.fn(async () => [] as PtahCliSummary[]) };
  const service = new PlanLimitOwnerDiscoveryService(
    logger as unknown as Logger,
    owners,
    ledger,
    {
      sessionRoute: (id: string) => {
        const kind = routes.get(id);
        return kind ? { providerId: 'anthropic', routeKind: kind } : null;
      },
    },
    activeAuth,
    detection,
    agents,
    sessions,
    usageProfiles,
    apiKey.laneSpend as LaneSpendReader | undefined,
    apiKey.codexAuth ?? {
      getBillingMode: jest.fn(async () => 'subscription' as const),
    },
    apiKey.decision,
  );
  return {
    service,
    logger,
    owners,
    ledger,
    activeAuth,
    detection,
    agents,
    routes,
  };
}

const ownerKeyOf = (entry: DiscoveredPlanOwner): string =>
  entry.kind === 'read' ? entry.target.ownerRef.key : entry.snapshot.owner.key;
const providerOf = (entry: DiscoveredPlanOwner): string =>
  entry.kind === 'read'
    ? entry.target.ownerRef.providerId
    : entry.snapshot.owner.providerId;

const CLAUDE_CLI: ActiveAuth = {
  authMethod: 'claudeCli',
  providerId: 'claude-cli',
};
const THIRD_PARTY = (providerId: string): ActiveAuth => ({
  authMethod: 'thirdParty',
  providerId,
});

describe('PlanLimitOwnerDiscoveryService', () => {
  describe('configured Ollama Cloud without CLI detection', () => {
    function cloud(key: boolean, kind?: string) {
      const h = createHarness(CLAUDE_CLI, undefined, undefined, {
        decision: kind ? { getSelection: () => ({ kind }) } : undefined,
      });
      if (key) h.owners.ownerForProviderKey.mockResolvedValue(OLLAMA_KEY);
      h.owners.detailsFor.mockImplementation((owner) =>
        owner === GLM_NO_KEY ? { unknownReason: 'missing-api-key' } : {},
      );
      return {
        ...h,
        entries: async () =>
          (await h.service.discoverTargets()).filter(
            (entry) => providerOf(entry) === 'ollama-cloud',
          ),
      };
    }

    const providerRead = {
      kind: 'read',
      target: {
        ownerRef: OLLAMA_KEY,
        credentialRef: { kind: 'provider-key', providerId: 'ollama-cloud' },
      },
    };

    it('retries a timed-out cloud lookup on the next unforced discovery', async () => {
      jest.useFakeTimers();
      try {
        const h = cloud(true);
        h.owners.ownerForProviderKey.mockImplementationOnce(
          () => new Promise(() => undefined),
        );
        const pending = h.service.discoverTargets();
        await jest.advanceTimersByTimeAsync(LIMIT_LOOKUP_DEADLINE_MS);
        expect((await pending).discoveryIncomplete).toBe(true);
        const recovered = await h.service.discoverTargets();
        expect(recovered.discoveryIncomplete).toBe(false);
        expect(
          recovered.filter((entry) => providerOf(entry) === 'ollama-cloud'),
        ).toMatchObject([providerRead]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('completes discovery without a configured cloud key', async () => {
      const entries = await cloud(false).service.discoverTargets();
      expect(entries.discoveryIncomplete).toBe(false);
      expect(entries.map(providerOf)).not.toContain('ollama-cloud');
    });

    it.each([undefined, 'ollama-cloud'])(
      'reads one stored key with decision %s',
      async (kind) => {
        await expect(cloud(true, kind).entries()).resolves.toMatchObject([
          providerRead,
        ]);
      },
    );

    // The slot status is never fixed here. Only `PlanUsageService` tells an
    // empty slot (`unsupported-config`) from a recognized sign-in placeholder
    // (`unsupported-auth`), and it decides before any network call.
    it('lists a keyless cloud decision as a read', async () => {
      await expect(
        cloud(false, 'ollama-cloud').entries(),
      ).resolves.toMatchObject([
        {
          kind: 'read',
          target: { ownerRef: GLM_NO_KEY },
        },
      ]);
    });

    it('returns a keyless cloud decision read from discoverSelectedProvider', async () => {
      const h = cloud(false, 'ollama-cloud');
      await expect(
        h.service.discoverSelectedProvider('ollama-cloud'),
      ).resolves.toMatchObject({
        kind: 'owner',
        entry: {
          origin: 'selected-provider',
          kind: 'read',
          target: { ownerRef: GLM_NO_KEY },
        },
      });
      expect(h.owners.ownerForProviderKey.mock.calls).toEqual([
        ['ollama-cloud'],
      ]);
    });

    it('names the credential owner when a key appears while discovery settles', async () => {
      const h = cloud(false, 'ollama-cloud');
      h.owners.ownerForProviderKey
        .mockResolvedValueOnce(GLM_NO_KEY)
        .mockResolvedValueOnce(OLLAMA_KEY);
      await expect(h.entries()).resolves.toMatchObject([
        {
          ...providerRead,
          origin: 'configured-provider',
        },
      ]);
      expect(h.owners.ownerForProviderKey).toHaveBeenCalledTimes(2);
    });

    it('replaces a ledger-only placeholder with the live read when a key appears mid-recheck', async () => {
      const h = cloud(false, 'ollama-cloud');
      h.ledger.knownOwners.mockReturnValue([OLLAMA_KEY]);
      h.owners.ownerForProviderKey
        .mockResolvedValueOnce(GLM_NO_KEY)
        .mockResolvedValueOnce(OLLAMA_KEY);
      await expect(h.entries()).resolves.toMatchObject([
        {
          ...providerRead,
          origin: 'configured-provider',
        },
      ]);
    });

    it('shares the initial keyless lookup and rechecks once after settlement', async () => {
      const h = cloud(false, 'ollama-cloud');
      const entries = await h.service.discoverTargets({
        selectedProviderId: 'ollama-cloud',
      });
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        origin: 'selected-provider',
        kind: 'read',
        target: { ownerRef: GLM_NO_KEY },
      });
      expect(h.owners.ownerForProviderKey.mock.calls).toEqual([
        ['ollama-cloud'],
        ['ollama-cloud'],
      ]);
    });

    it.each([undefined, 'ollama'])(
      'omits unconfigured cloud with decision %s',
      async (kind) => {
        await expect(cloud(false, kind).entries()).resolves.toEqual([]);
      },
    );

    it('deduplicates a shared agent key and keeps a distinct agent key', async () => {
      const h = cloud(true);
      h.agents.listAgents.mockResolvedValue([glmAgent('shared')]);
      h.owners.ownerForPtahCli.mockResolvedValue(OLLAMA_KEY);
      await expect(h.entries()).resolves.toMatchObject([providerRead]);
      h.owners.ownerForPtahCli.mockResolvedValue(GLM_LANE);
      await expect(h.entries()).resolves.toMatchObject([
        providerRead,
        {
          kind: 'read',
          target: {
            ownerRef: GLM_LANE,
            credentialRef: {
              kind: 'ollama-cloud-agent-key',
              ptahCliId: 'shared',
            },
          },
        },
      ]);
    });
  });

  const storedAccount = {
    profileId: 'profile-fixture',
    canonicalConfigDir: '/fixture/usage',
    identityReference: 'ab'.repeat(32),
  };
  const storedOwnerKey = 'anthropic#account:abababababababab';

  it('reads each stored named account without a session and skips malformed references', async () => {
    const second = {
      profileId: 'profile-fixture-2',
      canonicalConfigDir: '/fixture/usage-2',
      identityReference: 'cd'.repeat(32),
    };
    const h = createHarness(CLAUDE_CLI, {
      listSignedInAccounts: async () => [
        storedAccount,
        { ...second, identityReference: 'malformed' },
        second,
      ],
    });

    const entries = await h.service.discoverTargets();
    expect(entries.filter((entry) => entry.origin === 'named-account')).toEqual(
      [
        {
          kind: 'read',
          origin: 'named-account',
          target: {
            providerId: 'anthropic',
            ownerRef: quotaOwnerRefFromKey(storedOwnerKey),
            claudeUsageDir: {
              kind: 'stored-profile-usage',
              profileId: storedAccount.profileId,
              canonicalConfigDir: storedAccount.canonicalConfigDir,
            },
          },
        },
        {
          kind: 'read',
          origin: 'named-account',
          target: {
            providerId: 'anthropic',
            ownerRef: quotaOwnerRefFromKey(
              'anthropic#account:cdcdcdcdcdcdcdcd',
            ),
            claudeUsageDir: {
              kind: 'stored-profile-usage',
              profileId: second.profileId,
              canonicalConfigDir: second.canonicalConfigDir,
            },
          },
        },
      ],
    );
    expect(h.owners.ownerForSession).not.toHaveBeenCalled();
  });

  it('discovers the same ambient owner with an empty profile list as with no port', async () => {
    const absent = createHarness(CLAUDE_CLI);
    const empty = createHarness(CLAUDE_CLI, {
      listSignedInAccounts: async () => [],
    });
    const request = {
      selectedProviderId: 'claude-cli',
      sessionIds: ['ambient'],
    };
    for (const h of [absent, empty]) h.routes.set('ambient', 'native');

    const entries = await absent.service.discoverTargets(request);
    expect([...entries]).toEqual([
      {
        kind: 'read',
        origin: 'selected-provider',
        target: {
          providerId: 'anthropic',
          ownerRef: CLAUDE_A,
          sessionHandle: { kind: 'session', sessionId: 'ambient' },
        },
      },
    ]);
    expect(await empty.service.discoverTargets(request)).toEqual(entries);
  });

  it('marks the roster incomplete when the stored profile list fails', async () => {
    const failing = createHarness(CLAUDE_CLI, {
      listSignedInAccounts: async () => {
        throw new Error('store unavailable');
      },
    });
    const empty = createHarness(CLAUDE_CLI, {
      listSignedInAccounts: async () => [],
    });
    const request = { selectedProviderId: 'claude-cli' };

    expect(
      (await failing.service.discoverTargets(request)).discoveryIncomplete,
    ).toBe(true);
    expect(
      (await empty.service.discoverTargets(request)).discoveryIncomplete,
    ).toBe(false);
  });

  it('prefers the stored read to a named session entry for the same owner', async () => {
    const record = {
      query: {},
      accountBinding: {
        provider: 'claude',
        routeFingerprint: 'fixture-route',
        routeRevision: 1,
        authEpoch: 1,
      },
    };
    const h = createHarness(
      CLAUDE_CLI,
      { listSignedInAccounts: async () => [storedAccount] },
      { find: () => record },
    );
    h.owners.ownerForSession.mockResolvedValue(
      quotaOwnerRefFromKey(storedOwnerKey),
    );

    const entries = await h.service.discoverTargets({ sessionIds: ['named'] });
    expect(h.owners.ownerForSession).toHaveBeenCalledWith('named');
    expect(
      entries.map((entry) => [ownerKeyOf(entry), entry.kind, entry.origin]),
    ).toEqual([
      [CLAUDE_UNKNOWN.key, 'known', 'selected-provider'],
      [storedOwnerKey, 'read', 'named-account'],
    ]);
  });

  it('keeps an ambient session read over a stored read for the same owner', async () => {
    const h = createHarness(THIRD_PARTY('ollama-cloud'), {
      listSignedInAccounts: async () => [storedAccount],
    });
    h.routes.set('ambient', 'native');
    h.owners.ownerForSession.mockResolvedValue(
      quotaOwnerRefFromKey(storedOwnerKey),
    );

    const entries = await h.service.discoverTargets({
      sessionIds: ['ambient'],
    });
    const stored = entries.filter(
      (entry) => ownerKeyOf(entry) === storedOwnerKey,
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      kind: 'read',
      origin: 'session',
      target: { sessionHandle: { kind: 'session', sessionId: 'ambient' } },
    });
    expect(stored[0].kind === 'read' && stored[0].target).not.toHaveProperty(
      'claudeUsageDir',
    );
  });

  it('keeps the selected ambient route with no email separate from a stored account', async () => {
    const h = createHarness(CLAUDE_CLI, {
      listSignedInAccounts: async () => [storedAccount],
    });
    h.routes.set('ambient', 'native');
    h.owners.ownerForSession.mockResolvedValue(CLAUDE_UNKNOWN);
    h.owners.detailsFor.mockImplementation((owner) =>
      owner === CLAUDE_UNKNOWN
        ? { nativeClaudeRoute: true, confirmedMissingEmail: true }
        : {},
    );

    const entries = await h.service.discoverTargets({
      selectedProviderId: 'claude-cli',
      sessionIds: ['ambient'],
    });
    expect(entries.map((entry) => [ownerKeyOf(entry), entry.origin])).toEqual([
      [CLAUDE_UNKNOWN.key, 'selected-provider'],
      [storedOwnerKey, 'named-account'],
    ]);
    expect(entries[0]).toMatchObject({
      kind: 'read',
      target: { sessionHandle: { kind: 'session', sessionId: 'ambient' } },
    });
    expect(entries[0].kind === 'read' && entries[0].target).not.toHaveProperty(
      'claudeUsageDir',
    );
  });

  it('passes the exact resolved owner to metadata lookup and the read target', async () => {
    const h = createHarness(THIRD_PARTY('ollama-cloud'));
    const owner = { ...CLAUDE_UNKNOWN };
    h.routes.set('session', 'native');
    h.owners.ownerForSession.mockResolvedValue(owner);
    h.owners.detailsFor.mockImplementation((candidate) =>
      candidate === owner ? { unknownReason: 'unresolved-route' } : {},
    );
    const entries = await h.service.discoverTargets({
      sessionIds: ['session'],
    });
    const entry = entries.find(
      (item) => item.kind === 'read' && item.origin === 'session',
    );
    expect(entry).toMatchObject({ unknownReason: 'unresolved-route' });
    if (entry?.kind !== 'read') throw new Error('session read missing');
    expect(entry.target.ownerRef).toBe(owner);
    expect(h.owners.detailsFor).toHaveBeenCalledWith(owner);
  });

  it('discovers an installed Grok CLI without requiring a local login file', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.detection.detectAll.mockResolvedValue(detected('grok'));
    h.owners.ownerForCliStore.mockReturnValue(GROK);

    const entries = await h.service.discoverTargets({});

    expect(h.owners.ownerForCliStore).toHaveBeenCalledWith('grok');
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'read',
          origin: 'cli-store',
          target: expect.objectContaining({
            providerId: 'grok',
            ownerRef: GROK,
          }),
        }),
      ]),
    );
  });
  it('reconciles an unresolved Claude route with the sole verified account from the same home', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.routes.set('verified', 'native');
    h.routes.set('unresolved', 'native');
    const verified = CLAUDE_A;
    const unresolved = {
      ...CLAUDE_UNKNOWN,
      label: 'Claude (owner unknown) (route unresolved)',
    };
    h.owners.ownerForSession.mockImplementation(async (id) =>
      id === 'verified' ? verified : unresolved,
    );
    h.owners.detailsFor.mockImplementation((owner) =>
      owner.key === unresolved.key
        ? { unknownReason: 'unresolved-route', nativeClaudeRoute: true }
        : {},
    );
    const entries = await h.service.discoverTargets({
      sessionIds: ['verified', 'unresolved'],
    });
    expect(entries.map(ownerKeyOf)).toEqual([verified.key]);
  });

  it('keeps distinct verified Claude accounts and an ambiguous unresolved route', async () => {
    const h = createHarness(CLAUDE_CLI);
    for (const id of ['first', 'second', 'unknown']) h.routes.set(id, 'native');
    const first = CLAUDE_A;
    const second = ref('anthropic', 'account', 'bb');
    const unknown = {
      ...CLAUDE_UNKNOWN,
      label: 'Claude identity unavailable (no email)',
    };
    h.owners.ownerForSession.mockImplementation(async (id) =>
      id === 'first' ? first : id === 'second' ? second : unknown,
    );
    h.owners.detailsFor.mockImplementation((owner) =>
      owner.key === unknown.key
        ? {
            unknownReason: 'missing-account-email',
            nativeClaudeRoute: true,
            confirmedMissingEmail: true,
          }
        : {},
    );
    const entries = await h.service.discoverTargets({
      sessionIds: ['first', 'second', 'unknown'],
    });
    expect(entries.map(ownerKeyOf)).toEqual([
      first.key,
      second.key,
      unknown.key,
    ]);
  });

  it('keeps a native Claude unknown when the account read failed', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.routes.set('verified', 'native');
    h.routes.set('failed', 'native');
    h.owners.ownerForSession.mockImplementation(async (id) =>
      id === 'verified' ? CLAUDE_A : CLAUDE_UNKNOWN,
    );
    h.owners.detailsFor.mockImplementation((owner) =>
      owner.key === CLAUDE_UNKNOWN.key
        ? {
            unknownReason: 'missing-account-email',
            nativeClaudeRoute: true,
            confirmedMissingEmail: false,
          }
        : {},
    );
    const entries = await h.service.discoverTargets({
      sessionIds: ['verified', 'failed'],
    });
    expect(entries.map(ownerKeyOf)).toEqual([CLAUDE_A.key, CLAUDE_UNKNOWN.key]);
  });
  it('F69: one owner each for Claude, Codex, Antigravity, OpenCode and Ollama Cloud', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.routes.set('sess-1', 'native');
    h.detection.detectAll.mockResolvedValue(
      detected('codex', 'antigravity', 'opencode', 'copilot'),
    );
    h.agents.listAgents.mockResolvedValue([glmAgent('pc-glm')]);

    const entries = await h.service.discoverTargets({ sessionIds: ['sess-1'] });

    expect(entries.map(providerOf).sort()).toEqual([
      'anthropic',
      'antigravity',
      'codex-api',
      'ollama-cloud',
      'openai-codex',
      'opencode',
    ]);
    expect(new Set(entries.map(ownerKeyOf)).size).toBe(entries.length);
    expect(
      entries.filter((entry) => entry.kind !== 'read').map(providerOf),
    ).toEqual(['codex-api']);
    expect(entries[0]).toEqual(
      expect.objectContaining({ origin: 'selected-provider' }),
    );
    expect(h.owners.ownerForAntigravity).toHaveBeenCalledTimes(1);
    expect(h.owners.ownerForOpenCode).toHaveBeenCalledTimes(1);
    expect(h.owners.ownerForCliStore).not.toHaveBeenCalledWith('opencode');
    expect(h.owners.ownerForCliStore).not.toHaveBeenCalledWith('antigravity');
  });

  it('lists the dashboard roster without session or owner keys and keeps the selected API-key status', async () => {
    const h = createHarness(THIRD_PARTY('anthropic'));
    h.detection.detectAll.mockResolvedValue(
      detected(
        'codex',
        'opencode',
        'antigravity',
        'grok',
        'copilot',
        'cursor',
        'pi',
      ),
    );
    h.owners.ownerForOpenCode.mockReturnValue(OPENCODE_GO);
    h.owners.ownerForCliStore.mockReturnValue(GROK);
    h.agents.listAgents.mockResolvedValue([glmAgent('pc-glm')]);

    const entries = await h.service.discoverTargets({
      selectedProviderId: 'anthropic',
    });

    expect(entries.map(providerOf)).toEqual([
      'anthropic',
      'opencode-go',
      'antigravity',
      'grok',
      'openai-codex',
      'codex-api',
      'ollama-cloud',
    ]);
    expect(entries[0]).toMatchObject({
      kind: 'known',
      origin: 'selected-provider',
      snapshot: { status: 'unsupported-auth' },
    });
    expect(new Set(entries.map(ownerKeyOf)).size).toBe(entries.length);
  });

  it('starts CLI source deadlines after slow detection completes', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness(CLAUDE_CLI);
      h.detection.detectAll.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(detected('opencode', 'codex')), 4_000),
          ),
      );
      h.owners.ownerForOpenCode.mockImplementation(() => OPENCODE);
      h.owners.resolveCodexHomeOwner.mockImplementation(
        () =>
          new Promise((resolve) => setTimeout(() => resolve(CODEX_A), 2_000)),
      );

      const pending = h.service.discoverTargets({});
      await jest.advanceTimersByTimeAsync(6_000);
      const entries = await pending;

      expect(entries.map(ownerKeyOf)).toContain(OPENCODE.key);
      expect(entries.discoveryIncomplete).toBe(false);
      expect(entries.map(ownerKeyOf)).toContain(CODEX_A.key);
      expect(h.logger.debug).not.toHaveBeenCalledWith(
        '[PlanLimitOwnerDiscovery] source timed out',
        expect.objectContaining({ source: 'cli-store' }),
      );
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles a hung detector and keeps selected provider and Ptah CLI owners', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness(THIRD_PARTY('anthropic'));
      h.detection.detectAll.mockImplementation(
        () => new Promise(() => undefined),
      );
      h.agents.listAgents.mockResolvedValue([glmAgent('pc-glm')]);
      const pending = h.service.discoverTargets({
        selectedProviderId: 'anthropic',
      });
      await jest.advanceTimersByTimeAsync(12_000);
      const entries = await pending;
      expect(entries.map(providerOf)).toEqual(['anthropic', 'ollama-cloud']);
      expect(entries.discoveryIncomplete).toBe(true);
      expect(entries[0]).toMatchObject({
        kind: 'known',
        snapshot: { status: 'unsupported-auth' },
      });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('caps detection plus the slow Codex lane by the shared deadline', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness(THIRD_PARTY('anthropic'));
      h.detection.detectAll.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(detected('codex')), 4_000),
          ),
      );
      h.owners.resolveCodexHomeOwner.mockImplementation(
        () => new Promise(() => undefined),
      );
      const pending = h.service.discoverTargets(
        { selectedProviderId: 'anthropic' },
        Date.now() + 5_000,
      );
      await jest.advanceTimersByTimeAsync(5_000);
      const entries = await pending;
      expect(entries.map(providerOf)).toEqual(['anthropic', 'codex-api']);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a CLI-store owner when detection finishes near 12 seconds and Codex home hangs', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness(THIRD_PARTY('anthropic'));
      h.detection.detectAll.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(detected('codex', 'opencode')), 11_999),
          ),
      );
      h.owners.resolveCodexHomeOwner.mockImplementation(
        () => new Promise(() => undefined),
      );
      const pending = h.service.discoverTargets({}, Date.now() + 12_000);
      await jest.advanceTimersByTimeAsync(12_000);
      const entries = await pending;
      expect(h.owners.resolveCodexHomeOwner).toHaveBeenCalled();
      expect(entries).toContainEqual(
        expect.objectContaining({
          kind: 'read',
          origin: 'cli-store',
          target: expect.objectContaining({
            providerId: 'opencode',
            ownerRef: OPENCODE,
          }),
        }),
      );
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('lists an installed OpenCode with a Go key once, as the Go subscription the lane bills', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.detection.detectAll.mockResolvedValue(detected('opencode'));
    h.owners.ownerForOpenCode.mockReturnValue(OPENCODE_GO);

    const entries = await h.service.discoverTargets({});
    const opencodeEntries = entries.filter((entry) =>
      providerOf(entry).startsWith('opencode'),
    );

    expect(opencodeEntries).toEqual([
      expect.objectContaining({
        kind: 'read',
        origin: 'cli-store',
        target: { providerId: 'opencode-go', ownerRef: OPENCODE_GO },
      }),
    ]);
  });

  it('F81: selected claude-cli is a Claude subscription read through the probe handle, with no credential', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.routes.set('sess-proxy', 'proxy');
    h.routes.set('sess-native', 'native');

    const [first] = await h.service.discoverTargets({
      selectedProviderId: 'claude-cli',
      sessionIds: ['sess-proxy', 'sess-native'],
    });

    expect(first).toEqual({
      kind: 'read',
      origin: 'selected-provider',
      target: {
        providerId: 'anthropic',
        ownerRef: CLAUDE_A,
        sessionHandle: { kind: 'session', sessionId: 'sess-native' },
      },
    });
    expect(h.owners.ownerForSession).toHaveBeenCalledWith('sess-native');
  });

  it('F81: with no open native session the Claude target reads "no open session" and is not read', async () => {
    const h = createHarness(CLAUDE_CLI);

    const [first] = await h.service.discoverTargets({});

    expect(first.kind).toBe('known');
    expect(first.kind === 'known' && first.snapshot).toEqual(
      expect.objectContaining({
        owner: CLAUDE_UNKNOWN,
        status: 'service-unavailable',
        unavailableReason: 'no-open-session',
        windows: [],
      }),
    );
  });

  it('F81: a native session the ledger already tracks serves as the probe handle', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.routes.set('sess-tracked', 'native');
    h.ledger.sessionOwners.mockReturnValue({
      'sess-tracked': { ownerKey: CLAUDE_A.key, modelScope: 'sonnet' },
    });

    const [first] = await h.service.discoverTargets({});

    expect(first.kind === 'read' && first.target.sessionHandle).toEqual({
      kind: 'session',
      sessionId: 'sess-tracked',
    });
  });

  it('selects the stored API key even with a native Claude session active', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.routes.set('ambient', 'native');

    const [first] = await h.service.discoverTargets({
      selectedProviderId: 'anthropic',
      sessionIds: ['ambient'],
    });

    expect(h.owners.ownerForProviderKey).toHaveBeenCalledWith('anthropic');
    expect(first).toMatchObject({
      kind: 'known',
      origin: 'selected-provider',
      snapshot: { owner: CLAUDE_KEY, status: 'unsupported-auth' },
    });
  });

  it('F82: a direct Anthropic API key is unsupported-auth and is never read', async () => {
    const h = createHarness({ authMethod: 'apiKey', providerId: 'anthropic' });

    const [first] = await h.service.discoverTargets({
      selectedProviderId: 'anthropic',
    });

    expect(h.owners.ownerForProviderKey).toHaveBeenCalledWith('anthropic');
    expect(first).toEqual({
      kind: 'known',
      origin: 'selected-provider',
      snapshot: {
        owner: CLAUDE_KEY,
        status: 'unsupported-auth',
        windowSetEstablished: false,
        windows: [],
        ownerEvidence: [],
      },
    });
  });

  it('F82: selecting anthropic while another provider is active resolves the apiKey route', async () => {
    const h = createHarness(THIRD_PARTY('openrouter'));

    const [first] = await h.service.discoverTargets({
      selectedProviderId: 'anthropic',
    });

    expect(first.kind === 'known' && first.snapshot.status).toBe(
      'unsupported-auth',
    );
  });

  it('F83: selected openai-codex is the Codex account home with no credential reference', async () => {
    const h = createHarness(CLAUDE_CLI);

    const [first] = await h.service.discoverTargets({
      selectedProviderId: 'openai-codex',
    });

    expect(first).toEqual({
      kind: 'read',
      origin: 'selected-provider',
      target: { providerId: 'openai-codex', ownerRef: CODEX_A },
    });
  });

  it('F70: changing the selected provider changes the first owner', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.owners.ownerForProviderKey.mockResolvedValue(OLLAMA_KEY);
    h.detection.detectAll.mockResolvedValue(detected('codex', 'opencode'));

    const codexFirst = await h.service.discoverTargets({
      selectedProviderId: 'openai-codex',
    });
    const ollamaFirst = await h.service.discoverTargets({
      selectedProviderId: 'ollama-cloud',
    });

    expect(ownerKeyOf(codexFirst[0])).toBe(CODEX_A.key);
    expect(ownerKeyOf(ollamaFirst[0])).toBe(OLLAMA_KEY.key);
    expect(ollamaFirst[0]).toEqual({
      kind: 'read',
      origin: 'selected-provider',
      target: {
        providerId: 'ollama-cloud',
        ownerRef: OLLAMA_KEY,
        credentialRef: { kind: 'provider-key', providerId: 'ollama-cloud' },
      },
    });
  });

  it('lists a provider outside the plan-limit scope as provider-unsupported, never read', async () => {
    const h = createHarness(THIRD_PARTY('openrouter'));

    const [first] = await h.service.discoverTargets({});

    expect(first.kind).toBe('known');
    expect(first.kind === 'known' && first.snapshot).toEqual(
      expect.objectContaining({
        status: 'provider-unsupported',
        windows: [],
      }),
    );
    expect(first.kind === 'known' && first.snapshot.owner.providerId).toBe(
      'openrouter',
    );
  });

  it('reads a provider-session main provider (Antigravity) as its CLI account, never "owner unknown" (issue #1459)', async () => {
    const h = createHarness(THIRD_PARTY('antigravity-cli'));

    const [first] = await h.service.discoverTargets({});

    // The same owner the CLI-store card reads; the provider is named, and a
    // missing usage source shows on that owner, never provider-unsupported.
    expect(first).toEqual(
      expect.objectContaining({ kind: 'read', origin: 'selected-provider' }),
    );
    expect(ownerKeyOf(first)).toBe(ANTIGRAVITY.key);
    expect(providerOf(first)).toBe('antigravity');
    expect(h.owners.ownerForProviderKey.mock.calls).toEqual([['ollama-cloud']]);
  });

  it('resolves Gemini lanes from the launch credential alone', async () => {
    const h = createHarness(THIRD_PARTY('gemini-api'));
    const lanes = new LaneOwnerResolver(h.logger as unknown as Logger, {
      ...h.owners,
      resolveClaudeCliOwner: jest.fn(),
    });
    const launch = ref('gemini-api', 'credential', 'aa');
    expect(
      lanes.ownerForLane('antigravity', undefined, 'gemini-api', launch),
    ).toEqual(launch);
    expect(
      lanes.ownerForLane('antigravity', undefined, 'gemini-api', ANTIGRAVITY),
    ).toBeUndefined();
    expect(
      await lanes.resolveOwnerForLane('antigravity', undefined, 'gemini-api'),
    ).toBeUndefined();
    expect(h.owners.ownerForAntigravity).not.toHaveBeenCalled();
    expect(h.owners.ownerForProviderKey).not.toHaveBeenCalled();
    expect(
      lanes.ownerForLane('antigravity', undefined, 'antigravity-cli', launch),
    ).toMatchObject({ providerId: 'antigravity', identityKind: 'unknown' });
    expect(h.owners.ownerForAntigravity).not.toHaveBeenCalled();
  });

  it('uses the same unknown owner for Copilot discovery and lanes without a credential lookup', async () => {
    const h = createHarness(THIRD_PARTY('copilot-cli'));
    const laneOwners = new LaneOwnerResolver(h.logger as unknown as Logger, {
      ...h.owners,
      resolveClaudeCliOwner: jest.fn(),
    });
    const laneOwner = laneOwners.ownerForLane('copilot');
    const [first] = await h.service.discoverTargets({});
    expect(first).toMatchObject({
      kind: 'known',
      snapshot: { status: 'no-usage-source' },
    });
    expect(ownerKeyOf(first)).toBe(laneOwner?.key);
    expect(laneOwner).toMatchObject({
      providerId: 'copilot-cli',
      identityKind: 'unknown',
    });
    expect(h.owners.ownerForProviderKey).not.toHaveBeenCalledWith(
      'copilot-cli',
    );
    expect(h.owners.ownerForCliStore).not.toHaveBeenCalled();
  });

  it('lists the main Kimi CLI-store account as a usage read target (TASK_2026_2350_e21a)', async () => {
    const h = createHarness(THIRD_PARTY('kimi-cli'));
    h.owners.ownerForCliStore.mockReturnValue(KIMI);

    const [first] = await h.service.discoverTargets({});

    expect(first).toEqual(
      expect.objectContaining({ kind: 'read', origin: 'selected-provider' }),
    );
    expect(first?.kind === 'read' && first.target).toEqual({
      providerId: 'kimi',
      ownerRef: KIMI,
    });
    expect(h.owners.ownerForCliStore).toHaveBeenCalledWith('kimi');
    expect(ownerKeyOf(first)).toBe(KIMI.key);
    expect(providerOf(first)).toBe('kimi');
    expect(h.owners.ownerForProviderKey).not.toHaveBeenCalledWith('kimi-cli');
  });

  it('F72: after an account change the new owner is listed and read; the old one only from the ledger', async () => {
    const h = createHarness(THIRD_PARTY('openai-codex'));
    h.owners.resolveCodexHomeOwner
      .mockResolvedValueOnce(CODEX_A)
      .mockResolvedValue(CODEX_B);

    const before = await h.service.discoverTargets({});
    const after = await h.service.discoverTargets({ ownerKeys: [CODEX_A.key] });

    expect(ownerKeyOf(before[0])).toBe(CODEX_A.key);
    expect(after[0]).toEqual({
      kind: 'read',
      origin: 'selected-provider',
      target: { providerId: 'openai-codex', ownerRef: CODEX_B },
    });
    const old = after.find((entry) => ownerKeyOf(entry) === CODEX_A.key);
    expect(old).toEqual(
      expect.objectContaining({ kind: 'known', origin: 'owner-key' }),
    );
    expect(old?.kind === 'known' && old.snapshot.status).toBe(
      'service-unavailable',
    );
  });

  it('builds ledger-only snapshots from evidence, never for keys a live source listed, and drops malformed keys', async () => {
    const h = createHarness(THIRD_PARTY('openai-codex'));
    const cooldown = { until: 9_999_999_999_999, observedAt: 1 };
    h.ledger.snapshotFor.mockImplementation((key: string) =>
      key === CLAUDE_A.key
        ? {
            owner: CLAUDE_A,
            windows: [],
            ownerEvidence: [{ observedAt: 1, source: 'stream-event' }],
            cooldown,
          }
        : undefined,
    );

    const entries = await h.service.discoverTargets({
      ownerKeys: [
        CODEX_A.key,
        CLAUDE_A.key,
        'not-a-key',
        'anthropic#account:me@example.test',
      ],
    });

    expect(entries.map(ownerKeyOf)).toEqual([CODEX_A.key, CLAUDE_A.key]);
    expect(entries[0].kind).toBe('read');
    expect(entries[1]).toEqual({
      kind: 'known',
      origin: 'owner-key',
      snapshot: {
        owner: expect.objectContaining({ key: CLAUDE_A.key }),
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [],
        ownerEvidence: [{ observedAt: 1, source: 'stream-event' }],
        cooldown,
        // A Claude account without its session: the status planOwnerRead knows.
        unavailableReason: 'no-open-session',
      },
    });
  });

  it('a ledger-only owner needing a live read is plain service-unavailable', async () => {
    const h = createHarness(THIRD_PARTY('openrouter'));

    const entries = await h.service.discoverTargets({
      ownerKeys: [OPENCODE.key],
    });

    const entry = entries.find((e) => ownerKeyOf(e) === OPENCODE.key);
    expect(entry?.kind).toBe('known');
    if (entry?.kind !== 'known') return;
    expect(entry.origin).toBe('owner-key');
    expect(entry.snapshot.status).toBe('service-unavailable');
    expect(entry.snapshot).not.toHaveProperty('unavailableReason');
  });

  it('a ledger-only Anthropic API-key owner keeps unsupported-auth, with no windows', async () => {
    const h = createHarness(THIRD_PARTY('openrouter'));
    h.ledger.snapshotFor.mockImplementation((key: string) =>
      key === CLAUDE_KEY.key
        ? {
            owner: CLAUDE_KEY,
            windows: [
              {
                key: 'five_hour',
                kind: 'five_hour',
                label: '5-hour',
                observedAt: 1,
              },
            ],
            ownerEvidence: [],
          }
        : undefined,
    );
    h.ledger.knownOwners.mockReturnValue([CLAUDE_KEY]);

    const fromKeys = await h.service.discoverTargets({
      ownerKeys: [CLAUDE_KEY.key],
    });
    const fromEvidence = await h.service.discoverTargets({});

    for (const [entries, origin] of [
      [fromKeys, 'owner-key'],
      [fromEvidence, 'active-evidence'],
    ] as const) {
      const entry = entries.find((e) => ownerKeyOf(e) === CLAUDE_KEY.key);
      expect(entry).toEqual({
        kind: 'known',
        origin,
        snapshot: expect.objectContaining({
          status: 'unsupported-auth',
          windows: [],
        }),
      });
    }
  });

  it('lets a selected-provider owner use its reader timeout, not the aggregate deadline', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness(THIRD_PARTY('ollama-cloud'));
      let resolveOwner: (owner: QuotaOwnerRef) => void = () => undefined;
      h.owners.ownerForProviderKey.mockImplementation(
        () =>
          new Promise<QuotaOwnerRef>((resolve) => {
            resolveOwner = resolve;
          }),
      );
      const pending = h.service.discoverSelectedProvider('ollama-cloud');
      await jest.advanceTimersByTimeAsync(LIMIT_LOOKUP_DEADLINE_MS);
      resolveOwner(OLLAMA_KEY);
      await expect(pending).resolves.toEqual({
        kind: 'owner',
        entry: expect.objectContaining({ origin: 'selected-provider' }),
      });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reports selected-provider throw as unavailable', async () => {
    const h = createHarness(THIRD_PARTY('ollama-cloud'));
    h.owners.ownerForProviderKey.mockRejectedValue(
      new Error('store unavailable'),
    );

    await expect(
      h.service.discoverSelectedProvider('ollama-cloud'),
    ).resolves.toEqual({
      kind: 'unavailable',
    });
  });

  it('reports an unsupported selected route as an owner outcome, never as unavailable', async () => {
    const h = createHarness(THIRD_PARTY('openrouter'));

    await expect(h.service.discoverSelectedProvider('z-ai')).resolves.toEqual({
      kind: 'owner',
      entry: expect.objectContaining({
        origin: 'selected-provider',
        snapshot: expect.objectContaining({ status: 'provider-unsupported' }),
      }),
    });
  });

  it('a source that never settles is dropped alone at the lookup deadline, timers released', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness(THIRD_PARTY('openai-codex'));
      h.detection.detectAll.mockResolvedValue(detected('opencode'));
      h.agents.listAgents.mockImplementation(
        () => new Promise<PtahCliSummary[]>(() => undefined),
      );

      let settled = false;
      const pending = h.service
        .discoverTargets({ ownerKeys: [CLAUDE_KEY.key] })
        .then((entries) => {
          settled = true;
          return entries;
        });
      for (let i = 0; i < 20; i++) await Promise.resolve();
      jest.advanceTimersByTime(LIMIT_LOOKUP_DEADLINE_MS - 1);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(settled).toBe(false);

      jest.advanceTimersByTime(1);
      const entries = await pending;

      expect(entries.map(ownerKeyOf)).toEqual([
        CODEX_A.key,
        OPENCODE.key,
        CLAUDE_KEY.key,
      ]);
      const timedOut = h.logger.debug.mock.calls.filter(
        ([message]) => message === '[PlanLimitOwnerDiscovery] source timed out',
      );
      expect(timedOut).toEqual([
        ['[PlanLimitOwnerDiscovery] source timed out', { source: 'ptah-cli' }],
      ]);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('waits for a five-second Codex-home owner in selected and lane sources', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness(THIRD_PARTY('openai-codex'));
      h.detection.detectAll.mockResolvedValue(detected('codex'));
      h.owners.resolveCodexHomeOwner.mockImplementation(
        () =>
          new Promise((resolve) => setTimeout(() => resolve(CODEX_A), 5_000)),
      );
      let settled = false;
      const pending = h.service
        .discoverTargets({ selectedProviderId: 'openai-codex' })
        .then((entries) => {
          settled = true;
          return entries;
        });
      await jest.advanceTimersByTimeAsync(LIMIT_LOOKUP_DEADLINE_MS);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(2_000);
      expect((await pending).map(ownerKeyOf)).toEqual([
        CODEX_A.key,
        CODEX_API.key,
      ]);
      expect(h.owners.resolveCodexHomeOwner).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('lists owners with active evidence, skipping unknown owners and providers outside the scope', async () => {
    const h = createHarness(THIRD_PARTY('openai-codex'));
    h.ledger.knownOwners.mockReturnValue([
      CODEX_A,
      CLAUDE_A,
      CLAUDE_UNKNOWN,
      ref('openrouter', 'credential', '0f'),
    ]);

    const entries = await h.service.discoverTargets({});

    expect(entries.map((entry) => [ownerKeyOf(entry), entry.origin])).toEqual([
      [CODEX_A.key, 'selected-provider'],
      [CLAUDE_A.key, 'active-evidence'],
    ]);
  });

  it('lists every requested session owner under its own probe handle', async () => {
    const h = createHarness(THIRD_PARTY('openai-codex'));
    h.owners.ownerForSession
      .mockResolvedValueOnce(CLAUDE_A)
      .mockResolvedValueOnce(OLLAMA_KEY);

    const entries = await h.service.discoverTargets({
      sessionIds: ['sess-a', 'sess-b'],
    });

    expect(entries.slice(1)).toEqual([
      {
        kind: 'read',
        origin: 'session',
        target: {
          providerId: 'anthropic',
          ownerRef: CLAUDE_A,
          sessionHandle: { kind: 'session', sessionId: 'sess-a' },
        },
      },
      {
        kind: 'read',
        origin: 'session',
        target: {
          providerId: 'ollama-cloud',
          ownerRef: OLLAMA_KEY,
          credentialRef: { kind: 'provider-key', providerId: 'ollama-cloud' },
        },
      },
    ]);
  });

  it('lists enabled Ptah CLI Ollama Cloud agents under their own key, skipping disabled ones', async () => {
    const h = createHarness(THIRD_PARTY('openrouter'));
    h.agents.listAgents.mockResolvedValue([
      glmAgent('pc-glm'),
      glmAgent('pc-off', false),
    ]);

    const entries = await h.service.discoverTargets({});

    expect(h.owners.ownerForPtahCli).toHaveBeenCalledTimes(1);
    expect(h.owners.ownerForPtahCli).toHaveBeenCalledWith(
      'pc-glm',
      'ollama-cloud',
    );
    expect(entries[1]).toEqual({
      kind: 'read',
      origin: 'lane',
      target: {
        providerId: 'ollama-cloud',
        ownerRef: GLM_LANE,
        credentialRef: { kind: 'ollama-cloud-agent-key', ptahCliId: 'pc-glm' },
      },
    });
  });

  it('a throwing source drops only that source', async () => {
    const h = createHarness(THIRD_PARTY('openai-codex'));
    h.detection.detectAll.mockRejectedValue(new Error('PATH secret /home/x'));
    h.agents.listAgents.mockResolvedValue([glmAgent('pc-glm')]);
    h.owners.ownerForSession.mockRejectedValue(new Error('probe down'));

    const entries = await h.service.discoverTargets({ sessionIds: ['sess-a'] });

    expect(entries.map(ownerKeyOf)).toEqual([CODEX_A.key, GLM_LANE.key]);
    const dropped = h.logger.debug.mock.calls
      .filter(
        ([message]) => message === '[PlanLimitOwnerDiscovery] source dropped',
      )
      .map(([, meta]) => (meta as { source: string }).source);
    expect(dropped).toEqual(expect.arrayContaining(['detection', 'session']));
    expect(JSON.stringify(h.logger.debug.mock.calls)).not.toContain('/home/x');
  });

  it('a throwing selected-provider resolution still lists the other sources', async () => {
    const h = createHarness(CLAUDE_CLI);
    h.activeAuth.resolveActiveAuth.mockImplementation(() => {
      throw new Error('settings unreadable');
    });
    h.detection.detectAll.mockResolvedValue(detected('opencode'));

    const entries = await h.service.discoverTargets({});

    expect(entries.map(ownerKeyOf)).toEqual([OPENCODE.key]);
  });

  describe('Ollama Cloud keys through the real PlanUsageService, with no network', () => {
    function usageService(resolution: PlanCredentialResolution) {
      const credentials = { resolve: jest.fn(async () => resolution) };
      const usageLedger = {
        snapshotFor: jest.fn(),
        recordWindowEvidence: jest.fn(),
        recordOwnerEvidence: jest.fn(),
        clearProviderOwnerEvidence: jest.fn(),
        clearOwnerEvidenceByPattern: jest.fn(),
        removeProviderWindowEvidence: jest.fn(),
        removeAntigravityCliWindowEvidence: jest.fn(),
      };
      const service = new PlanUsageService(
        createMockLogger() as unknown as Logger,
        usageLedger,
        credentials,
        { readPlanUsage: jest.fn() } as never,
        { getUsage: jest.fn(), currentOwnerKey: jest.fn() } as never,
        Date.now,
        async () => ({
          status: 'no-usage-source',
          statusReason: 'cli-not-signed-in',
          windowSetEstablished: false,
          windows: [],
        }),
      );
      return { service, credentials, usageLedger };
    }

    it.each<[string, PlanCredentialResolution, string]>([
      [
        'missing',
        { kind: 'unavailable', status: 'unsupported-config' },
        'unsupported-config',
      ],
      [
        'placeholder',
        { kind: 'unavailable', status: 'unsupported-auth' },
        'unsupported-auth',
      ],
    ])(
      'a %s Glm key is still listed and reads %s',
      async (_name, resolution, status) => {
        const h = createHarness(THIRD_PARTY('openrouter'));
        h.owners.ownerForPtahCli.mockResolvedValue(GLM_NO_KEY);
        h.agents.listAgents.mockResolvedValue([glmAgent('pc-glm')]);
        const usage = usageService(resolution);

        const entries = await h.service.discoverTargets({});
        const lane = entries.find((entry) => entry.origin === 'lane');
        if (lane?.kind !== 'read') throw new Error('Glm lane not listed');
        const snapshot = await usage.service.getOwnerSnapshot(lane.target);

        expect(usage.credentials.resolve).toHaveBeenCalledWith({
          kind: 'ollama-cloud-agent-key',
          ptahCliId: 'pc-glm',
        });
        expect(snapshot.status).toBe(status);
        expect(snapshot.owner).toEqual(GLM_NO_KEY);
        expect(snapshot.windows).toEqual([]);
      },
    );
  });
});

describe('PlanLimitOwnerDiscoveryService API-key spend (issue #1583)', () => {
  const spend = (
    availability: ApiLaneSpend['availability'] = 'available',
  ): ApiLaneSpend => ({
    kind: 'api-spend',
    availability,
    revision: 0,
    asOf: 1,
    periods: null,
    cumulative: null,
    coverage: 'none',
    budget: null,
    creditEvidence: [],
  });
  const ledger = (result: ApiLaneSpend | Error = spend()) => ({
    readSpend: jest.fn(async () => {
      if (result instanceof Error) throw result;
      return result;
    }),
  });
  const codexAuth = (mode: 'api-key' | 'subscription' | undefined | Error) => ({
    getBillingMode: jest.fn(async () => {
      if (mode instanceof Error) throw mode;
      return mode;
    }),
  });

  it('separates Gemini session spend after rotation from the selected key and CLI plan', async () => {
    const laneSpend = ledger();
    const h = createHarness(THIRD_PARTY('gemini-api'), undefined, undefined, {
      laneSpend,
    });
    const launch = ref('gemini-api', 'credential', 'ab');
    const current = ref('gemini-api', 'credential', 'cd');
    h.owners.ownerForProviderKey.mockImplementation(async (id) =>
      id === 'gemini-api' ? current : GLM_NO_KEY,
    );
    h.detection.detectAll.mockResolvedValue(detected('antigravity'));
    h.ledger.sessionOwners.mockReturnValue({
      chat: { ownerKey: launch.key, modelScope: null },
    });
    h.ledger.knownOwners.mockReturnValue([launch]);
    const entries = await h.service.discoverTargets({ sessionIds: ['chat'] });
    expect(entries.map(ownerKeyOf)).toEqual([
      current.key,
      ANTIGRAVITY.key,
      launch.key,
    ]);
    expect(laneSpend.readSpend).toHaveBeenCalledTimes(2);
    expect(entries[1].kind).toBe('read');
    for (const owner of [current, launch]) {
      expect(entries.find((e) => ownerKeyOf(e) === owner.key)).toMatchObject({
        kind: 'known',
        snapshot: {
          owner: {
            key: owner.key,
            providerId: 'gemini-api',
            identityKind: 'credential',
          },
          status: 'available',
          windows: [],
          windowSetEstablished: false,
          apiKeyUsage: spend(),
        },
      });
      expect(laneSpend.readSpend).toHaveBeenCalledWith(owner.key);
    }
    expect(h.owners.ownerForSession).not.toHaveBeenCalled();
    expect(h.owners.ownerForProviderKey).toHaveBeenCalledTimes(2);
    expect(h.owners.ownerForProviderKey).toHaveBeenCalledWith('gemini-api');
    expect(h.owners.ownerForProviderKey).toHaveBeenCalledWith('ollama-cloud');
  });

  it('keeps a Gemini run key spend-only on read failure without consulting the current slot', async () => {
    const sentinel = 'spend-error-sentinel';
    const laneSpend = ledger(new Error(sentinel));
    const h = createHarness(
      THIRD_PARTY('antigravity-cli'),
      undefined,
      undefined,
      { laneSpend },
    );
    const launch = ref('gemini-api', 'credential', 'ef');
    const entries = await h.service.discoverTargets({
      ownerKeys: [launch.key],
    });
    expect(entries[1]).toMatchObject({
      kind: 'known',
      snapshot: {
        owner: { key: launch.key },
        status: 'unsupported-auth',
        windows: [],
      },
    });
    expect(h.owners.ownerForProviderKey.mock.calls).toEqual([['ollama-cloud']]);
    expect(JSON.stringify([entries, h.logger.debug.mock.calls])).not.toContain(
      sentinel,
    );
  });

  it('a direct Anthropic API key carries its recorded spend instead of unsupported-auth', async () => {
    const laneSpend = ledger();
    const h = createHarness(
      { authMethod: 'apiKey', providerId: 'anthropic' },
      undefined,
      undefined,
      { laneSpend },
    );

    const [first] = await h.service.discoverTargets({
      selectedProviderId: 'anthropic',
    });

    expect(laneSpend.readSpend).toHaveBeenCalledWith(CLAUDE_KEY.key);
    expect(first).toEqual({
      kind: 'known',
      origin: 'selected-provider',
      snapshot: {
        owner: CLAUDE_KEY,
        status: 'available',
        windowSetEstablished: false,
        windows: [],
        ownerEvidence: [],
        apiKeyUsage: spend(),
      },
    });
  });

  it('an unavailable spend ledger keeps unsupported-auth and still attaches the spend', async () => {
    const h = createHarness(
      { authMethod: 'apiKey', providerId: 'anthropic' },
      undefined,
      undefined,
      { laneSpend: ledger(spend('unavailable')) },
    );

    const [first] = await h.service.discoverTargets({
      selectedProviderId: 'anthropic',
    });

    expect(first.kind === 'known' && first.snapshot).toMatchObject({
      status: 'unsupported-auth',
      apiKeyUsage: { availability: 'unavailable' },
    });
  });

  it('a failed spend read keeps the plain unsupported-auth snapshot', async () => {
    const h = createHarness(
      { authMethod: 'apiKey', providerId: 'anthropic' },
      undefined,
      undefined,
      { laneSpend: ledger(new Error('storage')) },
    );

    const [first] = await h.service.discoverTargets({
      selectedProviderId: 'anthropic',
    });

    expect(first.kind === 'known' && first.snapshot.status).toBe(
      'unsupported-auth',
    );
    expect(
      first.kind === 'known' && first.snapshot.apiKeyUsage,
    ).toBeUndefined();
  });

  it('a Codex home signed in with an API key gets its spend and no plan read', async () => {
    const laneSpend = ledger();
    const auth = codexAuth('api-key');
    const h = createHarness(CLAUDE_CLI, undefined, undefined, {
      laneSpend,
      codexAuth: auth,
    });
    h.detection.detectAll.mockResolvedValue(detected('codex'));

    const entries = await h.service.discoverTargets({
      selectedProviderId: 'codex-api',
      ownerKeys: [CODEX_API.key],
    });

    expect(entries.map(providerOf)).toEqual(['codex-api', 'openai-codex']);
    expect(h.owners.resolveCodexHomeOwner).not.toHaveBeenCalled();
    expect(entries.filter((entry) => entry.kind === 'read')).toEqual([]);
    expect(laneSpend.readSpend).toHaveBeenCalledTimes(1);
    expect(laneSpend.readSpend).toHaveBeenCalledWith(CODEX_SPEND);
    expect(entries[0]).toEqual({
      kind: 'known',
      origin: 'selected-provider',
      spendOwnerKey: CODEX_SPEND,
      snapshot: {
        owner: CODEX_API,
        status: 'available',
        windowSetEstablished: false,
        windows: [],
        ownerEvidence: [],
        apiKeyUsage: spend(),
      },
    });
  });

  it('a ChatGPT-subscription Codex home is still plan-read with no spend attached', async () => {
    const laneSpend = ledger();
    const h = createHarness(CLAUDE_CLI, undefined, undefined, {
      laneSpend,
      codexAuth: codexAuth('subscription'),
    });

    const [first] = await h.service.discoverTargets({
      selectedProviderId: 'openai-codex',
    });

    expect(h.owners.resolveCodexHomeOwner).toHaveBeenCalled();
    expect(laneSpend.readSpend).not.toHaveBeenCalled();
    expect(first).toEqual({
      kind: 'read',
      origin: 'selected-provider',
      target: { providerId: 'openai-codex', ownerRef: CODEX_A },
    });
  });

  it.each([
    ['an undetermined sign-in', undefined],
    ['a failed sign-in check', new Error('sentinel-probe')],
  ] as const)(
    '%s keeps ChatGPT unavailable without reading quota or API spend',
    async (_label, mode) => {
      const laneSpend = ledger();
      const h = createHarness(CLAUDE_CLI, undefined, undefined, {
        laneSpend,
        codexAuth: codexAuth(mode),
      });

      const [first] = await h.service.discoverTargets({
        selectedProviderId: 'openai-codex',
      });

      expect(first).toMatchObject({
        kind: 'known',
        snapshot: { status: 'service-unavailable' },
      });
      expect(h.owners.resolveCodexHomeOwner).not.toHaveBeenCalled();
      expect(laneSpend.readSpend).not.toHaveBeenCalled();
      expect(JSON.stringify([first, h.logger.debug.mock.calls])).not.toContain(
        'sentinel-probe',
      );
    },
  );

  it('discovers API-only lane spend without reading the subscription home', async () => {
    const laneSpend = ledger();
    const auth = codexAuth('subscription');
    const h = createHarness(CLAUDE_CLI, undefined, undefined, {
      laneSpend,
      codexAuth: auth,
    });
    h.detection.detectAll.mockResolvedValue(detected('codex-api'));
    const entries = await h.service.discoverTargets({});
    expect(entries.filter((e) => providerOf(e) === 'codex-api')).toEqual([
      expect.objectContaining({
        kind: 'known',
        origin: 'lane',
        snapshot: expect.objectContaining({
          owner: CODEX_API,
          windows: [],
          apiKeyUsage: spend(),
        }),
      }),
    ]);
    expect(laneSpend.readSpend.mock.calls).toEqual([[CODEX_SPEND]]);
    expect(auth.getBillingMode).not.toHaveBeenCalled();
    expect(h.owners.resolveCodexHomeOwner).not.toHaveBeenCalled();
  });

  it('keeps the selected ChatGPT card separate from active API billing', async () => {
    const laneSpend = ledger();
    const h = createHarness(THIRD_PARTY('openai-codex'), undefined, undefined, {
      laneSpend,
      codexAuth: codexAuth('api-key'),
    });
    expect(
      await h.service.discoverSelectedProvider('openai-codex'),
    ).toMatchObject({
      entry: {
        kind: 'known',
        snapshot: { owner: CODEX_A, status: 'unsupported-auth' },
      },
    });
    expect(laneSpend.readSpend).not.toHaveBeenCalled();
    expect(h.owners.resolveCodexHomeOwner).not.toHaveBeenCalled();
  });

  it('matches only the local API home across session, evidence and requested keys', async () => {
    const laneSpend = ledger();
    const h = createHarness(THIRD_PARTY('openai-codex'), undefined, undefined, {
      laneSpend,
    });
    const other = ref('codex-api', 'unknown', 'ef');
    h.ledger.sessionOwners.mockReturnValue({
      local: { ownerKey: CODEX_API.key, modelScope: null },
      foreign: { ownerKey: other.key, modelScope: null },
    });
    h.ledger.knownOwners.mockReturnValue([CODEX_API, other]);
    const entries = await h.service.discoverTargets({
      sessionIds: ['local', 'foreign'],
      ownerKeys: [other.key, CODEX_API.key],
    });
    expect(entries.map(ownerKeyOf)).toEqual([CODEX_A.key, CODEX_API.key]);
    expect(entries[1]).toMatchObject({
      origin: 'session',
      snapshot: { apiKeyUsage: spend() },
    });
    expect(laneSpend.readSpend.mock.calls).toEqual([[CODEX_SPEND]]);
    expect(h.owners.ownerForSession).not.toHaveBeenCalled();
  });

  it('reads API history under the same home across account changes and ignores cached accounts', async () => {
    const laneSpend = ledger();
    const auth = codexAuth('subscription');
    const h = createHarness(CLAUDE_CLI, undefined, undefined, {
      laneSpend,
      codexAuth: auth,
    });
    for (const account of [CODEX_A, CODEX_B]) {
      h.owners.ownerForCodexHome.mockReturnValue(account);
      expect(
        await h.service.discoverSelectedProvider('codex-api'),
      ).toMatchObject({
        entry: {
          kind: 'known',
          spendOwnerKey: CODEX_SPEND,
          snapshot: { owner: CODEX_API, apiKeyUsage: spend() },
        },
      });
    }
    expect(laneSpend.readSpend.mock.calls).toEqual([
      [CODEX_SPEND],
      [CODEX_SPEND],
    ]);
    expect(auth.getBillingMode).not.toHaveBeenCalled();
    expect(h.owners.ownerForProviderKey).not.toHaveBeenCalled();
    expect(h.owners.ownerForCodexHome).not.toHaveBeenCalled();
  });

  it('resolves the API lane by home and the ChatGPT lane by account', async () => {
    const h = createHarness(CLAUDE_CLI);
    const lanes = new LaneOwnerResolver(h.logger as unknown as Logger, {
      ...h.owners,
      resolveClaudeCliOwner: jest.fn(),
    });
    expect(lanes.ownerForLane('codex', undefined, 'codex-api')).toEqual(
      CODEX_API,
    );
    expect(
      await lanes.resolveOwnerForLane('codex', undefined, 'codex-api'),
    ).toEqual(CODEX_API);
    expect(h.owners.resolveCodexHomeOwner).not.toHaveBeenCalled();
    expect(
      await lanes.resolveOwnerForLane('codex', undefined, 'openai-codex'),
    ).toEqual(CODEX_A);
  });
});
