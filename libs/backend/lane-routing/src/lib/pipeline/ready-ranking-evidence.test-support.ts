import { join } from 'node:path';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import type { CliDetectionResult, LaneOutcomeReader, LaneOutcomeSummary } from '@ptah-extension/shared';
import type { LaneCatalogEntry, LaneCatalogRefresher, LaneCatalogSnapshotReader } from '../catalog/lane-catalog.types';
import { CapabilityMatrixStore } from '../matrix/capability-matrix.store';
import type { RouteCandidateSource } from '../route-candidate-source.port';
import { GATHER_BUDGET_MS } from '../routing-constants';

const HOME = join('fixtures', 'ready-ranking');
export const RANKING_NOW = Date.UTC(2026, 10, 29);
export const RANKING_SEED_PATH = join(HOME, 'routing', 'capability-seed.json');
const FAST = [
  { laneId: 'codex', family: 'openai', model: 'fast-codex', score: 80 },
  { laneId: 'grok', family: 'xai', model: 'fast-grok', score: 70 },
] as const;
const SLOW = { laneId: 'opencode', family: 'anthropic', model: 'slow-model', score: 65 } as const;

export function rankingMatrixFixture() {
  const fileSystem = createMockFileSystemProvider();
  const profiles = [...FAST, SLOW];
  const seed = {
    schemaVersion: 1,
    rows: profiles.map(({ model, score }) => ({
      sourceId: 'test', benchmarkModel: model, benchmarkEffort: null,
      sourceRef: 'https://example.test/benchmark', sourceRow: model, taskKind: 'implement',
      asOf: '2026-11-28', fetchedAt: '2026-11-28', note: 'Ranking fixture',
      licenseId: 'NOASSERTION', value: { score },
    })),
    aliases: profiles.map(({ family, model }) => ({
      sourceId: 'test', benchmarkModel: model, benchmarkEffort: null,
      evidenceRef: 'https://example.test/benchmark', targets: [{ family, model }],
    })),
  };
  const seedReady = fileSystem.writeFile(RANKING_SEED_PATH, JSON.stringify(seed));
  const outcomeReader: LaneOutcomeReader = {
    isPersistent: () => true,
    recentOutcomes: async (id) => {
      const profile = FAST.find(({ laneId }) => laneId === id);
      if (profile === undefined) return [];
      return Array.from({ length: 5 }, (_, index): LaneOutcomeSummary => ({
        runId: `${id}-${index}`, laneId: id, family: profile.family, model: profile.model,
        taskKind: 'implement', verdict: 'delivered', failureClass: null, finalReview: null,
        reviseRounds: 0, durationMs: null, endedAt: RANKING_NOW - 1000,
        routingSource: 'ranking', inputTokens: null, outputTokens: null, costUsd: null,
      }));
    },
  };
  const matrix = new CapabilityMatrixStore({ fileSystem, ptahHomeDir: HOME, outcomeReader });
  const rows: CliDetectionResult[] = profiles.map(({ laneId, family }) => ({
    cli: laneId, family, installed: true, messagingMode: 'none',
  }));
  const source: RouteCandidateSource = {
    rows: async () => rows,
    limits: async () => null,
    limitEvidence: async ([row]) => row === undefined ? null : new Map([[row.cli, {
      state: row.cli === 'grok' ? 'near-limit' : 'confirmed-room',
      lookup: 'ok', status: 'available', readAt: RANKING_NOW,
    }]]),
    roles: async () => [],
  };
  const catalog: Pick<LaneCatalogSnapshotReader, 'get'> & LaneCatalogRefresher = {
    get: (id) => {
      const profile = FAST.find(({ laneId }) => laneId === id);
      return profile === undefined ? undefined : {
        laneId: id, status: 'ok', fetchedAt: RANKING_NOW, lastOkAt: RANKING_NOW,
        models: [{ id: profile.model, provenance: 'configured', efforts: { provenance: 'unknown' } }],
      };
    },
    refresh: jest.fn(() => new Promise<LaneCatalogEntry>(() => undefined)),
    refreshIfDue: () => undefined,
  };
  const dependencies = {
    matrix, catalog, performanceRouting: { isEnabled: () => true },
    seams: { now: () => RANKING_NOW, monotonicNow: () => performance.now(), listingBudgetMs: GATHER_BUDGET_MS * 2 },
  };
  return { matrix, files: fileSystem, outcomeReader, seedReady, source, dependencies, ptahHomeDir: HOME };
}
