import 'reflect-metadata';
import {
  registerProviderPricing,
  resetPricingMapForTesting,
  UNATTRIBUTED_MODEL_ID,
  UNKNOWN_USAGE_PROVIDER_ID,
  UsageSummarySchema,
} from '@ptah-extension/shared';
import type {
  UsageSourceStatus,
  UsageSummary,
  UsageSummaryParams,
} from '@ptah-extension/shared';
import { UsageAnalyticsService } from './usage-summary.service';
import {
  mergeKnownCost,
  PARTIAL_COVERAGE_REASON,
} from './usage-summary-status';
import { TAIL_OVERLAP_MS } from './usage-source-gating';
import type { UsageImportHealth } from './usage-reconciliation.types';

describe('mergeKnownCost', () => {
  it('keeps the known cost absent when no ledger slice had one', () => {
    expect(mergeKnownCost(undefined, undefined)).toEqual({});
  });

  it('sums known costs across slices', () => {
    expect(mergeKnownCost(1.5, undefined)).toEqual({ knownCostUsd: 1.5 });
    expect(mergeKnownCost(undefined, 2)).toEqual({ knownCostUsd: 2 });
    expect(mergeKnownCost(1.5, 2)).toEqual({ knownCostUsd: 3.5 });
  });
});
import { CodexSource } from './sources/codex.source';
import { OpenCodeSource } from './sources/opencode.source';
import { GrokSource } from './sources/grok.source';
import { KimiSource } from './sources/kimi.source';
import { UsagePricingService } from './usage-pricing.service';
import { CliSessionSource } from './cli-session.source';
import type {
  UsageSource,
  UsageContribution,
  UsageSourceResult,
} from './usage-source.types';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ANALYTICS_VALUATION_LIMIT,
  SessionStatsRepository,
  SessionStoreDatabase,
  SqliteSessionRecordRepository,
  type SqliteDatabase,
  type UsageImportStatus,
} from '@ptah-extension/persistence-sqlite';
import type { Logger } from '@ptah-extension/vscode-core';
import type { CodexRootListing } from '@ptah-extension/auth-providers-tokens';

type UsageSnapshot = Awaited<
  ReturnType<SessionStatsRepository['readWorkspaceUsageSnapshot']>
>;
type CodexEvidence = NonNullable<
  ReturnType<
    NonNullable<ReturnType<UsageSnapshot['codexThreads']['get']>>['get']
  >
>;
/** Codex evidence a stub repository's snapshot returns, per account and thread. */
const stubCodexThreads = new WeakMap<
  SessionStatsRepository,
  Map<string, Map<string, CodexEvidence>>
>();
/** Sets the Codex ownership evidence of one account and thread on a stub repository. */
function stubCodexThread(
  repository: SessionStatsRepository,
  accountRef: string,
  thread: string,
  evidence: Partial<CodexEvidence>,
): void {
  const accounts =
    stubCodexThreads.get(repository) ??
    new Map<string, Map<string, CodexEvidence>>();
  stubCodexThreads.set(repository, accounts);
  const threads = accounts.get(accountRef) ?? new Map<string, CodexEvidence>();
  accounts.set(accountRef, threads);
  threads.set(thread, {
    checkpoint: false,
    laneWindows: [],
    replayCounts: new Map(),
    ...evidence,
  });
}
/**
 * A stub repository answers the one-transaction snapshot from its (mocked)
 * group read and the Codex evidence set with `stubCodexThread`. Real
 * repositories in the later suites read the real snapshot.
 */
async function stubSnapshot(
  this: SessionStatsRepository,
  ...[workspaceKey, fromMs, untilMs, overrides, filter]: Parameters<
    SessionStatsRepository['readWorkspaceUsageSnapshot']
  >
): Promise<UsageSnapshot> {
  return {
    groups: await this.getWorkspaceUsageGroups(
      workspaceKey,
      fromMs,
      untilMs,
      overrides,
      filter,
    ),
    codexThreads: stubCodexThreads.get(this) ?? new Map(),
  };
}

/**
 * Time limit for the tests that build more than 100,000 rows. A slow CI runner
 * needs more than the 5 s default, and a summary that outlives its test delays
 * the tests after it.
 */
const LARGE_FIXTURE_TIMEOUT_MS = 60_000;

describe('UsageAnalyticsService', () => {
  beforeEach(() => {
    // Stub repositories below answer only the reads each test names.
    jest
      .spyOn(SessionStatsRepository.prototype, 'getGrokReplayCostEvidence')
      .mockResolvedValue([]);
    jest
      .spyOn(SessionStatsRepository.prototype, 'getUsageImportStatuses')
      .mockResolvedValue([]);
    jest
      .spyOn(SessionStatsRepository.prototype, 'readWorkspaceUsageSnapshot')
      .mockImplementation(stubSnapshot);
  });
  afterEach(() => jest.restoreAllMocks());

  it('lets a timer run during a long contribution loop', async () => {
    const contribution: UsageContribution = {
      key: 'one',
      sourceId: 'codex',
      timestampMs: Date.now(),
      providerId: 'codex',
      modelId: 'test',
      inputUncachedTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 1,
    };
    const empty = {
      contributions: [],
      status: { sourceId: 'external', status: 'complete' as const },
    };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue({
      ...empty,
      contributions: [contribution, { ...contribution, key: 'two' }],
    });
    for (const source of [
      OpenCodeSource,
      GrokSource,
      KimiSource,
      CliSessionSource,
    ])
      jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    let timerFired = false;
    let sawTimerAtSecondPrice = false;
    let calls = 0;
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => {
          calls++;
          if (calls === 1) {
            setTimeout(() => {
              timerFired = true;
            }, 0);
            const until = performance.now() + 25;
            while (performance.now() < until) {
              /* model a costly synchronous price lookup */
            }
          } else sawTimerAtSecondPrice = timerFired;
          return {
            costUsd: null,
            cacheSavingsUsd: null,
            costSource: 'unpriced',
            priceSource: 'unavailable',
          };
        },
      },
      { warn: jest.fn() },
    );
    await service.summarize({ range: 7 }, '/work');
    expect(calls).toBe(2);
    expect(sawTimerAtSecondPrice).toBe(true);
  });

  it('includes repository totals for identities in the requested workspace', async () => {
    const repository = new SessionStatsRepository({
      ready: async () => {
        throw new Error('unused');
      },
    });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    jest
      .spyOn(repository, 'getOtherWorktreeValuationRows')
      .mockResolvedValue([]);
    const ids = jest
      .spyOn(repository, 'getWorkspaceRepositoryIds')
      .mockResolvedValue(['repo-a']);
    jest.spyOn(repository, 'getRepositoryUsageTotals').mockResolvedValue({
      repositoryId: 'repo-a',
      worktreePaths: Array.from(
        { length: 1001 },
        (_, index) => `/work/${index}`,
      ),
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      knownCostMicroUsd: 250000,
      hasUnknownTokens: true,
    });
    const empty = {
      contributions: [],
      status: { sourceId: 'external', status: 'complete' as const },
    };
    for (const source of [
      CodexSource,
      OpenCodeSource,
      GrokSource,
      KimiSource,
      CliSessionSource,
    ]) {
      jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    }
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, '/work/a');
    expect(ids).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Number),
      expect.any(Number),
    );
    expect(summary.repositories).toEqual([
      expect.objectContaining({
        repositoryId: 'repo-a',
        knownCostMicroUsd: 250000,
        hasUnknownTokens: true,
      }),
    ]);
    expect(summary.repositories?.[0].worktreePaths).toHaveLength(1000);
  });

  it('lets a timer run between costly repository totals queries', async () => {
    const repository = new SessionStatsRepository({
      ready: async () => {
        throw new Error('unused');
      },
    });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    jest
      .spyOn(repository, 'getWorkspaceRepositoryIds')
      .mockResolvedValue(['repo-a', 'repo-b']);
    jest
      .spyOn(repository, 'getOtherWorktreeValuationRows')
      .mockResolvedValue([]);
    let timerFired = false;
    let sawTimerAtSecondQuery = false;
    jest
      .spyOn(repository, 'getRepositoryUsageTotals')
      .mockImplementation(async (id) => {
        if (id === 'repo-a') {
          setTimeout(() => {
            timerFired = true;
          }, 0);
          const until = performance.now() + 25;
          while (performance.now() < until) {
            /* model synchronous SQLite work */
          }
        } else sawTimerAtSecondQuery = timerFired;
        return {
          repositoryId: id,
          worktreePaths: [],
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          knownCostMicroUsd: 0,
          hasUnknownTokens: false,
        };
      });
    const empty = {
      contributions: [],
      status: { sourceId: 'external', status: 'complete' as const },
    };
    for (const source of [
      CodexSource,
      OpenCodeSource,
      GrokSource,
      KimiSource,
      CliSessionSource,
    ]) {
      jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    }
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
      repository,
    );
    await service.summarize({ range: 7 }, '/work/a');
    expect(sawTimerAtSecondQuery).toBe(true);
  });

  it('does not start ledger SQL when the budget has expired', async () => {
    const repository = new SessionStatsRepository({
      ready: async () => {
        throw new Error('unused');
      },
    });
    const groups = jest.spyOn(repository, 'getWorkspaceUsageGroups');
    const budget = new AbortController();
    budget.abort();
    const empty = {
      contributions: [],
      status: { sourceId: 'external', status: 'complete' as const },
    };
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize(
      { range: 7 },
      'C:/workspace',
      budget.signal,
    );
    expect(groups).not.toHaveBeenCalled();
    expect(summary.sources[0]).toMatchObject({
      sourceId: 'claude-ledger',
      status: 'partial',
      reason: 'time-budget',
    });
  });

  it('stops after an aborted ledger snapshot without running count or ranking queries', async () => {
    const repository = new SessionStatsRepository({
      ready: async () => {
        throw new Error('unused');
      },
    });
    const budget = new AbortController();
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    const groups = jest
      .spyOn(repository, 'getWorkspaceUsageGroups')
      .mockImplementation(async () => {
        budget.abort();
        return [];
      });
    const count = jest.spyOn(repository, 'getWorkspaceSessionCount');
    const empty = {
      contributions: [],
      status: { sourceId: 'external', status: 'complete' as const },
    };
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize(
      { range: 7 },
      'C:/workspace',
      budget.signal,
    );
    expect(groups).toHaveBeenCalledTimes(1);
    expect(count).not.toHaveBeenCalled();
    expect(summary.sources[0]).toMatchObject({
      status: 'partial',
      reason: 'time-budget',
    });
  });

  it('keeps ledger counts on a completed RPC budget', async () => {
    const repository = new SessionStatsRepository({
      ready: async () => {
        throw new Error('unused');
      },
    });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    const sessions = jest
      .spyOn(repository, 'getWorkspaceSessionCount')
      .mockResolvedValue(4);
    const messages = jest
      .spyOn(repository, 'getWorkspaceMessageCount')
      .mockResolvedValue(9);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    const empty = {
      contributions: [],
      status: { sourceId: 'external', status: 'complete' as const },
    };
    for (const source of [
      CodexSource,
      OpenCodeSource,
      GrokSource,
      KimiSource,
      CliSessionSource,
    ]) {
      jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    }
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize(
      { range: 7 },
      'C:/workspace',
      new AbortController().signal,
    );
    expect(sessions).toHaveBeenCalledTimes(1);
    expect(messages).toHaveBeenCalledTimes(1);
    expect(summary.sessionCount).toBe(4);
    expect(summary.messageCount).toBe(9);
  });

  it('starts independent external readers before waiting for the first one', async () => {
    let releaseCodex: () => void = () => undefined;
    let codexStarted: () => void = () => undefined;
    let opencodeStarted: () => void = () => undefined;
    let grokStarted: () => void = () => undefined;
    const codexGate = new Promise<void>((resolve) => {
      releaseCodex = resolve;
    });
    const starts = [
      new Promise<void>((resolve) => {
        codexStarted = resolve;
      }),
      new Promise<void>((resolve) => {
        opencodeStarted = resolve;
      }),
      new Promise<void>((resolve) => {
        grokStarted = resolve;
      }),
    ];
    const empty = {
      contributions: [],
      status: { sourceId: 'external', status: 'complete' as const },
    };
    const codex = jest
      .spyOn(CodexSource.prototype, 'read')
      .mockImplementation(async () => {
        codexStarted();
        await codexGate;
        return empty;
      });
    const opencode = jest
      .spyOn(OpenCodeSource.prototype, 'read')
      .mockImplementation(async () => {
        opencodeStarted();
        return empty;
      });
    const grok = jest
      .spyOn(GrokSource.prototype, 'read')
      .mockImplementation(async () => {
        grokStarted();
        return empty;
      });
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
    );
    const pending = service.summarize({ range: 7 }, 'C:/workspace');
    await Promise.all(starts);
    expect(codex).toHaveBeenCalledTimes(1);
    expect(opencode).toHaveBeenCalledTimes(1);
    expect(grok).toHaveBeenCalledTimes(1);
    releaseCodex();
    await expect(pending).resolves.toMatchObject({
      sources: expect.any(Array),
    });
  });

  it('marks a stalled source partial after its deadline and keeps completed sources', async () => {
    jest.useFakeTimers();
    try {
      const empty = {
        contributions: [],
        status: { sourceId: 'external', status: 'complete' as const },
      };
      const stalled: UsageSource = {
        read: async () => new Promise<UsageSourceResult>(() => undefined),
      };
      jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
      const service = new UsageAnalyticsService(
        stalled,
        {
          price: async () => ({
            costUsd: null,
            cacheSavingsUsd: null,
            costSource: 'unpriced',
            priceSource: 'unavailable',
          }),
        },
        { warn: jest.fn() },
      );
      const pending = service.summarize({ range: 7 }, 'C:/workspace');
      await jest.advanceTimersByTimeAsync(11_000);
      const summary = await pending;
      expect(summary.sources[0]).toMatchObject({
        sourceId: 'claude-ledger',
        status: 'partial',
        reason: 'time-budget',
      });
      expect(summary.sources[1]).toMatchObject({ status: 'complete' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles a stalled source promptly when the parent budget aborts', async () => {
    jest.useFakeTimers();
    try {
      let markStarted: () => void = () => undefined;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      const stalled: UsageSource = {
        read: async () => {
          markStarted();
          return new Promise<UsageSourceResult>(() => undefined);
        },
      };
      const empty = {
        contributions: [],
        status: { sourceId: 'external', status: 'complete' as const },
      };
      for (const source of [
        CodexSource,
        OpenCodeSource,
        GrokSource,
        KimiSource,
        CliSessionSource,
      ]) {
        jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
      }
      const parent = new AbortController();
      const service = new UsageAnalyticsService(
        stalled,
        {
          price: async () => ({
            costUsd: null,
            cacheSavingsUsd: null,
            costSource: 'unpriced',
            priceSource: 'unavailable',
          }),
        },
        { warn: jest.fn() },
      );
      const pending = service.summarize(
        { range: 7 },
        'C:/workspace',
        parent.signal,
      );
      await started;
      let settled = false;
      void pending.then(() => {
        settled = true;
      });
      parent.abort();
      await jest.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      const summary = await pending;
      expect(summary.sources[0]).toMatchObject({
        sourceId: 'claude-ledger',
        status: 'partial',
        reason: 'time-budget',
      });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('marks an empty ledger complete with the not-backfilled caveat as information', async () => {
    const repository = new SessionStatsRepository({
      ready: async () => {
        throw new Error('unused');
      },
    });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    const empty = {
      contributions: [],
      status: { sourceId: 'external', status: 'complete' as const },
    };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, 'C:/workspace');
    expect(summary.sources[0]).toMatchObject({
      sourceId: 'claude-ledger',
      status: 'complete',
      severity: 'info',
      reasonCode: 'permanent-caveat',
    });
    expect(summary.sources[0].reason).toContain('not backfilled');
  });

  it(
    'keeps SQL facts within the response cap and reports partial coverage',
    async () => {
      const repository = new SessionStatsRepository({
        ready: async () => {
          throw new Error('unused');
        },
      });
      jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
      const day = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const row = {
        day,
        provider_id: 'openai',
        model_id: 'm',
        source: 'live',
        cost_authority: 'unpriced',
        input_tokens: 1,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        known_cost_micro_usd: null,
        has_unpriced: 1,
        session_count: 1,
      };
      // One snapshot covers the whole range; a repeated group key still merges into its fact.
      jest
        .spyOn(repository, 'getWorkspaceUsageGroups')
        .mockResolvedValueOnce([
          { ...row, model_id: 'm0' },
          ...Array.from({ length: 100_001 }, (_, i) => ({
            ...row,
            model_id: `m${i}`,
          })),
        ])
        .mockResolvedValue([]);
      jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(1);
      jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(1);
      jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
      const empty = {
        contributions: [],
        status: { sourceId: 'external', status: 'complete' as const },
      };
      jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
      const service = new UsageAnalyticsService(
        { read: async () => empty },
        {
          price: async () => ({
            costUsd: null,
            cacheSavingsUsd: null,
            costSource: 'unpriced',
            priceSource: 'unavailable',
          }),
        },
        { warn: jest.fn() },
        repository,
      );
      const summary = await service.summarize(
        { range: 7 },
        'C:/workspace',
        new AbortController().signal,
      );
      expect(summary.facts).toHaveLength(100_000);
      expect(
        summary.facts.find((fact) => fact.modelId === 'm0')
          ?.inputUncachedTokens,
      ).toBe(2);
      expect(summary.sources[0]).toMatchObject({
        status: 'partial',
        reason: 'fact-limit',
        reasonCode: 'fact-limit',
        severity: 'actionable',
      });
    },
    LARGE_FIXTURE_TIMEOUT_MS,
  );

  it('suppresses native Codex overlap only in the authorized workspace', async () => {
    const repository = new SessionStatsRepository({
      ready: async () => {
        throw new Error('unused');
      },
    });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = {
      key: 'a',
      sessionId: 'native-thread',
      timestampMs: today,
      providerId: 'openai-codex',
      modelId: 'gpt',
      inputUncachedTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 1,
      sourceId: 'codex',
    };
    const empty = {
      contributions: [],
      status: { sourceId: 'external', status: 'complete' as const },
    };
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue({
      contributions: [base, { ...base, key: 'b' }],
      status: { sourceId: 'codex', status: 'complete' },
    });
    // The checkpoint exists only in the authorized workspace's snapshot.
    const held = {
      groups: [],
      codexThreads: new Map([
        [
          'ambient',
          new Map([
            [
              'native-thread',
              { checkpoint: true, laneWindows: [], replayCounts: new Map() },
            ],
          ]),
        ],
      ]),
    };
    const snapshot = jest
      .spyOn(repository, 'readWorkspaceUsageSnapshot')
      .mockImplementation(async (workspace) =>
        workspace === 'C:/workspace'
          ? held
          : { groups: [], codexThreads: new Map() },
      );
    const perThread = jest.spyOn(repository, 'hasWorkspaceCodexRun');
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, 'C:/workspace');
    expect(summary.facts).toEqual([]);
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(snapshot.mock.calls[0][0]).toBe('C:/workspace');
    // The snapshot answers the suppression; no separate per-thread read runs.
    expect(perThread).not.toHaveBeenCalled();
    const other = await service.summarize({ range: 7 }, 'C:/other');
    expect(other.facts).toHaveLength(1);
    expect(other.facts[0].inputUncachedTokens).toBe(10);
  });

  describe('invalid SQL ledger identifiers', () => {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const group = {
      day,
      provider_id: 'anthropic',
      model_id: '<synthetic>',
      source: 'live',
      cost_authority: 'provider-reported',
      input_tokens: 1,
      output_tokens: 2,
      cache_read_tokens: 3,
      cache_write_tokens: 4,
      known_cost_micro_usd: 1_250_000,
      has_unpriced: 0,
      session_count: 1,
    } as const;
    let repository: SessionStatsRepository;
    let service: UsageAnalyticsService;
    let warn: jest.Mock;

    beforeEach(() => {
      repository = new SessionStatsRepository({
        ready: async () => {
          throw new Error('unused');
        },
      });
      jest.spyOn(repository, 'getLedgerChangeToken').mockResolvedValue(null);
      jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue({
        first_captured_at_ms: now,
        last_captured_at_ms: now,
      });
      jest.spyOn(repository, 'getWorkspaceRepositoryIds').mockResolvedValue([]);
      jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
      jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(2);
      jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(2);
      const empty = {
        contributions: [],
        status: { sourceId: 'external', status: 'complete' as const },
      };
      jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
      warn = jest.fn();
      service = new UsageAnalyticsService(
        { read: async () => empty },
        {
          price: async () => {
            throw new Error('unused');
          },
        },
        { warn },
        repository,
      );
    });

    it('reports a change token that cannot be read and still returns the summary', async () => {
      jest
        .spyOn(repository, 'getLedgerChangeToken')
        .mockRejectedValue(new TypeError('locked'));
      jest
        .spyOn(repository, 'getWorkspaceUsageGroups')
        .mockResolvedValue([{ ...group, model_id: 'model-a' }]);
      jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);

      await expect(
        service.summarize({ range: 7 }, 'C:/workspace'),
      ).resolves.toBeDefined();

      expect(warn).toHaveBeenCalledWith(
        '[UsageAnalytics] Ledger change token unavailable',
        { reason: 'TypeError' },
      );
    });

    it('sums all token and cost fields when two invalid models share a day', async () => {
      jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([
        group,
        {
          ...group,
          model_id: '<error>',
          input_tokens: 5,
          output_tokens: 7,
          cache_read_tokens: 11,
          cache_write_tokens: 13,
          known_cost_micro_usd: 2_500_000,
        },
      ]);
      jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);

      const summary = await service.summarize({ range: 7 }, 'C:/workspace');
      expect(UsageSummarySchema.safeParse(summary).success).toBe(true);
      expect(summary.facts).toMatchObject([
        {
          day,
          providerId: 'anthropic',
          modelId: UNATTRIBUTED_MODEL_ID,
          inputUncachedTokens: 6,
          outputTokens: 9,
          cacheReadTokens: 14,
          cacheWriteTokens: 17,
          costUsd: 3.75,
          knownCostUsd: 3.75,
        },
      ]);
      expect(warn.mock.calls.map(([message]) => message)).toEqual([
        '[UsageAnalytics] Invalid usage id replaced',
      ]);
    });

    it('keeps usage for an omitted session and replaces invalid providers in facts and rankings', async () => {
      const omitted = {
        ...group,
        model_id: 'model-a',
        provider_id: '<invalid>',
      };
      const ranked = { ...omitted, model_id: 'model-b' };
      jest
        .spyOn(repository, 'getWorkspaceUsageGroups')
        .mockResolvedValue([omitted, ranked]);
      jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([
        {
          ...omitted,
          session_id: '<invalid>',
          title: 'Omitted',
          last_active_ms: now,
          message_count: 1,
        },
        {
          ...ranked,
          session_id: 'session-b',
          title: 'Ranked',
          last_active_ms: now,
          message_count: 1,
        },
      ]);

      const summary = await service.summarize({ range: 7 }, 'C:/workspace');
      expect(summary.facts).toContainEqual(
        expect.objectContaining({
          modelId: 'model-a',
          providerId: UNKNOWN_USAGE_PROVIDER_ID,
          inputUncachedTokens: 1,
          costUsd: 1.25,
        }),
      );
      expect(summary.topSessions).toMatchObject([
        {
          sessionId: 'session-b',
          providerId: UNKNOWN_USAGE_PROVIDER_ID,
          modelId: 'model-b',
        },
      ]);
      expect(warn.mock.calls.map(([message]) => message)).toEqual([
        '[UsageAnalytics] Invalid usage id replaced',
      ]);
    });
  });

  it.each([
    ['claude-sonnet-4', 'claude-sonnet-4'],
    ['claude-opus-5[1m]', 'claude-opus-5[1m]'],
    ['<synthetic>', UNATTRIBUTED_MODEL_ID],
  ])(
    'projects SQL ledger days, pricing and session rankings for %s',
    async (modelId, expectedId) => {
      const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
      const yesterday = new Date(today - 1).toISOString().slice(0, 10);
      const current = new Date(today).toISOString().slice(0, 10);
      const repository = new SessionStatsRepository({
        ready: async () => {
          throw new Error('unused');
        },
      });
      jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue({
        first_captured_at_ms: today,
        last_captured_at_ms: today,
      });
      jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
      jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([
        {
          day: yesterday,
          provider_id: modelId === '<synthetic>' ? 'anthropic' : 'unknown',
          model_id: modelId,
          source: 'live',
          cost_authority: 'provider-reported',
          input_tokens: 3,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          known_cost_micro_usd: 2_000_000,
          has_unpriced: 0,
          session_count: 1,
        },
        {
          day: current,
          provider_id: 'openai',
          model_id: 'codex',
          source: 'live',
          cost_authority: 'unpriced',
          input_tokens: 4,
          output_tokens: 2,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          known_cost_micro_usd: null,
          has_unpriced: 1,
          session_count: 1,
        },
      ]);
      jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(2);
      jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(3);
      jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([
        {
          session_id: 'session-a',
          title: 'Priced',
          provider_id: 'anthropic',
          model_id: modelId,
          last_active_ms: today - 1,
          message_count: 2,
          known_cost_micro_usd: 2_000_000,
          has_unpriced: 0,
          input_tokens: 3,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
        },
        {
          session_id: 'session-b',
          title: 'Unpriced',
          provider_id: 'openai',
          model_id: 'codex',
          last_active_ms: today,
          message_count: 1,
          known_cost_micro_usd: null,
          has_unpriced: 1,
          input_tokens: 4,
          output_tokens: 2,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
        },
      ]);
      const empty = {
        contributions: [],
        status: { sourceId: 'external', status: 'complete' as const },
      };
      jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
      const warn = jest.fn();
      const service = new UsageAnalyticsService(
        {
          read: async () => {
            throw new Error('JSONL should not run');
          },
        },
        {
          price: async () => {
            throw new Error('not used');
          },
        },
        { warn },
        repository,
      );
      const summary = await service.summarize({ range: 7 }, 'C:/workspace');
      expect(summary.facts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            day: yesterday,
            providerId: 'anthropic',
            modelId: expectedId,
            costUsd: 2,
          }),
          expect.objectContaining({
            day: current,
            providerId: 'openai',
            costUsd: null,
          }),
        ]),
      );
      expect(summary.topSessions?.[0].modelId).toBe(expectedId);
      expect(
        warn.mock.calls.filter(
          ([message]) =>
            message === '[UsageAnalytics] Invalid usage id replaced',
        ),
      ).toHaveLength(modelId === expectedId ? 0 : 1);
      expect(summary.sessionCount).toBe(2);
      expect(summary.messageCount).toBe(3);
      expect(summary.topSessions?.map((row) => row.sessionId)).toEqual([
        'session-a',
        'session-b',
      ]);
      expect(summary.sources[0]).toMatchObject({
        sourceId: 'claude-ledger',
        status: 'complete',
        coverageStart: current,
      });
      expect(summary.sources[0].reason).toContain(
        new Date(today).toISOString(),
      );
    },
  );

  it('ranks session-linked usage by priced cost and counts deduplicated activity', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = {
      key: 'a',
      sessionId: 'session-a',
      sessionTitle: 'First session',
      timestampMs: today,
      providerId: 'anthropic',
      modelId: 'm',
      inputUncachedTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 2,
      sourceId: 'claude-ledger',
      subagentId: 'agent-1',
    };
    const claude: UsageSource = {
      read: async () => ({
        contributions: [
          base,
          base,
          {
            ...base,
            key: 'b',
            sessionId: 'session-b',
            sessionTitle: 'Second session',
            subagentId: undefined,
            inputUncachedTokens: 20,
          },
          {
            ...base,
            key: 'c',
            sessionId: 'session-c',
            sessionTitle: 'Unpriced session',
            subagentId: undefined,
            inputUncachedTokens: 30,
          },
        ],
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    const empty = {
      contributions: [],
      status: { sourceId: 'cli', status: 'complete' as const },
    };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService(
      claude,
      {
        price: async (row) => ({
          costUsd:
            row.sessionId === 'session-c'
              ? null
              : row.sessionId === 'session-b'
                ? 2
                : 1,
          cacheSavingsUsd: null,
          costSource:
            row.sessionId === 'session-c'
              ? ('unpriced' as const)
              : ('model-priced' as const),
          priceSource: 'bundled' as const,
        }),
      },
      { warn: jest.fn() },
    );
    const summary = await service.summarize({ range: 7 }, '');
    expect(summary.topSessions?.map((row) => row.sessionId)).toEqual([
      'session-b',
      'session-a',
      'session-c',
    ]);
    expect(summary.sessionCount).toBe(3);
    expect(summary.messageCount).toBe(3);
    expect(summary.subagentCount).toBe(1);
    expect(summary.topSessions?.[2]).toMatchObject({
      costUsd: null,
      unpriced: true,
    });
  });

  it('shows the model with the greatest session cost, breaking ties by tokens', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = {
      key: 'a',
      sessionId: 'session-a',
      timestampMs: today,
      providerId: 'anthropic',
      modelId: 'costly',
      inputUncachedTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      sourceId: 'claude-ledger',
    };
    const claude: UsageSource = {
      read: async () => ({
        contributions: [
          base,
          { ...base, key: 'b' },
          { ...base, key: 'c', modelId: 'cheap', inputUncachedTokens: 100 },
          { ...base, key: 'd', sessionId: 'session-b', modelId: 'tie-small' },
          {
            ...base,
            key: 'e',
            sessionId: 'session-b',
            modelId: 'tie-large',
            inputUncachedTokens: 10,
          },
        ],
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    const empty = {
      contributions: [],
      status: { sourceId: 'cli', status: 'complete' as const },
    };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService(
      claude,
      {
        price: async (row) => ({
          costUsd:
            row.sessionId === 'session-b'
              ? null
              : row.modelId === 'costly'
                ? 3
                : 5,
          cacheSavingsUsd: null,
          costSource:
            row.sessionId === 'session-b'
              ? ('unpriced' as const)
              : ('model-priced' as const),
          priceSource: 'bundled' as const,
        }),
      },
      { warn: jest.fn() },
    );
    const summary = await service.summarize({ range: 7 }, '');
    expect(
      summary.topSessions?.find((row) => row.sessionId === 'session-a')
        ?.modelId,
    ).toBe('costly');
    expect(
      summary.topSessions?.find((row) => row.sessionId === 'session-b')
        ?.modelId,
    ).toBe('tie-large');
  });

  it('prices live rows by the original model before bucketing invalid output IDs', async () => {
    const base: UsageContribution = {
      key: 'a',
      sessionId: 'a',
      timestampMs: Date.now(),
      providerId: 'anthropic',
      modelId: 'opus[1m]',
      inputUncachedTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      sourceId: 'claude-ledger',
    };
    const contributions = [
      base,
      { ...base, key: 'b', sessionId: 'b', modelId: '<synthetic>' },
    ];
    const status = { sourceId: 'claude-ledger', status: 'complete' as const };
    for (const source of [
      CodexSource,
      OpenCodeSource,
      GrokSource,
      KimiSource,
      CliSessionSource,
    ]) {
      jest.spyOn(source.prototype, 'read').mockResolvedValue({
        contributions: [],
        status: { ...status, sourceId: 'cli' },
      });
    }
    const warn = jest.fn();
    const priced: string[] = [];
    const service = new UsageAnalyticsService(
      { read: async () => ({ contributions, status }) },
      {
        price: async (row) => {
          priced.push(row.modelId);
          return {
            costUsd: 1,
            cacheSavingsUsd: null,
            costSource: 'model-priced',
            priceSource: 'bundled',
          };
        },
      },
      { warn },
    );
    const summary = await service.summarize({ range: 7 }, '');
    expect(priced).toEqual(['opus[1m]', '<synthetic>']);
    expect(summary.facts.map((row) => row.modelId).sort()).toEqual([
      UNATTRIBUTED_MODEL_ID,
      'opus[1m]',
    ]);
    expect(summary.topSessions?.map((row) => row.modelId)).toEqual([
      'opus[1m]',
      UNATTRIBUTED_MODEL_ID,
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps facts when a session id cannot be represented in the RPC response', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const row: UsageContribution = {
      key: 'a',
      sessionId: 'invalid session id',
      timestampMs: today,
      providerId: 'anthropic',
      modelId: 'm',
      inputUncachedTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      sourceId: 'claude-ledger',
    };
    const claude: UsageSource = {
      read: async () => ({
        contributions: [row, { ...row, key: 'b', sessionId: 'x'.repeat(161) }],
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    const empty = {
      contributions: [],
      status: { sourceId: 'cli', status: 'complete' as const },
    };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const warn = jest.fn();
    const service = new UsageAnalyticsService(
      claude,
      {
        price: async () => ({
          costUsd: 1,
          cacheSavingsUsd: null,
          costSource: 'model-priced',
          priceSource: 'bundled',
        }),
      },
      { warn },
    );
    const summary = await service.summarize({ range: 7 }, '');
    expect(summary.facts[0].inputUncachedTokens).toBe(20);
    expect(summary.topSessions).toEqual([]);
    expect(summary.sessionCount).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[UsageAnalytics] Invalid session id omitted',
      { sourceId: 'claude-ledger' },
    );
  });

  it('does not count the contribution beyond the fact limit in sessions', async () => {
    reportFactGroupsNearLimit(1);
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = {
      key: 'a',
      timestampMs: today,
      providerId: 'anthropic',
      modelId: 'm',
      inputUncachedTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      sourceId: 'claude-ledger',
    };
    // The first contribution takes the last free fact; the second is beyond the limit.
    const contributions: UsageContribution[] = [
      base,
      {
        ...base,
        key: 'overflow',
        modelId: 'overflow',
        sessionId: 'session-overflow',
      },
    ];
    const claude: UsageSource = {
      read: async () => ({
        contributions,
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    const service = new UsageAnalyticsService(
      claude,
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
    );
    const summary = await service.summarize({ range: 7 }, '');
    expect(summary.facts.map((fact) => fact.modelId)).toEqual(['m']);
    expect(summary.sources[0]).toMatchObject({
      status: 'partial',
      reason: 'fact-limit',
    });
    expect(summary.sessionCount).toBe(0);
    expect(summary.messageCount).toBe(0);
    expect(summary.topSessions).toEqual([]);
  });

  it('deduplicates and groups day/provider/model, keeps unpriced null, and propagates partial status', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = {
      key: 'a',
      timestampMs: today,
      providerId: 'anthropic',
      modelId: 'm',
      inputUncachedTokens: 10,
      cacheReadTokens: 2,
      cacheWriteTokens: 0,
      outputTokens: 3,
      sourceId: 'claude-ledger',
    };
    const claude: UsageSource = {
      read: async () => ({
        contributions: [
          base,
          base,
          { ...base, key: 'b', inputUncachedTokens: 4 },
        ],
        status: {
          sourceId: 'claude-ledger',
          status: 'partial',
          reason: 'One file unreadable',
        },
      }),
    };
    const empty = {
      contributions: [],
      status: { sourceId: 'cli', status: 'complete' as const },
    };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService(
      claude,
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
    );
    const summary = await service.summarize({ range: 7 }, '');
    expect(summary.facts).toHaveLength(1);
    expect(summary.facts[0]).toMatchObject({
      providerId: 'anthropic',
      modelId: 'm',
      inputUncachedTokens: 14,
      cacheReadTokens: 4,
      costUsd: null,
      costSource: 'unpriced',
    });
    expect(summary.sources[0]).toMatchObject({
      status: 'partial',
      reason: 'One file unreadable',
    });
  });

  it('returns finished sources and a time-budget partial status on abort', async () => {
    const budget = new AbortController();
    const claude: UsageSource = {
      read: async () => ({
        contributions: [],
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    jest.spyOn(CodexSource.prototype, 'read').mockImplementation(async () => {
      budget.abort();
      throw new DOMException('Aborted', 'AbortError');
    });
    const service = new UsageAnalyticsService(
      claude,
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
    );
    const summary = await service.summarize({ range: 7 }, '', budget.signal);
    expect(summary.sources[0]).toMatchObject({
      sourceId: 'claude-ledger',
      status: 'complete',
    });
    expect(summary.sources[1]).toMatchObject({
      sourceId: 'codex',
      status: 'partial',
      reason: 'time-budget',
    });
    expect(summary.sources[2]).toMatchObject({
      sourceId: 'opencode',
      status: 'unavailable',
      reason: 'time-budget',
    });
  });

  it('stops waiting on a pending price lookup when the parent budget aborts', async () => {
    const budget = new AbortController();
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const row: UsageContribution = {
      key: 'a',
      timestampMs: today,
      providerId: 'anthropic',
      modelId: 'm',
      inputUncachedTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 1,
      sourceId: 'claude-ledger',
    };
    const claude: UsageSource = {
      read: async () => ({
        contributions: [row],
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    const empty = {
      contributions: [],
      status: { sourceId: 'cli', status: 'complete' as const },
    };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const price = jest.fn(() => {
      budget.abort();
      return new Promise<never>(() => undefined);
    });
    const service = new UsageAnalyticsService(
      claude,
      { price },
      { warn: jest.fn() },
    );
    const summary = await service.summarize({ range: 7 }, '', budget.signal);
    expect(price).toHaveBeenCalledTimes(1);
    expect(summary.facts).toHaveLength(0);
    expect(summary.sources[0]).toMatchObject({
      sourceId: 'claude-ledger',
      status: 'partial',
      reason: 'time-budget',
    });
  });
});

/**
 * Makes the service's fact map report that only `freeFacts` entries are left
 * under the 100,000-fact response limit. A real fill prices and validates
 * 100,000 contributions, which passes the Jest time limit on a slow host. Only a
 * map with fact keys (they start with the day) reports the higher size. The real
 * limit with 100,000 rows is covered by the SQL fact cap test.
 */
function reportFactGroupsNearLimit(freeFacts: number): void {
  const realSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size')?.get;
  if (!realSize) throw new Error('Map size getter not found');
  jest.spyOn(Map.prototype, 'size', 'get').mockImplementation(function (
    this: Map<unknown, unknown>,
  ) {
    const size: number = realSize.call(this);
    const firstKey: unknown = this.keys().next().value;
    const holdsFacts =
      typeof firstKey === 'string' && /^\["\d{4}-\d{2}-\d{2}",/.test(firstKey);
    return holdsFacts ? size + 100_000 - freeFacts : size;
  });
}

/**
 * A `SessionStatsRepository` whose every summary read is a spy with an empty
 * answer (m11). Tests override single reads with `jest.mocked(...)`.
 */
function mockStatsRepository(
  repositoryTotals: (
    id: string,
  ) => Awaited<ReturnType<SessionStatsRepository['getRepositoryUsageTotals']>>,
): SessionStatsRepository {
  const repository = new SessionStatsRepository({
    ready: async () => {
      throw new Error('unused');
    },
  });
  jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
  jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
  jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
  jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(0);
  jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(0);
  jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
  jest.spyOn(repository, 'getWorkspaceRepositoryIds').mockResolvedValue([]);
  jest.spyOn(repository, 'getOtherWorktreeValuationRows').mockResolvedValue([]);
  jest
    .spyOn(repository, 'getRepositoryUsageTotals')
    .mockImplementation(async (id) => repositoryTotals(id));
  jest
    .spyOn(repository, 'getRepositoryWorktreeTotals')
    .mockResolvedValue({ total: 0, rows: [] });
  jest.spyOn(repository, 'getGrokReplayCostEvidence').mockResolvedValue([]);
  jest.spyOn(repository, 'getUsageImportStatuses').mockResolvedValue([]);
  jest.spyOn(repository, 'findWorkspaceGrokTurn').mockResolvedValue(undefined);
  jest.spyOn(repository, 'hasWorkspaceKimiTurn').mockResolvedValue(false);
  jest.spyOn(repository, 'hasWorkspaceOpenCodeTurn').mockResolvedValue(false);
  jest.spyOn(repository, 'hasWorkspaceCodexRun').mockResolvedValue(false);
  jest.spyOn(repository, 'codexReplayCounts').mockResolvedValue(new Map());
  jest.spyOn(repository, 'codexLaneWindows').mockResolvedValue([]);
  jest
    .spyOn(repository, 'readWorkspaceUsageSnapshot')
    .mockImplementation(stubSnapshot);
  return repository;
}

describe('UsageAnalyticsService with the session store', () => {
  const DAY = 86_400_000;
  const today = Math.floor(Date.now() / DAY) * DAY;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const empty = {
    contributions: [],
    status: { sourceId: 'codex', status: 'complete' as const },
  };
  const unpriced = {
    price: async () => ({
      costUsd: null,
      cacheSavingsUsd: null,
      costSource: 'unpriced' as const,
      priceSource: 'unavailable' as const,
    }),
  };
  const importRow = (
    sourceId: string,
    state: UsageImportStatus['state'],
    fields: Partial<UsageImportStatus> = {},
  ): UsageImportStatus => ({
    sourceId,
    state,
    windowStartMs: null,
    firstPassStartedAtMs: null,
    caughtUpAtMs: null,
    lastPassAtMs: null,
    cycleIncomplete: false,
    lastError: null,
    malformedRecords: 0,
    skippedRecords: 0,
    updatedAtMs: today,
    ...fields,
  });
  const ledgerRow = (fields: Record<string, unknown> = {}) => ({
    day: day(today),
    provider_id: 'anthropic',
    model_id: 'claude-sonnet-4',
    source: 'live',
    cost_authority: 'unpriced',
    input_tokens: 1,
    output_tokens: 1,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    known_cost_micro_usd: null,
    has_unpriced: 1,
    session_count: 1,
    ...fields,
  });
  const repositoryTotals = (repositoryId: string) => ({
    repositoryId,
    worktreePaths: ['C:/repo', 'C:/repo-wt'],
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    knownCostMicroUsd: 250_000,
    hasUnknownTokens: false,
  });
  /** A live reader result for `sourceId` holding `contributions`. */
  const liveResult = (
    sourceId: string,
    contributions: UsageContribution[] = [],
  ): UsageSourceResult => ({
    contributions,
    status: { sourceId, status: 'complete' },
  });
  /** A caught-up collector whose last cycle started a minute ago, as a healthy worker leaves it. */
  const caughtUpRow = (
    sourceId: string,
    fields: Partial<UsageImportStatus> = {},
  ): UsageImportStatus =>
    importRow(sourceId, 'caught-up', {
      caughtUpAtMs: Date.now() - 60_000,
      lastPassAtMs: Date.now() - 60_000,
      ...fields,
    });
  const turn = (
    sourceId: string,
    key: string,
    timestampMs: number,
    fields: Partial<UsageContribution> = {},
  ): UsageContribution => ({
    key,
    timestampMs,
    providerId: sourceId,
    modelId: `${sourceId}-model`,
    sourceId,
    sessionId: `${sourceId}-session`,
    inputUncachedTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 1,
    requestCount: 1,
    ...fields,
  });
  const liveTokens = (summary: UsageSummary, sourceId: string): number =>
    summary.facts
      .filter((fact) => fact.sourceId === sourceId)
      .reduce(
        (sum, fact) =>
          sum +
          fact.inputUncachedTokens +
          fact.outputTokens +
          fact.cacheReadTokens +
          fact.cacheWriteTokens,
        0,
      );
  let repository: SessionStatsRepository;
  let liveReads: Record<'opencode' | 'grok' | 'kimi-cli', jest.SpyInstance>;

  beforeEach(() => {
    repository = mockStatsRepository(repositoryTotals);
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    liveReads = {
      opencode: jest
        .spyOn(OpenCodeSource.prototype, 'read')
        .mockResolvedValue(liveResult('opencode')),
      grok: jest
        .spyOn(GrokSource.prototype, 'read')
        .mockResolvedValue(liveResult('grok')),
      'kimi-cli': jest
        .spyOn(KimiSource.prototype, 'read')
        .mockResolvedValue(liveResult('kimi-cli')),
    };
  });
  afterEach(() => jest.restoreAllMocks());

  const summarize = (
    signal?: AbortSignal,
    refresh?: { requestRefresh(): void },
    range: UsageSummaryParams['range'] = 7,
    health?: UsageImportHealth,
  ) =>
    new UsageAnalyticsService(
      {
        read: async () => {
          throw new Error('JSONL should not run');
        },
      },
      unpriced,
      { warn: jest.fn() },
      repository,
      refresh,
      health,
    ).summarize({ range }, 'C:/workspace', signal);
  const source = (
    summary: UsageSummary,
    sourceId: string,
  ): UsageSourceStatus | undefined =>
    summary.sources.find((status) => status.sourceId === sourceId);

  it.each([
    { label: 'named accounts', heldRef: 'profile-a', fallbackRef: 'profile-b' },
    {
      label: 'legacy ambient with no reference',
      heldRef: 'ambient:beef',
      fallbackRef: undefined,
    },
    {
      label: 'legacy ambient with an explicit reference',
      heldRef: 'ambient:beef',
      fallbackRef: 'ambient',
    },
  ])(
    'suppresses Codex fallback only for the account with a live turn ($label)',
    async ({ heldRef, fallbackRef }) => {
      const sessionId = 'shared-thread';
      const fallbackAccount =
        fallbackRef === undefined ? {} : { accountRef: fallbackRef };
      stubCodexThread(repository, heldRef, sessionId, { checkpoint: true });
      jest.mocked(repository.getWorkspaceUsageGroups).mockResolvedValue([
        ledgerRow({
          provider_id: 'openai-codex',
          model_id: 'gpt',
          input_tokens: 30,
          output_tokens: 0,
        }),
      ]);
      jest.mocked(repository.getWorkspaceMessageCount).mockResolvedValue(1);
      const held = turn('codex', 'held', today, {
        sessionId,
        accountRef: heldRef,
        inputUncachedTokens: 90,
      });
      const fallback = turn('codex', 'fallback', today, {
        sessionId,
        ...fallbackAccount,
      });
      jest
        .mocked(CodexSource.prototype.read)
        .mockResolvedValue(
          liveResult('codex', [held, fallback, held, fallback]),
        );

      const summary = await summarize();

      expect(liveTokens(summary, 'claude-ledger')).toBe(30);
      expect(liveTokens(summary, 'codex')).toBe(11);
      expect(summary.messageCount).toBe(2);
      expect(repository.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(1);
      expect(repository.hasWorkspaceCodexRun).not.toHaveBeenCalled();
    },
  );

  it('suppresses a Codex fallback event only inside the lane turn span and keeps the rest of the rollout', async () => {
    const inside = turn('codex', 'inside', today + 10, {
      sessionId: 'lane-thread',
    });
    const outside = turn('codex', 'outside', today + 500, {
      sessionId: 'lane-thread',
    });
    stubCodexThread(repository, 'ambient', 'lane-thread', {
      laneWindows: [{ startMs: today, endMs: today + 100 }],
    });
    jest.mocked(repository.getWorkspaceUsageGroups).mockResolvedValue([]);
    jest
      .mocked(CodexSource.prototype.read)
      .mockResolvedValue(liveResult('codex', [inside, outside]));

    const summary = await summarize();

    expect(liveTokens(summary, 'codex')).toBe(11);
    expect(repository.codexLaneWindows).not.toHaveBeenCalled();
  });

  it('counts a named replay once and keeps the unimported tail of the same rollout', async () => {
    const first = turn('codex', 'imported', today, { accountRef: 'profile-a' });
    const tail = {
      ...first,
      key: 'tail',
      timestampMs: today + 1,
      inputUncachedTokens: 20,
    };
    stubCodexThread(repository, 'profile-a', first.sessionId ?? '', {
      replayCounts: new Map([[today, 1]]),
    });
    jest.mocked(repository.getWorkspaceUsageGroups).mockResolvedValue([
      ledgerRow({
        provider_id: 'openai-codex',
        model_id: 'gpt',
        input_tokens: 10,
        output_tokens: 1,
      }),
    ]);
    jest.mocked(repository.getWorkspaceMessageCount).mockResolvedValue(1);
    jest
      .mocked(CodexSource.prototype.read)
      .mockResolvedValue(liveResult('codex', [first, first, tail]));

    const summary = await summarize();

    expect(liveTokens(summary, 'claude-ledger')).toBe(11);
    expect(liveTokens(summary, 'codex')).toBe(21);
    expect(summary.messageCount).toBe(2);
    // The replay multiplicities come from the same snapshot as the ledger totals.
    expect(repository.codexReplayCounts).not.toHaveBeenCalled();
  });

  it('starts no shared work when the caller aborts during the change token read', async () => {
    const controller = new AbortController();
    jest
      .spyOn(repository, 'getLedgerChangeToken')
      .mockImplementation(async () => {
        controller.abort();
        return 'token';
      });

    const summary = await summarize(controller.signal);
    // Shared work without a caller would start its readers in these turns.
    for (let turnIndex = 0; turnIndex < 5; turnIndex += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    expect(source(summary, 'claude-ledger')?.status).not.toBe('complete');
    expect(CodexSource.prototype.read).not.toHaveBeenCalled();
    expect(repository.readWorkspaceUsageSnapshot).not.toHaveBeenCalled();
  });

  it('returns a valid cached summary when the caller aborts during the change token read', async () => {
    const controller = new AbortController();
    const token = jest
      .spyOn(repository, 'getLedgerChangeToken')
      .mockResolvedValue('token');
    // Only a priced summary is cached.
    jest
      .mocked(CodexSource.prototype.read)
      .mockResolvedValue(liveResult('codex', [turn('codex', 'priced', today)]));
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: 1,
          cacheSavingsUsd: null,
          costSource: 'model-priced',
          priceSource: 'bundled',
        }),
      },
      { warn: jest.fn() },
      repository,
    );
    const first = await service.summarize({ range: 7 }, 'C:/workspace');
    token.mockImplementation(async () => {
      controller.abort();
      return 'token';
    });

    await expect(
      service.summarize({ range: 7 }, 'C:/workspace', controller.signal),
    ).resolves.toBe(first);
  });

  it('falls back to the per-thread reads when the ledger snapshot fails', async () => {
    jest
      .mocked(repository.readWorkspaceUsageSnapshot)
      .mockRejectedValue(new Error('fixture read failure'));
    jest.mocked(repository.hasWorkspaceCodexRun).mockResolvedValue(true);
    jest
      .mocked(CodexSource.prototype.read)
      .mockResolvedValue(liveResult('codex', [turn('codex', 'held', today)]));

    const summary = await summarize();

    expect(source(summary, 'claude-ledger')).toMatchObject({
      status: 'unavailable',
      reasonCode: 'source-failed',
    });
    expect(liveTokens(summary, 'codex')).toBe(0);
    expect(repository.hasWorkspaceCodexRun).toHaveBeenCalledWith(
      expect.any(String),
      'codex-session',
      'ambient',
      expect.any(Number),
      expect.any(Number),
      false,
    );
  });

  it('keeps the deadline behavior: an abort during the snapshot leaves the ledger partial and skips counts', async () => {
    const budget = new AbortController();
    jest
      .mocked(repository.readWorkspaceUsageSnapshot)
      .mockImplementation(async () => {
        budget.abort();
        return {
          groups: [ledgerRow({ input_tokens: 5 })],
          codexThreads: new Map(),
        };
      });
    jest
      .mocked(CodexSource.prototype.read)
      .mockResolvedValue(liveResult('codex', [turn('codex', 'held', today)]));

    const summary = await summarize(budget.signal);

    expect(repository.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(1);
    expect(repository.getWorkspaceSessionCount).not.toHaveBeenCalled();
    expect(repository.getWorkspaceTopSessions).not.toHaveBeenCalled();
    expect(source(summary, 'claude-ledger')).toMatchObject({
      status: 'partial',
      reasonCode: 'time-budget',
      reason: 'time-budget',
    });
    expect(source(summary, 'codex')).toMatchObject({
      status: 'partial',
      reason: 'time-budget',
    });
    expect(liveTokens(summary, 'codex')).toBe(0);
  });

  it('passes the whole range and every override to the one snapshot read', async () => {
    const signal = new AbortController().signal;
    await summarize(signal);
    expect(repository.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(1);
    expect(repository.readWorkspaceUsageSnapshot).toHaveBeenCalledWith(
      'C:/workspace',
      today - 6 * DAY,
      today + DAY,
      [],
      { excludeReplayProviders: ['grok', 'kimi-cli', 'opencode'] },
      expect.any(AbortSignal),
    );
    // The same filter as the other ledger reads of this summary.
    expect(
      jest.mocked(repository.readWorkspaceUsageSnapshot).mock.calls[0][4],
    ).toEqual(jest.mocked(repository.getWorkspaceTopSessions).mock.calls[0][4]);
  });

  it('counts equal Codex contribution keys once per account', async () => {
    const first = turn('codex', 'shared-key', today, {
      accountRef: 'profile-a',
    });
    const second = {
      ...first,
      accountRef: 'profile-b',
      inputUncachedTokens: 20,
    };
    const legacy = turn('codex', 'shared-key', today, {
      inputUncachedTokens: 30,
    });
    const explicitAmbient = { ...legacy, accountRef: 'ambient' };
    jest
      .mocked(CodexSource.prototype.read)
      .mockResolvedValue(
        liveResult('codex', [first, second, first, legacy, explicitAmbient]),
      );

    const summary = await summarize();

    expect(liveTokens(summary, 'codex')).toBe(63);
    expect(summary.messageCount).toBe(3);
  });

  it('reads caught-up providers from storage and their live readers only for the 10 min tail (AC 1.2)', async () => {
    const lastPassAtMs = Date.now() - 60_000;
    jest
      .mocked(repository.getUsageImportStatuses)
      .mockResolvedValue(
        [
          'grok-updates',
          'kimi-wire',
          'opencode-db',
          'antigravity-transcript',
        ].map((sourceId) => caughtUpRow(sourceId, { lastPassAtMs })),
      );
    const cli = jest.spyOn(CliSessionSource.prototype, 'read');
    const summary = await summarize();
    for (const reader of Object.values(liveReads)) {
      expect(reader).toHaveBeenCalledTimes(1);
      expect(reader).toHaveBeenCalledWith(
        'C:/workspace',
        lastPassAtMs - TAIL_OVERLAP_MS,
        expect.any(Number),
        expect.any(AbortSignal),
      );
    }
    // No provider is in live mode, so no replay row is filtered out of the ledger reads.
    expect(
      jest
        .mocked(repository.getWorkspaceUsageGroups)
        .mock.calls.every((call) => call[4] === undefined),
    ).toBe(true);
    expect(cli).toHaveBeenCalledTimes(1);
    expect(cli.mock.contexts[0]).toMatchObject({ providerId: 'ollama-cloud' });
    expect(summary.sources.map(({ sourceId }) => sourceId)).toEqual([
      'claude-ledger',
      'codex',
      'opencode',
      'grok',
      'kimi-cli',
      'antigravity',
      'ollama-cloud',
    ]);
    expect(source(summary, 'ollama-cloud')).toMatchObject({
      status: 'unavailable',
      reasonCode: 'no-dated-source',
      severity: 'info',
    });
  });

  it.each([
    ['claude-jsonl', 'claude-ledger', 'codex-rollout', 'codex'],
    ['codex-rollout', 'codex', 'claude-jsonl', 'claude-ledger'],
  ])(
    'distinguishes incomplete %s coverage from a healthy re-scan after catch-up',
    async (collector, id, other, otherId) => {
      const statuses = jest.mocked(repository.getUsageImportStatuses);
      const healthy = caughtUpRow(other, { state: 'importing' });
      statuses.mockResolvedValue([
        caughtUpRow(collector, { state: 'importing', cycleIncomplete: true }),
        healthy,
      ]);
      const partial = await summarize();
      expect(
        partial.sources.filter((status) => status.sourceId === id),
      ).toEqual([
        expect.objectContaining({
          status: 'partial',
          reason: PARTIAL_COVERAGE_REASON,
          severity: 'actionable',
        }),
      ]);
      expect(source(partial, otherId)?.status).toBe('complete');

      statuses.mockResolvedValue([
        caughtUpRow(collector, { cycleIncomplete: false }),
        healthy,
      ]);
      expect(source(await summarize(), id)?.status).toBe('complete');
    },
  );

  it('reports incomplete Codex coverage even when the live store is missing', async () => {
    jest.mocked(repository.getUsageImportStatuses).mockResolvedValue([
      caughtUpRow('codex-rollout', {
        state: 'importing',
        cycleIncomplete: true,
      }),
    ]);
    jest.mocked(CodexSource.prototype.read).mockResolvedValue({
      contributions: [],
      status: {
        sourceId: 'codex',
        status: 'unavailable',
        reason: 'Codex session store missing',
      },
    });
    expect(source(await summarize(), 'codex')).toMatchObject({
      status: 'partial',
      reason: PARTIAL_COVERAGE_REASON,
    });
  });

  it('keeps a live Codex time limit visible after a complete import', async () => {
    jest
      .mocked(repository.getUsageImportStatuses)
      .mockResolvedValue([caughtUpRow('codex-rollout')]);
    jest.mocked(CodexSource.prototype.read).mockResolvedValue({
      contributions: [],
      status: { sourceId: 'codex', status: 'partial', reason: 'time-budget' },
    });
    expect(source(await summarize(), 'codex')).toMatchObject({
      status: 'partial',
      reasonCode: 'time-budget',
    });
  });

  it.each<[string, UsageImportStatus, boolean, Record<string, unknown>]>([
    [
      'importing (live mode)',
      importRow('grok-updates', 'importing'),
      false,
      {
        status: 'complete',
        reasonCode: 'importing',
        severity: 'info',
        reason: 'Import in progress; showing live totals',
      },
    ],
    [
      'later cycle importing',
      caughtUpRow('grok-updates', {
        state: 'importing',
        windowStartMs: today - 90 * DAY,
      }),
      false,
      { status: 'complete', coverageStart: day(today - 90 * DAY) },
    ],
    [
      'caught-up',
      caughtUpRow('grok-updates', {
        windowStartMs: today - 90 * DAY,
        skippedRecords: 4_000,
      }),
      false,
      { status: 'complete', coverageStart: day(today - 90 * DAY) },
    ],
    [
      'caught-up with malformed records',
      caughtUpRow('grok-updates', {
        windowStartMs: today,
        malformedRecords: 3,
      }),
      false,
      {
        status: 'partial',
        reasonCode: 'malformed-records',
        severity: 'actionable',
        malformedRecords: 3,
      },
    ],
    [
      'missing',
      caughtUpRow('grok-updates', { state: 'missing' }),
      false,
      {
        status: 'unavailable',
        reasonCode: 'no-local-history',
        severity: 'info',
      },
    ],
    [
      'error without rows',
      caughtUpRow('grok-updates', {
        state: 'error',
        lastError: 'Root listing failed: EACCES',
      }),
      false,
      {
        status: 'unavailable',
        reasonCode: 'source-unreadable',
        severity: 'actionable',
        reason:
          'Root listing failed: EACCES; Import retrying; imported totals shown, newer usage read live',
      },
    ],
    [
      'error with rows',
      caughtUpRow('grok-updates', {
        state: 'error',
        lastError: 'Root listing failed: EACCES',
      }),
      true,
      {
        status: 'partial',
        reasonCode: 'source-unreadable',
        severity: 'actionable',
      },
    ],
  ])('maps a %s import status', async (_name, row, hasRows, expected) => {
    jest.mocked(repository.getUsageImportStatuses).mockResolvedValue([row]);
    if (hasRows)
      jest
        .mocked(repository.getWorkspaceUsageGroups)
        .mockResolvedValue([
          ledgerRow({ provider_id: 'grok', model_id: 'grok-4.5' }),
        ]);
    const summary = await summarize();
    expect(source(summary, 'grok')).toMatchObject({
      sourceId: 'grok',
      ...expected,
    });
    // Skipped records (for example token-less steps) never make a caught-up import a warning.
    if (expected['status'] === 'complete')
      expect(source(summary, 'grok')).toEqual({
        sourceId: 'grok',
        ...expected,
      });
  });

  it('emits collector rows under provider ids and ignores unknown collectors', async () => {
    jest
      .mocked(repository.getUsageImportStatuses)
      .mockResolvedValue([
        caughtUpRow('grok-updates'),
        caughtUpRow('kimi-wire', { state: 'missing' }),
        caughtUpRow('opencode-db'),
        importRow('antigravity-transcript', 'importing'),
        importRow('claude-jsonl', 'error'),
        importRow('retired-collector', 'error'),
      ]);
    const summary = await summarize();
    const ids = summary.sources.map(({ sourceId }) => sourceId);
    for (const collectorId of [
      'grok-updates',
      'kimi-wire',
      'opencode-db',
      'antigravity-transcript',
      'claude-jsonl',
      'retired-collector',
    ]) {
      expect(ids).not.toContain(collectorId);
    }
    expect(source(summary, 'grok')).toMatchObject({ status: 'complete' });
    expect(source(summary, 'kimi-cli')).toMatchObject({
      status: 'unavailable',
      reasonCode: 'no-local-history',
    });
    expect(source(summary, 'opencode')).toMatchObject({ status: 'complete' });
    expect(source(summary, 'antigravity')).toMatchObject({
      status: 'partial',
      reasonCode: 'importing',
    });
  });

  it('shows live totals with the importing note until the import catches up (AC 3.5)', async () => {
    const statuses = jest.mocked(repository.getUsageImportStatuses);
    const live = {
      sourceId: 'opencode',
      status: 'complete',
      reason: 'Import in progress; showing live totals',
      reasonCode: 'importing',
      severity: 'info',
    };
    statuses.mockResolvedValue([]);
    expect(source(await summarize(), 'opencode')).toEqual(live);
    statuses.mockResolvedValue([
      importRow('opencode-db', 'importing', {
        windowStartMs: today - 89 * DAY,
      }),
    ]);
    expect(source(await summarize(), 'opencode')).toEqual(live);
    // A live reader that was cut short keeps its own cause and gains the note.
    liveReads.opencode.mockResolvedValue({
      contributions: [],
      status: {
        sourceId: 'opencode',
        status: 'partial',
        reason: 'time-budget',
      },
    });
    expect(source(await summarize(), 'opencode')).toMatchObject({
      status: 'partial',
      reasonCode: 'time-budget',
      reason: 'time-budget; Import in progress; showing live totals',
    });
    statuses.mockResolvedValue([
      caughtUpRow('opencode-db', { windowStartMs: today - 89 * DAY }),
    ]);
    liveReads.opencode.mockResolvedValue(liveResult('opencode'));
    const caughtUp = source(await summarize(), 'opencode');
    expect(caughtUp).toEqual({
      sourceId: 'opencode',
      status: 'complete',
      coverageStart: day(today - 89 * DAY),
    });
  });

  it('puts every provider with a live reader in live mode when import status cannot be read', async () => {
    jest
      .mocked(repository.getUsageImportStatuses)
      .mockRejectedValue(new Error('locked'));
    const summary = await summarize();
    const fromMs = today - 6 * DAY;
    for (const sourceId of ['opencode', 'grok', 'kimi-cli'] as const) {
      expect(liveReads[sourceId]).toHaveBeenCalledWith(
        'C:/workspace',
        fromMs,
        expect.any(Number),
        expect.any(AbortSignal),
      );
      expect(source(summary, sourceId)).toMatchObject({
        status: 'complete',
        reason: 'Import status could not be read; showing live totals',
      });
    }
    expect(
      jest.mocked(repository.getWorkspaceUsageGroups).mock.calls[0][4],
    ).toEqual({ excludeReplayProviders: ['grok', 'kimi-cli', 'opencode'] });
    // Antigravity has no live reader: its imported rows stay, with an unknown import state.
    expect(source(summary, 'antigravity')).toMatchObject({
      status: 'partial',
      reasonCode: 'source-failed',
      severity: 'actionable',
    });
    expect(source(summary, 'claude-ledger')).toMatchObject({
      status: 'complete',
    });
  });

  it('starts a caught-up 90-day window at or before the range start, with usage only on day 80 (AC 1.6)', async () => {
    const fromMs = today - 89 * DAY;
    jest.mocked(repository.getUsageImportStatuses).mockResolvedValue([
      importRow('kimi-wire', 'caught-up', {
        windowStartMs: today - 90 * DAY,
        caughtUpAtMs: today,
      }),
    ]);
    jest.mocked(repository.getWorkspaceUsageGroups).mockResolvedValue([
      ledgerRow({
        day: day(fromMs + 79 * DAY),
        provider_id: 'kimi-cli',
        model_id: 'kimi-for-coding',
        source: 'replay',
      }),
    ]);
    const summary = await summarize(undefined, undefined, 90);
    const status = source(summary, 'kimi-cli');
    expect(status?.status).toBe('complete');
    expect(
      status?.coverageStart && status.coverageStart <= summary.fromDay,
    ).toBe(true);
    expect(summary.facts).toEqual([
      expect.objectContaining({
        providerId: 'kimi-cli',
        day: day(fromMs + 79 * DAY),
      }),
    ]);
  });

  it('keeps ledger facts, top sessions and counts for a replay-only workspace (AC 1.6)', async () => {
    jest.mocked(repository.getWorkspaceCoverage).mockResolvedValue(null);
    jest.mocked(repository.getWorkspaceUsageGroups).mockResolvedValue([
      ledgerRow({
        provider_id: 'grok',
        model_id: 'grok-4.5',
        source: 'replay',
      }),
    ]);
    jest.mocked(repository.getWorkspaceSessionCount).mockResolvedValue(1);
    jest.mocked(repository.getWorkspaceMessageCount).mockResolvedValue(2);
    jest.mocked(repository.getWorkspaceTopSessions).mockResolvedValue([
      {
        session_id: 'grok-native',
        title: '',
        provider_id: 'grok',
        model_id: 'grok-4.5',
        last_active_ms: today,
        message_count: 2,
        known_cost_micro_usd: null,
        has_unpriced: 1,
        input_tokens: 1,
        output_tokens: 1,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
      },
    ]);
    const summary = await summarize();
    expect(summary.facts).toEqual([
      expect.objectContaining({
        providerId: 'grok',
        sourceId: 'claude-ledger',
      }),
    ]);
    expect(summary.topSessions).toEqual([
      expect.objectContaining({ sessionId: 'grok-native' }),
    ]);
    expect(summary).toMatchObject({ sessionCount: 1, messageCount: 2 });
  });

  it('adds the replay caveat only when a replay row survives deduplication', async () => {
    jest.mocked(repository.getWorkspaceCoverage).mockResolvedValue({
      first_captured_at_ms: today,
      last_captured_at_ms: today,
    });
    // Every replay row was owned by live usage, so the billable groups hold live rows only.
    jest
      .mocked(repository.getWorkspaceUsageGroups)
      .mockResolvedValue([ledgerRow()]);
    const deduped = source(await summarize(), 'claude-ledger');
    expect(deduped).toMatchObject({
      status: 'complete',
      severity: 'info',
      reasonCode: 'permanent-caveat',
      coverageStart: day(today),
    });
    expect(deduped?.reason).not.toContain('Historical replay included');
    jest
      .mocked(repository.getWorkspaceUsageGroups)
      .mockResolvedValue([ledgerRow(), ledgerRow({ source: 'replay' })]);
    expect(source(await summarize(), 'claude-ledger')?.reason).toContain(
      'Historical replay included',
    );
  });

  it('keeps the claude-ledger actionable when valuation is partial', async () => {
    jest
      .mocked(repository.getGrokReplayCostEvidence)
      .mockRejectedValue(new Error('locked'));
    expect(source(await summarize(), 'claude-ledger')).toMatchObject({
      status: 'partial',
      reasonCode: 'valuation-partial',
      severity: 'actionable',
      reason:
        'Stored usage valuation is partial (Grok reported-cost lookup error)',
    });
  });

  it('adds worktree totals and the true worktree count to each repository', async () => {
    jest
      .mocked(repository.getWorkspaceRepositoryIds)
      .mockResolvedValue(['repo-a']);
    const worktree = {
      path: 'C:/repo-wt',
      inputTokens: 4,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      knownCostMicroUsd: 100,
      hasUnknownTokens: false,
    };
    const query = jest
      .mocked(repository.getRepositoryWorktreeTotals)
      .mockResolvedValue({ total: 1_200, rows: [worktree] });
    const summary = await summarize();
    // No provider has caught up, so the replay rows of those with a live reader are left out.
    expect(query).toHaveBeenCalledWith(
      'repo-a',
      expect.any(Number),
      expect.any(Number),
      [],
      expect.any(AbortSignal),
      { excludeReplayProviders: ['grok', 'kimi-cli', 'opencode'] },
    );
    expect(summary.repositories).toEqual([
      {
        ...repositoryTotals('repo-a'),
        worktrees: [worktree],
        worktreeCount: 1_200,
      },
    ]);
  });

  it('keeps repository totals and explains missing worktree totals after the time budget', async () => {
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'performance'],
    });
    try {
      jest
        .mocked(repository.getWorkspaceRepositoryIds)
        .mockResolvedValue(['repo-a']);
      let started: () => void = () => undefined;
      const blocked = new Promise<void>((resolve) => {
        started = resolve;
      });
      jest
        .mocked(repository.getRepositoryWorktreeTotals)
        .mockImplementation(() => {
          started();
          return new Promise(() => undefined);
        });
      const pending = summarize();
      await blocked;
      await jest.advanceTimersByTimeAsync(2_000);
      const summary = await pending;
      expect(summary.repositories).toEqual([
        {
          ...repositoryTotals('repo-a'),
          worktreeTotalsUnavailableReason: 'stopped after the 2 s time budget',
        },
      ]);
      expect(summary.repositories?.[0]).not.toHaveProperty('worktrees');
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives no worktree query once the handler signal aborts, and maps errors to a short reason', async () => {
    const handler = new AbortController();
    jest
      .mocked(repository.getWorkspaceRepositoryIds)
      .mockResolvedValue(['repo-a']);
    jest
      .mocked(repository.getRepositoryUsageTotals)
      .mockImplementation(async (id) => {
        handler.abort();
        return repositoryTotals(id);
      });
    const query = jest.mocked(repository.getRepositoryWorktreeTotals);
    const aborted = await summarize(handler.signal);
    expect(query).not.toHaveBeenCalled();
    expect(aborted.repositories).toEqual([
      {
        ...repositoryTotals('repo-a'),
        worktreeTotalsUnavailableReason:
          'stopped when the usage summary ran out of time',
      },
    ]);

    jest
      .mocked(repository.getRepositoryUsageTotals)
      .mockImplementation(async (id) => repositoryTotals(id));
    query.mockRejectedValue(new Error('SQLITE_BUSY'));
    const failed = await summarize();
    expect(failed.repositories?.[0]).toMatchObject({
      knownCostMicroUsd: 250_000,
      worktreeTotalsUnavailableReason: 'could not be read from the usage store',
    });
    expect(
      failed.repositories?.[0].worktreeTotalsUnavailableReason,
    ).not.toMatch(/^worktree totals/i);
  });

  it('requests a refresh without waiting for it, and works without the refresh binding', async () => {
    const refresh = { requestRefresh: jest.fn() };
    await summarize(undefined, refresh);
    expect(refresh.requestRefresh).toHaveBeenCalledTimes(1);
    await expect(
      summarize(undefined, {
        requestRefresh: () => {
          throw new Error('closed');
        },
      }),
    ).resolves.toMatchObject({ version: 1 });
    await expect(summarize()).resolves.toMatchObject({ version: 1 });
  });

  it('uses the live reader and excludes the replay rows of a provider still importing', async () => {
    jest
      .mocked(repository.getUsageImportStatuses)
      .mockResolvedValue([importRow('grok-updates', 'importing')]);
    liveReads.grok.mockResolvedValue(
      liveResult('grok', [turn('grok', 'g1', today + 1_000)]),
    );
    const summary = await summarize();
    expect(liveReads.grok).toHaveBeenCalledWith(
      'C:/workspace',
      today - 6 * DAY,
      expect.any(Number),
      expect.any(AbortSignal),
    );
    for (const read of [
      repository.getWorkspaceUsageGroups,
      repository.getWorkspaceTopSessions,
    ]) {
      expect(jest.mocked(read).mock.calls[0][4]).toEqual({
        excludeReplayProviders: ['grok', 'kimi-cli', 'opencode'],
      });
    }
    for (const read of [
      repository.getWorkspaceSessionCount,
      repository.getWorkspaceMessageCount,
      repository.getAnalyticsValuationRows,
    ]) {
      expect(jest.mocked(read).mock.calls[0][3]).toEqual({
        excludeReplayProviders: ['grok', 'kimi-cli', 'opencode'],
      });
    }
    expect(repository.findWorkspaceGrokTurn).toHaveBeenCalledWith(
      'C:/workspace',
      'grok-session',
      today + 1_000,
      today - 6 * DAY,
      today + DAY,
      'live',
    );
    expect(liveTokens(summary, 'grok')).toBe(11);
  });

  it('keeps the ledger totals of a provider that caught up and then failed, without dropping them', async () => {
    jest
      .mocked(repository.getUsageImportStatuses)
      .mockResolvedValue([
        caughtUpRow('grok-updates', { state: 'error', lastError: 'locked' }),
      ]);
    jest.mocked(repository.getWorkspaceUsageGroups).mockResolvedValue([
      ledgerRow({
        provider_id: 'grok',
        model_id: 'grok-4.5',
        source: 'replay',
        input_tokens: 40,
        output_tokens: 2,
      }),
    ]);
    const summary = await summarize();
    // Only the providers that never caught up lose their replay rows; Grok keeps all of its own.
    expect(
      jest.mocked(repository.getWorkspaceUsageGroups).mock.calls[0][4],
    ).toEqual({ excludeReplayProviders: ['kimi-cli', 'opencode'] });
    expect(summary.facts).toEqual([
      expect.objectContaining({
        providerId: 'grok',
        sourceId: 'claude-ledger',
        inputUncachedTokens: 40,
        outputTokens: 2,
      }),
    ]);
    expect(source(summary, 'grok')?.reason).toContain(
      'Import retrying; imported totals shown, newer usage read live',
    );
  });

  it('counts a CLI tail turn after a 3-day-old pass once and a turn the import already holds not at all', async () => {
    const lastPassAtMs = Date.now() - 3 * DAY;
    jest
      .mocked(repository.getUsageImportStatuses)
      .mockResolvedValue([caughtUpRow('grok-updates', { lastPassAtMs })]);
    jest.mocked(repository.getWorkspaceUsageGroups).mockResolvedValue([
      ledgerRow({
        provider_id: 'grok',
        model_id: 'grok-4.5',
        source: 'replay',
        input_tokens: 100,
        output_tokens: 5,
      }),
    ]);
    const imported = turn('grok', 'before', lastPassAtMs - 60_000, {
      inputUncachedTokens: 100,
      outputTokens: 5,
    });
    const fresh = turn('grok', 'after', lastPassAtMs + 60_000, {
      inputUncachedTokens: 7,
      outputTokens: 1,
    });
    liveReads.grok.mockResolvedValue(
      liveResult('grok', [
        imported,
        fresh,
        { ...fresh, key: 'mtime', timestampFromFile: true },
      ]),
    );
    jest
      .mocked(repository.findWorkspaceGrokTurn)
      .mockImplementation(async (_workspace, _session, timestampMs) =>
        timestampMs === imported.timestampMs
          ? {
              rowId: 1,
              revision: 1,
              occurredAtMs: timestampMs,
              priced: false,
              inputTokens: 100,
              outputTokens: 5,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            }
          : undefined,
      );
    // No IMPORT_HEALTH binding: the CLI host.
    const summary = await summarize();
    expect(liveReads.grok).toHaveBeenCalledWith(
      'C:/workspace',
      lastPassAtMs - TAIL_OVERLAP_MS,
      expect.any(Number),
      expect.any(AbortSignal),
    );
    expect(repository.findWorkspaceGrokTurn).toHaveBeenCalledWith(
      'C:/workspace',
      'grok-session',
      imported.timestampMs,
      today - 6 * DAY,
      today + DAY,
      'any',
    );
    // The ledger counts the imported turn; the tail adds only the newer one (the mtime-timed row waits for the import).
    expect(liveTokens(summary, 'claude-ledger')).toBe(105);
    expect(liveTokens(summary, 'grok')).toBe(8);
    expect(source(summary, 'grok')).toMatchObject({
      status: 'complete',
      severity: 'info',
      reason: `Imported through ${new Date(lastPassAtMs).toISOString()}; newer usage read live`,
    });
  });

  it('drops a live Grok or Kimi turn the ledger already holds as live usage', async () => {
    liveReads.grok.mockResolvedValue(
      liveResult('grok', [
        turn('grok', 'held', today + 10),
        turn('grok', 'new', today + 20),
      ]),
    );
    liveReads['kimi-cli'].mockResolvedValue(
      liveResult('kimi-cli', [
        turn('kimi-cli', 'held', today + 10),
        turn('kimi-cli', 'new', today + 20),
      ]),
    );
    jest
      .mocked(repository.findWorkspaceGrokTurn)
      .mockImplementation(async (_w, _s, timestampMs) =>
        timestampMs === today + 10
          ? {
              rowId: 1,
              revision: 1,
              occurredAtMs: timestampMs,
              priced: true,
              inputTokens: 10,
              outputTokens: 1,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            }
          : undefined,
      );
    jest
      .mocked(repository.hasWorkspaceKimiTurn)
      .mockImplementation(
        async (_w, _s, timestampMs) => timestampMs === today + 10,
      );
    const summary = await summarize();
    expect(liveTokens(summary, 'grok')).toBe(11);
    expect(liveTokens(summary, 'kimi-cli')).toBe(11);
    expect(repository.hasWorkspaceKimiTurn).toHaveBeenCalledWith(
      'C:/workspace',
      'kimi-cli-session',
      today + 10,
      today - 6 * DAY,
      today + DAY,
      'live',
      undefined,
    );
  });

  it('drops an OpenCode tail turn the import holds and marks a failed tail partial', async () => {
    jest
      .mocked(repository.getUsageImportStatuses)
      .mockResolvedValue([
        caughtUpRow('opencode-db'),
        caughtUpRow('kimi-wire'),
      ]);
    liveReads.opencode.mockResolvedValue(
      liveResult('opencode', [
        turn('opencode', 'held', Date.now() - 1_000),
        turn('opencode', 'new', Date.now() - 500),
      ]),
    );
    jest
      .mocked(repository.hasWorkspaceOpenCodeTurn)
      .mockImplementation(
        async (_w, _s, timestampMs) => timestampMs < Date.now() - 900,
      );
    liveReads['kimi-cli'].mockRejectedValue(new Error('EBUSY'));
    const summary = await summarize();
    expect(liveTokens(summary, 'opencode')).toBe(11);
    expect(repository.hasWorkspaceOpenCodeTurn).toHaveBeenCalledTimes(2);
    expect(source(summary, 'opencode')).toEqual({
      sourceId: 'opencode',
      status: 'complete',
    });
    expect(source(summary, 'kimi-cli')).toMatchObject({
      status: 'partial',
      reasonCode: 'source-failed',
      severity: 'actionable',
      reason: 'Newer usage could not be read live (Usage source failed)',
    });
  });

  it('adds the not-running note while the background import is failed or backing off', async () => {
    jest
      .mocked(repository.getUsageImportStatuses)
      .mockResolvedValue([caughtUpRow('grok-updates')]);
    for (const state of ['failed', 'backing-off'] as const) {
      const summary = await summarize(undefined, undefined, 7, {
        getImportHealth: () => state,
      });
      expect(source(summary, 'grok')).toEqual({
        sourceId: 'grok',
        status: 'complete',
        severity: 'info',
        reason:
          'Background usage import is not running; newer usage read live, except turns without their own timestamp',
      });
    }
    const running = await summarize(undefined, undefined, 7, {
      getImportHealth: () => 'running',
    });
    expect(source(running, 'grok')).toEqual({
      sourceId: 'grok',
      status: 'complete',
    });
  });

  it.each([0, 120])(
    'never starts a 90-day range before the import window on day %i after the first pass',
    async (dayAfter) => {
      const firstPassStartedAtMs = today - dayAfter * DAY;
      const windowStartMs = firstPassStartedAtMs - 90 * DAY;
      jest.mocked(repository.getUsageImportStatuses).mockResolvedValue([
        caughtUpRow('kimi-wire', {
          firstPassStartedAtMs,
          windowStartMs,
          caughtUpAtMs: firstPassStartedAtMs,
        }),
      ]);
      const summary = await summarize(undefined, undefined, 90);
      const fromMs = jest.mocked(repository.getWorkspaceUsageGroups).mock
        .calls[0][1];
      expect(fromMs).toBeGreaterThanOrEqual(windowStartMs);
      expect(
        source(summary, 'kimi-cli')?.coverageStart?.localeCompare(
          summary.fromDay,
        ),
      ).toBeLessThanOrEqual(0);
    },
  );

  it('prices an unpriced live Grok turn from its replay evidence (AC 1.12)', async () => {
    const liveTurn = {
      rowId: 7,
      revision: 1,
      occurredAtMs: today + 5,
      priced: false,
      inputTokens: 200,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const replay = (rowId: number, knownCostMicroUsd: number | null) => ({
      rowId,
      occurredAtMs: today,
      inputTokens: 100,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      knownCostMicroUsd,
      costAuthority:
        knownCostMicroUsd === null
          ? ('unpriced' as const)
          : ('provider-reported' as const),
    });
    jest.mocked(repository.getGrokReplayCostEvidence).mockResolvedValue([
      { liveTurn, replays: [replay(8, 19_169), replay(9, 20_000)] },
      {
        liveTurn: { ...liveTurn, rowId: 10 },
        replays: [replay(11, 19_169), replay(12, null)],
      },
      { liveTurn: { ...liveTurn, rowId: 13 }, replays: [replay(14, 19_169)] },
    ]);
    const groups = jest.mocked(repository.getWorkspaceUsageGroups);
    await summarize();
    const overrides = groups.mock.calls.flatMap(([, , , rows]) => rows ?? []);
    expect(overrides).toEqual([
      {
        rowId: 7,
        revision: 1,
        costMicroUsd: 39_169,
        costBasis: 'reported',
        costAuthority: 'provider-reported',
      },
    ]);
  });
});

describe('UsageAnalyticsService without the session store', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps the live readers and tags their statuses', async () => {
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue({
      contributions: [],
      status: {
        sourceId: 'codex',
        status: 'unavailable',
        reason: 'Codex session store missing',
      },
    });
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue({
      contributions: [],
      status: {
        sourceId: 'opencode',
        status: 'partial',
        reason: 'time-budget',
      },
    });
    jest
      .spyOn(GrokSource.prototype, 'read')
      .mockRejectedValue(new Error('broken'));
    const kimi = jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue({
      contributions: [],
      status: { sourceId: 'kimi-cli', status: 'complete' },
    });
    const service = new UsageAnalyticsService(
      {
        read: async () => ({
          contributions: [],
          status: { sourceId: 'claude-ledger', status: 'complete' },
        }),
      },
      {
        price: async () => ({
          costUsd: null,
          cacheSavingsUsd: null,
          costSource: 'unpriced',
          priceSource: 'unavailable',
        }),
      },
      { warn: jest.fn() },
    );
    const summary = await service.summarize({ range: 7 }, '');
    expect(kimi).toHaveBeenCalledTimes(1);
    expect(summary.sources).toEqual([
      { sourceId: 'claude-ledger', status: 'complete' },
      {
        sourceId: 'codex',
        status: 'unavailable',
        reason: 'Codex session store missing',
        reasonCode: 'no-local-history',
        severity: 'info',
      },
      {
        sourceId: 'opencode',
        status: 'partial',
        reason: 'time-budget',
        reasonCode: 'time-budget',
        severity: 'actionable',
      },
      {
        sourceId: 'grok',
        status: 'unavailable',
        reason: 'Usage source failed',
        reasonCode: 'source-failed',
        severity: 'actionable',
      },
      { sourceId: 'kimi-cli', status: 'complete' },
      expect.objectContaining({
        sourceId: 'antigravity',
        status: 'unavailable',
        reasonCode: 'no-dated-source',
        severity: 'info',
      }),
      expect.objectContaining({
        sourceId: 'ollama-cloud',
        status: 'unavailable',
        reasonCode: 'no-dated-source',
        severity: 'info',
      }),
    ]);
  });
});

describe('UsageAnalyticsService ledger workspace key', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ptah-usage-summary-key-'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each<[NodeJS.Platform, string, string]>([
    // [host, Analytics workspace path, the workspace key a producer wrote]
    ['win32', 'C:\\Users\\Dev\\Proj', 'C:\\Users\\Dev\\Proj'],
    ['win32', 'C:\\Users\\Dev\\Proj', 'c:\\Users\\Dev\\Proj'],
    ['win32', 'C:\\Users\\Dev\\Proj', 'c:/users/dev/proj'],
    ['darwin', '/Users/Dev/Proj', '/Users/Dev/Proj'],
    ['darwin', '/Users/Dev/Proj', '/users/dev/proj'],
    ['linux', '/home/u/Proj', '/home/u/Proj'],
    ['linux', '/home/u/Proj', '/home/u/Proj/'],
  ])(
    'on %s finds usage for %s written as %s, with and without a session record',
    async (platform, root, written) => {
      const original = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: platform });
      const logger = {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
      } as unknown as Logger;
      const store = new SessionStoreDatabase(
        join(dir, 'sessions.sqlite'),
        logger,
        (file) => new DatabaseSync(file) as unknown as SqliteDatabase,
      );
      try {
        const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
        // A provider session keeps its real path in its record; a lane has no record.
        await new SqliteSessionRecordRepository(store, 'electron').upsert({
          sessionId: 'session-a',
          workspacePath: root,
          name: 'Agy session',
          createdAt: today,
          lastActiveAt: today,
          isChild: false,
          summary: {},
          detail: {},
        });
        const repository = new SessionStatsRepository(store);
        const usage = {
          runId: 'run',
          turnId: 'turn',
          modelId: 'gemini',
          providerId: 'antigravity',
          occurredAtMs: today,
          inputTokens: 7,
          outputTokens: 3,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          knownCostMicroUsd: 1_000_000,
          costAuthority: 'model-priced' as const,
          source: 'live' as const,
          pricingVersion: 'v1',
          revision: 1,
          workspaceKey: written,
          host: 'electron',
        };
        await repository.recordUsage({
          ...usage,
          sessionId: 'session-a',
          producer: 'provider-session',
          eventKey: 'a',
        });
        await repository.recordUsage({
          ...usage,
          sessionId: 'lane-b',
          producer: 'cli-lane',
          eventKey: 'b',
        });
        if (platform === 'linux') {
          // Another folder on a case-sensitive file system.
          await repository.recordUsage({
            ...usage,
            sessionId: 'lane-c',
            producer: 'cli-lane',
            eventKey: 'c',
            workspaceKey: '/home/u/proj',
          });
        }
        const empty = {
          contributions: [],
          status: { sourceId: 'external', status: 'complete' as const },
        };
        for (const source of [
          CodexSource,
          OpenCodeSource,
          GrokSource,
          KimiSource,
          CliSessionSource,
        ]) {
          jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
        }
        const service = new UsageAnalyticsService(
          { read: async () => empty },
          {
            price: async () => ({
              costUsd: null,
              cacheSavingsUsd: null,
              costSource: 'unpriced',
              priceSource: 'unavailable',
            }),
          },
          { warn: jest.fn() },
          repository,
        );
        const summary = await service.summarize({ range: 7 }, root);
        expect(summary.facts).toEqual([
          expect.objectContaining({ providerId: 'antigravity', costUsd: 2 }),
        ]);
        expect(summary.sessionCount).toBe(2);
        expect(summary.topSessions?.map((row) => row.sessionId).sort()).toEqual(
          ['lane-b', 'session-a'],
        );
      } finally {
        store.close();
        if (original) Object.defineProperty(process, 'platform', original);
      }
    },
  );
});

describe('UsageAnalyticsService ledger valuation', () => {
  const workspace = 'C:/projects/valuation-fixture';
  const repositoryId = 'repo-a';
  const timestampMs = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 100;
  const empty = {
    contributions: [],
    status: { sourceId: 'external', status: 'complete' as const },
  };
  const usage = {
    sessionId: 'session-a',
    runId: 'run',
    eventKey: 'turn',
    turnId: 'turn',
    modelId: 'claude-opus-5-5-medium',
    providerId: 'antigravity-cli',
    producer: 'cli-lane' as const,
    occurredAtMs: timestampMs,
    inputTokens: 7,
    outputTokens: 3,
    cacheReadTokens: 11,
    cacheWriteTokens: 0,
    knownCostMicroUsd: null,
    costAuthority: 'unpriced' as const,
    source: 'live' as const,
    pricingVersion: null,
    revision: 1,
    workspaceKey: workspace,
    host: 'electron',
    repositoryId,
    worktreePath: workspace,
  };
  let dir: string;
  let store: SessionStoreDatabase;
  let repository: SessionStatsRepository;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ptah-ledger-valuation-'));
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as unknown as Logger;
    store = new SessionStoreDatabase(
      join(dir, 'sessions.sqlite'),
      logger,
      (file) => new DatabaseSync(file) as unknown as SqliteDatabase,
    );
    repository = new SessionStatsRepository(store);
    for (const source of [
      CodexSource,
      OpenCodeSource,
      GrokSource,
      KimiSource,
      CliSessionSource,
    ]) {
      jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
    resetPricingMapForTesting();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('uses captured provider-session prices and values only rows without a price', async () => {
    await repository.recordUsage({
      ...usage,
      producer: 'provider-session',
      costBasis: 'covered-by-subscription',
      knownCostMicroUsd: 250_000,
      costAuthority: 'model-priced',
    });
    await repository.recordUsage({
      ...usage,
      producer: 'provider-session',
      eventKey: 'unpriced',
    });
    const price = jest.fn(async () => ({
      costUsd: 9,
      cacheSavingsUsd: null,
      costSource: 'model-priced' as const,
      priceSource: 'openrouter' as const,
    }));
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      { price },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(price).toHaveBeenCalledTimes(1);
    expect(summary.facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          costUsd: 0.25,
          costBasis: 'covered-by-subscription',
          costSource: 'model-priced',
        }),
        expect.objectContaining({
          costUsd: 9,
          costBasis: 'estimated',
          costSource: 'model-priced',
        }),
      ]),
    );
    expect(summary.topSessions).toEqual([
      expect.objectContaining({ costUsd: 9.25, unpriced: false }),
    ]);
  });

  // Imported Grok replay rows the live turn owns: same native id, inside its coverage window.
  const recordGrokTurn = (
    nativeId: string,
    fields: Partial<Parameters<SessionStatsRepository['recordUsage']>[0]> = {},
  ) =>
    repository.recordUsage({
      ...usage,
      eventKey: nativeId,
      turnId: nativeId,
      sessionId: `ptah-${nativeId}`,
      nativeThreadId: nativeId,
      providerId: 'grok',
      modelId: 'grok-4.5',
      inputTokens: 200,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      occurredAtMs: timestampMs + 5,
      coverageStartMs: timestampMs - 5,
      coverageEndMs: timestampMs + 50,
      knownCostMicroUsd: null,
      costAuthority: 'unpriced',
      ...fields,
    });
  const recordGrokReplay = (
    nativeId: string,
    eventKey: string,
    at: number,
    costMicroUsd: number | null,
    tokens: {
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
    } = {},
  ) =>
    repository.recordUsage({
      ...usage,
      producer: 'transcript-replay',
      source: 'replay',
      sessionId: nativeId,
      runId: nativeId,
      nativeThreadId: nativeId,
      eventKey,
      turnId: eventKey,
      providerId: 'grok',
      modelId: 'grok-4.5',
      occurredAtMs: at,
      inputTokens: 100,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      ...tokens,
      knownCostMicroUsd: costMicroUsd,
      costAuthority: costMicroUsd === null ? 'unpriced' : 'provider-reported',
    });
  const noPrices = () =>
    new UsagePricingService({
      getPricing: async () => null,
      ensureHydrated: async () => false,
    });

  it('prices an unpriced live Grok turn from its replay cost without counting its tokens twice (AC 1.12)', async () => {
    const grokRead = jest.mocked(GrokSource.prototype.read);
    await recordGrokTurn('legacy', {
      inputTokens: 20_900,
      outputTokens: 1,
      coverageEndMs: timestampMs + 5,
    });
    await recordGrokReplay('legacy', 'priced', timestampMs, 39_169, {
      inputTokens: 20_900,
    });
    await recordGrokTurn('legacy-2', {
      inputTokens: 50,
      outputTokens: 1,
      occurredAtMs: timestampMs + 1_005,
      coverageStartMs: timestampMs + 995,
      coverageEndMs: timestampMs + 1_005,
    });
    await recordGrokReplay('legacy-2', 'unpriced', timestampMs + 1_000, null, {
      inputTokens: 50,
    });
    const lastPassAtMs = Date.now() - 60_000;
    jest.spyOn(repository, 'getUsageImportStatuses').mockResolvedValue([
      {
        sourceId: 'grok-updates',
        state: 'caught-up',
        windowStartMs: null,
        firstPassStartedAtMs: null,
        caughtUpAtMs: lastPassAtMs,
        lastPassAtMs,
        lastError: null,
        cycleIncomplete: false,
        malformedRecords: 0,
        skippedRecords: 0,
        updatedAtMs: lastPassAtMs,
      },
    ]);
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      noPrices(),
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, workspace);
    // Caught up: the stored rows count and the live reader only reads the tail.
    expect(grokRead).toHaveBeenCalledWith(
      workspace,
      lastPassAtMs - TAIL_OVERLAP_MS,
      expect.any(Number),
      expect.any(AbortSignal),
    );
    const grok = summary.facts.filter((fact) => fact.providerId === 'grok');
    const tokens = (fact: (typeof grok)[number]) =>
      fact.inputUncachedTokens +
      fact.cacheReadTokens +
      fact.cacheWriteTokens +
      fact.outputTokens;
    // Tokens come from the live rows alone; the owned replay rows are deduplicated.
    expect(grok.reduce((sum, fact) => sum + tokens(fact), 0)).toBe(
      20_900 + 1 + 50 + 1,
    );
    expect(grok).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'claude-ledger',
          costSource: 'provider-reported',
          costBasis: 'reported',
          costUsd: 0.039169,
          inputUncachedTokens: 20_900,
          outputTokens: 1,
        }),
        expect.objectContaining({
          sourceId: 'claude-ledger',
          costSource: 'unpriced',
          costUsd: null,
          inputUncachedTokens: 50,
        }),
      ]),
    );
    expect(grok).toHaveLength(2);
    expect(
      summary.topSessions?.find(
        (session) => session.sessionId === 'ptah-legacy',
      ),
    ).toMatchObject({ costUsd: 0.039169, unpriced: false, tokens: 20_901 });
  });

  it('gives a complete reported Grok cost precedence over the API-rate estimate in every view', async () => {
    await recordGrokTurn('grok-reported');
    await recordGrokReplay('grok-reported', 'r1', timestampMs, 19_169);
    await recordGrokReplay('grok-reported', 'r2', timestampMs + 10, 20_000);
    await recordGrokTurn('grok-estimated');
    const price = jest.fn(async () => ({
      costUsd: 9,
      cacheSavingsUsd: null,
      costSource: 'model-priced' as const,
      costBasis: 'covered-by-subscription' as const,
      priceSource: 'openrouter' as const,
    }));
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      { price },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, workspace);
    // Both unpriced rows took the API-rate estimate first.
    expect(price).toHaveBeenCalledTimes(2);
    expect(summary.facts.filter((fact) => fact.providerId === 'grok')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'claude-ledger',
          costSource: 'provider-reported',
          costBasis: 'reported',
          costUsd: 0.039169,
          inputUncachedTokens: 200,
        }),
        expect.objectContaining({
          sourceId: 'claude-ledger',
          costSource: 'model-priced',
          costBasis: 'covered-by-subscription',
          costUsd: 9,
          inputUncachedTokens: 200,
        }),
      ]),
    );
    expect(
      summary.facts.filter((fact) => fact.providerId === 'grok'),
    ).toHaveLength(2);
    expect(summary.topSessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: 'ptah-grok-reported',
          costUsd: 0.039169,
          unpriced: false,
        }),
        expect.objectContaining({
          sessionId: 'ptah-grok-estimated',
          costUsd: 9,
          unpriced: false,
        }),
      ]),
    );
  });

  it("keeps the estimate when a reported replay covers only one of the live row's two completions", async () => {
    await recordGrokTurn('grok-partial');
    await recordGrokReplay('grok-partial', 'r1', timestampMs, 39_169);
    const price = jest.fn(async () => ({
      costUsd: 9,
      cacheSavingsUsd: null,
      costSource: 'model-priced' as const,
      costBasis: 'covered-by-subscription' as const,
      priceSource: 'openrouter' as const,
    }));
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      { price },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts.filter((fact) => fact.providerId === 'grok')).toEqual([
      expect.objectContaining({
        sourceId: 'claude-ledger',
        costSource: 'model-priced',
        costBasis: 'covered-by-subscription',
        costUsd: 9,
        inputUncachedTokens: 200,
        outputTokens: 2,
      }),
    ]);
  });

  it('does not present a partially reported Grok row as a complete reported cost', async () => {
    await recordGrokTurn('grok-mixed');
    await recordGrokReplay('grok-mixed', 'r1', timestampMs, 39_169);
    await recordGrokReplay('grok-mixed', 'r2', timestampMs + 10, null);
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      noPrices(),
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts.filter((fact) => fact.providerId === 'grok')).toEqual([
      expect.objectContaining({
        sourceId: 'claude-ledger',
        costSource: 'unpriced',
        costUsd: null,
        inputUncachedTokens: 200,
        outputTokens: 2,
      }),
    ]);
    expect(summary.topSessions).toEqual([
      expect.objectContaining({
        sessionId: 'ptah-grok-mixed',
        tokens: 202,
        costUsd: null,
        unpriced: true,
      }),
    ]);
  });

  it('values separate cache buckets per event and uses the same estimates in all ledger views', async () => {
    const router = {
      getPricing: jest.fn(async () => ({
        inputCostPerToken: 0.01,
        outputCostPerToken: 0.02,
        cacheReadCostPerToken: 0.001,
      })),
      ensureHydrated: async () => false,
    };
    registerProviderPricing({
      'anthropic/claude-opus-5-5': await router.getPricing(),
      'claude-opus-5-5': await router.getPricing(),
    });
    const pricing = new UsagePricingService(router);
    const price = jest.spyOn(pricing, 'price');
    await repository.recordUsage(usage);
    await repository.recordUsage({
      ...usage,
      eventKey: 'zero',
      knownCostMicroUsd: 0,
      costAuthority: 'provider-reported',
    });
    await repository.recordUsage({
      ...usage,
      eventKey: 'stored',
      knownCostMicroUsd: 200_000,
      costAuthority: 'model-priced',
    });
    await repository.recordUsage({
      ...usage,
      eventKey: 'missing-cache',
      cacheReadTokens: null,
    });
    await repository.recordUsage({
      ...usage,
      sessionId: 'marker',
      eventKey: 'marker',
      billable: false,
    });
    await repository.recordUsage({
      ...usage,
      sessionId: 'worktree-session',
      eventKey: 'worktree',
      workspaceKey: workspace + '-worktree',
      worktreePath: workspace + '-worktree',
      occurredAtMs: timestampMs + 1,
    });
    const candidates = await repository.getAnalyticsValuationRows(
      workspace,
      timestampMs,
      timestampMs + 2,
    );
    expect(candidates.map((row) => row.timestampMs)).toEqual([timestampMs]);
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      pricing,
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(price).toHaveBeenCalledTimes(2);
    expect(price).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'antigravity',
        inputUncachedTokens: 7,
        outputTokens: 3,
        cacheReadTokens: 11,
        cacheWriteTokens: 0,
      }),
      expect.any(AbortController),
    );
    expect(summary.facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          costUsd: 0.341,
          costSource: 'model-priced',
          inputUncachedTokens: 14,
        }),
        expect.objectContaining({
          costUsd: 0,
          costSource: 'provider-reported',
        }),
        expect.objectContaining({ costUsd: null, costSource: 'unpriced' }),
      ]),
    );
    expect(summary.pricing.source).toBe('openrouter');
    expect(summary.topSessions).toEqual([
      expect.objectContaining({
        sessionId: 'session-a',
        costUsd: 0.341,
        unpriced: true,
      }),
    ]);
    expect(summary.repositories).toEqual([
      expect.objectContaining({ repositoryId, knownCostMicroUsd: 482_000 }),
    ]);
    const stored = await repository.getWorkspaceUsageGroups(
      workspace,
      timestampMs,
      timestampMs + 1,
    );
    expect(stored).toContainEqual(
      expect.objectContaining({
        cost_authority: 'unpriced',
        known_cost_micro_usd: null,
      }),
    );
  });

  function sharedThreadService() {
    jest.mocked(CodexSource.prototype.read).mockRestore();
    const timestamp = new Date(timestampMs).toISOString();
    const date = timestamp.slice(0, 10);
    const roots = [
      {
        root: join(dir, 'owner', 'sessions'),
        accountRef: 'ambient',
        routeFingerprint: 'a1',
      },
      {
        root: join(dir, 'second', 'sessions'),
        accountRef: 'ambient:b2',
        routeFingerprint: 'b2',
      },
    ];
    for (const { root, accountRef } of roots) {
      const folder = join(root, ...date.split('-'));
      mkdirSync(folder, { recursive: true });
      const model = accountRef === 'ambient' ? 'gpt-5' : 'gpt-5.5';
      const records = [
        {
          timestamp,
          type: 'session_meta',
          payload: { id: 'shared', cwd: workspace },
        },
        { timestamp, type: 'turn_context', payload: { model } },
        {
          timestamp,
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: { last_token_usage: { input_tokens: 100 } },
          },
        },
      ];
      writeFileSync(
        join(folder, `rollout-${date}T00-00-00-shared.jsonl`),
        records.map((row) => `${JSON.stringify(row)}\n`).join(''),
      );
    }
    return new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async ({ modelId }) => ({
          costUsd: modelId === 'gpt-5' ? 1 : 2,
          cacheSavingsUsd: null,
          costSource: 'model-priced',
          priceSource: 'bundled',
        }),
      },
      { warn: jest.fn() },
      repository,
      undefined,
      undefined,
      undefined,
      {
        listCodexRoots: async (): Promise<CodexRootListing> => ({
          roots,
          coverage: 'complete',
        }),
      },
    );
  }

  it('keeps fallback sessions and their model prices separate for equal native IDs', async () => {
    const summary = await sharedThreadService().summarize(
      { range: 7 },
      workspace,
    );
    expect(summary.sessionCount).toBe(2);
    expect(summary.topSessions).toEqual([
      expect.objectContaining({
        sessionId: 'shared',
        modelId: 'gpt-5.5',
        costUsd: 2,
      }),
      expect.objectContaining({
        sessionId: 'shared',
        modelId: 'gpt-5',
        costUsd: 1,
      }),
    ]);
  });

  it('counts a non-owner live turn once and prices each ledger row from its own home', async () => {
    const service = sharedThreadService();
    const turn = {
      ...usage,
      nativeThreadId: 'shared',
      providerId: 'codex',
      modelId: '__unattributed__',
      inputTokens: 18,
    };
    await repository.recordUsage({
      ...turn,
      accountRef: 'ambient:b2',
      sessionId: 'second-live',
    });
    const mixed = await service.summarize({ range: 7 }, workspace);
    expect(mixed.facts).toHaveLength(2);
    expect(mixed.facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'codex',
          modelId: 'gpt-5',
          inputUncachedTokens: 100,
        }),
        expect.objectContaining({
          sourceId: 'claude-ledger',
          modelId: 'gpt-5.5',
          inputUncachedTokens: 7,
        }),
      ]),
    );

    await repository.recordUsage({ ...turn, sessionId: 'owner-live' });
    const ledger = await service.summarize({ range: 7 }, workspace);
    expect(ledger.sessionCount).toBe(2);
    expect(ledger.topSessions).toEqual([
      expect.objectContaining({
        sessionId: 'second-live',
        modelId: 'gpt-5.5',
        costUsd: 2,
      }),
      expect.objectContaining({
        sessionId: 'owner-live',
        modelId: 'gpt-5',
        costUsd: 1,
      }),
    ]);
  });

  it('attributes old Codex rows by exact native ID across rollout CWDs without adding disk spend', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, CODEX_HOME: dir });
    jest.mocked(CodexSource.prototype.read).mockRestore();
    const date = new Date(timestampMs).toISOString().slice(0, 10);
    const folder = join(dir, 'sessions', ...date.split('-'));
    mkdirSync(folder, { recursive: true });
    const rollout = (
      filenameId: string,
      nativeId: string,
      models: string[],
    ) => {
      const timestamp = new Date(timestampMs).toISOString();
      const records = [
        {
          timestamp,
          type: 'session_meta',
          payload: { id: nativeId, cwd: 'C:/other/worktree' },
        },
        ...models.map((model) => ({
          timestamp,
          type: 'turn_context',
          payload: { model },
        })),
        {
          timestamp,
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              last_token_usage: { input_tokens: 100, output_tokens: 1 },
            },
          },
        },
      ];
      writeFileSync(
        join(folder, `rollout-${date}T00-00-00-${filenameId}.jsonl`),
        records.map((row) => `${JSON.stringify(row)}\n`).join(''),
      );
    };
    rollout('native-codex', 'native-codex', ['gpt-5.5']);
    rollout('wrong-id', 'different-id', ['gpt-5.5']);
    rollout('conflicting', 'conflicting', ['gpt-5.5', 'gpt-6-luna']);
    await repository.recordUsage({
      ...usage,
      sessionId: 'ptah-codex',
      nativeThreadId: 'native-codex',
      providerId: 'codex',
      modelId: '__unattributed__',
      inputTokens: 18,
    });
    for (const threadId of ['missing', 'wrong-id', 'conflicting']) {
      await repository.recordUsage({
        ...usage,
        sessionId: threadId,
        nativeThreadId: threadId,
        providerId: 'codex',
        modelId: '__unattributed__',
        inputTokens: 18,
      });
    }
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: 0.5,
          cacheSavingsUsd: null,
          costSource: 'model-priced',
          priceSource: 'bundled',
        }),
      },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts).toEqual([
      expect.objectContaining({
        modelId: '__unattributed__',
        costUsd: null,
        inputUncachedTokens: 21,
      }),
      expect.objectContaining({
        modelId: 'gpt-5.5',
        costUsd: 0.5,
        inputUncachedTokens: 7,
        sourceId: 'claude-ledger',
      }),
    ]);
    expect(summary.topSessions?.[0]).toMatchObject({
      modelId: 'gpt-5.5',
      costUsd: 0.5,
    });
  });

  it('leaves Codex usage before the first model unattributed and unpriced', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, CODEX_HOME: dir });
    const timestamp = new Date(timestampMs).toISOString();
    const date = timestamp.slice(0, 10);
    const folder = join(dir, 'sessions', ...date.split('-'));
    mkdirSync(folder, { recursive: true });
    const count = {
      timestamp,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { last_token_usage: { input_tokens: 10, output_tokens: 1 } },
      },
    };
    for (const id of ['imported', 'legacy']) {
      writeFileSync(
        join(folder, `rollout-${date}T00-00-00-${id}.jsonl`),
        [
          { timestamp, type: 'session_meta', payload: { id } },
          count,
          { timestamp, type: 'turn_context', payload: { model: 'gpt-4' } },
          count,
        ]
          .map((row) => `${JSON.stringify(row)}\n`)
          .join(''),
      );
    }
    const row = { ...usage, providerId: 'codex', cacheReadTokens: 0 };
    for (const [eventKey, modelId, inputTokens] of [
      ['before', UNATTRIBUTED_MODEL_ID, 10],
      ['after', 'gpt-4', 20],
    ] as const) {
      await repository.recordUsage({
        ...row,
        sessionId: 'imported',
        nativeThreadId: 'imported',
        runId: 'imported',
        producer: 'transcript-replay',
        source: 'replay',
        eventKey,
        turnId: eventKey,
        modelId,
        inputTokens,
      });
    }
    // A row that predates the rollout import, so only the lookup can withhold its model.
    await repository.recordUsage({
      ...row,
      sessionId: 'legacy',
      nativeThreadId: 'legacy',
      modelId: UNATTRIBUTED_MODEL_ID,
      inputTokens: 40,
    });
    const price = jest.fn(async () => ({
      costUsd: 0.5,
      cacheSavingsUsd: null,
      costSource: 'model-priced' as const,
      priceSource: 'openrouter' as const,
    }));
    const summary = await new UsageAnalyticsService(
      { read: async () => empty },
      { price },
      { warn: jest.fn() },
      repository,
    ).summarize({ range: 7 }, workspace);
    expect(price).toHaveBeenCalledTimes(1);
    expect(
      summary.facts.map((fact) => [
        fact.modelId,
        fact.costUsd,
        fact.inputUncachedTokens,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [UNATTRIBUTED_MODEL_ID, null, 10],
        [UNATTRIBUTED_MODEL_ID, null, 40],
        ['gpt-4', 0.5, 20],
      ]),
    );
    expect(summary.facts).toHaveLength(3);
  });

  it('prices known models and enriches legacy rows before a slow Codex spend scan finishes', async () => {
    await repository.recordUsage(usage);
    await repository.recordUsage({
      ...usage,
      sessionId: 'legacy',
      nativeThreadId: 'native',
      providerId: 'codex',
      modelId: '__unattributed__',
    });
    let finishScan: (result: UsageSourceResult) => void = () => undefined;
    jest.mocked(CodexSource.prototype.read).mockReturnValue(
      new Promise((resolve) => {
        finishScan = resolve;
      }),
    );
    const price = jest.fn(async () => ({
      costUsd: 0.5,
      cacheSavingsUsd: null,
      costSource: 'model-priced' as const,
      priceSource: 'bundled' as const,
    }));
    jest
      .spyOn(CodexSource.prototype, 'readLedgerModels')
      .mockImplementation(async () => {
        expect(price).toHaveBeenCalledTimes(1);
        finishScan({
          contributions: [],
          status: {
            sourceId: 'codex',
            status: 'partial',
            reason: 'time-budget',
          },
        });
        return new Map([['native', 'gpt-5.5']]);
      });
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      { price },
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ providerId: 'antigravity', costUsd: 0.5 }),
        expect.objectContaining({
          providerId: 'openai-codex',
          modelId: 'gpt-5.5',
          costUsd: 0.5,
        }),
      ]),
    );
    expect(summary.sources).toContainEqual(
      expect.objectContaining({ sourceId: 'codex', reason: 'time-budget' }),
    );
    expect(
      summary.sources.find(({ sourceId }) => sourceId === 'claude-ledger')
        ?.reason,
    ).not.toContain('Stored usage valuation is partial');
  });

  it.each([
    ['makes no model lookup for withdrawn rows alone', false],
    ['looks up only the legacy thread beside withdrawn rows', true],
  ])('%s', async (_name, withLegacy) => {
    const row = {
      ...usage,
      providerId: 'codex',
      modelId: UNATTRIBUTED_MODEL_ID,
    };
    await repository.recordUsage({
      ...row,
      sessionId: 'withdrawn',
      nativeThreadId: 'withdrawn',
      producer: 'transcript-replay',
      source: 'replay',
      cacheWriteTokens: 0,
    });
    if (withLegacy)
      await repository.recordUsage({
        ...row,
        sessionId: 'legacy',
        nativeThreadId: 'legacy',
      });
    const lookup = jest
      .spyOn(CodexSource.prototype, 'readAccountModels')
      .mockResolvedValue(new Map());
    await new UsageAnalyticsService(
      { read: async () => empty },
      { price: jest.fn() },
      { warn: jest.fn() },
      repository,
    ).summarize({ range: 7 }, workspace);
    expect(lookup.mock.calls.map(([threads]) => threads)).toEqual(
      withLegacy ? [new Map([['ambient', new Set(['legacy'])]])] : [],
    );
  });

  it('reports a model lookup deadline and keeps completed known-model pricing', async () => {
    await repository.recordUsage(usage);
    await repository.recordUsage({
      ...usage,
      sessionId: 'legacy',
      nativeThreadId: 'native',
      providerId: 'codex',
      modelId: '__unattributed__',
    });
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const modelBudget = new AbortController();
    jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) =>
        ms === 5_000 ? modelBudget.signal : timeout(ms),
      );
    jest
      .spyOn(CodexSource.prototype, 'readLedgerModels')
      .mockImplementation(() => {
        queueMicrotask(() => modelBudget.abort());
        return new Promise(() => undefined);
      });
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      new UsagePricingService({
        getPricing: async () => null,
        ensureHydrated: async () => false,
      }),
      { warn: jest.fn() },
      repository,
    );
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          providerId: 'antigravity',
          costSource: 'model-priced',
        }),
        expect.objectContaining({ modelId: '__unattributed__', costUsd: null }),
      ]),
    );
    expect(summary.sources).toContainEqual(
      expect.objectContaining({
        sourceId: 'claude-ledger',
        reason:
          'Stored usage valuation is partial (Codex model lookup time budget)',
      }),
    );
  });

  it.each(['row limit', 'candidate read error'])(
    'reports the workspace valuation %s',
    async (reason) => {
      await repository.recordUsage(usage);
      const candidates = await repository.getAnalyticsValuationRows(
        workspace,
        timestampMs,
        timestampMs + 1,
      );
      const read = jest.spyOn(repository, 'getAnalyticsValuationRows');
      if (reason === 'row limit') {
        const overflow = { ...candidates[0], needsPrice: 0 };
        read.mockResolvedValue([
          ...candidates,
          ...Array<typeof overflow>(ANALYTICS_VALUATION_LIMIT).fill(overflow),
        ]);
      } else {
        read.mockRejectedValue(new Error('fixture read failure'));
      }
      const service = new UsageAnalyticsService(
        { read: async () => empty },
        new UsagePricingService({
          getPricing: async () => null,
          ensureHydrated: async () => false,
        }),
        { warn: jest.fn() },
        repository,
      );
      const summary = await service.summarize({ range: 7 }, workspace);
      expect(summary.sources).toContainEqual(
        expect.objectContaining({
          sourceId: 'claude-ledger',
          reason: `Stored usage valuation is partial (${reason})`,
        }),
      );
    },
  );

  it.each(['row limit', 'time budget'])(
    'reports a foreign valuation %s on the repository only',
    async (reason) => {
      await repository.recordUsage(usage);
      await repository.recordUsage({
        ...usage,
        sessionId: 'foreign',
        modelId: 'gemini-4-neon',
        workspaceKey: workspace + '-worktree',
        worktreePath: workspace + '-worktree',
      });
      const foreign = await repository.getOtherWorktreeValuationRows(
        workspace,
        repositoryId,
        timestampMs,
        timestampMs + 1,
      );
      const foreignBudget = new AbortController();
      const pricing = new UsagePricingService({
        getPricing: async () => null,
        ensureHydrated: async () => false,
      });
      if (reason === 'row limit') {
        const overflow = { ...foreign[0], needsPrice: 0 };
        jest
          .spyOn(repository, 'getOtherWorktreeValuationRows')
          .mockResolvedValue([
            ...foreign,
            ...Array<typeof overflow>(ANALYTICS_VALUATION_LIMIT).fill(overflow),
          ]);
      } else {
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        jest
          .spyOn(AbortSignal, 'timeout')
          .mockImplementationOnce(timeout)
          .mockImplementationOnce(() => foreignBudget.signal);
        const price = pricing.price.bind(pricing);
        jest.spyOn(pricing, 'price').mockImplementation((fact, budget) => {
          if (fact.modelId !== 'gemini-4-neon') return price(fact, budget);
          queueMicrotask(() => foreignBudget.abort());
          return new Promise(() => undefined);
        });
      }
      const service = new UsageAnalyticsService(
        { read: async () => empty },
        pricing,
        { warn: jest.fn() },
        repository,
      );
      const summary = await service.summarize({ range: 7 }, workspace);
      expect(summary.repositories).toEqual([
        expect.objectContaining({
          repositoryId,
          valuationPartialReason: `Other worktree valuation reached its ${reason}`,
        }),
      ]);
      expect(summary.facts).toEqual([
        expect.objectContaining({
          modelId: usage.modelId,
          costSource: 'model-priced',
        }),
      ]);
      expect(
        summary.sources.find(({ sourceId }) => sourceId === 'claude-ledger')
          ?.reason,
      ).not.toContain('Stored usage valuation is partial');
    },
  );

  describe('one ledger state for the totals and the Codex fallback deduplication', () => {
    const account = 'profile-a';
    /** A Codex ledger row written through the real write path (demotions included). */
    const codexRow = (
      thread: string,
      eventKey: string,
      fields: Partial<
        Parameters<SessionStatsRepository['recordUsage']>[0]
      > = {},
    ) => ({
      ...usage,
      providerId: 'codex',
      modelId: 'gpt-5',
      nativeThreadId: thread,
      accountRef: account,
      eventKey,
      turnId: eventKey,
      inputTokens: 40,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      ...fields,
    });
    const replayRow = (thread: string, eventKey: string) =>
      codexRow(thread, eventKey, {
        producer: 'transcript-replay',
        source: 'replay',
        sessionId: thread,
        runId: thread,
      });
    const checkpointRow = (
      thread: string,
      eventKey: string,
      fields: Partial<
        Parameters<SessionStatsRepository['recordUsage']>[0]
      > = {},
    ) =>
      codexRow(thread, eventKey, {
        producer: 'codex-checkpoint',
        sessionId: `ptah-${eventKey}`,
        runId: thread,
        coverageStartMs: timestampMs - 10,
        coverageEndMs: timestampMs + 10,
        ...fields,
      });
    /** The Codex disk reader sees one 40-token event of `thread` at the replay row's time. */
    const fallbackEvent = (thread: string) =>
      jest.mocked(CodexSource.prototype.read).mockResolvedValue({
        contributions: [
          {
            key: `${thread}-event`,
            sourceId: 'codex',
            sessionId: thread,
            accountRef: account,
            timestampMs,
            providerId: 'openai-codex',
            modelId: 'gpt-5',
            inputUncachedTokens: 40,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
          },
        ],
        status: { sourceId: 'codex', status: 'complete' },
      });
    const tokens = (summary: UsageSummary, sourceId: string) =>
      summary.facts
        .filter(
          (fact) =>
            fact.sourceId === sourceId && fact.providerId === 'openai-codex',
        )
        .reduce(
          (sum, fact) =>
            sum +
            fact.inputUncachedTokens +
            fact.outputTokens +
            fact.cacheReadTokens +
            fact.cacheWriteTokens,
          0,
        );
    /** Runs `write` once, right after the ledger snapshot (the session count is the next ledger read). */
    const writeAfterSnapshot = (write: () => Promise<void>) => {
      const read = repository.getWorkspaceSessionCount.bind(repository);
      return jest
        .spyOn(repository, 'getWorkspaceSessionCount')
        .mockImplementationOnce(async (...args) => {
          await write();
          return read(...args);
        });
    };
    const summarize = () =>
      new UsageAnalyticsService(
        { read: async () => empty },
        noPrices(),
        { warn: jest.fn() },
        repository,
      ).summarize({ range: 7 }, workspace);

    it('lets a replay row stored before the totals enter them and suppress its own fallback event', async () => {
      fallbackEvent('thread-a');
      // The first ledger read of the summary; the replay row lands after it and before the snapshot.
      const coverage = repository.getWorkspaceCoverage.bind(repository);
      jest
        .spyOn(repository, 'getWorkspaceCoverage')
        .mockImplementationOnce(async (...args) => {
          await repository.recordUsage(replayRow('thread-a', 'replay-a'));
          return coverage(...args);
        });

      const summary = await summarize();

      expect(tokens(summary, 'claude-ledger')).toBe(40);
      expect(tokens(summary, 'codex')).toBe(0);
    });

    it('does not let a checkpoint written after the totals suppress a fallback it never funded', async () => {
      fallbackEvent('thread-b');
      const late = writeAfterSnapshot(() =>
        repository.recordUsage(checkpointRow('thread-b', 'checkpoint-b')),
      );

      const summary = await summarize();

      expect(late).toHaveBeenCalledTimes(1);
      expect(tokens(summary, 'claude-ledger')).toBe(0);
      expect(tokens(summary, 'codex')).toBe(40);
      // The next summary sees the checkpoint in its totals and suppresses the event.
      const next = await summarize();
      expect(tokens(next, 'claude-ledger')).toBe(40);
      expect(tokens(next, 'codex')).toBe(0);
    });

    it('keeps an existing replay row that a later live write demotes counted once, in the totals only', async () => {
      await repository.recordUsage(replayRow('thread-c', 'replay-c'));
      fallbackEvent('thread-c');
      // A live checkpoint of the same thread and account, stored under another workspace,
      // demotes the existing replay row in place; this summary's checkpoint read never sees it.
      const late = writeAfterSnapshot(() =>
        repository.recordUsage(
          checkpointRow('thread-c', 'checkpoint-c', {
            workspaceKey: `${workspace}-other`,
            worktreePath: `${workspace}-other`,
          }),
        ),
      );

      const summary = await summarize();

      expect(late).toHaveBeenCalledTimes(1);
      // The write landed: the replay row is no longer billable.
      expect(
        await repository.codexReplayCounts(
          workspace,
          'thread-c',
          account,
          timestampMs - 1_000,
          timestampMs + 1_000,
        ),
      ).toEqual(new Map());
      // This summary's totals hold the replay row, so it also suppresses the fallback event.
      expect(tokens(summary, 'claude-ledger')).toBe(40);
      expect(tokens(summary, 'codex')).toBe(0);
      // The next summary sees the demotion in both: no ledger tokens, so the event counts.
      const next = await summarize();
      expect(tokens(next, 'claude-ledger')).toBe(0);
      expect(tokens(next, 'codex')).toBe(40);
    });
  });
});

describe('UsageAnalyticsService summary cache, abort coalescing, and contention fallback (M1, M3, S5)', () => {
  const empty: UsageSourceResult = {
    contributions: [],
    status: { sourceId: 'external', status: 'complete' },
  };
  const workspace = '/tmp/usage-m1-m3';
  const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;

  beforeEach(() => {
    for (const source of [
      CodexSource,
      OpenCodeSource,
      GrokSource,
      KimiSource,
      CliSessionSource,
    ]) {
      jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function createStubRepo(): jest.Mocked<SessionStatsRepository> {
    return {
      getLedgerChangeToken: jest.fn(async () => '1:1'),
      getUsageImportStatuses: jest.fn(async () => []),
      getWorkspaceCoverage: jest.fn(async () => null),
      getWorkspaceRepositoryIds: jest.fn(async () => []),
      getAnalyticsValuationRows: jest.fn(async () => []),
      getGrokReplayCostEvidence: jest.fn(async () => []),
      readWorkspaceUsageSnapshot: jest.fn(async () => ({
        groups: [
          {
            day: new Date(today).toISOString().slice(0, 10),
            provider_id: 'anthropic',
            model_id: 'claude-sonnet-4',
            source: 'live',
            cost_authority: 'provider-reported',
            cost_basis: 'reported',
            input_tokens: 100,
            output_tokens: 50,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            known_cost_micro_usd: 10_000,
            has_unpriced: 0,
            session_count: 1,
          },
        ],
        codexThreads: new Map(),
      })),
      getWorkspaceSessionCount: jest.fn(async () => 1),
      getWorkspaceMessageCount: jest.fn(async () => 1),
      getWorkspaceTopSessions: jest.fn(async () => []),
    } as unknown as jest.Mocked<SessionStatsRepository>;
  }

  it('does not cache summaries with valuation-partial status (M1)', async () => {
    const repo = createStubRepo();
    repo.getAnalyticsValuationRows
      .mockResolvedValueOnce(
        Array.from({ length: ANALYTICS_VALUATION_LIMIT + 1 }, (_, i) => ({
          rowId: i + 1,
          revision: 1,
          timestampMs: today,
          providerId: 'anthropic',
          modelId: 'claude-sonnet-4',
          accountRef: 'ambient',
          nativeSessionId: null,
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          needsPrice: 0,
          costBasis: null,
          inputRateMicroUsdPerMtok: null,
          outputRateMicroUsdPerMtok: null,
          cacheReadRateMicroUsdPerMtok: null,
          cacheCreationRateMicroUsdPerMtok: null,
          pricingSource: null,
        })),
      )
      .mockResolvedValueOnce([]);
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: 0.01,
          cacheSavingsUsd: null,
          costSource: 'model-priced',
          priceSource: 'bundled',
        }),
      },
      { warn: jest.fn() },
      repo,
    );

    const first = await service.summarize({ range: 7 }, workspace);
    expect(
      first.sources.find((s) => s.sourceId === 'claude-ledger')?.reasonCode,
    ).toBe('valuation-partial');

    const second = await service.summarize({ range: 7 }, workspace);
    expect(repo.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(2);
    expect(
      second.sources.find((s) => s.sourceId === 'claude-ledger')?.reasonCode,
    ).toBe('permanent-caveat');
  });

  it('does not cache summaries when pricing source is unavailable (M1)', async () => {
    const repo = createStubRepo();
    repo.getAnalyticsValuationRows.mockResolvedValue([
      {
        rowId: 1,
        revision: 1,
        timestampMs: today,
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4',
        accountRef: 'ambient',
        nativeSessionId: null,
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        needsPrice: 1,
        costBasis: null,
        inputRateMicroUsdPerMtok: null,
        outputRateMicroUsdPerMtok: null,
        cacheReadRateMicroUsdPerMtok: null,
        cacheCreationRateMicroUsdPerMtok: null,
        pricingSource: null,
      },
    ]);
    const price = jest
      .fn()
      .mockResolvedValueOnce({
        costUsd: null,
        cacheSavingsUsd: null,
        costSource: 'unpriced' as const,
        priceSource: 'unavailable' as const,
      })
      .mockResolvedValueOnce({
        costUsd: 1.5,
        cacheSavingsUsd: null,
        costSource: 'model-priced' as const,
        priceSource: 'bundled' as const,
      });
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      { price },
      { warn: jest.fn() },
      repo,
    );

    const first = await service.summarize({ range: 7 }, workspace);
    expect(first.pricing.source).toBe('unavailable');

    const second = await service.summarize({ range: 7 }, workspace);
    expect(repo.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(2);
    expect(second.pricing.source).toBe('bundled');
  });

  it('expires cached summaries after 60 seconds (M1)', async () => {
    const repo = createStubRepo();
    repo.getAnalyticsValuationRows.mockResolvedValue([
      {
        rowId: 1,
        revision: 1,
        timestampMs: today,
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4',
        accountRef: 'ambient',
        nativeSessionId: null,
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        needsPrice: 1,
        costBasis: null,
        inputRateMicroUsdPerMtok: null,
        outputRateMicroUsdPerMtok: null,
        cacheReadRateMicroUsdPerMtok: null,
        cacheCreationRateMicroUsdPerMtok: null,
        pricingSource: null,
      },
    ]);
    let fakeNow = today + 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => fakeNow);
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: 0.5,
          cacheSavingsUsd: null,
          costSource: 'model-priced',
          priceSource: 'bundled',
        }),
      },
      { warn: jest.fn() },
      repo,
    );

    await service.summarize({ range: 7 }, workspace);
    expect(repo.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(1);

    fakeNow += 59_999;
    await service.summarize({ range: 7 }, workspace);
    expect(repo.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(1);

    fakeNow += 1;
    await service.summarize({ range: 7 }, workspace);
    expect(repo.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(2);
  });

  it('removes the in-flight entry before aborting so a new caller does not receive the aborted result (M3)', async () => {
    const repo = createStubRepo();
    let callCount = 0;
    let releaseFirstSnapshot: (() => void) | undefined;
    repo.readWorkspaceUsageSnapshot.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstSnapshot = resolve;
        });
      }
      return { groups: [], codexThreads: new Map() };
    });
    const service = new UsageAnalyticsService(
      { read: async () => empty },
      {
        price: async () => ({
          costUsd: 0.1,
          cacheSavingsUsd: null,
          costSource: 'model-priced',
          priceSource: 'bundled',
        }),
      },
      { warn: jest.fn() },
      repo,
    );

    const caller1 = new AbortController();
    const firstPromise = service.summarize(
      { range: 7 },
      workspace,
      caller1.signal,
    );
    while (!releaseFirstSnapshot) {
      await new Promise((r) => setImmediate(r));
    }

    // Abort caller 1 while its underlying read settles asynchronously.
    caller1.abort();
    // Immediately start caller 2 before caller 1's promise settles.
    const caller2 = new AbortController();
    const secondPromise = service.summarize(
      { range: 7 },
      workspace,
      caller2.signal,
    );

    setTimeout(() => releaseFirstSnapshot?.(), 10);
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    expect(callCount).toBe(2);
    expect(
      first.sources.find((s) => s.sourceId === 'claude-ledger')?.status,
    ).toBe('partial');
    expect(
      second.sources.find((s) => s.sourceId === 'claude-ledger')?.status,
    ).toBe('complete');
  });

  it('returns the last complete summary marked as partial when snapshot contention prevents a consistent read (S5)', async () => {
    const repo = createStubRepo();
    const claudeLive: UsageContribution = {
      key: 'live-s5',
      sourceId: 'claude-ledger',
      sessionId: 'sess-s5',
      timestampMs: today,
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4',
      inputUncachedTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const contention = Object.assign(
      new Error('Ledger updated concurrently during snapshot read'),
      {
        code: 'USAGE_SNAPSHOT_CONTENTION',
      },
    );
    repo.getLedgerChangeToken
      .mockResolvedValueOnce('1:1')
      .mockResolvedValueOnce('1:1')
      .mockResolvedValueOnce('1:2')
      .mockResolvedValue('1:2');
    repo.readWorkspaceUsageSnapshot
      .mockResolvedValueOnce({
        groups: [
          {
            day: new Date(today).toISOString().slice(0, 10),
            provider_id: 'anthropic',
            model_id: 'claude-sonnet-4',
            source: 'live',
            cost_authority: 'provider-reported',
            cost_basis: 'reported',
            input_tokens: 100,
            output_tokens: 50,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            known_cost_micro_usd: 10_000,
            has_unpriced: 0,
            session_count: 1,
          },
        ],
        codexThreads: new Map(),
      })
      .mockRejectedValueOnce(contention)
      .mockResolvedValueOnce({
        groups: [
          {
            day: new Date(today).toISOString().slice(0, 10),
            provider_id: 'anthropic',
            model_id: 'claude-sonnet-4',
            source: 'live',
            cost_authority: 'provider-reported',
            cost_basis: 'reported',
            input_tokens: 150,
            output_tokens: 50,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            known_cost_micro_usd: 15_000,
            has_unpriced: 0,
            session_count: 1,
          },
        ],
        codexThreads: new Map(),
      });

    const service = new UsageAnalyticsService(
      {
        read: async () => ({
          contributions: [claudeLive],
          status: { sourceId: 'claude-ledger', status: 'complete' },
        }),
      },
      {
        price: async () => ({
          costUsd: 0.5,
          cacheSavingsUsd: null,
          costSource: 'model-priced',
          priceSource: 'bundled',
        }),
      },
      { warn: jest.fn() },
      repo,
    );

    const first = await service.summarize({ range: 7 }, workspace);
    expect(
      first.sources.find((s) => s.sourceId === 'claude-ledger')?.status,
    ).toBe('complete');

    // Token changed -> cache miss -> contention error -> falls back to last complete summary marked partial (and not cached).
    const second = await service.summarize({ range: 7 }, workspace);
    expect(second.facts).toEqual(first.facts);
    expect(
      second.sources.find((s) => s.sourceId === 'claude-ledger')?.status,
    ).toBe('partial');

    // Next call with same token does not serve the partial fallback from cache.
    const third = await service.summarize({ range: 7 }, workspace);
    expect(repo.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(3);
    expect(
      third.facts.find((f) => f.inputUncachedTokens === 150),
    ).toBeDefined();
  });
});
