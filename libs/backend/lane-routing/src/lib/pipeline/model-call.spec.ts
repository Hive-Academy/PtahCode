import {
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import { passThroughGuard } from '../decision-model/__fixtures__/pass-through-guard';
import { DecisionCaller } from '../decision-model/decision-caller';
import { DecisionModelConfig } from '../decision-model/decision-model.config';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import type { SystemOneTarget } from '../decision-model/decision-model.config';
import type { DecisionPayload } from '../decision-model/decision-payload';
import type { StructuredDecisionCompleter } from '../decision-model/structured-decision.port';
import {
  SystemOneClient,
  type SystemOneFetch,
  type SystemOneCallResult,
  type SystemOneClientOptions,
} from '../decision-model/system-one.client';
import {
  SYSTEM_ONE_KEEP_ALIVE,
  SYSTEM_ONE_LOAD_TIMEOUT_MS,
  SYSTEM_ONE_RESIDENCY_PROBE_TIMEOUT_MS,
} from '../decision-model/system-one.residency';
import {
  DECISION_REQUEST_TIMEOUT_MS,
  DECISION_REQUEST_TIMEOUT_REMOTE_MS,
  DECISION_RETURN_MARGIN_MS,
} from '../routing-constants';
import { callStructured, callSystemOne } from './model-call';
import { runFixedRequest, systemOneClientOptions } from './model-refine';
import { PrefillRateStore } from './prefill-rate.store';

const BUDGET = DECISION_REQUEST_TIMEOUT_MS + DECISION_RETURN_MARGIN_MS;

const LOCAL_TARGET: SystemOneTarget = {
  baseUrl: 'http://127.0.0.1:11434',
  model: 'nimble',
  probe: 'daemon',
  locality: 'local',
  timeoutMs: DECISION_REQUEST_TIMEOUT_MS,
  timeoutExplicit: false,
};

const REMOTE_TARGET: SystemOneTarget = {
  baseUrl: 'https://ollama.com',
  model: 'clef:27b-cloud',
  apiKey: 'test-key',
  probe: 'endpoint',
  locality: 'remote',
  timeoutMs: DECISION_REQUEST_TIMEOUT_REMOTE_MS,
  timeoutExplicit: false,
};

const PAYLOAD: DecisionPayload = {
  state: {
    request: 'describe the change',
    availableExecutors: {},
    pastOutcomes: {},
  },
  questions: {},
};

/** Rejects only when the request's abort signal fires; counts its calls. */
function hangingFetch(): { readonly fetch: SystemOneFetch; calls: number } {
  const record = {
    calls: 0,
    fetch: ((_url, init) => {
      record.calls += 1;
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error('test fetch requires an abort signal'));
          return;
        }
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      });
    }) satisfies SystemOneFetch,
  };
  return record;
}

function quietLogger(): LaneRoutingLogger {
  return {
    debug() {
      return undefined;
    },
    info() {
      return undefined;
    },
    warn() {
      return undefined;
    },
    error() {
      return undefined;
    },
  };
}

function completer(
  complete: StructuredDecisionCompleter['complete'],
): StructuredDecisionCompleter {
  return { isReady: async () => true, complete };
}

describe.each(['system-one', 'structured'] as const)(
  'fixed request submission (%s)',
  (kind) => {
    function setup() {
      const decide = jest.fn(async () => ({
        ok: false as const,
        cause: 'provider-error' as const,
        detail: 'test failure',
        notFound: false,
      }));
      const complete = jest.fn(async () => ({}));
      const dispatch =
        kind === 'system-one'
          ? {
              kind,
              caller: { decide },
              provider: 'jev' as const,
              model: 'effective-system-one',
            }
          : {
              kind,
              completer: completer(complete),
              providerId: 'structured-provider',
              model: 'effective-structured',
              signal: new AbortController().signal,
            };
      const onProviderSubmit = jest.fn();
      return {
        input: {
          request: 'Classify the task',
          questions: [],
          maxRequestBytes: 10_000,
          dispatch,
          logger: quietLogger(),
          onProviderSubmit,
        },
        decide,
        complete,
        onProviderSubmit,
      };
    }

    it('onProviderSubmit fires immediately before decide/complete with effective pair', async () => {
      const { input, decide, complete, onProviderSubmit } = setup();
      const pending = runFixedRequest(input);
      const providerCall = kind === 'system-one' ? decide : complete;

      expect(providerCall).toHaveBeenCalledTimes(1);
      expect(onProviderSubmit).toHaveBeenCalledTimes(1);
      expect(onProviderSubmit).toHaveBeenCalledWith(
        kind === 'system-one'
          ? { provider: 'jev', model: 'effective-system-one' }
          : { provider: 'structured-provider', model: 'effective-structured' },
      );
      expect(onProviderSubmit.mock.invocationCallOrder[0]).toBeLessThan(
        providerCall.mock.invocationCallOrder[0],
      );
      await expect(pending).resolves.toMatchObject({ sent: true });
    });

    it.each([
      {
        requestCause: 'payload-too-large',
        maxRequestBytes: 1,
        signal: undefined,
      },
      {
        requestCause: 'cancelled',
        maxRequestBytes: 10_000,
        signal: AbortSignal.abort(),
      },
    ])(
      'suppresses dispatch and onProviderSubmit on $requestCause',
      async ({ requestCause, maxRequestBytes, signal }) => {
        const { input, decide, complete, onProviderSubmit } = setup();

        await expect(
          runFixedRequest({ ...input, maxRequestBytes, signal }),
        ).resolves.toMatchObject({ sent: false, requestCause });
        expect(onProviderSubmit).not.toHaveBeenCalled();
        expect(decide).not.toHaveBeenCalled();
        expect(complete).not.toHaveBeenCalled();
      },
    );

    it('checks cancellation again at the provider call boundary', async () => {
      const { input, decide, complete, onProviderSubmit } = setup();
      const { dispatch, logger } = input;
      const submission = { signal: AbortSignal.abort(), onProviderSubmit };
      const outcome =
        dispatch.kind === 'system-one'
          ? await callSystemOne(
              dispatch.caller,
              PAYLOAD,
              new Map(),
              [],
              undefined,
              {
                ...submission,
                pair: { provider: dispatch.provider, model: dispatch.model },
              },
            )
          : await callStructured(
              dispatch,
              'prompt',
              {},
              new Map(),
              [],
              logger,
              submission,
            );

      expect(outcome).toMatchObject({ sent: false, requestCause: 'cancelled' });
      expect(onProviderSubmit).not.toHaveBeenCalled();
      expect(decide).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    });
  },
);

describe('callStructured deadline', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns timeout when the structured completer never settles', async () => {
    jest.useFakeTimers();
    const clear = jest.spyOn(global, 'clearTimeout');
    const pending = callStructured(
      {
        kind: 'structured',
        completer: completer(() => new Promise(() => undefined)),
        providerId: 'ollama',
        model: 'nimble',
        signal: new AbortController().signal,
      },
      'prompt',
      { type: 'object' },
      new Map(),
      [],
      quietLogger(),
    );

    await jest.advanceTimersByTimeAsync(BUDGET + 1);
    const outcome = await pending;

    expect(outcome).toMatchObject({
      sent: true,
      succeeded: false,
      requestCause: 'timeout',
      notFoundDetail: null,
    });
    expect(clear).toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
    clear.mockRestore();
  });

  it('extends the structured deadline when dispatch.timeoutMs is provided', async () => {
    jest.useFakeTimers();
    const settled = jest.fn();
    const pending = callStructured(
      {
        kind: 'structured',
        completer: completer(() => new Promise(() => undefined)),
        providerId: 'openrouter',
        model: 'claude-haiku',
        signal: new AbortController().signal,
        timeoutMs: 10_000,
      },
      'prompt',
      { type: 'object' },
      new Map(),
      [],
      quietLogger(),
    ).then(settled);

    await jest.advanceTimersByTimeAsync(BUDGET + 1);
    expect(settled).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(
      10_000 + DECISION_RETURN_MARGIN_MS - BUDGET,
    );
    await pending;
    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({
        sent: true,
        succeeded: false,
        requestCause: 'timeout',
      }),
    );
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('System One target timeout (DC8, 5.4)', () => {
  it('gives the client the timeout of the resolved target', () => {
    expect(systemOneClientOptions(LOCAL_TARGET)).toEqual({
      baseUrl: LOCAL_TARGET.baseUrl,
      model: LOCAL_TARGET.model,
      timeoutMs: DECISION_REQUEST_TIMEOUT_MS,
      keepAlive: SYSTEM_ONE_KEEP_ALIVE,
      coldTimeoutMs: SYSTEM_ONE_LOAD_TIMEOUT_MS,
    });
    expect(systemOneClientOptions(REMOTE_TARGET)).toEqual({
      baseUrl: REMOTE_TARGET.baseUrl,
      model: REMOTE_TARGET.model,
      apiKey: 'test-key',
      timeoutMs: DECISION_REQUEST_TIMEOUT_REMOTE_MS,
    });
  });

  it('reports a timed-out remote call as a timeout cause, once, with no answers', async () => {
    const hanging = hangingFetch();
    const client = new SystemOneClient(
      systemOneClientOptions({ ...REMOTE_TARGET, timeoutMs: 20 }),
      { fetch: hanging.fetch },
    );

    const outcome = await callSystemOne(client, PAYLOAD, new Map(), [
      { phaseId: 'task_type', labels: ['o1', 'o2'] },
    ]);

    expect(outcome).toMatchObject({
      sent: true,
      succeeded: false,
      requestCause: 'timeout',
      notFoundDetail: null,
      inputTokens: null,
      outputTokens: null,
    });
    expect(outcome.answers.size).toBe(0);
    expect(hanging.calls).toBe(1);
  });

  it('caps a cold call at a saved timeout', async () => {
    const savedMs = 5_000;
    const options = systemOneClientOptions({
      ...LOCAL_TARGET,
      timeoutMs: savedMs,
      timeoutExplicit: true,
    });
    expect(options).toEqual({
      baseUrl: LOCAL_TARGET.baseUrl,
      model: LOCAL_TARGET.model,
      timeoutMs: savedMs,
      keepAlive: SYSTEM_ONE_KEEP_ALIVE,
    });

    const budgets = await budgetsFor(options, { models: [] });
    const requestBudgets = budgets.filter(
      (ms) => ms !== SYSTEM_ONE_RESIDENCY_PROBE_TIMEOUT_MS,
    );
    expect(requestBudgets).toEqual([savedMs]);
    expect(budgets).not.toContain(SYSTEM_ONE_LOAD_TIMEOUT_MS);
  });

  it('uses the load budget on a residency miss when no timeout is saved', async () => {
    const options = systemOneClientOptions(LOCAL_TARGET);
    expect(options.coldTimeoutMs).toBe(SYSTEM_ONE_LOAD_TIMEOUT_MS);

    const budgets = await budgetsFor(options, { models: [] });
    expect(budgets).toContain(SYSTEM_ONE_RESIDENCY_PROBE_TIMEOUT_MS);
    expect(budgets).toContain(SYSTEM_ONE_LOAD_TIMEOUT_MS);
  });
});

/** Records every `AbortSignal.timeout` budget while one cold-or-warm call runs. */
async function budgetsFor(
  options: ReturnType<typeof systemOneClientOptions>,
  psBody: { readonly models: readonly { readonly name: string }[] },
): Promise<readonly number[]> {
  const budgets: number[] = [];
  const timeout = jest
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation((ms: number) => {
      budgets.push(ms);
      return new AbortController().signal;
    });
  const fetch: SystemOneFetch = (url) => {
    const body =
      new URL(url).pathname === '/api/ps'
        ? psBody
        : { model: 'nimble', answers: {} };
    return Promise.resolve({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(body),
    });
  };
  try {
    const client = new SystemOneClient(options, { fetch });
    await client.decide(PAYLOAD);
    return budgets;
  } finally {
    timeout.mockRestore();
  }
}

describe('System One admission and token measurement', () => {
  const reply: SystemOneCallResult = {
    ok: true,
    result: { model: 'nimble', answers: {}, usage: { input_tokens: 80 } },
  };

  function admissionTest(remainingMs = 1000) {
    let now = 0;
    const rates = new PrefillRateStore();
    const abort = new AbortController();
    const logger = { ...quietLogger(), debug: jest.fn() };
    const metrics = {
      promptTokens: 100,
      logger,
      admission: {
        targetKey: 'target',
        rates,
        maxTimeoutMs: 3000,
        remainingMs: () => remainingMs,
        now: () => now,
        signal: abort.signal,
      },
    };
    return {
      metrics,
      rates,
      abort,
      logger,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it('skips over-budget estimates and dispatches at the cost boundary', async () => {
    const { metrics, rates, advance, logger } = admissionTest(1250);
    const submission = {
      pair: { provider: 'jev', model: 'nimble' },
      onProviderSubmit: jest.fn(),
    };
    const decide = jest.fn(async () => {
      advance(1000);
      return reply;
    });
    rates.recordCompleted('target', 99, 1000);
    const skipped = await callSystemOne(
      { decide },
      PAYLOAD,
      new Map(),
      [],
      metrics,
      submission,
    );
    expect(skipped).toMatchObject({
      sent: false,
      requestCause: 'deadline',
      requestReason:
        'estimated decision model cost 1261 ms exceeds 1250 ms remaining',
    });
    expect(decide).not.toHaveBeenCalled();
    expect(submission.onProviderSubmit).not.toHaveBeenCalled();
    expect(logger.debug).not.toHaveBeenCalled();

    rates.recordAbort('target', 100, 1000);
    const atBoundary = {
      ...metrics,
      admission: { ...metrics.admission, configuredRate: 100 },
    };
    const sent = await callSystemOne(
      { decide },
      PAYLOAD,
      new Map(),
      [],
      atBoundary,
      submission,
    );
    expect(sent).toMatchObject({ sent: true, inputTokens: 80 });
    expect(decide).toHaveBeenCalledWith(PAYLOAD, 1250);
    expect(submission.onProviderSubmit).toHaveBeenCalledTimes(1);
    expect(submission.onProviderSubmit).toHaveBeenCalledWith(submission.pair);
    expect(
      submission.onProviderSubmit.mock.invocationCallOrder[0],
    ).toBeLessThan(decide.mock.invocationCallOrder[0]);
    expect(rates.rate('target')).toBeCloseTo(93.3);
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.debug).toHaveBeenCalledWith(expect.any(String), {
      inputTokens: 80,
      inputTokensSource: 'usage',
    });
  });

  it('skips estimates that fit the route deadline but exceed the target timeout', async () => {
    const { metrics } = admissionTest(7750);
    const decide = jest.fn(async () => reply);
    const configured = {
      ...metrics,
      admission: { ...metrics.admission, configuredRate: 25 },
    };

    await expect(
      callSystemOne({ decide }, PAYLOAD, new Map(), [], configured),
    ).resolves.toMatchObject({
      sent: false,
      requestCause: 'deadline',
      requestReason:
        'estimated decision model cost 4250 ms exceeds 3000 ms remaining',
    });
    expect(decide).not.toHaveBeenCalled();
  });

  it('releases admission if setup throws after reserving the target', async () => {
    const { metrics } = admissionTest();
    const decide = jest.fn(async () => reply);
    const broken = {
      ...metrics,
      admission: {
        ...metrics.admission,
        now: () => {
          throw new Error('clock failed');
        },
      },
    };

    await expect(
      callSystemOne({ decide }, PAYLOAD, new Map(), [], broken),
    ).rejects.toThrow('clock failed');
    expect(decide).not.toHaveBeenCalled();
    await expect(
      callSystemOne({ decide }, PAYLOAD, new Map(), [], metrics),
    ).resolves.toMatchObject({ sent: true });
  });

  it('releases the target when the caller cancels after admission', async () => {
    const { metrics, rates, logger } = admissionTest();
    const caller = new AbortController();
    const decide = jest.fn(async () => reply);
    const onProviderSubmit = jest.fn();
    const admitted = {
      ...metrics,
      admission: {
        ...metrics.admission,
        now: () => {
          caller.abort();
          return 0;
        },
      },
    };

    await expect(
      callSystemOne({ decide }, PAYLOAD, new Map(), [], admitted, {
        pair: { provider: 'jev', model: 'nimble' },
        signal: caller.signal,
        onProviderSubmit,
      }),
    ).resolves.toMatchObject({ sent: false, requestCause: 'cancelled' });
    expect(decide).not.toHaveBeenCalled();
    expect(onProviderSubmit).not.toHaveBeenCalled();
    expect(logger.debug).not.toHaveBeenCalled();
    expect(rates.tryStart('target')).toBe(true);
  });

  it('releases an aborted target before transport settles and preserves the next reservation', async () => {
    const { metrics, abort, rates, advance } = admissionTest(3000);
    let finishFirst: (value: SystemOneCallResult) => void = () => undefined;
    const first = callSystemOne(
      {
        decide: () =>
          new Promise<SystemOneCallResult>((resolve) => {
            finishFirst = resolve;
          }),
      },
      PAYLOAD,
      new Map(),
      [],
      metrics,
    );

    advance(1000);
    abort.abort();
    const next = {
      ...metrics,
      admission: { ...metrics.admission, signal: new AbortController().signal },
    };
    let finishSecond: (value: SystemOneCallResult) => void = () => undefined;
    const decide = jest.fn(
      () =>
        new Promise<SystemOneCallResult>((resolve) => {
          finishSecond = resolve;
        }),
    );
    const second = callSystemOne({ decide }, PAYLOAD, new Map(), [], next);
    expect(decide).toHaveBeenCalledTimes(1);

    finishFirst(reply);
    await first;
    await expect(
      callSystemOne({ decide }, PAYLOAD, new Map(), [], next),
    ).resolves.toMatchObject({ sent: false, requestCause: 'model-busy' });

    finishSecond(reply);
    await second;
    expect(rates.tryStart('target')).toBe(true);
  });

  it('reads the configured override and caps the actual client timeout after fitting', async () => {
    const readRate = jest.fn((): number | undefined => undefined);
    let now = 0;
    let remaining = 3000;
    const workspace = createMockWorkspaceProvider();
    const logger = { ...quietLogger(), warn: jest.fn() };
    const seen: SystemOneClientOptions[] = [];
    const caller = new DecisionCaller({
      guard: passThroughGuard(),
      config: new DecisionModelConfig(
        workspace,
        createMockSecretStorage(),
        createMockStateStorage(),
        logger,
      ),
      logger,
      readPrefillTokensPerSecond: readRate,
      seams: {
        monotonicNow: () => now,
        systemOne: (options) => {
          seen.push(options);
          return {
            decide: async () => {
              now += 1000;
              return {
                ok: true,
                result: {
                  model: 'nimble',
                  answers: {},
                  usage: { input_tokens: 1 },
                },
              };
            },
          };
        },
      },
    });
    const run = () => {
      const dispatch = caller.dispatchFor(
        {
          kind: 'system-one',
          selection: { kind: 'ollama-cloud', model: REMOTE_TARGET.model },
          provider: 'ollama',
          target: { ...REMOTE_TARGET, timeoutMs: 15000, timeoutExplicit: true },
        },
        { remainingMs: () => remaining, signal: new AbortController().signal },
      );
      return runFixedRequest({
        request: 'classify',
        questions: [
          { key: 'q', instructions: 'Choose', criteria: { o1: 'A', o2: 'B' } },
        ],
        maxRequestBytes: 100_000,
        dispatch,
        logger,
      });
    };

    expect((await run()).sent).toBe(true);
    expect(seen[0].timeoutMs).toBe(3000);
    expect(await run()).toMatchObject({
      sent: false,
      requestCause: 'deadline',
      requestReason: expect.stringContaining('estimated decision model cost'),
    });
    expect(seen).toHaveLength(1);
    readRate.mockReturnValueOnce(0);
    expect((await run()).sent).toBe(false);
    readRate.mockImplementationOnce(() => {
      throw new Error('private details');
    });
    expect((await run()).sent).toBe(false);
    readRate.mockReturnValue(1000);
    remaining = 1500;
    expect((await run()).sent).toBe(true);
    expect(seen[1].timeoutMs).toBe(1500);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      '[lane-routing] decision model prefill setting could not be read',
      { name: 'Error' },
    );
  });

  it('skips overlapping requests for the same target and keeps other targets independent', async () => {
    const { metrics, advance } = admissionTest();
    let finish: (value: SystemOneCallResult) => void = () => undefined;
    const decide = jest.fn(
      () =>
        new Promise<SystemOneCallResult>((resolve) => {
          finish = resolve;
        }),
    );
    const first = callSystemOne({ decide }, PAYLOAD, new Map(), [], metrics);
    expect(
      await callSystemOne({ decide }, PAYLOAD, new Map(), [], metrics),
    ).toMatchObject({ sent: false, requestCause: 'model-busy' });
    const other = {
      ...metrics,
      admission: { ...metrics.admission, targetKey: 'other' },
    };
    expect(
      (
        await callSystemOne(
          { decide: async () => reply },
          PAYLOAD,
          new Map(),
          [],
          other,
        )
      ).sent,
    ).toBe(true);
    expect(decide).toHaveBeenCalledTimes(1);
    advance(100);
    finish(reply);
    await first;
    expect(
      (
        await callSystemOne(
          { decide: async () => reply },
          PAYLOAD,
          new Map(),
          [],
          metrics,
        )
      ).sent,
    ).toBe(true);
  });

  it('lowers the rate and logs the estimated input once if the route aborts before transport settles', async () => {
    const { metrics, rates, abort, advance, logger } = admissionTest(2000);
    rates.recordCompleted('target', 200, 1000);
    let finish: (value: SystemOneCallResult) => void = () => undefined;
    const pending = callSystemOne(
      {
        decide: () =>
          new Promise<SystemOneCallResult>((resolve) => {
            finish = resolve;
          }),
      },
      PAYLOAD,
      new Map(),
      [],
      metrics,
    );

    advance(1500);
    abort.abort();
    expect(rates.rate('target')).toBeCloseTo(100 / 1.5);
    expect(logger.debug).toHaveBeenCalledWith(expect.any(String), {
      inputTokens: 100,
      inputTokensSource: 'bytes/4',
    });
    finish(reply);
    await pending;
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(rates.rate('target')).toBeCloseTo(100 / 1.5);
  });

  it('reports a live rate limit as a sent, busy request without retrying', async () => {
    const decide = jest.fn(async (): Promise<SystemOneCallResult> => ({
      ok: false,
      cause: 'rate-limit',
      detail: 'http 429',
      notFound: false,
    }));
    const outcome = await callSystemOne({ decide }, PAYLOAD, new Map(), []);
    expect(outcome).toMatchObject({
      sent: true,
      succeeded: false,
      requestCause: 'model-busy',
      notFoundDetail: null,
    });
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('reports a guard skip as not sent, with the guard reason and no rate sample', async () => {
    const { metrics, rates, logger } = admissionTest(2000);
    const decide = jest.fn(
      async (): Promise<SystemOneCallResult> => ({
        ok: false,
        cause: 'model-cold',
        detail: 'load backoff active',
        notFound: false,
        skipped: 'backoff',
      }),
    );
    const offered = new Map([['implement', []]]);

    const outcome = await callSystemOne(
      { decide },
      PAYLOAD,
      offered,
      [],
      metrics,
    );

    expect(decide).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      sent: false,
      succeeded: false,
      requestCause: 'model-cold',
      requestReason: 'guard:backoff',
      notFoundDetail: null,
      inputTokens: null,
    });
    expect(outcome.offered.size).toBe(0);
    expect(rates.rate('target')).toBeUndefined();
    expect(logger.debug).not.toHaveBeenCalled();
    // The target reservation is released for the next request.
    expect(rates.tryStart('target')).toBe(true);
  });

  it('keeps an unreachable guard skip as an unreachable, unsent request', async () => {
    const outcome = await callSystemOne(
      {
        decide: async () => ({
          ok: false,
          cause: 'unreachable',
          detail: 'endpoint did not answer',
          notFound: false,
          skipped: 'unreachable',
        }),
      },
      PAYLOAD,
      new Map(),
      [],
    );
    expect(outcome).toMatchObject({
      sent: false,
      requestCause: 'unreachable',
      requestReason: 'guard:unreachable',
    });
  });
});

describe('usage token reporting (R19)', () => {
  const QUESTIONS = [{ phaseId: 'task_type', labels: ['o1', 'o2'] }];

  function answering(
    usage: { input_tokens?: number; output_tokens?: number } | undefined,
    choice = 'o1',
  ): { decide: () => Promise<SystemOneCallResult> } {
    return {
      decide: async () => ({
        ok: true,
        result: {
          model: 'nimble',
          answers: { task_type: { type: 'choice', choice, confidence: 0.9 } },
          ...(usage === undefined ? {} : { usage }),
        },
      }),
    };
  }

  it('reports a provider 0 behind a parsed answer as unreported, not 0 (R19.2 reproduction)', async () => {
    const outcome = await callSystemOne(
      answering({ input_tokens: 2140, output_tokens: 0 }),
      PAYLOAD,
      new Map(),
      QUESTIONS,
    );
    expect(outcome.answers.get('task_type')?.choice).toBe('o1');
    expect(outcome).toMatchObject({
      sent: true,
      succeeded: true,
      inputTokens: 2140,
      outputTokens: null,
      usageUnreported: true,
    });
  });

  it('reports absent usage as unreported', async () => {
    const outcome = await callSystemOne(answering(undefined), PAYLOAD, new Map(), QUESTIONS);
    expect(outcome).toMatchObject({ outputTokens: null, usageUnreported: true });
  });

  it('keeps a real count and sets no flag', async () => {
    const outcome = await callSystemOne(
      answering({ input_tokens: 2140, output_tokens: 12 }),
      PAYLOAD,
      new Map(),
      QUESTIONS,
    );
    expect(outcome.outputTokens).toBe(12);
    expect(outcome.usageUnreported).toBeUndefined();
  });

  it('keeps a reported 0 when no answer was parsed', async () => {
    const outcome = await callSystemOne(
      answering({ input_tokens: 10, output_tokens: 0 }, 'invented'),
      PAYLOAD,
      new Map(),
      QUESTIONS,
    );
    expect(outcome.answers.get('task_type')?.choice).toBeNull();
    expect(outcome.outputTokens).toBe(0);
    expect(outcome.usageUnreported).toBeUndefined();
  });

  it('marks a structured success as unreported because the completer has no usage', async () => {
    const outcome = await callStructured(
      {
        kind: 'structured',
        completer: completer(async () => ({ task_type: 'o2' })),
        providerId: 'ollama',
        model: 'nimble',
        signal: new AbortController().signal,
      },
      'prompt',
      { type: 'object' },
      new Map(),
      QUESTIONS,
      quietLogger(),
    );
    expect(outcome).toMatchObject({
      succeeded: true,
      requestCause: null,
      outputTokens: null,
      usageUnreported: true,
    });
  });

  it('sets no flag on a request that was not sent', async () => {
    const outcome = await callSystemOne(
      {
        decide: async (): Promise<SystemOneCallResult> => ({
          ok: false,
          cause: 'model-cold',
          detail: 'load backoff active',
          notFound: false,
          skipped: 'backoff',
        }),
      },
      PAYLOAD,
      new Map(),
      QUESTIONS,
    );
    expect(outcome.sent).toBe(false);
    expect(outcome.usageUnreported).toBeUndefined();
  });
});
