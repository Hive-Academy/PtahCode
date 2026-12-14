/**
 * PlanLimitsSnapshotService (TASK_2026_596, Component 12).
 *
 * The handler spec drives the RPC surface through this service; these cases
 * pin what only the service owns: the push repeats the last request's scope
 * without a refresh, the provider lookup picks the selected-provider owner,
 * and a failed read still lists its owner without quoting the error.
 */

// The cli-agent-runtime barrel (plan-limit discovery tokens) reaches the
// workspace-intelligence tree-sitter loader, whose `wasm-bundle-dir` reads
// `import.meta.url` (unparseable under CommonJS ts-jest). Nothing here parses.
jest.mock('../../../../workspace-intelligence/src/ast/wasm-bundle-dir', () => ({
  BUNDLE_DIR: '',
  resolveWasmPath: (filename: string) => filename,
}));
import 'reflect-metadata';

import type { Logger } from '@ptah-extension/vscode-core';
import type { PlanOwnerTarget } from '@ptah-extension/auth-providers';
import type {
  DiscoveredPlanOwner,
  SelectedProviderDiscovery,
} from '@ptah-extension/cli-agent-runtime';
import type {
  PlanLimitOwnerSnapshot,
  PlanLimitSessionOwner,
  QuotaOwnerRef,
  SessionRuntimeIdentity,
} from '@ptah-extension/shared';
import {
  MESSAGE_TYPES,
  SessionId,
  SLOW_LIMIT_LOOKUP_DEADLINE_MS,
} from '@ptah-extension/shared';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';

import { PLAN_LIMITS_PUSH_BOUND_MS, PLAN_LIMITS_PUSH_DELAY_MS, PlanLimitsBroadcaster } from '../handlers/plan-limits-broadcaster';
import { PlanLimitsSnapshotService, type PlanLimitsLedgerReader } from './plan-limits-snapshot.service';

const CODEX: QuotaOwnerRef = {
  key: 'openai-codex#cli-store:a1',
  providerId: 'openai-codex',
  identityKind: 'cli-store',
  label: 'Codex account',
};
const CODEX_API: QuotaOwnerRef = {
  key: 'codex-api#unknown:1111111111111111',
  providerId: 'codex-api',
  identityKind: 'unknown',
  label: 'Codex API',
};
const SPEND_KEY = 'openai-codex#unknown:1111111111111111';
const OLLAMA: QuotaOwnerRef = {
  key: 'ollama-cloud#credential:b2',
  providerId: 'ollama-cloud',
  identityKind: 'credential',
  label: 'Ollama Cloud key',
};
const OPENCODE: QuotaOwnerRef = {
  key: 'opencode#cli-store:c3',
  providerId: 'opencode',
  identityKind: 'cli-store',
  label: 'OpenCode account',
};

function available(owner: QuotaOwnerRef): PlanLimitOwnerSnapshot {
  return {
    owner,
    status: 'available',
    windowSetEstablished: true,
    windows: [],
    ownerEvidence: [],
  };
}

function build(
  metadata?: {
    get(sessionId: string): Promise<{
      codexExecution?: SessionRuntimeIdentity;
      providerSessionExecution?: SessionRuntimeIdentity;
    } | null>;
  },
  ownerResolver?: {
    ownerForCodexHome(home?: string): QuotaOwnerRef;
    ownerForCodexApiHome?(home?: string): QuotaOwnerRef;
    codexApiSpendOwnerKey?(home?: string): string;
  },
  sessionOwners: Record<string, PlanLimitSessionOwner> = {},
  decisionModel?: { getSelection(): { readonly kind: string } },
) {
  const logger: MockLogger = createMockLogger();
  const discoverTargets = jest.fn<Promise<DiscoveredPlanOwner[]>, [unknown, number?]>(
    async () => [],
  );
  const discoverSelectedProvider = jest.fn(
    async (providerId: string): Promise<SelectedProviderDiscovery> => ({
      kind: 'owner',
      entry: (await discoverTargets({ selectedProviderId: providerId })).find(
        (entry) => entry.origin === 'selected-provider',
      ),
    }),
  );
  const getOwnerSnapshot = jest.fn<
    Promise<PlanLimitOwnerSnapshot>,
    [PlanOwnerTarget, unknown]
  >(async (target) => available(target.ownerRef));
  const snapshotFor = jest.fn<ReturnType<PlanLimitsLedgerReader['snapshotFor']>, [string]>();
  const service = new PlanLimitsSnapshotService(
    logger as unknown as Logger,
    { discoverTargets, discoverSelectedProvider },
    { getOwnerSnapshot },
    {
      snapshotFor,
      sessionOwners: jest.fn(() => sessionOwners),
    },
    metadata,
    ownerResolver && {
      ownerForCodexApiHome: () => CODEX_API,
      codexApiSpendOwnerKey: () => SPEND_KEY,
      ...ownerResolver,
    },
    decisionModel,
  );
  return {
    service,
    snapshotFor,
    discoverTargets,
    discoverSelectedProvider,
    getOwnerSnapshot,
    logger,
  };
}

describe('PlanLimitsSnapshotService', () => {
  it.each(['owner-key', 'active-evidence'] as const)('marks %s snapshots as ledger-only', async origin => {
    const s = build();
    s.discoverTargets.mockResolvedValue([{ kind: 'known', origin, snapshot: available(OLLAMA) }]);
    expect((await s.service.snapshot({})).owners).toEqual([{ ...available(OLLAMA), configured: false }]);
  });

  it('serves a same-scope pull from the TTL cache and logs its path', async () => {
    const s = build();
    const first = await s.service.snapshot({ providerId: 'openai-codex' });
    const second = await s.service.snapshot({ providerId: 'openai-codex' });
    expect(second).toBe(first);
    expect(s.discoverTargets).toHaveBeenCalledTimes(1);
    expect(s.logger.debug).toHaveBeenLastCalledWith(
      '[PlanLimitsSnapshot] snapshot served',
      expect.objectContaining({ source: 'pull', path: 'ttl-cache', durationMs: expect.any(Number) }),
    );
  });

  it('assembles again when the 30 second TTL expires', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
    try {
      const s = build();
      await s.service.snapshot({});
      jest.setSystemTime(new Date('2026-01-01T00:00:30Z'));
      await s.service.snapshot({});
      expect(s.discoverTargets).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('discovers again when the decision kind changes inside the cache lifetime', async () => {
    let kind = 'unset';
    const s = build(undefined, undefined, {}, { getSelection: () => ({ kind }) });
    await s.service.snapshot({});
    kind = 'ollama-cloud';
    await s.service.snapshot({});
    expect(s.discoverTargets).toHaveBeenCalledTimes(2);
  });

  it('does not join an in-flight pull for a different decision kind', async () => {
    let kind = 'unset';
    const s = build(undefined, undefined, {}, { getSelection: () => ({ kind }) });
    const first = s.service.snapshot({});
    kind = 'ollama-cloud';
    await Promise.all([first, s.service.snapshot({})]);
    expect(s.discoverTargets).toHaveBeenCalledTimes(2);
  });

  it('keeps cached snapshots separate by scope', async () => {
    const s = build();
    await s.service.snapshot({ providerId: 'openai-codex' });
    await s.service.snapshot({ providerId: 'ollama-cloud' });
    expect(s.discoverTargets).toHaveBeenCalledTimes(2);
  });

  it('bypasses the cache on refresh and replaces the complete entry', async () => {
    const s = build();
    const first = await s.service.snapshot({});
    const refreshed = await s.service.snapshot({ refresh: true });
    const cached = await s.service.snapshot({});
    expect(refreshed).not.toBe(first);
    expect(cached).toBe(refreshed);
    expect(s.discoverTargets).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer refresh cached when an older pull settles later', async () => {
    const s = build();
    let release!: (rows: DiscoveredPlanOwner[]) => void;
    s.discoverTargets.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const older = s.service.snapshot({});
    const refreshed = await s.service.snapshot({ refresh: true });
    release([]);
    expect(await older).not.toBe(refreshed);
    expect(await s.service.snapshot({})).toBe(refreshed);
    expect(s.discoverTargets).toHaveBeenCalledTimes(2);
  });

  it('does not cache a snapshot when an owner read times out', async () => {
    jest.useFakeTimers();
    try {
      const s = build();
      s.discoverTargets.mockResolvedValue([
        { kind: 'read', origin: 'lane', target: { providerId: 'ollama-cloud', ownerRef: OLLAMA } },
      ]);
      s.getOwnerSnapshot.mockImplementationOnce(() => new Promise(() => undefined));
      const first = s.service.snapshot({});
      // Ollama Cloud holds the slow deadline, because its own endpoints allow
      // 5 s each; the read is cut only after that.
      await jest.advanceTimersByTimeAsync(SLOW_LIMIT_LOOKUP_DEADLINE_MS);
      await expect(first).resolves.toMatchObject({ owners: [{ status: 'service-unavailable' }] });
      await expect(s.service.snapshot({})).resolves.toMatchObject({ owners: [{ status: 'available' }] });
      expect(s.discoverTargets).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not cache a snapshot when an owner read throws', async () => {
    const s = build();
    s.discoverTargets.mockResolvedValue([
      { kind: 'read', origin: 'lane', target: { providerId: 'ollama-cloud', ownerRef: OLLAMA } },
    ]);
    s.getOwnerSnapshot.mockRejectedValueOnce(new Error('read failed'));
    await expect(s.service.snapshot({})).resolves.toMatchObject({ owners: [{ status: 'service-unavailable' }] });
    await expect(s.service.snapshot({})).resolves.toMatchObject({ owners: [{ status: 'available' }] });
    expect(s.discoverTargets).toHaveBeenCalledTimes(2);
  });

  it('does not cache incomplete discovery or serve an earlier complete entry after it', async () => {
    const s = build();
    const incomplete = Object.assign([] as DiscoveredPlanOwner[], { discoveryIncomplete: true });
    await s.service.snapshot({});
    s.discoverTargets.mockResolvedValueOnce(incomplete).mockResolvedValueOnce([
      { kind: 'known', origin: 'configured-provider', snapshot: available(OLLAMA) },
    ]);
    await expect(s.service.snapshot({ refresh: true })).resolves.toMatchObject({ discoveryIncomplete: true });
    await expect(s.service.snapshot({})).resolves.toMatchObject({
      discoveryIncomplete: false, owners: [available(OLLAMA)],
    });
    expect(s.discoverTargets).toHaveBeenCalledTimes(3);
  });

  it('does not cache a rejected assembly', async () => {
    const s = build();
    s.discoverTargets.mockRejectedValueOnce(new Error('discovery down'));
    await expect(s.service.snapshot({})).rejects.toThrow('discovery down');
    await s.service.snapshot({});
    expect(s.discoverTargets).toHaveBeenCalledTimes(2);
  });

  it('shares one cache entry between two orders of the same scope', async () => {
    const s = build();
    await s.service.snapshot({ sessionIds: ['b', 'a'], ownerKeys: ['y', 'x'] });
    await s.service.snapshot({ sessionIds: ['a', 'b'], ownerKeys: ['x', 'y'] });
    expect(s.discoverTargets).toHaveBeenCalledTimes(1);
  });

  it('evicts the least recent scope after 32 cached scopes', async () => {
    const s = build();
    await s.service.snapshot({ sessionIds: ['s0'] });
    await s.service.snapshot({ sessionIds: ['s1'] });
    for (let i = 2; i < 32; i += 1) await s.service.snapshot({ sessionIds: [`s${i}`] });
    await s.service.snapshot({ sessionIds: ['s0'] }); // hit: s0 becomes the most recent
    await s.service.snapshot({ sessionIds: ['s32'] }); // evicts s1
    expect(s.discoverTargets).toHaveBeenCalledTimes(33);
    await s.service.snapshot({ sessionIds: ['s0'] });
    expect(s.discoverTargets).toHaveBeenCalledTimes(33);
    await s.service.snapshot({ sessionIds: ['s1'] });
    expect(s.discoverTargets).toHaveBeenCalledTimes(34);
  });

  it('shares normalized scopes in flight and forces a separate refresh', async () => {
    const s = build();
    let release!: (rows: DiscoveredPlanOwner[]) => void;
    s.discoverTargets.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const first = s.service.snapshot({ sessionIds: ['b', 'a'], ownerKeys: ['x'] });
    const second = s.service.snapshot({ sessionIds: ['a', 'b'], ownerKeys: ['x'] });
    expect(s.discoverTargets).toHaveBeenCalledTimes(1);
    release([]);
    const firstResult = await first;
    expect(firstResult).toBe(await second);
    expect(firstResult).toEqual({ generatedAt: expect.any(Number), owners: [], discoveryIncomplete: false, sessionOwners: {
      a: { ownerKey: null, modelScope: null }, b: { ownerKey: null, modelScope: null },
    } });
    const served = s.logger.debug.mock.calls.filter(([message]) => message === '[PlanLimitsSnapshot] snapshot served');
    expect(served).toHaveLength(2);
    expect(served.map(([, payload]) => payload)).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'pull', path: 'assembled', scopeId: expect.stringMatching(/^[a-f0-9]{8}$/), sessionCount: 2, ownerKeyCount: 1, discoveryMs: expect.any(Number), readsMs: expect.any(Number) }),
      expect.objectContaining({ source: 'pull', path: 'joined', durationMs: expect.any(Number) }),
    ]));
    expect(JSON.stringify(served)).not.toMatch(/"[abx]"/);
    await s.service.snapshot({ sessionIds: ['b', 'a'], ownerKeys: ['x'], refresh: true });
    expect(s.discoverTargets).toHaveBeenCalledTimes(2);
  });
  it('rejects every joined caller with the shared assemble error and logs no served line', async () => {
    const s = build();
    s.discoverTargets.mockRejectedValueOnce(new Error('discovery down'));
    const first = s.service.snapshot({ sessionIds: ['a'] });
    const second = s.service.snapshot({ sessionIds: ['a'] });
    await expect(first).rejects.toThrow('discovery down');
    await expect(second).rejects.toThrow('discovery down');
    expect(s.discoverTargets).toHaveBeenCalledTimes(1);
    const served = s.logger.debug.mock.calls.filter(([message]) => message === '[PlanLimitsSnapshot] snapshot served');
    expect(served).toHaveLength(0);
  });
  it('logs a push with the last scope and no raw owner key', async () => {
    const s = build();
    await s.service.snapshot({ providerId: 'openai-codex', sessionIds: ['private-session'], ownerKeys: ['private-owner'] });
    const result = await s.service.currentSnapshot();
    expect(result).toEqual({ generatedAt: expect.any(Number), owners: [], discoveryIncomplete: false, sessionOwners: {
      'private-session': { ownerKey: null, modelScope: null },
    } });
    const served = s.logger.debug.mock.calls.filter(([message]) => message === '[PlanLimitsSnapshot] snapshot served');
    expect(served).toHaveLength(2);
    expect(served[1][1]).toEqual(expect.objectContaining({ source: 'push', path: 'assembled', refresh: false, hasProvider: true, sessionCount: 1, ownerKeyCount: 1, pushes: 1 }));
    expect(s.discoverTargets).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(served)).not.toMatch(/private-session|private-owner/);
  });
  it('links an ambient-only native home to its unknown owner and isolates other homes', async () => {
    const nativeId = SessionId.from('12345678-1234-4234-8234-123456789abc');
    const otherId = SessionId.from('22345678-1234-4234-8234-123456789abc');
    const ambientOwner: QuotaOwnerRef = {
      key: 'openai-codex#unknown:1111111111111111', providerId: 'openai-codex',
      identityKind: 'unknown', label: 'Codex (owner unknown)',
    };
    const otherOwner: QuotaOwnerRef = { ...ambientOwner,
      key: 'openai-codex#unknown:2222222222222222' };
    const metadata = { get: jest.fn(async (sessionId: string) => ({
      codexExecution: {
        version: 1 as const, sessionId: SessionId.from(sessionId),
        runtime: 'codex-app-server' as const,
        providerId: 'openai-codex', workspaceId: '/work',
        codex: { normalizedHome: sessionId === nativeId
          ? '/home/codex/.' : '/home/other' },
      },
    })) };
    const ownerResolver = { ownerForCodexHome: jest.fn((home?: string) =>
      home === '/home/codex/.' ? ambientOwner : otherOwner,
    ) };
    const s = build(metadata, ownerResolver);
    // No provider_account rows or ledger links: discovery still has the native
    // home owner returned by the same account usage reader.
    s.discoverTargets.mockResolvedValue([
      { kind: 'known', origin: 'selected-provider', snapshot: available(ambientOwner) },
    ]);
    await expect(s.service.snapshot({ sessionIds: [nativeId, otherId] }))
      .resolves.toMatchObject({ sessionOwners: {
        [nativeId]: { ownerKey: ambientOwner.key },
        [otherId]: { ownerKey: null },
      } });
  });

  it('uses only the Gemini credential bound to that session, including after rotation and refresh', async () => {
    const id = SessionId.from('32345678-1234-4234-8234-123456789abc');
    const other = SessionId.from('42345678-1234-4234-8234-123456789abc');
    const cli: QuotaOwnerRef = {
      key: 'antigravity#cli-store:d4', providerId: 'antigravity',
      identityKind: 'cli-store', label: 'Antigravity',
    };
    const launch: QuotaOwnerRef = {
      key: 'gemini-api#credential:11', providerId: 'gemini-api',
      identityKind: 'credential', label: 'Gemini',
    };
    const replacement = { ...launch, key: 'gemini-api#credential:22' };
    const metadata = { get: jest.fn(async (sessionId: string) => ({
      providerSessionExecution: {
        version: 1 as const, sessionId: SessionId.from(sessionId),
        runtime: 'provider-session' as const, providerId: 'gemini-api', workspaceId: '/work',
        providerSession: { profile: 'antigravity' as const },
      },
    })) };
    const s = build(metadata, undefined, { [id]: { ownerKey: launch.key, modelScope: null } });
    const entries: DiscoveredPlanOwner[] = [
      { kind: 'read', origin: 'cli-store', target: { providerId: 'antigravity', ownerRef: cli } },
      { kind: 'known', origin: 'selected-provider', snapshot: available(replacement) },
    ];
    s.discoverTargets.mockResolvedValueOnce([
      ...entries, { kind: 'known', origin: 'lane', snapshot: available(launch) },
    ]).mockResolvedValue(entries);
    const scope = { providerId: 'gemini-api', sessionIds: [id, other], ownerKeys: [replacement.key] };
    await expect(s.service.snapshot(scope)).resolves.toMatchObject({ sessionOwners: {
      [id]: { ownerKey: launch.key }, [other]: { ownerKey: null },
    } });
    await expect(s.service.snapshot({ ...scope, refresh: true })).resolves.toMatchObject({
      sessionOwners: { [id]: { ownerKey: null }, [other]: { ownerKey: null } },
    });
    expect(s.getOwnerSnapshot).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ refresh: false }));
  });

  it('forces refresh only for the requested session’s exact home among Codex owners', async () => {
    const other = { ...CODEX, key: 'openai-codex#cli-store:b2' };
    const s = build(undefined, undefined, {
      requested: { ownerKey: CODEX.key, modelScope: null },
      unrelated: { ownerKey: other.key, modelScope: null },
    });
    s.discoverTargets.mockResolvedValue([
      { kind: 'read', origin: 'lane', target: { providerId: CODEX.providerId, ownerRef: other } },
      { kind: 'read', origin: 'selected-provider', target: { providerId: CODEX.providerId, ownerRef: CODEX } },
    ]);
    await s.service.snapshot({ providerId: 'openai-codex', sessionIds: ['requested'], refresh: true });
    expect(s.getOwnerSnapshot.mock.calls.map(([, options]) => options)).toEqual([
      expect.objectContaining({ refresh: false }), expect.objectContaining({ refresh: true }),
    ]);
  });

  it('rejects a CLI discovery for an API lookup without reading its plan', async () => {
    const s = build();
    s.discoverTargets.mockResolvedValue([
      { kind: 'read', origin: 'selected-provider', target: { providerId: CODEX.providerId, ownerRef: CODEX } },
    ]);
    await expect(s.service.ownerSnapshotForProvider('codex-api', true)).resolves.toEqual({ kind: 'no-owner' });
    expect(s.getOwnerSnapshot).not.toHaveBeenCalled();
  });

  it('separates ChatGPT and API sessions on the same home and rejects mismatched session ids', async () => {
    const api = SessionId.from('32345678-1234-4234-8234-123456789abc');
    const chat = SessionId.from('42345678-1234-4234-8234-123456789abc');
    const wrong = SessionId.from('52345678-1234-4234-8234-123456789abc');
    const s = build({ get: async (id) => ({ codexExecution: {
      version: 1, sessionId: id === chat ? chat : api, runtime: 'codex-app-server',
      providerId: id === chat ? 'openai-codex' : 'codex-api', workspaceId: '/work',
      codex: { normalizedHome: '/home/codex' },
    } }) }, { ownerForCodexHome: () => CODEX });
    const spend: PlanLimitOwnerSnapshot = {
      ...available(CODEX_API), windowSetEstablished: false,
      apiKeyUsage: { kind: 'api-spend', availability: 'unavailable', revision: 0, asOf: 0,
        periods: null, cumulative: null, coverage: 'none', budget: null, creditEvidence: [] },
    };
    s.discoverTargets.mockResolvedValueOnce([
      { kind: 'known', origin: 'selected-provider', snapshot: spend, spendOwnerKey: SPEND_KEY },
      { kind: 'known', origin: 'lane', snapshot: available(CODEX) },
    ]).mockResolvedValue([{ kind: 'known', origin: 'selected-provider', snapshot: available(CODEX) }]);
    const sessionIds = [api, chat, wrong];
    await expect(s.service.snapshot({ sessionIds })).resolves.toMatchObject({ sessionOwners: {
      [api]: { ownerKey: CODEX_API.key }, [chat]: { ownerKey: CODEX.key }, [wrong]: { ownerKey: null },
    } });
    await expect(s.service.snapshot({ sessionIds, refresh: true })).resolves.toMatchObject({ sessionOwners: {
      [api]: { ownerKey: null }, [chat]: { ownerKey: CODEX.key }, [wrong]: { ownerKey: null },
    } });
    s.discoverTargets.mockResolvedValue([
      { kind: 'known', origin: 'selected-provider', snapshot: { ...spend, owner: CODEX } },
    ]);
    await expect(s.service.ownerSnapshotForProvider('codex-api', true)).resolves.toEqual({ kind: 'no-owner' });
    await expect(s.service.ownerSnapshotForProvider('openai-codex', true)).resolves.toEqual({ kind: 'no-owner' });
    await expect(s.service.snapshot({ sessionIds, refresh: true })).resolves.toMatchObject({ sessionOwners: {
      [api]: { ownerKey: null }, [chat]: { ownerKey: null },
    } });
  });

  it('prefers the API display owner and scopes legacy spend matches to known API entries', async () => {
    const id = SessionId.from('32345678-1234-4234-8234-123456789abc');
    const home = '/home/codex';
    const resolver = {
      ownerForCodexHome: jest.fn(() => CODEX),
      ownerForCodexApiHome: jest.fn(() => CODEX_API),
      codexApiSpendOwnerKey: jest.fn(() => SPEND_KEY),
    };
    const s = build({ get: async () => ({ codexExecution: {
      version: 1, sessionId: id, runtime: 'codex-app-server', providerId: 'codex-api',
      workspaceId: '/work', codex: { normalizedHome: home },
    } }) }, resolver, { [id]: { ownerKey: SPEND_KEY, modelScope: null } });
    const collision: DiscoveredPlanOwner = {
      kind: 'known', origin: 'lane', spendOwnerKey: SPEND_KEY,
      snapshot: available({ ...CODEX, identityKind: 'unknown', key: SPEND_KEY }),
    };
    const other = { ...CODEX_API, key: 'codex-api#unknown:2222222222222222' };
    const alias: DiscoveredPlanOwner = {
      kind: 'known', origin: 'lane', spendOwnerKey: SPEND_KEY, snapshot: available(other),
    };
    const exact: DiscoveredPlanOwner = {
      kind: 'known', origin: 'selected-provider',
      snapshot: { ...available(CODEX_API), status: 'unsupported-auth', windowSetEstablished: false },
    };
    const request = { providerId: 'codex-api', sessionIds: [id], refresh: true };
    s.discoverTargets.mockResolvedValue([collision, alias, exact]);
    await expect(s.service.snapshot(request)).resolves.toMatchObject({
      owners: [collision.snapshot, alias.snapshot, exact.snapshot],
      sessionOwners: { [id]: { ownerKey: CODEX_API.key } },
    });
    await expect(s.service.ownerSnapshotForProvider('codex-api', true))
      .resolves.toEqual({ kind: 'snapshot', snapshot: exact.snapshot });
    s.discoverTargets.mockResolvedValue([collision, alias]);
    await expect(s.service.snapshot(request)).resolves.toMatchObject({
      sessionOwners: { [id]: { ownerKey: other.key } },
    });
    s.discoverTargets.mockResolvedValue([collision, { ...alias, spendOwnerKey: 'other-home' }]);
    await expect(s.service.snapshot(request)).resolves.toMatchObject({
      sessionOwners: { [id]: { ownerKey: null } },
    });
    expect(resolver.ownerForCodexApiHome).toHaveBeenCalledWith(home);
    expect(resolver.codexApiSpendOwnerKey).toHaveBeenCalledWith(home);
    expect(resolver.ownerForCodexHome).not.toHaveBeenCalled();
    expect(s.getOwnerSnapshot).not.toHaveBeenCalled();
  });

  it('keeps API owner lookup errors out of snapshots and logs', async () => {
    const id = SessionId.from('32345678-1234-4234-8234-123456789abc');
    const sentinel = 'SENTINEL_PRIVATE_VALUE';
    const s = build({ get: async () => ({ codexExecution: {
      version: 1, sessionId: id, runtime: 'codex-app-server', providerId: 'codex-api',
      workspaceId: '/work', codex: { normalizedHome: '/home/codex' },
    } }) }, {
      ownerForCodexHome: () => CODEX,
      ownerForCodexApiHome: () => { throw new Error(sentinel); },
    });
    const result = await s.service.snapshot({ sessionIds: [id] });
    expect(result.sessionOwners[id].ownerKey).toBeNull();
    expect(JSON.stringify([result, s.logger.warn.mock.calls, s.logger.debug.mock.calls])).not.toContain(sentinel);
  });

  it('binds a provider-session (Antigravity) session to its listed CLI account (issue #1459)', async () => {
    const agyId = SessionId.from('32345678-1234-4234-8234-123456789abc');
    const antigravity: QuotaOwnerRef = {
      key: 'antigravity#cli-store:d4', providerId: 'antigravity',
      identityKind: 'cli-store', label: 'Antigravity CLI login',
    };
    const metadata = { get: jest.fn(async (sessionId: string) => ({
      providerSessionExecution: {
        version: 1 as const, sessionId: SessionId.from(sessionId),
        runtime: 'provider-session' as const,
        providerId: 'antigravity-cli', workspaceId: '/work',
        providerSession: { profile: 'antigravity' as const },
      },
    })) };
    const s = build(metadata, { ownerForCodexHome: jest.fn(() => CODEX) });
    s.discoverTargets.mockResolvedValue([
      { kind: 'known', origin: 'selected-provider', snapshot: available(CODEX) },
      { kind: 'known', origin: 'cli-store', snapshot: available(antigravity) },
    ]);
    await expect(s.service.snapshot({ sessionIds: [agyId] }))
      .resolves.toMatchObject({ sessionOwners: {
        [agyId]: { ownerKey: antigravity.key, modelScope: null },
      } });
  });

  it('leaves a provider-session session unresolved when its provider has no listed owner', async () => {
    const agyId = SessionId.from('42345678-1234-4234-8234-123456789abc');
    const metadata = { get: jest.fn(async (sessionId: string) => ({
      providerSessionExecution: {
        version: 1 as const, sessionId: SessionId.from(sessionId),
        runtime: 'provider-session' as const,
        providerId: 'antigravity-cli', workspaceId: '/work',
        providerSession: { profile: 'antigravity' as const },
      },
    })) };
    const s = build(metadata, { ownerForCodexHome: jest.fn(() => CODEX) });
    s.discoverTargets.mockResolvedValue([
      { kind: 'known', origin: 'selected-provider', snapshot: available(CODEX) },
    ]);
    await expect(s.service.snapshot({ sessionIds: [agyId] }))
      .resolves.toMatchObject({ sessionOwners: { [agyId]: { ownerKey: null } } });
  });

  it('warns when native metadata lookup fails and leaves the session unresolved', async () => {
    const metadata = { get: jest.fn()
      .mockRejectedValueOnce(new Error('metadata unavailable'))
      .mockResolvedValue(null) };
    const s = build(metadata, { ownerForCodexHome: jest.fn(() => CODEX) });
    await expect(s.service.snapshot({ sessionIds: ['native-session'] }))
      .resolves.toMatchObject({ sessionOwners: {
        'native-session': { ownerKey: null },
      } });
    expect(s.logger.warn).toHaveBeenCalledWith(
      '[PlanLimitsSnapshot] native session owner lookup failed',
      { errorName: 'Error' },
    );
    await s.service.snapshot({ sessionIds: ['native-session'] });
    expect(metadata.get).toHaveBeenCalledTimes(2);
  });

  it('links only a persisted native Codex session on the discovered home to its plan owner', async () => {
    const nativeId = SessionId.from('12345678-1234-4234-8234-123456789abc');
    const claudeId = 'claude-session';
    const metadata = { get: jest.fn(async (id: string) => id === nativeId
      ? { codexExecution: {
          version: 1 as const, sessionId: nativeId, runtime: 'codex-app-server' as const,
          providerId: 'openai-codex', workspaceId: '/work',
          codex: { normalizedHome: '/home/codex' },
        } }
      : null) };
    const ownerResolver = { ownerForCodexHome: jest.fn((home?: string) =>
      home === '/home/codex' ? CODEX : OLLAMA,
    ) };
    const s = build(metadata, ownerResolver);
    s.discoverTargets.mockResolvedValue([
      { kind: 'known', origin: 'selected-provider', snapshot: available(CODEX) },
    ]);
    await expect(s.service.snapshot({ sessionIds: [nativeId, claudeId] }))
      .resolves.toMatchObject({ sessionOwners: {
        [nativeId]: { ownerKey: CODEX.key, modelScope: null },
        [claudeId]: { ownerKey: null, modelScope: null },
      } });
    expect(ownerResolver.ownerForCodexHome).toHaveBeenCalledWith('/home/codex');
  });

  it('looks up native session owners in parallel, not one session at a time (TASK startup-rpc-timeouts)', async () => {
    const releases: Record<string, () => void> = {};
    const started: string[] = [];
    const metadata = {
      get: jest.fn((sessionId: string) => {
        started.push(sessionId);
        return new Promise<null>((resolve) => {
          releases[sessionId] = () => resolve(null);
        });
      }),
    };
    const s = build(metadata, { ownerForCodexHome: jest.fn(() => CODEX) });
    const pending = s.service.snapshot({ sessionIds: ['s-a', 's-b', 's-c'] });

    // All three lookups must be in flight before any of them settles — a
    // sequential `for` loop would only have started the first.
    await Promise.resolve();
    await Promise.resolve();
    expect(started.sort()).toEqual(['s-a', 's-b', 's-c']);

    Object.values(releases).forEach((release) => release());
    await expect(pending).resolves.toMatchObject({ sessionOwners: {
      's-a': { ownerKey: null },
      's-b': { ownerKey: null },
      's-c': { ownerKey: null },
    } });
  });

  it('caps a hung native session lookup by the remaining snapshot budget instead of hanging forever', async () => {
    jest.useFakeTimers();
    try {
      const metadata = {
        get: jest.fn(
          () =>
            new Promise<{
              codexExecution?: SessionRuntimeIdentity;
              providerSessionExecution?: SessionRuntimeIdentity;
            } | null>(() => undefined),
        ),
      };
      const s = build(metadata, { ownerForCodexHome: jest.fn(() => CODEX) });

      s.discoverTargets.mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve([]), 6_000)),
      );
      const request = { sessionIds: ['stuck-session', 'another-stuck-session'] };
      const pending = s.service.snapshot(request);
      await jest.advanceTimersByTimeAsync(6_000);
      expect(metadata.get).toHaveBeenCalledTimes(2);
      expect(jest.getTimerCount()).toBe(1);
      await jest.advanceTimersByTimeAsync(18_000);

      await expect(pending).resolves.toMatchObject({ sessionOwners: {
        'stuck-session': { ownerKey: null },
        'another-stuck-session': { ownerKey: null },
      } });
      expect(s.logger.warn).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);

      metadata.get.mockResolvedValue(null);
      await s.service.snapshot(request);
      expect(metadata.get).toHaveBeenCalledTimes(4);
    } finally {
      jest.useRealTimers();
    }
  });

  it('looks up a duplicate session id only once', async () => {
    const metadata = { get: jest.fn(async () => null) };
    const s = build(metadata, { ownerForCodexHome: jest.fn(() => CODEX) });

    await s.service.snapshot({ sessionIds: ['dup-session', 'dup-session'] });

    expect(metadata.get).toHaveBeenCalledTimes(1);
  });

  it('marks the snapshot non-cacheable when the session-owner budget is already spent (TASK startup-rpc-timeouts)', async () => {
    jest.useFakeTimers();
    try {
      const metadata = { get: jest.fn(async () => null) };
      const s = build(metadata, { ownerForCodexHome: jest.fn(() => CODEX) });
      // Discovery alone consumes the entire 24 s snapshot budget, so
      // `sessionOwners()` starts with no time left for its own lookups.
      s.discoverTargets.mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve([]), 24_000)),
      );

      const pending = s.service.snapshot({ sessionIds: ['late-session'] });
      await jest.advanceTimersByTimeAsync(24_000);
      await expect(pending).resolves.toMatchObject({ sessionOwners: {
        'late-session': { ownerKey: null },
      } });
      expect(metadata.get).not.toHaveBeenCalled();

      // A second, non-refresh call for the same scope must NOT reuse that
      // degraded snapshot — the first owed a session-owner lookup it never
      // got to make.
      s.discoverTargets.mockResolvedValue([]);
      await s.service.snapshot({ sessionIds: ['late-session'] });
      expect(s.discoverTargets).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('passes an incomplete discovery marker to the client snapshot', async () => {
    const s = build();
    s.discoverTargets.mockResolvedValue(
      Object.assign([] as DiscoveredPlanOwner[], { discoveryIncomplete: true }),
    );
    await expect(s.service.snapshot({})).resolves.toMatchObject({
      discoveryIncomplete: true,
    });
  });

  it('pushes with the scope of the last request and never refreshes', async () => {
    const s = build();
    s.discoverTargets.mockResolvedValue([
      {
        kind: 'read',
        origin: 'selected-provider',
        target: { providerId: 'openai-codex', ownerRef: CODEX },
      },
    ]);

    await s.service.snapshot({
      providerId: 'openai-codex',
      sessionIds: ['s-1'],
      ownerKeys: [OLLAMA.key],
      refresh: true,
    });
    await s.service.currentSnapshot();

    expect(s.discoverTargets).toHaveBeenNthCalledWith(2, {
      selectedProviderId: 'openai-codex',
      sessionIds: ['s-1'],
      ownerKeys: [OLLAMA.key],
    }, expect.any(Number));
    expect(s.getOwnerSnapshot.mock.calls.map(([, options]) => options)).toEqual(
      [
        expect.objectContaining({ refresh: true }),
        expect.objectContaining({ refresh: false }),
      ],
    );
  });

  it('pushes with an empty scope before any request', async () => {
    const s = build();
    await s.service.currentSnapshot();
    expect(s.discoverTargets).toHaveBeenCalledWith({}, expect.any(Number));
  });

  it('returns a partial snapshot within 24 seconds after slow discovery and a hung Codex read', async () => {
    jest.useFakeTimers();
    try {
      const s = build();
      s.discoverTargets.mockImplementation(() => new Promise((resolve) =>
        setTimeout(() => resolve([
          { kind: 'known', origin: 'selected-provider', snapshot: available(OLLAMA) },
          { kind: 'read', origin: 'lane', target: { providerId: 'openai-codex', ownerRef: CODEX } },
        ]), 11_000),
      ));
      s.getOwnerSnapshot.mockImplementation(() => new Promise(() => undefined));
      const pending = s.service.snapshot({});
      await jest.advanceTimersByTimeAsync(24_000);
      await expect(pending).resolves.toMatchObject({ owners: [
        { owner: OLLAMA, status: 'available' },
        { owner: CODEX, status: 'service-unavailable' },
      ] });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reserves time for a live owner read after discovery uses its 12 second deadline', async () => {
    jest.useFakeTimers();
    try {
      const s = build();
      const startedAt = Date.now();
      s.discoverTargets.mockImplementation(() => new Promise((resolve) =>
        setTimeout(() => resolve([
          { kind: 'read', origin: 'cli-store', target: { providerId: 'opencode', ownerRef: OPENCODE } },
        ]), 12_000),
      ));
      s.getOwnerSnapshot.mockResolvedValue({ ...available(OPENCODE), status: 'unsupported-config' });

      const pending = s.service.snapshot({});
      expect(s.discoverTargets).toHaveBeenCalledWith({}, startedAt + 12_000);
      await jest.advanceTimersByTimeAsync(12_000);
      await expect(pending).resolves.toMatchObject({ owners: [
        { owner: OPENCODE, status: 'unsupported-config' },
      ] });
      expect(s.getOwnerSnapshot).toHaveBeenCalledWith(
        { providerId: 'opencode', ownerRef: OPENCODE },
        expect.objectContaining({ refresh: false, signal: expect.any(AbortSignal) }),
      );
      expect(Date.now() - startedAt).toBeLessThan(24_000);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a provider lookup reads only the selected-provider owner and keeps the push scope', async () => {
    const s = build();
    await s.service.snapshot({ providerId: 'claude-cli' });
    s.discoverTargets.mockResolvedValue([
      {
        kind: 'read',
        origin: 'lane',
        target: { providerId: 'openai-codex', ownerRef: CODEX },
      },
      {
        kind: 'read',
        origin: 'selected-provider',
        target: { providerId: 'ollama-cloud', ownerRef: OLLAMA },
      },
    ]);

    const result = await s.service.ownerSnapshotForProvider(
      'ollama-cloud',
      false,
    );

    expect(result).toMatchObject({
      kind: 'snapshot',
      snapshot: { owner: OLLAMA },
    });
    expect(s.getOwnerSnapshot).toHaveBeenCalledTimes(1);
    await s.service.currentSnapshot();
    expect(s.discoverTargets).toHaveBeenLastCalledWith({
      selectedProviderId: 'claude-cli',
    }, expect.any(Number));
  });

  describe('read deadline', () => {
    /** A read that answers after 5 s unless its signal aborts first. */
    function slowRead(s: ReturnType<typeof build>): void {
      s.getOwnerSnapshot.mockImplementation(
        (target, options) =>
          new Promise((resolve, reject) => {
            const signal = (options as { signal?: AbortSignal } | undefined)
              ?.signal;
            const timer = setTimeout(
              () => resolve(available(target.ownerRef)),
              5_000,
            );
            signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            });
          }),
      );
      s.discoverTargets.mockResolvedValue([
        {
          kind: 'read',
          origin: 'selected-provider',
          target: { providerId: 'openai-codex', ownerRef: CODEX },
        },
      ]);
    }

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('a provider lookup is not cut at 3 s: the reader keeps its own limit', async () => {
      const s = build();
      slowRead(s);

      const pending = s.service.ownerSnapshotForProvider('openai-codex', true);
      await jest.advanceTimersByTimeAsync(5_000);

      await expect(pending).resolves.toEqual({
        kind: 'snapshot',
        snapshot: available(CODEX),
      });
      expect(s.getOwnerSnapshot).toHaveBeenCalledWith(
        { providerId: 'openai-codex', ownerRef: CODEX },
        { refresh: true },
      );
    });

    it('keeps a configured Ollama Cloud answer that arrives after 3 s', async () => {
      const s = build();
      const cloud: QuotaOwnerRef = {
        key: 'ollama-cloud#credential:dddddddddddddddd', identityKind: 'credential',
        providerId: 'ollama-cloud', label: 'Ollama Cloud',
      };
      // The reader allows 5 s on each of its two endpoints. A read that ends
      // at 4 s is a valid answer, not a timeout, so the aggregate must wait
      // for it instead of publishing an unavailable card.
      s.getOwnerSnapshot.mockImplementation(
        (target, options) =>
          new Promise((resolve, reject) => {
            const signal = (options as { signal?: AbortSignal } | undefined)?.signal;
            const timer = setTimeout(() => resolve(available(target.ownerRef)), 4_000);
            signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            });
          }),
      );
      s.discoverTargets.mockResolvedValue([
        {
          kind: 'read',
          origin: 'configured-provider',
          target: { providerId: 'ollama-cloud', ownerRef: cloud },
        },
      ]);

      const pending = s.service.snapshot({});
      await jest.advanceTimersByTimeAsync(4_000);

      await expect(pending).resolves.toMatchObject({
        owners: [{ owner: cloud, status: 'available' }],
      });
    });

    const a: QuotaOwnerRef = {
      key: 'anthropic#account:aa', identityKind: 'account', providerId: 'anthropic', label: 'Session',
    };
    const b: QuotaOwnerRef = { ...a, key: 'anthropic#account:bb', label: 'Stored' };
    const session: DiscoveredPlanOwner = {
      kind: 'read', origin: 'session',
      target: { providerId: 'anthropic', ownerRef: a, sessionHandle: { kind: 'session', sessionId: 'a' } },
    };
    const stored: DiscoveredPlanOwner = {
      kind: 'read', origin: 'named-account',
      target: {
        providerId: 'anthropic', ownerRef: b,
        claudeUsageDir: { kind: 'stored-profile-usage', profileId: 'fixture', canonicalConfigDir: '/fixture/stored' },
      },
    };
    const reading = (owner: QuotaOwnerRef, percent: number): PlanLimitOwnerSnapshot => ({
      ...available(owner),
      windows: [{
        key: 'five_hour', kind: 'five_hour', label: 'Session', observedAt: 100,
        used: { kind: 'percent', percent },
      }],
    });

    it.each([false, true])('broadcasts stored Claude after slow discovery (hung: %s)', async hung => {
      const s = build();
      s.discoverTargets.mockImplementation(() => new Promise(resolve =>
        setTimeout(() => resolve([stored]), 12_000),
      ));
      s.getOwnerSnapshot.mockImplementation(() => new Promise(resolve => {
        if (!hung) setTimeout(() => resolve(reading(b, 42)), 11_999);
      }));
      const broadcastMessage = jest.fn(async () => undefined);
      let emit!: () => void;
      const broadcaster = new PlanLimitsBroadcaster(
        s.logger as unknown as Logger,
        {
          onChange: listener => {
            emit = () => listener({ kind: 'owner', ownerKey: b.key });
            return () => undefined;
          },
        },
        s.service,
        { broadcastMessage },
      );
      try {
        emit();
        await jest.advanceTimersByTimeAsync(PLAN_LIMITS_PUSH_DELAY_MS + PLAN_LIMITS_PUSH_BOUND_MS);
        expect(broadcastMessage).toHaveBeenCalledWith(
          MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
          expect.objectContaining({ owners: [
            hung ? expect.objectContaining({ owner: b, status: 'service-unavailable' }) : reading(b, 42),
          ] }),
        );
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        broadcaster.dispose();
      }
    });

    it('keeps a four-second stored Claude reading on pull and push when only A refreshes', async () => {
      const s = build();
      s.discoverTargets.mockResolvedValue([session, stored]);
      s.getOwnerSnapshot.mockImplementation(async target => {
        if (target.sessionHandle) return reading(a, 11);
        await new Promise(resolve => setTimeout(resolve, 4_000));
        return reading(b, 72);
      });
      const pull = s.service.snapshot({ ownerKeys: [a.key], refresh: true });
      await jest.advanceTimersByTimeAsync(4_000);
      expect((await pull).owners).toEqual([reading(a, 11), reading(b, 72)]);
      const push = s.service.currentSnapshot();
      await jest.advanceTimersByTimeAsync(4_000);
      expect((await push).owners).toEqual([reading(a, 11), reading(b, 72)]);
      expect(s.getOwnerSnapshot.mock.calls.map(([, options]) => options)).toMatchObject([
        { refresh: true }, { refresh: false }, { refresh: false }, { refresh: false },
      ]);
    });

    it('times out stored Claude with its own evidence and retries the next pull', async () => {
      const s = build();
      s.discoverTargets.mockResolvedValue([session, stored]);
      s.snapshotFor.mockImplementation(key => key === b.key ? reading(b, 52) : undefined);
      s.getOwnerSnapshot.mockResolvedValueOnce(reading(a, 11))
        .mockImplementationOnce(() => new Promise(() => undefined));
      const pending = s.service.snapshot({});
      await jest.advanceTimersByTimeAsync(12_000);
      await expect(pending).resolves.toMatchObject({ owners: [
        reading(a, 11),
        { owner: b, status: 'service-unavailable', statusReason: 'cli-timeout', windows: reading(b, 52).windows },
      ] });
      expect((await s.service.snapshot({})).owners[1]).toEqual(available(b));
    });

    it('reports exhausted budget without starting a read and retries the next pull', async () => {
      const s = build();
      s.discoverTargets.mockResolvedValue([stored]).mockImplementationOnce(
        () => new Promise(resolve => setTimeout(() => resolve([stored]), 24_000)),
      );
      const pending = s.service.snapshot({});
      await jest.advanceTimersByTimeAsync(24_000);
      await expect(pending).resolves.toMatchObject({ owners: [
        { owner: b, status: 'service-unavailable', statusReason: 'usage-budget-exhausted' },
      ] });
      expect(s.getOwnerSnapshot).not.toHaveBeenCalled();
      expect((await s.service.snapshot({})).owners).toEqual([available(b)]);
    });

    it('a plan-limits snapshot gives Codex a 12-second deadline', async () => {
      const s = build();
      slowRead(s);

      let settled: unknown;
      const pending = s.service
        .snapshot({ providerId: 'openai-codex' })
        .then((value) => (settled = value));
      await jest.advanceTimersByTimeAsync(3_000);
      expect(settled).toBeUndefined();
      await jest.advanceTimersByTimeAsync(2_000);
      const result = await pending;

      expect(result.owners).toEqual([available(CODEX)]);
    });

    it('the push also gives Codex the longer deadline', async () => {
      const s = build();
      slowRead(s);

      const pending = s.service.currentSnapshot();
      await jest.advanceTimersByTimeAsync(5_000);

      await expect(pending).resolves.toMatchObject({
        owners: [{ owner: CODEX, status: 'available' }],
      });
    });

    it('still cuts an ordinary-deadline owner read at 3 seconds', async () => {
      const s = build();
      slowRead(s);
      // OpenCode reads local state, so it keeps the 3 s deadline. Ollama
      // Cloud does not: its own endpoints allow 5 s each.
      s.discoverTargets.mockResolvedValue([
        {
          kind: 'read',
          origin: 'selected-provider',
          target: { providerId: 'opencode', ownerRef: OPENCODE },
        },
      ]);
      const pending = s.service.snapshot({ providerId: 'opencode' });
      await jest.advanceTimersByTimeAsync(3_000);
      await expect(pending).resolves.toMatchObject({
        owners: [{ owner: OPENCODE, status: 'service-unavailable' }],
      });
    });
  });

  it('a provider lookup with no selected-provider owner reports no-owner', async () => {
    const s = build();
    await expect(
      s.service.ownerSnapshotForProvider('z-ai', false),
    ).resolves.toEqual({ kind: 'no-owner' });
  });

  it('preserves an unavailable selected-provider discovery', async () => {
    const s = build();
    s.discoverSelectedProvider.mockResolvedValue({ kind: 'unavailable' });

    await expect(
      s.service.ownerSnapshotForProvider('openai-codex', false),
    ).resolves.toEqual({ kind: 'unavailable' });
  });

  it('a failed read still lists the owner and logs only the error name', async () => {
    const s = build();
    s.discoverTargets.mockResolvedValue([
      {
        kind: 'read',
        origin: 'lane',
        target: { providerId: 'ollama-cloud', ownerRef: OLLAMA },
      },
    ]);
    s.getOwnerSnapshot.mockRejectedValue(new RangeError('body: secret-ish'));

    const result = await s.service.snapshot({});

    expect(result.owners).toEqual([
      {
        owner: OLLAMA,
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [],
        ownerEvidence: [],
      },
    ]);
    expect(s.logger.debug).toHaveBeenCalledWith(
      '[PlanLimitsSnapshot] owner read ended without a snapshot',
      { providerId: 'ollama-cloud', reason: 'RangeError' },
    );
    expect(JSON.stringify(s.logger.debug.mock.calls)).not.toContain(
      'secret-ish',
    );
  });
});
