import {
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import {
  DECISION_MODEL_TIMEOUT_SETTING_KEY,
  type LaneFailureClassificationInput,
} from '@ptah-extension/shared';

import { DecisionGuard } from '../decision-model/decision-guard';
import { passThroughGuard } from '../decision-model/__fixtures__/pass-through-guard';
import { DecisionModelConfig } from '../decision-model/decision-model.config';
import type {
  StructuredDecisionCompleter,
  StructuredDecisionRequest,
} from '../decision-model/structured-decision.port';
import {
  SYSTEM_ONE_PATH,
  type SystemOneFetch,
} from '../decision-model/system-one.client';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import {
  DECISION_REQUEST_TIMEOUT_REMOTE_MS,
} from '../routing-constants';
import {
  DecisionModelFailureClassifier,
  FAILURE_CLASSIFICATION_TIMEOUT_MS,
  acceptedFailureClass,
  buildFailureClassificationPayload,
} from './decision-model-failure-classifier';

const INPUT: LaneFailureClassificationInput = {
  runId: 'codex:1700000000000',
  executorKind: 'cli',
  family: 'openai',
  status: 'failed',
  verdict: 'failed',
  failureKind: null,
  exitCode: 1,
  durationMs: 1200,
};

const STATE_KEYS = [
  'durationMs',
  'executorKind',
  'exitCode',
  'failureKind',
  'family',
  'runId',
  'status',
  'verdict',
];

const CLASS_ENUM = ['usage-limit', 'auth', 'crash', 'timeout', 'bad-output', 'infrastructure'];
const CLASS_KEYS = [...CLASS_ENUM].sort();

function testLogger(): jest.Mocked<LaneRoutingLogger> {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('expected a record');
  return value;
}

const refuseFetch: SystemOneFetch = async (url) => {
  throw new Error(`unexpected request to ${url}`);
};

async function harness(options: {
  readonly guard?: DecisionGuard;
  readonly selection?: unknown;
  readonly secrets?: Record<string, string>;
  readonly structured?: StructuredDecisionCompleter;
  readonly fetchImpl?: SystemOneFetch;
  readonly config?: Record<string, unknown>;
}): Promise<{
  readonly classifier: DecisionModelFailureClassifier;
  readonly config: DecisionModelConfig;
  readonly logger: jest.Mocked<LaneRoutingLogger>;
}> {
  const logger = testLogger();
  const config = new DecisionModelConfig(
    createMockWorkspaceProvider({ config: options.config ?? {} }),
    createMockSecretStorage({ seed: options.secrets ?? {} }),
    createMockStateStorage(),
    logger,
    undefined,
    { fetch: refuseFetch },
  );
  if (options.selection !== undefined) {
    await config.setSelection(options.selection);
  }
  const classifier = new DecisionModelFailureClassifier({
    guard: options.guard ?? passThroughGuard(),
    config,
    logger,
    ...(options.structured !== undefined
      ? { structured: options.structured }
      : {}),
    seams: { fetch: options.fetchImpl ?? refuseFetch },
  });
  return { classifier, config, logger };
}

function structuredCompleter(
  complete: StructuredDecisionCompleter['complete'],
): StructuredDecisionCompleter {
  return { isReady: async () => true, complete };
}

function noulAnswers(infra: number, capability: number, rate_limit = 0, auth = 0) {
  return Object.fromEntries(Object.entries({ infra, capability, rate_limit, auth })
    .map(([key, noul]) => [key, { type: 'noul', noul, confidence: 0.99 }]));
}

describe('DecisionModelFailureClassifier', () => {
  it('keeps deterministic quota and timeout ahead of model dispatch', async () => {
    const fetchImpl = jest.fn(refuseFetch);
    const { classifier } = await harness({
      selection: { kind: 'gemini-decision', model: 'gemini-decision-2' },
      secrets: { 'ptah.auth.provider.antigravity': 'fixture' }, fetchImpl,
    });
    expect(await classifier.classify({ ...INPUT, failureKind: 'quota' })).toBe('usage-limit');
    expect(await classifier.classify({ ...INPUT, status: 'timeout' })).toBe('timeout');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [noulAnswers(0.99, 0.99, 0.81, 0.98), 'usage-limit'],
    [noulAnswers(0.99, 0.99, 0.8, 0.81), 'auth'],
    [noulAnswers(0.81, 0.99), 'infrastructure'],
    [{ ...noulAnswers(1, 0), extra: { type: 'noul', noul: 0 } }, null],
    [{ ...noulAnswers(1, 0), infra: { type: 'choice', noul: 1 } }, null],
    [{ ...noulAnswers(1, 0), infra: { type: 'noul', noul: 1, extension: 'ok' } }, 'infrastructure'],
    [noulAnswers(0.8, 0.81), 'bad-output'],
    [noulAnswers(0.8, 0.8), null],
    [noulAnswers(0, 0, 0.91), 'usage-limit'],
    [noulAnswers(0, 0, 0, 0.9), 'auth'],
    [noulAnswers(1.1, 0.91), null],
    [{ capability: { type: 'noul', noul: 1 } }, null],
  ] as const)('maps independent probabilities %j to %s', async (answers, expected) => {
    const fetchImpl = jest.fn(async () => Response.json({ answers }));
    const { classifier } = await harness({
      selection: { kind: 'gemini-decision', model: 'gemini-decision-2' },
      secrets: { 'ptah.auth.provider.antigravity': 'fixture' }, fetchImpl,
    });
    expect(await classifier.classify(INPUT)).toBe(expected);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects simultaneous prompt feedback and noul answers', async () => {
    const { classifier } = await harness({
      selection: { kind: 'gemini-decision', model: 'gemini-decision-2' },
      secrets: { 'ptah.auth.provider.antigravity': 'fixture' },
      fetchImpl: async () => Response.json({
        answers: noulAnswers(1, 0), prompt_feedback: { block_reason: 'safety' },
      }),
    });
    expect(await classifier.classify(INPUT)).toBeNull();
  });

  it('validates the entire fallback distribution on both response shapes', () => {
    const valid = Object.fromEntries(CLASS_KEYS.map((key) => [key, key === 'crash' ? 0.8 : 0.04]));
    expect(acceptedFailureClass({ failureClass: 'crash', probabilities: valid })).toBe('crash');
    for (const probabilities of [
      { crash: 0.8 }, { ...valid, auth: 0.8 }, { ...valid, crash: 0.04, auth: 0.8 },
      { ...valid, auth: '0.04' },
    ]) {
      expect(acceptedFailureClass({ failureClass: 'crash', confidence: 0.8, probabilities })).toBeNull();
      expect(acceptedFailureClass({ answers: { failureClass: { choice: 'crash', probabilities } } })).toBeNull();
    }
    // Six classes after the infrastructure merge. The raw cutoff is 7/12.
    expect(acceptedFailureClass({ failureClass: 'crash', confidence: 0.58 })).toBeNull();
    expect(acceptedFailureClass({ failureClass: 'crash', confidence: 0.59 })).toBe('crash');
  });

  it.each([-0.1, 1.2, Number.NaN, -Infinity])('rejects the out-of-range confidence %p with a valid map', (confidence) => {
    const probabilities = Object.fromEntries(CLASS_KEYS.map((key) => [key, key === 'crash' ? 0.8 : 0.04]));
    expect(acceptedFailureClass({ failureClass: 'crash', confidence, probabilities })).toBeNull();
    expect(acceptedFailureClass({
      answers: { failureClass: { choice: 'crash', confidence, probabilities } },
    })).toBeNull();
  });

  it('logs only typed Gemini quota details and makes one request', async () => {
    const fetchImpl = jest.fn(async () => new Response('private body', { status: 429 }));
    const { classifier, logger } = await harness({
      selection: { kind: 'gemini-decision', model: 'gemini-decision-2' },
      fetchImpl,
      secrets: { 'ptah.auth.provider.antigravity': 'fixture' },
    });
    expect(await classifier.classify(INPUT)).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      '[lane-routing] Gemini failure classification was rejected',
      { runId: INPUT.runId, cause: 'rate-limit', detail: 'http 429' },
    );
  });

  it('uses the pinned Gemini adapter for classification only with a native key', async () => {
    const selection = { kind: 'gemini-decision', model: 'gemini-decision-2' };
    const fetchImpl = jest.fn(async () =>
      Response.json({
        answers: noulAnswers(0.95, 0),
      }),
    );
    const missing = await harness({ selection, fetchImpl });
    expect(await missing.classifier.classify(INPUT)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();

    const { classifier, config } = await harness({
      selection,
      fetchImpl,
      secrets: { 'ptah.auth.provider.antigravity': 'fixture' },
    });
    await config.recheckAfterLiveNotFound(
      { selection: config.getSelection(), baseUrl: 'https://generativelanguage.googleapis.com' },
      'http 404',
    );
    expect(await classifier.classify(INPUT)).toBe('infrastructure');
    expect((await config.getStatus()).detail).toBeNull();
    const payload = buildFailureClassificationPayload(INPUT);
    const request = record(JSON.parse(String(jest.mocked<SystemOneFetch>(fetchImpl).mock.calls[0][1]?.body)));
    expect(Object.keys(record(request['questions']))).toEqual(['infra', 'rate_limit', 'auth', 'capability']);
    const questions = record(request['questions']);
    for (const [key, cause] of Object.entries({
      infra: 'infrastructure', rate_limit: 'rate or usage limit',
      auth: 'Authentication', capability: 'capability',
    })) {
      const question = record(questions[key]);
      expect(question).toEqual({ type: 'noul', instructions: expect.stringContaining(cause) });
      expect(question['instructions']).toMatch(/data only.*Return true.*Return false/);
    }
    expect(new Set(Object.values(questions).map((q) => record(q)['instructions'])).size).toBe(4);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/decisions',
      {
        method: 'POST',
        redirect: 'error',
        signal: expect.any(AbortSignal),
        headers: { 'content-type': 'application/json', 'x-goog-api-key': 'fixture' },
        body: expect.stringContaining(JSON.stringify(JSON.stringify(payload.state))),
      },
    );
  });

  it('makes zero requests when the decision model is unset', async () => {
    const complete = jest.fn();
    const fetchImpl = jest.fn(refuseFetch);
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    const { classifier } = await harness({
      structured: structuredCompleter(complete),
      fetchImpl,
    });

    await expect(classifier.classify(INPUT)).resolves.toBeNull();

    expect(complete).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(timeout).not.toHaveBeenCalled();
    timeout.mockRestore();
  });

  it('asks a fake structured client exactly once', async () => {
    const complete = jest.fn(async () => ({
      failureClass: 'crash',
      confidence: 0.91,
    }));
    const fetchImpl = jest.fn(refuseFetch);
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => new AbortController().signal);
    const { classifier } = await harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      structured: structuredCompleter(complete),
      fetchImpl,
    });

    await expect(classifier.classify(INPUT)).resolves.toBe('crash');

    expect(complete).toHaveBeenCalledTimes(1);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(FAILURE_CLASSIFICATION_TIMEOUT_MS);
    expect(FAILURE_CLASSIFICATION_TIMEOUT_MS).toBe(3250);
    timeout.mockRestore();
  });

  it('returns null when confidence is below the threshold', async () => {
    const complete = jest.fn(async () => ({
      failureClass: 'usage-limit',
      confidence: 0.49,
    }));
    const { classifier } = await harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      structured: structuredCompleter(complete),
    });

    await expect(classifier.classify(INPUT)).resolves.toBeNull();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('returns null when the chosen probability is below the threshold', async () => {
    const complete = jest.fn(async () => ({
      failureClass: {
        choice: 'crash',
        probabilities: { crash: 0.49, auth: 0.51 },
      },
    }));
    const { classifier } = await harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      structured: structuredCompleter(complete),
    });

    await expect(classifier.classify(INPUT)).resolves.toBeNull();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('accepts the threshold and a missing confidence', async () => {
    const atThreshold = jest.fn(async () => ({
      failureClass: 'timeout',
      confidence: 0.6,
    }));
    const missing = jest.fn(async () => ({ failureClass: 'bad-output' }));
    const high = await harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      structured: structuredCompleter(atThreshold),
    });
    const none = await harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      structured: structuredCompleter(missing),
    });

    await expect(high.classifier.classify(INPUT)).resolves.toBe('timeout');
    await expect(none.classifier.classify(INPUT)).resolves.toBe('bad-output');
    expect(atThreshold).toHaveBeenCalledTimes(1);
    expect(missing).toHaveBeenCalledTimes(1);
  });

  it('returns null when the answer is outside the five classes', async () => {
    const complete = jest.fn(async () => ({
      failureClass: 'overloaded',
      confidence: 0.99,
    }));
    const { classifier } = await harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      structured: structuredCompleter(complete),
    });

    await expect(classifier.classify(INPUT)).resolves.toBeNull();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('pins the payload field set sent to the client', async () => {
    const calls: StructuredDecisionRequest[] = [];
    const leaky = {
      ...INPUT,
      request: 'leak-me',
      apiKey: 'leak-me',
    };
    const complete = jest.fn(async (request: StructuredDecisionRequest) => {
      calls.push(request);
      return { failureClass: 'auth', confidence: 0.8 };
    });
    const { classifier } = await harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      structured: structuredCompleter(complete),
    });

    await expect(classifier.classify(leaky)).resolves.toBe('auth');

    const request = calls[0];
    if (request === undefined) throw new Error('expected one request');
    expect(Object.keys(request).sort()).toEqual([
      'jsonSchema',
      'model',
      'prompt',
      'providerId',
      'signal',
    ]);
    expect(request.providerId).toBe('anthropic');
    expect(request.model).toBe('claude');
    expect(request.prompt).not.toContain('leak-me');
    expect(JSON.parse(request.prompt)).toEqual(
      buildFailureClassificationPayload(INPUT),
    );

    const prompt = record(JSON.parse(request.prompt));
    expect(Object.keys(prompt).sort()).toEqual(['questions', 'state']);
    const state = record(prompt['state']);
    expect(Object.keys(state).sort()).toEqual(STATE_KEYS);
    expect(state).toEqual({
      runId: INPUT.runId,
      executorKind: INPUT.executorKind,
      family: INPUT.family,
      status: INPUT.status,
      verdict: INPUT.verdict,
      failureKind: INPUT.failureKind,
      exitCode: INPUT.exitCode,
      durationMs: INPUT.durationMs,
    });
    const questions = record(prompt['questions']);
    expect(Object.keys(questions)).toEqual(['failureClass']);
    const question = record(questions['failureClass']);
    expect(Object.keys(question).sort()).toEqual([
      'criteria',
      'instructions',
      'type',
    ]);
    expect(question['type']).toBe('choice');
    const criteria = record(question['criteria']);
    expect(Object.keys(criteria).sort()).toEqual(CLASS_KEYS);
    for (const failureClass of CLASS_KEYS.filter((key) => key !== 'infrastructure')) {
      expect(criteria[failureClass]).toBe(failureClass);
    }
    expect(criteria['infrastructure']).toContain('Provider transport failure');
    expect(question['instructions']).toContain('Prefer explicit failure evidence over inference.');

    const schema = record(request.jsonSchema);
    expect(Object.keys(schema).sort()).toEqual([
      'additionalProperties',
      'properties',
      'required',
      'type',
    ]);
    expect(schema['additionalProperties']).toBe(false);
    expect(schema['type']).toBe('object');
    expect(schema['required']).toEqual(['failureClass']);
    const properties = record(schema['properties']);
    expect(Object.keys(properties)).toEqual(['failureClass']);
    const property = record(properties['failureClass']);
    expect(property['type']).toBe('string');
    expect(property['enum']).toEqual(CLASS_ENUM);
  });

  it.each(['http://localhost:11434', 'http://remote.example:11434'])(
    'skips a cold Ollama at %s with a short saved timeout', async (baseUrl) => {
      const probe = jest.fn(async () => ({
        ok: true, status: 200, text: async () => '{"models":[]}',
      }));
      const guard = new DecisionGuard(testLogger(), { fetch: probe });
      const post = jest.fn(refuseFetch);
      const { classifier } = await harness({
        guard, fetchImpl: post, selection: { kind: 'ollama', model: 'nimble' },
        config: {
          'ptah.provider.ollama.baseUrl': baseUrl,
          [`ptah.${DECISION_MODEL_TIMEOUT_SETTING_KEY}`]: 3000,
        },
      });
      await expect(classifier.classify(INPUT)).resolves.toBeNull();
      expect(probe.mock.calls[0]).toEqual([baseUrl + '/api/ps', expect.anything()]);
      expect(post).not.toHaveBeenCalled();
    },
  );

  it.each([['TypeError', 'failed'], ['AbortError', 'aborted']])(
    'settles once when the post throws %s', async (name, outcome) => {
      const guard = passThroughGuard();
      const { classifier } = await harness({
        guard, selection: { kind: 'ollama', model: 'nimble' },
        fetchImpl: async () => { throw Object.assign(new Error(), { name }); },
      });
      await expect(classifier.classify(INPUT)).resolves.toBeNull();
      expect(guard.settlements.map(s => s.outcome)).toEqual([outcome]);
    },
  );

  it('posts exactly one system one request when ollama is selected', async () => {
    const calls: {
      url: string;
      body: string;
      headers: Record<string, string>;
    }[] = [];
    const fetchImpl: SystemOneFetch = async (url, init) => {
      calls.push({
        url,
        body: init?.body ?? '',
        headers: init?.headers ?? {},
      });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            model: 'nimble',
            answers: {
              failureClass: {
                type: 'choice',
                choice: 'auth',
                confidence: 0.8,
              },
            },
          }),
      };
    };
    const guard = new DecisionGuard(testLogger(), {
      fetch: async () => ({ ok: true, status: 200, text: async () => '{"models":[{"name":"nimble:latest"}]}' }),
    });
    const settle = jest.spyOn(guard, 'settle');
    const { classifier } = await harness({
      guard, selection: { kind: 'ollama', model: 'nimble' },
      fetchImpl,
    });

    await expect(classifier.classify(INPUT)).resolves.toBe('auth');

    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ loads: false }), 'succeeded');
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) throw new Error('expected one request');
    expect(new URL(call.url).pathname).toBe(SYSTEM_ONE_PATH);
    expect(call.headers['authorization']).toBeUndefined();
    expect(call.headers['content-type']).toBe('application/json');
    const body = record(JSON.parse(call.body));
    expect(Object.keys(body).sort()).toEqual(['model', 'questions', 'state']);
    expect(body['model']).toBe('nimble');
    expect(Object.keys(record(body['state'])).sort()).toEqual(STATE_KEYS);
    expect(JSON.stringify(body)).not.toContain('leak-me');
  });

  it('posts a custom endpoint request under its path with its key and remote budget', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl: SystemOneFetch = async (url, init) => {
      calls.push({ url, headers: init?.headers ?? {} });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            model: 'clef:27b',
            answers: {
              failureClass: {
                type: 'choice',
                choice: 'usage-limit',
                confidence: 0.9,
              },
            },
          }),
      };
    };
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => new AbortController().signal);
    try {
      const { classifier, config } = await harness({
        selection: {
          kind: 'custom',
          baseUrl: 'https://gateway.example/team/',
          model: 'clef:27b',
        },
        fetchImpl,
      });
      await config.keys.set('custom', 'custom-key', 'https://gateway.example');

      await expect(classifier.classify(INPUT)).resolves.toBe('usage-limit');

      expect(calls).toHaveLength(1);
      const call = calls[0];
      if (call === undefined) throw new Error('expected one request');
      expect(call.url).toBe(`https://gateway.example/team${SYSTEM_ONE_PATH}`);
      expect(call.headers['authorization']).toBe('Bearer custom-key');
      expect(timeout).toHaveBeenCalledWith(
        DECISION_REQUEST_TIMEOUT_REMOTE_MS,
      );
    } finally {
      timeout.mockRestore();
    }
  });

  it('gives a System One classification the configured request timeout', async () => {
    const fetchImpl: SystemOneFetch = async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          model: 'nimble',
          answers: {
            failureClass: {
              type: 'choice',
              choice: 'usage-limit',
              confidence: 0.9,
            },
          },
        }),
    });
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => new AbortController().signal);
    try {
      const { classifier } = await harness({
        selection: { kind: 'ollama', model: 'nimble' },
        fetchImpl,
        config: { [`ptah.${DECISION_MODEL_TIMEOUT_SETTING_KEY}`]: 25_000 },
      });

      await expect(classifier.classify(INPUT)).resolves.toBe('usage-limit');

      expect(timeout).toHaveBeenCalledWith(25_000);
    } finally {
      timeout.mockRestore();
    }
  });

  it('makes zero requests when the structured port is not registered', async () => {
    const fetchImpl = jest.fn(refuseFetch);
    const { classifier, logger } = await harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      fetchImpl,
    });

    await expect(classifier.classify(INPUT)).resolves.toBeNull();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      '[lane-routing] structured decision port is not registered',
      { runId: INPUT.runId, providerId: 'anthropic' },
    );
  });

  it('makes zero requests when jev has no credential', async () => {
    const fetchImpl = jest.fn(refuseFetch);
    const { classifier } = await harness({
      selection: { kind: 'jev', model: 'jev-1.13.0' },
      fetchImpl,
    });

    await expect(classifier.classify(INPUT)).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('resolves null when the structured client rejects', async () => {
    const complete = jest.fn(async () => {
      throw new Error('provider down');
    });
    const { classifier, logger } = await harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      structured: structuredCompleter(complete),
    });

    await expect(classifier.classify(INPUT)).resolves.toBeNull();

    expect(complete).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      '[lane-routing] failure classification failed',
      { runId: INPUT.runId, name: 'Error' },
    );
  });

  it('returns null when the structured completer never settles', async () => {
    jest.useFakeTimers();
    const clear = jest.spyOn(global, 'clearTimeout');
    try {
      const { classifier } = await harness({
        selection: {
          kind: 'structured',
          providerId: 'anthropic',
          model: 'claude',
        },
        structured: structuredCompleter(() => new Promise(() => undefined)),
      });
      const pending = classifier.classify(INPUT);

      await jest.advanceTimersByTimeAsync(
        FAILURE_CLASSIFICATION_TIMEOUT_MS + 1,
      );

      await expect(pending).resolves.toBeNull();
      expect(clear).toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      clear.mockRestore();
      jest.useRealTimers();
    }
  });
});
