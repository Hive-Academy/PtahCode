import {
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import { systemOneClientOptions } from '../pipeline/model-refine';
import { passThroughGuard, PassThroughDecisionGuard } from './__fixtures__/pass-through-guard';
import { DecisionCaller } from './decision-caller';
import {
  DecisionGuard,
  type DecisionGuardDecision,
  type DecisionGuardRequest,
} from './decision-guard';
import { DecisionModelConfig } from './decision-model.config';
import type {
  SystemOneCallResult,
  SystemOneClientOptions,
} from './system-one.client';

it.each([-1, NaN, Infinity])(
  'clamps invalid decision budget %s for both transports',
  async (remainingMs) => {
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const seen: SystemOneClientOptions[] = [];
    const caller = new DecisionCaller({
      guard: passThroughGuard(),
      config: new DecisionModelConfig(
        createMockWorkspaceProvider(),
        createMockSecretStorage(),
        createMockStateStorage(),
        logger,
      ),
      logger,
      structured: { isReady: async () => true, complete: async () => ({}) },
      seams: {
        systemOne: (options) => {
          seen.push(options);
          return {
            decide: async () => ({
              ok: false,
              cause: 'timeout',
              detail: 'timed out',
              notFound: false,
            }),
          };
        },
      },
    });
    const budget = {
      signal: new AbortController().signal,
      remainingMs: () => remainingMs,
    };
    const structured = caller.dispatchFor(
      { kind: 'structured', providerId: 'test', model: 'nimble' },
      budget,
    );
    if (structured.kind !== 'structured')
      throw new Error('expected structured');
    expect(structured.signal.aborted).toBe(true);

    const systemOne = caller.dispatchFor(
      {
        kind: 'system-one',
        selection: { kind: 'ollama', model: 'nimble' },
        target: {
          baseUrl: 'http://localhost:11434',
          model: 'nimble',
          locality: 'local',
          probe: 'daemon',
          timeoutMs: 3000,
          timeoutExplicit: false,
        },
        provider: 'ollama',
      },
      budget,
    );
    if (systemOne.kind !== 'system-one') throw new Error('expected System One');
    expect(systemOne.admission?.remainingMs()).toBe(0);
    await systemOne.caller.decide({
      state: { request: 'classify', availableExecutors: {}, pastOutcomes: {} },
      questions: {},
    });
    expect(seen[0].timeoutMs).toBe(0);
  },
);

it('exposes configured timeout and honors structured maxTimeoutMs override', () => {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const workspace = createMockWorkspaceProvider({
    config: { 'ptah.agentOrchestration.decisionModelTimeoutMs': 15_000 },
  });
  const caller = new DecisionCaller({
    guard: passThroughGuard(),
    config: new DecisionModelConfig(
      workspace,
      createMockSecretStorage(),
      createMockStateStorage(),
      logger,
    ),
    logger,
    structured: { isReady: async () => true, complete: async () => ({}) },
  });

  expect(caller.getConfiguredTimeoutMs()).toBe(15_000);

  const defaultDispatch = caller.dispatchFor(
    { kind: 'structured', providerId: 'test', model: 'nimble' },
    { signal: new AbortController().signal, remainingMs: () => 25_000 },
  );
  if (defaultDispatch.kind !== 'structured')
    throw new Error('expected structured');
  expect(defaultDispatch.timeoutMs).toBe(3_000);

  const extendedDispatch = caller.dispatchFor(
    { kind: 'structured', providerId: 'test', model: 'nimble' },
    {
      signal: new AbortController().signal,
      remainingMs: () => 25_000,
      maxTimeoutMs: 20_000,
    },
  );
  if (extendedDispatch.kind !== 'structured')
    throw new Error('expected structured');
  expect(extendedDispatch.timeoutMs).toBe(20_000);

  const clampedDispatch = caller.dispatchFor(
    { kind: 'structured', providerId: 'test', model: 'nimble' },
    {
      signal: new AbortController().signal,
      remainingMs: () => 12_000,
      maxTimeoutMs: 20_000,
    },
  );
  if (clampedDispatch.kind !== 'structured')
    throw new Error('expected structured');
  expect(clampedDispatch.timeoutMs).toBe(12_000);

  const mockConfigCaller = new DecisionCaller({
    guard: passThroughGuard(),
    config: {
      getSelection: () => ({ kind: 'unset' }),
    } as unknown as DecisionModelConfig,
    logger,
  });
  expect(mockConfigCaller.getConfiguredTimeoutMs()).toBeNull();
});

it('honors budget.maxTimeoutMs for System One transport and admission while preserving target.timeoutMs when omitted', async () => {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const seen: SystemOneClientOptions[] = [];
  const caller = new DecisionCaller({
    guard: passThroughGuard(),
    config: new DecisionModelConfig(
      createMockWorkspaceProvider(),
      createMockSecretStorage(),
      createMockStateStorage(),
      logger,
    ),
    logger,
    seams: {
      systemOne: (options) => {
        seen.push(options);
        return {
          decide: async () => ({
            ok: false,
            cause: 'timeout',
            detail: 'timed out',
            notFound: false,
          }),
        };
      },
    },
  });

  const opened = {
    kind: 'system-one' as const,
    selection: { kind: 'ollama' as const, model: 'd3:4b' },
    target: {
      baseUrl: 'http://localhost:11434',
      model: 'd3:4b',
      locality: 'local' as const,
      probe: 'daemon' as const,
      timeoutMs: 3_000,
      timeoutExplicit: false,
    },
    provider: 'ollama' as const,
  };
  const payload = {
    state: { request: 'rank skills', availableExecutors: {}, pastOutcomes: {} },
    questions: {},
  };

  // Without maxTimeoutMs (route_decide default): stays clamped to target.timeoutMs (3000).
  const defaultDispatch = caller.dispatchFor(opened, {
    signal: new AbortController().signal,
    remainingMs: () => 25_000,
  });
  if (defaultDispatch.kind !== 'system-one')
    throw new Error('expected System One');
  expect(defaultDispatch.admission?.maxTimeoutMs).toBe(3_000);
  await defaultDispatch.caller.decide(payload);
  expect(seen[0].timeoutMs).toBe(3_000);

  // With maxTimeoutMs override (skill review default 20_000): uses maxTimeoutMs in both admission and transport.
  const extendedDispatch = caller.dispatchFor(opened, {
    signal: new AbortController().signal,
    remainingMs: () => 19_750,
    maxTimeoutMs: 20_000,
  });
  if (extendedDispatch.kind !== 'system-one')
    throw new Error('expected System One');
  expect(extendedDispatch.admission?.maxTimeoutMs).toBe(20_000);
  await extendedDispatch.caller.decide(payload);
  expect(seen[1].timeoutMs).toBe(19_750);
  await extendedDispatch.caller.decide(payload, 25_000);
  expect(seen[2].timeoutMs).toBe(19_750);
  const ampleTime = caller.dispatchFor(opened, {
    signal: new AbortController().signal,
    remainingMs: () => 25_000,
    maxTimeoutMs: 20_000,
  });
  if (ampleTime.kind !== 'system-one') throw new Error('expected System One');
  await ampleTime.caller.decide(payload, 25_000);
  expect(seen[3].timeoutMs).toBe(20_000);
});

describe('DecisionCaller with a decision guard (CE-W2, D34)', () => {
  /** Records every admit request; answers with the decision it is given. */
  class FakeGuard extends PassThroughDecisionGuard {
    readonly requests: DecisionGuardRequest[] = [];

    constructor(private readonly decision: DecisionGuardDecision) {
      super();
    }

    override async admit(
      request: DecisionGuardRequest,
    ): Promise<DecisionGuardDecision> {
      this.requests.push(request);
      return this.decision;
    }
  }

  const SEND: DecisionGuardDecision = {
    kind: 'send',
    ticket: { key: 'http://localhost:11434|d3:4b', loads: false },
    budgetMs: 2_500,
  };

  const opened = {
    kind: 'system-one' as const,
    selection: { kind: 'ollama' as const, model: 'd3:4b' },
    target: {
      baseUrl: 'http://localhost:11434',
      model: 'd3:4b',
      locality: 'local' as const,
      probe: 'daemon' as const,
      timeoutMs: 3_000,
      timeoutExplicit: false,
    },
    provider: 'ollama' as const,
  };

  const payload = {
    state: { request: 'classify', availableExecutors: {}, pastOutcomes: {} },
    questions: {},
  };

  const success: SystemOneCallResult = {
    ok: true,
    result: { model: 'd3:4b', answers: {} },
  };

  function harness(
    guard: DecisionGuard,
    decide: () => Promise<SystemOneCallResult> = async () => success,
  ) {
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const seen: SystemOneClientOptions[] = [];
    const caller = new DecisionCaller({
      config: new DecisionModelConfig(
        createMockWorkspaceProvider(),
        createMockSecretStorage(),
        createMockStateStorage(),
        logger,
      ),
      logger,
      guard,
      seams: {
        systemOne: (options) => {
          seen.push(options);
          return { decide };
        },
      },
    });
    return { caller, seen, logger };
  }

  function budgetDispatch(
    caller: DecisionCaller,
    signal: AbortSignal = new AbortController().signal,
  ) {
    const dispatch = caller.dispatchFor(opened, {
      signal,
      remainingMs: () => 10_000,
    });
    if (dispatch.kind !== 'system-one') throw new Error('expected System One');
    return dispatch.caller;
  }

  it.each([
    ['model-cold', 'model-cold'],
    ['backoff', 'model-cold'],
    ['low-memory', 'model-cold'],
    ['unclassified', 'model-cold'],
    ['unreachable', 'unreachable'],
  ] as const)(
    'a %s skip returns a typed %s failure and sends no request',
    async (skipCause, cause) => {
      const guard = new FakeGuard({
        kind: 'skip',
        cause: skipCause,
        detail: 'guard said no',
      });
      const { caller, seen } = harness(guard);

      const result = await budgetDispatch(caller).decide(payload);

      expect(result).toEqual({
        ok: false,
        cause,
        detail: 'guard said no',
        notFound: false,
        skipped: skipCause,
      });
      expect(seen).toHaveLength(0);
      expect(guard.settlements).toHaveLength(0);
    },
  );

  it('a send uses the guard budget and no client residency probe (budget path)', async () => {
    const guard = new FakeGuard(SEND);
    const { caller, seen } = harness(guard);
    const abort = new AbortController();

    await expect(
      budgetDispatch(caller, abort.signal).decide(payload, 4_000),
    ).resolves.toEqual(success);

    expect(guard.requests).toHaveLength(1);
    expect(guard.requests[0]).toMatchObject({
      selection: opened.selection,
      target: opened.target,
      warmMs: 3_000,
      coldMs: undefined,
      signal: abort.signal,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].timeoutMs).toBe(2_500);
    expect(seen[0].coldTimeoutMs).toBeUndefined();
    expect(guard.settlements).toEqual([
      { ticket: SEND.ticket, outcome: 'succeeded' },
    ]);
  });

  it('a send without a budget asks with the load budget and sends the guard budget', async () => {
    const loads: DecisionGuardDecision = {
      kind: 'send',
      ticket: { key: 'k', loads: true },
      budgetMs: 60_000,
    };
    const guard = new FakeGuard(loads);
    const { caller, seen } = harness(guard);
    const dispatch = caller.dispatchFor(opened);
    if (dispatch.kind !== 'system-one') throw new Error('expected System One');

    await dispatch.caller.decide(payload);

    const defaults = systemOneClientOptions(opened.target);
    expect(defaults.coldTimeoutMs).toBeDefined();
    expect(guard.requests[0]).toMatchObject({
      warmMs: 3_000,
      coldMs: defaults.coldTimeoutMs,
    });
    expect(guard.requests[0].signal).toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(seen[0].timeoutMs).toBe(60_000);
    expect(seen[0].coldTimeoutMs).toBeUndefined();
    expect(guard.settlements).toEqual([
      { ticket: loads.ticket, outcome: 'succeeded' },
    ]);
  });

  it.each([
    ['provider-error', 'failed'],
    ['bad-output', 'failed'],
    ['unreachable', 'failed'],
    ['timeout', 'aborted'],
  ] as const)(
    'a %s client failure settles the ticket once as %s',
    async (cause, outcome) => {
      const guard = new FakeGuard(SEND);
      const failure: SystemOneCallResult = {
        ok: false,
        cause,
        detail: 'nope',
        notFound: false,
      };
      const { caller } = harness(guard, async () => failure);

      await expect(budgetDispatch(caller).decide(payload)).resolves.toBe(
        failure,
      );

      expect(guard.settlements).toEqual([{ ticket: SEND.ticket, outcome }]);
    },
  );

  it('an aborted route signal settles the ticket once as aborted', async () => {
    const guard = new FakeGuard(SEND);
    const abort = new AbortController();
    const { caller } = harness(guard, async () => {
      abort.abort();
      return {
        ok: false,
        cause: 'unreachable',
        detail: 'aborted',
        notFound: false,
      };
    });

    await budgetDispatch(caller, abort.signal).decide(payload);

    expect(guard.settlements).toEqual([
      { ticket: SEND.ticket, outcome: 'aborted' },
    ]);
  });

  it('a thrown request error still settles the ticket once as failed', async () => {
    const guard = new FakeGuard(SEND);
    const { caller } = harness(guard, async () => {
      throw new Error('socket exploded');
    });

    await expect(budgetDispatch(caller).decide(payload)).rejects.toThrow(
      'socket exploded',
    );

    expect(guard.settlements).toEqual([
      { ticket: SEND.ticket, outcome: 'failed' },
    ]);
  });

  it('a thrown abort error settles the ticket once as aborted', async () => {
    const guard = new FakeGuard(SEND);
    const abort = new AbortController();
    const { caller } = harness(guard, async () => {
      abort.abort();
      throw new DOMException('aborted', 'AbortError');
    });

    await expect(
      budgetDispatch(caller, abort.signal).decide(payload),
    ).rejects.toThrow('aborted');

    expect(guard.settlements).toEqual([
      { ticket: SEND.ticket, outcome: 'aborted' },
    ]);
  });

  it('a client factory that throws still settles the ticket once', async () => {
    const guard = new FakeGuard(SEND);
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const caller = new DecisionCaller({
      config: new DecisionModelConfig(
        createMockWorkspaceProvider(),
        createMockSecretStorage(),
        createMockStateStorage(),
        logger,
      ),
      logger,
      guard,
      seams: {
        systemOne: () => {
          throw new Error('client could not be built');
        },
      },
    });

    await expect(budgetDispatch(caller).decide(payload)).rejects.toThrow(
      'client could not be built',
    );

    expect(guard.settlements).toEqual([
      { ticket: SEND.ticket, outcome: 'failed' },
    ]);
  });

  it('settles each request of a reused dispatch exactly once', async () => {
    const guard = new FakeGuard(SEND);
    const { caller, seen } = harness(guard);
    const dispatched = budgetDispatch(caller);

    await dispatched.decide(payload);
    await dispatched.decide(payload);

    expect(seen).toHaveLength(2);
    expect(guard.requests).toHaveLength(2);
    expect(guard.settlements.map((entry) => entry.outcome)).toEqual([
      'succeeded',
      'succeeded',
    ]);
  });

  it.each(['local', 'remote'] as const)(
    'refuses a cold %s Ollama target with a saved short timeout before POST',
    async (locality) => {
      const baseUrl = locality === 'local' ? opened.target.baseUrl : 'https://remote.invalid';
      const selection = locality === 'local' ? opened.selection : {
        kind: 'custom' as const, baseUrl, model: opened.target.model,
      };
      for (const budgeted of [false, true]) {
        const probe = jest.fn(async () => new Response('{"models":[]}'));
        const guard = new DecisionGuard({
          debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
        }, { fetch: probe });
        const post = jest.fn(async () => success);
        const { caller, seen } = harness(guard, post);
        const dispatch = caller.dispatchFor({
          ...opened, selection,
          target: { ...opened.target, baseUrl, locality, timeoutMs: 15_000, timeoutExplicit: true },
        }, budgeted ? { remainingMs: () => 15_000, signal: new AbortController().signal } : undefined);
        if (dispatch.kind !== 'system-one') throw new Error('expected System One');
        expect(await dispatch.caller.decide(payload)).toMatchObject({ ok: false, cause: 'model-cold' });
        expect(probe).toHaveBeenCalledWith(expect.stringContaining('/api/ps'), expect.objectContaining({ method: 'GET' }));
        expect(post).not.toHaveBeenCalled();
        expect(seen).toHaveLength(0);
      }
    },
  );
});

it('requires a decision guard at construction', () => {
  const construct = (config: DecisionModelConfig) =>
    // @ts-expect-error A caller must receive the admission guard.
    new DecisionCaller({ config, logger: console });
  expect(construct).toBeDefined();
});
