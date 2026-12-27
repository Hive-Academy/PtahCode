import type { ChosenEntry } from '../contracts/route-decide-result.schema';
import { ROUTE_RECORD_CAP } from '../routing-constants';
import { gatePinAttestationKey, RouteRecordRegistry } from './route-record.registry';

const chosen: ChosenEntry = {
  phaseId: 'implement',
  status: 'chosen',
  executor: { kind: 'lane', id: 'codex', cli: 'codex', family: 'openai' },
  model: 'gpt-5',
  tier: 'sonnet',
  effort: 'high',
  provenance: 'reported',
  score: 75,
  source: 'model',
  taskKind: 'implement',
  confidence: 0.8,
  fallbackCause: null,
  modelProposal: { option: 'codex', confidence: 0.8 },
  reason: 'Model proposal',
};

describe('RouteRecordRegistry', () => {
  it('keeps only the original phase trace and chosen index across reranks', () => {
    const registry = new RouteRecordRegistry();
    const candidates: NonNullable<ChosenEntry['candidates']> = [
      { candidate: 'claude', displayName: 'Private label', disposition: 'ranked', total: 70 },
      { candidate: 'codex', displayName: 'Private label', disposition: 'chosen', total: 75 },
      { candidate: 'gemini', displayName: 'Private label', disposition: 'excluded', total: null },
    ];
    const review = { ...chosen, phaseId: 'review', candidates: [candidates[1]] };
    registry.store('gate', [{ ...chosen, candidates }, review], null);
    registry.store('rerank', [{ ...review, phaseId: 'implement' }], null);
    const empty = {
      model: 'lane-default', effort: null, contextTokens: null, machineCapabilities: null,
      limitState: null, usedPct: null, hoursToReset: null, billing: null,
    };
    const winner = { ...empty, lane: 'codex', model: chosen.model, effort: chosen.effort, score: 75 };
    expect(registry.spawnFacts('gate', 'implement')?.decisionSnapshot).toEqual({
      decidedAt: expect.any(Number), chosenIndex: 1,
      candidates: [{ ...empty, lane: 'claude', score: 70 }, winner, { ...empty, lane: 'gemini' }],
    });
    expect(registry.spawnFacts('gate', 'review')?.decisionSnapshot).toEqual({
      decidedAt: expect.any(Number), chosenIndex: 0, candidates: [winner],
    });
    expect(registry.spawnFacts('rerank', 'implement')?.decisionSnapshot?.chosenIndex).toBe(0);
  });

  it('keeps the whole snapshot for a supported bracketed model id', () => {
    const registry = new RouteRecordRegistry();
    const candidates: NonNullable<ChosenEntry['candidates']> = [
      { candidate: 'codex', displayName: 'Private label', disposition: 'chosen', total: 75 },
    ];
    registry.store('gate', [{ ...chosen, model: 'claude-opus-5[1m]', candidates }], null);
    expect(registry.spawnFacts('gate', 'implement')?.decisionSnapshot).not.toBeNull();
  });

  it('preserves the gate winner when a different executor is allowed as an override', () => {
    const registry = new RouteRecordRegistry();
    const override = { cli: 'claude' };
    registry.store('gate', [{ ...chosen, candidates: [
      { candidate: 'claude', displayName: 'Fallback', disposition: 'ranked', total: 65 },
      { candidate: 'codex', displayName: 'Winner', disposition: 'chosen', total: 75 },
    ] }], null, {
      sessionId: 's', calibration: null,
      phaseContexts: new Map([['implement', { phaseKind: 'implement', earlierAuthors: [] }]]),
      laneFallbacks: new Map([['implement', [override]]]),
    });
    expect(registry.markPrimaryDispatched('gate', 'implement', 's', { cli: 'codex' })).toBe(true);
    expect(registry.fallbackAllowed('gate', 'implement', 's', override)).toBe(true);
    const trace = registry.spawnFacts('gate', 'implement', 's')?.decisionSnapshot;
    expect(trace?.chosenIndex).toBe(1);
    expect(trace?.candidates[trace.chosenIndex].lane).toBe('codex');
  });

  it('round-trips the excluded model with a lane-default selection', () => {
    const registry = new RouteRecordRegistry();
    const fallback = { model: 'lane-default', belowFloorModel: 'configured-low' };
    registry.store('route', [{ ...chosen, ...fallback, provenance: 'lane-default' }], null);
    expect(registry.spawnFacts('route', chosen.phaseId)).toMatchObject(fallback);
  });

  it('shares gate and reminder routes only with the current SDK session of the tab', () => {
    const registry = new RouteRecordRegistry();
    registry.setHostRouteSession('tab', 'old-sdk');
    for (const routeId of ['gate', 'reminder']) {
      registry.store(routeId, [chosen], null, {
        sessionId: 'tab',
        calibration: null,
        phaseContexts: new Map([['implement', { phaseKind: 'implement', earlierAuthors: [] }]]),
        sessionPhaseContext: {
          revision: 2,
          taskType: 'REFACTORING',
          depth: 'Full',
          calibration: null,
          phases: [],
        },
      });
    }
    expect(registry.routeOwnership('gate', 'implement', 'old-sdk')).toBe('active');
    registry.setHostRouteSession('tab', 'sdk');
    registry.clearSession('old-sdk');
    for (const routeId of ['gate', 'reminder']) {
      for (const owner of ['tab', 'sdk']) {
        expect(registry.routeOwnership(routeId, 'implement', owner)).toBe('active');
        expect(registry.spawnFacts(routeId, 'implement', owner)?.routeId).toBe(routeId);
        expect(registry.spawnContext(routeId, 'implement', owner)?.phaseKind).toBe('implement');
        expect(registry.sessionPhaseContext(owner, routeId)).toMatchObject({ sessionId: owner, routeId });
        expect(registry.sessionPhaseContext(owner)?.routeId).toBe('reminder');
      }
      for (const foreign of ['old-sdk', 'other']) {
        expect(registry.routeOwnership(routeId, 'implement', foreign)).toBe('foreign');
        expect(registry.spawnFacts(routeId, 'implement', foreign)).toBeNull();
        expect(registry.spawnContext(routeId, 'implement', foreign)).toBeNull();
        expect(registry.sessionPhaseContext(foreign, routeId)).toBeNull();
        expect(registry.sessionPhaseContext(foreign)).toBeNull();
      }
    }
    registry.clearRoute('gate');
    expect(registry.routeOwnership('gate', 'implement', 'sdk')).toBe('expired-own');
    registry.clearRoute('reminder', { revoke: true });
    for (const owner of ['tab', 'sdk']) {
      expect(registry.sessionPhaseContext(owner)).toBeNull();
      expect(registry.routeOwnership('reminder', 'implement', owner)).toBe('unknown');
    }
  });

  it('stores typed phase context and expires it with the session route', () => {
    const registry = new RouteRecordRegistry();
    const earlierAuthors = [{ phaseId: 'plan', kind: 'plan' as const, family: 'openai' }];
    registry.store('route', [{
      ...chosen,
      phaseId: 'review',
      executor: { kind: 'lane', id: 'review-provider', cli: 'ptah-cli', ptahCliId: 'review-provider', family: 'anthropic' },
    }], null, {
      sessionId: 'session',
      calibration: null,
      phaseContexts: new Map([['review', { phaseKind: 'document-review', earlierAuthors }]]),
    });
    earlierAuthors[0].family = 'changed';
    expect(registry.spawnContext('route', 'review')).toEqual({
      executor: { kind: 'lane', selector: { ptahCliId: 'review-provider' } },
      phaseKind: 'document-review',
      calibration: null,
      earlierAuthors: [{ phaseId: 'plan', kind: 'plan', family: 'openai' }],
    });
    expect(registry.spawnContext('route', 'missing')).toBeNull();
    registry.clearSession('other');
    expect(registry.spawnContext('route', 'review')).not.toBeNull();
    registry.clearSession('session');
    expect(registry.spawnContext('route', 'review')).toBeNull();
    expect(registry.spawnFacts('route', 'review')).toBeNull();
  });

  it('preserves typed non-lane executor selectors', () => {
    const registry = new RouteRecordRegistry();
    registry.store('route', [
      { ...chosen, executor: { id: 'architecture', kind: 'subagent', role: 'architecture', family: 'openai' } },
      { ...chosen, phaseId: 'child', executor: { id: 'child-session', kind: 'child-session', family: 'openai' } },
    ], null, {
      calibration: null,
      phaseContexts: new Map(['implement', 'child'].map((id) => [id, { phaseKind: 'implement', earlierAuthors: [] }])),
    });
    expect(registry.spawnContext('route', 'implement')?.executor).toEqual({
      kind: 'subagent', selector: { role: 'architecture' },
    });
    expect(registry.spawnContext('route', 'child')?.executor).toEqual({ kind: 'child-session', selector: null });
  });

  it('looks up chosen entries by route and phase, returning null for unknown ids', () => {
    const registry = new RouteRecordRegistry();
    registry.store('route-1', [chosen, { ...chosen, phaseId: 'review' }], 'ollama:nimble');
    registry.store('route-2', [{ ...chosen, model: 'gpt-5-mini' }], 'ollama:nimble');

    expect(registry.spawnFacts('route-1', 'implement')).toEqual({
      decisionSnapshot: null,
      routeId: 'route-1',
      phaseId: 'implement',
      laneId: 'codex',
      calibration: null,
      model: 'gpt-5',
      effort: 'high',
      source: 'model',
      decisionModel: 'ollama:nimble',
      proposalConfidence: 0.8,
    });
    expect(registry.spawnFacts('route-1', 'review')?.phaseId).toBe('review');
    expect(registry.spawnFacts('route-2', 'implement')?.model).toBe('gpt-5-mini');
    expect(registry.spawnFacts('route-2', 'review')).toBeNull();
    expect(registry.spawnFacts('unknown', 'implement')).toBeNull();
  });

  it('stores supplied calibration including null fields', () => {
    const registry = new RouteRecordRegistry();
    const calibration = {
      taskType: null, depth: 'Partial' as const, proposalTaskType: null, proposalDepth: null, proposalConfidence: null,
    };
    registry.store('route', [chosen], null, { calibration });
    expect(registry.spawnFacts('route', chosen.phaseId)?.calibration).toEqual(calibration);
  });

  it('records a decision model only for a proposal and truncates the id to 128 characters', () => {
    const registry = new RouteRecordRegistry();
    const modelId = `custom:${'x'.repeat(150)}`;
    registry.store('route', [
      chosen,
      { ...chosen, phaseId: 'review', modelProposal: null, source: 'ranking', fallbackCause: 'timeout' },
    ], modelId);

    expect(registry.spawnFacts('route', 'implement')).toMatchObject({
      decisionModel: `custom:${'x'.repeat(121)}`,
      proposalConfidence: 0.8,
    });
    expect(registry.spawnFacts('route', 'review')).toMatchObject({
      source: 'ranking',
      decisionModel: null,
      proposalConfidence: null,
    });
  });

  it('evicts the oldest inserted route as a unit, even after a lookup', () => {
    const registry = new RouteRecordRegistry();
    registry.store('pinned', [chosen], null, { sessionId: 'session', calibration: null });
    registry.store('route-0', [chosen, { ...chosen, phaseId: 'review' }], null, {
      calibration: null,
      phaseContexts: new Map([['implement', { phaseKind: 'implement', earlierAuthors: [] }]]),
    });
    for (let i = 1; i < ROUTE_RECORD_CAP; i += 1) {
      registry.store(`route-${i}`, [chosen], null);
    }
    expect(registry.spawnFacts('route-0', 'implement')).not.toBeNull();
    expect(registry.spawnContext('route-0', 'implement')).not.toBeNull();

    registry.store(`route-${ROUTE_RECORD_CAP}`, [chosen], null);

    expect(registry.spawnFacts('pinned', 'implement')).toMatchObject({ calibration: null });
    expect(registry.spawnFacts('route-0', 'implement')).toBeNull();
    expect(registry.spawnContext('route-0', 'implement')).toBeNull();
    expect(registry.spawnFacts('route-0', 'review')).toBeNull();
    expect(registry.spawnFacts('route-1', 'implement')).not.toBeNull();
    expect(registry.spawnFacts(`route-${ROUTE_RECORD_CAP}`, 'implement')).not.toBeNull();
  });

  it('scopes lookups by caller session, retains live phase context across clearRoute, and isolates foreign routes', () => {
    const registry = new RouteRecordRegistry();
    registry.store('route-a', [{ ...chosen, phaseId: 'arch', source: 'pin' }], null, {
      sessionId: 'session-a',
      calibration: null,
      phaseContexts: new Map([['arch', { phaseKind: 'architecture', earlierAuthors: [] }]]),
      validatedGatePins: new Set([gatePinAttestationKey('arch', 'codex')]),
      sessionPhaseContext: {
        revision: 2,
        taskType: 'REFACTORING',
        depth: 'Full',
        calibration: null,
        phases: [{
          phase: { id: 'arch', kind: 'architecture', shape: 'contract' },
          earlierAuthors: [],
          executorKind: 'lane',
          pin: { laneId: 'codex', selector: { cli: 'codex' }, model: 'gpt-5', gatePinValidated: true },
        }],
      },
    });
    expect(registry.spawnContext('route-a', 'arch', 'session-a')?.gatePinValidated).toBe(true);
    expect(registry.spawnFacts('route-a', 'arch', 'session-b')).toBeNull();
    expect(registry.routeOwnership('route-a', 'arch', 'session-a')).toBe('active');
    expect(registry.routeOwnership('route-a', 'missing', 'session-a')).toBe('active-phase-missing');
    expect(registry.routeOwnership('route-a', 'arch', 'session-b')).toBe('foreign');

    registry.clearRoute('route-a');
    expect(registry.spawnFacts('route-a', 'arch', 'session-a')).toBeNull();
    expect(registry.routeOwnership('route-a', 'arch', 'session-a')).toBe('expired-own');
    expect(registry.routeOwnership('route-a', 'arch', 'session-b')).toBe('foreign');
    expect(registry.sessionPhaseContext('session-a')).toMatchObject({
      sessionId: 'session-a',
      revision: 2,
      taskType: 'REFACTORING',
      depth: 'Full',
      phases: [{
        phase: { id: 'arch', kind: 'architecture', shape: 'contract' },
        earlierAuthors: [],
        executorKind: 'lane',
        pin: { laneId: 'codex', selector: { cli: 'codex' }, model: 'gpt-5', gatePinValidated: true },
      }],
    });
    expect(registry.sessionPhaseContext('session-b')).toBeNull();

    for (let index = 0; index < 64; index++) {
      registry.store(`later-${index}`, [], null, { sessionId: 'session-a', calibration: null });
    }
    expect(registry.routeOwnership('route-a', 'arch', 'session-a')).toBe('unknown');
    expect(registry.sessionPhaseContext('session-a', 'route-a')?.routeId).toBe('route-a');
    expect(registry.sessionPhaseContext('session-a', 'typo')).toBeNull();
    expect(registry.sessionPhaseContext('session-b', 'route-a')).toBeNull();

    registry.clearSession('session-a');
    expect(registry.sessionPhaseContext('session-a')).toBeNull();
    expect(registry.routeOwnership('route-a', 'arch', 'session-a')).toBe('unknown');
  });

  it('does not attest gate pins when validatedGatePins omits the phase or names another executor (M6)', () => {
    const registry = new RouteRecordRegistry();
    registry.store('route-unattested', [{ ...chosen, phaseId: 'build', source: 'pin' }], null, {
      sessionId: 'session-a',
      calibration: null,
      phaseContexts: new Map([['build', { phaseKind: 'implement', earlierAuthors: [] }]]),
    });
    expect(registry.spawnContext('route-unattested', 'build', 'session-a')?.gatePinValidated).toBeUndefined();

    registry.store('route-wrong-executor', [{ ...chosen, phaseId: 'build', source: 'pin' }], null, {
      sessionId: 'session-a',
      calibration: null,
      phaseContexts: new Map([['build', { phaseKind: 'implement', earlierAuthors: [] }]]),
      validatedGatePins: new Set([gatePinAttestationKey('build', 'claude')]),
    });
    expect(registry.spawnContext('route-wrong-executor', 'build', 'session-a')?.gatePinValidated).toBeUndefined();
  });

  it('bounds active spawn records per session and keeps the live host route active', () => {
    const registry = new RouteRecordRegistry();
    const sessionId = 'tab';
    registry.store('host', [chosen], null, {
      sessionId, calibration: null,
      sessionPhaseContext: { revision: 2, taskType: 'BUGFIX', depth: 'Partial', calibration: null, phases: [] },
    });
    registry.store('other', [chosen], null, { sessionId: 'other-tab', calibration: null });
    for (let index = 0; index < ROUTE_RECORD_CAP; index++) {
      registry.store(`spawn-${index}`, [chosen], null, { sessionId, calibration: null });
    }
    expect(registry.spawnFacts('spawn-0', chosen.phaseId, sessionId)).toBeNull();
    expect(registry.spawnFacts('spawn-1', chosen.phaseId, sessionId)).not.toBeNull();
    expect(registry.spawnFacts(`spawn-${ROUTE_RECORD_CAP - 1}`, chosen.phaseId, sessionId)).not.toBeNull();
    expect(registry.spawnFacts('host', chosen.phaseId, sessionId)).not.toBeNull();
    expect(registry.sessionPhaseContext(sessionId, 'host')?.revision).toBe(2);
    expect(registry.spawnFacts('other', chosen.phaseId, 'other-tab')).not.toBeNull();
    expect(registry.spawnFacts('host', chosen.phaseId, 'other-tab')).toBeNull();
  });

  it('revokes an obsolete gate without discarding another active route', () => {
    const registry = new RouteRecordRegistry();
    const sessionId = 'tab';
    registry.store('old', [chosen], null, {
      sessionId, calibration: null,
      sessionPhaseContext: { revision: 2, taskType: 'BUGFIX', depth: 'Partial', calibration: null, phases: [] },
    });
    registry.store('other', [chosen], null, { sessionId, calibration: null });
    registry.clearRoute('old', { revoke: true });
    expect(registry.routeOwnership('old', chosen.phaseId, sessionId)).toBe('unknown');
    expect(registry.sessionPhaseContext(sessionId, 'old')).toBeNull();
    expect(registry.spawnFacts('other', chosen.phaseId, sessionId)).not.toBeNull();
  });
});

it('keeps attempt state scoped to the current lane primary and its exact selector', () => {
  const registry = new RouteRecordRegistry();
  const phase = chosen.phaseId;
  const fallback = { ptahCliId: 'custom' };
  const options = {
    sessionId: 'tab', calibration: null,
    phaseContexts: new Map([[phase, { phaseKind: 'implement' as const, earlierAuthors: [] }]]),
    laneFallbacks: new Map([[phase, [fallback]]]),
  };
  registry.setHostRouteSession('tab', 'sdk');
  registry.store('r', [chosen], null, options);
  expect(registry.markPrimaryDispatched('r', phase, 'sdk', { ptahCliId: 'codex' })).toBe(false);
  expect(registry.markPrimaryDispatched('r', phase, 'sdk', { cli: 'codex' })).toBe(true);
  expect(registry.fallbackAllowed('r', phase, 'tab', fallback)).toBe(true);
  expect(registry.fallbackAllowed('r', 'other', 'tab', fallback)).toBe(false);
  expect(registry.fallbackAllowed('other', phase, 'tab', fallback)).toBe(false);
  registry.store('r', [chosen], null, { ...options, laneFallbacks: undefined });
  expect(registry.fallbackAllowed('r', phase, 'tab', fallback)).toBe(false);
  expect(registry.markPrimaryDispatched('r', phase, 'sdk', { cli: 'codex' })).toBe(true);
  expect(registry.fallbackAllowed('r', phase, 'tab', fallback)).toBe(false);
  registry.store('r', [{ ...chosen, executor: { kind: 'child-session', id: 'child-session', family: 'claude' } }], null, options);
  expect(registry.markPrimaryDispatched('r', phase, 'tab', { cli: 'child-session' })).toBe(false);
  expect(registry.fallbackAllowed('r', phase, 'tab', fallback)).toBe(false);
});
