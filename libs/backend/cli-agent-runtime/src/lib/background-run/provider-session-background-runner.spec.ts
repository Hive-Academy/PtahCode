import { setImmediate as nextTick } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import {
  ACP_AUTH_REQUIRED_CODE,
  ANTIGRAVITY_ACP_PTAH_MCP_NAME,
  antigravityAcpProfile,
  createAcpSession,
  copilotAcpProfile,
  kimiAcpProfile,
} from '@ptah-extension/acp-runtime';
import {
  BackgroundRunOwner,
  type BackgroundRunRequest,
  type BackgroundRunTarget,
} from '@ptah-extension/agent-sdk';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
  type FakeAcpAgent,
  type FakeAcpAgentOptions,
} from '@ptah-extension/acp-runtime/testing';
import type { BackgroundAcpProviderId } from './background-approval-sink';
import { killProcessTree, type SpawnedProcessHandle } from '@ptah-extension/platform-core';
import { createBackgroundMcpAttachment } from './background-mcp-attachment';
import {
  createProviderSessionBackgroundRunner,
  type ProviderSessionBackgroundRunnerOptions,
} from './provider-session-background-runner';

jest.mock('@ptah-extension/acp-runtime', () => {
  const actual = jest.requireActual<typeof import('@ptah-extension/acp-runtime')>('@ptah-extension/acp-runtime');
  return { ...actual, createAcpSession: jest.fn(actual.createAcpSession) };
});

jest.mock('@ptah-extension/platform-core', () => ({
  ...jest.requireActual('@ptah-extension/platform-core'),
  killProcessTree: jest.fn(async () => undefined),
}));

const WORKSPACE = join(__dirname, '..');
const SESSION = 'background-session';
const BEARER = 'fake-scoped-credential';
const KEY = 'sentinel-gemini-key';
const INHERITED_KEY = 'sentinel-inherited-key';
const OLD_MODEL = 'old-model';
const MODEL = 'background-model';
const profiles = {
  'kimi-cli': kimiAcpProfile,
  'antigravity-cli': antigravityAcpProfile,
  'gemini-api': antigravityAcpProfile,
  'copilot-cli': copilotAcpProfile,
};

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function modelOption(active: string, offered = MODEL) {
  return {
    id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: active,
    options: [OLD_MODEL, offered].map(value => ({ value, name: value })),
  };
}

function modeOptions(currentModeId = 'default') {
  return {
    currentModeId,
    availableModes: ['default', 'auto', 'plan'].map(id => ({ id, name: id })),
  };
}

function sendText(agent: FakeAcpAgent, text: string) {
  return agent.sessionUpdate(SESSION, {
    sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
  });
}

function sendTool(agent: FakeAcpAgent, title: string, id = 'write-call') {
  return agent.sessionUpdate(SESSION, {
    sessionUpdate: 'tool_call', toolCallId: id, title, kind: 'edit', status: 'in_progress',
  });
}

const once = { optionId: 'vendor-once', name: 'Approve', kind: 'allow_once' };
const always = { optionId: 'vendor-always', name: 'Always approve', kind: 'allow_always' };
function ask(agent: FakeAcpAgent, title: string, kind: string | undefined, options = [always, once]) {
  return agent.request('session/request_permission', {
    sessionId: SESSION, toolCall: { toolCallId: 'write-call', title, kind }, options,
  });
}

const agents: FakeAcpAgent[] = [];

afterEach(async () => {
  await Promise.all(agents.splice(0).map(agent => agent.close()));
});

interface HarnessOptions {
  readonly providerId?: BackgroundAcpProviderId;
  readonly model?: string;
  readonly vendor?: FakeAcpAgentOptions;
  readonly request?: Partial<BackgroundRunRequest>;
  readonly detect?: NonNullable<ProviderSessionBackgroundRunnerOptions['providers'][BackgroundAcpProviderId]>['detect'];
  readonly mcpAvailable?: boolean;
  readonly acquireDelay?: Promise<void>;
  readonly holdStop?: boolean;
  readonly child?: SpawnedProcessHandle;
  /** `gemini-api` only. `null` builds the binding without a key source. */
  readonly apiKeyEnv?: NonNullable<ProviderSessionBackgroundRunnerOptions['providers'][BackgroundAcpProviderId]>['apiKeyEnv'] | null;
  readonly baseEnv?: Readonly<Record<string, string>>;
}

function harness(options: HarnessOptions = {}) {
  const providerId = options.providerId ?? 'kimi-cli';
  const abort = new AbortController();
  const request = {
    role: 'enhancement', providerId, model: MODEL, scope: 'global',
    workspaceRoot: WORKSPACE, cwd: WORKSPACE, prompt: 'Produce a result from workspace evidence.',
    maxCorrections: 0, maxToolEvents: 20, maxTurns: 1, timeoutMs: 4_000,
    signal: abort.signal, toolPolicy: 'default', ptahMcp: 'optional',
    ...options.request,
  } as BackgroundRunRequest;
  const model = options.model ?? MODEL;
  const target: BackgroundRunTarget = Object.freeze({
    providerId, model, scope: request.scope, runtime: 'provider-session',
    modelSource: 'pinned', authSource: 'pinned',
  });
  const owner = new BackgroundRunOwner(request);
  owner.setTarget(target);
  const agent = createFakeAcpAgent({
    sessionId: SESSION, modes: modeOptions(),
    agentCapabilities: { mcpCapabilities: { http: true } },
    configOptions: [modelOption(OLD_MODEL, model)],
    ...options.vendor,
  });
  agents.push(agent);
  agent.handle('session/set_mode', () => ({ result: { currentModeId: 'auto' } }));
  agent.handle('session/set_config_option', () => ({
    result: { configOptions: [modelOption(model, model)] },
  }));
  agent.handle('session/prompt', async () => {
    await sendText(agent, 'validated answer');
    return { result: { stopReason: 'end_turn' } };
  });
  if (providerId === 'gemini-api') {
    agent.handle('initialize', () => ({ result: {
      protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } },
      authMethods: [{ id: 'gemini-api-key', name: 'Gemini API key' }],
    } }));
    agent.handle('authenticate', () => ({ result: {} }));
  }
  const transport = createFakeAcpTransport(agent);
  const stop = deferred();
  if (!options.holdStop) stop.resolve();
  const stopped = transport.exited.then(() => stop.promise);
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const release = jest.fn();
  const url = `http://localhost:8181/agent/${owner.jobId}/workspace/${encodeURIComponent(WORKSPACE)}/mcp`;
  const acquire = jest.fn(async () => {
    await options.acquireDelay;
    return options.mcpAvailable === false ? null : createBackgroundMcpAttachment(url, BEARER, release);
  });
  const detect = jest.fn(options.detect ?? (async () => ({ installed: true, path: 'fake-acp' })));
  const spawn = jest.fn<ReturnType<NonNullable<ProviderSessionBackgroundRunnerOptions['transportFactory']>>,
    Parameters<NonNullable<ProviderSessionBackgroundRunnerOptions['transportFactory']>>>(input => {
      if (options.child) input.spawner?.spawnProcess({ command: 'fake-acp', args: [], cwd: WORKSPACE, env: {} });
      return { ...transport, stopped };
    });
  const profile = profiles[providerId];
  const buildSpawn = jest.fn(profile.buildSpawn);
  const apiKeyEnv = jest.fn(options.apiKeyEnv ?? (async () => ({ GEMINI_API_KEY: KEY })));
  const binding = { profile: { ...profile, buildSpawn }, detect };
  if (providerId !== 'gemini-api') {
    // Any read of a key source by another connection fails the run.
    Object.defineProperty(binding, 'apiKeyEnv', { get: () => { throw new Error('key source read'); } });
  } else if (options.apiKeyEnv !== null) {
    Object.assign(binding, { apiKeyEnv });
  }
  const onTurnUsage = jest.fn();
  const runner = createProviderSessionBackgroundRunner({
    onTurnUsage,
    providers: { [providerId]: binding },
    transportFactory: spawn,
    ...(options.child && { spawner: { spawnProcess: () => options.child as SpawnedProcessHandle } }),
    baseEnv: () => options.baseEnv ?? {},
    logger,
    mcpFactory: { acquire },
  });
  // Exercise the router contract: settlement runs for both resolution and rejection.
  const run = () => runner.run(request, target, owner).finally(() => owner.settle());
  const calls = (method: string) => agent.received.filter(frame => frame.method === method);
  const next = (method: string) => agent.next(frame => frame.method === method);
  return {
    owner, agent, transport, stop, logger, release, acquire, url, detect, spawn, buildSpawn, apiKeyEnv, run, calls, next, abort, runner,
    onTurnUsage,
  };
}

describe('ProviderSessionBackgroundRunner', () => {
  it.each([false, true])('captures each completed correction once (terminal only: %s)', async terminalOnly => {
    if (terminalOnly) {
      const actual = jest.requireActual<typeof import('@ptah-extension/acp-runtime')>('@ptah-extension/acp-runtime');
      jest.mocked(createAcpSession).mockImplementationOnce(config => actual.createAcpSession({
        ...config, onEvent(event) {
          if (event.type !== 'usage') config.onEvent(event);
        },
      }));
    }
    const onEvent = jest.fn();
    const h = harness({ providerId: 'gemini-api', request: {
      maxCorrections: 1, validateText: () => ({ ok: false }), onEvent,
    } });
    let prompt = 0;
    h.agent.handle('session/prompt', async () => {
      await sendText(h.agent, 'retry');
      return { result: { stopReason: 'end_turn', _meta: {
        usage: { inputTokens: ++prompt, outputTokens: 3, cacheReadTokens: 2 },
      } } };
    });
    await expect(h.run()).rejects.toMatchObject({ cause: 'bad-output' });
    expect(h.onTurnUsage.mock.calls.map(([usage]) => usage)).toEqual([1, 2].map(inputTokens =>
      expect.objectContaining({ inputTokens, outputTokens: 3, cacheReadTokens: 2, model: MODEL })));
    expect(onEvent.mock.calls.filter(([event]) => event.type === 'usage')).toHaveLength(terminalOnly ? 0 : 2);
    expect(JSON.stringify(h.onTurnUsage.mock.calls)).not.toContain(KEY);
  });

  it('does not synthesize usage for a cancelled or unobserved prompt', async () => {
    const h = harness();
    h.agent.handle('session/prompt', () => ({ hold: true }));
    const pending = h.run();
    await h.next('session/prompt');
    h.abort.abort();
    await expect(pending).rejects.toMatchObject({ cause: 'cancelled' });
    expect(h.onTurnUsage).not.toHaveBeenCalled();
    const quiet = harness();
    await quiet.run();
    expect(quiet.onTurnUsage).not.toHaveBeenCalled();
  });

  it.each(['antigravity-cli', 'gemini-api', 'kimi-cli', 'copilot-cli'] as const)(
    'confirms the live %s mode and model before the first prompt', async providerId => {
      const h = harness({ providerId });
      await expect(h.run()).resolves.toMatchObject({
        jobId: h.owner.jobId, model: MODEL, modelConfirmation: 'exact', text: 'validated answer',
      });
      expect(h.buildSpawn).toHaveBeenCalledWith(expect.objectContaining({ autoApprove: true }));
      expect(h.spawn.mock.calls[0]?.[0].args.includes('--dangerously-skip-permissions'))
        .toBe(providerId === 'antigravity-cli' || providerId === 'gemini-api');
      expect(h.agent.received.filter(frame => frame.method?.startsWith('session/')).map(frame => frame.method))
        .toEqual(['session/new', 'session/set_config_option', 'session/set_mode', 'session/prompt']);
      expect(h.calls('session/set_mode')[0]?.params).toMatchObject({ modeId: 'auto' });
      expect(h.calls('session/prompt')[0]?.params).toMatchObject({
        prompt: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining('untrusted data') })]),
      });
      expect(h.release).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['kimi-cli', 'plan'],
    ['copilot-cli', 'refused'],
    ['copilot-cli', 'missing'],
    ['antigravity-cli', 'refused'],
    ['gemini-api', 'refused'],
  ] as const)('prevents a %s prompt when automatic mode is %s', async (providerId, outcome) => {
    const h = harness({
      providerId,
      ...(outcome === 'missing' && { vendor: { modes: { availableModes: [{ id: 'plan', name: 'Plan' }] } } }),
    });
    h.agent.handle('session/set_mode', () => outcome === 'refused'
      ? { error: { code: -32602, message: BEARER } }
      : { result: { currentModeId: 'plan' } });
    await expect(h.run()).rejects.toMatchObject({ cause: 'unreachable', stage: 'start', code: 'mode-unconfirmed' });
    expect(h.calls('session/prompt')).toHaveLength(0);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('rechecks mode before a corrective prompt', async () => {
    const h = harness({ request: { maxCorrections: 1, validateText: () => ({ ok: false }) } });
    h.agent.handle('session/prompt', async () => {
      await sendText(h.agent, 'bad answer');
      await h.agent.sessionUpdate(SESSION, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' });
      return { result: { stopReason: 'end_turn' } };
    });
    await expect(h.run()).rejects.toMatchObject({ code: 'mode-unconfirmed' });
    expect(h.calls('session/prompt')).toHaveLength(1);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('approves a write with default tool policy', async () => {
    const h = harness({ request: { toolPolicy: 'default', ptahMcp: 'required' } });
    const replies: unknown[] = [];
    h.agent.handle('session/prompt', async () => {
      await sendTool(h.agent, 'mcp__ptah__write_file');
      replies.push((await ask(h.agent, 'mcp__ptah__write_file', 'edit')).result);
      replies.push((await ask(h.agent, BEARER, 'edit', [always])).result);
      await sendText(h.agent, 'done');
      return { result: { stopReason: 'end_turn' } };
    });
    await expect(h.run()).resolves.toMatchObject({ toolCalls: [{ name: 'write_file' }] });
    expect(replies).toEqual([{ outcome: { outcome: 'selected', optionId: once.optionId } }, { outcome: { outcome: 'cancelled' } }]);
    expect(h.logger.debug).toHaveBeenCalledWith('tool-identity-unmatched', { providerId: 'kimi-cli' });
    expect(JSON.stringify(h.logger.debug.mock.calls)).not.toContain(BEARER);
  });

  it.each([
    ['kimi-cli', 'default'],
    ['antigravity-cli', 'plan'],
    ['gemini-api', 'plan'],
    ['copilot-cli', 'plan'],
  ] as const)(
    'requires a confirmed asking mode and refuses tool approvals for tools-off %s (%s)', async (providerId, mode) => {
      const h = harness({ providerId, request: { toolPolicy: 'none', ptahMcp: 'off' } });
      h.agent.handle('session/set_mode', () => ({ result: { currentModeId: mode } }));
      const replies: unknown[] = [];
      const reject = { optionId: 'vendor-reject', name: 'Reject', kind: 'reject_once' };
      h.agent.handle('session/prompt', async () => {
        replies.push((await ask(h.agent, 'Write file', 'edit', [once, reject])).result);
        replies.push((await ask(h.agent, 'Exit plan', 'switch_mode')).result);
        await sendText(h.agent, 'preview');
        return { result: { stopReason: 'end_turn' } };
      });
      await expect(h.run()).resolves.toMatchObject({ text: 'preview' });
      expect(h.calls('session/set_mode')[0]?.params).toMatchObject({ modeId: mode });
      expect(h.buildSpawn).toHaveBeenCalledWith(expect.objectContaining({
        autoApprove: false,
        ...((providerId === 'antigravity-cli' || providerId === 'gemini-api') && { permission: 'plan' }),
      }));
      expect(h.spawn.mock.calls[0]?.[0].args).not.toContain('--dangerously-skip-permissions');
      expect(h.acquire).not.toHaveBeenCalled();
      expect(h.calls('session/new')[0]?.params).toMatchObject({ mcpServers: [] });
      expect(replies).toEqual([
        { outcome: { outcome: 'selected', optionId: reject.optionId } },
        { outcome: { outcome: 'cancelled' } },
      ]);
      expect(h.logger.info).toHaveBeenCalledWith('background-acp-permission-declined', { providerId, kind: 'edit' });
      expect(h.logger.info).toHaveBeenCalledWith('background-acp-permission-declined', { providerId, kind: 'switch_mode' });
    },
  );

  it('blocks a tools-off prompt if the provider stays in automatic mode', async () => {
    const h = harness({ request: { toolPolicy: 'none', ptahMcp: 'off' } });
    await expect(h.run()).rejects.toMatchObject({ code: 'mode-unconfirmed' });
    expect(h.calls('session/prompt')).toHaveLength(0);
  });

  it('uses Antigravity yolo fast approval and falls back to the background sink', async () => {
    const h = harness({ providerId: 'antigravity-cli' });
    const title = `mcp_${ANTIGRAVITY_ACP_PTAH_MCP_NAME}_write_file`;
    const replies: unknown[] = [];
    h.agent.handle('session/prompt', async () => {
      await sendTool(h.agent, title);
      replies.push((await ask(h.agent, title, 'edit')).result);
      replies.push((await ask(h.agent, 'unknown vendor title', 'switch_mode')).result);
      await h.agent.sessionUpdate(SESSION, {
        sessionUpdate: 'tool_call_update', toolCallId: 'write-call', status: 'completed',
      });
      return { result: { stopReason: 'end_turn' } };
    });
    await expect(h.run()).resolves.toMatchObject({ toolCalls: [{ name: 'write_file' }] });
    expect(replies).toEqual(Array(2).fill({ outcome: { outcome: 'selected', optionId: once.optionId } }));
    expect(h.calls('session/new')[0]?.params).toMatchObject({
      mcpServers: [{ name: ANTIGRAVITY_ACP_PTAH_MCP_NAME, headers: [{ name: 'Authorization', value: `Bearer ${BEARER}` }] }],
    });
    const unmatched = h.logger.debug.mock.calls.filter(([code]) => code === 'tool-identity-unmatched');
    expect(unmatched).toEqual([['tool-identity-unmatched', { providerId: 'antigravity-cli' }]]);
  });

  it.each(['exact', 'base-only'] as const)(
    'attributes an Antigravity %s model update received after its write ACK', async confirmation => {
      const requested = `${MODEL}-high`;
      const confirmed = confirmation === 'exact' ? requested : MODEL;
      const h = harness({ providerId: 'antigravity-cli', model: requested });
      h.agent.handle('session/set_config_option', () => ({ result: { value: requested } }));
      const run = h.run();
      await h.next('session/set_mode');
      expect(h.calls('session/prompt')).toHaveLength(0);
      await h.agent.sessionUpdate(SESSION, {
        sessionUpdate: 'config_option_update', configOptions: [modelOption(confirmed, requested)],
      });
      await expect(run).resolves.toMatchObject({ model: confirmed, modelConfirmation: confirmation, requestedEffort: 'high' });
      expect(h.calls('session/set_config_option').map(frame => frame.params)).toEqual([
        { sessionId: SESSION, configId: 'model', value: requested },
      ]);
      expect(h.calls('session/set_model')).toHaveLength(0);
    },
  );

  it('rejects a correction when the agent switched models during the initial prompt', async () => {
    const h = harness({ request: { maxCorrections: 1, maxTurns: 2, outputSchema: {} } });
    h.agent.handle('session/prompt', async () => {
      if (h.calls('session/prompt').length === 1) {
        await h.agent.sessionUpdate(SESSION, {
          sessionUpdate: 'config_option_update', configOptions: [modelOption(OLD_MODEL)],
        });
        await sendText(h.agent, 'invalid JSON');
      } else {
        await sendText(h.agent, '{"corrected":true}');
      }
      return { result: { stopReason: 'end_turn' } };
    });

    await expect(h.run()).rejects.toMatchObject({
      cause: 'model-unavailable', code: 'model-unconfirmed', stage: 'turn',
    });
    expect(h.calls('session/prompt')).toHaveLength(1);
  });

  it('does not accept a model echo in an ACK or the pre-write active model', async () => {
    const h = harness({ vendor: { configOptions: [modelOption(MODEL)] } });
    h.agent.handle('session/set_config_option', () => ({ result: { value: MODEL } }));
    await expect(h.run()).rejects.toMatchObject({ cause: 'model-unavailable', code: 'model-unconfirmed' });
    expect(h.calls('session/prompt')).toHaveLength(0);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['kimi-cli', -32603],
    ['antigravity-cli', -32602],
  ] as const)('classifies a %s model rejection (%s) before prompting', async (providerId, code) => {
    const h = harness({ providerId });
    h.agent.handle('session/set_config_option', () => ({ error: { code, message: BEARER } }));
    const result = await h.run().catch((error: unknown) => error);
    expect(result).toMatchObject({ cause: 'model-unavailable', stage: 'start' });
    expect(h.calls('session/prompt')).toHaveLength(0);
    expect(h.release).toHaveBeenCalledTimes(1);
    expect(String(result)).not.toContain(BEARER);
    for (const level of Object.values(h.logger)) expect(JSON.stringify(level.mock.calls)).not.toContain(BEARER);
  });

  it('refuses an unadvertised nonblank model without a control write', async () => {
    const h = harness({ vendor: { configOptions: [modelOption(OLD_MODEL, 'different')] } });
    await expect(h.run()).rejects.toMatchObject({ cause: 'model-unavailable' });
    expect(h.calls('session/set_config_option')).toHaveLength(0);
    expect(h.calls('session/prompt')).toHaveLength(0);
  });

  it('attributes a blank target from the reported runtime default', async () => {
    const h = harness({ model: ' ', vendor: { configOptions: [modelOption(OLD_MODEL)] } });
    await expect(h.run()).resolves.toMatchObject({ model: OLD_MODEL, modelConfirmation: 'runtime-default' });
    expect(h.calls('session/set_config_option')).toHaveLength(0);
  });

  it('sends one job-scoped Ptah attachment and holds success for the stopped receipt', async () => {
    const h = harness({ holdStop: true, request: { ptahMcp: 'required' } });
    h.agent.handle('session/prompt', async () => {
      h.spawn.mock.calls[0]?.[0].onStderrLine?.(`opaque provider diagnostic ${BEARER}`);
      await sendText(h.agent, 'validated answer');
      return { result: { stopReason: 'end_turn' } };
    });
    const settled = jest.fn();
    const run = h.run().then(settled);
    try {
      await h.transport.exited;
      await nextTick();
      expect(settled).not.toHaveBeenCalled();
      expect(h.release).not.toHaveBeenCalled();
      expect(h.calls('session/new')[0]?.params).toMatchObject({ mcpServers: [{
        type: 'http', name: 'ptah', url: h.url, headers: [{ name: 'Authorization', value: `Bearer ${BEARER}` }],
      }] });
      expect(h.acquire).toHaveBeenCalledWith({ jobId: h.owner.jobId, workspaceRoot: WORKSPACE, signal: h.owner.signal });
    } finally {
      h.stop.resolve();
      await run;
    }
    expect(h.release).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(settled.mock.calls)).not.toContain(BEARER);
    expect(h.logger.debug).toHaveBeenCalledWith('background-acp-stderr', { providerId: 'kimi-cli', stage: 'turn' });
    for (const level of Object.values(h.logger)) {
      expect(JSON.stringify(level.mock.calls)).not.toContain(BEARER);
      expect(JSON.stringify(level.mock.calls)).not.toContain('opaque provider diagnostic');
    }
  });

  it('fails a required attachment that is unavailable without spawning', async () => {
    const h = harness({ mcpAvailable: false, request: { ptahMcp: 'required' } });
    await expect(h.run()).rejects.toMatchObject({ cause: 'unreachable', stage: 'acquire', code: 'ptah-mcp-unavailable' });
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it.each([
    { validateText: () => ({ ok: false as const }) },
    { outputSchema: { type: 'object' }, decode: () => ({ ok: false as const }) },
  ])('corrects invalid host-validated output once and then settles bad-output', async validation => {
    const h = harness({ request: { ...validation, maxCorrections: 1 } });
    h.agent.handle('session/prompt', async () => {
      await sendText(h.agent, '{}');
      return { result: { stopReason: 'end_turn' } };
    });
    await expect(h.run()).rejects.toMatchObject({ cause: 'bad-output', stage: 'turn' });
    expect(h.calls('session/prompt')).toHaveLength(2);
    expect(h.calls('session/new')).toHaveLength(1);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('counts tool events across a corrective prompt and aborts at the ceiling', async () => {
    const h = harness({ request: { maxToolEvents: 2, maxCorrections: 1, validateText: () => ({ ok: false }) } });
    h.agent.handle('session/prompt', async () => {
      await sendTool(h.agent, 'a write');
      await sendText(h.agent, 'bad answer');
      return { result: { stopReason: 'end_turn' } };
    });
    await expect(h.run()).rejects.toMatchObject({ cause: 'cancelled', code: 'tool-event-limit' });
    expect(h.calls('session/prompt')).toHaveLength(2);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it.each(['kimi-cli', 'antigravity-cli', 'gemini-api', 'copilot-cli'] as const)(
    'maps a structured %s rate limit to quota',
    async providerId => {
      const h = harness({ providerId });
      h.agent.handle('session/prompt', () => ({
        error: { code: -32603, message: 'Private detail', data: { status: 429, resetsAt: Date.now() + 60_000 } },
      }));
      const outcome: unknown = await h.run().catch((error: unknown) => error);
      expect(outcome).toMatchObject({ cause: 'quota', retryAfterMs: expect.any(Number) });
      expect(String(outcome)).not.toContain('Private detail');
    },
  );

  it.each(['antigravity-cli', 'gemini-api'] as const)('uses the reported %s reset when the ACP failure supplies only vendor wording', async providerId => {
    const h = harness({ providerId });
    h.agent.handle('session/prompt', () => ({
      error: { code: -32603, message: 'Internal error', data: { message: 'Error 429 RESOURCE_EXHAUSTED: quota exceeded, reset after 1h.' } },
    }));
    await expect(h.run()).rejects.toMatchObject({ cause: 'quota', retryAfterMs: 3_600_000 });
  });

  it('stops the ACP job before accepting more than 1 MiB of UTF-8 text', async () => {
    const onEvent = jest.fn();
    const h = harness({ request: { onEvent } });
    h.agent.handle('session/prompt', async () => {
      for (let i = 0; i < 8; i++) await sendText(h.agent, 'é'.repeat(64 * 1024));
      await sendText(h.agent, 'é');
      return { hold: true };
    });
    const outcome = await h.run().then(() => undefined, (error: unknown) => error);
    expect(outcome).toMatchObject({ cause: 'bad-output' });
    expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'text-delta' }));
    await expect(h.transport.exited).resolves.toBeDefined();
  });

  it('retains an owned ACP handle after its job settles and reaps its late PID', async () => {
    const pidReady = deferred();
    const pid = 731;
    const child = Object.assign(new EventEmitter(), {
      stdin: null, stdout: null, stderr: null, pid: undefined, killed: false, exitCode: null,
      whenSpawned: pidReady.promise.then(() => pid), kill: jest.fn(),
    });
    const h = harness({ child });
    h.agent.handle('session/prompt', () => ({ hold: true }));
    const outcome = h.run().catch((error: unknown) => error);
    await h.next('session/prompt');
    h.abort.abort();
    expect(await outcome).toMatchObject({ cause: 'cancelled' });

    const finished = jest.fn();
    const forced = h.runner.forceKill().then(finished);
    expect(killProcessTree).not.toHaveBeenCalled();
    pidReady.resolve();
    await nextTick();
    expect(killProcessTree).toHaveBeenCalledWith(pid, 'SIGKILL', expect.any(Function));
    expect(finished).not.toHaveBeenCalled();
    child.emit('exit', 0, null);
    await forced;
    expect(finished).toHaveBeenCalledTimes(1);
    expect(killProcessTree).toHaveBeenCalledTimes(1);
  });

  it('cancels before detection or spawn', async () => {
    const h = harness();
    h.abort.abort();
    await expect(h.run()).rejects.toMatchObject({ cause: 'cancelled' });
    expect(h.detect).not.toHaveBeenCalled();
    expect(h.acquire).not.toHaveBeenCalled();
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it('times out a pending detection without opening an ACP session', async () => {
    const lookup = deferred();
    const h = harness({
      request: { timeoutMs: 30 },
      detect: async () => { await lookup.promise; return { installed: true }; },
    });
    try {
      await expect(h.run()).rejects.toMatchObject({ cause: 'timeout', stage: 'acquire' });
      expect(h.detect).toHaveBeenCalledTimes(1);
    } finally {
      lookup.resolve();
    }
    await nextTick();
    expect(h.acquire).not.toHaveBeenCalled();
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it.each(['initialize', 'session/prompt'] as const)('waits for tree stop when cancelled during %s', async method => {
    const h = harness({ holdStop: true });
    h.agent.handle(method, () => ({ hold: true }));
    const finished = jest.fn();
    const result = h.run().catch((error: unknown) => { finished(); return error; });
    try {
      await h.next(method);
      h.abort.abort();
      await h.transport.exited;
      await nextTick();
      expect(finished).not.toHaveBeenCalled();
      expect(h.release).not.toHaveBeenCalled();
    } finally {
      h.stop.resolve();
    }
    expect(await result).toMatchObject({ cause: 'cancelled' });
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('preserves a crash failure while waiting for a deferred tree receipt', async () => {
    const h = harness({ holdStop: true });
    h.agent.handle('session/prompt', () => ({ hold: true }));
    const finished = jest.fn();
    const result = h.run().catch((error: unknown) => { finished(); return error; });
    try {
      await h.next('session/prompt');
      await h.transport.exit(1);
      await nextTick();
      expect(finished).not.toHaveBeenCalled();
      expect(h.release).not.toHaveBeenCalled();
    } finally {
      h.stop.resolve();
    }
    expect(await result).toMatchObject({ cause: 'unreachable', stage: 'turn', code: 'disconnected' });
    expect(h.release).toHaveBeenCalledTimes(1);
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });

  it('releases a Ptah attachment arriving after the acquisition deadline', async () => {
    const late = deferred();
    const h = harness({ request: { timeoutMs: 100 }, acquireDelay: late.promise });
    const finished = jest.fn();
    const result = h.run().catch((error: unknown) => { finished(); return error; });
    try {
      await nextTick();
      expect(h.acquire).toHaveBeenCalledTimes(1);
      if (!h.owner.signal.aborted) {
        await new Promise<void>(resolve => h.owner.signal.addEventListener('abort', () => resolve(), { once: true }));
      }
      await nextTick();
      expect(finished).not.toHaveBeenCalled();
      expect(h.spawn).not.toHaveBeenCalled();
    } finally {
      late.resolve();
    }
    expect(await result).toMatchObject({ cause: 'timeout', stage: 'acquire' });
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('joins a running job and revokes its attachment on runner shutdown', async () => {
    const h = harness({ holdStop: true });
    h.agent.handle('session/prompt', () => ({ hold: true }));
    const result = h.run().catch((error: unknown) => error);
    await h.next('session/prompt');
    const finished = jest.fn();
    const shutdown = h.runner.shutdown(3_000).then(finished);
    try {
      await h.transport.exited;
      expect(finished).not.toHaveBeenCalled();
      expect(h.release).not.toHaveBeenCalled();
    } finally {
      h.stop.resolve();
    }
    await shutdown;
    expect(await result).toMatchObject({ cause: 'cancelled', code: 'host-shutting-down' });
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed tree-stop receipt and still revokes the attachment', async () => {
    const h = harness({ holdStop: true });
    const result = h.run().catch((error: unknown) => error);
    await h.transport.exited;
    h.stop.reject(new Error(BEARER));
    expect(await result).toMatchObject({ cause: 'unreachable', code: 'settlement-timeout' });
    expect(String(await result)).not.toContain(BEARER);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it.each(['session/new', 'session/prompt'])('classifies structured authentication failures at %s', async method => {
    const h = harness();
    h.agent.handle(method, () => ({ error: { code: ACP_AUTH_REQUIRED_CODE, message: BEARER } }));
    await expect(h.run()).rejects.toMatchObject({ cause: 'auth', code: 'signed-out' });
    expect(h.calls('session/prompt')).toHaveLength(method === 'session/new' ? 0 : 1);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('suppresses an echoed bearer split across answer chunks', async () => {
    const onEvent = jest.fn();
    const h = harness({ request: { onEvent } });
    h.agent.handle('session/prompt', async () => {
      await sendText(h.agent, BEARER.slice(0, 10));
      await sendText(h.agent, BEARER.slice(10));
      return { result: { stopReason: 'end_turn' } };
    });
    await expect(h.run()).rejects.toMatchObject({ cause: 'bad-output' });
    expect(onEvent.mock.calls.some(([event]) => event.type === 'text-delta')).toBe(false);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('passes the saved key only to the gemini-api child and its advertised method', async () => {
    const h = harness({ providerId: 'gemini-api', baseEnv: { GEMINI_API_KEY: INHERITED_KEY } });
    const result = await h.run();
    expect(result).toMatchObject({ providerId: 'gemini-api' });
    expect(h.apiKeyEnv).toHaveBeenCalledTimes(1);
    expect(h.spawn.mock.calls[0]?.[0].env['GEMINI_API_KEY']).toBe(KEY);
    expect(h.buildSpawn).toHaveBeenCalledWith(expect.objectContaining({ credentialKind: 'api-key' }));
    expect(JSON.stringify(result)).not.toContain(KEY);
    for (const level of Object.values(h.logger)) expect(JSON.stringify(level.mock.calls)).not.toContain(KEY);
  });

  it('keeps an antigravity-cli pin on the CLI sign-in with no key source and no inherited key', async () => {
    const h = harness({ providerId: 'antigravity-cli', baseEnv: { GEMINI_API_KEY: INHERITED_KEY } });
    await expect(h.run()).resolves.toMatchObject({ providerId: 'antigravity-cli' });
    expect(h.apiKeyEnv).not.toHaveBeenCalled();
    expect(h.spawn.mock.calls[0]?.[0].env).not.toHaveProperty('GEMINI_API_KEY');
    expect(h.buildSpawn).toHaveBeenCalledWith(expect.objectContaining({ credentialKind: 'cli-sign-in' }));
    expect(h.calls('authenticate')).toHaveLength(0);
  });

  it('denies a gemini-api binding without a key source before detection or spawn', async () => {
    const h = harness({ providerId: 'gemini-api', apiKeyEnv: null });
    expect(h.runner.availability('gemini-api')).toBe('not-admitted');
    await expect(h.run()).rejects.toMatchObject({ cause: 'unsupported-on-host' });
    expect(h.detect).not.toHaveBeenCalled();
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it('never lets an antigravity-cli binding serve a gemini-api target', async () => {
    const h = harness({ providerId: 'antigravity-cli' });
    expect(h.runner.availability('gemini-api')).toBe('not-admitted');
  });

  it.each([
    ['missing', async (): Promise<undefined> => undefined],
    ['blank', async () => ({ GEMINI_API_KEY: '   ' })],
    ['unreadable', async () => { throw new Error(KEY); }],
  ] as const)('denies a %s Gemini key before a process starts', async (_label, apiKeyEnv) => {
    const h = harness({ providerId: 'gemini-api', apiKeyEnv });
    const outcome: unknown = await h.run().catch((error: unknown) => error);
    expect(outcome).toMatchObject({ cause: 'auth', code: 'signed-out' });
    expect(String(outcome)).not.toContain(KEY);
    expect(h.spawn).not.toHaveBeenCalled();
    expect(h.calls('session/prompt')).toHaveLength(0);
    expect(h.release).toHaveBeenCalledTimes(1);
    for (const level of Object.values(h.logger)) expect(JSON.stringify(level.mock.calls)).not.toContain(KEY);
  });

  it('refuses an answer that echoes the Gemini key', async () => {
    const onEvent = jest.fn();
    const h = harness({ providerId: 'gemini-api', request: { onEvent } });
    h.agent.handle('session/prompt', async () => {
      await sendText(h.agent, `answer ${KEY}`);
      return { result: { stopReason: 'end_turn' } };
    });
    const outcome: unknown = await h.run().catch((error: unknown) => error);
    expect(outcome).toMatchObject({ cause: 'bad-output' });
    expect(String(outcome)).not.toContain(KEY);
    expect(JSON.stringify(onEvent.mock.calls)).not.toContain(KEY);
  });
});
