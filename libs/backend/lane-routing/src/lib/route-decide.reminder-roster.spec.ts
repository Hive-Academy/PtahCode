import { createMockSecretStorage, createMockStateStorage, createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { CliDetectionResult, RouteCalibration } from '@ptah-extension/shared';
import { passThroughGuard } from './decision-model/__fixtures__/pass-through-guard';
import { DecisionCaller } from './decision-model/decision-caller';
import { DecisionModelConfig } from './decision-model/decision-model.config';
import { FAMILY_PROFILE_MODEL } from './matrix/matrix.types';
import { EMPTY_OUTCOME_FIGURES } from './matrix/outcome-figures';
import { emptyRotationState } from './ranking/rotation.store';
import type { RouteCandidateSource } from './route-candidate-source.port';
import { RouteDecideService } from './route-decide.service';
import { gatePinAttestationKey } from './route/route-record.registry';

const calibration: RouteCalibration = {
  taskType: null, depth: null, proposalTaskType: null, proposalDepth: null, proposalConfidence: null,
};

function fixture(atLimit: string[] = []) {
  const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const workspace = createMockWorkspaceProvider();
  const config = new DecisionModelConfig(workspace, createMockSecretStorage(), createMockStateStorage(), logger);
  const save = jest.fn(async () => ({ persisted: true }));
  const systemOne = jest.fn(() => { throw new Error('unexpected decision model'); });
  const service = new RouteDecideService({
    guard: passThroughGuard(),
    config, logger, seams: { systemOne },
    rotation: { load: () => ({ state: emptyRotationState(), reason: null }), save },
    matrix: { load: async () => ({
      outcomeFigures: EMPTY_OUTCOME_FIGURES, reasons: [],
      resolve: (family, model, taskKind) => ({
        family, model, profileModel: FAMILY_PROFILE_MODEL, taskKind, cell: { kind: 'unknown' }, score: 50, noProfile: true,
      }),
    }) },
  });
  const rows: CliDetectionResult[] = ['a', 'b', 'c', 'd'].map((id, index) => ({
    cli: 'ptah-cli', installed: true, messagingMode: 'none', ptahCliId: id, preferredRank: index + 1,
  }));
  const source: RouteCandidateSource = {
    rows: jest.fn(async () => rows), roles: async () => ['backend-developer'], childSessionEligible: () => true,
    limits: async () => new Map(atLimit.map((id) => [id, 'at-limit'])),
  };
  return { service, source, systemOne, save };
}

const realPhases = [
  { id: 'arch-1', kind: 'architecture' as const },
  { id: 'batch-1', kind: 'batch' as const },
  { id: 'doc-rev', kind: 'document-review' as const, reviews: ['arch-1'] },
  { id: 'tests-1', kind: 'tests' as const },
];

const input = {
  sessionId: 'session',
  request: 'Implement routing',
  taskType: 'FEATURE' as const,
  depth: 'Full' as const,
  revision: 3,
  phases: realPhases,
  calibration,
};
const phaseIds = realPhases.map((phase) => phase.id);
const kinds = realPhases.map((phase) => phase.kind);

describe('rankReminderRoster', () => {
  afterEach(() => jest.restoreAllMocks());

  it('assembles real validated phases once, stores live session context, without a decision caller or rotation write', async () => {
    const { service, source, systemOne, save } = fixture(['a']);
    const open = jest.spyOn(DecisionCaller.prototype, 'openCaller');
    const ref = await service.rankReminderRoster(input, source);
    if (!ref) throw new Error('expected reminder route');
    expect(service.sessionPhaseContext(input.sessionId)).toBeNull();
    expect(service.spawnFacts(ref.routeId, 'arch-1', input.sessionId)).toBeNull();
    ref.publish();
    expect(ref.phases.map((phase) => phase.phaseId)).toEqual(phaseIds);
    expect(ref.phases.map((phase) => phase.kind)).toEqual(kinds);
    expect([...ref.lanes].sort()).toEqual(['b', 'c', 'd']);
    for (const phase of ref.phases) {
      expect(ref.lanes).toContain(phase.laneLabel);
      expect(service.spawnFacts(ref.routeId, phase.phaseId)).toMatchObject({
        routeId: ref.routeId, laneId: phase.laneLabel, calibration,
      });
    }
    expect(service.sessionPhaseContext(input.sessionId)).toMatchObject({
      sessionId: input.sessionId,
      revision: 3,
      taskType: 'FEATURE',
      depth: 'Full',
    });
    expect(source.rows).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(systemOne).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('returns null when no validated phases are supplied', async () => {
    const { service, source } = fixture();
    expect(await service.rankReminderRoster({ ...input, phases: [] }, source)).toBeNull();
    expect(source.rows).not.toHaveBeenCalled();
  });

  it('labels phases unavailable when every lane is at limit', async () => {
    const { service, source } = fixture(['a', 'b', 'c', 'd']);
    const ref = await service.rankReminderRoster(input, source);
    expect(ref?.lanes).toEqual([]);
    expect(ref?.phases.map((phase) => phase.laneLabel)).toEqual(phaseIds.map(() => null));
  });

  it('clears only the requested session, then clears all pinned routes', async () => {
    const { service, source } = fixture();
    const a = await service.rankReminderRoster(input, source);
    const b = await service.rankReminderRoster({ ...input, sessionId: 'second' }, source);
    if (!a || !b) throw new Error('expected reminder routes');
    a.publish();
    b.publish();
    service.clearRouteRecords(input.sessionId);
    expect(service.spawnFacts(a.routeId, 'arch-1')).toBeNull();
    expect(service.sessionPhaseContext(input.sessionId)).toBeNull();
    expect(service.spawnFacts(b.routeId, 'arch-1')).toBeTruthy();
    service.clearRouteRecords();
    expect(service.spawnFacts(b.routeId, 'arch-1')).toBeNull();
  });

  it('keeps a tool pin separate from the live roster and carries its attestation through refresh', async () => {
    const { service, source } = fixture();
    const before = await service.rankReminderRoster(input, source);
    if (!before) throw new Error('expected first roster');
    before.publish();
    const live = service.sessionPhaseContext(input.sessionId);
    expect(live?.phases.find(({ phase }) => phase.id === 'doc-rev')?.earlierAuthors).not.toEqual([]);
    const pinRoute = await service.decide({
      stage: 'gate-0.1',
      request: input.request,
      taskType: input.taskType,
      depth: input.depth,
      phases: [realPhases[0]],
      pins: [{ phaseId: 'arch-1', executor: 'd' }],
    }, source, {
      sessionKey: input.sessionId,
      validatedGatePins: new Set([gatePinAttestationKey('arch-1', 'd')]),
    });
    if (pinRoute.stage !== 'gate-0.1' || !pinRoute.routeId) throw new Error('expected tool route');
    expect(service.sessionPhaseContext(input.sessionId)).toEqual(live);
    expect(service.spawnFacts(pinRoute.routeId, 'arch-1', 'other-session')).toBeNull();
    expect(service.spawnContext(pinRoute.routeId, 'arch-1', input.sessionId)?.gatePinValidated).toBe(true);

    const refreshed = await service.rankReminderRoster(input, source);
    if (!refreshed) throw new Error('expected refreshed roster');
    expect(refreshed.phases).toContainEqual({ phaseId: 'arch-1', kind: 'architecture', laneLabel: 'd' });
    refreshed.publish();
    expect(service.spawnContext(refreshed.routeId, 'arch-1', input.sessionId)?.gatePinValidated).toBe(true);
    expect(service.spawnFacts(refreshed.routeId, 'tests-1', input.sessionId)?.source).toBe('ranking');
    service.clearRoute(pinRoute.routeId);
    expect(service.sessionPhaseContext(input.sessionId, pinRoute.routeId)?.phases[0].pin)
      .toMatchObject({ laneId: 'd', gatePinValidated: true });

    const newScope = await service.rankReminderRoster({ ...input, revision: input.revision + 1 }, source);
    newScope?.publish();
    expect(newScope).not.toBeNull();
    expect(service.sessionPhaseContext(input.sessionId)?.phases[0].pin).toBeUndefined();
  });

  it('returns null for an expired deadline or an empty pool', async () => {
    const { service, source } = fixture();
    expect(await service.rankReminderRoster({ ...input, deadlineAtMs: 0 }, source)).toBeNull();
    expect(source.rows).not.toHaveBeenCalled();
    expect(await service.rankReminderRoster(input, { ...source, rows: async () => [] })).toBeNull();
  });
});
