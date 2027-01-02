/**
 * createAcpSession — the protocol side of the ACP runtime against the
 * scripted fake agent: the events it emits (with their identity), the
 * error codes, and an SDK that cannot load. The lane semantics on top
 * (`SdkHandle`, segments, continuation) are pinned in
 * `cli-agent-runtime/.../provider-session-lane-handle.spec.ts`.
 */
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import type { ProviderSessionEvent } from '@ptah-extension/provider-session-contracts';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
  type FakeAcpAgent,
  type FakeAcpAgentOptions,
  type FakeAcpTransport,
} from './__fixtures__/fake-acp-agent';
import {
  readAcpFixture,
  recordedResult,
} from './__fixtures__/acp-fixture-reader';
import {
  copilotSyntheticPromptResult,
  copilotSyntheticUsageUpdate,
} from './__fixtures__/copilot-acp.synthetic';
import { copilotAcpProfile } from './profiles/copilot-acp-profile';
import { kimiAcpProfile } from './profiles/kimi-acp-profile';
import { antigravityAcpProfile } from './profiles/antigravity-acp-profile';
import { grokAcpProfile } from './profiles/grok-acp-profile';
import type { AcpProcessExit, AcpSpawnOptions } from './acp-process-transport';
import * as loader from './acp-sdk-loader';
import {
  ACP_HANDSHAKE_TIMEOUTS_MS,
  createAcpSession,
  readAvailableCommands,
  type AcpPromptErrorObserver,
  type AcpSession,
  type AcpSessionConfig,
} from './acp-session-runtime';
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
  runtimeConfig: Partial<AcpSessionConfig> = {},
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
    ...runtimeConfig,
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

describe('Antigravity ACP credentials', () => {
  const sentinel = 'SENTINEL_GEMINI_TEST_ONLY';
  const api = {
    credentialKind: 'api-key',
    apiKeyEnv: { GEMINI_API_KEY: sentinel },
  } as const;
  const rejection = {
    error: { code: -32000, message: sentinel, data: { detail: sentinel } },
  };

  function advertise(
    agent: FakeAcpAgent,
    ids = ['oauth-personal', 'gemini-api-key'],
  ): void {
    agent.handle('initialize', () => ({
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {} },
        },
        authMethods: ids.map((id) => ({ id, name: id })),
      },
    }));
    agent.handle('authenticate', () => ({ result: {} }));
  }

  function expectSanitized(h: Harness): void {
    const logs = Object.values(h.logger)
      .filter(jest.isMockFunction)
      .map((fn) => fn.mock.calls);
    expect(
      JSON.stringify([h.events, h.agent.received, h.resolved, logs]),
    ).not.toContain(sentinel);
  }

  it.each(['new', 'resume', 'load'] as const)(
    'authenticates the API connection before session/%s even without a challenge',
    async (method) => {
      const h = start({}, advertise, antigravityAcpProfile, {
        ...api,
        ...(method === 'new'
          ? {}
          : { resumeSessionId: SESSION_ID, attachMethod: method }),
      });
      await expect(h.session.start()).resolves.toMatchObject({ ok: true });
      expect(h.agent.received.map((m) => m.method)).toEqual([
        'initialize',
        'authenticate',
        `session/${method}`,
      ]);
      expect(h.agent.received[1]?.params).toEqual({
        methodId: 'gemini-api-key',
      });
      expectSanitized(h);
      h.abort.abort();
    },
  );

  it('uses only advertised OAuth on a CLI challenge despite a stray API environment', async () => {
    let cold = true;
    const h = start(
      {},
      (agent) => {
        advertise(agent);
        agent.handle('session/new', () => {
          if (!cold) return { result: { sessionId: SESSION_ID } };
          cold = false;
          return { error: { code: -32000, message: 'sign in' } };
        });
      },
      antigravityAcpProfile,
      { ...api, credentialKind: 'cli-sign-in' },
    );
    await expect(h.session.start()).resolves.toMatchObject({ ok: true });
    expect(h.agent.received.map((m) => m.method)).toEqual([
      'initialize',
      'session/new',
      'authenticate',
      'session/new',
    ]);
    expect(h.agent.received[2]?.params).toEqual({ methodId: 'oauth-personal' });
    expect(h.spawn()?.env).not.toHaveProperty('GEMINI_API_KEY');
    expectSanitized(h);
    h.abort.abort();
  });

  it.each([
    {
      key: sentinel,
      methods: ['oauth-personal'],
      code: 'protocol-unsupported',
    },
    {
      key: '   ',
      methods: ['gemini-api-key', 'oauth-personal'],
      code: 'request-failed',
    },
  ])(
    'fails closed without an eligible key method ($code)',
    async ({ key, methods, code }) => {
      const h = start(
        {},
        (agent) => advertise(agent, methods),
        antigravityAcpProfile,
        {
          ...api,
          apiKeyEnv: { GEMINI_API_KEY: key },
        },
      );
      await expect(h.session.start()).resolves.toEqual({ ok: false });
      expect(h.events).toContainEqual(
        expect.objectContaining({ error: expect.objectContaining({ code }) }),
      );
      expect(h.agent.received.map((m) => m.method)).toEqual(['initialize']);
      expect(h.transport.killCount).toBe(1);
      expectSanitized(h);
    },
  );

  it('never substitutes a key when the CLI challenge has no advertised OAuth method', async () => {
    const h = start(
      {},
      (agent) => {
        advertise(agent, ['gemini-api-key']);
        agent.handle('session/new', () => ({
          error: { code: -32000, message: 'sign in' },
        }));
      },
      antigravityAcpProfile,
    );
    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(h.agent.received.map((m) => m.method)).toEqual([
      'initialize',
      'session/new',
    ]);
  });

  it('does not mark a service failure as a rejected credential', async () => {
    const h = start(
      {},
      (agent) => {
        advertise(agent);
        agent.handle('authenticate', () => ({
          error: { code: -32603, message: sentinel },
        }));
      },
      antigravityAcpProfile,
      api,
    );
    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(h.events.filter((e) => e.type === 'error')).toEqual([
      expect.objectContaining({
        error: expect.objectContaining({ code: 'request-failed' }),
      }),
    ]);
    expect(h.agent.received.map((m) => m.method)).toEqual([
      'initialize',
      'authenticate',
    ]);
    expectSanitized(h);
  });

  it.each([
    'authenticate',
    'session/new',
    'session/resume',
    'session/load',
    'session/prompt',
  ])(
    'retires the key on %s rejection without retry, fallback or disclosure',
    async (method) => {
      const observer = jest.fn();
      const h = start(
        {},
        (agent) => {
          advertise(agent);
          agent.handle(method, () => rejection);
        },
        antigravityAcpProfile,
        {
          ...api,
          ...(method === 'session/resume' || method === 'session/load'
            ? {
                resumeSessionId: SESSION_ID,
                attachMethod: method === 'session/load' ? 'load' : 'resume',
              }
            : {}),
        },
        observer,
        { respawnOnPrompt: true },
      );
      const later = method === 'session/prompt';
      await expect(h.session.start()).resolves.toMatchObject({ ok: later });
      if (later) await expect(h.session.prompt('first')).resolves.toBe(1);
      h.spawn()?.onStderrLine?.(sentinel);
      await expect(h.session.prompt('blocked')).resolves.toBe(1);
      expect(h.events.filter((e) => e.type === 'error')).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ code: 'auth-required' }),
        }),
      ]);
      expect(h.agent.received.map((m) => m.method)).toEqual([
        'initialize',
        'authenticate',
        ...(later ? ['session/new'] : []),
        ...(method === 'authenticate' ? [] : [method]),
      ]);
      expect(h.transport.killCount).toBe(1);
      expect(h.session.isClosed()).toBe(true);
      expect(observer).toHaveBeenCalledTimes(later ? 1 : 0);
      expect(JSON.stringify(observer.mock.calls)).not.toContain(sentinel);
      expectSanitized(h);
    },
  );

  it('keeps rate-limit data for the observer with the key removed', async () => {
    const observer = jest.fn();
    const resetsAt = Date.now() + 60_000;
    const h = start(
      {},
      (agent) => {
        advertise(agent);
        agent.handle('session/prompt', () => ({
          error: {
            code: -32603,
            message: `quota ${sentinel}`,
            data: {
              status: 429,
              resetsAt,
              message: `RESOURCE_EXHAUSTED ${sentinel}`,
            },
          },
        }));
      },
      antigravityAcpProfile,
      api,
      observer,
    );
    await expect(h.session.start()).resolves.toMatchObject({ ok: true });
    await h.session.prompt('first');
    expect(observer).toHaveBeenCalledWith(
      expect.objectContaining({
        code: -32603,
        data: {
          status: 429,
          resetsAt,
          message: 'RESOURCE_EXHAUSTED [redacted]',
        },
      }),
    );
    expect(JSON.stringify(observer.mock.calls)).not.toContain(sentinel);
    expect(h.session.isClosed()).toBe(false);
    expectSanitized(h);
    h.abort.abort();
  });

  it('classifies a held authenticate as a handshake timeout without rejecting the key', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    try {
      const h = start(
        {},
        (agent) => {
          advertise(agent);
          agent.handle('authenticate', () => ({ hold: true }));
        },
        antigravityAcpProfile,
        api,
      );
      const opening = h.session.start();
      await h.agent.next((m) => m.method === 'authenticate');
      await jest.advanceTimersByTimeAsync(ACP_HANDSHAKE_TIMEOUTS_MS.session);
      await expect(opening).resolves.toEqual({ ok: false });
      expect(h.events.filter((e) => e.type === 'error')).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ code: 'handshake-timeout' }),
        }),
      ]);
      expect(h.agent.received.map((m) => m.method)).toEqual([
        'initialize',
        'authenticate',
      ]);
      expect(h.transport.killCount).toBe(1);
      expectSanitized(h);
    } finally {
      jest.useRealTimers();
    }
  });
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
        (agent) =>
          agent.handle('session/new', () => ({
            result: {
              sessionId: SESSION_ID,
              models: { currentModelId: 'reply-model' },
              configOptions: [
                {
                  id: 'model-option',
                  category: 'model',
                  currentValue: 'option-model',
                },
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
          {
            id: 'model-option',
            category: 'model',
            currentValue: 'option-model',
          },
          { id: 'reasoning_effort', currentValue: 'high', options: [] },
        ],
      },
      (agent) =>
        agent.handle('session/set_config_option', () => ({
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
    const unknown = {
      model: null,
      effort: null,
      efforts: { provenance: 'unknown' },
    };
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

  // Sanitized usage fields from agy 1.6.4 turn.ndjson, second prompt.
  const calls = [
    {
      used: 20221,
      inputTokens: 19713,
      outputTokens: 508,
      cachedReadTokens: 0,
      thoughtTokens: 366,
      totalTokens: 20221,
    },
    {
      used: 20315,
      inputTokens: 22293,
      outputTokens: 579,
      cachedReadTokens: 17664,
      thoughtTokens: 399,
      totalTokens: 40536,
    },
    {
      used: 20586,
      inputTokens: 24537,
      outputTokens: 726,
      cachedReadTokens: 35859,
      thoughtTokens: 441,
      totalTokens: 61122,
    },
  ].map(({ used, ...tokens }) => ({
    sessionUpdate: 'usage_update',
    used,
    size: 1048576,
    _meta: { antigravity: { turnUsage: { ...tokens, cachedWriteTokens: 0 } } },
  }));

  it('omits null agy cache counts but keeps explicit zero on progress and response', async () => {
    const frame = calls[0];
    const usage = {
      ...frame._meta.antigravity.turnUsage,
      cachedWriteTokens: null,
    };
    const h = start(
      {},
      (agent) => {
        agent.handle('session/prompt', async (_params, fake) => {
          await fake.sessionUpdate(SESSION_ID, {
            ...frame,
            _meta: { antigravity: { turnUsage: usage } },
          });
          return { result: { stopReason: 'end_turn', usage } };
        });
      },
      antigravityAcpProfile,
      { consumer: 'chat' },
    );
    await h.session.start();
    await h.session.prompt('usage');
    const readings = h.events.filter(
      (e) => e.type === 'usageProgress' || e.type === 'usage',
    );
    expect(readings).toHaveLength(2);
    for (const reading of readings) {
      expect(reading.usage).toHaveProperty('cacheReadTokens', 0);
      expect(reading.usage).not.toHaveProperty('cacheWriteTokens');
    }
    h.abort.abort();
  });

  it.each(['chat', 'lane'] as const)(
    'keeps agy cumulative progress separate from %s billing',
    async (consumer) => {
      let turn = 0;
      const h = start(
        {},
        (agent) => {
          agent.handle('session/prompt', async (_params, fake) => {
            turn++;
            const usage = calls[2]._meta.antigravity.turnUsage;
            if (turn === 1) {
              for (const frame of calls)
                await fake.sessionUpdate(SESSION_ID, frame);
              return { result: { stopReason: 'end_turn', usage } };
            }
            // A delayed frame has no turn identity and cannot be a billing source.
            await fake.sessionUpdate(SESSION_ID, calls[2]);
            return { result: { stopReason: 'end_turn' } };
          });
        },
        antigravityAcpProfile,
        { consumer },
      );
      await h.session.start();
      await h.session.prompt('first');
      const progress = h.events.filter((e) => e.type === 'usageProgress');
      expect(progress).toEqual(
        consumer === 'lane'
          ? []
          : calls.map(({ used, _meta }) =>
              expect.objectContaining({
                cumulative: true,
                usage: expect.objectContaining({
                  inputTokens: _meta.antigravity.turnUsage.inputTokens,
                  outputTokens: _meta.antigravity.turnUsage.outputTokens,
                  cacheReadTokens: _meta.antigravity.turnUsage.cachedReadTokens,
                  cacheWriteTokens: 0,
                  contextTokens: used,
                  contextWindow: 1048576,
                }),
              }),
            ),
      );
      await h.session.prompt('second');
      expect(
        h.events.filter((e) => e.type === 'usage').map((e) => e.usage),
      ).toEqual([
        expect.objectContaining({
          inputTokens: 24537,
          outputTokens: 726,
          cacheReadTokens: 35859,
        }),
        undefined,
      ]);
      h.abort.abort();
    },
  );

  it('does not bill a Kimi turn from a delayed usage update of the previous prompt', async () => {
    const selectedModel = 'kimi-code/kimi-for-coding';
    // Turn A's complete snapshot and USD cost, as Kimi sends it after the fact.
    const delayedFromA = {
      sessionUpdate: 'usage_update',
      used: 500,
      size: 1000,
      cost: { currency: 'USD', amount: 0.25 },
      _meta: {
        usage: { inputTokens: 13, outputTokens: 3, cacheReadTokens: 11 },
      },
    };
    const h = start(
      {
        configOptions: [
          {
            id: 'model',
            category: 'model',
            type: 'select',
            currentValue: selectedModel,
            options: [{ value: selectedModel, name: 'Kimi for Coding' }],
          },
        ],
      },
      (agent) => {
        let turn = 0;
        agent.handle('session/prompt', async (_params, fake) => {
          turn++;
          // Turns B and C both receive turn A's update while they run.
          if (turn >= 2) await fake.sessionUpdate(SESSION_ID, delayedFromA);
          return {
            result:
              turn === 1
                ? {
                    stopReason: 'end_turn',
                    _meta: { usage: { inputTokens: 13, outputTokens: 3 } },
                  }
                : turn === 3
                  ? {
                      stopReason: 'end_turn',
                      _meta: { usage: { inputTokens: 7, outputTokens: 2 } },
                    }
                  : { stopReason: 'end_turn' },
          };
        });
      },
      kimiAcpProfile,
      { model: 'requested-model-alias' },
    );
    await h.session.start();
    await expect(h.session.prompt('turn A')).resolves.toBe(0);
    await expect(h.session.prompt('turn B, no usage of its own')).resolves.toBe(
      0,
    );
    await expect(h.session.prompt('turn C, reply with usage')).resolves.toBe(0);

    const usage = h.events
      .filter((event) => event.type === 'usage')
      .map((event) => event.usage);
    expect(usage).toEqual([
      { inputTokens: 13, outputTokens: 3, model: selectedModel },
      // Neither A's tokens nor A's USD are billed to B or C.
      undefined,
      { inputTokens: 7, outputTokens: 2, model: selectedModel },
    ]);
    // The update stays session evidence (context fill and running cost).
    expect(
      h.events.filter((event) => event.type === 'sessionUsage'),
    ).toHaveLength(2);
    expect(
      h.events
        .filter((event) => event.type === 'terminal')
        .map((event) => event.usage),
    ).toEqual(usage);
  });

  it('uses only the completed native Kimi turn and never bills the session-scoped ACP USD cost', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ptah-kimi-wire-'));
    const cwd = join(home, 'worktree');
    const hash = createHash('sha256')
      .update(cwd.split(sep).join('/'))
      .digest('hex')
      .slice(0, 12);
    const sessionId = 'session_41f4bda8-1aaa-405c-9ec1-b13cc9cae522';
    const model = 'kimi-code/kimi-for-coding';
    const workspace = join(home, 'sessions', `wd_worktree_${hash}`);
    const wire = join(workspace, sessionId, 'agents', 'main', 'wire.jsonl');
    const otherWire = join(
      workspace,
      'session_other',
      'agents',
      'main',
      'wire.jsonl',
    );
    const jsonl = (rows: object[]) =>
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
    const nativeTurn = (
      turnId: number,
      selectedModel = model,
      completed = true,
    ) => {
      const promptId = `msg_${turnId}`;
      const records: object[] = [
        { type: 'turn.prompt', agentId: 'main', turnId, promptId, time: 100 },
        // Kimi's native per-call usage has no turnId or promptId.
        {
          type: 'usage.record',
          agentId: 'main',
          usageScope: 'turn',
          time: 101,
          model: selectedModel,
          usage: {
            inputOther: 74,
            inputCacheRead: 33978,
            inputCacheCreation: 0,
            output: 46,
          },
        },
        {
          type: 'usage.record',
          agentId: 'main',
          usageScope: 'turn',
          time: 102,
          model: selectedModel,
          usage: {
            inputOther: 2,
            inputCacheRead: 10,
            inputCacheCreation: 3,
            output: 4,
          },
        },
      ];
      if (completed)
        records.push(
          {
            type: 'turn.ended',
            agentId: 'main',
            turnId,
            time: 103,
            reason: 'completed',
          },
          {
            type: 'prompt.completed',
            agentId: 'main',
            promptId,
            time: 104,
            reason: 'completed',
          },
        );
      return records;
    };
    try {
      mkdirSync(dirname(wire), { recursive: true });
      mkdirSync(dirname(otherWire), { recursive: true });
      const header = { type: 'metadata', protocol_version: '1.5' };
      writeFileSync(wire, jsonl([header, ...nativeTurn(0)]));
      writeFileSync(otherWire, jsonl([header]));
      const h = start(
        {
          sessionId,
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: model,
              options: [{ value: model, name: 'Kimi for Coding' }],
            },
          ],
        },
        (agent) => {
          let turn = 0;
          agent.handle('session/prompt', async (_params, fake) => {
            turn++;
            if (turn === 1 || turn === 3)
              appendFileSync(wire, jsonl(nativeTurn(turn)));
            if (turn === 2) appendFileSync(otherWire, jsonl(nativeTurn(turn)));
            if (turn === 4)
              appendFileSync(
                wire,
                jsonl(nativeTurn(turn, 'kimi-code/another-model')),
              );
            if (turn === 5)
              appendFileSync(wire, jsonl(nativeTurn(turn, model, false)));
            if (turn === 6)
              appendFileSync(
                wire,
                jsonl([...nativeTurn(turn), ...nativeTurn(turn + 1)]),
              );
            if (turn === 7)
              appendFileSync(
                wire,
                jsonl([
                  ...nativeTurn(turn + 1),
                  { type: 'message', content: 'x'.repeat(4 * 1024 * 1024) },
                ]),
              );
            if (turn === 1 || turn === 3)
              await fake.sessionUpdate(sessionId, {
                sessionUpdate: 'usage_update',
                used: 34000,
                size: 100000,
                cost: { currency: 'USD', amount: 0.125 },
              });
            await fake.sessionUpdate(sessionId, {
              sessionUpdate: 'usage_update',
              used: 34001,
              size: 100000,
            });
            return {
              result:
                turn === 3
                  ? {
                      stopReason: 'end_turn',
                      _meta: {
                        usage: {
                          inputTokens: 13,
                          outputTokens: 3,
                          costUsd: 0.25,
                        },
                      },
                    }
                  : { stopReason: 'end_turn' },
            };
          });
        },
        kimiAcpProfile,
        { workingDirectory: cwd },
        undefined,
        {
          baseEnv: { KIMI_CODE_HOME: home },
          kimiWireSettleMs: 50,
        },
      );
      await h.session.start();
      expect(h.resolved).toEqual([sessionId]);
      for (const prompt of [
        'wire usage',
        'other session',
        'ACP reply',
        'other model',
        'incomplete',
        'ambiguous',
        'oversized',
      ]) {
        await expect(h.session.prompt(prompt)).resolves.toBe(0);
      }
      const usage = h.events
        .filter((event) => event.type === 'usage')
        .map((event) => event.usage);
      expect(usage).toEqual([
        {
          model,
          inputTokens: 76,
          cacheReadTokens: 33988,
          cacheWriteTokens: 3,
          outputTokens: 50,
        },
        undefined,
        { model, inputTokens: 13, outputTokens: 3, costUsd: 0.25 },
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      expect(
        h.events
          .filter((event) => event.type === 'terminal')
          .map((event) => event.usage),
      ).toEqual(usage);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps the next Kimi turn usage when the previous prompt completion lands in its append', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ptah-kimi-wire-'));
    const cwd = join(home, 'worktree');
    const sessionId = 'session_7c0e9a52-2bbb-4c1d-9f3e-0d1c2b3a4f5e';
    const model = 'kimi-code/kimi-for-coding';
    const wire = join(
      home,
      'sessions',
      'wd_worktree_0123456789ab',
      sessionId,
      'agents',
      'main',
      'wire.jsonl',
    );
    const jsonl = (rows: object[]) =>
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
    const opened = (turnId: number, output: number) => [
      {
        type: 'turn.prompt',
        agentId: 'main',
        turnId,
        promptId: `msg_${turnId}`,
        time: 100,
      },
      {
        type: 'usage.record',
        agentId: 'main',
        usageScope: 'turn',
        time: 101,
        model,
        usage: {
          inputOther: 5,
          inputCacheRead: 7,
          inputCacheCreation: 0,
          output,
        },
      },
    ];
    const ended = (turnId: number) => ({
      type: 'turn.ended',
      agentId: 'main',
      turnId,
      time: 103,
      reason: 'completed',
    });
    const completed = (turnId: number) => ({
      type: 'prompt.completed',
      agentId: 'main',
      promptId: `msg_${turnId}`,
      time: 104,
      reason: 'completed',
    });
    try {
      mkdirSync(dirname(wire), { recursive: true });
      writeFileSync(
        wire,
        jsonl([{ type: 'metadata', protocol_version: '1.5' }]),
      );
      const h = start(
        {
          sessionId,
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: model,
              options: [{ value: model, name: 'Kimi for Coding' }],
            },
          ],
        },
        (agent) => {
          let turn = 0;
          agent.handle('session/prompt', async () => {
            turn++;
            // Each prompt's terminal records are flushed after the next cursor is taken.
            if (turn === 1)
              appendFileSync(wire, jsonl([...opened(1, 11), ended(1)]));
            if (turn === 2)
              appendFileSync(wire, jsonl([completed(1), ...opened(2, 22)]));
            if (turn === 3)
              appendFileSync(
                wire,
                jsonl([ended(2), completed(2), ...opened(3, 33), ended(3)]),
              );
            return {
              result:
                turn === 2
                  ? {
                      stopReason: 'end_turn',
                      _meta: { usage: { inputTokens: 13, outputTokens: 3 } },
                    }
                  : { stopReason: 'end_turn' },
            };
          });
        },
        kimiAcpProfile,
        { workingDirectory: cwd },
        undefined,
        {
          baseEnv: { KIMI_CODE_HOME: home },
          kimiWireSettleMs: 50,
        },
      );
      await h.session.start();
      for (const prompt of [
        'wire usage',
        'ACP reply',
        'wire after ACP reply',
      ]) {
        await expect(h.session.prompt(prompt)).resolves.toBe(0);
      }
      const wireUsage = (output: number) => ({
        model,
        inputTokens: 5,
        cacheReadTokens: 7,
        cacheWriteTokens: 0,
        outputTokens: output,
      });
      expect(
        h.events
          .filter((event) => event.type === 'usage')
          .map((event) => event.usage),
      ).toEqual([
        wireUsage(11),
        { model, inputTokens: 13, outputTokens: 3 },
        wireUsage(33),
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('ends only the Kimi wire-usage wait when interrupted after the prompt answered', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ptah-kimi-wire-'));
    const cwd = join(home, 'worktree');
    const sessionId = 'session_3b1f6c2d-8e4a-4f7b-9c0d-1a2b3c4d5e6f';
    const model = 'kimi-code/kimi-for-coding';
    const wire = join(
      home,
      'sessions',
      'wd_worktree_0123456789ab',
      sessionId,
      'agents',
      'main',
      'wire.jsonl',
    );
    const jsonl = (rows: object[]) =>
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
    let promptsAnswered = 0;
    try {
      mkdirSync(dirname(wire), { recursive: true });
      writeFileSync(
        wire,
        jsonl([{ type: 'metadata', protocol_version: '1.5' }]),
      );
      const h = start(
        {
          sessionId,
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: model,
              options: [{ value: model, name: 'Kimi for Coding' }],
            },
          ],
        },
        (agent) => {
          let turn = 0;
          agent.handle('session/prompt', async () => {
            turn++;
            // Turn 1 appends nothing, so the usage read polls until interrupted.
            if (turn === 2) {
              appendFileSync(
                wire,
                jsonl([
                  {
                    type: 'turn.prompt',
                    agentId: 'main',
                    turnId: 2,
                    promptId: 'msg_2',
                    time: 100,
                  },
                  {
                    type: 'usage.record',
                    agentId: 'main',
                    usageScope: 'turn',
                    time: 101,
                    model,
                    usage: {
                      inputOther: 4,
                      inputCacheRead: 6,
                      inputCacheCreation: 0,
                      output: 8,
                    },
                  },
                  {
                    type: 'turn.ended',
                    agentId: 'main',
                    turnId: 2,
                    time: 103,
                    reason: 'completed',
                  },
                  {
                    type: 'prompt.completed',
                    agentId: 'main',
                    promptId: 'msg_2',
                    time: 104,
                    reason: 'completed',
                  },
                ]),
              );
            }
            promptsAnswered++;
            return { result: { stopReason: 'end_turn' } };
          });
        },
        kimiAcpProfile,
        { workingDirectory: cwd },
        undefined,
        {
          baseEnv: { KIMI_CODE_HOME: home },
          // Far longer than the test: only the interrupt can end this wait.
          kimiWireSettleMs: 60_000,
        },
      );
      await h.session.start();
      const first = h.session.prompt('no usage yet');
      // Wait until the prompt has answered and the wire read is polling.
      for (let i = 0; i < 200 && promptsAnswered === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(h.session.isTurnRunning()).toBe(true);
      await expect(h.session.interrupt()).resolves.toBe(true);
      await expect(first).resolves.toBe(0);
      expect(
        h.agent.received.some((message) => message.method === 'session/cancel'),
      ).toBe(false);
      expect(h.transport.killCount).toBe(0);
      const terminals = h.events.filter((event) => event.type === 'terminal');
      expect(terminals).toEqual([
        expect.objectContaining({
          type: 'terminal',
          status: 'completed',
          disposition: 'reusable',
        }),
      ]);
      expect(terminals[0]).not.toHaveProperty('usage');
      await expect(h.session.prompt('wire usage')).resolves.toBe(0);
      expect(
        h.events
          .filter((event) => event.type === 'usage')
          .map((event) => event.usage),
      ).toEqual([
        undefined,
        {
          model,
          inputTokens: 4,
          cacheReadTokens: 6,
          cacheWriteTokens: 0,
          outputTokens: 8,
        },
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('surfaces a Kimi 5-hour quota failure from the wire as a failed turn', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ptah-kimi-wire-'));
    const cwd = join(home, 'worktree');
    const sessionId = 'session_9a8b7c6d-5e4f-4a3b-8c7d-6e5f4a3b2c1d';
    const model = 'kimi-code/kimi-for-coding';
    const wire = join(
      home,
      'sessions',
      'wd_worktree_0123456789ab',
      sessionId,
      'agents',
      'main',
      'wire.jsonl',
    );
    const jsonl = (rows: object[]) =>
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
    const quotaMessage =
      "429 You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.";
    try {
      mkdirSync(dirname(wire), { recursive: true });
      writeFileSync(
        wire,
        jsonl([{ type: 'metadata', protocol_version: '1.5' }]),
      );
      const h = start(
        {
          sessionId,
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: model,
              options: [{ value: model, name: 'Kimi for Coding' }],
            },
          ],
        },
        (agent) => {
          agent.handle('session/prompt', async () => {
            appendFileSync(
              wire,
              jsonl([
                {
                  type: 'turn.prompt',
                  agentId: 'main',
                  turnId: 0,
                  promptId: 'msg_quota',
                  time: 100,
                },
                {
                  type: 'turn.step.interrupted',
                  agentId: 'main',
                  turnId: 0,
                  step: 1,
                  reason: 'error',
                  message: `[provider.api_error] ${quotaMessage}`,
                  time: 101,
                },
                {
                  type: 'turn.ended',
                  agentId: 'main',
                  turnId: 0,
                  reason: 'failed',
                  error: {
                    code: 'provider.api_error',
                    message: quotaMessage,
                    name: 'APIProviderQuotaExhaustedError',
                    details: {
                      statusCode: 429,
                      requestId: null,
                      traceId: '00000000000000000000000000000000',
                    },
                    retryable: false,
                  },
                  durationMs: 1743,
                  time: 102,
                },
                {
                  type: 'prompt.completed',
                  agentId: 'main',
                  promptId: 'msg_quota',
                  finishedAt: '2026-12-04T19:22:49.599Z',
                  reason: 'failed',
                  time: 103,
                },
              ]),
            );
            // A quota stop answers session/prompt normally.
            return { result: { stopReason: 'end_turn' } };
          });
        },
        kimiAcpProfile,
        { workingDirectory: cwd },
        undefined,
        {
          baseEnv: { KIMI_CODE_HOME: home },
          kimiWireSettleMs: 50,
        },
      );
      await h.session.start();

      await expect(h.session.prompt('hits the quota')).resolves.toBe(1);

      expect(h.events.filter((event) => event.type === 'error')).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({
            message: expect.stringContaining('5-hour usage limit'),
          }),
        }),
      ]);
      expect(h.events.filter((event) => event.type === 'usage')).toEqual([]);
      expect(h.events.filter((event) => event.type === 'terminal')).toEqual([
        expect.objectContaining({ status: 'failed', disposition: 'reusable' }),
      ]);
      // The quota text replaces the bare "telemetry unavailable" outcome.
      expect(h.logger.debug).toHaveBeenCalledWith(
        '[AcpSessionHandle] Kimi turn usage source',
        expect.objectContaining({ reason: 'turn-failed' }),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('does not emit a Kimi turn-failed error for an aborted turn (M3 regression)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ptah-kimi-wire-'));
    const cwd = join(home, 'worktree');
    const sessionId = 'session_9a8b7c6d-5e4f-4a3b-8c7d-6e5f4a3b2c1e';
    const model = 'kimi-code/kimi-for-coding';
    const wire = join(
      home,
      'sessions',
      'wd_worktree_0123456789ab',
      sessionId,
      'agents',
      'main',
      'wire.jsonl',
    );
    const jsonl = (rows: object[]) =>
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
    try {
      mkdirSync(dirname(wire), { recursive: true });
      writeFileSync(
        wire,
        jsonl([{ type: 'metadata', protocol_version: '1.5' }]),
      );
      let abortSession: () => void = () => undefined;
      const h = start(
        {
          sessionId,
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: model,
              options: [{ value: model, name: 'Kimi for Coding' }],
            },
          ],
        },
        (agent) => {
          agent.handle('session/prompt', async () => {
            appendFileSync(
              wire,
              jsonl([
                {
                  type: 'turn.prompt',
                  agentId: 'main',
                  turnId: 0,
                  promptId: 'msg_q',
                  time: 100,
                },
                {
                  type: 'turn.ended',
                  agentId: 'main',
                  turnId: 0,
                  reason: 'failed',
                  error: { code: 'provider.api_error', message: 'quota gone' },
                  time: 102,
                },
                {
                  type: 'prompt.completed',
                  agentId: 'main',
                  promptId: 'msg_q',
                  reason: 'failed',
                  time: 103,
                },
              ]),
            );
            abortSession();
            return { result: { stopReason: 'end_turn' } };
          });
        },
        kimiAcpProfile,
        { workingDirectory: cwd },
        undefined,
        {
          baseEnv: { KIMI_CODE_HOME: home },
          kimiWireSettleMs: 50,
        },
      );
      abortSession = () => h.abort.abort();
      await h.session.start();

      await expect(h.session.prompt('aborted quota')).resolves.toBe(1);

      expect(h.events.filter((event) => event.type === 'error')).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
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
          await fake.sessionUpdate(
            String(params['sessionId']),
            copilotSyntheticUsageUpdate,
          );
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
    expect(usage?.type === 'usage' && usage.usage).not.toHaveProperty(
      'cacheWriteTokens',
    );
    h.abort.abort();
  });

  it('keeps usage after the old drain and during a later prompt session-scoped', async () => {
    const h = start(
      {},
      (agent) => {
        agent.handle('session/prompt', () => ({
          result: copilotSyntheticPromptResult,
        }));
      },
      copilotAcpProfile,
    );
    await h.session.start();
    await expect(h.session.prompt('first')).resolves.toBe(0);
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
    try {
      await jest.advanceTimersByTimeAsync(2_001); // Beyond the former two-second drain.
      await h.agent.sessionUpdate(SESSION_ID, copilotSyntheticUsageUpdate);
      h.agent.handle('session/prompt', async (_params, agent) => {
        await agent.sessionUpdate(SESSION_ID, {
          ...copilotSyntheticUsageUpdate,
          used: 777,
        });
        return { result: copilotSyntheticPromptResult };
      });
      await expect(h.session.prompt('second')).resolves.toBe(0);
      const evidence = h.events.filter(
        (event) => event.type === 'sessionUsage',
      );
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
  ] as const)(
    'retains reported usage when Copilot stops with %s',
    async (stopReason, status) => {
      const h = start(
        {},
        (agent) => {
          agent.handle('session/prompt', () => ({
            result: {
              ...copilotSyntheticPromptResult,
              stopReason,
              _meta: {
                usage: {
                  model: 'billed-model',
                  cacheWriteTokens: 3,
                  costUsd: 0.01,
                },
              },
            },
          }));
        },
        copilotAcpProfile,
      );
      try {
        await h.session.start();
        await expect(h.session.prompt('hi')).resolves.toBe(1);
        expect(h.events.at(-1)).toMatchObject({
          type: 'terminal',
          status,
          usage: {
            inputTokens: 7,
            outputTokens: 2,
            cacheReadTokens: 5,
            cacheWriteTokens: 3,
            model: 'billed-model',
            costUsd: 0.01,
          },
        });
      } finally {
        h.abort.abort();
      }
    },
  );

  it('preserves session evidence and correlated error usage on prompt rejection', async () => {
    const h = start(
      {},
      (agent) => {
        agent.handle('session/prompt', async (_params, active) => {
          await active.sessionUpdate(SESSION_ID, copilotSyntheticUsageUpdate);
          return {
            error: {
              code: -32603,
              message: 'Synthetic failure',
              data: copilotSyntheticPromptResult,
            },
          };
        });
      },
      copilotAcpProfile,
    );
    try {
      await h.session.start();
      await expect(h.session.prompt('hi')).resolves.toBe(1);
      expect(h.events).toContainEqual(
        expect.objectContaining({
          type: 'sessionUsage',
          usage: { contextTokens: 900, contextWindow: 1000 },
        }),
      );
      expect(h.events.at(-1)).toMatchObject({
        type: 'terminal',
        status: 'failed',
        usage: { inputTokens: 7, outputTokens: 2 },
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
    await expect(h.session.start()).resolves.toEqual({
      ok: true,
      restoredContext: false,
    });
    expect(h.agent.received[0]).toMatchObject({
      method: 'initialize',
      params: { protocolVersion: 1 },
    });
    h.abort.abort();
  });

  it('refuses a version 2 reply whose shape is not v1', async () => {
    const h = start({
      protocolVersion: 2,
      agentCapabilities: { loadSession: 'yes' },
    });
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
      expect.objectContaining({
        type: 'terminal',
        status: 'failed',
        disposition: 'broken',
      }),
    ]);
    h.abort.abort();
  });
});

describe('background session controls', () => {
  const modelOption = (currentValue: string) => ({
    id: 'model',
    name: 'Model',
    type: 'select',
    category: 'model',
    currentValue,
    options: ['configured-high', 'second-model'].map((value) => ({
      value,
      name: value,
    })),
  });
  const modeOption = (currentValue: string) => ({
    id: 'approval-mode',
    name: 'Mode',
    type: 'select',
    category: 'mode',
    currentValue,
    options: ['auto', 'plan'].map((value) => ({ value, name: value })),
  });
  const modes = {
    currentModeId: 'plan',
    availableModes: [{ id: 'plan' }, { id: 'auto' }],
  };

  const notifyConfig = async (
    agent: FakeAcpAgent,
    configOptions: readonly unknown[],
  ) => {
    await agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'config_option_update',
      configOptions,
    });
    // A request round trip lets the SDK consume the preceding notification.
    await agent.request('session/request_permission', {
      sessionId: 'other-session',
      toolCall: { toolCallId: 'other-call' },
      options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
    });
  };

  it.each(['configured-high', 'configured'])(
    'confirms the Antigravity binding model as the vendor returned it (%s)',
    async (confirmed) => {
      const h = start(
        {},
        (agent) => {
          agent.handle('session/new', () => ({
            result: {
              sessionId: SESSION_ID,
              models: {
                currentModelId: 'initial-model',
                availableModels: [
                  { modelId: 'configured-high' },
                  { modelId: 'second-model' },
                ],
              },
            },
          }));
          agent.handle('session/set_config_option', () => ({
            result: { configOptions: [modelOption(confirmed)] },
          }));
        },
        antigravityAcpProfile,
        { model: 'configured-high', reasoningEffort: 'high' },
        undefined,
        { requireAdvertisedModel: true },
      );

      expect(h.session.confirmedModel()).toBeNull();
      await expect(h.session.start()).resolves.toMatchObject({ ok: true });
      expect(
        h.agent.received.filter(({ method }) =>
          method?.startsWith('session/set_'),
        ),
      ).toEqual([
        expect.objectContaining({
          method: 'session/set_config_option',
          params: expect.objectContaining({
            configId: 'model',
            value: 'configured-high',
          }),
        }),
      ]);
      expect(h.session.getReportedState().model).toBe('initial-model');
      expect(h.session.confirmedModel()).toBe(confirmed);
      h.abort.abort();
      await h.session.stopped;
      expect(h.session.confirmedModel()).toBeNull();
    },
  );

  it.each([
    ['background', true, null],
    ['ordinary', false, 'configured-high'],
  ] as const)(
    'handles a later model fallback for a %s session',
    async (_consumer, requireAdvertisedModel, confirmedModel) => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(100);
      const h = start(
        { configOptions: [modelOption('initial-model')] },
        (agent) => {
          agent.handle('session/set_config_option', () => ({
            result: { configOptions: [modelOption('configured-high')] },
          }));
        },
        undefined,
        {},
        undefined,
        { requireAdvertisedModel },
      );
      try {
        await h.session.start();
        await expect(h.session.setModel('configured-high')).resolves.toBe(true);
        expect(h.session.confirmedModel()).toBe('configured-high');

        clock.mockReturnValue(10_000);
        await notifyConfig(h.agent, [modelOption('second-model')]);
        await notifyConfig(h.agent, [modeOption('auto')]);
        expect(h.session.confirmedModel()).toBe(confirmedModel);
      } finally {
        clock.mockRestore();
        h.abort.abort();
        await h.session.stopped;
      }
    },
  );

  it.each([
    ['background', true, 'second-model', null],
    ['ordinary', false, 'second-model', 'configured-high'],
    ['background without a reported model', true, null, 'configured-high'],
  ] as const)(
    'tracks the model reported in a mode reply for a %s session',
    async (
      _consumer,
      requireAdvertisedModel,
      reportedModel,
      confirmedModel,
    ) => {
      const h = start(
        { configOptions: [modelOption('initial-model'), modeOption('plan')] },
        (agent) => {
          agent.handle('session/set_config_option', ({ configId }) => ({
            result: {
              configOptions:
                configId === 'model'
                  ? [modelOption('configured-high'), modeOption('plan')]
                  : [
                      modeOption('auto'),
                      ...(reportedModel === null
                        ? []
                        : [modelOption(reportedModel)]),
                    ],
            },
          }));
        },
        undefined,
        {},
        undefined,
        { requireAdvertisedModel },
      );
      try {
        await h.session.start();
        await expect(h.session.setModel('configured-high')).resolves.toBe(true);
        expect(h.session.confirmedModel()).toBe('configured-high');

        await expect(h.session.setMode('auto')).resolves.toBe(true);
        expect(h.session.currentModeId).toBe('auto');
        expect(h.session.confirmedModel()).toBe(confirmedModel);
      } finally {
        h.abort.abort();
        await h.session.stopped;
      }
    },
  );

  it('does not use a mode reply to confirm a pending model write', async () => {
    let acknowledgeModel!: () => void;
    const modelAck = new Promise<void>((resolve) => {
      acknowledgeModel = resolve;
    });
    const h = start(
      { configOptions: [modelOption('initial-model'), modeOption('plan')] },
      (agent) => {
        agent.handle('session/set_config_option', async ({ configId }) => {
          if (configId === 'model') {
            await modelAck;
            return { result: {} };
          }
          return {
            result: {
              configOptions: [modelOption('initial-model'), modeOption('auto')],
            },
          };
        });
      },
      undefined,
      {},
      undefined,
      { requireAdvertisedModel: true },
    );
    try {
      await h.session.start();
      const write = h.session.setModel('configured-high');
      await expect(h.session.setMode('auto')).resolves.toBe(true);
      acknowledgeModel();
      await expect(write).resolves.toBe(true);
      expect(h.session.confirmedModel()).toBeNull();

      await notifyConfig(h.agent, [
        modelOption('configured-high'),
        modeOption('auto'),
      ]);
      expect(h.session.confirmedModel()).toBe('configured-high');
    } finally {
      acknowledgeModel();
      h.abort.abort();
      await h.session.stopped;
    }
  });

  it('confirms an echo-only ACK only when a later config update reports the model', async () => {
    const h = start(
      { configOptions: [modelOption('initial-model')] },
      (agent) => {
        agent.handle('session/set_config_option', (params) => ({
          result: { value: params['value'] },
        }));
      },
    );
    await h.session.start();
    expect(h.session.confirmedModel()).toBeNull();
    await expect(h.session.setModel('configured-high')).resolves.toBe(true);
    expect(h.session.confirmedModel()).toBeNull();

    await notifyConfig(h.agent, [modeOption('auto')]);
    expect(h.session.confirmedModel()).toBeNull();
    await notifyConfig(h.agent, [modelOption('configured')]);
    expect(h.session.getReportedState().model).toBe('configured');
    expect(h.session.confirmedModel()).toBe('configured');

    await expect(h.session.setModel('second-model')).resolves.toBe(true);
    expect(h.session.confirmedModel()).toBeNull();
    h.abort.abort();
  });

  it('discards late notifications after the confirmation window and after a superseding write', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(100);
    const h = start(
      { configOptions: [modelOption('initial-model')] },
      (agent) => {
        agent.handle('session/set_config_option', () => ({ result: {} }));
      },
    );
    await h.session.start();
    await h.session.setModel('configured-high');
    clock.mockReturnValue(10_000);
    await notifyConfig(h.agent, [modelOption('configured-high')]);
    expect(h.session.confirmedModel()).toBeNull();

    await h.session.setModel('second-model');
    await notifyConfig(h.agent, [modelOption('configured-high')]);
    expect(h.session.confirmedModel()).toBeNull();

    h.agent.handle('session/set_config_option', () => ({
      result: { configOptions: [modelOption('second-model')] },
    }));
    await h.session.setModel('second-model');
    expect(h.session.confirmedModel()).toBe('second-model');
    h.abort.abort();
  });

  it('rejects an unadvertised Antigravity target before writing it when opted in', async () => {
    const h = start(
      { configOptions: [modelOption('initial-model')] },
      undefined,
      antigravityAcpProfile,
      { model: 'missing-model' },
      undefined,
      { requireAdvertisedModel: true },
    );
    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(
      h.agent.received.some(
        ({ method }) => method === 'session/set_config_option',
      ),
    ).toBe(false);
    expect(h.session.confirmedModel()).toBeNull();
  });

  it.each([{ modes }, { configOptions: [modeOption('plan')] }])(
    'reads and updates live mode through either advertised control (%j)',
    async (agentOptions) => {
      const h = start(
        agentOptions,
        (agent) => {
          agent.handle('session/set_mode', () => ({ result: {} }));
          agent.handle('session/set_config_option', () => ({
            result: { configOptions: [modeOption('auto')] },
          }));
        },
        profile,
        {},
        undefined,
        { requireConfirmedMode: true },
      );
      expect(h.session.currentModeId).toBeNull();
      await expect(h.session.start()).resolves.toMatchObject({ ok: true });
      expect(h.session.currentModeId).toBe('plan');
      await expect(h.session.setMode('auto')).resolves.toBe(true);
      expect(h.session.currentModeId).toBe('auto');
      await expect(h.session.prompt('initial')).resolves.toBe(0);

      await h.agent.sessionUpdate(SESSION_ID, {
        sessionUpdate: 'current_mode_update',
        currentModeId: 'plan',
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.session.currentModeId).toBe('plan');
      await expect(h.session.prompt('correction')).resolves.toBe(1);
      expect(
        h.agent.received.filter(({ method }) => method === 'session/prompt'),
      ).toHaveLength(1);
      await h.session.stopped;
      expect(h.session.currentModeId).toBeNull();
    },
  );

  it('sends no prompt when beforePrompt refuses after the mode switch, and rejects with that error', async () => {
    const grant = { active: false };
    const refusal = new Error('desktop grant active');
    const h = start(
      { modes },
      (agent) => {
        agent.handle('session/set_mode', () => {
          // The grant starts while the turn awaits its mode switch.
          grant.active = true;
          return { result: {} };
        });
      },
      { ...profile, turnStartMode: () => 'auto' },
      {},
      undefined,
      {
        beforePrompt: () => {
          if (grant.active) throw refusal;
        },
      },
    );
    await expect(h.session.start()).resolves.toMatchObject({ ok: true });
    await expect(h.session.prompt('hello')).rejects.toBe(refusal);
    expect(
      h.agent.received.filter(({ method }) => method === 'session/prompt'),
    ).toHaveLength(0);
    expect(h.events.filter((event) => event.type === 'terminal')).toMatchObject(
      [{ status: 'interrupted', disposition: 'reusable' }],
    );
  });

  it.each([
    ['refused', { error: { code: -32602, message: 'mode refused' } }],
    ['unconfirmed', { result: { modeId: 'auto' } }],
  ] as const)(
    'fails setup for a %s profile mode only when opted in',
    async (_label, reply) => {
      const makeSession = (runtimeConfig: Partial<AcpSessionConfig>) =>
        start(
          { configOptions: [modeOption('plan')] },
          (agent) => agent.handle('session/set_config_option', () => reply),
          { ...profile, modeFor: () => 'auto' },
          { consumer: 'lane' },
          undefined,
          runtimeConfig,
        );
      const strict = makeSession({
        requireConfirmedMode: true,
        respawnOnPrompt: false,
      });
      const ordinary = makeSession({});

      await expect(strict.session.start()).resolves.toEqual({
        ok: false,
        reason: 'mode-unconfirmed',
      });
      await strict.session.stopped;
      expect(strict.transport.killCount).toBe(1);
      expect(
        strict.agent.received.some(({ method }) => method === 'session/prompt'),
      ).toBe(false);

      await expect(ordinary.session.start()).resolves.toEqual({
        ok: true,
        restoredContext: false,
      });
      expect(ordinary.session.currentModeId).toBe('plan');
      await expect(ordinary.session.prompt('continue')).resolves.toBe(0);
      ordinary.abort.abort();
    },
  );

  it('returns false for an unconfirmed generic mode change and stops the opted-in session', async () => {
    const h = start(
      { modes },
      (agent) => {
        agent.handle('session/set_mode', () => ({
          result: { currentModeId: 'plan' },
        }));
      },
      profile,
      {},
      undefined,
      { requireConfirmedMode: true, respawnOnPrompt: false },
    );

    await expect(h.session.start()).resolves.toMatchObject({ ok: true });
    await expect(h.session.setMode('auto')).resolves.toBe(false);
    await h.session.stopped;
    expect(h.transport.killCount).toBe(1);
    await expect(h.session.prompt('continue')).resolves.toBe(1);
    expect(h.session.getProcessGeneration()).toBe(1);
    expect(
      h.agent.received.some(({ method }) => method === 'session/prompt'),
    ).toBe(false);
  });

  it('keeps the session settlement pending after root exit until the transport receipt settles', async () => {
    let finishTree!: () => void;
    const treeDone = new Promise<void>((resolve) => {
      finishTree = resolve;
    });
    const agent = createFakeAcpAgent();
    live.push(agent);
    const transport = createFakeAcpTransport(agent);
    const h = start({}, undefined, profile, {}, undefined, {
      transportFactory: () => ({
        ...transport,
        stopped: transport.exited.then(() => treeDone),
      }),
    });
    await h.session.start();
    const settled = jest.fn();
    const receipt = h.session.stopped.then(settled);
    await transport.exit(0);
    await h.session.exited;
    expect(settled).not.toHaveBeenCalled();
    finishTree();
    await receipt;
    expect(settled).toHaveBeenCalledTimes(1);
  });
});

describe('available commands', () => {
  /** Every recorded `available_commands_update` payload of a fixture, in order. */
  function recordedCommandUpdates(name: string): Record<string, unknown>[] {
    return readAcpFixture(name)
      .filter(
        (envelope) =>
          envelope.dir === 'in' &&
          envelope.msg?.['method'] === 'session/update',
      )
      .map(
        (envelope) =>
          (envelope.msg?.['params'] as { update?: unknown } | undefined)
            ?.update,
      )
      .filter(
        (update): update is Record<string, unknown> =>
          typeof update === 'object' &&
          update !== null &&
          (update as Record<string, unknown>)['sessionUpdate'] ===
            'available_commands_update',
      );
  }

  async function captured(fixture: string): Promise<AcpSession> {
    const updates = recordedCommandUpdates(fixture);
    expect(updates.length).toBeGreaterThan(0);
    const h = start({}, (agent) =>
      agent.handle('session/prompt', async (params, fake) => {
        for (const update of updates)
          await fake.sessionUpdate(String(params['sessionId']), update);
        return { result: { stopReason: 'end_turn' } };
      }),
    );
    await h.session.start();
    expect(h.session.getAvailableCommands()).toEqual([]);
    await h.session.prompt('hi');
    return h.session;
  }

  it('publishes pathless changes including first empty while refreshing lane paths', async () => {
    const h = start({}, (agent) =>
      agent.handle('session/prompt', async (params, fake) => {
        for (const availableCommands of [
          [],
          [],
          ...[1, 2].map((n) => [
            {
              name: 'test',
              description: 'desc',
              _meta: { path: 'private' + n },
            },
          ]),
        ]) {
          await fake.sessionUpdate(String(params['sessionId']), {
            sessionUpdate: 'available_commands_update',
            availableCommands,
          });
        }
        return { result: { stopReason: 'end_turn' } };
      }),
    );
    await h.session.start();
    const updated = jest.fn();
    expect(h.session.getAvailableCommandsSnapshot()).toBeUndefined();
    const off = h.session.onCommandsUpdated(updated);
    await h.session.prompt('hi');
    off();
    expect(updated.mock.calls).toEqual([
      [[]],
      [[{ name: 'test', description: 'desc' }]],
    ]);
    expect(h.session.getCommandsVersion()).toBe(2);
    expect(h.session.getAvailableCommands()[0]?.path).toBe('private2');
  });

  it('keeps the latest Grok list: 55 entries, skills carry their SKILL.md path', async () => {
    const commands = (
      await captured('grok-plain-turn.ndjson')
    ).getAvailableCommands();
    expect(commands).toHaveLength(55);
    expect(commands[0]).toEqual({
      name: 'compact',
      description: 'Compress conversation history to save context window',
    });
    expect(
      commands.filter((command) => command.path?.endsWith('SKILL.md')),
    ).toHaveLength(40);
    expect(commands.map((command) => command.name)).toContain('always-approve');
  });

  it('keeps the agy list, which has no _meta paths', async () => {
    const commands = (
      await captured('antigravity-p3-ptah-mcp-tool-use.ndjson')
    ).getAvailableCommands();
    expect(commands).toHaveLength(13);
    expect(commands[0]?.name).toBe('goal');
    expect(commands.some((command) => command.path !== undefined)).toBe(false);
  });

  it('reads malformed updates defensively', () => {
    expect(readAvailableCommands({ sessionUpdate: 'plan' })).toBeUndefined();
    expect(
      readAvailableCommands({ sessionUpdate: 'available_commands_update' }),
    ).toBeUndefined();
    expect(
      readAvailableCommands({
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          null,
          { name: '' },
          { name: 'x', description: 3, _meta: { path: 7 } },
        ],
      }),
    ).toEqual([{ name: 'x' }]);
  });
});

describe('per-call usage (Grok `response_completed`)', () => {
  const P1 = readAcpFixture('grok-p1-ptah-mcp-search-use-tool.ndjson');
  /** The recorded `_x.ai/session_notification` params, in order. */
  const vendorNotifications = P1.filter(
    (envelope) =>
      envelope.dir === 'in' &&
      envelope.msg?.['method'] === '_x.ai/session_notification',
  ).map((envelope) => envelope.msg?.['params'] as Record<string, unknown>);
  const grokHooks: AcpVendorProfile = {
    ...profile,
    vendor: 'grok',
    extensions: grokAcpProfile.extensions,
  };

  /** Replays p1's vendor notifications and recorded prompt answer, readdressed to this session. */
  const replayP1 =
    (extra?: (fake: FakeAcpAgent) => Promise<void>) => (agent: FakeAcpAgent) =>
      agent.handle('session/prompt', async (params, fake) => {
        const sessionId = String(params['sessionId']);
        for (const notification of vendorNotifications) {
          await fake.notify('_x.ai/session_notification', {
            ...notification,
            sessionId,
          });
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
      'usageProgress',
      'usageProgress',
      'usageProgress',
      'usage',
    ]);
    const turnId = usageEvents[3]?.turnId;
    const progress = usageEvents.flatMap((event) =>
      event.type === 'usageProgress' ? [event] : [],
    );
    expect(
      progress.map((event) => [event.turnId, event.provider, event.usage]),
    ).toEqual([
      [
        turnId,
        'Test Agent',
        {
          inputTokens: 16603,
          cacheReadTokens: 1664,
          cacheWriteTokens: 0,
          outputTokens: 168,
        },
      ],
      [
        turnId,
        'Test Agent',
        {
          inputTokens: 6660,
          cacheReadTokens: 18432,
          cacheWriteTokens: 0,
          outputTokens: 227,
        },
      ],
      [
        turnId,
        'Test Agent',
        {
          inputTokens: 577,
          cacheReadTokens: 25088,
          cacheWriteTokens: 0,
          outputTokens: 78,
        },
      ],
    ]);
    const total = usageEvents[3];
    expect(total?.type === 'usage' && total.usage).toMatchObject({
      inputTokens: 23840,
      cacheReadTokens: 45184,
      cacheWriteTokens: 0,
      outputTokens: 473,
      costUsd: 0.07311,
    });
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
    await h.agent.notify('_x.ai/session_notification', {
      ...vendorNotifications[0],
      sessionId: SESSION_ID,
    });
    await expect(h.session.prompt('hi')).resolves.toBe(0);
    expect(
      h.events.filter((event) => event.type === 'usageProgress'),
    ).toHaveLength(3);
    h.abort.abort();
  });

  it('warns once per session when usage frames stop parsing, and the turn total still lands (M2)', async () => {
    const drifted = {
      sessionUpdate: 'response_completed',
      usage: { input: 5, output: 1 },
    };
    const h = start(
      {},
      (agent) =>
        agent.handle('session/prompt', async (params, fake) => {
          const sessionId = String(params['sessionId']);
          for (let i = 0; i < 3; i += 1) {
            await fake.notify('_x.ai/session_notification', {
              sessionId,
              update: drifted,
            });
          }
          await fake.notify('_x.ai/session_notification', {
            sessionId,
            update: { sessionUpdate: 'turn_completed' },
          });
          return { result: recordedResult(P1, 'session/prompt') };
        }),
      grokHooks,
    );
    await h.session.start();
    await expect(h.session.prompt('hi')).resolves.toBe(0);
    await expect(h.session.prompt('again')).resolves.toBe(0);
    expect(h.events.some((event) => event.type === 'usageProgress')).toBe(
      false,
    );
    expect(h.events.filter((event) => event.type === 'usage')).toHaveLength(2);
    const warnings = (h.logger.warn as jest.Mock).mock.calls.filter(
      ([message]) =>
        String(message).includes('usage notification did not parse'),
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
    expect(h.events.some((event) => event.type === 'usageProgress')).toBe(
      false,
    );
    expect(h.events.filter((event) => event.type === 'usage')).toHaveLength(1);
    h.abort.abort();
  });
});

describe('advertised Copilot ACP controls', () => {
  const http = {
    name: 'synthetic-http',
    url: 'http://localhost/mcp',
    headers: [],
  };
  const sse = { ...http, name: 'synthetic-sse', type: 'sse' as const };
  const configOptions = [
    {
      id: 'synthetic-model-selector',
      category: 'model',
      type: 'select',
      currentValue: 'default',
      options: [{ value: 'default' }, { value: 'selected' }],
    },
    {
      id: 'synthetic-effort-selector',
      category: 'thought_level',
      type: 'select',
      currentValue: 'low',
      options: [{ value: 'low' }, { value: 'high' }],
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
    expect(
      h.agent.received.find(({ method }) => method === 'session/new')?.params,
    ).toMatchObject({
      cwd: process.cwd(),
      mcpServers: [{ ...http, type: 'http' }],
    });
    expect(
      h.agent.received
        .filter(({ method }) => method === 'session/set_config_option')
        .map(({ params }) => params),
    ).toEqual([
      {
        sessionId: SESSION_ID,
        configId: 'synthetic-model-selector',
        value: 'selected',
      },
      {
        sessionId: SESSION_ID,
        configId: 'synthetic-effort-selector',
        value: 'high',
      },
    ]);
    h.abort.abort();
  });

  it('leaves defaults in place and omits unadvertised remote transports', async () => {
    const h = start({ agentCapabilities: {} }, undefined, copilotAcpProfile, {
      mcp: [http, sse],
    });
    expect(await h.session.start()).toMatchObject({ ok: true });
    expect(
      h.agent.received.find(({ method }) => method === 'session/new')?.params,
    ).toMatchObject({ mcpServers: [] });
    expect(
      h.agent.received.some(
        ({ method }) => method === 'session/set_config_option',
      ),
    ).toBe(false);
    h.abort.abort();
  });

  it.each([
    {
      advertised: [],
      options: { model: 'selected' },
      message: /does not advertise the "model"/,
    },
    {
      advertised: configOptions,
      options: { model: 'missing' },
      message: /does not offer "missing"/,
    },
    {
      advertised: configOptions,
      options: { reasoningEffort: 'max' },
      message: /does not offer "max"/,
    },
  ])(
    'rejects unsupported explicit configuration $options without a write',
    async ({ advertised, options, message }) => {
      const h = start(
        { configOptions: advertised },
        undefined,
        copilotAcpProfile,
        options,
      );
      expect(await h.session.start()).toEqual({ ok: false });
      expect(h.events).toContainEqual(
        expect.objectContaining({
          type: 'error',
          error: {
            code: 'request-failed',
            message: expect.stringMatching(message),
          },
        }),
      );
      expect(
        h.agent.received.some(
          ({ method }) => method === 'session/set_config_option',
        ),
      ).toBe(false);
    },
  );

  it.each([antigravityAcpProfile, grokAcpProfile])(
    'preserves unadvertised binding options and MCP attachments for $displayName',
    async (vendorProfile) => {
      const h = start({ agentCapabilities: {} }, undefined, vendorProfile, {
        model: 'selected',
        mcp: [http],
      });
      expect(await h.session.start()).toMatchObject({ ok: true });
      expect(
        h.agent.received.find(({ method }) => method === 'session/new')?.params,
      ).toMatchObject({
        mcpServers: [expect.objectContaining({ url: http.url })],
      });
      expect(
        h.agent.received.find(
          ({ method }) => method === 'session/set_config_option',
        )?.params,
      ).toMatchObject({ configId: 'model', value: 'selected' });
      h.abort.abort();
    },
  );
});

describe('ACP prompt error observer', () => {
  it('forwards the original JSON-RPC code, message and structured data while preserving error events', async () => {
    const rpcError = {
      code: 429,
      message: 'Synthetic rate limit',
      data: { retryAfter: 9 },
    };
    const observe = jest.fn();
    const h = start(
      {},
      (agent) => {
        agent.handle('session/prompt', () => ({ error: rpcError }));
      },
      copilotAcpProfile,
      {},
      observe,
    );
    expect(await h.session.start()).toMatchObject({ ok: true });
    await expect(h.session.prompt('test')).resolves.toBe(1);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith(rpcError);
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: 'error',
        error: {
          code: 'request-failed',
          message: expect.stringContaining('Synthetic rate limit'),
        },
      }),
    );
    h.abort.abort();
  });

  it('logs why the observer failed and still reports the prompt error', async () => {
    const h = start(
      {},
      (agent) => {
        agent.handle('session/prompt', () => ({
          error: { code: 429, message: 'Synthetic rate limit' },
        }));
      },
      copilotAcpProfile,
      {},
      () => {
        throw new Error('ledger closed');
      },
    );
    await h.session.start();
    await expect(h.session.prompt('test')).resolves.toBe(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[AcpSessionHandle] prompt error observer failed',
      expect.objectContaining({ error: 'ledger closed' }),
    );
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
    const h = start(
      {},
      (agent) => {
        agent.handle('session/prompt', () => ({
          error: {
            code: -32001,
            message: 'Synthetic failure',
            data: { value: 'x'.repeat(9000) },
          },
        }));
      },
      copilotAcpProfile,
      {},
      observe,
    );
    await h.session.start();
    await expect(h.session.prompt('test')).resolves.toBe(1);
    expect(observe).toHaveBeenCalledWith({
      code: -32001,
      message: 'Synthetic failure',
    });
    h.abort.abort();
  });
});

describe('Antigravity chat background state, timers and transport death (B4b)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };

  it('tracks shell tiles separately from reply closure, keeps surviving shells on foreground text, and excludes MCP/subagents', async () => {
    let releasePrompt!: () => void;
    const h = start(
      {},
      (agent) => {
        agent.handle(
          'session/prompt',
          () =>
            new Promise((resolve) => {
              releasePrompt = () =>
                resolve({ result: { stopReason: 'end_turn' } });
            }),
        );
      },
      antigravityAcpProfile,
      { consumer: 'chat' },
    );
    await h.session.start();
    const prompt = h.session.prompt('run tools');
    await h.agent.next((m) => m.method === 'session/prompt');

    // Shell starts before usage_update -> tile visible, active=false
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call',
      toolCallId: 'shell-1',
      kind: 'execute',
      title: 'sleep 30',
      rawInput: { CommandLine: 'sleep 30', toolSummary: 'Sleep 30s' },
    });
    // MCP tool and subagent tool do not create shell tiles
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call',
      toolCallId: 'mcp-1',
      kind: 'execute',
      title: 'MCP Tool ptah_grep',
      rawInput: {
        ServerName: 'ptah_lane',
        ToolName: 'ptah_grep',
        Arguments: '{}',
      },
    });
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call',
      toolCallId: 'agent-1',
      kind: 'execute',
      title: 'Explore',
      rawInput: { subagent_type: 'Explore', prompt: 'scan' },
    });
    await flushMicrotasks();

    // usage_update closes reply while tools are open -> active=true with shell-1 only
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'usage_update',
      used: 100,
      size: 1000,
    });
    await flushMicrotasks();

    // Foreground text clears active flag while surviving shell tile stays visible
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'still working' },
    });
    await flushMicrotasks();

    // Shell closes -> tile removed
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'shell-1',
      status: 'completed',
    });
    await flushMicrotasks();

    // Close remaining tools
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'mcp-1',
      status: 'completed',
    });
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'agent-1',
      status: 'completed',
    });
    releasePrompt();
    await expect(prompt).resolves.toBe(0);

    const bgEvents = h.events.filter((e) => e.type === 'backgroundActivity');
    expect(
      bgEvents.map((e) => ({
        active: e.active,
        ids: e.tasks.map((t) => t.taskId),
      })),
    ).toEqual([
      { active: false, ids: ['shell-1'] },
      { active: true, ids: ['shell-1'] },
      { active: false, ids: ['shell-1'] },
      { active: false, ids: [] },
    ]);
    expect(bgEvents[0]?.tasks[0]).toEqual({
      taskId: 'shell-1',
      taskType: 'local_bash',
      description: 'Sleep 30s',
      command: 'sleep 30',
    });
    h.abort.abort();
  });

  it('shows a tool that starts after usage_update as foreground work, and clears open tiles on turn exit', async () => {
    let releasePrompt!: () => void;
    const h = start(
      {},
      (agent) => {
        agent.handle(
          'session/prompt',
          () =>
            new Promise((resolve) => {
              releasePrompt = () =>
                resolve({ result: { stopReason: 'end_turn' } });
            }),
        );
      },
      antigravityAcpProfile,
      { consumer: 'chat' },
    );
    await h.session.start();
    const prompt = h.session.prompt('tool-only turn');
    await h.agent.next((m) => m.method === 'session/prompt');

    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'usage_update',
      used: 50,
      size: 1000,
    });
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call',
      toolCallId: 'shell-2',
      kind: 'execute',
      title: 'npm test',
      rawInput: { command: 'npm test' },
    });
    await flushMicrotasks();

    releasePrompt();
    await expect(prompt).resolves.toBe(0);

    const bgEvents = h.events.filter((e) => e.type === 'backgroundActivity');
    expect(
      bgEvents.map((e) => ({
        active: e.active,
        ids: e.tasks.map((t) => t.taskId),
      })),
    ).toEqual([
      { active: false, ids: ['shell-2'] },
      { active: false, ids: [] },
    ]);
    h.abort.abort();
  });

  it('emits advisory 30s reply-unsettled and 15m inactive notices, pauses for tools/approvals, never kills alive turns, and ignores non-chat or other providers', async () => {
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    jest.setSystemTime(1_000_000);

    let releasePrompt!: () => void;
    let releaseApproval!: (decision: 'accept') => void;
    const h = start(
      {},
      (agent) => {
        agent.handle(
          'session/prompt',
          () =>
            new Promise((resolve) => {
              releasePrompt = () =>
                resolve({ result: { stopReason: 'end_turn' } });
            }),
        );
      },
      antigravityAcpProfile,
      { consumer: 'chat' },
      undefined,
      {
        approvals: {
          request: () =>
            new Promise((resolve) => {
              releaseApproval = resolve;
            }),
        },
      },
    );
    await h.session.start();
    const prompt = h.session.prompt('long turn');
    await h.agent.next((m) => m.method === 'session/prompt');

    // 1. Inactivity armed at submission: 15 min silence warns without killing
    await jest.advanceTimersByTimeAsync(900_000);
    expect(h.events.filter((e) => e.type === 'turnStalled')).toEqual([
      expect.objectContaining({
        type: 'turnStalled',
        active: true,
        reason: 'inactive',
        silentMs: 900_000,
      }),
    ]);
    expect(h.transport.killCount).toBe(0);

    // 2. Real ACP activity clears notice
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'working' },
    });
    await flushMicrotasks();
    expect(
      h.events.filter((e) => e.type === 'turnStalled').at(-1),
    ).toMatchObject({
      type: 'turnStalled',
      active: false,
    });

    // 3. usage_update closes reply -> 30s triggers reply-unsettled
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'usage_update',
      used: 100,
      size: 1000,
    });
    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(
      h.events.filter((e) => e.type === 'turnStalled').at(-1),
    ).toMatchObject({
      type: 'turnStalled',
      active: true,
      reason: 'reply-unsettled',
      silentMs: 30_000,
    });

    // 4. Open approval pauses timers, then closing approval rearms
    const permPromise = h.agent.request('session/request_permission', {
      sessionId: SESSION_ID,
      toolCall: { toolCallId: 'p-1', title: 'Approve?' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    });
    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(60_000);
    // Notice was cleared on requestPermission and did not re-fire while approval pending
    expect(
      h.events.filter((e) => e.type === 'turnStalled').at(-1),
    ).toMatchObject({
      type: 'turnStalled',
      active: false,
    });
    releaseApproval('accept');
    await permPromise;
    await flushMicrotasks();

    // After approval closes, replyClosedByUsage is still true -> 30s fires reply-unsettled again
    await jest.advanceTimersByTimeAsync(30_000);
    expect(
      h.events.filter((e) => e.type === 'turnStalled').at(-1),
    ).toMatchObject({
      type: 'turnStalled',
      active: true,
      reason: 'reply-unsettled',
    });

    // 5. Open tool pauses timers
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call',
      toolCallId: 'sub-1',
      kind: 'other',
      title: 'Subagent',
      rawInput: { subagent_type: 'Explore', prompt: 'scan' },
    });
    await flushMicrotasks();
    const stallsBeforePause = h.events.filter(
      (e) => e.type === 'turnStalled',
    ).length;
    await jest.advanceTimersByTimeAsync(1_000_000);
    expect(h.events.filter((e) => e.type === 'turnStalled')).toHaveLength(
      stallsBeforePause,
    );

    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'sub-1',
      status: 'completed',
    });
    releasePrompt();
    await expect(prompt).resolves.toBe(0);
    expect(h.transport.killCount).toBe(0);
    h.abort.abort();
  });

  it('never emits backgroundActivity or turnStalled for Antigravity lanes or other providers', async () => {
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    for (const [vendorProfile, sessionOpts] of [
      [antigravityAcpProfile, { consumer: 'lane' as const }],
      [grokAcpProfile, { consumer: 'chat' as const }],
    ] as const) {
      let releasePrompt!: () => void;
      const h = start(
        {},
        (agent) => {
          agent.handle(
            'session/prompt',
            () =>
              new Promise((resolve) => {
                releasePrompt = () =>
                  resolve({ result: { stopReason: 'end_turn' } });
              }),
          );
        },
        vendorProfile,
        sessionOpts,
      );
      await h.session.start();
      const prompt = h.session.prompt('lane or grok');
      await h.agent.next((m) => m.method === 'session/prompt');
      await h.agent.sessionUpdate(SESSION_ID, {
        sessionUpdate: 'tool_call',
        toolCallId: 'sh-1',
        kind: 'execute',
        title: 'sleep 5',
        rawInput: { command: 'sleep 5' },
      });
      await h.agent.sessionUpdate(SESSION_ID, {
        sessionUpdate: 'usage_update',
        used: 10,
        size: 100,
      });
      await jest.advanceTimersByTimeAsync(900_000);
      releasePrompt();
      await expect(prompt).resolves.toBe(0);
      expect(
        h.events.some(
          (e) => e.type === 'backgroundActivity' || e.type === 'turnStalled',
        ),
      ).toBe(false);
      h.abort.abort();
    }
  });

  it('does not call a turn unsettled before its first output or while the agent reads a tool result', async () => {
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    let releasePrompt!: () => void;
    const h = start(
      {},
      (agent) => {
        agent.handle(
          'session/prompt',
          () =>
            new Promise((resolve) => {
              releasePrompt = () =>
                resolve({ result: { stopReason: 'end_turn' } });
            }),
        );
      },
      antigravityAcpProfile,
      { consumer: 'chat' },
    );
    await h.session.start();
    const prompt = h.session.prompt('slow model');
    await h.agent.next((m) => m.method === 'session/prompt');
    const usage = (used: number) =>
      h.agent.sessionUpdate(SESSION_ID, {
        sessionUpdate: 'usage_update',
        used,
        size: 1000,
      });
    const quiet = async () => {
      await flushMicrotasks();
      await jest.advanceTimersByTimeAsync(60_000);
      expect(h.events.some((e) => e.type === 'turnStalled')).toBe(false);
    };

    await usage(0);
    await quiet();

    await usage(50);
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call',
      toolCallId: 'sh-1',
      kind: 'execute',
      title: 'npm test',
      rawInput: { command: 'npm test' },
    });
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'sh-1',
      status: 'completed',
    });
    await quiet();

    // The usage of the step arrives while the tool is open.
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call',
      toolCallId: 'sh-2',
      kind: 'execute',
      title: 'npm run lint',
      rawInput: { command: 'npm run lint' },
    });
    await usage(80);
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'sh-2',
      status: 'completed',
    });
    await quiet();

    releasePrompt();
    await expect(prompt).resolves.toBe(0);
    h.abort.abort();
  });

  it('fails the turn when the agent process ends during a prompt', async () => {
    const h = start(
      {},
      (agent) => {
        agent.handle('session/prompt', () => ({ hold: true }));
      },
      antigravityAcpProfile,
      { consumer: 'chat' },
    );
    await h.session.start();
    const prompt = h.session.prompt('die mid-turn');
    await h.agent.next((m) => m.method === 'session/prompt');
    await h.transport.exit(137);
    await expect(prompt).resolves.toBe(1);
    expect(h.events.at(-1)).toMatchObject({
      type: 'terminal',
      status: 'failed',
      disposition: 'broken',
    });
    h.abort.abort();
  });
});

it('B4a rolls back a synchronous dispatch throw, commits once, preserves shells and handles legacy abort', async () => {
  const originalConnect = loader.connectAcp;
  let connection: loader.AcpConnectionApi | undefined;
  const connect = jest
    .spyOn(loader, 'connectAcp')
    .mockImplementation(async (...args) => {
      connection = await originalConnect(...args);
      return connection;
    });
  const h = start(
    {},
    (agent) => {
      agent.handle('initialize', () => ({
        result: {
          protocolVersion: 1,
          agentCapabilities: {},
          agentInfo: { name: 'agy', version: '1.6.4' },
        },
      }));
      agent.handle('session/prompt', () => ({ hold: true }));
    },
    antigravityAcpProfile,
    { consumer: 'chat' },
  );
  try {
    await h.session.start();
    const pending = h.session.prompt('opener');
    await h.agent.next((message) => message.method === 'session/prompt');
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'before' },
    });
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'tool_call',
      toolCallId: 'shell',
      kind: 'execute',
      title: 'work',
      rawInput: { command: 'sleep 30' },
    });
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'usage_update',
      used: 10,
      size: 1000,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const turn = h.session.getTurnId()!;
    const dispatch = jest.spyOn(connection!, 'prompt');
    dispatch.mockImplementationOnce(() => {
      throw new Error('synthetic synchronous dispatch failure');
    });
    const boundary = {
      type: 'steerInjected' as const,
      clientMessageId: 's1',
      text: 'next',
    };
    expect(() =>
      h.session.steer([{ type: 'text', text: 'next' }], turn, boundary),
    ).toThrow('synthetic synchronous');
    expect(
      h.events.filter((event) => event.type === 'steerInjected'),
    ).toHaveLength(0);
    h.session.steer([{ type: 'text', text: 'next' }], turn, boundary);
    expect(
      h.events.filter((event) => event.type === 'steerInjected'),
    ).toHaveLength(1);
    expect(
      h.events.filter((event) => event.type === 'backgroundActivity').at(-1),
    ).toMatchObject({
      active: false,
      tasks: [expect.objectContaining({ taskId: 'shell' })],
    });
    await h.agent.next(
      (message) =>
        message.method === 'session/prompt' &&
        JSON.stringify(message.params).includes('next'),
    );
    h.abort.abort();
    await expect(pending).resolves.toBe(1);
    expect(h.events.filter((event) => event.type === 'terminal')).toHaveLength(
      1,
    );
    await h.transport.exited;
    expect(h.transport.killCount).toBe(1);
  } finally {
    connect.mockRestore();
    h.abort.abort();
  }
});

it.each(['reject', 'hang'] as const)(
  'B4a retires a failed or stalled cancel write (%s) once',
  async (failure) => {
    const originalConnect = loader.connectAcp;
    let cancel: jest.SpyInstance | undefined;
    const connect = jest
      .spyOn(loader, 'connectAcp')
      .mockImplementation(async (...args) => {
        const connection = await originalConnect(...args);
        cancel = jest
          .spyOn(connection, 'cancel')
          .mockImplementation(() =>
            failure === 'reject'
              ? Promise.reject(new Error('synthetic cancel failure'))
              : new Promise<void>(() => undefined),
          );
        return connection;
      });
    const h = start(
      {},
      (agent) => {
        agent.handle('initialize', () => ({
          result: {
            protocolVersion: 1,
            agentCapabilities: {},
            agentInfo: { name: 'agy', version: '1.6.4' },
          },
        }));
        agent.handle('session/prompt', () => ({ hold: true }));
      },
      antigravityAcpProfile,
      { consumer: 'chat' },
    );
    try {
      await h.session.start();
      const pending = h.session.prompt('opener');
      await h.agent.next((message) => message.method === 'session/prompt');
      await Promise.all([h.session.interrupt(), h.session.interrupt()]);
      await pending;
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(h.transport.killCount).toBe(1);
      expect(
        h.events.filter((event) => event.type === 'terminal'),
      ).toHaveLength(1);
    } finally {
      connect.mockRestore();
      h.abort.abort();
    }
  },
);

it('B4a committed steer clears stale B4b closure and rearms inactivity', async () => {
  jest.useFakeTimers({
    doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
  });
  const h = start(
    {},
    (agent) => {
      agent.handle('initialize', () => ({
        result: {
          protocolVersion: 1,
          agentCapabilities: {},
          agentInfo: { name: 'agy', version: '1.6.4' },
        },
      }));
      agent.handle('session/prompt', () => ({ hold: true }));
    },
    antigravityAcpProfile,
    { consumer: 'chat' },
  );
  try {
    await h.session.start();
    const pending = h.session.prompt('opener');
    await h.agent.next((message) => message.method === 'session/prompt');
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'ready' },
    });
    await h.agent.sessionUpdate(SESSION_ID, {
      sessionUpdate: 'usage_update',
      used: 10,
      size: 100,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(
      h.events.filter((event) => event.type === 'turnStalled').at(-1),
    ).toMatchObject({ active: true, reason: 'reply-unsettled' });
    h.session.steer([{ type: 'text', text: 'next' }], h.session.getTurnId()!, {
      type: 'steerInjected',
      clientMessageId: 's1',
      text: 'next',
    });
    expect(
      h.events.filter((event) => event.type === 'turnStalled').at(-1),
    ).toMatchObject({ active: false });
    await jest.advanceTimersByTimeAsync(30_000);
    expect(
      h.events.filter((event) => event.type === 'turnStalled').at(-1),
    ).toMatchObject({ active: false });
    await jest.advanceTimersByTimeAsync(870_000);
    expect(
      h.events.filter((event) => event.type === 'turnStalled').at(-1),
    ).toMatchObject({ active: true, reason: 'inactive' });
    await h.session.interrupt();
    await pending;
    await h.transport.exit(0);
  } finally {
    h.abort.abort();
    jest.useRealTimers();
  }
});

describe('B4a process exit during a steered turn', () => {
  /** The exit report and the end of stdout are separate, as for a real child. */
  function exitHarness(sessionOptions: Partial<AcpSessionOptions> = {}) {
    const replies: Array<
      (
        reply:
          { result: unknown } | { error: { code: number; message: string } },
      ) => void
    > = [];
    let reportExit: (exit: AcpProcessExit) => void = () => undefined;
    const exited = new Promise<AcpProcessExit>((resolve) => {
      reportExit = resolve;
    });
    let agent: FakeAcpAgent | undefined;
    const h = start(
      {},
      (fake) => {
        agent = fake;
        fake.handle('initialize', () => ({
          result: {
            protocolVersion: 1,
            agentCapabilities: {},
            agentInfo: { name: 'agy', version: '1.6.4' },
            authMethods: [{ id: 'gemini-api-key', name: 'key' }],
          },
        }));
        fake.handle('authenticate', () => ({ result: {} }));
        fake.handle(
          'session/prompt',
          () => new Promise((resolve) => replies.push(resolve)),
        );
      },
      antigravityAcpProfile,
      { consumer: 'chat', ...sessionOptions },
      undefined,
      {
        transportFactory: () => {
          if (!agent) throw new Error('the fake agent is not ready');
          return { ...createFakeAcpTransport(agent), exited };
        },
      },
    );
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 3; i++)
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const steered = async (): Promise<number> => {
      await h.session.start();
      const pending = h.session.prompt('opener');
      await h.agent.next((message) => message.method === 'session/prompt');
      await h.agent.sessionUpdate(SESSION_ID, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'working' },
      });
      await settle();
      h.session.steer(
        [{ type: 'text', text: 'next' }],
        h.session.getTurnId() ?? '',
        { type: 'steerInjected', clientMessageId: 's1', text: 'next' },
      );
      await settle();
      expect(replies).toHaveLength(2);
      return pending;
    };
    const errors = () =>
      h.events.flatMap((event) =>
        event.type === 'error' ? [event.error] : [],
      );
    return { h, replies, reportExit, settle, steered, errors };
  }

  it('delivers a reply that is still in the pipe when the exit is reported', async () => {
    const t = exitHarness();
    const turn = t.steered();
    while (t.replies.length < 2) await t.settle();
    t.reportExit({ code: 0, signal: null });
    await t.settle();
    t.replies[1]({
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
      },
    });
    t.replies[0]({ result: { stopReason: 'end_turn' } });
    await t.settle();
    await t.h.agent.close();
    await expect(turn).resolves.toBe(0);
    expect(t.errors()).toEqual([]);
    expect(t.h.events.at(-1)).toMatchObject({
      type: 'terminal',
      status: 'completed',
      disposition: 'broken',
      usage: { inputTokens: 5, outputTokens: 2 },
    });
  });

  it('keeps a completed reply when Stop arrives in the wait for stdout', async () => {
    const t = exitHarness();
    const turn = t.steered();
    while (t.replies.length < 2) await t.settle();
    t.reportExit({ code: 0, signal: null });
    await t.settle();
    const stopped = t.h.session.interrupt();
    t.replies[1]({
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
      },
    });
    t.replies[0]({ result: { stopReason: 'end_turn' } });
    await t.settle();
    await t.h.agent.close();
    await expect(turn).resolves.toBe(0);
    await stopped;
    expect(t.errors()).toEqual([]);
    expect(t.h.events.at(-1)).toMatchObject({
      type: 'terminal',
      status: 'completed',
      usage: { inputTokens: 5, outputTokens: 2 },
    });
  });

  it('bounds the wait for stdout and names the exit code', async () => {
    const t = exitHarness();
    const turn = t.steered();
    while (t.replies.length < 2) await t.settle();
    t.reportExit({ code: 137, signal: null });
    await turn;
    expect(t.errors()).toEqual([
      {
        code: 'process-exited',
        message: expect.stringContaining('exited (code 137) during the turn'),
      },
    ]);
  }, 3000);

  it('reports a key rejection on the older prompt as auth-required', async () => {
    const t = exitHarness({
      credentialKind: 'api-key',
      apiKeyEnv: { GEMINI_API_KEY: 'TEST_ONLY' },
    });
    const turn = t.steered();
    while (t.replies.length < 2) await t.settle();
    t.replies[0]({ error: { code: -32000, message: 'rejected' } });
    await turn;
    expect(t.errors()).toEqual([
      {
        code: 'auth-required',
        message: expect.stringContaining('API key rejected'),
      },
    ]);
  });
});
