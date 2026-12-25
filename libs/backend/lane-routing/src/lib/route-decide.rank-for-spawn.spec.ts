import { createMockSecretStorage, createMockStateStorage, createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import { decideTrace } from './brief/trace-gate.test-support';
import type { CliDetectionResult, LaneOutcomeSummary, RouteCalibration } from '@ptah-extension/shared';
import { passThroughGuard } from './decision-model/__fixtures__/pass-through-guard';
import { DecisionCaller } from './decision-model/decision-caller';
import { DecisionModelConfig } from './decision-model/decision-model.config';
import { deriveChoiceEvidence } from './matrix/choice-evidence';
import { FAMILY_PROFILE_MODEL } from './matrix/matrix.types';
import { EMPTY_OUTCOME_FIGURES } from './matrix/outcome-figures';
import { emptyRotationState, RotationStore } from './ranking/rotation.store';
import type { RouteCandidateSource } from './route-candidate-source.port';
import { antigravityLimits, ANTIGRAVITY_MODELS } from './pipeline/model-pool.test-support';
import * as phasePlanning from './pipeline/phase-plan';
import { rankingMatrixFixture } from './pipeline/ready-ranking-evidence.test-support';
import { GATHER_BUDGET_MS } from './routing-constants';
import { RouteDecideService, type RouteDecideDependencies } from './route-decide.service';
import { gatePinAttestationKey, RouteRecordRegistry } from './route/route-record.registry';
import { HostRoutingSetting } from './scope/host-routing-setting';
import { PreflightReuseCache } from './scope/preflight-reuse-cache';

const calibration: RouteCalibration = {
  taskType: null, depth: null, proposalTaskType: null, proposalDepth: null, proposalConfidence: null,
};

function fixture(atLimit: string[] = [], disabled?: string, dependencies?: Partial<RouteDecideDependencies>) {
  const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const workspace = createMockWorkspaceProvider();
  const config = new DecisionModelConfig(workspace, createMockSecretStorage(), createMockStateStorage(), logger);
  const reuse = new PreflightReuseCache(new HostRoutingSetting(workspace, config));
  const save = jest.fn(async () => ({ persisted: true }));
  const systemOne = jest.fn(() => { throw new Error('unexpected decision model'); });
  const service = new RouteDecideService({
    guard: passThroughGuard(),
    config, logger, reuse, seams: { systemOne },
    rotation: { load: () => ({ state: emptyRotationState(), reason: null }), save },
    matrix: { load: async () => ({
      outcomeFigures: EMPTY_OUTCOME_FIGURES, reasons: [],
      resolve: (family, model, taskKind) => ({
        family, model, profileModel: FAMILY_PROFILE_MODEL, taskKind, cell: { kind: 'unknown' }, score: 50, noProfile: true,
      }),
    }) },
    ...dependencies,
  });
  const rows: CliDetectionResult[] = ['a', 'b', 'c', 'd'].map((id, index) => ({
    cli: 'ptah-cli', installed: true, disabled: id === disabled, messagingMode: 'none', ptahCliId: id, preferredRank: index + 1,
  }));
  const source: RouteCandidateSource = {
    rows: async () => rows, roles: async () => ['backend-developer'], childSessionEligible: () => true,
    limits: async () => new Map(atLimit.map((id) => [id, 'at-limit'])),
  };
  return { service, source, systemOne, save, reuse, config };
}

describe('rankForSpawn', () => {
  function challengeFixture() {
    const rotation = new RotationStore(createMockStateStorage(), {
      info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn(),
    });
    const { service, source } = fixture([], undefined, {
      performanceRouting: { isEnabled: () => true },
      rotation,
      listing: { list: async () => [{ id: 'listed', provenance: 'reported' }] },
      matrix: { load: async () => ({
        reasons: [], evidence: deriveChoiceEvidence([], 0, []), outcomeFigures: EMPTY_OUTCOME_FIGURES,
        resolve: (family, model, taskKind) => {
          const score = family === 'codex' ? 80 : 50;
          return { family, model, taskKind, score, profileModel: model, noProfile: false,
            cell: { kind: 'value', score, source: 'seed', asOf: '2026-10-04', stale: false } };
        },
      }) },
    });
    source.rows = async () => [systemRow('codex'), systemRow('grok')];
    source.limits = async () => new Map([['codex', 'confirmed-room'], ['grok', 'confirmed-room']]);
    return { service, source, rotation };
  }

  it.each(['docs', 'tests'] as const)('counts only committed automatic %s spawns and challenges every tenth', async phaseKind => {
    const { service, source, rotation } = challengeFixture();
    const input = { task: 'work', phaseKind };
    await service.rankForSpawn({ ...input, pin: 'grok' }, source);
    await service.rankForSpawn(input, { ...source, rows: async () => [] });
    expect(rotation.loadChallengeClock()?.sinceLastChallenge).toEqual({});
    const forced: number[] = [];
    for (let turn = 1; turn <= 21; turn++) {
      const result = await service.rankForSpawn(input, source);
      if (result.kind !== 'chosen') throw new Error('expected automatic spawn');
      service.spawnFacts(result.facts.routeId, 'spawn');
      if (result.facts.laneId === 'grok') forced.push(turn);
      expect(rotation.loadChallengeClock()?.sinceLastChallenge[phaseKind]).toBe(turn % 10);
    }
    expect(forced).toEqual([10, 20]);
  });

  it('does not prime a mechanical gate with unclassified spawn decisions', async () => {
    const { service, source, rotation } = challengeFixture();
    for (let turn = 0; turn < 12; turn++) {
      expect((await service.rankForSpawn({ task: 'work' }, source)).kind).toBe('chosen');
    }
    expect(rotation.loadChallengeClock()?.sinceLastChallenge).toEqual({});
    const gate = await service.decideHostGate({
      stage: 'gate-0.1', request: 'work', taskType: 'FEATURE', depth: 'Partial',
      phases: [{ id: 'p', kind: 'implement', shape: 'mechanical' }],
    }, source, { modelBudget: 0 });
    gate.publish(gate.routeId);
    expect(gate.result.roster[0]).toMatchObject({ executor: { id: 'codex' } });
    expect(rotation.loadChallengeClock()?.sinceLastChallenge.implement).toBe(1);
  });
  function modelFixture(models: readonly string[] = ANTIGRAVITY_MODELS.map(({ id }) => id)) {
    return fixture([], undefined, {
      listing: { list: async () => models.map((id) => ({ id, provenance: 'reported' as const })) },
      matrix: { load: async () => ({
        outcomeFigures: EMPTY_OUTCOME_FIGURES, reasons: [],
        resolve: (family, model, taskKind) => {
          const score = model === 'claude-sonnet-4-6' ? 93 : model === 'gemini-3-pro' ? 72 : 60;
          return {
            family, model, taskKind, score, profileModel: model, noProfile: false,
            cell: { kind: 'value', score, source: 'seed', asOf: '2026-10-04', stale: false },
          };
        },
      }) },
    });
  }

  const systemRow = (cli: CliDetectionResult['cli']): CliDetectionResult => ({
    cli, installed: true, messagingMode: 'none',
  });

  it('promotes concrete Codex with reported provenance and no policy-only routed effort', async () => {
    const { service, source } = modelFixture(['gpt-5.4']);
    const store = jest.spyOn(RouteRecordRegistry.prototype, 'store');
    const result = await service.rankForSpawn({ task: 'Implement routing' }, {
      ...source, rows: async () => [systemRow('codex')],
    });
    expect(result).toMatchObject({ kind: 'chosen', facts: { model: 'gpt-5.4', effort: 'medium' } });
    if (result.kind !== 'chosen') throw new Error('expected a spawn lane');
    expect(result.facts).not.toHaveProperty('routedEffort');
    expect(store.mock.calls[0][1][0]).toMatchObject({ provenance: 'reported' });
  });

  it.each([
    [[], 'model list empty'],
    [['gpt-5.4'], 'no concrete model profile'],
  ] as const)('explains a lane-default fallback for listing %j', async (models, reason) => {
    const { service, source } = fixture([], undefined, {
      listing: { list: async () => models.map((id) => ({ id, provenance: 'reported' as const })) },
      matrix: { load: async () => ({
        reasons: [], outcomeFigures: EMPTY_OUTCOME_FIGURES,
        resolve: (family, model, taskKind) => ({
          family, model, taskKind, profileModel: FAMILY_PROFILE_MODEL, score: 64, noProfile: false,
          cell: { kind: 'value', score: 64, source: 'seed', asOf: '2026-10-04', stale: false },
        }),
      }) },
    });
    const store = jest.spyOn(RouteRecordRegistry.prototype, 'store');
    expect(await service.rankForSpawn({ task: 'Implement routing' }, {
      ...source, rows: async () => [systemRow('codex')],
    })).toMatchObject({ kind: 'chosen', facts: { model: 'lane-default' } });
    expect(store.mock.calls[0][1][0]).toMatchObject({ reason: expect.stringContaining(reason) });
  });

  it('binds the rejected configured model only when review has no eligible alternative', async () => {
    const low = 'gemini-4-hydrogen-low';
    const { service, source } = fixture([], undefined, {
      performanceRouting: { isEnabled: () => true },
      listing: {
        configuredModel: () => low,
        list: async () => [{
          id: low, provenance: 'reported',
          efforts: { provenance: 'ptah-fallback', supported: [], default: null },
        }],
      },
      matrix: { load: async () => ({
        reasons: [], evidence: deriveChoiceEvidence([], 0, []), outcomeFigures: EMPTY_OUTCOME_FIGURES,
        resolve: (family, model, taskKind) => ({
          family, model, taskKind, profileModel: model, score: 76, noProfile: false,
          cell: { kind: 'value', score: 76, source: 'seed', asOf: '2026-10-04', stale: false },
        }),
      }) },
    });
    const candidates = { ...source, rows: async () => [systemRow('antigravity')], childSessionEligible: () => false };
    const review = { task: 'Review routing', phaseKind: 'review' } as const;
    expect(await service.rankForSpawn(review, candidates)).toMatchObject({
      kind: 'chosen', facts: { model: 'lane-default', effort: 'high', belowFloorModel: low },
    });
    // R14.5 applies even when a lane pin does not specify a model.
    const laneOnly = await service.rankForSpawn({ ...review, pin: 'antigravity' }, candidates);
    expect(laneOnly).toMatchObject({ facts: { source: 'pin', model: low } });
    expect(laneOnly).not.toHaveProperty('facts.belowFloorModel');

    const pinned = await service.rankForSpawn({ ...review, pin: 'antigravity', requestModel: low }, candidates);
    expect(pinned).toMatchObject({ facts: { model: low } });
    expect(pinned).not.toHaveProperty('facts.belowFloorModel');
  });

  it.each([false, true])('routes native model-wide seed effort with performance routing %s', async (enabled) => {
    const { service, source } = fixture([], undefined, {
      performanceRouting: { isEnabled: () => enabled },
      listing: { list: async () => [{
        id: 'gpt-6-astra', provenance: 'reported',
        efforts: { provenance: 'native', supported: ['low', 'medium', 'high', 'max'], default: null },
      }] },
      matrix: { load: async () => ({
        reasons: [], outcomeFigures: EMPTY_OUTCOME_FIGURES,
        ...(enabled ? { evidence: deriveChoiceEvidence([], 0, []) } : {}),
        resolve: (family, model, taskKind) => ({
          family, model, taskKind, profileModel: model, score: 76, noProfile: false,
          cell: { kind: 'value', score: 76, source: 'seed', asOf: '2026-10-04', stale: false },
        }),
      }) },
    });
    const candidates = { ...source, rows: async () => [systemRow('codex')], childSessionEligible: () => false };
    const review = { task: 'Review routing', phaseKind: 'review' } as const;
    for (const requestModel of [undefined, 'gpt-6-astra']) {
      expect(await service.rankForSpawn({ ...review, pin: 'codex', requestModel }, candidates))
        .toMatchObject({ kind: 'chosen', facts: { model: 'gpt-6-astra', effort: 'high', routedEffort: 'high' } });
    }
    expect(await service.rankForSpawn({ ...review, pin: 'claude' }, {
      ...candidates,
      rows: async () => [systemRow('codex'), { ...systemRow('claude'), disabled: true }],
    })).toMatchObject({ kind: 'pin-held', alternative: { laneId: 'codex', effort: 'medium' } });
    const expected = { model: 'gpt-6-astra', effort: 'medium', routedEffort: 'medium' };
    expect(await service.rankForSpawn({ task: 'Implement routing' }, candidates))
      .toMatchObject({ kind: 'chosen', facts: expected });
    const gate = await decideTrace(service, {
      stage: 'gate-0.1', request: 'Implement routing', taskType: 'FEATURE', depth: 'Full',
      phases: [{ id: 'build', kind: 'implement', shape: 'logic' }],
    }, candidates);
    if (gate.stage !== 'gate-0.1' || !gate.routeId) throw new Error('expected a stored gate roster');
    expect(service.spawnFacts(gate.routeId, 'build')).toMatchObject(expected);
  });

  it.each([false, true])('carries the supported pair effort in gate and spawn facts with performance routing %s', async (enabled) => {
    const { service, source } = fixture([], undefined, {
      performanceRouting: { isEnabled: () => enabled },
      listing: { list: async () => [{
        id: 'gpt-5.4', provenance: 'reported',
        efforts: { provenance: 'native', supported: ['high'], default: null },
      }] },
      matrix: {
        load: async () => ({
          reasons: [], outcomeFigures: EMPTY_OUTCOME_FIGURES,
          ...(enabled ? { evidence: deriveChoiceEvidence([], 0, []) } : {}),
          resolve: (family, model, taskKind) => ({
            family, model, taskKind, profileModel: FAMILY_PROFILE_MODEL,
            cell: { kind: 'unknown' }, score: 50, noProfile: true,
          }),
          resolvePair: (family, model, taskKind, effort) => ({
            family, model, taskKind, profileModel: model,
            ...(effort === 'high' && model === 'gpt-5.4' ? {
              cell: { kind: 'value' as const, score: 76, source: 'seed' as const, asOf: '2026-10-04', stale: false },
              score: 76, noProfile: false, pairProfile: true,
            } : { cell: { kind: 'unknown' as const }, score: 50, noProfile: true }),
          }),
        }),
      },
    });
    const candidates = { ...source, rows: async () => [systemRow('codex')], childSessionEligible: () => false };
    const pinned = await service.rankForSpawn({
      task: 'Implement routing', pin: 'codex', requestModel: 'gpt-5.4',
    }, candidates);
    expect(pinned).toMatchObject({ kind: 'chosen', facts: { model: 'gpt-5.4', effort: 'medium' } });
    expect(pinned).not.toHaveProperty('facts.routedEffort');
    const expected = { model: 'gpt-5.4', effort: 'high', routedEffort: 'high' };
    expect(await service.rankForSpawn({ task: 'Implement routing' }, candidates))
      .toMatchObject({ kind: 'chosen', facts: expected });
    expect(await service.rankForSpawn({ task: 'Implement routing', pin: 'claude' }, {
      ...candidates,
      rows: async () => [systemRow('codex'), { ...systemRow('claude'), disabled: true }],
    })).toMatchObject({
      kind: 'pin-held',
      facts: { laneId: 'claude' },
      alternative: { laneId: 'codex', model: 'gpt-5.4', effort: 'high' },
    });
    const gate = await decideTrace(service, {
      stage: 'gate-0.1', request: 'Implement routing', taskType: 'FEATURE', depth: 'Full',
      phases: [{ id: 'build', kind: 'implement' }],
    }, candidates);
    if (gate.stage !== 'gate-0.1' || gate.routeId === undefined) throw new Error('expected a stored gate roster');
    expect(gate.roster[0]).toMatchObject({ status: 'chosen', model: expected.model, provenance: 'reported', effort: expected.effort });
    expect(service.spawnFacts(gate.routeId, 'build')).toMatchObject(expected);
  });

  it('ranks the free Gemini model with its own score and names both pools', async () => {
    const { service, source } = modelFixture();
    const store = jest.spyOn(RouteRecordRegistry.prototype, 'store');
    const result = await service.rankForSpawn({ task: 'Implement routing' }, {
      ...source,
      rows: async () => [systemRow('antigravity')],
      limitEvidence: async () => new Map([['antigravity', antigravityLimits(0)]]),
    });
    expect(result).toMatchObject({ kind: 'chosen', facts: { model: 'gemini-3-pro' } });
    // R15.1: the row score is the candidate total (the trace total), not the Gemini cell score 72.
    expect(store.mock.calls[0][1][0]).toMatchObject({
      score: 77,
      reason: expect.stringMatching(/Claude and GPT.*Gemini/),
      candidates: [expect.objectContaining({ candidate: 'antigravity', total: 77, parts: expect.objectContaining({ limit: 0 }) })],
    });
  });

  it('holds the full pinned Claude model and offers Gemini with its own score', async () => {
    const { service, source } = modelFixture();
    const candidates = {
      ...source,
      rows: async () => [systemRow('antigravity')],
      limitEvidence: async () => new Map([['antigravity', antigravityLimits(0)]]),
    };
    const pin = { task: 'Implement routing', pin: 'antigravity' };
    expect(await service.rankForSpawn({ ...pin, requestModel: 'claude-sonnet-4-6' }, candidates))
      .toMatchObject({
        kind: 'pin-held', reason: 'at-limit',
        facts: { laneId: 'antigravity', model: 'claude-sonnet-4-6' },
        alternative: { laneId: 'antigravity', model: 'gemini-3-pro', total: 77, effort: 'lane-default' },
      });
    expect(await service.rankForSpawn(pin, candidates))
      .toMatchObject({ kind: 'chosen', facts: { model: 'gemini-3-pro' }, alternative: null });
  });

  it.each([
    ['claude-sonnet-4-6', { kind: 'chosen', alternative: null }],
    ['gemini-3-pro', {
      kind: 'pin-held', reason: 'ranked-lower',
      alternative: { laneId: 'antigravity', model: 'gemini-3-pro', total: 77 },
    }],
  ])('compares a better model %s against the effective pinned model', async (betterModel, expected) => {
    const { service, source } = modelFixture(['gpt-5.4', betterModel]);
    expect(await service.rankForSpawn({ task: 'Implement routing', pin: 'antigravity', requestModel: 'gpt-5.4' }, {
      ...source,
      rows: async () => [systemRow('antigravity')],
      limitEvidence: async () => new Map([['antigravity', antigravityLimits(0, false, 0)]]),
    })).toMatchObject({ ...expected, facts: { model: 'gpt-5.4' } });
  });

  it.each([
    [95, ['claude-sonnet-4-6', 'gemini-3-pro']],
    [0, ['claude-sonnet-4-6', 'lane-default']],
  ])('offers no sibling with Gemini at %s%% and catalog %j', async (percent, models) => {
    const { service, source } = modelFixture(models);
    expect(await service.rankForSpawn({
      task: 'Implement routing', pin: 'antigravity', requestModel: 'claude-sonnet-4-6',
    }, {
      ...source,
      rows: async () => [systemRow('antigravity')],
      limitEvidence: async () => new Map([['antigravity', antigravityLimits(percent)]]),
    })).toMatchObject({ kind: 'pin-held', reason: 'at-limit', alternative: null });
  });

  it.each([' ', 42, 'x'.repeat(201)])('rejects an invalid effective request model %p', async (requestModel) => {
    const { service, source } = fixture();
    await expect(service.rankForSpawn({
      task: 'Implement routing', pin: 'a', requestModel: requestModel as string,
    }, source)).rejects.toThrow('invalid request model for spawn ranking');
  });

  it.each([95, 100])('excludes the full Claude pool if Gemini is %s%% used', async (percent) => {
    const { service, source } = modelFixture();
    expect(await service.rankForSpawn({ task: 'Implement routing' }, {
      ...source,
      rows: async () => [systemRow('antigravity')],
      limitEvidence: async () => new Map([['antigravity', antigravityLimits(percent)]]),
    })).toMatchObject({ kind: 'unavailable', reason: expect.stringContaining('at-limit') });
  });

  it('excludes a same-owner no-meter pool mark and scores a clean no-meter lane with the unknown limit adjustment (R16)', async () => {
    const { service, source } = modelFixture(['claude-sonnet-4-6']);
    const store = jest.spyOn(RouteRecordRegistry.prototype, 'store');
    const result = await service.rankForSpawn({ task: 'Implement routing' }, {
      ...source,
      rows: async () => [systemRow('antigravity'), systemRow('copilot')],
      limitEvidence: async (rows) => rows[0].cli === 'antigravity'
        ? new Map([['antigravity', antigravityLimits(0, true)]])
        : new Map([['copilot', { state: 'unknown', lookup: 'ok', status: 'no-usage-source', readAt: null }]]),
    });
    expect(result).toMatchObject({ kind: 'chosen', facts: { laneId: 'copilot' } });
    expect(store.mock.calls[0][1][0]).toMatchObject({
      candidates: expect.arrayContaining([
        expect.objectContaining({ candidate: 'antigravity', disposition: 'excluded', rule: 'at-limit' }),
        expect.objectContaining({ candidate: 'copilot', parts: expect.objectContaining({ limit: -5 }) }),
      ]),
    });
  });

  it.each([
    ['document-review', 'review', 'high'],
    ['implement', 'implement', 'low'],
  ] as const)('stores %s spawn facts at the policy effort floor on thin lower-effort evidence (R14.7)', async (phaseKind, taskKind, expected) => {
    const nowMs = Date.now();
    const run = (effort: 'low' | 'high', verdict: 'delivered' | 'failed', index: number): LaneOutcomeSummary => ({
      runId: `${effort}-${index}`, laneId: 'codex', family: 'codex', taskKind, model: 'gpt-5.4', effort, verdict,
      finalReview: null, failureClass: null, reviseRounds: 0, endedAt: nowMs, durationMs: null,
      inputTokens: null, outputTokens: null, costUsd: null, routingSource: 'not-routed',
    });
    // Two delivered `low` runs beat twelve failed `high` runs without a floor.
    const rows = [
      ...Array.from({ length: 2 }, (_, index) => run('low', 'delivered', index)),
      ...Array.from({ length: 12 }, (_, index) => run('high', 'failed', index)),
    ];
    const { service, source } = fixture([], undefined, {
      performanceRouting: { isEnabled: () => true },
      listing: { list: async () => [{
        id: 'gpt-5.4', provenance: 'reported',
        efforts: { provenance: 'native', supported: ['low', 'medium', 'high'], default: null },
      }] },
      matrix: { load: async () => ({
        reasons: [], outcomeFigures: EMPTY_OUTCOME_FIGURES,
        evidence: deriveChoiceEvidence(rows, nowMs, []),
        resolve: (family, model, kind) => ({
          family, model, taskKind: kind, profileModel: FAMILY_PROFILE_MODEL,
          cell: { kind: 'unknown' }, score: 50, noProfile: true,
        }),
      }) },
    });
    const result = await service.rankForSpawn({ task: 'Review the plan', phaseKind }, {
      ...source, rows: async () => [systemRow('codex')], childSessionEligible: () => false,
    });
    // document-review policy effort is `high` (rule R2); implement has no floor.
    expect(result).toMatchObject({ kind: 'chosen', facts: { laneId: 'codex', model: 'gpt-5.4', effort: expected } });
  });

  it('excludes earlier author families forwarded from verified route history', async () => {
    const { service, source } = fixture();
    const result = await service.rankForSpawn({
      task: 'Review the plan',
      phaseKind: 'document-review',
      earlierAuthors: [{ phaseId: 'plan', kind: 'plan', family: 'claude' }],
    }, {
      ...source,
      rows: async () => [
        { cli: 'claude', installed: true, messagingMode: 'none', family: 'claude' },
        { cli: 'codex', installed: true, messagingMode: 'none', family: 'codex' },
      ],
    });
    expect(result).toMatchObject({ kind: 'chosen', facts: { laneId: 'codex' } });
  });
  afterEach(() => jest.restoreAllMocks());

  it('plans an implement phase from lanes only, applies preferred-order boosts and never opens a model or writes rotation', async () => {
    const { service, source, systemOne, save } = fixture();
    const open = jest.spyOn(DecisionCaller.prototype, 'openCaller').mockRejectedValue(new Error('unexpected model'));
    const store = jest.spyOn(RouteRecordRegistry.prototype, 'store');
    const result = await service.rankForSpawn({ task: 'Implement routing' }, source);
    expect(result.kind).toBe('chosen');
    if (result.kind !== 'chosen') throw new Error('expected a spawn lane');
    expect(result.facts).toMatchObject({ laneId: 'a', source: 'ranking' });
    expect(service.spawnFacts(result.facts.routeId, 'spawn')).toEqual(result.facts);
    const roster = store.mock.calls[0][1];
    expect(roster).toHaveLength(1);
    const row = roster[0];
    expect(row).toMatchObject({ taskKind: 'implement', executor: { kind: 'lane', id: 'a' } });
    if (!('candidates' in row)) throw new Error('missing trace');
    expect(row.candidates?.map((c) => [c.candidate, c.parts?.preference]).sort()).toEqual([
      ['a', 12], ['b', 8], ['c', 4], ['d', 2],
    ]);
    expect(open).not.toHaveBeenCalled();
    expect(systemOne).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('retains ranking evidence through the same slow catalog at spawn', async () => {
    jest.useFakeTimers();
    try {
      const { dependencies, source, seedReady } = rankingMatrixFixture();
      await seedReady;
      const { service } = fixture([], undefined, dependencies);
      const store = jest.spyOn(RouteRecordRegistry.prototype, 'store');
      const pending = service.rankForSpawn({ task: 'Implement routing' }, source);
      await jest.advanceTimersByTimeAsync(GATHER_BUDGET_MS);
      expect(await pending).toMatchObject({ kind: 'chosen' });
      const row = store.mock.calls[0]?.[1][0];
      if (!row || !('candidates' in row)) throw new Error('missing spawn trace');
      expect(row.candidates).toEqual(expect.arrayContaining([
        expect.objectContaining({ candidate: 'opencode', modelListStatus: 'timeout' }),
        expect.objectContaining({ candidate: 'codex', parts: expect.objectContaining({ sampleCount: 5 }),
          limitEvidence: expect.objectContaining({ lookup: 'ok', state: 'confirmed-room' }) }),
        expect.objectContaining({ candidate: 'grok', parts: expect.objectContaining({ sampleCount: 5 }),
          limitEvidence: expect.objectContaining({ lookup: 'ok', state: 'near-limit' }) }),
      ]));
      expect(row.candidates?.find(candidate => candidate.candidate === 'codex')?.parts?.prior).toBeGreaterThan(50);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps an at-limit pin and records the same lane with the best eligible alternative', async () => {
    const { service, source } = fixture(['a', 'b']);
    const result = await service.rankForSpawn({ task: 'Implement routing', pin: 'a' }, source);
    expect(result).toMatchObject({
      kind: 'pin-held', reason: 'at-limit', facts: { source: 'pin', laneId: 'a' },
      executor: { ptahCliId: 'a' }, alternative: { laneId: 'c' },
    });
    if (result.kind === 'pin-held') expect(service.spawnFacts(result.facts.routeId, 'spawn')).toEqual(result.facts);
    const auto = await service.rankForSpawn({ task: 'Implement routing' }, source);
    expect(auto).toMatchObject({ kind: 'chosen', facts: { laneId: 'c' }, alternative: { laneId: 'd' } });
  });

  it.each([false, true])('reports browser eligibility independently of quota (browser available: %s)', async (browser) => {
    const { service, source } = fixture(['a']);
    const result = await service.rankForSpawn({
      task: 'Check the browser',
      pin: 'a',
      hostPhase: { id: 'test-ui', kind: 'tests', requiredCapabilities: ['browser'] },
    }, {
      ...source,
      tools: async () => browser ? ['ptah_browser_navigate'] : [],
    });
    expect(result).toMatchObject({
      kind: 'pin-held', reason: 'at-limit', eligibleIgnoringQuota: browser,
    });
  });

  it.each([
    [[{ id: 'review', kind: 'review' }, { id: 'build', kind: 'implement' }], false],
    [[{ id: 'review', kind: 'review', reviews: ['build'] }, { id: 'build', kind: 'implement' }], false],
    [[{ id: 'build', kind: 'implement', requiredCapabilities: ['browser'] }, { id: 'review', kind: 'review' }], true],
  ])('requires recovery authors only for eligible predecessor phases (%j)', async (phases, required) => {
    const sessionId = 'tab';
    const { service, source } = fixture();
    const gate = await service.decideHostGate({
      stage: 'gate-0.1', request: 'Build and review', taskType: 'FEATURE', depth: 'Partial', phases,
    }, { ...source, tools: async () => [] }, { modelBudget: 0 });
    gate.publish(sessionId);
    service.clearRoute(gate.routeId);
    const review = service.sessionPhaseContext(sessionId, gate.routeId)?.phases.find(({ phase }) => phase.id === 'review');
    expect(review?.earlierAuthors).toEqual([]);
    expect(review?.requiresAuthorContext ?? false).toBe(required);
  });

  it('never offers an at-limit or unhealthy lane as the alternative of a held pin (O1, A2)', async () => {
    const { service, source } = fixture(['b']);
    const failures = Array.from({ length: 3 }, (_, index) => ({
      verdict: 'no-deliverable' as const, failureClass: null, endedAt: Date.now() - (index + 1) * 60_000,
      model: 'm', durationMs: 5_000,
    }));
    const withHealth: RouteCandidateSource = {
      ...source,
      recentLimitInputs: async () => new Map([['c', { outcomes: failures, stops: [] }]]),
    };
    // 'a' is the ranked choice, so pinning 'b' (at limit) holds the pin and offers an alternative.
    const result = await service.rankForSpawn({ task: 'Implement routing', pin: 'b' }, withHealth);
    expect(result).toMatchObject({ kind: 'pin-held', reason: 'at-limit', alternative: { laneId: 'a' } });
    // With 'a' also at limit, the unhealthy 'c' must be skipped: 'd' is the only valid alternative.
    const second = fixture(['a', 'b']);
    const held = await second.service.rankForSpawn({ task: 'Implement routing', pin: 'b' }, {
      ...second.source, recentLimitInputs: withHealth.recentLimitInputs,
    });
    expect(held).toMatchObject({ kind: 'pin-held', alternative: { laneId: 'd' } });
  });

  it('keeps an unhealthy lane when the breaker setting is off', async () => {
    const { service, source } = fixture(['a'], undefined, { laneHealthBreakerSetting: { isEnabled: () => false } });
    const failures = Array.from({ length: 3 }, (_, index) => ({
      verdict: 'no-deliverable' as const, failureClass: null, endedAt: Date.now() - (index + 1) * 60_000,
      model: 'm', durationMs: 5_000,
    }));
    const result = await service.rankForSpawn({ task: 'Implement routing' }, {
      ...source, recentLimitInputs: async () => new Map([['b', { outcomes: failures, stops: [] }]]),
    });
    expect(result).toMatchObject({ kind: 'chosen', facts: { laneId: 'b' } });
  });

  it('returns unavailable when every lane is at limit but still holds a known pin', async () => {
    const { service, source } = fixture(['a', 'b', 'c', 'd']);
    expect(await service.rankForSpawn({ task: 'Implement routing' }, source)).toMatchObject({ kind: 'unavailable' });
    expect(await service.rankForSpawn({ task: 'Implement routing', pin: 'a' }, source)).toMatchObject({
      kind: 'pin-held', reason: 'at-limit', facts: { laneId: 'a' }, alternative: null,
    });
  });

  it('holds an ineligible pin with the best eligible alternative', async () => {
    const { service, source } = fixture([], 'a');
    expect(await service.rankForSpawn({ task: 'Implement routing', pin: 'a' }, source)).toMatchObject({
      kind: 'pin-held', reason: 'ineligible', facts: { laneId: 'a', source: 'pin' }, alternative: { laneId: 'b' },
    });
  });

  it('holds a lower-ranked pin and rejects an unknown pin', async () => {
    const { service, source } = fixture();
    expect(await service.rankForSpawn({ task: 'Implement routing', pin: 'b' }, source)).toMatchObject({
      kind: 'pin-held', reason: 'ranked-lower', facts: { laneId: 'b', source: 'pin' }, alternative: { laneId: 'a' },
    });
    expect(await service.rankForSpawn({ task: 'Implement routing', pin: 'unknown' }, source)).toEqual({
      kind: 'unavailable', reason: 'unknown lane unknown',
      cause: 'unknown-lane',
    });
  });

  it('clears the alternative when the pin is the ranked choice', async () => {
    const { service, source } = fixture();
    expect(await service.rankForSpawn({ task: 'Implement routing', pin: 'a' }, source))
      .toMatchObject({ kind: 'chosen', facts: { laneId: 'a' }, alternative: null });
  });

  it('reports no-ranking for failed discovery and unknown-lane for an authoritative empty list', async () => {
    const { service, source } = fixture();
    const input = { task: 'Implement routing', pin: 'a' };
    expect(await service.rankForSpawn(input, {
      ...source, rows: async () => { throw new Error('discovery failed'); },
    })).toMatchObject({ kind: 'unavailable', cause: 'no-ranking' });
    expect(await service.rankForSpawn(input, { ...source, rows: async () => [] })).toEqual({
      kind: 'unavailable', cause: 'unknown-lane', reason: 'unknown lane a',
    });
  });

  it('reports no-ranking when discovery times out', async () => {
    jest.useFakeTimers();
    try {
      const { service, source } = fixture();
      const result = service.rankForSpawn({ task: 'Implement routing', pin: 'a' }, {
        ...source, rows: () => new Promise(() => undefined),
      });
      await jest.advanceTimersByTimeAsync(GATHER_BUDGET_MS);
      expect(await result).toMatchObject({ kind: 'unavailable', cause: 'no-ranking' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('reports no-ranking for an installed pin missing phase inventory', async () => {
    const { service, source } = fixture();
    const planRoutePhases = phasePlanning.planRoutePhases;
    jest.spyOn(phasePlanning, 'planRoutePhases').mockImplementation((...args) => {
      const result = planRoutePhases(...args);
      return { ...result, plans: result.plans.map((plan) => ({ ...plan, inventory: undefined })) };
    });
    expect(await service.rankForSpawn({ task: 'Implement routing', pin: 'a' }, source))
      .toMatchObject({ kind: 'unavailable', cause: 'no-ranking' });
  });

  it('rejects malformed earlier authors before lane discovery', async () => {
    const { service, source } = fixture();
    const rows = jest.fn(source.rows);
    await expect(service.rankForSpawn({
      task: 'Review routing', phaseKind: 'review',
      earlierAuthors: [{ phaseId: 'build', kind: 'implement', family: ' ' }],
    }, { ...source, rows })).rejects.toThrow('invalid earlier authors for spawn ranking');
    expect(rows).not.toHaveBeenCalled();
  });

  it('stores and reuses Gate 0.1 document-review context for a different pin', async () => {
    const { service, source } = modelFixture(['gpt-5.4']);
    const candidates = {
      ...source,
      roles: async () => [],
      childSessionEligible: () => false,
      rows: async () => [
        { ...systemRow('claude'), family: 'claude' },
        { ...systemRow('codex'), family: 'codex' },
        { ...systemRow('copilot'), family: 'copilot' },
      ],
    };
    const gate = await decideTrace(service, {
      stage: 'gate-0.1', request: 'Write and review the plan', taskType: 'FEATURE', depth: 'Full',
      phases: [{ id: 'plan', kind: 'plan' }, { id: 'review', kind: 'document-review' }],
      pins: [{ phaseId: 'plan', executor: 'claude' }, { phaseId: 'review', executor: 'codex' }],
    }, candidates);
    if (gate.stage !== 'gate-0.1' || gate.routeId === undefined) throw new Error('expected a stored gate roster');
    const context = service.spawnContext(gate.routeId, 'review');
    expect(context).toMatchObject({
      phaseKind: 'document-review',
      executor: { kind: 'lane', selector: { cli: 'codex' } },
      calibration: { taskType: 'FEATURE', depth: 'Full' },
      earlierAuthors: [{ phaseId: 'plan', kind: 'plan', family: 'claude' }],
    });
    if (context === null) throw new Error('expected review context');
    expect(await service.rankForSpawn({
      task: 'Review the plan', pin: 'claude', phaseId: 'review',
      phaseKind: context.phaseKind, earlierAuthors: context.earlierAuthors,
      calibration: context.calibration,
    }, { ...candidates, rows: async () => (await candidates.rows()).slice(0, 2) }))
      .toMatchObject({
        kind: 'pin-held', reason: 'ineligible',
        facts: { phaseId: 'review', laneId: 'claude', model: 'lane-default', source: 'pin' },
        alternative: { laneId: 'codex', total: expect.any(Number), model: 'gpt-5.4', effort: 'lane-default' },
      });
  });

  it('copies supplied calibration and source and keys derived calibration by caller session', async () => {
    const { service, source, reuse, config } = fixture();
    const read = jest.spyOn(reuse, 'get');
    const result = await service.rankForSpawn({
      task: 'Implement routing', sourceOverride: 'model', calibration, callerSessionId: 'tab-a',
    }, source);
    expect(result).toMatchObject({ facts: { source: 'model', calibration } });
    expect(read).not.toHaveBeenCalled();
    await service.rankForSpawn({ task: 'Implement routing', callerSessionId: 'tab-b' }, source);
    expect(read).toHaveBeenCalledWith('tab-b', JSON.stringify(config.getSelection()));
  });

  it('passes validated routingContext hints into gate input for non-FEATURE Full and Minimal contexts (PR4 A4)', async () => {
    const { service, source } = fixture();
    const planSpy = jest.spyOn(phasePlanning, 'planRoutePhases');
    await service.rankForSpawn({
      task: 'Fix auth race',
      phaseKind: 'architecture',
      routingContext: { taskType: 'BUGFIX', depth: 'Full', phaseId: 'arch-fix', shape: 'contract' },
    }, source);
    expect(planSpy).toHaveBeenLastCalledWith(
      [expect.objectContaining({ id: 'arch-fix', kind: 'architecture', shape: 'contract' })],
      expect.objectContaining({ taskType: 'BUGFIX', depth: 'Full' }),
      expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      expect.anything(), true, expect.anything(), undefined, true, undefined,
    );

    await service.rankForSpawn({
      task: 'Update docs',
      phaseKind: 'docs',
      routingContext: { taskType: 'DOCUMENTATION', depth: 'Minimal', shape: 'docs' },
    }, source);
    expect(planSpy).toHaveBeenLastCalledWith(
      [expect.objectContaining({ id: 'spawn', kind: 'docs', shape: 'docs' })],
      expect.objectContaining({ taskType: 'DOCUMENTATION', depth: 'Minimal' }),
      expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      expect.anything(), true, expect.anything(), undefined, true, undefined,
    );
  });

  it('disables rotation/exploration for truly context-free legacy callers (PR4 A4)', async () => {
    const { service, source } = fixture();
    const planSpy = jest.spyOn(phasePlanning, 'planRoutePhases');
    await service.rankForSpawn({ task: 'Legacy unpinned call' }, source);
    expect(planSpy).toHaveBeenLastCalledWith(
      [expect.objectContaining({ id: 'spawn', kind: 'implement' })],
      expect.objectContaining({ taskType: 'FEATURE', depth: 'Partial' }),
      expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      expect.anything(), false, expect.anything(), undefined, true, undefined,
    );
    await service.rankForSpawn({ task: 'Legacy unpinned call', callerSessionId: 'cache-miss' }, source);
    expect(planSpy.mock.calls.at(-1)?.[7]).toBe(false);

    const preflight = await service.decide({ stage: 'pre-flight', request: 'Fix the broken login' }, source);
    if (preflight.stage !== 'pre-flight') throw new Error('expected pre-flight');
    const { reuse } = fixture();
    const cachedService = fixture([], undefined, { reuse }).service;
    jest.spyOn(reuse, 'get').mockReturnValue(preflight);
    await cachedService.rankForSpawn({ task: 'Legacy unpinned call', callerSessionId: 'cache-hit' }, source);
    expect(planSpy.mock.calls.at(-1)?.[7]).toBe(true);
  });

  it('inherits earlier authors from verified session phase only when unambiguous or matched by phaseId', async () => {
    const { service, source } = fixture();
    service.setSessionPhaseContext('sess-1', {
      revision: 1,
      taskType: 'REFACTORING',
      depth: 'Full',
      calibration: null,
      phases: [
        { phase: { id: 'rev-1', kind: 'review', shape: 'review' }, earlierAuthors: [{ phaseId: 'b1', kind: 'implement', family: 'openai' }] },
        { phase: { id: 'rev-2', kind: 'review', shape: 'review' }, earlierAuthors: [{ phaseId: 'b2', kind: 'implement', family: 'anthropic' }] },
      ],
    });
    const planSpy = jest.spyOn(phasePlanning, 'planRoutePhases');
    // Ambiguous kind match without phaseId must NOT inherit earlier authors.
    await service.rankForSpawn({ task: 'Review work', phaseKind: 'review', callerSessionId: 'sess-1' }, source);
    expect(planSpy.mock.calls.at(-1)?.[5]).toEqual([]);
    // Explicit phaseId inherits that phase's verified earlier authors.
    await service.rankForSpawn({
      task: 'Review work', phaseKind: 'review', callerSessionId: 'sess-1', routingContext: { phaseId: 'rev-2' },
    }, source);
    expect(planSpy.mock.calls.at(-1)?.[5]).toEqual([{ phaseId: 'b2', kind: 'implement', family: 'anthropic' }]);
  });

  it('persists pinned selector/model on sessionPhaseContext across route expiry without storing pinReason (S1, M6)', async () => {
    const { service, source } = fixture();
    const brief = await service.decide(
      {
        stage: 'gate-0.1',
        request: 'Implement pinned phase',
        taskType: 'FEATURE',
        depth: 'Full',
        phases: [{ id: 'build', kind: 'implement' }],
        pins: [{ phaseId: 'build', executor: 'codex', pinReason: 'user: explicitly requested codex' }],
      },
      { ...source, rows: async () => [systemRow('codex')] },
      {
        sessionKey: 'sess-pin',
        validatedGatePins: new Set([gatePinAttestationKey('build', 'codex')]),
      },
    );
    if (brief.stage !== 'gate-0.1' || !brief.routeId) throw new Error('expected gate brief');
    expect(service.spawnContext(brief.routeId, 'build', 'sess-pin')?.gatePinValidated).toBe(true);
    service.clearRoute(brief.routeId);
    expect(service.spawnFacts(brief.routeId, 'build', 'sess-pin')).toBeNull();
    expect(service.sessionPhaseContext('sess-pin')).toBeNull();
    const ctx = service.sessionPhaseContext('sess-pin', brief.routeId);
    expect(ctx?.phases[0]).toMatchObject({
      phase: { id: 'build', kind: 'implement' },
      executorKind: 'lane',
      pin: {
        laneId: 'codex',
        selector: { cli: 'codex' },
        gatePinValidated: true,
      },
    });
    expect(JSON.stringify(ctx)).not.toContain('explicitly requested');
  });
});

it('retains the constraints of a pinned spawn rank for route-specific unpinned replay after expiry', async () => {
  const { service, source } = fixture();
  const hostPhase = { id: 'build', kind: 'implement' as const, shape: 'mechanical' as const };
  const earlierAuthors = [{ phaseId: 'plan', kind: 'plan' as const, family: 'anthropic' }];
  const input = { task: 'Implement', callerSessionId: 'owner', hostPhase, earlierAuthors };
  const pinned = await service.rankForSpawn({ ...input, pin: 'b' }, source);
  if (pinned.kind === 'unavailable') throw new Error(pinned.reason);
  service.clearRoute(pinned.facts.routeId);
  expect(service.sessionPhaseContext('owner')).toBeNull();
  const phase = service.sessionPhaseContext('owner', pinned.facts.routeId)?.phases[0];
  expect(phase).toMatchObject({ phase: hostPhase, earlierAuthors, pin: { laneId: 'b' } });
  const ranked = await service.rankForSpawn({ ...input, hostPhase: phase?.phase, earlierAuthors: phase?.earlierAuthors }, source);
  expect(ranked).toMatchObject({ kind: 'chosen', facts: { phaseId: 'build', source: 'ranking' } });
});
