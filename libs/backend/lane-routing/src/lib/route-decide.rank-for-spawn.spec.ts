import { createMockSecretStorage, createMockStateStorage, createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { CliDetectionResult, RouteCalibration } from '@ptah-extension/shared';
import { passThroughGuard } from './decision-model/__fixtures__/pass-through-guard';
import { DecisionCaller } from './decision-model/decision-caller';
import { DecisionModelConfig } from './decision-model/decision-model.config';
import { FAMILY_PROFILE_MODEL } from './matrix/matrix.types';
import { EMPTY_OUTCOME_FIGURES } from './matrix/outcome-figures';
import { emptyRotationState } from './ranking/rotation.store';
import type { RouteCandidateSource } from './route-candidate-source.port';
import { rankingMatrixFixture } from './pipeline/ready-ranking-evidence.test-support';
import { GATHER_BUDGET_MS } from './routing-constants';
import { RouteDecideService, type RouteDecideDependencies } from './route-decide.service';
import { RouteRecordRegistry } from './route/route-record.registry';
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
});
