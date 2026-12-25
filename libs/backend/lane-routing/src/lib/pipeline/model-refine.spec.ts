import { LANE_DEFAULT_MODEL, type LaneOutcomeSummary } from '@ptah-extension/shared';
import {
  buildDecisionPayload,
  type DecisionPayload,
} from '../decision-model/decision-payload';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import {
  serializeSystemOneRequest,
  SYSTEM_ONE_MAX_REQUEST_BYTES,
  SystemOneClient,
} from '../decision-model/system-one.client';
import { SYSTEM_ONE_KEEP_ALIVE } from '../decision-model/system-one.residency';
import { SystemOneRequestBodySchema } from '../decision-model/system-one.schema';
import { outcomeFiguresFrom } from '../matrix/outcome-figures';
import {
  fitPasses,
  runFixedRequest,
  runLaneRequest,
  type LaneQuestion,
} from './model-refine';
import { computeLaneOfferDispositions, laneQuestion, type PhasePlan } from './phase-plan';
import { defaultLaneFacts } from '../ranking/candidate.types';
import { byStakes, stakesOf } from './question-order';
import { DECISION_QUESTIONS_PER_CALL } from '../routing-constants';
import { policyForPhase } from './tier-effort-policy';
import { preflightQuestions } from './preflight-answer';

const logger: LaneRoutingLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const lanes = ['codex', 'grok', 'opencode', 'fourth'].map((laneId) => ({
  laneId,
  family: laneId,
  model: 'test-model',
  limitState: 'unknown' as const,
  score: 80,
}));

const phases: LaneQuestion[] = [
  { phaseId: 'build', taskKind: 'implement', instructions: 'Choose', primaryCount: lanes.length, options: lanes },
];

function capture() {
  const payloads: DecisionPayload[] = [];
  const caller = {
    decide: async (payload: DecisionPayload) => {
      payloads.push(payload);
      return {
        ok: false as const,
        cause: 'provider-error' as const,
        notFound: false,
        detail: 'unavailable',
      };
    },
  };
  return { payloads, dispatch: { kind: 'system-one' as const, caller, model: 'nimble' } };
}

const outcomes = (laneId: string, taskKind: LaneQuestion['taskKind']) => ({
  laneId, taskKind, delivered: 2, failed: 1,
});

it.each(['gemini-decision', 'ollama'] as const)(
  'uses the full binary distribution for %s even without a confidence field',
  async (provider) => {
    const decide = jest.fn(async () => ({
      ok: true as const,
      result: {
        model: 'test',
        answers: {
          build: { type: 'choice' as const, choice: 'o1', probabilities: { o1: 0.6, o2: 0.4 } },
          tests: { type: 'choice' as const, choice: 'o2', probabilities: { o1: 0.2, o2: 0.8 } },
        },
      },
    }));
    const result = await runLaneRequest({
      provider, request: 'ship', outcomes, maxRequestBytes: 100_000, logger,
      phases: ['build', 'tests'].map((phaseId) => ({
        ...phases[0], phaseId, primaryCount: 2, options: lanes.slice(0, 2),
      })),
      dispatch: { provider, kind: 'system-one', model: 'test', caller: { decide } },
    });
    expect(result.answers.get('build')).toMatchObject({
      cause: 'low-confidence', proposal: { option: 'o1', confidence: expect.closeTo(0.2) },
    });
    expect(result.answers.get('tests')).toMatchObject({
      cause: null, probabilities: { o1: 0.2, o2: 0.8 },
    });
    expect(decide).toHaveBeenCalledTimes(1);
  },
);

it('uses an Ollama map whose entropy confidence differs from the top probability', async () => {
  const decide = jest.fn(async () => ({
    ok: true as const,
    result: {
      model: 'clef-2:35b-a3b-cloud',
      answers: {
        build: {
          type: 'choice' as const, choice: 'o2', confidence: 0.2781,
          probabilities: { o1: 0.2, o2: 0.8 },
        },
      },
    },
  }));
  const result = await runLaneRequest({
    provider: 'ollama', request: 'ship', outcomes, maxRequestBytes: 100_000, logger,
    phases: [{ ...phases[0], phaseId: 'build', primaryCount: 2, options: lanes.slice(0, 2) }],
    dispatch: { provider: 'ollama', kind: 'system-one', model: 'test', caller: { decide } },
  });
  expect(result.answers.get('build')).toMatchObject({
    cause: null, choice: 'o2', confidence: 0.8, probabilities: { o1: 0.2, o2: 0.8 },
  });
});

it('keeps four lane options when only a narrower batch would fit', async () => {
  const { dispatch, payloads } = capture();
  const input = {
    provider: 'ollama' as const, request: 'ship', phases, dispatch, logger, outcomes,
    maxRequestBytes: 100_000,
  };
  const fixed = preflightQuestions();
  await runLaneRequest({ ...input, fixed });
  const maxRequestBytes = requestBytes('nimble', payloads[0]) - 1;
  const outcome = await runLaneRequest({ ...input, fixed, maxRequestBytes });
  expect(Object.keys(payloads[1].questions)).toEqual(['build']);
  expect(outcome.offered.get('build')).toHaveLength(4);
  expect(outcome.includedFixed).toBeFalsy();
});

it('labels each structured batch question and scopes guidance to lane selection', async () => {
  const prompts: string[] = [];
  const result = await runLaneRequest({
    provider: 'structuredOutput', request: 'ship', phases, guidance: 'prefer codex',
    outcomes, fixed: preflightQuestions(), maxRequestBytes: 100_000, logger,
    dispatch: {
      kind: 'structured', providerId: 'test', model: 'nimble',
      signal: new AbortController().signal,
      completer: {
        isReady: async () => true,
        complete: async ({ prompt, jsonSchema }) => {
          prompts.push(prompt);
          expect(jsonSchema['required']).toEqual(['task_type', 'depth', 'build']);
          return { task_type: 'o2', depth: 'o3', build: 'o1' };
        },
      },
    },
  });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatch(/\[task_type\].*\[depth\].*Lane selection.*user guidance.*prefer codex.*\[build\]/s);
  expect(result.includedFixed).toBe(true);
  expect(result.answers.get('task_type')?.choice).toBe('o2');
  expect(result.answers.get('depth')?.choice).toBe('o3');
  expect(result.answers.get('build')?.choice).toBe('o1');
});

it('rotates a width-four offer over six peers and keeps higher primaries when payload fit shrinks', async () => {
  const peers = ['a', 'b', 'c', 'd', 'e', 'f'].map((laneId) => ({ ...lanes[0], laneId }));
  const request = async (options: LaneQuestion['options'], lastOptionBoundaryId: string | null, maxRequestBytes: number) => {
    const captured = capture();
    const outcome = await runLaneRequest({
      provider: 'ollama', request: 'ship',
      phases: [{ ...phases[0], options, primaryCount: options.length, lastOptionBoundaryId }],
      outcomes: () => null, maxRequestBytes, dispatch: captured.dispatch, logger,
    });
    return { offered: outcome.offered.get('build') ?? [], payload: captured.payloads[0] };
  };
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let round = 0; round < peers.length; round++) {
    const { offered } = await request(peers, cursor, 100_000);
    expect(offered).toHaveLength(4);
    for (const entry of offered) seen.add(entry.laneId);
    cursor = offered[0].laneId;
  }
  expect(seen.size).toBe(6);

  const lowerFirst = [{ ...peers[0], score: 79 }, ...peers.slice(1)];
  const wide = await request(lowerFirst, null, 100_000);
  const narrow = await request(lowerFirst, null, requestBytes('nimble', wide.payload) - 1);
  expect(narrow.offered).toHaveLength(3);
  expect(narrow.offered.every((entry) => entry.score === 80)).toBe(true);
});

describe('lane strength byte budget', () => {
  const strength = { tags: ['backend', 'reasoning'], confidence: 0.65 } as const;
  const options = [
    { ...lanes[0], strength }, lanes[1], { ...lanes[0], model: 'alternate', strength },
  ];
  const input = {
    request: 'ship 🚀', logger, outcomes,
    phases: [{ ...phases[0], primaryCount: 2, options }],
  };

  it.each(['ollama', 'gemini-decision'] as const)(
    'fits the exact %s body and strips only hints before pruning',
    async (provider) => {
      const { dispatch, payloads } = capture();
      const target = { ...dispatch, provider, keepAlive: SYSTEM_ONE_KEEP_ALIVE };
      const send = (maxRequestBytes: number) => runLaneRequest({
        ...input, provider, dispatch: target, maxRequestBytes,
      });
      const bytes = (payload: DecisionPayload) => new TextEncoder().encode(
        serializeSystemOneRequest({ ...target, payload }),
      ).byteLength;

      await send(100_000);
      const full = bytes(payloads[0]);
      expect(payloads[0].questions['build'].criteria['o3']).toContain('prior uncertainty 35%');
      await send(full);
      expect(payloads[1]).toEqual(payloads[0]);

      const compact = await send(full - 1);
      expect(compact.offered.get('build')).toEqual(options);
      expect(compact.prunedLanes?.get('build')?.size).toBe(0);
      expect(payloads[2].state).toEqual(payloads[0].state);
      expect(payloads[2].questions['build'].criteria).toEqual({
        o1: 'e1 80 unknown 3', o2: 'e2 80 unknown 3', o3: 'e3 80 unknown 3',
      });
      const bare = bytes(payloads[2]);
      expect(bare).toBeLessThan(full);
      expect((await send(bare)).offered.get('build')).toEqual(options);
      expect((await send(bare - 1)).offered.get('build')).toEqual(options.slice(0, 2));
      expect((await send(1)).requestCause).toBe('payload-too-large');
    },
  );

  it('includes the structured schema and keeps advisory questions before dropping options', async () => {
    const bodies: string[] = [];
    const send = (maxRequestBytes: number) => runLaneRequest({
      ...input, provider: 'structuredOutput', fixed: preflightQuestions(), maxRequestBytes,
      dispatch: {
        kind: 'structured', providerId: 'test', model: 'nimble',
        signal: new AbortController().signal,
        completer: {
          isReady: async () => true,
          complete: async ({ prompt, jsonSchema }) => {
            bodies.push(JSON.stringify({ prompt, jsonSchema }));
            return { build: 'o1' };
          },
        },
      },
    });
    await send(100_000);
    const full = new TextEncoder().encode(bodies[0]).byteLength;
    expect(bodies[0]).toContain('tags backend/reasoning, prior uncertainty 35%');
    await send(full);
    expect(bodies[1]).toEqual(bodies[0]);
    const compact = await send(full - 1);
    expect(compact.includedFixed).toBe(true);
    expect(compact.offered.get('build')).toEqual(options);
    expect(compact.prunedLanes?.get('build')?.size).toBe(0);
    expect(bodies[2]).toEqual(bodies[0].replaceAll(', tags backend/reasoning, prior uncertainty 35%', ''));
  });
});

describe('runLaneRequest outcome figures', () => {
  it('drops alternates across phases before pruning primary lanes', async () => {
    const primary = [
      { ...phases[0], phaseId: 'first', primaryCount: 2, options: [lanes[0], lanes[1]] },
      { ...phases[0], phaseId: 'second' },
    ];
    const baseline = capture();
    await runLaneRequest({ provider: 'ollama', request: 'ship', phases: primary,
      outcomes: () => null, maxRequestBytes: 100_000, dispatch: baseline.dispatch, logger });
    const cap = requestBytes('nimble', baseline.payloads[0]);
    const withAlternates: LaneQuestion[] = [
      { ...primary[0], options: [...primary[0].options, { ...lanes[0], model: 'alternate' }] },
      { ...primary[1], options: [...primary[1].options, { ...lanes[0], model: 'alternate' }] },
    ];
    const captured = capture();
    const result = await runLaneRequest({ provider: 'ollama', request: 'ship',
      phases: withAlternates, outcomes: () => null, maxRequestBytes: cap,
      dispatch: captured.dispatch, logger });
    expect(result.sent).toBe(true);
    expect(Object.keys(captured.payloads[0].questions)).toEqual(['first', 'second']);
    expect(result.offered.get('first')).toEqual(primary[0].options);
    expect(result.offered.get('second')).toEqual(primary[1].options);
    expect(Object.keys(captured.payloads[0].questions['first'].criteria)).toEqual(['o1', 'o2']);
  });
  it('omits an alternates-only phase during fitting inside the question cap', async () => {
    const first = { ...phases[0], phaseId: 'first' };
    const baseline = capture();
    await runLaneRequest({ provider: 'ollama', request: 'ship', phases: [first],
      outcomes: () => null, maxRequestBytes: 100_000, dispatch: baseline.dispatch, logger });

    const captured = capture();
    const result = await runLaneRequest({ provider: 'ollama', request: 'ship',
      phases: [first, { ...first, phaseId: 'second', primaryCount: 1,
        options: [lanes[0], { ...lanes[0], model: 'alternate' }] }],
      outcomes: () => null, maxRequestBytes: requestBytes('nimble', baseline.payloads[0]),
      dispatch: captured.dispatch, logger });

    expect(result.sent).toBe(true);
    expect(result.questionCap).toEqual(new Set());
    expect(result.offered.get('first')).toEqual(first.options);
    expect(result.offered.has('second')).toBe(false);
    expect(Object.keys(captured.payloads[0].questions)).toEqual(['first']);
  });

  it('keeps the third question capped even when the model pass fails', async () => {
    const captured = capture();
    const result = await runLaneRequest({
      provider: 'ollama',
      request: 'ship',
      phases: ['first', 'second', 'third'].map((phaseId) => ({ ...phases[0], phaseId })),
      outcomes,
      maxRequestBytes: 100_000,
      dispatch: captured.dispatch,
      logger,
    });

    expect(Object.keys(captured.payloads[0].questions)).toEqual(['first', 'second']);
    expect(result.requestCause).toBe('provider-error');
    expect(result.questionCap).toEqual(new Set(['third']));
  });

  it('sends only offered pairs and deduplicates repeated phase/kind pairs', async () => {
    const captured = capture();
    const result = await runLaneRequest({
      provider: 'ollama', request: 'ship',
      phases: [phases[0], { ...phases[0], phaseId: 'ship' }],
      outcomes, maxRequestBytes: 100_000,
      dispatch: captured.dispatch, logger,
    });
    expect(result.outcomeFigures).toBe(4);
    expect(Object.keys(captured.payloads[0].state.pastOutcomes)).toEqual(
      lanes.map((lane) => `${lane.laneId}/implement`),
    );
    expect(captured.payloads[0].state.pastOutcomes['codex/implement']).toEqual([67, 3]);
  });

  it('skips subagent options and other task kinds', async () => {
    const captured = capture();
    const lookedUp: string[] = [];
    await runLaneRequest({
      provider: 'ollama', request: 'ship',
      phases: [{ ...phases[0], options: [lanes[0], { ...lanes[1], laneId: 'subagent' }] }],
      outcomes: (laneId, taskKind) => {
        lookedUp.push(`${laneId}/${taskKind}`);
        return outcomes(laneId, taskKind);
      },
      maxRequestBytes: 100_000, dispatch: captured.dispatch, logger,
    });
    expect(lookedUp).toEqual(['codex/implement']);
    expect(Object.keys(captured.payloads[0].state.pastOutcomes)).toEqual(['codex/implement']);
  });

  it('sends separate System One figures and sample counts for each offered choice', async () => {
    const captured = capture();
    const options = [
      { ...lanes[0], effort: 'high' },
      { ...lanes[0], effort: 'max' },
      { ...lanes[0], model: 'alternate', effort: 'high' },
      { ...lanes[1], model: LANE_DEFAULT_MODEL, effort: 'high' },
    ] as const;
    const summaries = options.map((option, index): LaneOutcomeSummary => ({
      runId: String(index), laneId: option.laneId, family: option.family,
      model: option.model, effort: index === 1 ? 'medium' : option.effort, taskKind: 'implement',
      verdict: index === 1 ? 'failed' : 'delivered',
      finalReview: null, failureClass: null, reviseRounds: 0, endedAt: 0,
      durationMs: null, inputTokens: null, outputTokens: null, costUsd: null,
      routingSource: 'not-routed',
      ...(option.model === LANE_DEFAULT_MODEL
        ? { resolvedModel: 'native-model', resolvedModelProvenance: 'native', effort: null }
        : {}),
    }));
    summaries.push({ ...summaries[2], runId: 'review', taskKind: 'review', effort: null });
    const result = await runLaneRequest({
      provider: 'ollama', request: 'ship',
      phases: [
        { ...phases[0], primaryCount: 1, options },
        {
          ...phases[0],
          phaseId: 'check',
          taskKind: 'review',
          primaryCount: 2,
          options: [options[2], options[3]],
        },
      ],
      outcomes: outcomeFiguresFrom(summaries, { byModelEffort: true }),
      maxRequestBytes: 100_000, dispatch: captured.dispatch, logger,
    });
    const [payload] = captured.payloads;
    expect(result.outcomeFigures).toBe(5);
    expect(SystemOneRequestBodySchema.safeParse(JSON.parse(serializeSystemOneRequest({
      model: 'nimble', payload,
    }))).success).toBe(true);
    expect(payload.state.availableExecutors).toEqual({
      e1: ['codex', 'codex', 'test-model', 'high'],
      e2: ['codex', 'codex', 'test-model', 'max'],
      e3: ['codex', 'codex', 'alternate', 'high'],
      e4: ['grok', 'grok', LANE_DEFAULT_MODEL, 'high'],
    });
    expect(payload.state.pastOutcomes).toEqual({
      '["codex","implement","test-model","high"]': [100, 1],
      '["codex","implement","test-model","*"]': [50, 2],
      '["codex","implement","alternate","high"]': [100, 1],
      '["codex","review","alternate","*"]': [100, 1],
      '["grok","implement","*","*"]': [100, 1],
    });
    expect(payload.questions['build']?.criteria).toEqual({
      o1: 'e1 80 unknown 1', o2: 'e2 80 unknown 2', o3: 'e3 80 unknown 1', o4: 'e4 80 unknown 1',
    });
    expect(payload.questions['check']?.criteria).toEqual({ o1: 'e3 80 unknown 1', o2: 'e4 80 unknown 0' });
  });

  it('looks up each phase using its own task kind', async () => {
    const captured = capture();
    const lookedUp: string[] = [];
    await runLaneRequest({
      provider: 'ollama', request: 'ship',
      phases: [
        { ...phases[0], options: lanes.slice(0, 2) },
        { ...phases[0], phaseId: 'check', taskKind: 'review', options: lanes.slice(1, 3) },
      ],
      outcomes: (laneId, taskKind) => {
        lookedUp.push(`${laneId}/${taskKind}`);
        return outcomes(laneId, taskKind);
      },
      maxRequestBytes: 100_000, dispatch: captured.dispatch, logger,
    });
    expect(lookedUp).toEqual([
      'codex/implement', 'grok/implement', 'grok/review', 'opencode/review',
    ]);
    expect(Object.keys(captured.payloads[0].state.pastOutcomes)).toEqual(lookedUp);
  });

  it('recomputes figures as option width shrinks under the byte cap', async () => {
    const wide = capture();
    await runLaneRequest({
      provider: 'ollama', request: 'ship', phases, outcomes,
      maxRequestBytes: 100_000, dispatch: wide.dispatch, logger,
    });
    const bytes = new TextEncoder().encode(JSON.stringify({
      model: 'nimble', ...wide.payloads[0],
    })).byteLength;
    const narrow = capture();
    const result = await runLaneRequest({
      provider: 'ollama', request: 'ship', phases, outcomes,
      maxRequestBytes: bytes - 1, dispatch: narrow.dispatch, logger,
    });
    expect(result.outcomeFigures).toBe(3);
    expect(Object.keys(narrow.payloads[0].state.pastOutcomes)).toEqual(
      ['codex/implement', 'fourth/implement', 'grok/implement'],
    );
  });

  it('runs one pass for each width when no phase has an alternate in the width', () => {
    expect(fitPasses(phases, 4)).toEqual([true]);
    expect(fitPasses(phases, 3)).toEqual([true]);
    const alternate = { ...lanes[0], model: 'alternate' };
    const beyond = [{ primaryCount: 2, options: [lanes[0], lanes[1], alternate] }];
    expect(fitPasses(beyond, 2)).toEqual([true]);
    expect(fitPasses(beyond, 3)).toEqual([false, true]);
  });

  it('offers primaries only when the width is below a primary count', async () => {
    const alternate = { ...lanes[0], model: 'alternate' };
    const second = { ...phases[0], phaseId: 'second', primaryCount: 2 };
    const primary: LaneQuestion[] = [
      { ...phases[0], phaseId: 'first' },
      { ...second, options: [lanes[0], lanes[1]] },
    ];
    const withAlternates: LaneQuestion[] = [
      primary[0],
      { ...second, options: [lanes[0], lanes[1], alternate, alternate] },
    ];
    expect(fitPasses(withAlternates, 4)).toEqual([false, true]);
    expect(fitPasses(withAlternates, 3)).toEqual([true]);
    const baseline = capture();
    await runLaneRequest({ provider: 'ollama', request: 'ship', phases: primary,
      outcomes: () => null, maxRequestBytes: 100_000, dispatch: baseline.dispatch, logger });
    const captured = capture();
    const result = await runLaneRequest({ provider: 'ollama', request: 'ship',
      phases: withAlternates, outcomes: () => null,
      maxRequestBytes: requestBytes('nimble', baseline.payloads[0]) - 1,
      dispatch: captured.dispatch, logger });
    expect(result.sent).toBe(true);
    expect(result.offered.get('first')).toEqual([lanes[0], lanes[3], lanes[1]]);
    expect(result.offered.get('second')).toEqual([lanes[0], lanes[1]]);
  });

  it('includes the same figures in a structured prompt', async () => {
    const prompts: string[] = [];
    const result = await runLaneRequest({
      provider: 'structuredOutput', request: 'ship', phases,
      outcomes, maxRequestBytes: 100_000, logger,
      dispatch: {
        kind: 'structured', providerId: 'test', model: 'nimble',
        signal: new AbortController().signal,
        completer: {
          isReady: async () => true,
          complete: async (request) => {
            prompts.push(request.prompt);
            return { build: 'o1' };
          },
        },
      },
    });
    expect(result.outcomeFigures).toBe(4);
    expect(prompts[0]).toContain('past outcomes codex/implement: delivered 2, failed 1');
  });

  it('sends no figures for fixed pre-flight questions', async () => {
    const captured = capture();
    const result = await runFixedRequest({
      request: 'classify',
      questions: [{ key: 'task_type', instructions: 'Classify', criteria: { FEATURE: 'Feature' } }],
      maxRequestBytes: 100_000, dispatch: captured.dispatch, logger,
    });
    expect(result.outcomeFigures).toBe(0);
    expect(captured.payloads[0].state.pastOutcomes).toEqual({});
  });

  it('sends every fixed question because the lane question cap does not apply', async () => {
    const captured = capture();
    const keys = ['engineering', 'settled', 'relation', 'materialChange'];
    const result = await runFixedRequest({
      request: 'scope',
      questions: keys.map((key) => ({ key, instructions: 'Answer', criteria: { yes: 'Yes', no: 'No' } })),
      maxRequestBytes: 100_000, dispatch: captured.dispatch, logger,
    });
    expect(Object.keys(captured.payloads[0].questions)).toEqual(keys);
    expect(result.questionCap).toEqual(new Set());
  });

  it('tracks optionCapOffered and distinguishes option-cap, payload-fit, and below-band without pruning lanes on alternate drops', async () => {
    const five = ['codex', 'grok', 'opencode', 'fourth', 'fifth'].map((laneId, index) => ({
      laneId,
      family: laneId,
      model: 'test-model',
      limitState: 'confirmed-room' as const,
      score: 80 - index,
    }));
    const fivePhase: LaneQuestion = {
      phaseId: 'build',
      taskKind: 'implement',
      instructions: 'Choose',
      primaryCount: five.length,
      options: five,
    };

    // Full width fits 4 (OPTIONS_PER_PHASE_CAP): fifth is pruned by option-cap.
    const wideCap = capture();
    const wideResult = await runLaneRequest({
      provider: 'ollama',
      request: 'ship',
      phases: [fivePhase],
      outcomes: () => null,
      maxRequestBytes: 100_000,
      dispatch: wideCap.dispatch,
      logger,
    });
    expect(wideResult.optionCapOffered?.get('build')?.map((o) => o.laneId)).toEqual([
      'codex',
      'grok',
      'opencode',
      'fourth',
    ]);
    expect(wideResult.prunedLanes?.get('build')?.get('fifth')).toBe('option-cap');
    expect(wideResult.prunedLanes?.get('build')?.has('fourth')).toBe(false);

    // Tight byte cap shrinks from 4 to 3: fourth is payload-fit, fifth stays option-cap.
    const fullBytes = requestBytes('nimble', wideCap.payloads[0]);
    const narrowCap = capture();
    const narrowResult = await runLaneRequest({
      provider: 'ollama',
      request: 'ship',
      phases: [fivePhase],
      outcomes: () => null,
      maxRequestBytes: fullBytes - 1,
      dispatch: narrowCap.dispatch,
      logger,
    });
    expect(narrowResult.offered.get('build')?.map((o) => o.laneId)).toEqual([
      'codex',
      'grok',
      'opencode',
    ]);
    expect(narrowResult.prunedLanes?.get('build')?.get('fourth')).toBe('payload-fit');
    expect(narrowResult.prunedLanes?.get('build')?.get('fifth')).toBe('option-cap');

    // Join with a 6th below-band candidate via computeLaneOfferDispositions.
    const allIds = [...five.map((o) => o.laneId), 'sixth'];
    const planForDispositions: PhasePlan = {
      phaseId: 'build',
      kind: 'implement',
      taskKind: 'implement',
      policy: policyForPhase('implement'),
      constraint: {
        phaseId: 'build',
        status: 'eligible',
        eligible: [],
        excluded: [],
        pinAccepted: false,
      },
      spread: null,
      ranked: allIds.map((id) => {
        const candidate = {
          kind: 'lane' as const,
          id,
          cli: 'codex' as const,
          family: id,
          installed: true,
          disabled: false,
          facts: defaultLaneFacts(),
          limitState: 'confirmed-room' as const,
        };
        const total = id === 'sixth' ? 60 : 80;
        return {
          candidate,
          scored: {
            candidate,
            model: 'test-model',
            provenance: 'reported' as const,
            score: total,
            total,
            cell: { kind: 'unknown' as const },
            profileModel: '*',
            noProfile: true,
          },
        };
      }),
    };
    const dispositions = computeLaneOfferDispositions(
      planForDispositions,
      narrowResult,
    );
    expect(dispositions.get('codex')?.offered).toBe(true);
    expect(dispositions.get('codex')?.prunedCause).toBeUndefined();
    expect(dispositions.get('fourth')?.prunedCause).toBe('payload-fit');
    expect(dispositions.get('fifth')?.prunedCause).toBe('option-cap');
    expect(dispositions.get('sixth')?.prunedCause).toBe('below-band');

    // R17: a ranking fallback that picks a capped lane records it as offered, never pruned.
    const withChosen = computeLaneOfferDispositions(planForDispositions, narrowResult, 'fifth');
    expect(withChosen.get('fifth')).toEqual({ candidateId: 'fifth', inBand: true, offered: true });
    expect(withChosen.get('fourth')?.prunedCause).toBe('payload-fit');

    // Dropping only an alternate model never prunes its lane.
    const primaryOnly = [
      { ...phases[0], phaseId: 'p', primaryCount: 2, options: [lanes[0], lanes[1]] },
    ];
    const baseCap = capture();
    await runLaneRequest({
      provider: 'ollama',
      request: 'ship',
      phases: primaryOnly,
      outcomes: () => null,
      maxRequestBytes: 100_000,
      dispatch: baseCap.dispatch,
      logger,
    });
    const exactPrimaryBytes = requestBytes('nimble', baseCap.payloads[0]);
    const altDropped = await runLaneRequest({
      provider: 'ollama',
      request: 'ship',
      phases: [
        {
          ...primaryOnly[0],
          options: [lanes[0], lanes[1], { ...lanes[0], model: 'alt-model' }],
        },
      ],
      outcomes: () => null,
      maxRequestBytes: exactPrimaryBytes,
      dispatch: capture().dispatch,
      logger,
    });
    expect(altDropped.offered.get('p')?.map((o) => o.laneId)).toEqual([
      'codex',
      'grok',
    ]);
    expect(altDropped.prunedLanes?.get('p')?.size).toBe(0);
  });

  it('caps the same phases as the stakes-ordered caller cut (R13.3)', async () => {
    const plans = [
      stakesPlan('plan', 'plan', 8000),
      stakesPlan('tests', 'tests', 0),
      stakesPlan('implement', 'implement', 12000),
    ];
    const stakes = new Map(plans.map((plan) => [plan.phaseId, stakesOf(plan)]));
    const ordered = [...plans].sort(byStakes(stakes, plans.map((plan) => plan.phaseId)));
    // The caller's cut (`runPass`): the first DECISION_QUESTIONS_PER_CALL are sent.
    const callerSent = ordered.slice(0, DECISION_QUESTIONS_PER_CALL).map((plan) => plan.phaseId);
    const callerCapped = ordered.slice(DECISION_QUESTIONS_PER_CALL).map((plan) => plan.phaseId);
    expect(callerSent).toEqual(['implement', 'plan']);

    const captured = capture();
    const result = await runLaneRequest({
      provider: 'ollama', request: 'ship', phases: ordered.map(laneQuestion),
      outcomes: () => null, maxRequestBytes: 100_000, dispatch: captured.dispatch, logger,
    });
    expect(Object.keys(captured.payloads[0].questions)).toEqual(callerSent);
    expect(result.questionCap).toEqual(new Set(callerCapped));
  });
});

function stakesPlan(phaseId: string, kind: PhasePlan['kind'], weight: number): PhasePlan {
  const ranked = ['codex', 'grok'].map((id) => {
    const candidate = {
      kind: 'lane' as const, id, cli: 'codex' as const, family: id,
      installed: true, disabled: false, facts: defaultLaneFacts(), limitState: 'confirmed-room' as const,
    };
    return {
      candidate,
      scored: {
        candidate, model: 'test-model', provenance: 'reported' as const, score: 80, total: 80,
        cell: { kind: 'unknown' as const }, profileModel: '*', noProfile: true,
      },
    };
  });
  return {
    phaseId, kind, taskKind: 'implement', weight, policy: policyForPhase(kind),
    constraint: {
      phaseId, status: 'eligible', eligible: ranked.map((row) => row.candidate),
      excluded: [], pinAccepted: false,
    },
    spread: null,
    ranked,
  };
}

describe('System One body cap includes keep_alive', () => {
  it('refuses a body that fits without keep_alive and not with it', async () => {
    const model = 'nimble';
    const keepAlive = SYSTEM_ONE_KEEP_ALIVE;
    const fitted = fixedRequestOnKeepAliveBoundary(model, keepAlive);
    const payload = buildDecisionPayload({
      request: fitted.request,
      questions: [
        {
          kind: 'fixed-criteria',
          phaseId: fitted.questions[0].key,
          instructions: fitted.questions[0].instructions,
          criteria: fitted.questions[0].criteria,
        },
      ],
      outcomeFigures: [],
    });
    const without = requestBytes(model, payload);
    const withKeep = requestBytes(model, payload, keepAlive);
    expect(without).toBeLessThanOrEqual(SYSTEM_ONE_MAX_REQUEST_BYTES);
    expect(withKeep).toBeGreaterThan(SYSTEM_ONE_MAX_REQUEST_BYTES);

    const accepted = await runFixedRequest({
      request: fitted.request,
      questions: fitted.questions,
      maxRequestBytes: SYSTEM_ONE_MAX_REQUEST_BYTES,
      dispatch: {
        kind: 'system-one',
        model,
        caller: {
          decide: async () => ({
            ok: true,
            result: { model, answers: {} },
          }),
        },
      },
      logger,
    });
    expect(accepted.sent).toBe(true);

    const fetches: string[] = [];
    const client = new SystemOneClient(
      {
        baseUrl: 'http://127.0.0.1:11434',
        model,
        keepAlive,
      },
      {
        fetch: (_url, init) => {
          fetches.push(init?.body ?? '');
          return Promise.resolve({
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ model, answers: {} }),
          });
        },
      },
    );
    const refused = await runFixedRequest({
      request: fitted.request,
      questions: fitted.questions,
      maxRequestBytes: SYSTEM_ONE_MAX_REQUEST_BYTES,
      dispatch: { kind: 'system-one', caller: client, model, keepAlive },
      logger,
    });
    expect(refused.sent).toBe(false);
    expect(refused.requestCause).toBe('payload-too-large');
    expect(fetches).toEqual([]);

    const direct = await client.decide(payload);
    expect(direct).toMatchObject({ ok: false, cause: 'payload-too-large' });
  });
});

function requestBytes(
  model: string,
  payload: DecisionPayload,
  keepAlive?: string,
): number {
  return new TextEncoder()
    .encode(serializeSystemOneRequest({ model, payload, keepAlive }))
    .byteLength;
}

/**
 * A fixed question whose System One body is at most 64 KiB without
 * `keep_alive` and over that cap with it. Fixed criteria are not narrowed,
 * so the fit must refuse rather than hand the body to the client.
 */
function fixedRequestOnKeepAliveBoundary(
  model: string,
  keepAlive: string,
): {
  readonly request: string;
  readonly questions: readonly [
    { readonly key: string; readonly instructions: string; readonly criteria: { readonly FEATURE: string } },
  ];
} {
  const request = 'classify';
  const key = 'task_type';
  const instructions = 'Classify';
  const measure = (pad: string): { readonly without: number; readonly withKeep: number } => {
    const payload = buildDecisionPayload({
      request,
      questions: [
        {
          kind: 'fixed-criteria',
          phaseId: key,
          instructions,
          criteria: { FEATURE: pad },
        },
      ],
      outcomeFigures: [],
    });
    return {
      without: requestBytes(model, payload),
      withKeep: requestBytes(model, payload, keepAlive),
    };
  };
  const base = measure('a');
  if (base.withKeep > SYSTEM_ONE_MAX_REQUEST_BYTES) {
    throw new Error('base payload already exceeds the cap');
  }
  const pad = 'a'.repeat(1 + (SYSTEM_ONE_MAX_REQUEST_BYTES - base.withKeep + 1));
  const sized = measure(pad);
  if (
    sized.without > SYSTEM_ONE_MAX_REQUEST_BYTES ||
    sized.withKeep <= SYSTEM_ONE_MAX_REQUEST_BYTES
  ) {
    throw new Error(
      `keep_alive boundary missed without=${sized.without} with=${sized.withKeep}`,
    );
  }
  return {
    request,
    questions: [{ key, instructions, criteria: { FEATURE: pad } }],
  };
}
