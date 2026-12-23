import 'reflect-metadata';
import { InternalQueryQueueTimeoutError } from '../errors/internal-query-queue-timeout.error';
import type { OneShotRunInput, SdkQueryRunner } from '../helpers/sdk-query-runner.service';
import { InternalQueryService } from '../internal-query/internal-query.service';
import type { InternalQueryConfig } from '../internal-query/internal-query.types';
import type { SDKMessage } from '../types/sdk-types/claude-sdk.types';
import { BackgroundRunOwner } from './background-run-owner';
import { BackgroundRunError } from './background-run.errors';
import type { BackgroundRunRequest, BackgroundRunTarget } from './background-run.types';
import { SdkBackgroundRunner } from './sdk-background-runner';

const target: BackgroundRunTarget = Object.freeze({
  providerId: 'openrouter', model: 'requested-model', runtime: 'claude-sdk',
  scope: 'mainAgent', modelSource: 'workspace', authSource: 'inherited-workspace',
  auth: Object.freeze({ providerId: 'openrouter', env: Object.freeze({}) }),
});
const schema = { type: 'object', properties: { title: { type: 'string' } } };
const pair = { provider: 'openrouter', model: 'submitted-model' };

function request(overrides: Partial<BackgroundRunRequest> = {}): BackgroundRunRequest {
  return {
    role: 'memory-curator',
    providerId: '',
    model: '',
    scope: 'mainAgent',
    workspaceRoot: '/workspace',
    cwd: '/workspace/project',
    prompt: 'Read the workspace.',
    systemPrompt: 'Use the relevant data.',
    mcp: { running: true, port: 51820 },
    maxTurns: 6,
    maxCorrections: 0,
    maxToolEvents: 10,
    timeoutMs: 10_000,
    signal: new AbortController().signal,
    ...overrides,
    ...(overrides.toolPolicy === 'none'
      ? { toolPolicy: 'none', ptahMcp: 'off' }
      : { toolPolicy: 'default', ptahMcp: overrides.ptahMcp ?? 'optional' }),
  };
}

function assistant(text: string) {
  return { type: 'assistant', message: { content: [{ type: 'text', text }] } };
}

function result(json?: unknown) {
  return {
    type: 'result', subtype: 'success', is_error: false, structured_output: json,
    usage: { input_tokens: 4, output_tokens: 2 },
  };
}

function harness(messages: unknown[] = [assistant('draft'), assistant('final answer'), result()]) {
  const returned = jest.fn();
  const close = jest.fn();
  const nextStream = () => (async function* () {
    try {
      for (const message of messages) yield message as SDKMessage;
      throw new Error('Consumed past the terminal SDK message.');
    } finally {
      returned();
    }
  })();
  const runOneShot = jest.fn(async (input: OneShotRunInput) => {
    input.assertAmbientProviderCurrent?.();
    input.onProviderSubmit?.(pair);
    return { stream: nextStream(), close, abort: jest.fn() };
  });
  const service = new InternalQueryService({ runOneShot } as unknown as SdkQueryRunner);
  const execute = jest.spyOn(service, 'execute');
  const runner = new SdkBackgroundRunner(service);
  const run = async (input: BackgroundRunRequest, resolved = target) => {
    const owner = new BackgroundRunOwner(input);
    try {
      return await runner.run(input, resolved, owner);
    } finally {
      await owner.settle();
    }
  };
  return { run, runner, service, runOneShot, execute, returned, close };
}

describe('SdkBackgroundRunner', () => {
  it('matches the curator SDK config, forwards the receipt, and releases the real query slot', async () => {
    const { run, service, execute, returned, close } = harness();
    const onProviderSubmit = jest.fn();
    const dispatch = { component: 'memory-curator', laneId: 'memory-curator', providerSource: 'ride-active' } as const;
    const input = request({ lane: 'memory-curator', dispatch, onProviderSubmit });
    await expect(run(input)).resolves.toMatchObject({
      text: 'final answer', providerId: pair.provider, model: pair.model, modelConfirmation: 'exact',
      target: { model: target.model },
    });
    const [config] = execute.mock.calls[0];
    const expected: InternalQueryConfig = {
      cwd: input.cwd, model: target.model, prompt: input.prompt, systemPromptAppend: input.systemPrompt,
      mcpServerRunning: true, mcpPort: 51820, maxTurns: 6, lane: 'memory-curator',
      abortController: config.abortController, auth: target.auth ?? undefined, dispatch,
    };
    const { onProviderSubmit: receipt, ...legacyConfig } = config;
    expect(legacyConfig).toStrictEqual(expected);
    expect(receipt).toEqual(expect.any(Function));
    expect(config.abortController).toBeInstanceOf(AbortController);
    expect(onProviderSubmit).toHaveBeenCalledWith(pair);
    expect(returned).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);

    const next = await service.execute({ ...expected, queueTimeoutMs: 50 });
    next.close();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('matches the former Enhancement text query with MCP on and off', async () => {
    const { run, execute } = harness();
    const input = request({ role: 'enhancement', maxTurns: 1, systemPrompt: undefined, lane: 'enhancement' });
    await expect(run(input)).resolves.toMatchObject({ text: 'draftfinal answer' });
    await expect(run({ ...input, mcp: { running: false } }, { ...target, auth: null }))
      .resolves.toMatchObject({ text: 'draftfinal answer' });

    const expected = {
      cwd: input.cwd, model: target.model, prompt: input.prompt, maxTurns: 1, lane: 'enhancement',
      abortController: expect.any(AbortController),
    };
    const [[{ onProviderSubmit: _attachedReceipt, ...attached }], [{ onProviderSubmit: _ambientReceipt, ...ambient }]] =
      execute.mock.calls;
    expect(attached).toStrictEqual({ ...expected, mcpServerRunning: true, mcpPort: 51820, auth: target.auth });
    expect(ambient).toStrictEqual({ ...expected, mcpServerRunning: false, auth: undefined });
  });

  it('forwards governorAdmitted to the internal query only when it is true', async () => {
    const { run, execute } = harness();
    await run(request({ lane: 'memory-curator', governorAdmitted: true }));
    await run(request({ lane: 'memory-curator', governorAdmitted: false }));
    await run(request({ lane: 'memory-curator' }));

    const [admitted, explicitFalse, unset] = execute.mock.calls.map(([config]) => config);
    expect(admitted.governorAdmitted).toBe(true);
    expect(explicitFalse).not.toHaveProperty('governorAdmitted');
    expect(unset).not.toHaveProperty('governorAdmitted');
  });

  it('does not forward governorAdmitted for a role other than the memory curator', async () => {
    const { run, execute } = harness();
    await run(
      request({ role: 'enhancement', maxTurns: 1, governorAdmitted: true }),
    );

    const [config] = execute.mock.calls.map(([call]) => call);
    expect(config).not.toHaveProperty('governorAdmitted');
  });

  it('honors an explicit Ptah MCP opt-out even when the server is running', async () => {
    const { run, runOneShot } = harness();
    await run(request({ ptahMcp: 'off' }));
    expect(runOneShot).toHaveBeenCalledWith(expect.objectContaining({
      mcpServerRunning: false, mcpPort: 51820,
    }));
  });

  it('rechecks a pinned ambient provider after acquiring the query slot', async () => {
    const { run, service, runOneShot } = harness();
    const slot = await service.execute({
      cwd: '/workspace', model: target.model, prompt: 'Hold the slot.', mcpServerRunning: false,
    });
    const onProviderSubmit = jest.fn();
    const assertAmbientProviderCurrent = jest.fn();
    const running = run(request({ onProviderSubmit, providerId: target.providerId }), {
      ...target, auth: null, authSource: 'pinned', assertAmbientProviderCurrent,
    });
    const rejected = expect(running).rejects.toMatchObject({
      cause: 'auth', code: 'active-provider-changed', providerId: target.providerId,
    });
    expect(runOneShot).toHaveBeenCalledTimes(1);
    expect(assertAmbientProviderCurrent).not.toHaveBeenCalled();
    assertAmbientProviderCurrent.mockImplementation(() => {
      throw new BackgroundRunError('auth', { code: 'active-provider-changed', providerId: target.providerId });
    });
    slot.close();
    await rejected;
    expect(assertAmbientProviderCurrent).toHaveBeenCalledTimes(1);
    expect(onProviderSubmit).not.toHaveBeenCalled();
  });

  it('keeps accumulated Enhancement text when a tool call hits the turn ceiling', async () => {
    const { run } = harness([
      assistant('first '),
      assistant('second'),
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool', name: 'Read' }] } },
      { type: 'result', subtype: 'error_max_turns', is_error: true },
    ]);
    const input = request({ role: 'enhancement', maxTurns: 1 });
    await expect(run(input)).resolves.toMatchObject({
      text: 'first second', hitTurnCeiling: true, toolCalls: [{ name: 'Read' }],
    });
  });

  it.each([
    ['error_max_turns', []],
    ['error_during_execution', [assistant('candidate text')]],
  ] as const)('returns a typed Enhancement failure for %s without usable output', async (subtype, messages) => {
    const { run, close } = harness([
      ...messages,
      { type: 'result', subtype, is_error: true, errors: ['private upstream detail'] },
    ]);
    await expect(run(request({ role: 'enhancement', maxTurns: 1 }))).rejects.toMatchObject({
      cause: 'unreachable', message: 'The background run could not reach or stop its runtime.',
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('forwards tools-off access and only retries when validation rejects an output', async () => {
    const messages = [result({ title: '' })];
    const { run, execute, close } = harness(messages);
    const decode = jest.fn()
      .mockImplementationOnce(() => {
        messages[0] = result({ title: 'Fixed' });
        return { ok: false };
      })
      .mockImplementationOnce(value => ({ ok: true, value }));
    const input = request({ toolPolicy: 'none', outputSchema: schema, decode, maxCorrections: 1 });
    await expect(run(input)).resolves.toMatchObject({ json: { title: 'Fixed' } });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0][0].outputFormat).toStrictEqual({ type: 'json_schema', schema });
    expect(execute.mock.calls[0][0].toolAccess).toBe('none');
    expect(execute.mock.calls[1][0].toolAccess).toBe('none');
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('does not return or emit an SDK network error reply as model text', async () => {
    const onEvent = jest.fn();
    const { run, close } = harness([
      { ...assistant('private upstream detail'), error: 'unknown' },
      { type: 'result', subtype: 'error_during_execution', is_error: true, api_error_status: 503 },
    ]);
    await expect(run(request({ onEvent }))).rejects.toMatchObject({
      cause: 'unreachable', code: 'sdk-network-http-5xx',
      message: 'The background run could not reach or stop its runtime.',
    });
    expect(JSON.stringify(onEvent.mock.calls)).not.toContain('private upstream detail');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('uses a safe network code for a thrown socket failure', async () => {
    const { run, execute } = harness();
    const socket = Object.assign(new Error('private upstream detail'), { code: 'ENOTFOUND' });
    execute.mockRejectedValueOnce(new Error('private request detail', { cause: socket }));
    const failure = run(request());
    await expect(failure).rejects.toMatchObject({
      cause: 'unreachable',
      code: 'sdk-network-dns',
      message: 'The background run could not reach or stop its runtime.',
    });
    await expect(failure).rejects.not.toHaveProperty('stack', expect.stringContaining('private upstream detail'));
  });

  it('classifies a queue-slot timeout without forwarding the SDK error or its cause', async () => {
    const { run, execute, runOneShot } = harness();
    const detail = 'private upstream detail';
    execute.mockRejectedValueOnce(new InternalQueryQueueTimeoutError(60_000, { cause: new Error(detail) }));
    await expect(run(request())).rejects.toMatchObject({
      cause: 'timeout', code: 'queue-slot-timeout', stage: 'start', message: 'The background run timed out.',
    });
    expect(runOneShot).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected SDK exceptions even when used without the router', async () => {
    const { run, execute } = harness();
    execute.mockRejectedValueOnce(new Error('private upstream detail'));
    await expect(run(request())).rejects.toMatchObject({
      cause: 'unreachable', code: 'sdk-query-failed',
      message: 'The background run could not reach or stop its runtime.',
    });
  });

  it('adopts and closes a query acquisition that completes after cancellation', async () => {
    const controller = new AbortController();
    const input = request({ signal: controller.signal });
    const owner = new BackgroundRunOwner(input);
    let started!: (config: InternalQueryConfig) => void;
    const acquiring = new Promise<InternalQueryConfig>(resolve => { started = resolve; });
    const close = jest.fn();
    const handle = { stream: (async function* () { yield result() as unknown as SDKMessage; })(), close, abort: jest.fn() };
    let finish!: (value: typeof handle) => void;
    const acquisition = new Promise<typeof handle>(resolve => { finish = resolve; });
    const runner = new SdkBackgroundRunner({ execute: config => { started(config); return acquisition; } });
    const run = runner.run(input, target, owner);
    const config = await acquiring;
    controller.abort();
    expect(config.abortController?.signal.aborted).toBe(true);
    const settlement = owner.settle();
    expect(close).not.toHaveBeenCalled();
    finish(handle);
    await expect(run).rejects.toMatchObject({ cause: 'cancelled' });
    await settlement;
    expect(close).toHaveBeenCalledTimes(1);
  });
});
