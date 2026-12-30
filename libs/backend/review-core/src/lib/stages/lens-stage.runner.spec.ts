import 'reflect-metadata';
import {
  MIGRATIONS,
  SqliteConnectionService,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { Logger } from '@ptah-extension/vscode-core';
import type {
  CandidateFinding,
  ReviewLaneCatalog,
  ReviewLaneSettings,
} from '@ptah-extension/review-contracts';
import type {
  IReviewRepository,
  ReviewStageRecord,
} from '../persistence/review-repository.interface';
import {
  ReviewLaneRunner,
  type IReviewLaneFiles,
  type IReviewLaneGateway,
  type ReviewLaneUse,
} from '../lanes/review-lane.runner';
import {
  ReviewLaneAdmissionService,
  type IReviewLaneClock,
} from '../lanes/review-lane-admission.service';
import { ReviewLaneSelectionService } from '../lanes/review-lane-selection.service';
import {
  ReviewLaneSpawnError,
  UNKNOWN_LANE_RUN_USAGE,
  type ReviewLaneRunUsage,
} from '../lanes/review-lane-usage';
import { ReviewQueryRepository } from '../persistence/review-query.repository';
import { SqliteReviewRepository } from '../persistence/sqlite-review.repository';
import type { ReviewLaneCandidate } from '../lanes/review-lane-list';
import { LensStageRunner } from './lens-stage.runner';
import type { ContextStageResult } from './context-stage.runner';
import type { ReviewQueueClaim } from '../review-queue.service';

const sha = 'a'.repeat(40);
const claim: ReviewQueueClaim = {
  repo: { owner: 'Hive-Academy', name: 'PtahCode' },
  prNumber: 1,
  headSha: sha,
  attemptId: 'attempt-1',
  trigger: 'poll',
  queuedAt: '',
  lease: { owner: 'worker', expiresAt: '' },
};
const context: ContextStageResult = {
  attemptRoot: '/attempt',
  coverage: [],
  promptInput: {
    headSha: sha,
    title: '',
    body: '',
    diff: '',
    comments: '',
    fileContent: '',
    deterministicEvidence: '',
    repositoryRules: '',
  },
};
const operatorSettings = {
  repositories: [
    {
      owner: 'Hive-Academy',
      name: 'PtahCode',
      enabled: true,
      dryRun: true,
      publicationPaused: false,
    },
  ],
  maintainerLogins: ['maintainer'],
  pollMinutes: 10,
  globalPublicationPaused: false,
  laneCapPerPr: 6,
  fallbackFamilies: [],
};
const lane = (
  id: string,
  family = id,
  limitState: ReviewLaneCandidate['limitState'] = 'confirmed-room',
): ReviewLaneCandidate => ({ id, label: id, family, limitState });
const THREE = [lane('codex'), lane('claude'), lane('gemini')];

function memoryRepository() {
  const stages = new Map<string, ReviewStageRecord>();
  const checkpoints = new Map<string, unknown>();
  const laneUses = new Map<string, ReviewLaneUse>();
  const order: string[] = [];
  const repository: IReviewRepository = {
    getLastReviewedHead: jest.fn().mockResolvedValue(null),
    getOpenFailures: jest.fn().mockResolvedValue([]),
    getLastPollAt: jest.fn().mockResolvedValue(null),
    recordPoll: jest.fn(),
    saveFailure: jest.fn(),
    enqueueDiscovered: jest.fn(),
    enqueueManual: jest.fn(),
    recordDraft: jest.fn(),
    claimNext: jest.fn(),
    heartbeat: jest.fn(),
    release: jest.fn(),
    reconcileExpiredLeases: jest.fn(),
    getAttempt: jest.fn(),
    getCurrentAttemptId: jest.fn().mockResolvedValue(claim.attemptId),
    getStages: async () => [...stages.values()],
    saveStage: async (stage) => {
      stages.set(stage.stage, stage);
      order.push(`stage:${stage.stage}:${stage.state}`);
    },
    saveCheckpoint: async (_id, stage, _ordinal, data) => {
      checkpoints.set(stage, data);
    },
    getCheckpoint: async (_id, stage) => checkpoints.get(stage) ?? null,
    beginStageLaneRun: jest.fn().mockResolvedValue(undefined),
    saveStageLane: async (_id, stage, _ordinal, use) => {
      if (use) laneUses.set(stage, use);
      order.push(`lane:${stage}`);
    },
    closeRunningStage: jest.fn().mockResolvedValue(undefined),
    getStatusSync: jest.fn().mockResolvedValue(null),
    saveStatusSync: jest.fn(),
    getPendingStatusSync: jest.fn().mockResolvedValue([]),
    getMachineStatusSync: jest.fn().mockResolvedValue([]),
    syncFindingResolution: jest.fn().mockResolvedValue(false),
  };
  return { repository, stages, checkpoints, laneUses, order };
}

interface HarnessOptions {
  /** One list per `list()` call; the last repeats. */
  lists?: ReviewLaneCandidate[][];
  settings?: ReviewLaneSettings;
  listModels?: IReviewLaneGateway['listModels'];
  spawn?: IReviewLaneGateway['spawn'];
  /** Replaces the default valid lens output reader, e.g. to model a lane that wrote nothing. */
  readOutput?: IReviewLaneFiles['readOutput'];
  findings?: () => CandidateFinding[];
  now?: () => number;
  /** Replaces the in-memory fake, e.g. with a real SQLite repository. */
  repository?: IReviewRepository;
}

/** A real `ReviewLaneRunner` and `ReviewLaneAttempt` over a fake gateway, files and clock (the #1481 seam). */
function harness(options: HarnessOptions = {}) {
  const lists = options.lists ?? [THREE];
  let listCall = 0;
  const spawned: { laneId: string; model?: string }[] = [];
  const gateway: IReviewLaneGateway = {
    list: async () => ({
      lanes: lists[Math.min(listCall++, lists.length - 1)],
      maxConcurrentAgents: 4,
    }),
    listModels: options.listModels ?? (async () => ({})),
    modelBlocked: (model) => model === 'blocked-model',
    spawn: async (input) => {
      spawned.push({
        laneId: input.laneId,
        ...(input.model !== undefined ? { model: input.model } : {}),
      });
      return (
        (await options.spawn?.(input)) ?? {
          usage: UNKNOWN_LANE_RUN_USAGE(false),
        }
      );
    },
  };
  const files: IReviewLaneFiles = {
    prepare: async () => 'same',
    sourceChecksum: async () => 'same',
    clearOutput: async () => undefined,
    readOutput:
      options.readOutput ??
      (async () =>
        JSON.stringify({
          schemaVersion: 1,
          headSha: sha,
          findings: options.findings?.() ?? [],
          coverage: [],
        })),
  };
  const clock: IReviewLaneClock = {
    now: options.now ?? (() => 0),
    setTimeout,
    clearTimeout,
  };
  const logger = { error: jest.fn(), warn: jest.fn() };
  const runner = new ReviewLaneRunner(
    gateway,
    files,
    clock,
    new ReviewLaneAdmissionService(clock),
    logger,
    {
      resolve: async () => ({ repoRoot: '/repo', attemptsRoot: '/attempts' }),
      settings: async () => operatorSettings,
      baseConfig: async () => null,
    },
  );
  const settings = options.settings ?? { pool: [], pins: {} };
  const store = { get: jest.fn(async () => settings), update: jest.fn() };
  const selection = new ReviewLaneSelectionService(
    gateway,
    store,
    clock,
    logger,
  );
  const attempt = selection.beginAttempt();
  const memory = memoryRepository();
  const lenses = new LensStageRunner(
    runner,
    options.repository ?? memory.repository,
  );
  return {
    ...memory,
    runner,
    files,
    gateway,
    spawned,
    attempt,
    selection,
    store,
    logger,
    run: (
      target: ReviewQueueClaim = claim,
      signal?: AbortSignal,
      deadline = 10_000_000,
    ) => lenses.run(target, context, deadline, attempt, signal),
  };
}

const families = (
  results: Awaited<ReturnType<ReturnType<typeof harness>['run']>>,
): (string | null)[] =>
  results.map(({ result }) => result.lane?.family ?? null);

describe('LensStageRunner checkpoints', () => {
  it('runs only lenses without a completed checkpoint after restart', async () => {
    const { repository, stages, checkpoints } = memoryRepository();
    const prior = 'lens:correctness-lifecycle';
    stages.set(prior, {
      attemptId: claim.attemptId,
      stage: prior,
      ordinal: 0,
      state: 'completed',
      startedAt: '',
      endedAt: '',
      outcome: 'completed',
      errorSummary: null,
      artifactHash: null,
      artifactPath: null,
    });
    checkpoints.set(prior, { status: 'partial', reason: 'no-confirmed-room' });
    const lanes = Object.create(ReviewLaneRunner.prototype) as ReviewLaneRunner;
    const run = jest
      .spyOn(lanes, 'run')
      .mockResolvedValue({ status: 'partial', reason: 'deadline' });
    run.mockResolvedValueOnce({
      status: 'completed',
      family: 'codex',
      limitCheck: 'unavailable',
      output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
    });
    const attempt = harness().attempt;
    const results = await new LensStageRunner(lanes, repository).run(
      claim,
      context,
      Date.now() + 10_000,
      attempt,
    );
    expect(results).toHaveLength(4);
    expect(results[0].result).toEqual({
      status: 'partial',
      reason: 'no-confirmed-room',
    });
    expect(run).toHaveBeenCalledTimes(3);
    expect(run.mock.calls[0][0].attempt).toBe(attempt);
    expect(stages.get('lens:security-privacy')?.state).toBe('interrupted');
    expect(checkpoints.get('lens:security-privacy')).toEqual({
      status: 'partial',
      reason: 'deadline',
    });
    expect(stages.get('lens:security-privacy')?.errorSummary).toBe('deadline');
    expect(stages.get('lens:contracts-callers')?.errorSummary).toBe(
      'Ran without a limit check',
    );
  });
});

describe('LensStageRunner lane diversity through the real lane runner (#1481)', () => {
  it('completes triage, four balanced lenses and verification despite a broken profile', async () => {
    const broken = 'ptah-cli:pc-broken';
    const lanes = [
      lane('full', 'full', 'at-limit'),
      lane('codex'),
      lane('antigravity', 'antigravity', 'unknown'),
      lane(broken, 'ollama'),
    ];
    const h = harness({
      lists: [lanes],
      settings: {
        pool: lanes.map(({ id }) => ({ lane: id, model: null })),
        pins: { verifier: { lane: broken, model: null } },
      },
      spawn: async ({ laneId }) => {
        if (laneId === broken)
          throw new ReviewLaneSpawnError(
            new Error('ptah-cli CLI is not installed.'),
            false,
            null,
          );
        return { usage: UNKNOWN_LANE_RUN_USAGE(false) };
      },
    });
    const request = {
      repo: claim.repo,
      prKey: 'Hive-Academy/PtahCode#1',
      attemptId: claim.attemptId,
      attemptRoot: context.attemptRoot,
      headSha: sha,
      prompt: 'review',
      runDeadlineMs: 10_000_000,
      attempt: h.attempt,
    };
    expect((await h.runner.run({ ...request, kind: 'triage' })).status).toBe(
      'completed',
    );
    const results = await h.run();
    expect(results.map(({ result }) => result.status)).toEqual(
      Array(4).fill('completed'),
    );
    expect(families(results)).toEqual([
      'codex',
      'antigravity',
      'codex',
      'antigravity',
    ]);
    expect(results[1].result.limitCheck).toBe('unavailable');
    jest.spyOn(h.files, 'readOutput').mockResolvedValue(
      JSON.stringify([
        {
          schemaVersion: 1,
          candidateId: 'candidate',
          headSha: sha,
          verdict: 'inconclusive',
          checkedEvidence: [{ path: 'a.ts', line: 1, observation: 'checked' }],
          reason: 'no disproof',
          confidence: 0.5,
          verifierFamily: 'codex',
        },
      ]),
    );
    expect(
      (
        await h.runner.run({
          ...request,
          kind: 'verifier',
          verifierBatch: true,
        })
      ).status,
    ).toBe('completed');
    expect(h.spawned.map(({ laneId }) => laneId)).toEqual([
      'codex',
      'codex',
      'antigravity',
      broken,
      'codex',
      'antigravity',
      'codex',
    ]);
    const fresh = await h.selection.beginAttempt().choose({ kind: 'verifier' });
    expect(fresh.choice?.lane.id).toBe(broken);
  });

  it('keeps manager-wide capacity refusals out of lens failover', async () => {
    const h = harness({
      spawn: async () => {
        throw new ReviewLaneSpawnError(
          new Error(
            'Maximum concurrent agent limit reached (4). Stop a running agent.',
          ),
          false,
          null,
        );
      },
    });
    const results = await h.run();
    expect(results.map(({ result }) => result)).toEqual(
      Array(4).fill(expect.objectContaining({ reason: 'review-capacity' })),
    );
    expect(h.spawned).toHaveLength(4);
  });

  it('balances lanes within a shared family', async () => {
    const h = harness({
      lists: [[lane('first', 'codex'), lane('second', 'codex')]],
    });
    await h.run();
    expect(h.spawned.map(({ laneId }) => laneId)).toEqual([
      'first',
      'second',
      'first',
      'second',
    ]);
  });

  it('spreads lenses over the listed families with empty settings and sends no model (Req 2.1, 2.2)', async () => {
    const h = harness();
    const results = await h.run();
    expect(h.spawned.map(({ laneId }) => laneId)).toEqual([
      'codex',
      'claude',
      'gemini',
      'codex',
    ]);
    expect(new Set(families(results)).size).toBeGreaterThan(1);
    expect(h.spawned.every((call) => !('model' in call))).toBe(true);
    expect(h.store.get).toHaveBeenCalledTimes(1);
  });

  it('uses the pool families in pool order, sends pool models, and never a lane outside the pool (Req 2.3, 2.5, 2.6)', async () => {
    const h = harness({
      lists: [[...THREE, lane('copilot')]],
      settings: {
        pins: {},
        pool: [
          { lane: 'gemini', model: 'gemini-model' },
          { lane: 'codex', model: null },
          { lane: 'claude', model: 'claude-model' },
        ],
      },
    });
    await h.run();
    expect(h.spawned).toEqual([
      { laneId: 'gemini', model: 'gemini-model' },
      { laneId: 'codex' },
      { laneId: 'claude', model: 'claude-model' },
      { laneId: 'gemini', model: 'gemini-model' },
    ]);
    expect(h.laneUses.get('lens:correctness-lifecycle')).toEqual({
      lane: 'gemini',
      model: 'gemini-model',
      family: 'gemini',
      fallback: [],
    });
  });

  it('keeps every lens on a single-family pool (Req 2.4)', async () => {
    const h = harness({
      settings: {
        pins: {},
        pool: [
          { lane: 'codex', model: null },
          { lane: 'codex', model: 'codex-mini' },
        ],
      },
    });
    const results = await h.run();
    expect(new Set(families(results))).toEqual(new Set(['codex']));
  });

  it('counts the family of a reused completed lens checkpoint (Req 2.7)', async () => {
    const h = harness();
    const prior = 'lens:correctness-lifecycle';
    h.stages.set(prior, {
      attemptId: claim.attemptId,
      stage: prior,
      ordinal: 0,
      state: 'completed',
      startedAt: '',
      endedAt: '',
      outcome: 'completed',
      errorSummary: null,
      artifactHash: null,
      artifactPath: null,
    });
    // A checkpoint written before lane pools carries no `lane`; its family still counts.
    h.checkpoints.set(prior, {
      status: 'completed',
      family: 'claude',
      output: { schemaVersion: 1, headSha: sha, findings: [], coverage: [] },
    });
    const results = await h.run();
    expect(results[0].result).toMatchObject({
      status: 'completed',
      family: 'claude',
    });
    // The legacy checkpoint names no lane. Only codex and gemini have known lane uses.
    expect(h.spawned.map(({ laneId }) => laneId)).toEqual([
      'codex',
      'gemini',
      'claude',
    ]);
  });

  it('does not choose a lane that turned at-limit between lenses (Req 2.8)', async () => {
    const h = harness({
      lists: [
        THREE,
        [lane('codex'), lane('claude', 'claude', 'at-limit'), lane('gemini')],
      ],
    });
    await h.run();
    expect(h.spawned.map(({ laneId }) => laneId)).toEqual([
      'codex',
      'gemini',
      'codex',
      'gemini',
    ]);
  });

  it('honours a lens pin and counts it for earlier and later lenses (Req 3.1, 3.2)', async () => {
    const h = harness({
      settings: {
        pool: [],
        pins: { 'security-privacy': { lane: 'claude', model: 'claude-model' } },
      },
    });
    await h.run();
    expect(h.spawned).toEqual([
      { laneId: 'codex' },
      { laneId: 'gemini' },
      { laneId: 'claude', model: 'claude-model' },
      { laneId: 'codex' },
    ]);
  });

  it('records an unavailable pin with its reason and falls back to the global order (Req 4.1, 4.3)', async () => {
    const h = harness({
      settings: {
        pool: [],
        pins: {
          'correctness-lifecycle': { lane: 'ptah-cli:pc-gone', model: null },
          'contracts-callers': { lane: 'claude', model: 'blocked-model' },
        },
      },
    });
    await h.run();
    expect(h.laneUses.get('lens:correctness-lifecycle')).toEqual({
      lane: 'codex',
      model: null,
      family: 'codex',
      fallback: [
        {
          source: 'pin',
          lane: 'ptah-cli:pc-gone',
          model: null,
          reason: 'lane-not-listed',
        },
      ],
    });
    expect(h.laneUses.get('lens:contracts-callers')).toMatchObject({
      lane: 'claude',
      fallback: [
        {
          source: 'pin',
          lane: 'claude',
          model: 'blocked-model',
          reason: 'model-blocked',
        },
      ],
    });
    expect(h.order.indexOf('lane:lens:correctness-lifecycle')).toBeLessThan(
      h.order.indexOf('stage:lens:correctness-lifecycle:completed'),
    );
  });

  it('records skipped pool entries in order and skips a model a readable catalog does not offer (Req 4.1, 4.4)', async () => {
    const catalog: ReviewLaneCatalog = {
      status: 'read',
      models: ['codex-other'],
      truncated: false,
      verifiable: true,
    };
    const h = harness({
      listModels: async () => ({ codex: catalog }),
      settings: {
        pins: {},
        pool: [
          { lane: 'missing', model: null },
          { lane: 'codex', model: 'codex-retired' },
          { lane: 'gemini', model: null },
        ],
      },
    });
    await h.run();
    expect(h.laneUses.get('lens:correctness-lifecycle')).toEqual({
      lane: 'gemini',
      model: null,
      family: 'gemini',
      fallback: [
        {
          source: 'pool',
          lane: 'missing',
          model: null,
          reason: 'lane-not-listed',
        },
        {
          source: 'pool',
          lane: 'codex',
          model: 'codex-retired',
          reason: 'model-not-offered',
        },
      ],
    });
  });

  it('passes the saved model unchecked when the catalog cannot be read (Req 4.2)', async () => {
    const h = harness({
      listModels: async () => {
        throw new Error('catalog offline');
      },
      settings: { pins: {}, pool: [{ lane: 'codex', model: 'codex-saved' }] },
    });
    await h.run();
    expect(h.spawned[0]).toEqual({ laneId: 'codex', model: 'codex-saved' });
  });

  it('ends every lens no-confirmed-room when no pool entry is available, and records why (Req 4.5)', async () => {
    const h = harness({
      settings: { pins: {}, pool: [{ lane: 'missing', model: null }] },
    });
    const results = await h.run();
    expect(
      results.map(({ result }) =>
        result.status === 'partial' ? result.reason : 'completed',
      ),
    ).toEqual(Array(4).fill('no-confirmed-room'));
    expect(h.spawned).toEqual([]);
    expect(h.stages.get('lens:host-di-config')?.state).toBe('interrupted');
    expect(h.laneUses.get('lens:host-di-config')).toEqual({
      lane: null,
      model: null,
      family: null,
      fallback: [
        {
          source: 'pool',
          lane: 'missing',
          model: null,
          reason: 'lane-not-listed',
        },
      ],
    });
  });

  it('ends the lens with the second failure and never tries a third lane', async () => {
    const h = harness({
      spawn: jest
        .fn()
        .mockRejectedValueOnce(new Error('status-failed: no-deliverable'))
        .mockRejectedValueOnce(new Error('output-missing')),
    });
    expect((await h.run())[0].result).toMatchObject({
      status: 'partial',
      reason: 'output-missing',
      lane: { lane: 'claude' },
    });
    expect(h.spawned.slice(0, 2).map(({ laneId }) => laneId)).toEqual([
      'codex',
      'claude',
    ]);
    expect(h.spawned).toHaveLength(5);
  });

  it('keeps a valid empty review and does not fail over', async () => {
    const h = harness();
    expect((await h.run())[0].result).toMatchObject({
      status: 'completed',
      output: { findings: [] },
    });
    expect(h.spawned).toHaveLength(4);
  });

  it('does not start failover when the attempt window is exhausted', async () => {
    let now = 0;
    const deadline = 480_000;
    const h = harness({
      now: () => now,
      readOutput: async () => {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
      spawn: async () => {
        now = deadline;
        throw new Error('timeout');
      },
    });
    expect((await h.run(claim, undefined, deadline))[0].result).toMatchObject({
      status: 'partial',
      reason: 'deadline',
    });
    expect(h.spawned).toHaveLength(1);
    expect(h.repository.beginStageLaneRun).not.toHaveBeenCalledWith(
      claim.attemptId,
      'lens:correctness-lifecycle',
      1,
    );
  });

  it('publishes the findings a lens had written when its window expires with no failover window left', async () => {
    let now = 0;
    let calls = 0;
    const h = harness({
      now: () => now,
      spawn: async () => {
        if (++calls === 1) {
          now = 480_000;
          throw new Error('timeout');
        }
        return { usage: UNKNOWN_LANE_RUN_USAGE(false) };
      },
    });
    const [first] = await h.run(claim, undefined, 480_000);
    expect(first.result).toMatchObject({
      status: 'partial',
      reason: 'deadline',
      deadlinePublished: true,
    });
    expect(h.stages.get('lens:correctness-lifecycle')?.state).toBe(
      'interrupted',
    );
    expect(h.stages.get('lens:correctness-lifecycle')?.outcome).toBe('partial');
    expect(h.stages.get('lens:correctness-lifecycle')?.errorSummary).toBe(
      'deadline; published the output the lane had written',
    );
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]).toEqual({ laneId: 'codex' });
  });

  it('keeps the Ran without a limit check note on a salvaged lens', async () => {
    let now = 0;
    const h = harness({
      now: () => now,
      lists: [[lane('codex', 'codex', 'unknown')]],
      spawn: async () => {
        now = 480_000;
        throw new Error('timeout');
      },
    });
    const [first] = await h.run(claim, undefined, 480_000);
    expect(first.result).toMatchObject({
      status: 'partial',
      reason: 'deadline',
      deadlinePublished: true,
      limitCheck: 'unavailable',
    });
    expect(h.stages.get('lens:correctness-lifecycle')?.errorSummary).toBe(
      'Ran without a limit check; deadline; published the output the lane had written',
    );
  });

  it('fails over after a salvaged deadline stop when a failover window remains', async () => {
    let now = 0;
    let calls = 0;
    const h = harness({
      now: () => now,
      spawn: async () => {
        if (++calls === 1) {
          now = 480_000;
          throw new Error('timeout');
        }
        return { usage: UNKNOWN_LANE_RUN_USAGE(false) };
      },
    });
    const [first] = await h.run();
    expect(first.result).toMatchObject({
      status: 'completed',
      lane: { lane: 'claude' },
    });
    expect(h.spawned.slice(0, 2).map(({ laneId }) => laneId)).toEqual([
      'codex',
      'claude',
    ]);
  });

  it('keeps salvaged output when failover produces no usable result', async () => {
    let now = 0;
    let calls = 0;
    const h = harness({
      now: () => now,
      lists: [
        [lane('codex'), lane('claude')],
        [lane('codex')],
        [lane('codex')],
      ],
      spawn: async () => {
        if (++calls === 1) {
          now = 480_000;
          throw new Error('timeout');
        }
        return { usage: UNKNOWN_LANE_RUN_USAGE(false) };
      },
    });
    const [first] = await h.run();
    expect(first.result).toMatchObject({
      status: 'partial',
      reason: 'deadline',
      deadlinePublished: true,
      lane: { lane: 'codex' },
    });
  });

  it('fails over to another lane after a deadline stop when a window remains', async () => {
    let now = 0;
    let calls = 0;
    const h = harness({
      now: () => now,
      readOutput: async () => {
        if (calls === 1)
          throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return JSON.stringify({
          schemaVersion: 1,
          headSha: sha,
          findings: [],
          coverage: [],
        });
      },
      spawn: async () => {
        if (++calls === 1) {
          now = 480_000;
          throw new Error('timeout');
        }
        return { usage: UNKNOWN_LANE_RUN_USAGE(false) };
      },
    });
    const [first] = await h.run();
    expect(first.result).toMatchObject({
      status: 'completed',
      lane: { lane: 'claude' },
    });
    expect(h.spawned.slice(0, 2).map(({ laneId }) => laneId)).toEqual([
      'codex',
      'claude',
    ]);
    expect(h.order).toContain('stage:lens:correctness-lifecycle:interrupted');
  });

  it('can fail over to a different lane in the same family', async () => {
    const h = harness({
      lists: [[lane('codex'), lane('codex-other', 'codex')]],
      spawn: jest.fn().mockRejectedValueOnce(new Error('spawn failed')),
    });
    expect((await h.run())[0].result).toMatchObject({
      status: 'completed',
      lane: { lane: 'codex-other' },
    });
  });

  it('refreshes the lane list after finding no confirmed room', async () => {
    const h = harness({ lists: [[], THREE] });
    expect((await h.run())[0].result).toMatchObject({
      status: 'completed',
      lane: { lane: 'codex' },
    });
    expect(h.repository.beginStageLaneRun).toHaveBeenCalledWith(
      claim.attemptId,
      'lens:correctness-lifecycle',
      1,
    );
  });
});

describe('observed lane cooldown across review attempts', () => {
  it.each([
    [
      'usage-limit with a reset',
      'usage-limit (resets at 2026-12-01T02:00:00.000Z)',
      120,
    ],
    ['usage-limit without a reset', 'usage-limit', 60],
    ['auth without a reset', 'auth', 60],
    ['a garbled reset', 'usage-limit (resets at tomorrow)', 60],
    ['a nonfinite reset', 'usage-limit (resets at NaN)', 60],
    ['a garbled but parseable future date', 'usage-limit (resets at 2027)', 60],
    ['a past reset', 'usage-limit (resets at 2026-11-30T23:00:00.000Z)', 60],
    [
      'a far-future reset',
      'usage-limit (resets at 2026-12-10T00:00:00.000Z)',
      8 * 24 * 60,
    ],
  ])('skips %s until the cooldown expires', async (_label, stop, minutes) => {
    const startedAt = Date.parse('2026-12-01T00:00:00.000Z');
    let now = startedAt;
    const h = harness({
      now: () => now,
      lists: [[lane('codex', 'codex', 'unknown'), lane('claude')]],
      settings: {
        pins: { 'correctness-lifecycle': { lane: 'codex', model: null } },
        pool: [],
      },
      spawn: jest
        .fn()
        .mockRejectedValueOnce(new Error(`status-failed: ${stop}`)),
    });
    await h.run(claim, undefined, now + 10_000_000);

    now = startedAt + minutes * 60_000 - 1;
    const input = { kind: 'correctness-lifecycle' } as const;
    expect(await h.selection.beginAttempt().choose(input)).toMatchObject({
      choice: { lane: { id: 'claude' } },
      fallback: [{ source: 'pin', lane: 'codex', reason: 'at-limit' }],
    });
    now++;
    expect(await h.selection.beginAttempt().choose(input)).toMatchObject({
      choice: { lane: { id: 'codex', limitState: 'unknown' } },
      fallback: [],
    });
  });
});

describe('LensStageRunner lane usage and abort (M6) on in-memory SQLite', () => {
  const FIRST = 'lens:correctness-lifecycle';
  const at = (offset: number): string =>
    new Date(Date.UTC(2026, 0, 1) + offset).toISOString();
  const usage = (
    inputTokens: number | null,
    partial = false,
  ): ReviewLaneRunUsage => ({
    inputTokens,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
    model: null,
    partial,
  });

  async function sqlite() {
    const Database = require('better-sqlite3') as new (
      path: string,
    ) => SqliteDatabase;
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (const version of [65, 66, 67, 68, 69, 74, 83, 102]) {
      const migration = MIGRATIONS.find((entry) => entry.version === version);
      if (!migration?.sql)
        throw new Error('Review migration missing: ' + version);
      db.exec(migration.sql);
    }
    const logger = Object.create(Logger.prototype) as Logger;
    logger.info = jest.fn();
    const connection = new SqliteConnectionService(':memory:', logger);
    Object.defineProperty(connection, 'db', { value: db });
    const repository = new SqliteReviewRepository(connection, logger);
    const attempt = await repository.enqueueDiscovered(
      { repo: claim.repo, prNumber: claim.prNumber, headSha: sha },
      at(0),
    );
    await repository.claimNext('owner', at(1), at(100_000));
    const target: ReviewQueueClaim = { ...claim, attemptId: attempt.attemptId };
    const row = (stage: string) =>
      db
        .prepare(
          `SELECT state, outcome, family, error_summary AS errorSummary, ended_at AS endedAt
      FROM review_stages WHERE attempt_id = ? AND stage = ? AND ordinal = 0`,
        )
        .get(target.attemptId, stage) as
        | {
            state: string;
            outcome: string | null;
            family: string | null;
            errorSummary: string | null;
            endedAt: number | null;
          }
        | undefined;
    const review = () =>
      new ReviewQueryRepository(connection).getRun(target.attemptId);
    const lensStage = async (scope: string) =>
      (await review())?.stages.find(
        (stage) => stage.name === 'lenses' && stage.scope === scope,
      );
    const running = () =>
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM review_stages WHERE state = 'running'`,
        )
        .get();
    return { db, repository, target, row, review, lensStage, running };
  }

  it('keeps the original failure when failover finds no second lane, including on resume', async () => {
    const store = await sqlite();
    try {
      const reason = 'status-failed: usage-limit';
      const h = harness({
        repository: store.repository,
        lists: [[lane('codex')]],
        spawn: jest.fn().mockRejectedValueOnce(new Error(reason)),
      });
      expect((await h.run(store.target))[0].result).toMatchObject({
        status: 'partial',
        reason,
      });
      expect(await store.lensStage('correctness-lifecycle')).toMatchObject({
        status: 'partial',
        lane: null,
        error: reason,
      });
      expect((await h.run(store.target))[0].result).toMatchObject({
        status: 'partial',
        reason,
      });
      expect(h.spawned.map(({ laneId }) => laneId)).toEqual(['codex']);
    } finally {
      store.db.close();
    }
  });

  it('records both tries and completes with the failover lane findings', async () => {
    const store = await sqlite();
    try {
      const finding: CandidateFinding = {
        schemaVersion: 1,
        lens: 'correctness-lifecycle',
        title: 'Missing handler',
        failureMode: 'A call fails',
        affectedBehavior: 'Saving fails',
        scenario: 'A caller saves',
        path: 'src/file.ts',
        line: 1,
        evidence: [{ path: 'src/file.ts', line: 1, excerpt: 'save()' }],
        affectedCaller: null,
        severity: 'Major',
        category: 'functional',
        confidence: 0.9,
        suggestedDiff: null,
        fixPrompt: 'Register the handler',
      };
      let calls = 0;
      const h = harness({
        repository: store.repository,
        spawn: async () => {
          if (++calls === 1)
            throw new ReviewLaneSpawnError(
              new Error('status-failed: usage-limit'),
              true,
              usage(2, true),
            );
          return { usage: usage(5) };
        },
        findings: () => (calls === 2 ? [finding] : []),
      });
      const results = await h.run(store.target);
      expect(results[0].result).toMatchObject({
        status: 'completed',
        lane: { lane: 'claude' },
        output: { findings: [finding] },
      });
      const review = await store.review();
      expect(
        review?.stages.filter(({ scope }) => scope === 'correctness-lifecycle'),
      ).toEqual([
        expect.objectContaining({
          name: 'lens-attempt',
          lane: 'codex',
          status: 'partial',
          error: 'status-failed: usage-limit',
          usage: expect.objectContaining({ inputTokens: 2 }),
        }),
        expect.objectContaining({
          name: 'lenses',
          lane: 'claude',
          status: 'succeeded',
          usage: expect.objectContaining({ inputTokens: 5 }),
        }),
      ]);
      expect((await h.run(store.target))[0].result).toMatchObject({
        status: 'completed',
        output: { findings: [finding] },
      });
      expect(h.spawned).toHaveLength(5);
    } finally {
      store.db.close();
    }
  });

  const salvagedFinding: CandidateFinding = {
    schemaVersion: 1,
    lens: 'correctness-lifecycle',
    title: 'Missing handler',
    failureMode: 'A call fails',
    affectedBehavior: 'Saving fails',
    scenario: 'A caller saves',
    path: 'src/file.ts',
    line: 1,
    evidence: [{ path: 'src/file.ts', line: 1, excerpt: 'save()' }],
    affectedCaller: null,
    severity: 'Major',
    category: 'functional',
    confidence: 0.9,
    suggestedDiff: null,
    fixPrompt: 'Register the handler',
  };

  it('keeps the salvaged findings when the failover finds no lane and the lens is read again', async () => {
    const store = await sqlite();
    try {
      let now = 0;
      let calls = 0;
      const h = harness({
        repository: store.repository,
        now: () => now,
        lists: [[lane('codex'), lane('claude')], [lane('codex')]],
        spawn: async () => {
          if (++calls === 1) {
            now = 480_000;
            throw new Error('timeout');
          }
          return { usage: usage(1) };
        },
        findings: () => [salvagedFinding],
      });
      const salvaged = {
        status: 'partial',
        reason: 'deadline',
        deadlinePublished: true,
        output: { findings: [salvagedFinding] },
      };
      expect((await h.run(store.target))[0].result).toMatchObject(salvaged);
      // A resumed attempt or a repeated stage call reads the saved rows again.
      expect((await h.run(store.target))[0].result).toMatchObject(salvaged);
      const lensRunner = new LensStageRunner(h.runner, store.repository);
      const recovered = await lensRunner.readCheckpointedResults(
        store.target.attemptId,
      );
      expect(recovered[0].result).toMatchObject(salvaged);
    } finally {
      store.db.close();
    }
  });

  it('keeps a first salvage with findings when the failover is salvaged with none', async () => {
    const store = await sqlite();
    try {
      let now = 0;
      let calls = 0;
      const h = harness({
        repository: store.repository,
        now: () => now,
        spawn: async () => {
          now = 480_000 * ++calls;
          throw new Error('timeout');
        },
        findings: () => (calls === 1 ? [salvagedFinding] : []),
      });
      const first = (await h.run(store.target))[0].result;
      expect(first).toMatchObject({
        status: 'partial',
        deadlinePublished: true,
        output: { findings: [salvagedFinding] },
      });
      expect(first.lane?.lane).toBe('codex');
      const again = (await h.run(store.target))[0].result;
      expect(again).toMatchObject({
        deadlinePublished: true,
        output: { findings: [salvagedFinding] },
      });
    } finally {
      store.db.close();
    }
  });

  /** A gateway spawn that aborts the caller mid-lane and still reports the usage read so far. */
  const abortingSpawn =
    (
      controller: AbortController,
      inputTokens: number,
    ): IReviewLaneGateway['spawn'] =>
    async () => {
      controller.abort();
      return { usage: usage(inputTokens) };
    };

  it('records the lane and usage of a lane that ran before the abort and leaves the row interrupted (req 7.1, 7.3, 7.6)', async () => {
    const store = await sqlite();
    try {
      const controller = new AbortController();
      const h = harness({
        repository: store.repository,
        spawn: abortingSpawn(controller, 7),
      });
      expect(await h.run(store.target, controller.signal)).toEqual([]);
      expect(h.spawned).toHaveLength(1);
      expect(store.row(FIRST)).toMatchObject({
        state: 'interrupted',
        outcome: null,
        family: 'codex',
        errorSummary: null,
      });
      expect(store.row(FIRST)?.endedAt).not.toBeNull();
      expect(
        await store.repository.getCheckpoint(store.target.attemptId, FIRST, 0),
      ).toBeNull();
      expect(await store.lensStage('correctness-lifecycle')).toMatchObject({
        status: 'interrupted',
        lane: 'codex',
        usage: { inputTokens: 7, runs: 1 },
      });
      expect(store.running()).toEqual({ n: 0 });
    } finally {
      store.db.close();
    }
  });

  it('shows the lane, usage and tokensPartial of a started lane that rejected, keeping the partial outcome (req 1.6, A5)', async () => {
    const store = await sqlite();
    try {
      let calls = 0;
      const h = harness({
        repository: store.repository,
        spawn: async () => {
          if (++calls === 1)
            throw new ReviewLaneSpawnError(
              new Error('status-failed: quota'),
              true,
              usage(10, true),
            );
          return { usage: usage(1) };
        },
      });
      const results = await h.run(store.target, undefined, 60_000);
      expect(results[0].result).toMatchObject({
        status: 'partial',
        reason: 'status-failed: quota',
        lane: { lane: 'codex' },
      });
      expect(store.row(FIRST)).toMatchObject({
        state: 'interrupted',
        outcome: 'partial',
        errorSummary: 'status-failed: quota',
      });
      expect(store.row('lens:contracts-callers')).toMatchObject({
        state: 'completed',
        outcome: 'completed',
      });
      expect(await store.lensStage('correctness-lifecycle')).toMatchObject({
        status: 'partial',
        lane: 'codex',
        usage: { inputTokens: 10, tokensPartial: true, runs: 1 },
      });
    } finally {
      store.db.close();
    }
  });

  it('fails a lens that throws before a lane is chosen, with no lane and no runs (req 7.2)', async () => {
    const store = await sqlite();
    try {
      const h = harness({ repository: store.repository });
      await expect(h.run(store.target, undefined, Number.NaN)).rejects.toThrow(
        'Invalid run deadline',
      );
      expect(h.spawned).toEqual([]);
      expect(store.row(FIRST)).toMatchObject({
        state: 'failed',
        family: null,
        errorSummary: 'Invalid run deadline',
      });
      const stage = await store.lensStage('correctness-lifecycle');
      expect(stage).toMatchObject({ status: 'failed', lane: null });
      expect(stage?.usage).toBeUndefined();
    } finally {
      store.db.close();
    }
  });

  it('closes the row interrupted and clears the pending run when the lens throws after an abort', async () => {
    const store = await sqlite();
    try {
      const controller = new AbortController();
      const h = harness({ repository: store.repository });
      jest.spyOn(h.gateway, 'list').mockImplementation(async () => {
        controller.abort();
        throw new Error('list offline');
      });
      await expect(h.run(store.target, controller.signal)).rejects.toThrow(
        'list offline',
      );
      expect(store.row(FIRST)).toMatchObject({
        state: 'interrupted',
        errorSummary: null,
      });
      expect(
        (await store.lensStage('correctness-lifecycle'))?.usage,
      ).toBeUndefined();
      expect(store.running()).toEqual({ n: 0 });
    } finally {
      store.db.close();
    }
  });

  /** The stored lane document of the first lens, with one stale pending marker an earlier crash left. */
  async function withStaleMarker(store: Awaited<ReturnType<typeof sqlite>>) {
    await store.repository.beginStageLaneRun(store.target.attemptId, FIRST, 0);
    return () =>
      store.repository.getCheckpoint(
        store.target.attemptId,
        `lane:${FIRST}`,
        0,
      );
  }

  it('leaves an older stored lane document untouched when the lens throws before begin (P2 m3)', async () => {
    const store = await sqlite();
    try {
      const laneDoc = await withStaleMarker(store);
      const before = await laneDoc();
      jest
        .spyOn(store.repository, 'beginStageLaneRun')
        .mockRejectedValueOnce(new Error('begin failed'));
      const save = jest.spyOn(store.repository, 'saveStageLane');
      const h = harness({ repository: store.repository });
      await expect(h.run(store.target)).rejects.toThrow('begin failed');
      expect(save).not.toHaveBeenCalled();
      expect(h.spawned).toEqual([]);
      expect(await laneDoc()).toEqual(before);
      expect(store.row(FIRST)).toMatchObject({
        state: 'failed',
        errorSummary: 'begin failed',
      });
    } finally {
      store.db.close();
    }
  });

  it('keeps the saved run and the older marker when the lens throws after the lane save (P2 m3)', async () => {
    const store = await sqlite();
    try {
      const laneDoc = await withStaleMarker(store);
      jest
        .spyOn(store.repository, 'saveCheckpoint')
        .mockRejectedValueOnce(new Error('checkpoint failed'));
      const h = harness({
        repository: store.repository,
        spawn: async () => ({ usage: usage(5) }),
      });
      await expect(h.run(store.target)).rejects.toThrow('checkpoint failed');
      const runs = (
        (await laneDoc()) as {
          usage: { runs: { ended: boolean; inputTokens: number | null }[] };
        }
      ).usage.runs;
      expect(runs).toEqual([
        expect.objectContaining({ ended: false }),
        expect.objectContaining({ ended: true, inputTokens: 5 }),
      ]);
      expect(store.row(FIRST)).toMatchObject({
        state: 'failed',
        family: 'codex',
        errorSummary: 'checkpoint failed',
      });
    } finally {
      store.db.close();
    }
  });

  it("keeps this run's pending marker when saving the returned lane fails, so usage reads partial", async () => {
    const store = await sqlite();
    try {
      const laneDoc = await withStaleMarker(store);
      const save = jest
        .spyOn(store.repository, 'saveStageLane')
        .mockRejectedValueOnce(new Error('lane save failed'));
      const h = harness({
        repository: store.repository,
        spawn: async () => ({ usage: usage(5) }),
      });
      await expect(h.run(store.target)).rejects.toThrow('lane save failed');
      expect(save).toHaveBeenCalledTimes(1);
      const runs = (
        (await laneDoc()) as { usage: { runs: { ended: boolean }[] } }
      ).usage.runs;
      expect(runs).toEqual([
        expect.objectContaining({ ended: false }),
        expect.objectContaining({ ended: false }),
      ]);
      expect(
        (await store.lensStage('correctness-lifecycle'))?.usage,
      ).toMatchObject({ tokensPartial: true });
      expect(store.row(FIRST)).toMatchObject({
        state: 'failed',
        errorSummary: 'lane save failed',
      });
    } finally {
      store.db.close();
    }
  });

  it('reruns an aborted lens on resume: the new lane replaces the old one and usage sums (req 7.4)', async () => {
    const store = await sqlite();
    try {
      const controller = new AbortController();
      await harness({
        repository: store.repository,
        spawn: abortingSpawn(controller, 7),
      }).run(store.target, controller.signal);
      const resumed = harness({
        repository: store.repository,
        lists: [[lane('claude'), lane('gemini')]],
        spawn: async () => ({ usage: usage(20) }),
      });
      expect(await resumed.run(store.target)).toHaveLength(4);
      expect(resumed.spawned[0].laneId).toBe('claude');
      expect(store.row(FIRST)).toMatchObject({
        state: 'completed',
        outcome: 'completed',
        family: 'claude',
      });
      expect(await store.lensStage('correctness-lifecycle')).toMatchObject({
        status: 'succeeded',
        lane: 'claude',
        usage: { inputTokens: 27, runs: 2 },
      });
    } finally {
      store.db.close();
    }
  });

  it('overwrites a stale family with null when the rerun finds no lane (req 7.5)', async () => {
    const store = await sqlite();
    try {
      const controller = new AbortController();
      await harness({
        repository: store.repository,
        spawn: abortingSpawn(controller, 7),
      }).run(store.target, controller.signal);
      expect(store.row(FIRST)?.family).toBe('codex');
      await harness({
        repository: store.repository,
        settings: { pins: {}, pool: [{ lane: 'missing', model: null }] },
      }).run(store.target, undefined, 60_000);
      expect(store.row(FIRST)).toMatchObject({
        state: 'interrupted',
        outcome: 'partial',
        family: null,
        errorSummary: 'no-confirmed-room',
      });
      expect(await store.lensStage('correctness-lifecycle')).toMatchObject({
        lane: null,
        family: null,
        usage: { inputTokens: 7, runs: 1 },
      });
    } finally {
      store.db.close();
    }
  });
});
