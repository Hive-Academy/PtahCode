import 'reflect-metadata';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import type { CliDetectionResult, LaneLimitState } from '@ptah-extension/shared';
import type { LimitEvidence } from '../contracts/route-decide-result.schema';
import { CapabilityMatrixStore, capabilityMatrixUserPath } from '../matrix/capability-matrix.store';
import { RANKING_NOW, RANKING_SEED_PATH, rankingMatrixFixture } from './ready-ranking-evidence.test-support';
import type { LaneModelListing } from '../lane-model-listing.port';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import { FAMILY_PROFILE_MODEL } from '../matrix/matrix.types';
import { EMPTY_OUTCOME_FIGURES } from '../matrix/outcome-figures';
import { matchSeedToCatalog, type SeedCatalogLane } from '../matrix/seed-catalog-match';
import { packagedMeasurements } from '../matrix/seed-layer';
import type { PhaseDefinitionReader } from '../phase-definition-reader.port';
import { defaultLaneFacts, toLaneCandidate } from '../ranking/candidate.types';
import { emptyRotationState } from '../ranking/rotation.store';
import { constrainPhase } from '../ranking/hard-constraints';
import type { RouteCandidateSource, RouteLimitEvidence } from '../route-candidate-source.port';
import { NEUTRAL_SCORE } from '../routing-constants';
import {
  candidatesForPhase,
  readCandidateTools,
  readCandidateToolsDetailed,
} from './candidate-tools';
import { gatherRouteCall, type RouteMatrix, type RouteRotation } from './gather';
import { antigravityLimits, ANTIGRAVITY_MODELS, POOL_NOW } from './model-pool.test-support';
import { laneForModel, scoreModelPool } from './phase-pool';
import { scoreCandidate } from './phase-score';
import {
  capRouteDeadline,
  createRouteDeadline,
  withinBudget,
} from './route-deadline';

function testLogger(): LaneRoutingLogger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function lane(
  cli: CliDetectionResult['cli'],
  extra: Partial<CliDetectionResult> = {},
): CliDetectionResult {
  return { cli, installed: true, messagingMode: 'none', ...extra };
}

function neutralMatrix(): RouteMatrix {
  return {
    load: async () => ({
      outcomeFigures: EMPTY_OUTCOME_FIGURES,
      reasons: [],
      resolve: (family, model, taskKind) => ({
        family,
        model,
        profileModel: FAMILY_PROFILE_MODEL,
        taskKind,
        layers: {},
        cell: { kind: 'unknown' as const },
        score: NEUTRAL_SCORE,
        noProfile: true,
      }),
    }),
  };
}

function okRotation(): RouteRotation {
  return {
    load: () => ({ state: emptyRotationState(), reason: null }),
    save: async () => ({ persisted: true }),
  };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('route-deadline', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns deadline immediately without calling task when budget is exhausted', async () => {
    const deadline = createRouteDeadline(1000, () => 1000);
    const task = jest.fn(async () => 'never');
    const result = await withinBudget(deadline, task);
    expect(result).toEqual({ kind: 'deadline' });
    expect(task).not.toHaveBeenCalled();
  });

  it('caps a parent deadline to a smaller sub-budget', () => {
    let now = 500;
    const outer = createRouteDeadline(8500, () => now);
    const capped = capRouteDeadline(outer, 2000);
    expect(capped.remainingMs()).toBe(2000);
    now = 1500;
    expect(capped.remainingMs()).toBe(1000);
    now = 2600;
    expect(capped.remainingMs()).toBe(0);
  });

  it('aborts a hanging task on deadline and observes late rejections without throwing', async () => {
    jest.useFakeTimers();
    const lateError = jest.fn();
    let seenSignal: AbortSignal | undefined;
    const pending = deferred<string>();
    const deadline = createRouteDeadline(1050, () => 1000);

    const race = withinBudget(
      deadline,
      (signal) => {
        seenSignal = signal;
        return pending.promise;
      },
      lateError,
    );

    jest.advanceTimersByTime(50);
    await expect(race).resolves.toEqual({ kind: 'deadline' });
    expect(seenSignal?.aborted).toBe(true);

    pending.reject(new Error('late boom'));
    await Promise.resolve();
    await Promise.resolve();
    expect(lateError).toHaveBeenCalledTimes(1);
  });

  it('classifies abort-triggered rejection as deadline regardless of callback order', async () => {
    jest.useFakeTimers();
    const deadline = createRouteDeadline(1025, () => 1000);

    const race = withinBudget(
      deadline,
      (signal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new Error('aborted immediately'));
          });
        }),
    );

    jest.advanceTimersByTime(25);
    await expect(race).resolves.toEqual({ kind: 'deadline' });
  });
});

describe('gatherRouteCall', () => {
  it.each([true, false])('applies live settings without mutating discovery (catalog %s)', async (choice) => {
    const efforts = { provenance: 'native', supported: ['low'], default: 'low' } as const;
    const models = [
      { id: 'first', provenance: 'reported', efforts },
      { id: 'second', provenance: 'fallback', efforts },
      { id: 'auto', provenance: 'reported', efforts },
      { id: 'dynamic', provenance: 'reported', auto: true, efforts },
    ] as const;
    const entry = { laneId: 'codex', models, status: 'ok', fetchedAt: 1000, lastOkAt: 1000 } as const;
    const catalog = { get: () => entry, refreshIfDue: jest.fn(), refresh: jest.fn() };
    const list = jest.fn(async () => models);
    let setting: string | undefined;
    const listing: LaneModelListing = { list, configuredModel: () => setting };
    for (setting of ['first', 'second', undefined, 'missing', 'auto', 'dynamic']) {
      const gathered = await gatherRouteCall({
        source: { rows: async () => [lane('codex')], limits: async () => new Map(), roles: async () => [] },
        choice, catalog, listing, matrix: neutralMatrix(), rotation: okRotation(),
        logger: testLogger(), nowMs: 1000, listingBudgetMs: 100,
      });
      const expected = setting === 'first' || setting === 'second' ? setting : undefined;
      const facts = gathered.models.get('codex');
      expect(facts?.configuredModel?.id).toBe(expected);
      expect(facts?.models.filter(model => model.provenance === 'configured')).toEqual(
        expected ? [{ id: expected, provenance: 'configured', efforts }] : [],
      );
      expect(scoreCandidate(gathered.lanes[0], 'sonnet', 'implement', undefined, gathered).model)
        .toBe(expected ?? 'lane-default');
    }
    expect(list).toHaveBeenCalledTimes(choice ? 0 : 6);
    expect(catalog.refresh).not.toHaveBeenCalled();
    expect(models.map(model => model.provenance)).toEqual(['reported', 'fallback', 'reported', 'reported']);
  });

  it.each([true, false])('scores the selected pool after replacing burn (penalty %s)', async (burnRatePenalty) => {
    const evidence = antigravityLimits(74, false, 13);
    const limits = evidence.modelLimits;
    if (!limits) throw new Error('expected pool fixture');
    const weekly = (usedPct: number) => ({
      name: 'Weekly', kind: 'weekly' as const, usedPct, resetsAt: POOL_NOW + 4 * 86_400_000,
    });
    const entry: RouteLimitEvidence = {
      ...evidence, state: 'confirmed-room', billing: 'subscription',
      modelLimits: {
        ...limits,
        pools: limits.pools.map(pool => ({
          ...pool, window: weekly(pool.key === 'antigravity/gemini' ? 74 : 13),
        })),
      },
    };
    const gathered = await gatherRouteCall({
      source: {
        rows: async () => [lane('antigravity')], roles: async () => [], limits: async () => new Map(),
        limitEvidence: async (_rows, options) => {
          expect(options?.burnRatePenalty ?? true).toBe(burnRatePenalty);
          return new Map([['antigravity', entry]]);
        },
      },
      listing: { list: async () => [...ANTIGRAVITY_MODELS, { id: 'unmapped-model', provenance: 'reported' }] },
      burnRatePenalty, matrix: neutralMatrix(), rotation: okRotation(),
      logger: testLogger(), nowMs: POOL_NOW, listingBudgetMs: 100,
    });
    const gemini = scoreModelPool(gathered.lanes[0], 'sonnet', 'implement', 'gemini-3-pro', gathered);
    expect(gemini.candidate.limitWindow).toEqual(weekly(74));
    expect(gemini.candidate.facts.burn?.pressure).toBe(burnRatePenalty ? 'high' : undefined);
    expect(gemini.scored).toMatchObject({ total: burnRatePenalty ? 43 : 55, parts: { limit: burnRatePenalty ? -12 : 0 } });
    const claude = scoreModelPool(gemini.candidate, 'sonnet', 'implement', 'claude-sonnet-4-6', gathered);
    expect(claude.candidate.facts.window?.usedPct).toBe(13);
    expect(claude.candidate.facts.burn?.pressure).toBe(burnRatePenalty ? 'none' : undefined);
    expect(claude.scored).toMatchObject({ total: 55, parts: { limit: 0 } });
    for (const model of ['lane-default', 'unmapped-model']) {
      const unmapped = scoreModelPool(claude.candidate, 'sonnet', 'implement', model, gathered);
      expect(unmapped.scored?.model).toBe(model);
      expect(unmapped.scored?.parts.limit).toBe(burnRatePenalty ? -12 : 0);
      expect(unmapped.candidate.limitWindow).toEqual(weekly(74));
      expect(unmapped.candidate.facts.window?.usedPct).toBe(74);
      expect(unmapped.candidate.facts.burn?.pressure).toBe(burnRatePenalty ? 'high' : undefined);
    }
  });

  it('clears inherited burn for a mapped pool without a window', () => {
    const evidence = antigravityLimits(74, false, 13);
    const window = { name: 'Weekly', kind: 'weekly', usedPct: 74, resetsAt: POOL_NOW + 4 * 86_400_000 } as const;
    const entry = { ...evidence, window };
    const candidate = toLaneCandidate(lane('antigravity'), null, new Map([['antigravity', entry]]), POOL_NOW);
    expect(candidate.facts.burn?.pressure).toBe('high');
    const mapped = laneForModel(candidate, 'claude-sonnet-4-6');
    expect(mapped.limitWindow).toBeUndefined();
    expect(mapped.facts.window).toBeUndefined();
    expect(mapped.facts.burn).toBeUndefined();
  });

  it('orders possible pools by pressure then usage, or usage alone when disabled', () => {
    const evidence = antigravityLimits(74, false, 13);
    const limits = evidence.modelLimits;
    if (!limits) throw new Error('expected pool fixture');
    const candidate = toLaneCandidate(lane('antigravity'), null);
    const weekly = { name: 'Weekly', kind: 'weekly', usedPct: 74, resetsAt: POOL_NOW + 4 * 86_400_000 } as const;
    for (const other of [{ ...weekly, usedPct: 80 }, { ...weekly, usedPct: 85, resetsAt: POOL_NOW + 60_000 }]) {
      const pools = limits.pools.map(pool => ({ ...pool, window: pool.key === 'antigravity/gemini' ? weekly : other }));
      for (const order of [pools, [...pools].reverse()]) {
        const modelLimits = { ...limits, pools: order };
        expect(laneForModel({ ...candidate, modelLimits }, 'lane-default').limitWindow?.usedPct)
          .toBe(other.usedPct === 80 ? 80 : 74);
        const disabled = { ...candidate, modelLimits: { ...modelLimits, burnRatePenalty: false } };
        expect(laneForModel(disabled, 'lane-default').limitWindow).toEqual(other);
      }
    }
  });

  it('retains only known effort evidence when matching effort-specific seed profiles', async () => {
    const nowMs = Date.UTC(2026, 10, 29);
    const matrix = neutralMatrix();
    const diagnoseCatalog = jest.fn<string | undefined, [readonly SeedCatalogLane[], ReadonlySet<string>?]>();
    const base = await matrix.load({ nowMs, outcomeQueries: [] });
    jest.spyOn(matrix, 'load').mockResolvedValue({ ...base, diagnoseCatalog });
    await gatherRouteCall({
      source: { rows: async () => [lane('codex')], limits: async () => new Map(), roles: async () => [] },
      listing: { list: async () => [
        { id: 'gpt-6.2-astra', provenance: 'reported', efforts: { provenance: 'unknown' } },
        { id: 'known', provenance: 'reported', efforts: { provenance: 'native', supported: ['high'], default: null } },
        { id: 'absent', provenance: 'reported' },
      ] },
      matrix, rotation: okRotation(), logger: testLogger(), nowMs, listingBudgetMs: 1000,
    });
    const lanes = diagnoseCatalog.mock.calls[0][0];
    expect(lanes[0].effortsByModel).toEqual(new Map([['known', ['high']]]));
    const seed = packagedMeasurements(nowMs);
    const profiles = seed.profiles.filter(p => p.model === 'gpt-6.2-astra');
    expect(matchSeedToCatalog({ ...seed, profiles }, lanes, nowMs).matched).toContainEqual(
      expect.objectContaining({ model: 'gpt-6.2-astra', taskKind: 'implement' }),
    );
  });

  it('treats a failed or empty listing as an incomplete catalog family', async () => {
    const nowMs = Date.UTC(2026, 10, 29);
    const matrix = neutralMatrix();
    const diagnoseCatalog = jest.fn<string | undefined, [readonly SeedCatalogLane[], ReadonlySet<string>?]>();
    const base = await matrix.load({ nowMs, outcomeQueries: [] });
    jest.spyOn(matrix, 'load').mockResolvedValue({ ...base, diagnoseCatalog });
    await gatherRouteCall({
      source: { rows: async () => [lane('codex'), lane('grok')], limits: async () => new Map(), roles: async () => [] },
      listing: { list: async (row) => {
        if (row.cli === 'codex') throw new Error('listing failed');
        return [];
      } },
      matrix, rotation: okRotation(), logger: testLogger(), nowMs, listingBudgetMs: 1000,
    });
    const incomplete = diagnoseCatalog.mock.calls[0][1];
    // codex: listing error; grok: settled but empty. Neither proves the family's models.
    expect(incomplete).toEqual(new Set(['codex', 'grok']));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    { listing: 'low only', expected: 50 },
    { listing: 'cached low only', expected: 50 },
    { listing: 'timeout', expected: 65 },
  ])('uses the same supported efforts for the prior and local anchor with a $listing listing', async ({ listing, expected }) => {
    jest.useFakeTimers();
    const model = 'gpt-6.2-astra'; // Only max is measured for implement.
    const key = { family: 'codex', model, effort: 'low', taskKind: 'implement' } as const;
    const matrix = new CapabilityMatrixStore({
      fileSystem: createMockFileSystemProvider(),
      ptahHomeDir: 'fixtures/gather',
      outcomeReader: {
        isPersistent: () => true,
        recentOutcomes: async (laneId) => laneId !== 'codex' ? [] : [{
          ...key, laneId, runId: 'delivery', verdict: 'delivered', failureClass: null,
          finalReview: null, reviseRounds: 0, durationMs: null, endedAt: RANKING_NOW - 1000,
          routingSource: 'ranking', inputTokens: null, outputTokens: null, costUsd: null,
        }],
      },
    });
    const models = [{
      id: model, provenance: 'reported', efforts: { provenance: 'native', supported: ['low'], default: 'low' },
    }] as const;
    const cached = listing === 'cached low only';
    const pending = gatherRouteCall({
      source: { rows: async () => [lane('codex')], limits: async () => new Map(), roles: async () => [] },
      choice: true,
      listing: cached ? undefined : { list: async () => listing === 'timeout' ? deferred<never>().promise : models },
      catalog: cached ? {
        get: () => ({ laneId: 'codex', models, status: 'ok', fetchedAt: RANKING_NOW, lastOkAt: RANKING_NOW }),
        refreshIfDue: jest.fn(), refresh: jest.fn(),
      } : undefined,
      matrix, rotation: okRotation(), logger: testLogger(), nowMs: RANKING_NOW,
      listingBudgetMs: 200, deadline: createRouteDeadline(performance.now() + 100),
    });
    await jest.advanceTimersByTimeAsync(100);
    const result = await pending;
    expect(result.models.get('codex')?.status).toBe(listing === 'timeout' ? 'timeout' : 'ok');
    expect(result.matrix.resolvePair?.('codex', model, 'implement', 'low')?.score).toBe(expected);
    expect(result.matrix.evidence?.cell(key)?.anchor).toBe(expected);
  });

  it('starts the real matrix store before listing and reports the unmatched seed once', async () => {
    const { matrix, files, seedReady, source } = rankingMatrixFixture();
    await seedReady;
    const pending = deferred<Awaited<ReturnType<LaneModelListing['list']>>>();
    const started = deferred<boolean>();
    const promise = gatherRouteCall({
      source,
      listing: { list: (row) => {
        if (row.cli === 'codex') {
          started.resolve(files.readFile.mock.calls.some(([path]) => path === RANKING_SEED_PATH));
          return pending.promise;
        }
        return Promise.resolve([{ id: row.cli === 'grok' ? 'fast-grok' : 'slow-model', provenance: 'reported' }]);
      } },
      matrix, rotation: okRotation(), logger: testLogger(), nowMs: RANKING_NOW, listingBudgetMs: 1000,
    });
    expect(await started.promise).toBe(true);
    pending.resolve([{ id: 'other-model', provenance: 'reported' }]);
    const gathered = await promise;
    expect(gathered.matrix.reasons.filter(reason => reason.startsWith('seed-catalog-unmatched:')))
      .toEqual(['seed-catalog-unmatched: openai/fast-codex']);
    // R10.3: the same host text is a structured input for the seed-unmatched warning.
    expect(gathered.seedUnmatched).toBe('seed-catalog-unmatched: openai/fast-codex');
  });

  it.each(['outcomes pending', 'outcomes ready'] as const)('reports matrix cutoff with %s', async (condition) => {
    jest.useFakeTimers();
    const { files, source, seedReady, outcomeReader, ptahHomeDir } = rankingMatrixFixture();
    await seedReady;
    const blocked = deferred<never>();
    const outcomes = condition === 'outcomes pending'
      ? { ...outcomeReader, recentOutcomes: () => blocked.promise }
      : outcomeReader;
    if (condition === 'outcomes ready') {
      const readFile = files.readFile.getMockImplementation();
      files.readFile.mockImplementation((path) =>
        path === capabilityMatrixUserPath(ptahHomeDir)
          ? blocked.promise
          : readFile?.(path) ?? Promise.reject(new Error(path)));
    }
    const matrix = new CapabilityMatrixStore({ fileSystem: files, ptahHomeDir, outcomeReader: outcomes });
    const pending = gatherRouteCall({
      source, listing: undefined, matrix, rotation: okRotation(), logger: testLogger(), nowMs: RANKING_NOW,
      listingBudgetMs: 100, deadline: createRouteDeadline(performance.now() + 100),
    });
    await jest.advanceTimersByTimeAsync(100);
    const result = await pending;
    const reasons = condition === 'outcomes pending' ? ['matrix-timeout', 'outcomes-timeout'] : ['matrix-timeout'];
    expect(result.matrix.reasons).toEqual(reasons);
    expect(result.detailReasons).toEqual(expect.arrayContaining(reasons));
    expect(result.missing).not.toContain('matrix-file');
    expect(result.matrix.outcomeFigures('codex', 'implement')).toEqual(condition === 'outcomes pending'
      ? null : { laneId: 'codex', taskKind: 'implement', delivered: 5, failed: 0 });
  });

  it('reports actual user file validation and a rejected outcome reader', async () => {
    const { files, source, seedReady, outcomeReader, ptahHomeDir } = rankingMatrixFixture();
    await seedReady;
    await files.writeFile(capabilityMatrixUserPath(ptahHomeDir), '{');
    const matrix = new CapabilityMatrixStore({
      fileSystem: files, ptahHomeDir,
      outcomeReader: { ...outcomeReader, recentOutcomes: async () => { throw new Error('read rejected'); } },
    });
    const result = await gatherRouteCall({
      source, listing: undefined, matrix, rotation: okRotation(), logger: testLogger(), nowMs: RANKING_NOW,
      listingBudgetMs: 100,
    });
    expect(result.missing).toContain('matrix-file');
    expect(result.detailReasons).toEqual(expect.arrayContaining([
      'matrix-invalid: capability-matrix.json (not valid JSON)', 'outcomes-unavailable',
    ]));
  });

  it('keeps ready singleton limit reads and aborts only the pending row', async () => {
    jest.useFakeTimers();
    const rows = [lane('codex'), lane('opencode'), lane('grok'), lane('cursor')];
    const limitEvidence = jest.fn<ReturnType<NonNullable<RouteCandidateSource['limitEvidence']>>,
      Parameters<NonNullable<RouteCandidateSource['limitEvidence']>>>(async ([row], options) => {
      if (row.cli === 'opencode') return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      if (row.cli === 'cursor') throw new Error('failed');
      return new Map([[row.cli, {
        state: row.cli === 'codex' ? 'confirmed-room' : 'near-limit',
        lookup: 'ok', status: 'available', readAt: 1,
      }]]);
    });
    const pending = gatherRouteCall({
      source: { rows: async () => rows, limits: async () => null, limitEvidence, roles: async () => [] },
      listing: undefined, matrix: neutralMatrix(), rotation: okRotation(), logger: testLogger(), nowMs: 1,
      listingBudgetMs: 100, deadline: createRouteDeadline(performance.now() + 100),
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(limitEvidence.mock.calls.map(([singleton, options]) => [singleton, options?.deadlineMs]))
      .toEqual(rows.map(row => [[row], 75]));
    expect(limitEvidence.mock.calls[1][1]?.signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(100);
    expect(limitEvidence.mock.calls.map(([, options]) => options?.signal?.aborted)).toEqual([false, true, false, false]);
    const result = await pending;
    expect(result.lanes.map(row => row.limitEvidence)).toEqual([
      { state: 'confirmed-room', lookup: 'ok', status: 'available', readAt: 1 },
      { state: 'unknown', lookup: 'timeout', status: null, readAt: null },
      { state: 'near-limit', lookup: 'ok', status: 'available', readAt: 1 },
      undefined,
    ]);
    expect(result.missing).toContain('limits');
  });

  it('skips legacy limit reads when only the settlement margin remains', async () => {
    const limits = jest.fn(async () => new Map<string, LaneLimitState>());
    const result = await gatherRouteCall({
      source: { rows: async () => [lane('codex')], limits, roles: async () => [] },
      listing: undefined, matrix: neutralMatrix(), rotation: okRotation(), logger: testLogger(), nowMs: 1,
      listingBudgetMs: 100, deadline: createRouteDeadline(25, () => 0),
    });
    expect(limits).not.toHaveBeenCalled();
    expect(result.lanes[0].limitEvidence).toMatchObject({ state: 'unknown', lookup: 'timeout' });
  });

  it('labels an unexpected matrix failure without attributing it to the file or reader', async () => {
    const result = await gatherRouteCall({
      source: { rows: async () => [lane('codex')], limits: async () => null, roles: async () => [] },
      listing: undefined, matrix: { load: async () => { throw new Error('load failed'); } },
      rotation: okRotation(), logger: testLogger(), nowMs: 1, listingBudgetMs: 100,
    });
    expect(result.matrix.reasons).toEqual(['matrix-load-failed']);
    expect(result.missing).not.toContain('matrix-file');
  });

  it('records a thrown child eligibility check as ineligible with a reason', async () => {
    const logger = testLogger();
    const gathered = await gatherRouteCall({
      source: {
        rows: async () => [] as CliDetectionResult[],
        limits: async () => new Map(),
        roles: async () => [],
        childSessionEligible: () => {
          throw new Error('unavailable');
        },
      },
      listing: undefined,
      matrix: neutralMatrix(),
      rotation: okRotation(),
      logger,
      nowMs: 0,
      listingBudgetMs: 1,
    });
    expect(gathered.childSessionEligible).toBe(false);
    expect(gathered.detailReasons).toContain(
      'Child session eligibility could not be checked',
    );
    expect(logger.warn).toHaveBeenCalled();
  });

  it('prefers limitEvidence over legacy limits and never calls legacy limits when present', async () => {
    const limits = jest.fn(async () => new Map<string, LaneLimitState>());
    const evidenceMap = new Map<string, LimitEvidence>([
      [
        'codex',
        {
          state: 'confirmed-room',
          lookup: 'ok',
          status: 'available',
          readAt: 1_700_000_000_000,
        },
      ],
      [
        'kimi-cli',
        {
          state: 'near-limit',
          lookup: 'ok',
          status: 'available',
          readAt: 1_700_000_010_000,
        },
      ],
    ]);
    const limitEvidence = jest.fn(async () => evidenceMap);
    const gathered = await gatherRouteCall({
      source: {
        rows: async () => [
          lane('codex'),
          lane('ptah-cli', { ptahCliId: 'kimi-cli', ptahCliName: 'Kimi Code' }),
        ],
        limits,
        limitEvidence,
        roles: async () => ['custom-role'],
      },
      listing: {
        list: async () => [{ id: 'gpt-5', provenance: 'reported' }],
      },
      matrix: neutralMatrix(),
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 1_700_000_060_000,
      listingBudgetMs: 100,
    });

    expect(limitEvidence).toHaveBeenCalledTimes(2);
    expect(limits).not.toHaveBeenCalled();
    expect(gathered.lanes[0]).toMatchObject({
      id: 'codex',
      limitState: 'confirmed-room',
      limitEvidence: evidenceMap.get('codex'),
    });
    expect(gathered.lanes[1]).toMatchObject({
      id: 'kimi-cli',
      displayName: 'Kimi Code',
      limitState: 'near-limit',
      limitEvidence: evidenceMap.get('kimi-cli'),
    });
    expect(gathered.missing).not.toContain('limits');
    expect(gathered.nowMs).toBe(1_700_000_060_000);
    expect(gathered.seedUnmatched).toBeUndefined();
  });

  it('carries the reported usage window onto the lane and never invents one (R9.2)', async () => {
    const window = { name: 'weekly', usedPct: 91, resetsAt: 1_700_100_000_000 };
    const evidenceMap = new Map<string, RouteLimitEvidence>([
      ['codex', { state: 'near-limit', lookup: 'ok', status: 'available', readAt: 1_700_000_000_000, window }],
      ['grok', { state: 'confirmed-room', lookup: 'ok', status: 'available', readAt: 1_700_000_000_000 }],
    ]);
    const gathered = await gatherRouteCall({
      source: {
        rows: async () => [lane('codex'), lane('grok')],
        limits: async () => null,
        limitEvidence: async () => evidenceMap,
        roles: async () => [],
      },
      listing: { list: async () => [{ id: 'gpt-5', provenance: 'reported' }] },
      matrix: neutralMatrix(),
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 1_700_000_060_000,
      listingBudgetMs: 100,
    });
    const [codex, grok] = gathered.lanes;
    expect(codex.limitWindow).toEqual(window);
    // The strict result-schema evidence keeps its four fields; the window is separate.
    expect(codex.limitEvidence).toEqual({
      state: 'near-limit', lookup: 'ok', status: 'available', readAt: 1_700_000_000_000,
    });
    expect(grok.limitWindow).toBeUndefined();
    expect('limitWindow' in grok).toBe(false);
  });

  it('records per-lane model listing statuses (ok, timeout, error, empty, unregistered) without global line', async () => {
    jest.useFakeTimers();
    const rows = [
      lane('codex'),
      lane('grok'),
      lane('opencode'),
      lane('ptah-cli', { ptahCliId: 'kimi-cli', ptahCliName: 'Kimi Code' }),
    ];
    const listing: LaneModelListing = {
      list: async (row, signal) => {
        if (row.cli === 'codex') {
          return [
            { id: 'codex-default', provenance: 'configured' },
            { id: 'codex-fast', provenance: 'reported' },
          ];
        }
        if (row.cli === 'grok') {
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(new Error('listing aborted'));
            });
          });
        }
        if (row.cli === 'opencode') {
          throw new Error('provider failed');
        }
        return [];
      },
    };
    const promise = gatherRouteCall({
      source: {
        rows: async () => rows,
        limits: async () => new Map(),
        roles: async () => [],
      },
      listing,
      matrix: neutralMatrix(),
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 1000,
      listingBudgetMs: 40,
    });

    await jest.advanceTimersByTimeAsync(40);
    const gathered = await promise;

    expect(gathered.models.get('codex')).toMatchObject({
      status: 'ok',
      configuredModel: { id: 'codex-default', provenance: 'configured' },
    });
    expect(gathered.models.get('grok')).toEqual({
      models: [],
      status: 'timeout',
    });
    expect(gathered.models.get('opencode')).toEqual({
      models: [],
      status: 'error',
    });
    expect(gathered.models.get('kimi-cli')).toEqual({
      models: [],
      status: 'empty',
    });
    expect(gathered.missing).not.toContain('model-lists');
    expect(gathered.detailReasons).toEqual([
      'models unknown for grok (timeout)',
      'models unknown for opencode (error)',
      'models unknown for kimi-cli (empty)',
    ]);

    const unregistered = await gatherRouteCall({
      source: {
        rows: async () => [
          lane('ptah-cli', { ptahCliId: 'ollama-code', ptahCliName: 'Ollama Code' }),
        ],
        limits: async () => new Map(),
        roles: async () => [],
      },
      listing: undefined,
      matrix: neutralMatrix(),
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 1000,
      listingBudgetMs: 40,
    });
    expect(unregistered.models.get('ollama-code')).toEqual({
      models: [],
      status: 'unregistered',
    });
    expect(unregistered.missing).not.toContain('model-lists');
    expect(unregistered.detailReasons).toEqual([
      'models unknown for ollama-code (unregistered)',
    ]);
  });

  it('bounds never-resolving ports, keeps completed siblings, and ignores late results', async () => {
    jest.useFakeTimers();
    const deadline = createRouteDeadline(Date.now() + 100, () => Date.now());

    const limitsDeferred = deferred<ReadonlyMap<string, LimitEvidence> | null>();
    const matrixDeferred = deferred<Awaited<ReturnType<RouteMatrix['load']>>>();
    const slowListing = deferred<readonly { id: string; provenance: 'reported' }[]>();
    const slowPhaseDef = deferred<string>();
    const slowTools = deferred<readonly string[] | null>();

    const source: RouteCandidateSource = {
      rows: async () => [lane('codex'), lane('grok')],
      limits: async () => new Map(),
      limitEvidence: () => limitsDeferred.promise,
      roles: async () => ['custom-role'],
      tools: (candidate) =>
        candidate.id === 'codex'
          ? Promise.resolve(['ptah_browser_navigate'])
          : slowTools.promise,
    };
    const listing: LaneModelListing = {
      list: (row) =>
        row.cli === 'codex'
          ? Promise.resolve([{ id: 'codex-1', provenance: 'reported' }])
          : slowListing.promise,
    };
    const phaseDefinitionReader: PhaseDefinitionReader = {
      read: (kind) =>
        kind === 'visual-review'
          ? slowPhaseDef.promise
          : Promise.resolve('---\nversion: 2\n---\n'),
    };

    const gatherPromise = gatherRouteCall({
      source,
      listing,
      matrix: { load: () => matrixDeferred.promise },
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 50_000,
      listingBudgetMs: 500,
      deadline,
      phases: [
        { id: 'look', kind: 'visual-review' },
        { id: 'build', kind: 'implement' },
      ],
      phaseDefinitionReader,
    });

    await jest.advanceTimersByTimeAsync(100);
    const gathered = await gatherPromise;

    // Completed siblings preserved.
    expect(gathered.lanes.map((entry) => entry.id)).toEqual(['codex', 'grok']);
    expect(gathered.roles).toEqual(['custom-role']);
    expect(gathered.models.get('codex')?.status).toBe('ok');
    expect(gathered.models.get('codex')?.models.map((m) => m.id)).toEqual([
      'codex-1',
    ]);

    // Timed-out siblings degraded cleanly with explicit reasons.
    expect(gathered.lanes.every((entry) => entry.limitState === 'unknown')).toBe(
      true,
    );
    expect(gathered.missing).toContain('limits');
    expect(gathered.detailReasons).toEqual(expect.arrayContaining(['matrix-timeout', 'outcomes-timeout']));
    expect(gathered.missing).not.toContain('matrix-file');
    expect(gathered.models.get('grok')).toEqual({
      models: [],
      status: 'timeout',
    });
    expect(gathered.detailReasons).toContain('models unknown for grok (timeout)');
    expect(gathered.detailReasons).toContain(
      'phase definition unavailable for visual-review (timeout)',
    );
    expect(gathered.resolvedPhases?.[0].requiredCapabilities).toEqual([
      'browser',
    ]);
    // Matrix degraded to neutral.
    expect(
      gathered.matrix.resolve('codex', 'lane-default', 'implement').score,
    ).toBe(NEUTRAL_SCORE);
    // Tools timed out because deadline already reached 0 -> null (capability unknown).
    expect(gathered.toolNamesByPhase?.get('look')?.get('codex')).toBeNull();
    expect(gathered.toolNamesByPhase?.get('look')?.get('grok')).toBeNull();
    expect(gathered.detailReasons).toContain(
      'tool evidence unavailable for phase look (timeout)',
    );

    // Late resolutions/rejections after deadline must not mutate snapshot or throw.
    limitsDeferred.resolve(
      new Map([
        [
          'codex',
          {
            state: 'at-limit',
            lookup: 'ok',
            status: 'available',
            readAt: 50_000,
          },
        ],
      ]),
    );
    matrixDeferred.reject(new Error('late matrix crash'));
    slowListing.reject(new Error('late listing crash'));
    slowPhaseDef.reject(new Error('late phase-def crash'));
    slowTools.resolve(['ptah_browser_navigate']);
    await Promise.resolve();
    await Promise.resolve();

    expect(gathered.lanes[0].limitState).toBe('unknown');
    expect(gathered.models.get('grok')?.status).toBe('timeout');
    expect(gathered.toolNamesByPhase?.get('look')?.get('grok')).toBeNull();
  });

  it('starts roles immediately so completed roles survive a rows timeout', async () => {
    jest.useFakeTimers();
    const deadline = createRouteDeadline(Date.now() + 50, () => Date.now());
    const hangingRows = deferred<readonly CliDetectionResult[]>();

    const gatherPromise = gatherRouteCall({
      source: {
        rows: () => hangingRows.promise,
        limits: async () => new Map(),
        roles: async () => ['specialist'],
      },
      listing: undefined,
      matrix: neutralMatrix(),
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 1000,
      listingBudgetMs: 100,
      deadline,
    });

    await jest.advanceTimersByTimeAsync(50);
    const gathered = await gatherPromise;

    expect(gathered.lanes).toEqual([]);
    expect(gathered.roles).toEqual(['specialist']);
    expect(gathered.missing).toContain('agent-list');
    expect(gathered.missing).not.toContain('roles');
  });

  it('retains a fast browser tool proof and lane eligibility even when matrix, limits, listing, and roles hang', async () => {
    jest.useFakeTimers();
    const deadline = createRouteDeadline(Date.now() + 100, () => Date.now());
    const hangingMatrix = deferred<Awaited<ReturnType<RouteMatrix['load']>>>();
    const hangingLimits = deferred<ReadonlyMap<string, LimitEvidence> | null>();
    const hangingListing = deferred<readonly { id: string; provenance: 'reported' }[]>();
    const hangingRoles = deferred<readonly string[]>();

    const tools = jest.fn(async (candidate: { readonly id: string }) =>
      candidate.id === 'codex'
        ? ['ptah_browser_navigate']
        : ['ptah_browser_screenshot'],
    );

    const gatherPromise = gatherRouteCall({
      source: {
        rows: async () => [lane('codex')],
        limits: async () => new Map(),
        limitEvidence: () => hangingLimits.promise,
        roles: () => hangingRoles.promise,
        tools,
      },
      listing: { list: () => hangingListing.promise },
      matrix: { load: () => hangingMatrix.promise },
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 50_000,
      listingBudgetMs: 500,
      deadline,
      phases: [
        {
          id: 'look',
          kind: 'visual-review',
          requiredCapabilities: ['browser'],
        },
      ],
    });

    await jest.advanceTimersByTimeAsync(100);
    const gathered = await gatherPromise;

    expect(tools).toHaveBeenCalled();
    expect(gathered.toolNamesByPhase?.get('look')?.get('codex')).toEqual([
      'ptah_browser_navigate',
    ]);
    expect(
      gathered.toolNamesByPhase?.get('look')?.get('subagent:visual-review'),
    ).toEqual(['ptah_browser_screenshot']);
    expect(gathered.detailReasons).not.toContain(
      'tool evidence unavailable for phase look (timeout)',
    );
    expect(gathered.lanes[0]).toMatchObject({
      id: 'codex',
      limitState: 'unknown',
    });

    const phase = gathered.resolvedPhases?.[0];
    if (phase === undefined) {
      throw new Error('expected resolved phase');
    }
    const constrained = constrainPhase({
      phase,
      candidates: candidatesForPhase(phase, gathered),
      toolNames: gathered.toolNamesByPhase?.get('look'),
    });
    expect(constrained.status).toBe('eligible');
    if (constrained.status === 'eligible') {
      expect(constrained.eligible.map((candidate) => candidate.id)).toContain(
        'codex',
      );
      expect(
        constrained.excluded.some(
          (entry) =>
            entry.candidate === 'codex' && entry.rule === 'capability-unknown',
        ),
      ).toBe(false);
    }
  });

  it('retains a ready browser tool proof and lane eligibility when matrix.load synchronously advances the injected clock past the deadline', async () => {
    let now = 1_000;
    const deadline = createRouteDeadline(now + 10, () => now);
    const callOrder: string[] = [];
    const baseMatrix = neutralMatrix();

    const tools = jest.fn(() => {
      callOrder.push('tools');
      return Promise.resolve(['ptah_browser_navigate']);
    });
    const matrix: RouteMatrix = {
      load: jest.fn((input) => {
        callOrder.push('matrix.load');
        now += 20;
        return baseMatrix.load(input);
      }),
    };

    const gathered = await gatherRouteCall({
      source: {
        rows: () => Promise.resolve([lane('codex')]),
        limits: async () => new Map(),
        roles: async () => [],
        tools,
      },
      listing: undefined,
      matrix,
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 50_000,
      listingBudgetMs: 500,
      deadline,
      phases: [
        {
          id: 'look',
          kind: 'visual-review',
          requiredCapabilities: ['browser'],
        },
      ],
    });

    expect(tools).toHaveBeenCalled();
    expect(callOrder.indexOf('tools')).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf('matrix.load')).toBeGreaterThan(
      callOrder.indexOf('tools'),
    );
    expect(gathered.toolNamesByPhase?.get('look')?.get('codex')).toEqual([
      'ptah_browser_navigate',
    ]);
    expect(gathered.detailReasons).not.toContain(
      'tool evidence unavailable for phase look (timeout)',
    );
    expect(gathered.detailReasons).toEqual(expect.arrayContaining(['matrix-timeout', 'outcomes-timeout']));
    expect(gathered.missing).not.toContain('matrix-file');

    const phase = gathered.resolvedPhases?.[0];
    if (phase === undefined) {
      throw new Error('expected resolved phase');
    }
    const constrained = constrainPhase({
      phase,
      candidates: candidatesForPhase(phase, gathered),
      toolNames: gathered.toolNamesByPhase?.get('look'),
    });
    expect(constrained.status).toBe('eligible');
    if (constrained.status === 'eligible') {
      expect(constrained.eligible.map((candidate) => candidate.id)).toContain(
        'codex',
      );
      expect(
        constrained.excluded.some(
          (entry) =>
            entry.candidate === 'codex' && entry.rule === 'capability-unknown',
        ),
      ).toBe(false);
    }
  });

  it('starts child-session, built-in, and custom-role tool proofs independently of hanging rows and sibling phase definitions', async () => {
    jest.useFakeTimers();
    const deadline = createRouteDeadline(Date.now() + 80, () => Date.now());
    const hangingRows = deferred<readonly CliDetectionResult[]>();
    const hangingPhaseDef = deferred<string>();
    const validDesignDef = `---\nversion: 2\nkind: design\ninput: [brief]\ndeliverable: [spec]\nverdict: [ok]\nacceptanceStep: [review]\nrequiredCapabilities: [design]\nmachineCapabilities: [browser]\ntoolProfile:\n  disallowedTools: []\n  permission: prompt\n---\n## Method\nM.\n## Output contract\nO.\n## Return value\nR.\n## Refusals\nX.\n## Escalation protocol\nE.\n`;

    const gatherPromise = gatherRouteCall({
      source: {
        rows: () => hangingRows.promise,
        limits: async () => new Map(),
        roles: async () => ['design-specialist'],
        childSessionEligible: () => true,
        tools: async (candidate) =>
          candidate.id === 'child-session' ||
          candidate.id === 'subagent:design-specialist'
            ? ['ptah_browser_navigate']
            : [],
      },
      listing: undefined,
      matrix: neutralMatrix(),
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 1000,
      listingBudgetMs: 100,
      deadline,
      phases: [
        { id: 'draw', kind: 'design', role: 'design-specialist' },
        { id: 'look', kind: 'visual-review' },
      ],
      phaseDefinitionReader: {
        read: (kind) =>
          kind === 'design'
            ? Promise.resolve(validDesignDef)
            : hangingPhaseDef.promise,
      },
    });

    await jest.advanceTimersByTimeAsync(80);
    const gathered = await gatherPromise;

    expect(gathered.toolNamesByPhase?.get('draw')?.get('child-session')).toEqual([
      'ptah_browser_navigate',
    ]);
    expect(
      gathered.toolNamesByPhase?.get('draw')?.get('subagent:design-specialist'),
    ).toEqual(['ptah_browser_navigate']);
    expect(gathered.detailReasons).toContain(
      'phase definition unavailable for visual-review (timeout)',
    );
    expect(gathered.detailReasons).toContain(
      'tool evidence unavailable for phase look (timeout)',
    );
    expect(gathered.detailReasons).not.toContain(
      'tool evidence unavailable for phase draw (timeout)',
    );
  });

  it('emits one bounded sanitized reason per affected kind when phase definitions reject or are malformed', async () => {
    const logger = testLogger();
    const reader: PhaseDefinitionReader = {
      read: async (kind) => {
        if (kind === 'visual-review') {
          throw new Error('disk failure; secret=/tmp/key\nline2');
        }
        if (kind === 'design') {
          return '---\nversion: 2\nkind: design\n---\nmalformed body';
        }
        return '---\nversion: 2\n---\n';
      },
    };

    const gathered = await gatherRouteCall({
      source: {
        rows: async () => [lane('codex')],
        limits: async () => new Map(),
        roles: async () => [],
        tools: async () => ['ptah_browser_navigate'],
      },
      listing: undefined,
      matrix: neutralMatrix(),
      rotation: okRotation(),
      logger,
      nowMs: 1000,
      listingBudgetMs: 100,
      phases: [
        { id: 'look-1', kind: 'visual-review' },
        { id: 'look-2', kind: 'visual-review' },
        { id: 'draw', kind: 'design' },
      ],
      phaseDefinitionReader: reader,
    });

    // Safe legacy fallbacks preserved.
    expect(gathered.resolvedPhases?.map((p) => p.requiredCapabilities)).toEqual([
      ['browser'],
      ['browser'],
      ['browser'],
    ]);

    // Exactly one reason per affected kind, sanitized and without leaked error text.
    const visualReasons = gathered.detailReasons.filter((reason) =>
      reason.includes('visual-review'),
    );
    const designReasons = gathered.detailReasons.filter((reason) =>
      reason.includes('design'),
    );
    expect(visualReasons).toEqual([
      'phase definition unavailable for visual-review (error)',
    ]);
    expect(designReasons).toEqual([
      'phase definition unavailable for design (invalid)',
    ]);
    for (const reason of [...visualReasons, ...designReasons]) {
      expect(reason.length).toBeLessThanOrEqual(160);
      expect(reason).not.toMatch(/[;\r\n]/);
    }
  });

  it('emits bounded sanitized reasons when tool port returns null or rejects while keeping empty lists distinct', async () => {
    const longDirtyPhaseId = `look;\n\r\t\x1b[31m_${'x'.repeat(180)}`;
    const gathered = await gatherRouteCall({
      source: {
        rows: async () => [lane('codex'), lane('grok')],
        limits: async () => new Map(),
        roles: async () => [],
        tools: async (candidate, phase) => {
          if (phase.kind === 'design') {
            // Known empty tool list for every candidate -> NOT unavailable evidence.
            return [];
          }
          if (candidate.id === 'codex') {
            throw new Error('tool bridge crash');
          }
          return null;
        },
      },
      listing: undefined,
      matrix: neutralMatrix(),
      rotation: okRotation(),
      logger: testLogger(),
      nowMs: 1000,
      listingBudgetMs: 100,
      phases: [
        {
          id: 'draw-empty',
          kind: 'design',
          requiredCapabilities: ['browser'],
        },
        {
          id: longDirtyPhaseId,
          kind: 'visual-review',
          requiredCapabilities: ['browser'],
        },
      ],
    });

    // Known empty tool list stays [] (not null) and produces no unavailable reason.
    expect(gathered.toolNamesByPhase?.get('draw-empty')?.get('codex')).toEqual([]);
    expect(gathered.toolNamesByPhase?.get('draw-empty')?.get('grok')).toEqual([]);
    expect(
      gathered.detailReasons.some((reason) => reason.includes('draw-empty')),
    ).toBe(false);

    // Non-timeout rejection and null return produce null tool evidence and ONE
    // bounded, sanitized aggregate reason for the affected phase.
    expect(
      gathered.toolNamesByPhase?.get(longDirtyPhaseId)?.get('codex'),
    ).toBeNull();
    expect(
      gathered.toolNamesByPhase?.get(longDirtyPhaseId)?.get('grok'),
    ).toBeNull();
    const toolReasons = gathered.detailReasons.filter((reason) =>
      reason.startsWith('tool evidence unavailable for phase '),
    );
    expect(toolReasons).toHaveLength(1);
    expect(toolReasons[0]).toContain('(error, unavailable)');
    expect(toolReasons[0].length).toBeLessThanOrEqual(160);
    expect(toolReasons[0]).not.toMatch(/[;\r\n\t]/);
    for (let i = 0; i < toolReasons[0].length; i += 1) {
      expect(toolReasons[0].charCodeAt(i)).toBeGreaterThan(0x1f);
    }
  });
});

describe('readCandidateTools', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps completed candidate tools and degrades timed-out or failing reads to null', async () => {
    jest.useFakeTimers();
    const deadline = createRouteDeadline(Date.now() + 60, () => Date.now());
    const slow = deferred<readonly string[] | null>();
    const logger = testLogger();

    const promise = readCandidateTools(
      [{ id: 'look', kind: 'visual-review', requiredCapabilities: ['browser'] }],
      {
        lanes: [
          {
            kind: 'lane',
            id: 'codex',
            cli: 'codex',
            family: 'codex',
            installed: true,
            facts: defaultLaneFacts(), disabled: false,
            limitState: 'confirmed-room',
          },
          {
            kind: 'lane',
            id: 'grok',
            cli: 'grok',
            family: 'grok',
            installed: true,
            facts: defaultLaneFacts(), disabled: false,
            limitState: 'confirmed-room',
          },
          {
            kind: 'lane',
            id: 'opencode',
            cli: 'opencode',
            family: 'opencode',
            installed: true,
            facts: defaultLaneFacts(), disabled: false,
            limitState: 'confirmed-room',
          },
        ],
        roles: [],
      },
      {
        rows: async () => [],
        limits: async () => new Map(),
        roles: async () => [],
        tools: (candidate) => {
          if (candidate.id === 'codex') {
            return Promise.resolve(['ptah_browser_navigate']);
          }
          if (candidate.id === 'grok') {
            return Promise.reject(new Error('tools boom'));
          }
          return slow.promise;
        },
      },
      logger,
      deadline,
    );

    await jest.advanceTimersByTimeAsync(60);
    const byPhase = await promise;

    expect(byPhase.get('look')?.get('codex')).toEqual(['ptah_browser_navigate']);
    expect(byPhase.get('look')?.get('grok')).toBeNull();
    expect(byPhase.get('look')?.get('opencode')).toBeNull();
    expect(byPhase.get('look')?.get('subagent:visual-review')).toBeNull();

    slow.reject(new Error('late tool rejection'));
    await Promise.resolve();
    await Promise.resolve();
    expect(byPhase.get('look')?.get('opencode')).toBeNull();
  });

  it('distinguishes known empty tool lists from null and rejected tool reads in detailed reasons', async () => {
    const logger = testLogger();
    const laneDef = {
      kind: 'lane' as const,
      id: 'codex',
      cli: 'codex' as const,
      family: 'codex',
      installed: true,
      disabled: false,
      facts: defaultLaneFacts(),
      limitState: 'confirmed-room' as const,
    };

    const result = await readCandidateToolsDetailed(
      [
        { id: 'empty-ok', kind: 'design', requiredCapabilities: ['browser'] },
        { id: 'null-only', kind: 'visual-review', requiredCapabilities: ['browser'] },
        { id: 'err-only', kind: 'implement', requiredCapabilities: ['browser'] },
      ],
      { lanes: [laneDef], roles: [] },
      {
        rows: async () => [],
        limits: async () => new Map(),
        roles: async () => [],
        tools: async (_candidate, phase) => {
          if (phase.kind === 'design') return [];
          if (phase.kind === 'visual-review') return null;
          throw new Error('port error');
        },
      },
      logger,
    );

    expect(result.byPhase.get('empty-ok')?.get('codex')).toEqual([]);
    expect(result.byPhase.get('null-only')?.get('codex')).toBeNull();
    expect(result.byPhase.get('err-only')?.get('codex')).toBeNull();
    expect(result.timedOutPhases).toEqual([]);
    expect(result.reasons).toEqual([
      'tool evidence unavailable for phase null-only (unavailable)',
      'tool evidence unavailable for phase err-only (error)',
    ]);
  });
});

describe('gatherRouteCall recent usage-limit evidence (R21)', () => {
  const NOW = 10 * 60 * 60_000;
  const usageLimit = { verdict: 'failed' as const, failureClass: 'usage-limit' as const, endedAt: NOW - 10 * 60_000, model: 'grok-4' };
  const noUsageSource: LimitEvidence = { state: 'unknown', lookup: 'ok', status: 'no-usage-source', readAt: null };
  const base = (recentLimitInputs?: RouteCandidateSource['recentLimitInputs']) => ({
    source: {
      rows: async () => [lane('grok'), lane('codex')],
      limits: async () => null,
      limitEvidence: async ([row]: readonly CliDetectionResult[]) => new Map<string, RouteLimitEvidence>([
        [row.cli, row.cli === 'codex'
          ? { state: 'confirmed-room', lookup: 'ok', status: 'available', readAt: NOW }
          : noUsageSource],
      ]),
      roles: async () => [],
      ...(recentLimitInputs === undefined ? {} : { recentLimitInputs }),
    },
    listing: undefined, matrix: neutralMatrix(), rotation: okRotation(), logger: testLogger(),
    nowMs: NOW, listingBudgetMs: 100,
  });

  it('turns an unknown lane with a 10-minute-old usage-limit failure into near-limit with one port call (R21.1)', async () => {
    const recentLimitInputs = jest.fn(async () => new Map([
      ['grok', { outcomes: [usageLimit], stops: [] }],
      ['codex', { outcomes: [{ ...usageLimit, model: 'gpt-5' }], stops: [] }],
    ]));
    const gathered = await gatherRouteCall(base(recentLimitInputs));
    expect(recentLimitInputs).toHaveBeenCalledTimes(1);
    expect(recentLimitInputs.mock.calls[0]).toEqual([
      [lane('grok'), lane('codex')], expect.objectContaining({ windowMs: 6 * 60 * 60_000 }),
    ]);
    const grok = gathered.lanes.find((entry) => entry.id === 'grok');
    expect(grok).toMatchObject({ limitState: 'near-limit', recentLimit: {
      usageLimitFailures: 1, lastUsageLimitAt: usageLimit.endedAt, resetEstimated: true,
    } });
    // A known engine state always stands (sibling U4).
    const codex = gathered.lanes.find((entry) => entry.id === 'codex');
    expect(codex?.limitState).toBe('confirmed-room');
    expect(codex?.recentLimit).toBeUndefined();
    expect(gathered.missing).not.toContain('limits');
  });

  it('keeps today\'s state when the port is absent, rejects or returns null', async () => {
    for (const port of [undefined, async () => { throw new Error('reader down'); }, async () => null]) {
      const gathered = await gatherRouteCall(base(port));
      expect(gathered.lanes.find((entry) => entry.id === 'grok')).toMatchObject({ limitState: 'unknown' });
      expect(gathered.lanes.some((entry) => entry.recentLimit !== undefined)).toBe(false);
    }
  });

  it('keeps today\'s state when the port misses the gather deadline', async () => {
    const gathered = await gatherRouteCall({
      ...base(() => new Promise(() => undefined)),
      deadline: createRouteDeadline(Date.now() + 200, () => Date.now()),
    });
    expect(gathered.lanes.find((entry) => entry.id === 'grok')?.recentLimit).toBeUndefined();
  });
});
