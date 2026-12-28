import 'reflect-metadata';
import { container } from 'tsyringe';
import { CRON_TOKENS } from '@ptah-extension/cron-scheduler';
import { REVIEW_CORE_TOKENS } from '@ptah-extension/review-core';
import { startReviewWorker } from './review-worker.activation';
import { REVIEW_SYNC_TOKENS, ReviewSyncScheduleService } from '../services/review/review-sync-schedule.service';
import type { DependencyContainer } from 'tsyringe';

/** Binds the real schedule over whatever doubles the test registered, as phase 2 does. */
function bindSchedule(scope: DependencyContainer, logger: { error: jest.Mock }): void {
  scope.register(REVIEW_SYNC_TOKENS.SCHEDULE, { useFactory: (provider) => new ReviewSyncScheduleService({
    orchestrator: provider.resolve(REVIEW_CORE_TOKENS.ORCHESTRATOR),
    settings: provider.resolve(REVIEW_CORE_TOKENS.SETTINGS_STORE),
    jobs: provider.resolve(CRON_TOKENS.CRON_JOB_STORE),
    registry: provider.resolve(CRON_TOKENS.CRON_HANDLER_REGISTRY),
    hooks: {},
    logger,
  }) });
}

describe('review worker activation', () => {
  afterEach(() => jest.useRealTimers());

  it('registers a named cron handler and stops its timer on abort', async () => {
    jest.useFakeTimers();
    const scope = container.createChildContainer();
    const handlers = new Map<string, (context: { signal: AbortSignal }) => Promise<unknown>>();
    const upsert = jest.fn();
    let finishDrain!: (count: number) => void;
    const drain = jest.fn((_owner: string, _deadline: number, _signal: AbortSignal) =>
      new Promise<number>((resolve) => { finishDrain = resolve; }));
    const startupPoll = jest.fn(async () => 0);
    const reconcileStartup = jest.fn(async () => 0);
    const releaseEndedSources = jest.fn(async () => 0);
    const resolve = jest.fn(async () => ({ repoRoot: '/repo', attemptsRoot: '/attempts' }));
    const controller = new AbortController();
    scope.register(REVIEW_CORE_TOKENS.ORCHESTRATOR, {
      useValue: { drain, startupPoll, reconcileStartup, releaseEndedSources, lastPollAt: async () => null, pollAndRecord: async () => 0 },
    });
    scope.register(REVIEW_CORE_TOKENS.ENVIRONMENT, { useValue: { resolve } });
    scope.register(REVIEW_CORE_TOKENS.SETTINGS_STORE, { useValue: { getSettings: async () => null } });
    scope.register(CRON_TOKENS.CRON_JOB_STORE, { useValue: { upsert, get: () => null, delete: () => false } });
    scope.register(CRON_TOKENS.CRON_HANDLER_REGISTRY, {
      useValue: {
        has: (name: string) => handlers.has(name),
        register: (name: string, fn: (context: { signal: AbortSignal }) => Promise<unknown>) => { handlers.set(name, fn); },
        unregister: (name: string) => { handlers.delete(name); },
      },
    });
    const logger = { error: jest.fn() };
    bindSchedule(scope, logger);
    const handle = await startReviewWorker(scope, controller.signal, logger);
    expect(handle).not.toBeNull();
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'handler:review:sync' }));
    expect(handlers.has('review:sync')).toBe(true);
    expect(drain).toHaveBeenCalledTimes(1);
    expect(reconcileStartup).toHaveBeenCalledTimes(1);
    expect(releaseEndedSources).toHaveBeenCalledTimes(1);
    expect(releaseEndedSources.mock.invocationCallOrder[0]).toBeGreaterThan(drain.mock.invocationCallOrder[0]);
    expect(startupPoll).not.toHaveBeenCalled();
    controller.abort();
    expect(drain.mock.calls[0][2].aborted).toBe(true);
    jest.advanceTimersByTime(60_000);
    expect(drain).toHaveBeenCalledTimes(1);
    expect(handlers.has('review:sync')).toBe(false);
    let stopped = false;
    const waiting = handle?.awaitStopped().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    finishDrain(0);
    await waiting;
    expect(stopped).toBe(true);
    handle?.dispose();
  });

  it.each([undefined, true])('polls every enabled repository even when one fails (mention opt-in %s)', async (mentionReviewsEnabled) => {
    const repos = [
      { owner: 'One', name: 'Alpha', enabled: true },
      { owner: 'Two', name: 'Beta', enabled: true },
    ];
    const handlers = new Map<string, (context: { signal: AbortSignal }) => Promise<unknown>>();
    const pollAndRecord = jest.fn(async (repo: { owner: string }) => {
      if (repo.owner === 'One') throw new Error('ghp_secret_poll_credential');
      return 2;
    });
    const scope = container.createChildContainer();
    scope.register(REVIEW_CORE_TOKENS.ORCHESTRATOR, { useValue: {
      drain: async () => 0, startupPoll: async () => 0, reconcileStartup: async () => 0, releaseEndedSources: async () => 0, lastPollAt: async () => null, pollAndRecord,
    } });
    scope.register(REVIEW_CORE_TOKENS.SETTINGS_STORE, { useValue: { getSettings: async () => ({ mentionReviewsEnabled, repositories: repos, pollMinutes: 10 }) } });
    scope.register(CRON_TOKENS.CRON_JOB_STORE, { useValue: { upsert: jest.fn(), get: () => null, delete: () => false } });
    scope.register(CRON_TOKENS.CRON_HANDLER_REGISTRY, { useValue: {
      has: () => false, register: (name: string, fn: (context: { signal: AbortSignal }) => Promise<unknown>) => { handlers.set(name, fn); },
      unregister: jest.fn(),
    } });
    const logger = { error: jest.fn() };
    bindSchedule(scope, logger);
    const handle = await startReviewWorker(scope, new AbortController().signal, logger);
    const handler = handlers.get('review:sync');
    expect(handler).toBeDefined();
    await handler?.({ signal: new AbortController().signal });
    await new Promise((resolve) => setImmediate(resolve));
    // The worker passes strict identities, never the full settings entry.
    const scanArgs = mentionReviewsEnabled ? [expect.any(AbortSignal)] : [];
    expect(pollAndRecord).toHaveBeenCalledWith({ owner: 'One', name: 'Alpha' }, ...scanArgs);
    expect(pollAndRecord).toHaveBeenCalledWith({ owner: 'Two', name: 'Beta' }, ...scanArgs);
    expect(logger.error).toHaveBeenCalledWith('Review poll failed', new Error('Review poll failed'));
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('ghp_secret');
    handle?.dispose();
  });
  it('routes startup polling through the orchestrator and logs failure', async () => {
    const repo = { owner: 'Hive-Academy', name: 'PtahCode', enabled: true };
    const logger = { error: jest.fn() };
    const startupPoll = jest.fn(async () => { throw new Error('remote failure'); });
      const scope = container.createChildContainer();
      scope.register(REVIEW_CORE_TOKENS.ORCHESTRATOR, { useValue: {
        drain: async () => 0, startupPoll, reconcileStartup: async () => 0, releaseEndedSources: async () => 0, lastPollAt: async () => null, pollAndRecord: async () => 0,
      } });
      scope.register(REVIEW_CORE_TOKENS.SETTINGS_STORE, { useValue: { getSettings: async () => ({ repositories: [repo] }) } });
      scope.register(CRON_TOKENS.CRON_JOB_STORE, { useValue: { upsert: jest.fn(), get: () => null, delete: () => false } });
      scope.register(CRON_TOKENS.CRON_HANDLER_REGISTRY, { useValue: {
        has: () => false, register: jest.fn(), unregister: jest.fn(),
      } });
      bindSchedule(scope, logger);
      const handle = await startReviewWorker(scope, new AbortController().signal, logger);
      handle?.dispose();
      await handle?.awaitStopped();
      expect(startupPoll).toHaveBeenCalledWith(null, { owner: repo.owner, name: repo.name });
      expect(logger.error).toHaveBeenCalledWith('Review startup poll failed', new Error('Review startup poll failed'));
  });
});
