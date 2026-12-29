import {
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import { DECISION_REQUEST_TIMEOUT_REMOTE_MS } from '../routing-constants';
import { passThroughGuard } from './__fixtures__/pass-through-guard';
import { DecisionCaller } from './decision-caller';
import { DecisionModelConfig } from './decision-model.config';
import { DecisionModelSelectionSchema } from './decision-model.types';
import { SystemOneClient, type SystemOneFetch } from './system-one.client';

const selection = {
  kind: 'gemini-decision',
  model: 'gemini-decision-2',
} as const;
const slot = 'ptah.auth.provider.antigravity';
const baseUrl = 'https://generativelanguage.googleapis.com';
const target = {
  baseUrl,
  transport: selection.kind,
  model: selection.model,
  apiKey: 'fixture',
};
const payload = {
  state: { request: 'test "input"', availableExecutors: {}, pastOutcomes: {} },
  questions: {
    phase_a: {
      type: 'choice' as const,
      instructions: 'Choose',
      criteria: { a: 'Alpha', b: 'Beta' },
    },
  },
};
const choice = { type: 'choice', choice: 'b' };
const answer = {
  ...choice,
  probabilities: { a: 0.2, b: 0.8 },
  confidence: 0.8,
};
/** Gemini's top probability, on the System One scale: (2 * 0.8 - 1) / (2 - 1). */
const routed = { ...answer, confidence: expect.closeTo(0.6) };

function response(body: unknown, status = 200) {
  return jest.fn<ReturnType<SystemOneFetch>, Parameters<SystemOneFetch>>(
    async () => Response.json(body, { status }),
  );
}

function setup() {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const secrets = createMockSecretStorage();
  const guard = passThroughGuard();
  const fetch = response({});
  const workspace = createMockWorkspaceProvider();
  const storage = createMockStateStorage();
  const restart = () =>
    new DecisionModelConfig(
      workspace,
      secrets,
      storage,
      logger,
      undefined,
      { fetch },
      guard,
    );
  const config = restart();
  const caller = new DecisionCaller({ config, logger, guard });
  return { config, caller, secrets, restart, fetch };
}

describe('Gemini Decision', () => {
  it.each([
    { baseUrl: 'https://other.example' },
    { apiKey: 'fixture' },
    { model: 'other' },
    { model: undefined },
  ])('rejects overrides %j', (override) => {
    expect(
      DecisionModelSelectionSchema.safeParse({ ...selection, ...override })
        .success,
    ).toBe(false);
  });

  it.each(['bad\rkey', 'bad\n', '\tkey', 'bad\u0000key', 'bad\u007fkey'])(
    'treats control characters in the stored key as missing %#',
    async (key) => {
      const h = setup();
      await h.config.setSelection(selection);
      await h.secrets.store(slot, key);
      expect(await h.config.getStatus()).toMatchObject({
        state: 'no-credential',
      });
      expect(await h.caller.openCaller()).toMatchObject({
        kind: 'blocked',
        cause: 'auth',
      });
      expect(h.fetch).not.toHaveBeenCalled();
    },
  );

  it('forgets failures on key rotation, removal or a subsequent success', async () => {
    const h = setup();
    await h.config.setSelection(selection);
    await h.secrets.store(slot, 'first');
    const fail = () =>
      h.config.recheckAfterLiveNotFound({ selection, baseUrl }, 'http 401');
    expect((await fail()).detail).toBe('last call failed: http 401');
    expect((await h.config.getStatus()).detail).toBe(
      'last call failed: http 401',
    );
    await h.secrets.store(slot, 'second');
    expect((await h.config.getStatus()).detail).toBeNull();
    await fail();
    await h.secrets.delete(slot);
    expect((await h.config.getStatus()).state).toBe('no-credential');
    await h.secrets.store(slot, 'second');
    expect((await h.config.getStatus()).detail).toBeNull();
    await fail();
    await h.caller.noteLive(await h.caller.openCaller(), {
      sent: true,
      succeeded: true,
      notFoundDetail: null,
    });
    expect((await h.config.getStatus()).detail).toBeNull();
  });

  it('persists only the selection and reads the native key on each resolution without probing', async () => {
    const h = setup();
    await h.config.setSelection(selection);
    expect(h.restart().getSelection()).toEqual(selection);
    expect(await h.caller.openCaller()).toMatchObject({
      kind: 'blocked',
      cause: 'auth',
    });
    expect(await h.config.getStatus()).toMatchObject({
      locality: 'remote',
      state: 'no-credential',
      routingStatus: { kind: 'unavailable' },
    });
    await h.secrets.store(slot, '  fixture  ');
    const row = await h.config.getStatus();
    expect(row).toMatchObject({
      selection,
      state: 'ready',
      reportsConfidence: true,
      routingStatus: { kind: 'configured' },
    });
    expect(row).not.toHaveProperty('apiKeyStored');
    expect(JSON.stringify(row)).not.toContain('fixture');
    const opened = await h.caller.openCaller();
    expect(opened).toMatchObject({
      kind: 'system-one',
      provider: selection.kind,
      target: {
        ...target,
        locality: 'remote',
        probe: 'none',
        timeoutMs: DECISION_REQUEST_TIMEOUT_REMOTE_MS,
      },
    });
    await h.secrets.store(slot, 'rotated');
    expect(await h.config.resolveSystemOneTarget()).toMatchObject({
      apiKey: 'rotated',
    });
    await h.secrets.delete(slot);
    expect(await h.caller.openCaller()).toMatchObject({
      kind: 'blocked',
      cause: 'auth',
    });
    h.secrets.get.mockRejectedValue(new Error('fixture'));
    expect(await h.config.getStatus()).toMatchObject({
      state: 'unreachable',
      routingStatus: { kind: 'unknown' },
    });
    expect(await h.caller.openCaller()).toMatchObject({
      kind: 'blocked',
      cause: 'unreachable',
    });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('dispatches a pinned choice POST, preserving the caller budget and response evidence', async () => {
    const h = setup();
    await h.config.setSelection(selection);
    await h.secrets.store(slot, 'fixture');
    const answers = { phase_a: answer };
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        answers,
        usage: {
          total_input_tokens: 12,
          total_output_tokens: 0,
          total_tokens: 12,
        },
      }),
    );
    const controller = new AbortController();
    const timer = jest.spyOn(AbortSignal, 'timeout');
    try {
      const dispatch = h.caller.dispatchFor(await h.caller.openCaller(), {
        signal: controller.signal,
        remainingMs: () => 135,
      });
      if (dispatch.kind !== 'system-one') throw new Error('missing dispatch');
      expect(await dispatch.caller.decide(payload)).toEqual({
        ok: true,
        result: {
          model: target.model,
          answers: { phase_a: routed },
          usage: { input_tokens: 12, output_tokens: 0 },
        },
      });
      expect(timer).toHaveBeenCalledWith(135);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledWith(baseUrl + '/v1beta/decisions', {
        method: 'POST',
        redirect: 'error',
        signal: expect.any(AbortSignal),
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': 'fixture',
        },
        body: JSON.stringify({
          model: target.model,
          input: JSON.stringify(payload.state),
          questions: payload.questions,
        }),
      });
      controller.abort();
      expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    } finally {
      fetch.mockRestore();
      timer.mockRestore();
    }
  });

  it('omits unreported confidence even when probabilities are present', async () => {
    const answers = {
      phase_a: { ...choice, probabilities: answer.probabilities },
    };
    const client = new SystemOneClient(target, {
      fetch: response({ answers }),
    });
    expect(await client.decide(payload)).toEqual({
      ok: true,
      result: { model: target.model, answers },
    });
  });

  it.each([
    {
      answers: { phase_a: answer },
      prompt_feedback: { block_reason: 'safety' },
    },
    { answers: {} },
    { answers: { wrong: choice } },
    { answers: { phase_a: { ...choice, choice: 'unknown' } } },
    { answers: { phase_a: choice }, usage: { input_tokens: 42 } },
  ])(
    'fails closed without retry on invalid or blocked responses %#',
    async (body) => {
      const fetch = response(body);
      expect(
        await new SystemOneClient(target, { fetch }).decide(payload),
      ).toMatchObject({
        ok: false,
        cause: 'bad-output',
        notFound: false,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('accepts provider extensions without forwarding them into routing', async () => {
    const fetch = response({
      answers: { phase_a: { ...answer, legend: {}, future_field: true } },
    });
    expect(
      await new SystemOneClient(target, { fetch }).decide(payload),
    ).toEqual({
      ok: true,
      result: { model: target.model, answers: { phase_a: routed } },
    });
  });

  it.each([
    { choice: 'b' },
    { ...choice, confidence: 2 },
    { ...answer, confidence: 'invalid' },
    { ...answer, confidence: 0.6 },
    { ...answer, probabilities: { b: 0.8 } },
    { ...answer, probabilities: { a: 0.3, b: 0.4 } },
    { ...answer, probabilities: { a: 0.9, b: 0.1 } },
    { ...answer, probabilities: { a: -1, b: 2 } },
    { ...answer, probabilities: { c: 0.2, b: 0.8 } },
  ])(
    'retains an offered choice without unreliable evidence %#',
    async (raw) => {
      const fetch = response({ answers: { phase_a: raw } });
      expect(
        await new SystemOneClient(target, { fetch }).decide(payload),
      ).toEqual({
        ok: true,
        result: { model: target.model, answers: { phase_a: choice } },
      });
    },
  );

  it('cancels an oversized success stream before parsing', async () => {
    const cancel = jest.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
      },
      cancel,
    });
    const fetch = async () => new Response(body);
    expect(
      await new SystemOneClient(target, { fetch }).decide(payload),
    ).toMatchObject({
      cause: 'bad-output',
      detail: 'Gemini response too large',
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('returns a rate-limit failure without buffering the error or retrying', async () => {
    const text = jest.fn();
    const cancel = jest.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const fetch = jest.fn(async () => ({ status: 429, ok: false, body, text }));
    expect(
      await new SystemOneClient(target, { fetch }).decide(payload),
    ).toEqual({
      ok: false,
      cause: 'rate-limit',
      detail: 'http 429',
      notFound: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(text).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it.each([302, 400, 401, 403, 404, 500, 503])(
    'handles HTTP %i without probing or echoing provider text',
    async (status) => {
      const fetch = response({ error: { code: 'fixture' } }, status);
      expect(
        await new SystemOneClient(target, { fetch }).decide(payload),
      ).toEqual({
        ok: false,
        cause: [401, 403].includes(status) ? 'auth' : 'provider-error',
        notFound: false,
        detail: 'http ' + status,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('blocks foreign targets, absent keys, expired budgets and oversized bodies before fetch', async () => {
    const fetch = response({});
    for (const override of [
      { baseUrl: baseUrl + '.example' },
      { apiKey: '' },
      { timeoutMs: 0 },
    ]) {
      expect(
        (
          await new SystemOneClient(
            { ...target, ...override },
            { fetch },
          ).decide(payload)
        ).ok,
      ).toBe(false);
    }
    expect(
      await new SystemOneClient(target, { fetch }).decide({
        ...payload,
        state: { ...payload.state, request: '"'.repeat(20000) },
      }),
    ).toMatchObject({ cause: 'payload-too-large' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports deadline expiry without exposing transport error text', async () => {
    const fetch: SystemOneFetch = async (_url, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error('expected a deadline');
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      throw new Error('fixture');
    };
    const client = new SystemOneClient({ ...target, timeoutMs: 5 }, { fetch });
    expect(await client.decide(payload)).toEqual({
      ok: false,
      cause: 'timeout',
      detail: 'request timed out after 5 ms',
      notFound: false,
    });
  });

  it.each(['invalid.id', 'x'.repeat(65)])(
    'rejects invalid question %s before POST',
    async (id) => {
      const fetch = response({});
      const client = new SystemOneClient(target, { fetch });
      expect(
        await client.decide({
          ...payload,
          questions: { [id]: payload.questions.phase_a },
        }),
      ).toMatchObject({
        ok: false,
        cause: 'bad-output',
        detail: 'invalid Gemini questions',
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('allows 255 options and rejects 256', async () => {
    const fetch = response({ answers: { phase_a: choice } });
    const client = new SystemOneClient(target, { fetch });
    const criteria: Record<string, string> = { b: 'Beta' };
    for (let i = 0; i < 254; ++i) criteria['o' + i] = 'option';
    const questions = { phase_a: { ...payload.questions.phase_a, criteria } };
    expect((await client.decide({ ...payload, questions })).ok).toBe(true);
    criteria['extra'] = 'extra';
    expect((await client.decide({ ...payload, questions })).ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
