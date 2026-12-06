import 'reflect-metadata';
import { registerProviderPricing, resetPricingMapForTesting } from '@ptah-extension/shared';
import { UsageAnalyticsService, mergeKnownCost } from './usage-summary.service';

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
import type { UsageSource, UsageContribution, UsageSourceResult } from './usage-source.types';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ANALYTICS_VALUATION_LIMIT,
  SessionStatsRepository,
  SessionStoreDatabase,
  SqliteSessionRecordRepository,
  SqliteSessionUsageSink,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { parseSessionUsageContribution, providerSessionUsageContribution } from '@ptah-extension/agent-sdk';
import type { Logger } from '@ptah-extension/vscode-core';

describe('UsageAnalyticsService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('lets a timer run during a long contribution loop', async () => {
    const contribution: UsageContribution = {
      key: 'one', sourceId: 'codex', timestampMs: Date.now(), providerId: 'codex',
      modelId: 'test', inputUncachedTokens: 1, cacheReadTokens: 0,
      cacheWriteTokens: 0, outputTokens: 1,
    };
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue({ ...empty, contributions: [contribution, { ...contribution, key: 'two' }] });
    for (const source of [OpenCodeSource, GrokSource, KimiSource, CliSessionSource]) jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    let timerFired = false;
    let sawTimerAtSecondPrice = false;
    let calls = 0;
    const service = new UsageAnalyticsService({ read: async () => empty }, { price: async () => {
      calls++;
      if (calls === 1) {
        setTimeout(() => { timerFired = true; }, 0);
        const until = performance.now() + 25;
        while (performance.now() < until) { /* model a costly synchronous price lookup */ }
      } else sawTimerAtSecondPrice = timerFired;
      return { costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' };
    } }, { warn: jest.fn() });
    await service.summarize({ range: 7 }, '/work');
    expect(calls).toBe(2);
    expect(sawTimerAtSecondPrice).toBe(true);
  });

  it('includes repository totals for identities in the requested workspace', async () => {
    const repository = new SessionStatsRepository({ ready: async () => { throw new Error('unused'); } });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    jest.spyOn(repository, 'getOtherWorktreeValuationRows').mockResolvedValue([]);
    const ids = jest.spyOn(repository, 'getWorkspaceRepositoryIds').mockResolvedValue(['repo-a']);
    jest.spyOn(repository, 'getRepositoryUsageTotals').mockResolvedValue({
      repositoryId: 'repo-a', worktreePaths: Array.from({ length: 1001 }, (_, index) => `/work/${index}`), inputTokens: 10,
      outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0,
      knownCostMicroUsd: 250000, hasUnknownTokens: true,
    });
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    for (const source of [CodexSource, OpenCodeSource, GrokSource, KimiSource, CliSessionSource]) {
      jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    }
    const service = new UsageAnalyticsService({ read: async () => empty },
      { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) },
      { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, '/work/a');
    expect(ids).toHaveBeenCalledWith(expect.any(String), expect.any(Number), expect.any(Number));
    expect(summary.repositories).toEqual([expect.objectContaining({
      repositoryId: 'repo-a', knownCostMicroUsd: 250000, hasUnknownTokens: true,
    })]);
    expect(summary.repositories?.[0].worktreePaths).toHaveLength(1000);
  });

  it('lets a timer run between costly repository totals queries', async () => {
    const repository = new SessionStatsRepository({ ready: async () => { throw new Error('unused'); } });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceRepositoryIds').mockResolvedValue(['repo-a', 'repo-b']);
    jest.spyOn(repository, 'getOtherWorktreeValuationRows').mockResolvedValue([]);
    let timerFired = false;
    let sawTimerAtSecondQuery = false;
    jest.spyOn(repository, 'getRepositoryUsageTotals').mockImplementation(async (id) => {
      if (id === 'repo-a') {
        setTimeout(() => { timerFired = true; }, 0);
        const until = performance.now() + 25;
        while (performance.now() < until) { /* model synchronous SQLite work */ }
      } else sawTimerAtSecondQuery = timerFired;
      return { repositoryId: id, worktreePaths: [], inputTokens: 0, outputTokens: 0,
        cacheReadTokens: 0, cacheWriteTokens: 0, knownCostMicroUsd: 0, hasUnknownTokens: false };
    });
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    for (const source of [CodexSource, OpenCodeSource, GrokSource, KimiSource, CliSessionSource]) {
      jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    }
    const service = new UsageAnalyticsService({ read: async () => empty },
      { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) },
      { warn: jest.fn() }, repository);
    await service.summarize({ range: 7 }, '/work/a');
    expect(sawTimerAtSecondQuery).toBe(true);
  });

  it('does not start ledger SQL when the budget has expired', async () => {
    const repository = new SessionStatsRepository({ ready: async () => { throw new Error('unused'); } });
    const groups = jest.spyOn(repository, 'getWorkspaceUsageGroups');
    const budget = new AbortController();
    budget.abort();
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    const service = new UsageAnalyticsService({ read: async () => empty }, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, 'C:/workspace', budget.signal);
    expect(groups).not.toHaveBeenCalled();
    expect(summary.sources[0]).toMatchObject({ sourceId: 'claude-ledger', status: 'partial', reason: 'time-budget' });
  });

  it('stops ledger slices after abort without running count or ranking queries', async () => {
    const repository = new SessionStatsRepository({ ready: async () => { throw new Error('unused'); } });
    const budget = new AbortController();
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    const groups = jest.spyOn(repository, 'getWorkspaceUsageGroups').mockImplementation(async () => { budget.abort(); return []; });
    const count = jest.spyOn(repository, 'getWorkspaceSessionCount');
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    const service = new UsageAnalyticsService({ read: async () => empty }, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, 'C:/workspace', budget.signal);
    expect(groups).toHaveBeenCalledTimes(1);
    expect(count).not.toHaveBeenCalled();
    expect(summary.sources[0]).toMatchObject({ status: 'partial', reason: 'time-budget' });
  });

  it('keeps ledger counts on a completed RPC budget', async () => {
    const repository = new SessionStatsRepository({ ready: async () => { throw new Error('unused'); } });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    const sessions = jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(4);
    const messages = jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(9);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    for (const source of [CodexSource, OpenCodeSource, GrokSource, KimiSource, CliSessionSource]) {
      jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
    }
    const service = new UsageAnalyticsService({ read: async () => empty }, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, 'C:/workspace', new AbortController().signal);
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
    const codexGate = new Promise<void>((resolve) => { releaseCodex = resolve; });
    const starts = [
      new Promise<void>((resolve) => { codexStarted = resolve; }),
      new Promise<void>((resolve) => { opencodeStarted = resolve; }),
      new Promise<void>((resolve) => { grokStarted = resolve; }),
    ];
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    const codex = jest.spyOn(CodexSource.prototype, 'read').mockImplementation(async () => { codexStarted(); await codexGate; return empty; });
    const opencode = jest.spyOn(OpenCodeSource.prototype, 'read').mockImplementation(async () => { opencodeStarted(); return empty; });
    const grok = jest.spyOn(GrokSource.prototype, 'read').mockImplementation(async () => { grokStarted(); return empty; });
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService({ read: async () => empty }, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() });
    const pending = service.summarize({ range: 7 }, 'C:/workspace');
    await Promise.all(starts);
    expect(codex).toHaveBeenCalledTimes(1);
    expect(opencode).toHaveBeenCalledTimes(1);
    expect(grok).toHaveBeenCalledTimes(1);
    releaseCodex();
    await expect(pending).resolves.toMatchObject({ sources: expect.any(Array) });
  });

  it('marks a stalled source partial after its deadline and keeps completed sources', async () => {
    jest.useFakeTimers();
    try {
      const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
      const stalled: UsageSource = { read: async () => new Promise<UsageSourceResult>(() => undefined) };
      jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
      jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
      const service = new UsageAnalyticsService(stalled, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() });
      const pending = service.summarize({ range: 7 }, 'C:/workspace');
      await jest.advanceTimersByTimeAsync(11_000);
      const summary = await pending;
      expect(summary.sources[0]).toMatchObject({ sourceId: 'claude-ledger', status: 'partial', reason: 'time-budget' });
      expect(summary.sources[1]).toMatchObject({ status: 'complete' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles a stalled source promptly when the parent budget aborts', async () => {
    jest.useFakeTimers();
    try {
      let markStarted: () => void = () => undefined;
      const started = new Promise<void>((resolve) => { markStarted = resolve; });
      const stalled: UsageSource = {
        read: async () => {
          markStarted();
          return new Promise<UsageSourceResult>(() => undefined);
        },
      };
      const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
      for (const source of [CodexSource, OpenCodeSource, GrokSource, KimiSource, CliSessionSource]) {
        jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
      }
      const parent = new AbortController();
      const service = new UsageAnalyticsService(stalled, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() });
      const pending = service.summarize({ range: 7 }, 'C:/workspace', parent.signal);
      await started;
      let settled = false;
      void pending.then(() => { settled = true; });
      parent.abort();
      await jest.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      const summary = await pending;
      expect(summary.sources[0]).toMatchObject({ sourceId: 'claude-ledger', status: 'partial', reason: 'time-budget' });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('marks an empty ledger partial because historical sessions were not backfilled', async () => {
    const repository = new SessionStatsRepository({ ready: async () => { throw new Error('unused'); } });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService({ read: async () => empty }, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, 'C:/workspace');
    expect(summary.sources[0]).toMatchObject({ sourceId: 'claude-ledger', status: 'partial' });
    expect(summary.sources[0].reason).toContain('not backfilled');
  });

  it('keeps SQL facts within the response cap and reports partial coverage', async () => {
    const repository = new SessionStatsRepository({ ready: async () => { throw new Error('unused'); } });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    const day = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000).toISOString().slice(0, 10);
    const row = { day, provider_id: 'openai', model_id: 'm', source: 'live', cost_authority: 'unpriced', input_tokens: 1, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, known_cost_micro_usd: null, has_unpriced: 1, session_count: 1 };
    jest.spyOn(repository, 'getWorkspaceUsageGroups')
      .mockResolvedValueOnce(Array.from({ length: 100_001 }, (_, i) => ({ ...row, model_id: `m${i}` })))
      .mockResolvedValueOnce([{ ...row, model_id: 'm0' }])
      .mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(1);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(1);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService({ read: async () => empty }, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, 'C:/workspace', new AbortController().signal);
    expect(summary.facts).toHaveLength(100_000);
    expect(summary.facts.find((fact) => fact.modelId === 'm0')?.inputUncachedTokens).toBe(2);
    expect(summary.sources[0]).toMatchObject({ status: 'partial', reason: 'fact-limit' });
  });

  it('suppresses native Codex overlap only in the authorized workspace', async () => {
    const repository = new SessionStatsRepository({ ready: async () => { throw new Error('unused'); } });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue(null);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([]);
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(0);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([]);
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = { key: 'a', sessionId: 'native-thread', timestampMs: today, providerId: 'openai-codex', modelId: 'gpt', inputUncachedTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1, sourceId: 'codex' };
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue({ contributions: [base, { ...base, key: 'b' }], status: { sourceId: 'codex', status: 'complete' } });
    const matches = jest.spyOn(repository, 'hasWorkspaceCodexRun').mockResolvedValue(true);
    const service = new UsageAnalyticsService({ read: async () => empty }, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, 'C:/workspace');
    expect(summary.facts).toEqual([]);
    expect(matches).toHaveBeenCalledTimes(1);
    expect(matches.mock.calls[0][0]).toBeTruthy();
    expect(matches.mock.calls[0][1]).toBe('native-thread');
    matches.mockResolvedValue(false);
    const other = await service.summarize({ range: 7 }, 'C:/other');
    expect(other.facts).toHaveLength(1);
    expect(other.facts[0].inputUncachedTokens).toBe(10);
  });

  it('projects SQL ledger days, provider pricing, null cost, and session rankings', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const yesterday = new Date(today - 1).toISOString().slice(0, 10);
    const current = new Date(today).toISOString().slice(0, 10);
    const repository = new SessionStatsRepository({ ready: async () => { throw new Error('unused'); } });
    jest.spyOn(repository, 'getWorkspaceCoverage').mockResolvedValue({ first_captured_at_ms: today, last_captured_at_ms: today });
    jest.spyOn(repository, 'getAnalyticsValuationRows').mockResolvedValue([]);
    jest.spyOn(repository, 'getWorkspaceUsageGroups').mockResolvedValue([
      { day: yesterday, provider_id: 'unknown', model_id: 'claude-sonnet-4', source: 'live', cost_authority: 'provider-reported', input_tokens: 3, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, known_cost_micro_usd: 2_000_000, has_unpriced: 0, session_count: 1 },
      { day: current, provider_id: 'openai', model_id: 'codex', source: 'live', cost_authority: 'unpriced', input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_write_tokens: 0, known_cost_micro_usd: null, has_unpriced: 1, session_count: 1 },
    ]);
    jest.spyOn(repository, 'getWorkspaceSessionCount').mockResolvedValue(2);
    jest.spyOn(repository, 'getWorkspaceMessageCount').mockResolvedValue(3);
    jest.spyOn(repository, 'getWorkspaceTopSessions').mockResolvedValue([
      { session_id: 'session-a', title: 'Priced', provider_id: 'anthropic', model_id: 'claude', last_active_ms: today - 1, message_count: 2, known_cost_micro_usd: 2_000_000, has_unpriced: 0, input_tokens: 3, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0 },
      { session_id: 'session-b', title: 'Unpriced', provider_id: 'openai', model_id: 'codex', last_active_ms: today, message_count: 1, known_cost_micro_usd: null, has_unpriced: 1, input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_write_tokens: 0 },
    ]);
    const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService({ read: async () => { throw new Error('JSONL should not run'); } }, { price: async () => { throw new Error('not used'); } }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, 'C:/workspace');
    expect(summary.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ day: yesterday, providerId: 'anthropic', modelId: 'claude-sonnet-4', costUsd: 2 }),
      expect.objectContaining({ day: current, providerId: 'openai', costUsd: null }),
    ]));
    expect(summary.sessionCount).toBe(2);
    expect(summary.messageCount).toBe(3);
    expect(summary.topSessions?.map((row) => row.sessionId)).toEqual(['session-a', 'session-b']);
    expect(summary.sources[0]).toMatchObject({ sourceId: 'claude-ledger', status: 'partial' });
    expect(summary.sources[0].reason).toContain(new Date(today).toISOString());
  });

  it('ranks session-linked usage by priced cost and counts deduplicated activity', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = { key: 'a', sessionId: 'session-a', sessionTitle: 'First session', timestampMs: today, providerId: 'anthropic', modelId: 'm', inputUncachedTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 2, sourceId: 'claude-ledger', subagentId: 'agent-1' };
    const claude: UsageSource = { read: async () => ({ contributions: [base, base, { ...base, key: 'b', sessionId: 'session-b', sessionTitle: 'Second session', subagentId: undefined, inputUncachedTokens: 20 }, { ...base, key: 'c', sessionId: 'session-c', sessionTitle: 'Unpriced session', subagentId: undefined, inputUncachedTokens: 30 }], status: { sourceId: 'claude-ledger', status: 'complete' } }) };
    const empty = { contributions: [], status: { sourceId: 'cli', status: 'complete' as const } };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService(claude, { price: async (row) => ({ costUsd: row.sessionId === 'session-c' ? null : row.sessionId === 'session-b' ? 2 : 1, cacheSavingsUsd: null, costSource: row.sessionId === 'session-c' ? 'unpriced' as const : 'model-priced' as const, priceSource: 'bundled' as const }) }, { warn: jest.fn() });
    const summary = await service.summarize({ range: 7 }, '');
    expect(summary.topSessions?.map((row) => row.sessionId)).toEqual(['session-b', 'session-a', 'session-c']);
    expect(summary.sessionCount).toBe(3);
    expect(summary.messageCount).toBe(3);
    expect(summary.subagentCount).toBe(1);
    expect(summary.topSessions?.[2]).toMatchObject({ costUsd: null, unpriced: true });
  });

  it('shows the model with the greatest session cost, breaking ties by tokens', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = { key: 'a', sessionId: 'session-a', timestampMs: today, providerId: 'anthropic', modelId: 'costly', inputUncachedTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, sourceId: 'claude-ledger' };
    const claude: UsageSource = { read: async () => ({ contributions: [base, { ...base, key: 'b' }, { ...base, key: 'c', modelId: 'cheap', inputUncachedTokens: 100 }, { ...base, key: 'd', sessionId: 'session-b', modelId: 'tie-small' }, { ...base, key: 'e', sessionId: 'session-b', modelId: 'tie-large', inputUncachedTokens: 10 }], status: { sourceId: 'claude-ledger', status: 'complete' } }) };
    const empty = { contributions: [], status: { sourceId: 'cli', status: 'complete' as const } };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService(claude, { price: async (row) => ({ costUsd: row.sessionId === 'session-b' ? null : row.modelId === 'costly' ? 3 : 5, cacheSavingsUsd: null, costSource: row.sessionId === 'session-b' ? 'unpriced' as const : 'model-priced' as const, priceSource: 'bundled' as const }) }, { warn: jest.fn() });
    const summary = await service.summarize({ range: 7 }, '');
    expect(summary.topSessions?.find((row) => row.sessionId === 'session-a')?.modelId).toBe('costly');
    expect(summary.topSessions?.find((row) => row.sessionId === 'session-b')?.modelId).toBe('tie-large');
  });

  it('keeps facts when a session id cannot be represented in the RPC response', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const row: UsageContribution = { key: 'a', sessionId: 'invalid session id', timestampMs: today, providerId: 'anthropic', modelId: 'm', inputUncachedTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, sourceId: 'claude-ledger' };
    const claude: UsageSource = { read: async () => ({ contributions: [row, { ...row, key: 'b', sessionId: 'x'.repeat(161) }], status: { sourceId: 'claude-ledger', status: 'complete' } }) };
    const empty = { contributions: [], status: { sourceId: 'cli', status: 'complete' as const } };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const warn = jest.fn();
    const service = new UsageAnalyticsService(claude, { price: async () => ({ costUsd: 1, cacheSavingsUsd: null, costSource: 'model-priced', priceSource: 'bundled' }) }, { warn });
    const summary = await service.summarize({ range: 7 }, '');
    expect(summary.facts[0].inputUncachedTokens).toBe(20);
    expect(summary.topSessions).toEqual([]);
    expect(summary.sessionCount).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[UsageAnalytics] Invalid session id omitted', { sourceId: 'claude-ledger' });
  });

  it('does not count the contribution beyond the fact limit in sessions', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = { key: 'a', timestampMs: today, providerId: 'anthropic', modelId: 'm', inputUncachedTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, sourceId: 'claude-ledger' };
    const contributions = Array.from({ length: 100_000 }, (_, i): UsageContribution => ({ ...base, key: String(i), modelId: `m${i}` }));
    contributions.push({ ...base, key: 'overflow', modelId: 'overflow', sessionId: 'session-overflow' });
    const claude: UsageSource = { read: async () => ({ contributions, status: { sourceId: 'claude-ledger', status: 'complete' } }) };
    const service = new UsageAnalyticsService(claude, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() });
    const summary = await service.summarize({ range: 7 }, '');
    expect(summary.facts).toHaveLength(100_000);
    expect(summary.sources[0]).toMatchObject({ status: 'partial', reason: 'fact-limit' });
    expect(summary.sessionCount).toBe(0);
    expect(summary.messageCount).toBe(0);
    expect(summary.topSessions).toEqual([]);
  });

  it('deduplicates and groups day/provider/model, keeps unpriced null, and propagates partial status', async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const base: UsageContribution = { key: 'a', timestampMs: today, providerId: 'anthropic', modelId: 'm', inputUncachedTokens: 10, cacheReadTokens: 2, cacheWriteTokens: 0, outputTokens: 3, sourceId: 'claude-ledger' };
    const claude: UsageSource = { read: async () => ({ contributions: [base, base, { ...base, key: 'b', inputUncachedTokens: 4 }], status: { sourceId: 'claude-ledger', status: 'partial', reason: 'One file unreadable' } }) };
    const empty = { contributions: [], status: { sourceId: 'cli', status: 'complete' as const } };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const service = new UsageAnalyticsService(claude, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() });
    const summary = await service.summarize({ range: 7 }, '');
    expect(summary.facts).toHaveLength(1);
    expect(summary.facts[0]).toMatchObject({ providerId: 'anthropic', modelId: 'm', inputUncachedTokens: 14, cacheReadTokens: 4, costUsd: null, costSource: 'unpriced' });
    expect(summary.sources[0]).toMatchObject({ status: 'partial', reason: 'One file unreadable' });
  });

  it('returns finished sources and a time-budget partial status on abort', async () => {
    const budget = new AbortController();
    const claude: UsageSource = { read: async () => ({ contributions: [], status: { sourceId: 'claude-ledger', status: 'complete' } }) };
    jest.spyOn(CodexSource.prototype, 'read').mockImplementation(async () => { budget.abort(); throw new DOMException('Aborted', 'AbortError'); });
    const service = new UsageAnalyticsService(claude, { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) }, { warn: jest.fn() });
    const summary = await service.summarize({ range: 7 }, '', budget.signal);
    expect(summary.sources[0]).toMatchObject({ sourceId: 'claude-ledger', status: 'complete' });
    expect(summary.sources[1]).toMatchObject({ sourceId: 'codex', status: 'partial', reason: 'time-budget' });
    expect(summary.sources[2]).toMatchObject({ sourceId: 'opencode', status: 'unavailable', reason: 'time-budget' });
  });

  it('stops waiting on a pending price lookup when the parent budget aborts', async () => {
    const budget = new AbortController();
    const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const row: UsageContribution = { key: 'a', timestampMs: today, providerId: 'anthropic', modelId: 'm', inputUncachedTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1, sourceId: 'claude-ledger' };
    const claude: UsageSource = { read: async () => ({ contributions: [row], status: { sourceId: 'claude-ledger', status: 'complete' } }) };
    const empty = { contributions: [], status: { sourceId: 'cli', status: 'complete' as const } };
    jest.spyOn(CodexSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(OpenCodeSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(GrokSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(KimiSource.prototype, 'read').mockResolvedValue(empty);
    jest.spyOn(CliSessionSource.prototype, 'read').mockResolvedValue(empty);
    const price = jest.fn(() => { budget.abort(); return new Promise<never>(() => undefined); });
    const service = new UsageAnalyticsService(claude, { price }, { warn: jest.fn() });
    const summary = await service.summarize({ range: 7 }, '', budget.signal);
    expect(price).toHaveBeenCalledTimes(1);
    expect(summary.facts).toHaveLength(0);
    expect(summary.sources[0]).toMatchObject({ sourceId: 'claude-ledger', status: 'partial', reason: 'time-budget' });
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
  ])('on %s finds usage for %s written as %s, with and without a session record', async (platform, root, written) => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: platform });
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as Logger;
    const store = new SessionStoreDatabase(join(dir, 'sessions.sqlite'), logger,
      (file) => new DatabaseSync(file) as unknown as SqliteDatabase);
    try {
      const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
      // A provider session keeps its real path in its record; a lane has no record.
      await new SqliteSessionRecordRepository(store, 'electron').upsert({
        sessionId: 'session-a', workspacePath: root, name: 'Agy session', createdAt: today,
        lastActiveAt: today, isChild: false, summary: {}, detail: {},
      });
      const repository = new SessionStatsRepository(store);
      const usage = {
        runId: 'run', turnId: 'turn', modelId: 'gemini', providerId: 'antigravity', occurredAtMs: today,
        inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0,
        knownCostMicroUsd: 1_000_000, costAuthority: 'model-priced' as const, source: 'live' as const,
        pricingVersion: 'v1', revision: 1, workspaceKey: written, host: 'electron',
      };
      await repository.recordUsage({ ...usage, sessionId: 'session-a', producer: 'provider-session', eventKey: 'a' });
      await repository.recordUsage({ ...usage, sessionId: 'lane-b', producer: 'cli-lane', eventKey: 'b' });
      if (platform === 'linux') {
        // Another folder on a case-sensitive file system.
        await repository.recordUsage({ ...usage, sessionId: 'lane-c', producer: 'cli-lane', eventKey: 'c',
          workspaceKey: '/home/u/proj' });
      }
      const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
      for (const source of [CodexSource, OpenCodeSource, GrokSource, KimiSource, CliSessionSource]) {
        jest.spyOn(source.prototype, 'read').mockResolvedValue(empty);
      }
      const service = new UsageAnalyticsService({ read: async () => empty },
        { price: async () => ({ costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', priceSource: 'unavailable' }) },
        { warn: jest.fn() }, repository);
      const summary = await service.summarize({ range: 7 }, root);
      expect(summary.facts).toEqual([expect.objectContaining({ providerId: 'antigravity', costUsd: 2 })]);
      expect(summary.sessionCount).toBe(2);
      expect(summary.topSessions?.map((row) => row.sessionId).sort()).toEqual(['lane-b', 'session-a']);
    } finally {
      store.close();
      if (original) Object.defineProperty(process, 'platform', original);
    }
  });
});

describe('UsageAnalyticsService ledger valuation', () => {
  const workspace = 'C:/projects/valuation-fixture';
  const repositoryId = 'repo-a';
  const timestampMs = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 100;
  const empty = { contributions: [], status: { sourceId: 'external', status: 'complete' as const } };
  const usage = {
    sessionId: 'session-a', runId: 'run', eventKey: 'turn', turnId: 'turn', modelId: 'claude-opus-5-5-medium',
    providerId: 'antigravity-cli', producer: 'cli-lane' as const, occurredAtMs: timestampMs,
    inputTokens: 7, outputTokens: 3, cacheReadTokens: 11, cacheWriteTokens: 0,
    knownCostMicroUsd: null, costAuthority: 'unpriced' as const, source: 'live' as const,
    pricingVersion: null, revision: 1, workspaceKey: workspace, host: 'electron',
    repositoryId, worktreePath: workspace,
  };
  let dir: string;
  let store: SessionStoreDatabase;
  let repository: SessionStatsRepository;
  const kimiRead = KimiSource.prototype.read;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ptah-ledger-valuation-'));
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as Logger;
    store = new SessionStoreDatabase(join(dir, 'sessions.sqlite'), logger,
      (file) => new DatabaseSync(file) as unknown as SqliteDatabase);
    repository = new SessionStatsRepository(store);
    for (const source of [CodexSource, OpenCodeSource, GrokSource, KimiSource, CliSessionSource]) {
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
      ...usage, producer: 'provider-session', costBasis: 'covered-by-subscription',
      knownCostMicroUsd: 250_000, costAuthority: 'model-priced',
    });
    await repository.recordUsage({ ...usage, producer: 'provider-session', eventKey: 'unpriced' });
    const price = jest.fn(async () => ({
      costUsd: 9, cacheSavingsUsd: null, costSource: 'model-priced' as const, priceSource: 'openrouter' as const,
    }));
    const service = new UsageAnalyticsService({ read: async () => empty }, { price }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(price).toHaveBeenCalledTimes(1);
    expect(summary.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ costUsd: 0.25, costBasis: 'covered-by-subscription', costSource: 'model-priced' }),
      expect.objectContaining({ costUsd: 9, costBasis: 'estimated', costSource: 'model-priced' }),
    ]));
    expect(summary.topSessions).toEqual([expect.objectContaining({ costUsd: 9.25, unpriced: false })]);
  });

  it('keeps an unledgered Grok prompt when another prompt in its CLI session is covered', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, GROK_HOME: dir });
    jest.mocked(GrokSource.prototype.read).mockRestore();
    const sessionId = 'disk-session';
    const folder = join(dir, 'sessions', encodeURIComponent(workspace), sessionId);
    mkdirSync(folder, { recursive: true });
    const prompt = (promptId: string, timestamp: number | undefined, inputTokens: number, modelId = 'grok-4.5-build') => ({
      timestamp, params: { update: { sessionUpdate: 'turn_completed', prompt_id: promptId,
        usage: { modelUsage: { [modelId]: { inputTokens, outputTokens: 1 } } } } },
    });
    const file = join(folder, 'updates.jsonl');
    writeFileSync(file, [
      prompt('covered', timestampMs, 100),
      prompt('unledgered', timestampMs + 40, 23),
      prompt('no-timestamp', undefined, 31, 'grok-4'),
    ].map((row) => JSON.stringify(row)).join('\n'));
    utimesSync(file, timestampMs / 1000, timestampMs / 1000);
    await repository.recordUsage({
      ...usage, sessionId, nativeThreadId: 'different-acp-thread', providerId: 'grok', modelId: 'grok-4.5',
      occurredAtMs: timestampMs + 5, coverageStartMs: timestampMs - 5, coverageEndMs: timestampMs + 5,
      knownCostMicroUsd: 50_000, costAuthority: 'provider-reported',
    });

    const service = new UsageAnalyticsService({ read: async () => empty }, new UsagePricingService({ getPricing: async () => null, ensureHydrated: async () => false }),
      { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ providerId: 'grok', modelId: 'grok-4.5', inputUncachedTokens: 7, costUsd: 0.05 }),
      expect.objectContaining({ providerId: 'grok', modelId: 'grok-4.5', inputUncachedTokens: 23 }),
      expect.objectContaining({ providerId: 'grok', modelId: 'grok-4', inputUncachedTokens: 31 }),
    ]));
    expect(summary.facts).toHaveLength(3);
  });

  it('prices an unpriced legacy Grok ledger turn from the disk cost without counting its tokens twice', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, GROK_HOME: dir });
    jest.mocked(GrokSource.prototype.read).mockRestore();
    const sessionId = 'legacy-session';
    const folder = join(dir, 'sessions', encodeURIComponent(workspace), sessionId);
    mkdirSync(folder, { recursive: true });
    const prompt = (promptId: string, timestamp: number, inputTokens: number, costUsdTicks?: number) => ({
      timestamp, params: { update: { sessionUpdate: 'turn_completed', prompt_id: promptId,
        usage: { modelUsage: { 'grok-4.5-build': { inputTokens, outputTokens: 1,
          ...(costUsdTicks === undefined ? {} : { costUsdTicks }) } } } } },
    });
    writeFileSync(join(folder, 'updates.jsonl'), [
      prompt('priced-on-disk', timestampMs, 20_900, 391_692_000),
      prompt('unpriced-on-disk', timestampMs + 1_000, 50),
    ].map((row) => JSON.stringify(row)).join('\n'));
    for (const [turn, at, inputTokens] of [['legacy', timestampMs, 20_900], ['legacy-2', timestampMs + 1_000, 50]] as const) {
      await repository.recordUsage({
        ...usage, eventKey: turn, turnId: turn, sessionId, providerId: 'grok', modelId: 'grok-4.5',
        inputTokens, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0,
        occurredAtMs: at + 5, coverageStartMs: at - 5, coverageEndMs: at + 5,
        knownCostMicroUsd: null, costAuthority: 'unpriced',
      });
    }

    const service = new UsageAnalyticsService({ read: async () => empty }, new UsagePricingService({ getPricing: async () => null, ensureHydrated: async () => false }),
      { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    const grok = summary.facts.filter((fact) => fact.providerId === 'grok');
    const tokens = (fact: (typeof grok)[number]) =>
      fact.inputUncachedTokens + fact.cacheReadTokens + fact.cacheWriteTokens + fact.outputTokens;
    // Tokens come from the ledger alone; Grok's own price is attached to the
    // ledger turn it covers, and the turn without a disk price stays unpriced.
    expect(grok.reduce((sum, fact) => sum + tokens(fact), 0)).toBe(20_900 + 1 + 50 + 1);
    expect(grok.every((fact) => fact.sourceId === 'claude-ledger')).toBe(true);
    expect(grok).toEqual(expect.arrayContaining([
      expect.objectContaining({ modelId: 'grok-4.5', costSource: 'provider-reported', costBasis: 'reported',
        costUsd: 0.039169, inputUncachedTokens: 20_900, outputTokens: 1 }),
      expect.objectContaining({ modelId: 'grok-4.5', costSource: 'unpriced', costUsd: null, inputUncachedTokens: 50 }),
    ]));
    expect(grok).toHaveLength(2);
    // One session row carries both the tokens and the reported cost.
    expect(summary.topSessions?.filter((session) => session.sessionId === sessionId)).toEqual([
      expect.objectContaining({ modelId: 'grok-4.5', tokens: 20_952, costUsd: 0.039169, unpriced: true }),
    ]);
    expect(summary.topSessions).toHaveLength(1);
  });

  it('keeps one priced Grok session row when every covered disk prompt reports a cost', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, GROK_HOME: dir });
    jest.mocked(GrokSource.prototype.read).mockRestore();
    const sessionId = 'legacy-priced';
    const folder = join(dir, 'sessions', encodeURIComponent(workspace), sessionId);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'updates.jsonl'), JSON.stringify({
      timestamp: timestampMs, params: { update: { sessionUpdate: 'turn_completed', prompt_id: 'p',
        usage: { modelUsage: { 'grok-4.5-build': { inputTokens: 19_254, outputTokens: 27, cachedReadTokens: 1_664,
          costUsdTicks: 391_692_000 } } } } },
    }));
    await repository.recordUsage({
      ...usage, eventKey: 'legacy', turnId: 'legacy', sessionId, providerId: 'grok', modelId: 'grok-4.5',
      inputTokens: 19_254, outputTokens: 27, cacheReadTokens: 1_664, cacheWriteTokens: null,
      occurredAtMs: timestampMs + 5, coverageStartMs: timestampMs - 5, coverageEndMs: timestampMs + 5,
      knownCostMicroUsd: null, costAuthority: 'unpriced',
    });

    const service = new UsageAnalyticsService({ read: async () => empty }, new UsagePricingService({ getPricing: async () => null, ensureHydrated: async () => false }),
      { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts.filter((fact) => fact.providerId === 'grok')).toEqual([
      expect.objectContaining({ sourceId: 'claude-ledger', modelId: 'grok-4.5', costSource: 'provider-reported',
        costUsd: 0.039169, inputUncachedTokens: 19_254, cacheReadTokens: 1_664, outputTokens: 27 }),
    ]);
    expect(summary.topSessions).toEqual([
      expect.objectContaining({ sessionId, modelId: 'grok-4.5', tokens: 20_945, costUsd: 0.039169, unpriced: false }),
    ]);
  });

  const writeGrokPrompts = (sessionId: string, prompts: readonly { at: number; costUsdTicks?: number }[]) => {
    const folder = join(dir, 'sessions', encodeURIComponent(workspace), sessionId);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'updates.jsonl'), prompts.map(({ at, costUsdTicks }, index) => JSON.stringify({
      timestamp: at, params: { update: { sessionUpdate: 'turn_completed', prompt_id: `p${index}`,
        usage: { modelUsage: { 'grok-4.5-build': { inputTokens: 100, outputTokens: 1,
          ...(costUsdTicks === undefined ? {} : { costUsdTicks }) } } } } },
    })).join('\n'));
  };
  const recordGrokTurn = (sessionId: string) => repository.recordUsage({
    ...usage, eventKey: sessionId, turnId: sessionId, sessionId, providerId: 'grok', modelId: 'grok-4.5',
    inputTokens: 200, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0,
    occurredAtMs: timestampMs + 5, coverageStartMs: timestampMs - 5, coverageEndMs: timestampMs + 50,
    knownCostMicroUsd: null, costAuthority: 'unpriced',
  });

  it('gives a complete reported Grok cost precedence over the API-rate estimate in every view', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, GROK_HOME: dir });
    jest.mocked(GrokSource.prototype.read).mockRestore();
    // Both completions of the row are on disk, so their tokens cover it.
    writeGrokPrompts('grok-reported', [
      { at: timestampMs, costUsdTicks: 191_690_000 }, { at: timestampMs + 10, costUsdTicks: 200_000_000 },
    ]);
    await recordGrokTurn('grok-reported');
    await recordGrokTurn('grok-estimated');
    const price = jest.fn(async () => ({
      costUsd: 9, cacheSavingsUsd: null, costSource: 'model-priced' as const,
      costBasis: 'covered-by-subscription' as const, priceSource: 'openrouter' as const,
    }));
    const service = new UsageAnalyticsService({ read: async () => empty }, { price }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    // Both unpriced rows took the API-rate estimate first.
    expect(price).toHaveBeenCalledTimes(2);
    expect(summary.facts.filter((fact) => fact.providerId === 'grok')).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: 'claude-ledger', costSource: 'provider-reported', costBasis: 'reported',
        costUsd: 0.039169, inputUncachedTokens: 200 }),
      expect.objectContaining({ sourceId: 'claude-ledger', costSource: 'model-priced',
        costBasis: 'covered-by-subscription', costUsd: 9, inputUncachedTokens: 200 }),
    ]));
    expect(summary.facts.filter((fact) => fact.providerId === 'grok')).toHaveLength(2);
    expect(summary.topSessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: 'grok-reported', costUsd: 0.039169, unpriced: false }),
      expect.objectContaining({ sessionId: 'grok-estimated', costUsd: 9, unpriced: false }),
    ]));
  });

  it('keeps the estimate when a reported Grok prompt covers only one of the ledger row\'s two completions', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, GROK_HOME: dir });
    jest.mocked(GrokSource.prototype.read).mockRestore();
    // The row holds two completions (200 in / 2 out); only one is on disk.
    writeGrokPrompts('grok-partial-disk', [{ at: timestampMs, costUsdTicks: 391_692_000 }]);
    await recordGrokTurn('grok-partial-disk');
    const price = jest.fn(async () => ({
      costUsd: 9, cacheSavingsUsd: null, costSource: 'model-priced' as const,
      costBasis: 'covered-by-subscription' as const, priceSource: 'openrouter' as const,
    }));
    const service = new UsageAnalyticsService({ read: async () => empty }, { price }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts.filter((fact) => fact.providerId === 'grok')).toEqual([
      expect.objectContaining({ sourceId: 'claude-ledger', costSource: 'model-priced',
        costBasis: 'covered-by-subscription', costUsd: 9, inputUncachedTokens: 200, outputTokens: 2 }),
    ]);
    expect(summary.topSessions).toEqual([
      expect.objectContaining({ sessionId: 'grok-partial-disk', tokens: 202, costUsd: 9, unpriced: false }),
    ]);
  });

  it('does not present a partially reported Grok ledger row as a complete reported cost', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, GROK_HOME: dir });
    jest.mocked(GrokSource.prototype.read).mockRestore();
    // Two disk prompts fall in one ledger row; only the first reports a cost.
    writeGrokPrompts('grok-mixed', [{ at: timestampMs, costUsdTicks: 391_692_000 }, { at: timestampMs + 10 }]);
    await recordGrokTurn('grok-mixed');
    const service = new UsageAnalyticsService({ read: async () => empty },
      new UsagePricingService({ getPricing: async () => null, ensureHydrated: async () => false }),
      { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts.filter((fact) => fact.providerId === 'grok')).toEqual([
      expect.objectContaining({ sourceId: 'claude-ledger', costSource: 'unpriced', costUsd: null,
        inputUncachedTokens: 200, outputTokens: 2 }),
    ]);
    expect(summary.topSessions).toEqual([
      expect.objectContaining({ sessionId: 'grok-mixed', tokens: 202, costUsd: null, unpriced: true }),
    ]);
  });

  it('values separate cache buckets per event and uses the same estimates in all ledger views', async () => {
    const router = { getPricing: jest.fn(async () =>
      ({ inputCostPerToken: 0.01, outputCostPerToken: 0.02, cacheReadCostPerToken: 0.001 })), ensureHydrated: async () => false };
    registerProviderPricing({ 'anthropic/claude-opus-5-5': await router.getPricing(), 'claude-opus-5-5': await router.getPricing() });
    const pricing = new UsagePricingService(router);
    const price = jest.spyOn(pricing, 'price');
    await repository.recordUsage(usage);
    await repository.recordUsage({ ...usage, eventKey: 'zero', knownCostMicroUsd: 0, costAuthority: 'provider-reported' });
    await repository.recordUsage({ ...usage, eventKey: 'stored', knownCostMicroUsd: 200_000, costAuthority: 'model-priced' });
    await repository.recordUsage({ ...usage, eventKey: 'missing-cache', cacheReadTokens: null });
    await repository.recordUsage({ ...usage, sessionId: 'marker', eventKey: 'marker', billable: false });
    await repository.recordUsage({ ...usage, sessionId: 'worktree-session', eventKey: 'worktree',
      workspaceKey: workspace + '-worktree', worktreePath: workspace + '-worktree', occurredAtMs: timestampMs + 1 });
    const candidates = await repository.getAnalyticsValuationRows(workspace, timestampMs, timestampMs + 2);
    expect(candidates.map((row) => row.timestampMs)).toEqual([timestampMs]);
    const service = new UsageAnalyticsService({ read: async () => empty }, pricing, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(price).toHaveBeenCalledTimes(2);
    expect(price).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'antigravity', inputUncachedTokens: 7, outputTokens: 3, cacheReadTokens: 11, cacheWriteTokens: 0,
    }), expect.any(AbortController));
    expect(summary.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ costUsd: 0.341, costSource: 'model-priced', inputUncachedTokens: 14 }),
      expect.objectContaining({ costUsd: 0, costSource: 'provider-reported' }),
      expect.objectContaining({ costUsd: null, costSource: 'unpriced' }),
    ]));
    expect(summary.pricing.source).toBe('openrouter');
    expect(summary.topSessions).toEqual([expect.objectContaining({ sessionId: 'session-a', costUsd: 0.341, unpriced: true })]);
    expect(summary.repositories).toEqual([expect.objectContaining({ repositoryId, knownCostMicroUsd: 482_000 })]);
    const stored = await repository.getWorkspaceUsageGroups(workspace, timestampMs, timestampMs + 1);
    expect(stored).toContainEqual(expect.objectContaining({ cost_authority: 'unpriced', known_cost_micro_usd: null }));
  });

  it('attributes old Codex rows by exact native ID across rollout CWDs without adding disk spend', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, CODEX_HOME: dir });
    jest.mocked(CodexSource.prototype.read).mockRestore();
    const date = new Date(timestampMs).toISOString().slice(0, 10);
    const folder = join(dir, 'sessions', ...date.split('-'));
    mkdirSync(folder, { recursive: true });
    const rollout = (filenameId: string, nativeId: string, models: string[]) => {
      const timestamp = new Date(timestampMs).toISOString();
      const records = [
        { timestamp, type: 'session_meta', payload: { id: nativeId, cwd: 'C:/other/worktree' } },
        ...models.map((model) => ({ timestamp, type: 'turn_context', payload: { model } })),
        { timestamp, type: 'event_msg', payload: { type: 'token_count', info: {
          last_token_usage: { input_tokens: 100, output_tokens: 1 },
        } } },
      ];
      writeFileSync(join(folder, `rollout-${date}T00-00-00-${filenameId}.jsonl`), records.map((row) => JSON.stringify(row)).join('\n'));
    };
    rollout('native-codex', 'native-codex', ['gpt-5.5']);
    rollout('wrong-id', 'different-id', ['gpt-5.5']);
    rollout('conflicting', 'conflicting', ['gpt-5.5', 'gpt-6-luna']);
    await repository.recordUsage({ ...usage, sessionId: 'ptah-codex', nativeThreadId: 'native-codex',
      providerId: 'codex', modelId: '__unattributed__', inputTokens: 18 });
    for (const threadId of ['missing', 'wrong-id', 'conflicting']) {
      await repository.recordUsage({ ...usage, sessionId: threadId, nativeThreadId: threadId,
        providerId: 'codex', modelId: '__unattributed__', inputTokens: 18 });
    }
    const service = new UsageAnalyticsService({ read: async () => empty }, {
      price: async () => ({ costUsd: 0.5, cacheSavingsUsd: null, costSource: 'model-priced', priceSource: 'bundled' }),
    }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts).toEqual([
      expect.objectContaining({ modelId: '__unattributed__', costUsd: null, inputUncachedTokens: 21 }),
      expect.objectContaining({ modelId: 'gpt-5.5', costUsd: 0.5, inputUncachedTokens: 7, sourceId: 'claude-ledger' }),
    ]);
    expect(summary.topSessions?.[0]).toMatchObject({ modelId: 'gpt-5.5', costUsd: 0.5 });
  });

  it('prices known models and enriches legacy rows before a slow Codex spend scan finishes', async () => {
    await repository.recordUsage(usage);
    await repository.recordUsage({ ...usage, sessionId: 'legacy', nativeThreadId: 'native',
      providerId: 'codex', modelId: '__unattributed__' });
    let finishScan: (result: UsageSourceResult) => void = () => undefined;
    jest.mocked(CodexSource.prototype.read).mockReturnValue(new Promise((resolve) => { finishScan = resolve; }));
    const price = jest.fn(async () => ({
      costUsd: 0.5, cacheSavingsUsd: null, costSource: 'model-priced' as const, priceSource: 'bundled' as const,
    }));
    jest.spyOn(CodexSource.prototype, 'readLedgerModels').mockImplementation(async () => {
      expect(price).toHaveBeenCalledTimes(1);
      finishScan({ contributions: [], status: { sourceId: 'codex', status: 'partial', reason: 'time-budget' } });
      return new Map([['native', 'gpt-5.5']]);
    });
    const service = new UsageAnalyticsService({ read: async () => empty }, { price }, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ providerId: 'antigravity', costUsd: 0.5 }),
      expect.objectContaining({ providerId: 'openai-codex', modelId: 'gpt-5.5', costUsd: 0.5 }),
    ]));
    expect(summary.sources).toContainEqual(expect.objectContaining({ sourceId: 'codex', reason: 'time-budget' }));
    expect(summary.sources.find(({ sourceId }) => sourceId === 'claude-ledger')?.reason)
      .not.toContain('Stored usage valuation is partial');
  });

  it('reports a model lookup deadline and keeps completed known-model pricing', async () => {
    await repository.recordUsage(usage);
    await repository.recordUsage({ ...usage, sessionId: 'legacy', nativeThreadId: 'native',
      providerId: 'codex', modelId: '__unattributed__' });
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const modelBudget = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => ms === 5_000 ? modelBudget.signal : timeout(ms));
    jest.spyOn(CodexSource.prototype, 'readLedgerModels').mockImplementation(() => {
      queueMicrotask(() => modelBudget.abort());
      return new Promise(() => undefined);
    });
    const service = new UsageAnalyticsService({ read: async () => empty }, new UsagePricingService({ getPricing: async () => null, ensureHydrated: async () => false }),
      { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ providerId: 'antigravity', costSource: 'model-priced' }),
      expect.objectContaining({ modelId: '__unattributed__', costUsd: null }),
    ]));
    expect(summary.sources).toContainEqual(expect.objectContaining({
      sourceId: 'claude-ledger', reason: 'Stored usage valuation is partial (Codex model lookup time budget)',
    }));
  });

  it.each(['row limit', 'candidate read error'])('reports the workspace valuation %s', async (reason) => {
    await repository.recordUsage(usage);
    const candidates = await repository.getAnalyticsValuationRows(workspace, timestampMs, timestampMs + 1);
    const read = jest.spyOn(repository, 'getAnalyticsValuationRows');
    if (reason === 'row limit') {
      const overflow = { ...candidates[0], needsPrice: 0 };
      read.mockResolvedValue([...candidates, ...Array<typeof overflow>(ANALYTICS_VALUATION_LIMIT).fill(overflow)]);
    } else {
      read.mockRejectedValue(new Error('fixture read failure'));
    }
    const service = new UsageAnalyticsService({ read: async () => empty }, new UsagePricingService({ getPricing: async () => null, ensureHydrated: async () => false }),
      { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.sources).toContainEqual(expect.objectContaining({
      sourceId: 'claude-ledger', reason: `Stored usage valuation is partial (${reason})`,
    }));
  });

  it.each(['row limit', 'time budget'])('reports a foreign valuation %s on the repository only', async (reason) => {
    await repository.recordUsage(usage);
    await repository.recordUsage({ ...usage, sessionId: 'foreign', modelId: 'gemini-4-neon',
      workspaceKey: workspace + '-worktree', worktreePath: workspace + '-worktree' });
    const foreign = await repository.getOtherWorktreeValuationRows(workspace, repositoryId, timestampMs, timestampMs + 1);
    const foreignBudget = new AbortController();
    const pricing = new UsagePricingService({ getPricing: async () => null, ensureHydrated: async () => false });
    if (reason === 'row limit') {
      const overflow = { ...foreign[0], needsPrice: 0 };
      jest.spyOn(repository, 'getOtherWorktreeValuationRows')
        .mockResolvedValue([...foreign, ...Array<typeof overflow>(ANALYTICS_VALUATION_LIMIT).fill(overflow)]);
    } else {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      jest.spyOn(AbortSignal, 'timeout')
        .mockImplementationOnce(timeout).mockImplementationOnce(() => foreignBudget.signal);
      const price = pricing.price.bind(pricing);
      jest.spyOn(pricing, 'price').mockImplementation((fact, budget) => {
        if (fact.modelId !== 'gemini-4-neon') return price(fact, budget);
        queueMicrotask(() => foreignBudget.abort());
        return new Promise(() => undefined);
      });
    }
    const service = new UsageAnalyticsService({ read: async () => empty }, pricing, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspace);
    expect(summary.repositories).toEqual([expect.objectContaining({
      repositoryId, valuationPartialReason: `Other worktree valuation reached its ${reason}`,
    })]);
    expect(summary.facts).toEqual([expect.objectContaining({ modelId: usage.modelId, costSource: 'model-priced' })]);
    expect(summary.sources.find(({ sourceId }) => sourceId === 'claude-ledger')?.reason)
      .not.toContain('Stored usage valuation is partial');
  });

  it.each([
    { inRange: true, legacy: false, delayedDiskEnd: false },
    { inRange: false, legacy: false, delayedDiskEnd: false },
    { inRange: true, legacy: true, delayedDiskEnd: false },
    { inRange: true, legacy: false, delayedDiskEnd: true },
  ])('reconciles Kimi wire usage (ledger in range: $inRange, legacy: $legacy, delayed disk end: $delayedDiskEnd)', async ({
    inRange, legacy, delayedDiskEnd,
  }) => {
    const modelId = 'kimi-code/kimi-for-coding';
    const nativeThreadId = 'session_43bb8554-85c8-4a9c-a774-181d30ed266b';
    const sessionId = 'de0474cd-eb42-4373-bd1a-f17748bf0bfd';
    const workspacePath = join(dir, 'workspace');
    const sessionDir = join(dir, 'sessions', 'wd_workspace_hash', nativeThreadId);
    const agentDir = join(sessionDir, 'agents', 'main');
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(sessionDir, 'state.json'), JSON.stringify({ version: 2, id: nativeThreadId, cwd: workspacePath }));
    const firstCompletion = timestampMs + 10;
    const records = [
      { type: 'metadata', protocol_version: '1.5', created_at: timestampMs },
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: '82ef0fad-71f5-4f2c-a09e-617150004637', time: timestampMs },
      { type: 'usage.record', agentId: 'main', usageScope: 'turn', time: timestampMs + 5, model: modelId,
        usage: { inputOther: 7, inputCacheRead: 11, inputCacheCreation: 0, output: 3 } },
      { type: 'turn.ended', agentId: 'main', turnId: 0, time: delayedDiskEnd ? timestampMs + 20 : firstCompletion },
      { type: 'turn.prompt', agentId: 'main', turnId: 1, time: timestampMs + 30 },
      { type: 'usage.record', agentId: 'main', usageScope: 'turn', time: timestampMs + 35, model: modelId,
        usage: { inputOther: 10, inputCacheRead: 0, inputCacheCreation: 0, output: 1 } },
      { type: 'turn.ended', agentId: 'main', turnId: 1, time: timestampMs + 40 },
    ];
    writeFileSync(join(agentDir, 'wire.jsonl'), records.map((record) => JSON.stringify(record)).join('\n') + '\n');
    jest.mocked(KimiSource.prototype.read).mockImplementation((...args) => kimiRead.apply(new KimiSource(dir), args));
    const summaryEnd = timestampMs - 100 + 86_400_000;
    const endedAtMs = inRange ? firstCompletion + 5 : summaryEnd;
    if (legacy) {
      await new SqliteSessionRecordRepository(store, 'electron').upsert({
        sessionId, workspacePath, name: 'Kimi session', createdAt: timestampMs, lastActiveAt: endedAtMs,
        isChild: false, summary: {}, detail: { providerSessionThread: { nativeSessionId: nativeThreadId, processGeneration: 1 } },
      });
    }
    const contribution = parseSessionUsageContribution(providerSessionUsageContribution({
      sessionId, nativeThreadId: legacy ? undefined : nativeThreadId, workspacePath, providerId: 'kimi', model: modelId,
      turnId: '24ae080a-2a85-4061-af8a-fffc1aadeacc',
      startedAtMs: timestampMs - 5, endedAtMs,
      usage: { inputTokens: 7, outputTokens: 3, cacheReadTokens: 11 },
      recorded: {
        runId: '3c0cbab2-0a90-4731-b259-dd29a5171a53', runTurn: 1, revision: 1,
        turnPrice: { totalCost: null, costBasis: 'unknown', pricingCoverage: 'none' },
      },
    }));
    if (!contribution) throw new Error('Invalid provider-session usage fixture');
    await new SqliteSessionUsageSink(repository, { error: jest.fn() }).recordUsage(contribution);
    await repository.recordUsage({
      ...usage, sessionId, nativeThreadId, workspaceKey: workspacePath,
      providerId: 'kimi', modelId, turnId: '2', eventKey: 'marker', occurredAtMs: timestampMs + 45,
      coverageStartMs: timestampMs + 29, coverageEndMs: timestampMs + 45,
      inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, billable: false,
    });
    const pricing = new UsagePricingService({ getPricing: jest.fn().mockResolvedValue(null), ensureHydrated: async () => false });
    const service = new UsageAnalyticsService({ read: async () => empty }, pricing, { warn: jest.fn() }, repository);
    const summary = await service.summarize({ range: 7 }, workspacePath);
    expect(summary.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: 'kimi-cli', inputUncachedTokens: inRange ? 10 : 17 }),
      ...(inRange ? [expect.objectContaining({ sourceId: 'claude-ledger', providerId: 'kimi-cli', inputUncachedTokens: 7 })] : []),
    ]));
    expect(summary.facts).toHaveLength(inRange ? 2 : 1);
    expect(summary.messageCount).toBe(2);
    expect(summary.facts.reduce((cost, fact) => cost + (fact.costUsd ?? 0), 0)).toBeCloseTo(0.000027, 6);
  });
});
