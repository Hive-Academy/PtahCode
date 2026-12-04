/**
 * createAcpSession — the protocol side of the ACP runtime against the
 * scripted fake agent: the events it emits (with their identity), the
 * error codes, and an SDK that cannot load. The lane semantics on top
 * (`SdkHandle`, segments, continuation) are pinned in
 * `cli-agent-runtime/.../provider-session-lane-handle.spec.ts`.
 */
import type { ProviderSessionEvent } from '@ptah-extension/provider-session-contracts';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
  type FakeAcpAgent,
  type FakeAcpAgentOptions,
  type FakeAcpTransport,
} from './__fixtures__/fake-acp-agent';
import { readAcpFixture, recordedResult } from './__fixtures__/acp-fixture-reader';
import { copilotSyntheticPromptResult, copilotSyntheticUsageUpdate } from './__fixtures__/copilot-acp.synthetic';
import { copilotAcpProfile } from './profiles/copilot-acp-profile';
import { antigravityAcpProfile } from './profiles/antigravity-acp-profile';
import { grokAcpProfile } from './profiles/grok-acp-profile';
import type { AcpSpawnOptions } from './acp-process-transport';
import * as loader from './acp-sdk-loader';
import { createAcpSession, readAvailableCommands, type AcpPromptErrorObserver, type AcpSession } from './acp-session-runtime';
import type { AcpSessionOptions, AcpVendorProfile } from './acp-vendor-profile';

const SESSION_ID = 'sess-1';

const profile: AcpVendorProfile = {
  vendor: 'grok',
  displayName: 'Test Agent',
  signInHint: 'run `test login`',
  buildSpawn: () => ({ args: ['agent', 'stdio'] }),
  buildMcpServers: () => [],
};

interface Harness {
  readonly session: AcpSession;
  readonly agent: FakeAcpAgent;
  readonly transport: FakeAcpTransport;
  readonly events: ProviderSessionEvent[];
  readonly resolved: string[];
  readonly abort: AbortController;
  readonly spawn: () => AcpSpawnOptions | undefined;
  readonly logger: ReturnType<typeof createMockLogger>;
}

const live: FakeAcpAgent[] = [];

function start(
  agentOptions: FakeAcpAgentOptions = {},
  script?: (agent: FakeAcpAgent) => void,
  sessionProfile: AcpVendorProfile = profile,
  sessionOptions: Partial<AcpSessionOptions> = {},
  onPromptError?: AcpPromptErrorObserver,
): Harness {
  const agent = createFakeAcpAgent({ sessionId: SESSION_ID, ...agentOptions });
  live.push(agent);
  script?.(agent);
  const transport = createFakeAcpTransport(agent);
  const events: ProviderSessionEvent[] = [];
  const resolved: string[] = [];
  const abort = new AbortController();
  let spawn: AcpSpawnOptions | undefined;
  const logger = createMockLogger();
  const session = createAcpSession({
    profile: sessionProfile,
    options: {
      workingDirectory: process.cwd(),
      agentId: 'agent-1',
      mcp: [],
      ...sessionOptions,
    },
    command: 'test-agent',
    baseEnv: { PATH: '/bin' },
    transportFactory: (options) => {
      spawn = options;
      return transport;
    },
    logger,
    signal: abort.signal,
    onEvent: (event) => events.push(event),
    ...(onPromptError ? { onPromptError } : {}),
    onSessionResolved: (id) => resolved.push(id),
  });
  return {
    session,
    agent,
    transport,
    events,
    resolved,
    abort,
    spawn: () => spawn,
    logger,
  };
}

afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all(live.splice(0).map((agent) => agent.close()));
});

describe('createAcpSession', () => {
  it.each([
    { vendorProfile: grokAcpProfile, effortId: 'reasoning_effort' },
    { vendorProfile: antigravityAcpProfile, effortId: 'thought_level' },
  ])(
    'reports the model and native effort choices from $vendorProfile.displayName',
    async ({ vendorProfile, effortId }) => {
      const h = start(
        {},
        (agent) => agent.handle('session/new', () => ({
          result: {
            sessionId: SESSION_ID,
            models: { currentModelId: 'reply-model' },
            configOptions: [
              { id: 'model-option', category: 'model', currentValue: 'option-model' },
              {
                id: effortId,
                currentValue: 'vendor-effort',
                options: [
                  { value: 'low' },
                  { group: 'other', options: [{ value: 'vendor-effort' }] },
                ],
              },
            ],
          },
        })),
        vendorProfile,
      );

      await h.session.start();
      expect(h.session.getReportedState()).toEqual({
        model: 'reply-model',
        effort: 'vendor-effort',
        efforts: {
          provenance: 'native',
          supported: ['low', 'vendor-effort'],
          default: null,
        },
      });
      h.abort.abort();
    },
  );

  it('reports the model option and current effort when there is no effort list', async () => {
    const h = start(
      {
        configOptions: [
          { id: 'model-option', category: 'model', currentValue: 'option-model' },
          { id: 'reasoning_effort', currentValue: 'high', options: [] },
        ],
      },
      (agent) => agent.handle('session/set_config_option', () => ({
        result: {
          configOptions: [
            { id: 'reasoning_effort', options: [{ value: 'low' }] },
          ],
        },
      })),
      grokAcpProfile,
    );

    await h.session.start();
    expect(h.session.getReportedState()).toEqual({
      model: 'option-model',
      effort: 'high',
      efforts: { provenance: 'unknown' },
    });
    await expect(h.session.setEffort('low')).resolves.toBe(true);
    expect(h.session.getReportedState()).toEqual({
      model: null,
      effort: null,
      efforts: { provenance: 'native', supported: ['low'], default: null },
    });
    h.abort.abort();
  });

  it('keeps unreported values unknown after model and effort requests', async () => {
    const h = start(
      { configOptions: [{ id: 'reasoning_effort', options: [] }] },
      undefined,
      grokAcpProfile,
      { model: 'requested-model', reasoningEffort: 'high' },
    );

    await h.session.start();
    const unknown = { model: null, effort: null, efforts: { provenance: 'unknown' } };
    expect(h.session.getReportedState()).toEqual(unknown);
    await expect(h.session.setModel('acknowledged-model')).resolves.toBe(true);
    expect(h.session.getReportedState()).toEqual(unknown);
    h.abort.abort();
  });

  it('hands the profile argv, the complete env and the console flag to the transport', () => {
    const h = start();
    expect(h.spawn()?.args).toEqual(['agent', 'stdio']);
    expect(h.spawn()?.command).toBe('test-agent');
    expect(h.spawn()?.env).toEqual({ PATH: '/bin' });
    expect(h.spawn()?.needsConsole).toBe(false);
    h.abort.abort();
  });

  it('sets up the session, then stamps turn events with their identity', async () => {
    const h = start({}, (agent) =>
      agent.handle('session/prompt', async (params, fake) => {
        await fake.sessionUpdate(String(params['sessionId']), {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Hello' },
        });
        return {
          result: {
            stopReason: 'end_turn',
            _meta: { usage: { inputTokens: 3, outputTokens: 2 } },
          },
        };
      }),
    );

    await expect(h.session.start()).resolves.toEqual({
      ok: true,
      restoredContext: false,
    });
    expect(h.resolved).toEqual([SESSION_ID]);
    expect(h.session.isSetupComplete()).toBe(true);
    await expect(h.session.prompt('hi')).resolves.toBe(0);

    // Session, run, this runtime instance (unique per process), prompt number.
    const turnId = h.events[0]?.turnId;
    expect(turnId).toMatch(new RegExp(`^${SESSION_ID}:agent-1:[0-9a-f]{8}:1$`));
    expect(h.events.map((event) => event.type)).toEqual([
      'textDelta',
      'usage',
      'terminal',
    ]);
    for (const event of h.events) {
      expect(event).toMatchObject({
        contextId: 'agent-1',
        processGeneration: 1,
        sessionId: SESSION_ID,
        turnId,
      });
    }
    expect(h.events.map((event) => event.sequence)).toEqual([1, 2, 3]);
    expect(h.events[1]).toMatchObject({
      type: 'usage',
      provider: 'Test Agent',
      turnId,
      usage: { inputTokens: 3, outputTokens: 2 },
    });
    expect(h.events[2]).toMatchObject({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    expect(h.session.isTurnRunning()).toBe(false);
    h.abort.abort();
  });

  it('reads Copilot ACP PromptResponse.usage and names the advertised model (no drain wait)', async () => {
    const h = start(
      {
        configOptions: [
          {
            id: 'model',
            category: 'model',
            type: 'select',
            currentValue: 'agent-model-1',
            options: [{ value: 'agent-model-1', name: 'One' }],
          },
        ],
      },
      (agent) =>
        agent.handle('session/prompt', async (params, fake) => {
          await fake.sessionUpdate(String(params['sessionId']), copilotSyntheticUsageUpdate);
          return { result: copilotSyntheticPromptResult };
        }),
      copilotAcpProfile,
    );
    await h.session.start();
    const started = Date.now();
    await expect(h.session.prompt('hi')).resolves.toBe(0);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(h.events.find((event) => event.type === 'usage')).toMatchObject({
      usage: {
        model: 'agent-model-1',
        inputTokens: 7,
        outputTokens: 2,
        cacheReadTokens: 5,
      },
    });
    const usage = h.events.find((event) => event.type === 'usage');
    expect(usage?.type === 'usage' && usage.usage).not.toHaveProperty('cacheWriteTokens');
    h.abort.abort();
  });

  it('keeps usage after the old drain and during a later prompt session-scoped', async () => {
    const h = start({}, (agent) => {
      agent.handle('session/prompt', () => ({ result: copilotSyntheticPromptResult }));
    }, copilotAcpProfile);
    await h.session.start();
    await expect(h.session.prompt('first')).resolves.toBe(0);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    try {
      await jest.advanceTimersByTimeAsync(2_001); // Beyond the former two-second drain.
      await h.agent.sessionUpdate(SESSION_ID, copilotSyntheticUsageUpdate);
      h.agent.handle('session/prompt', async (_params, agent) => {
        await agent.sessionUpdate(SESSION_ID, { ...copilotSyntheticUsageUpdate, used: 777 });
        return { result: copilotSyntheticPromptResult };
      });
      await expect(h.session.prompt('second')).resolves.toBe(0);
      const evidence = h.events.filter((event) => event.type === 'sessionUsage');
      expect(evidence.map((event) => event.usage)).toEqual([
        { contextTokens: 900, contextWindow: 1000 },
        { contextTokens: 777, contextWindow: 1000 },
      ]);
      for (const event of evidence) {
        expect(event.sessionId).toBe(SESSION_ID);
        expect(event).not.toHaveProperty('turnId');
      }
      for (const event of h.events.filter((event) => event.type === 'usage')) {
        expect(event.usage).not.toHaveProperty('contextTokens');
      }
    } finally {
      jest.useRealTimers();
      h.abort.abort();
    }
  });

  it.each([
    ['refusal', 'failed'],
    ['cancelled', 'interrupted'],
  ] as const)('retains reported usage when Copilot stops with %s', async (stopReason, status) => {
    const h = start({}, (agent) => {
      agent.handle('session/prompt', () => ({
        result: {
          ...copilotSyntheticPromptResult,
          stopReason,
          _meta: { usage: { model: 'billed-model', cacheWriteTokens: 3, costUsd: 0.01 } },
        },
      }));
    }, copilotAcpProfile);
    try {
      await h.session.start();
      await expect(h.session.prompt('hi')).resolves.toBe(1);
      expect(h.events.at(-1)).toMatchObject({
        type: 'terminal',
        status,
        usage: {
          inputTokens: 7, outputTokens: 2, cacheReadTokens: 5,
          cacheWriteTokens: 3, model: 'billed-model', costUsd: 0.01,
        },
      });
    } finally {
      h.abort.abort();
    }
  });

  it('preserves session evidence and correlated error usage on prompt rejection', async () => {
    const h = start({}, (agent) => {
      agent.handle('session/prompt', async (_params, active) => {
        await active.sessionUpdate(SESSION_ID, copilotSyntheticUsageUpdate);
        return {
          error: { code: -32603, message: 'Synthetic failure', data: copilotSyntheticPromptResult },
        };
      });
    }, copilotAcpProfile);
    try {
      await h.session.start();
      await expect(h.session.prompt('hi')).resolves.toBe(1);
      expect(h.events).toContainEqual(expect.objectContaining({
        type: 'sessionUsage', usage: { contextTokens: 900, contextWindow: 1000 },
      }));
      expect(h.events.at(-1)).toMatchObject({
        type: 'terminal', status: 'failed', usage: { inputTokens: 7, outputTokens: 2 },
      });
    } finally {
      h.abort.abort();
    }
  });

  it('emits trimmed stderr lines as diagnostics and drops blank ones', () => {
    const h = start();
    h.spawn()?.onStderrLine?.('  warming up  ');
    h.spawn()?.onStderrLine?.('   ');
    expect(h.events).toEqual([
      expect.objectContaining({
        type: 'diagnostic',
        stream: 'stderr',
        line: 'warming up',
      }),
    ]);
    expect(h.events[0]).not.toHaveProperty('sessionId');
    h.abort.abort();
  });

  it('fails setup with protocol-unsupported on another protocol version and kills the agent', async () => {
    const h = start({ protocolVersion: 3 });

    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(h.events).toEqual([
      expect.objectContaining({
        type: 'error',
        error: {
          code: 'protocol-unsupported',
          message: 'Test Agent speaks unsupported ACP protocol version 3',
        },
      }),
    ]);
    expect(h.transport.killCount).toBe(1);
  });

  it('accepts a protocol version 2 reply that has the v1 shape (D8)', async () => {
    const h = start({ protocolVersion: 2 });
    await expect(h.session.start()).resolves.toEqual({ ok: true, restoredContext: false });
    expect(h.agent.received[0]).toMatchObject({
      method: 'initialize',
      params: { protocolVersion: 1 },
    });
    h.abort.abort();
  });

  it('refuses a version 2 reply whose shape is not v1', async () => {
    const h = start({ protocolVersion: 2, agentCapabilities: { loadSession: 'yes' } });
    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(h.events[0]).toMatchObject({
      type: 'error',
      error: {
        code: 'protocol-unsupported',
        message:
          'Test Agent speaks ACP protocol version 2 with a reply that is not v1-shaped (agentCapabilities.loadSession)',
      },
    });
  });

  it('maps AcpUnavailableError to a failed setup', async () => {
    jest
      .spyOn(loader, 'connectAcp')
      .mockRejectedValueOnce(
        new loader.AcpUnavailableError(new Error('Cannot find module')),
      );
    const h = start();

    await expect(h.session.start()).resolves.toEqual({ ok: false });
    const errors = h.events.flatMap((event) =>
      event.type === 'error' ? [event.error.message] : [],
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(
      'The ACP client library could not be loaded: Cannot find module',
    );
    expect(h.transport.killCount).toBe(1);
  });

  it('refuses a prompt before the session exists with one error and one terminal event', async () => {
    const h = start();
    await expect(h.session.prompt('early')).resolves.toBe(1);
    expect(h.events).toEqual([
      expect.objectContaining({
        type: 'error',
        error: {
          code: 'turn-failed',
          message: 'Test Agent has no ACP session to prompt',
        },
      }),
      // Every accepted prompt ends with exactly one terminal (review S-2).
      expect.objectContaining({ type: 'terminal', status: 'failed', disposition: 'broken' }),
    ]);
    h.abort.abort();
  });
});

describe('available commands', () => {
  /** Every recorded `available_commands_update` payload of a fixture, in order. */
  function recordedCommandUpdates(name: string): Record<string, unknown>[] {
    return readAcpFixture(name)
      .filter((envelope) => envelope.dir === 'in' && envelope.msg?.['method'] === 'session/update')
      .map((envelope) => (envelope.msg?.['params'] as { update?: unknown } | undefined)?.update)
      .filter((update): update is Record<string, unknown> =>
        typeof update === 'object' && update !== null &&
        (update as Record<string, unknown>)['sessionUpdate'] === 'available_commands_update');
  }

  async function captured(fixture: string): Promise<AcpSession> {
    const updates = recordedCommandUpdates(fixture);
    expect(updates.length).toBeGreaterThan(0);
    const h = start({}, (agent) =>
      agent.handle('session/prompt', async (params, fake) => {
        for (const update of updates) await fake.sessionUpdate(String(params['sessionId']), update);
        return { result: { stopReason: 'end_turn' } };
      }),
    );
    await h.session.start();
    expect(h.session.getAvailableCommands()).toEqual([]);
    await h.session.prompt('hi');
    return h.session;
  }

  it('keeps the latest Grok list: 55 entries, skills carry their SKILL.md path', async () => {
    const commands = (await captured('grok-plain-turn.ndjson')).getAvailableCommands();
    expect(commands).toHaveLength(55);
    expect(commands[0]).toEqual({ name: 'compact', description: 'Compress conversation history to save context window' });
    expect(commands.filter((command) => command.path?.endsWith('SKILL.md'))).toHaveLength(40);
    expect(commands.map((command) => command.name)).toContain('always-approve');
  });

  it('keeps the agy list, which has no _meta paths', async () => {
    const commands = (await captured('antigravity-p3-ptah-mcp-tool-use.ndjson')).getAvailableCommands();
    expect(commands).toHaveLength(13);
    expect(commands[0]?.name).toBe('goal');
    expect(commands.some((command) => command.path !== undefined)).toBe(false);
  });

  it('reads malformed updates defensively', () => {
    expect(readAvailableCommands({ sessionUpdate: 'plan' })).toBeUndefined();
    expect(readAvailableCommands({ sessionUpdate: 'available_commands_update' })).toBeUndefined();
    expect(readAvailableCommands({
      sessionUpdate: 'available_commands_update',
      availableCommands: [null, { name: '' }, { name: 'x', description: 3, _meta: { path: 7 } }],
    })).toEqual([{ name: 'x' }]);
  });
});

describe('per-call usage (Grok `response_completed`)', () => {
  const P1 = readAcpFixture('grok-p1-ptah-mcp-search-use-tool.ndjson');
  /** The recorded `_x.ai/session_notification` params, in order. */
  const vendorNotifications = P1.filter(
    (envelope) => envelope.dir === 'in' && envelope.msg?.['method'] === '_x.ai/session_notification',
  ).map((envelope) => envelope.msg?.['params'] as Record<string, unknown>);
  const grokHooks: AcpVendorProfile = { ...profile, extensions: grokAcpProfile.extensions };

  /** Replays p1's vendor notifications and recorded prompt answer, readdressed to this session. */
  const replayP1 = (extra?: (fake: FakeAcpAgent) => Promise<void>) => (agent: FakeAcpAgent) =>
    agent.handle('session/prompt', async (params, fake) => {
      const sessionId = String(params['sessionId']);
      for (const notification of vendorNotifications) {
        await fake.notify('_x.ai/session_notification', { ...notification, sessionId });
      }
      await extra?.(fake);
      return { result: recordedResult(P1, 'session/prompt') };
    });

  it('emits one usageProgress per model call before the single turn usage', async () => {
    const h = start({}, replayP1(), grokHooks);
    await h.session.start();
    await expect(h.session.prompt('hi')).resolves.toBe(0);
    const usageEvents = h.events.filter(
      (event) => event.type === 'usageProgress' || event.type === 'usage',
    );
    expect(usageEvents.map((event) => event.type)).toEqual([
      'usageProgress', 'usageProgress', 'usageProgress', 'usage',
    ]);
    const turnId = usageEvents[3]?.turnId;
    const progress = usageEvents.flatMap((event) =>
      event.type === 'usageProgress' ? [event] : []);
    expect(progress.map((event) => [event.turnId, event.provider, event.usage])).toEqual([
      [turnId, 'Test Agent', { inputTokens: 18267, outputTokens: 168 }],
      [turnId, 'Test Agent', { inputTokens: 25092, outputTokens: 227 }],
      [turnId, 'Test Agent', { inputTokens: 25665, outputTokens: 78 }],
    ]);
    const total = usageEvents[3];
    expect(total?.type === 'usage' && total.usage).toMatchObject({ inputTokens: 69024, outputTokens: 473 });
    h.abort.abort();
  });

  it("drops another session's frames and frames outside a prompt", async () => {
    const h = start(
      {},
      replayP1(async (fake) => {
        await fake.notify('_x.ai/session_notification', {
          ...vendorNotifications[0],
          sessionId: 'another-session',
        });
      }),
      grokHooks,
    );
    await h.session.start();
    await h.agent.notify('_x.ai/session_notification', { ...vendorNotifications[0], sessionId: SESSION_ID });
    await expect(h.session.prompt('hi')).resolves.toBe(0);
    expect(h.events.filter((event) => event.type === 'usageProgress')).toHaveLength(3);
    h.abort.abort();
  });

  it('warns once per session when usage frames stop parsing, and the turn total still lands (M2)', async () => {
    const drifted = { sessionUpdate: 'response_completed', usage: { input: 5, output: 1 } };
    const h = start(
      {},
      (agent) =>
        agent.handle('session/prompt', async (params, fake) => {
          const sessionId = String(params['sessionId']);
          for (let i = 0; i < 3; i += 1) {
            await fake.notify('_x.ai/session_notification', { sessionId, update: drifted });
          }
          await fake.notify('_x.ai/session_notification', { sessionId, update: { sessionUpdate: 'turn_completed' } });
          return { result: recordedResult(P1, 'session/prompt') };
        }),
      grokHooks,
    );
    await h.session.start();
    await expect(h.session.prompt('hi')).resolves.toBe(0);
    await expect(h.session.prompt('again')).resolves.toBe(0);
    expect(h.events.some((event) => event.type === 'usageProgress')).toBe(false);
    expect(h.events.filter((event) => event.type === 'usage')).toHaveLength(2);
    const warnings = (h.logger.warn as jest.Mock).mock.calls.filter(
      ([message]) => String(message).includes('usage notification did not parse'),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.[1]).toMatchObject({
      method: '_x.ai/session_notification',
      fieldPaths: expect.arrayContaining(['update.usage.input_tokens']),
    });
    expect(JSON.stringify(warnings[0]?.[1])).not.toContain('"input":5');
    h.abort.abort();
  });

  it('emits none without a profile usage hook (agy, the default profile)', async () => {
    const h = start({}, replayP1());
    await h.session.start();
    await expect(h.session.prompt('hi')).resolves.toBe(0);
    expect(h.events.some((event) => event.type === 'usageProgress')).toBe(false);
    expect(h.events.filter((event) => event.type === 'usage')).toHaveLength(1);
    h.abort.abort();
  });
});


describe('advertised Copilot ACP controls', () => {
  const http = { name: 'synthetic-http', url: 'http://localhost/mcp', headers: [] };
  const sse = { ...http, name: 'synthetic-sse', type: 'sse' as const };
  const configOptions = [
    {
      id: 'synthetic-model-selector', category: 'model', type: 'select',
      currentValue: 'default', options: [{ value: 'default' }, { value: 'selected' }],
    },
    {
      id: 'synthetic-effort-selector', category: 'thought_level', type: 'select',
      currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }],
    },
  ];

  it('uses advertised option IDs and attaches only advertised remote transports', async () => {
    const h = start(
      { agentCapabilities: { mcpCapabilities: { http: true } }, configOptions },
      undefined,
      copilotAcpProfile,
      { mcp: [http, sse], model: 'selected', reasoningEffort: 'high' },
    );
    expect(await h.session.start()).toMatchObject({ ok: true });
    expect(h.agent.received.find(({ method }) => method === 'session/new')?.params)
      .toMatchObject({ cwd: process.cwd(), mcpServers: [{ ...http, type: 'http' }] });
    expect(h.agent.received.filter(({ method }) => method === 'session/set_config_option')
      .map(({ params }) => params)).toEqual([
      { sessionId: SESSION_ID, configId: 'synthetic-model-selector', value: 'selected' },
      { sessionId: SESSION_ID, configId: 'synthetic-effort-selector', value: 'high' },
    ]);
    h.abort.abort();
  });

  it('leaves defaults in place and omits unadvertised remote transports', async () => {
    const h = start({ agentCapabilities: {} }, undefined, copilotAcpProfile, { mcp: [http, sse] });
    expect(await h.session.start()).toMatchObject({ ok: true });
    expect(h.agent.received.find(({ method }) => method === 'session/new')?.params)
      .toMatchObject({ mcpServers: [] });
    expect(h.agent.received.some(({ method }) => method === 'session/set_config_option')).toBe(false);
    h.abort.abort();
  });

  it.each([
    { advertised: [], options: { model: 'selected' }, message: /does not advertise the "model"/ },
    { advertised: configOptions, options: { model: 'missing' }, message: /does not offer "missing"/ },
    { advertised: configOptions, options: { reasoningEffort: 'max' }, message: /does not offer "max"/ },
  ])('rejects unsupported explicit configuration $options without a write', async ({
    advertised, options, message,
  }) => {
    const h = start({ configOptions: advertised }, undefined, copilotAcpProfile, options);
    expect(await h.session.start()).toEqual({ ok: false });
    expect(h.events).toContainEqual(expect.objectContaining({
      type: 'error',
      error: { code: 'request-failed', message: expect.stringMatching(message) },
    }));
    expect(h.agent.received.some(({ method }) => method === 'session/set_config_option')).toBe(false);
  });

  it.each([antigravityAcpProfile, grokAcpProfile])(
    'preserves unadvertised binding options and MCP attachments for $displayName',
    async (vendorProfile) => {
      const h = start({ agentCapabilities: {} }, undefined, vendorProfile, {
        model: 'selected',
        mcp: [http],
      });
      expect(await h.session.start()).toMatchObject({ ok: true });
      expect(h.agent.received.find(({ method }) => method === 'session/new')?.params)
        .toMatchObject({ mcpServers: [expect.objectContaining({ url: http.url })] });
      expect(h.agent.received.find(({ method }) => method === 'session/set_config_option')?.params)
        .toMatchObject({ configId: 'model', value: 'selected' });
      h.abort.abort();
    },
  );
});


describe('ACP prompt error observer', () => {
  it('forwards the original JSON-RPC code, message and structured data while preserving error events', async () => {
    const rpcError = { code: 429, message: 'Synthetic rate limit', data: { retryAfter: 9 } };
    const observe = jest.fn();
    const h = start({}, (agent) => {
      agent.handle('session/prompt', () => ({ error: rpcError }));
    }, copilotAcpProfile, {}, observe);
    expect(await h.session.start()).toMatchObject({ ok: true });
    await expect(h.session.prompt('test')).resolves.toBe(1);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith(rpcError);
    expect(h.events).toContainEqual(expect.objectContaining({
      type: 'error',
      error: { code: 'request-failed', message: expect.stringContaining('Synthetic rate limit') },
    }));
    h.abort.abort();
  });

  it('does not call the observer on a successful prompt', async () => {
    const observe = jest.fn();
    const h = start({}, undefined, copilotAcpProfile, {}, observe);
    await h.session.start();
    await expect(h.session.prompt('test')).resolves.toBe(0);
    expect(observe).not.toHaveBeenCalled();
    h.abort.abort();
  });

  it('omits oversized structured data while preserving the original error code', async () => {
    const observe = jest.fn();
    const h = start({}, (agent) => {
      agent.handle('session/prompt', () => ({
        error: { code: -32001, message: 'Synthetic failure', data: { value: 'x'.repeat(9000) } },
      }));
    }, copilotAcpProfile, {}, observe);
    await h.session.start();
    await expect(h.session.prompt('test')).resolves.toBe(1);
    expect(observe).toHaveBeenCalledWith({ code: -32001, message: 'Synthetic failure' });
    h.abort.abort();
  });
});
