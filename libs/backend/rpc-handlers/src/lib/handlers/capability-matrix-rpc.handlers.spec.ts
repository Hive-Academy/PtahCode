/**
 * CapabilityMatrixRpcHandlers — routing learning item 7.
 *
 * Exercise the registered matrix reader and use fixtures for partial snapshots
 * and failure paths.
 */

import 'reflect-metadata';

import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { container, type DependencyContainer } from 'tsyringe';
import {
  LANE_ROUTING_TOKENS,
  registerLaneRoutingServices,
  type CapabilityMatrixViewReader,
} from '@ptah-extension/lane-routing';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { createMockFileSystemProvider, createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import { DEFAULT_BENCHMARK_SOURCES } from '@ptah-extension/shared';
import { CapabilityMatrixRpcHandlers } from './capability-matrix-rpc.handlers';

const METHOD = 'agent:getCapabilityMatrix';

type Registered = (params: unknown) => Promise<unknown>;

const UNKNOWN = { kind: 'unknown' as const };

/** The shipped seed shape: one z-ai / glm-5 implement value, five unknown kinds. */
function seedView(sampleCount?: number) {
  const implement =
    sampleCount === undefined
      ? {
          kind: 'value' as const,
          score: 80,
          source: 'seed' as const,
          sourceRef:
            'https://www.benchleader.com/benchmarks/swe_bench_verified_any',
          asOf: '2026-02-17',
          stale: true,
          note: 'backend implementation only',
        }
      : {
          kind: 'value' as const,
          score: 55,
          source: 'local' as const,
          sourceRef: null,
          asOf: '2026-11-01',
          stale: false,
          sampleCount,
        };
  return {
    version: 1,
    profiles: [
      {
        family: 'z-ai',
        model: 'glm-5',
        cells: {
          plan: UNKNOWN,
          implement,
          review: UNKNOWN,
          research: UNKNOWN,
          tests: UNKNOWN,
          docs: UNKNOWN,
        },
      },
    ],
  };
}

function setup(options?: {
  registered?: boolean;
  reader?: object | null;
  reject?: Error;
  view?: unknown;
  lastPicks?: readonly { key: string; candidateId: string }[];
  rotationReason?: string | null;
  rotationError?: Error;
}) {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const registered = new Map<string, Registered>();
  const rpcHandler = {
    registerMethod: (method: string, handler: Registered) => {
      registered.set(method, handler);
    },
  };
  const readMergedView = jest.fn(async () => {
    if (options?.reject) throw options.reject;
    return options?.view ?? seedView();
  });
  const store =
    options?.reader === undefined
      ? { readMergedView }
      : options.reader;
  const isRegistered = jest.fn((token: symbol) => {
    if (token === LANE_ROUTING_TOKENS.CAPABILITY_MATRIX_STORE) return options?.registered ?? true;
    return token === LANE_ROUTING_TOKENS.ROTATION_STORE && options !== undefined &&
      ('lastPicks' in options || 'rotationReason' in options || 'rotationError' in options);
  });
  const resolve = jest.fn((token: symbol) => {
    if (token === LANE_ROUTING_TOKENS.CAPABILITY_MATRIX_STORE) return store;
    if (token !== LANE_ROUTING_TOKENS.ROTATION_STORE) throw new Error('Unexpected dependency');
    if (options?.rotationError) throw options.rotationError;
    return {
      load: () => ({
        state: { version: 1, entries: options?.lastPicks ?? [] },
        reason: options?.rotationReason ?? null,
      }),
    };
  });
  const runtimeContainer = { isRegistered, resolve };

  new CapabilityMatrixRpcHandlers(
    logger as unknown as Logger,
    rpcHandler as unknown as RpcHandler,
    runtimeContainer as unknown as DependencyContainer,
  ).register();

  const call = (params: unknown) => {
    const handler = registered.get(METHOD);
    if (!handler) throw new Error(`${METHOD} was not registered`);
    return handler(params);
  };

  return { logger, call, readMergedView, isRegistered, resolve };
}

describe('CapabilityMatrixRpcHandlers', () => {
  describe('source summaries', () => {
    const row = {
      board: 'private-board',
      revision: 'private-revision',
      reference: 'https://private.example/',
      row: 'private-row',
      licenseId: 'MIT',
      asOf: '2024-03-01',
      fetchedAt: '2024-04-01',
      modelId: 'private-model',
      effort: 'medium',
      taskKind: 'review',
      rank: 2,
      population: 3,
      tags: ['speed'],
    };
    const local = {
      id: 'team',
      kind: 'local',
      enabled: false,
      weight: 2,
      document: {
        schemaVersion: 1,
        name: 'Team',
        rows: [row, { ...row, row: 'second', asOf: '2024-01-01', taskKind: 'plan' }],
      },
    };
    const view = {
      profiles: [],
      benchmarkSources: {
        version: 1,
        sources: [...DEFAULT_BENCHMARK_SOURCES.sources, local],
      },
      unmatchedBySource: { ptah: 0, team: 2 },
      packagedRows: [row],
      staleBeforeMs: Date.parse('2024-03-01'),
      hasSeedOverride: true,
    };

    it('summarizes the registered store with Ptah first and keeps snapshot inputs internal', async () => {
      const child = container.createChildContainer();
      const workspace = createMockWorkspaceProvider();
      await workspace.setConfiguration('ptah', 'agentOrchestration.benchmarkSources', view.benchmarkSources);
      child.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, workspace);
      child.registerInstance(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, createMockFileSystemProvider());
      registerLaneRoutingServices(child, {
        debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
      });
      const reader = child.resolve<CapabilityMatrixViewReader>(LANE_ROUTING_TOKENS.CAPABILITY_MATRIX_STORE);
      const { call } = setup({ reader });
      const result = await call({});
      expect(result).toMatchObject({
        sourceSummaries: [
          { id: 'ptah', kind: 'packaged', name: 'Ptah', overrideActive: false, unmatchedCount: 0 },
          { id: 'team', kind: 'local', rowCount: 2, unmatchedCount: 2, overrideActive: false },
        ],
      });
      for (const key of ['hasSeedOverride', 'packagedRows', 'staleBeforeMs', 'benchmarkSources', 'unmatchedBySource']) {
        expect(result).not.toHaveProperty(key);
      }
    });

    it('returns only aggregate data from one merged read, even with an override', async () => {
      const { call, readMergedView } = setup({ view, lastPicks: [] });
      const result = await call({});
      expect(readMergedView).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        profiles: [],
        lastPicks: [],
        lastPicksUnavailable: false,
        sourceSummaries: [
          {
            id: 'ptah', kind: 'packaged', name: 'Ptah', enabled: true, weight: 1,
            rowCount: 1, asOfMin: row.asOf, asOfMax: row.asOf,
            coverage: { modelCount: 1, taskKinds: ['review'] },
            stale: false, unmatchedCount: 0, overrideActive: true,
          },
          {
            id: 'team', kind: 'local', name: 'Team', enabled: false, weight: 2,
            rowCount: 2, asOfMin: '2024-01-01', asOfMax: row.asOf,
            coverage: { modelCount: 1, taskKinds: ['plan', 'review'] },
            stale: true, unmatchedCount: 2, overrideActive: true,
          },
        ],
      });
    });

    it('handles empty boards and hides path-like display names', async () => {
      const empty = {
        ...local, document: { ...local.document, name: '/private/file', rows: [] },
      };
      const { call } = setup({
        view: {
          ...view,
          hasSeedOverride: false,
          packagedRows: [],
          unmatchedBySource: { ptah: 0, team: 0 },
          benchmarkSources: {
            version: 1,
            sources: [...DEFAULT_BENCHMARK_SOURCES.sources, empty],
          },
        },
      });
      const result = await call({});
      expect(result).toMatchObject({
        sourceSummaries: [
          { rowCount: 0, stale: false, asOfMin: null, asOfMax: null },
          { name: 'team', coverage: { modelCount: 0, taskKinds: [] }, overrideActive: false },
        ],
      });
      expect(JSON.stringify(result)).not.toContain('private');
    });

    it.each([
      { benchmarkSources: undefined },
      { benchmarkSources: { version: 1, sources: [local] } },
      { unmatchedBySource: { ptah: 0 } },
      { hasSeedOverride: undefined },
      { packagedRows: undefined },
      { staleBeforeMs: undefined },
    ])('keeps profiles available with missing or invalid read-back %#', async (partial) => {
      const { call } = setup({ view: { ...view, ...seedView(), ...partial } });
      const result = await call({});
      expect(result).not.toHaveProperty('sourceSummaries');
      expect(result).not.toHaveProperty('benchmarkSources');
      expect(result).toMatchObject({ profiles: [{ model: 'glm-5' }] });
    });
  });

  it('reads a fresh rotation store without resolving the route decision service', async () => {
    const { call, resolve } = setup({ lastPicks: [] });
    await expect(call({})).resolves.toMatchObject({ lastPicks: [], lastPicksUnavailable: false });
    expect(resolve).toHaveBeenCalledWith(LANE_ROUTING_TOKENS.ROTATION_STORE);
    expect(resolve).not.toHaveBeenCalledWith(LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE);
  });

  it('keeps ratings available when the rotation store fails to resolve', async () => {
    const rotationError = new Error('rotation store failed to resolve');
    const { call, logger } = setup({ rotationError });
    await expect(call({})).resolves.toMatchObject({
      profiles: [expect.objectContaining({ family: 'z-ai' })],
      lastPicks: [],
      lastPicksUnavailable: true,
    });
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), rotationError);
  });

  it('returns the last rotation pick when the read port is registered', async () => {
    const { call } = setup({ lastPicks: [{ key: 'implement|implement', candidateId: 'codex' }] });
    await expect(call({})).resolves.toMatchObject({ lastPicks: [{ key: 'implement|implement', candidateId: 'codex' }] });
  });
  it('reports unavailable rotation state instead of an empty history', async () => {
    const { call } = setup({ rotationReason: 'rotation-unavailable' });
    await expect(call({})).resolves.toMatchObject({ lastPicks: [], lastPicksUnavailable: true });
  });
  it('returns the seed implement value and unknown for the other five kinds', async () => {
    const { call, readMergedView, isRegistered } = setup();

    await expect(call(undefined)).resolves.toEqual({
      lastPicks: [],
      lastPicksUnavailable: false,
      profiles: [
        {
          family: 'z-ai',
          model: 'glm-5',
          cells: {
            plan: UNKNOWN,
            implement: {
              kind: 'value',
              score: 80,
              source: 'seed',
              sourceRef:
                'https://www.benchleader.com/benchmarks/swe_bench_verified_any',
              asOf: '2026-02-17',
              stale: true,
              note: 'backend implementation only',
              sampleCount: null,
            },
            review: UNKNOWN,
            research: UNKNOWN,
            tests: UNKNOWN,
            docs: UNKNOWN,
          },
        },
      ],
    });
    expect(isRegistered).toHaveBeenCalledWith(
      LANE_ROUTING_TOKENS.CAPABILITY_MATRIX_STORE,
      true,
    );
    expect(readMergedView).toHaveBeenCalledTimes(1);
  });

  it('passes a local cell sampleCount through', async () => {
    const { call } = setup({ view: seedView(2) });
    const result = await call({});
    expect(result).toMatchObject({
      profiles: [
        {
          cells: {
            implement: { kind: 'value', source: 'local', sampleCount: 2 },
            plan: { kind: 'unknown' },
          },
        },
      ],
    });
  });

  it('rejects a parameter', async () => {
    const { call, readMergedView } = setup();
    await expect(call({ refresh: true })).rejects.toMatchObject({
      errorCode: 'INVALID_PARAMS',
    });
    expect(readMergedView).not.toHaveBeenCalled();
  });

  it('fails closed when the store is not registered', async () => {
    const { call, resolve, logger } = setup({ registered: false });
    await expect(call(undefined)).rejects.toBeInstanceOf(RpcUserError);
    await expect(call(undefined)).rejects.toMatchObject({
      errorCode: 'PERSISTENCE_UNAVAILABLE',
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });

  it('fails closed when the reader throws', async () => {
    const { call, logger } = setup({ reject: new Error('/private/registry.json') });
    await expect(call(undefined)).rejects.toMatchObject({
      errorCode: 'PERSISTENCE_UNAVAILABLE',
      message: 'Capability matrix is unavailable.',
    });
    expect(logger.error).toHaveBeenCalledWith(
      'RPC: agent:getCapabilityMatrix failed',
      new Error('capability matrix read failed'),
    );
  });
});
