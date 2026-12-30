/**
 * createAcpSession — the P2 hardening against the fake ACP agent, scripted
 * with recorded agent replies where a fixture exists:
 * - Antigravity (`antigravity-p2-handshake.ndjson`, agy 1.5.13): a v1 reply,
 *   advertised modes, `authenticate` on auth-required, including the
 *   `session/resume` / `session/load` restore paths (issue #1726, 1.5.26's
 *   cold-start auth-required);
 * - Grok: interrupt keeps the process (`grok-p2-cancel-mid-shell`),
 *   `session/load` replay capture (`grok-p2-session-load-replay`), approvals
 *   (`grok-p2-permission-allow-once`);
 * - require-resume, the generation guard and respawn, the prompt watchdog,
 *   extension request hooks and the spawn env.
 */
import type {
  ProviderApprovalSink,
  ProviderSessionEvent,
} from '@ptah-extension/provider-session-contracts';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  readAcpFixture,
  recordedResult,
  recordedUpdatesDuring,
} from './__fixtures__/acp-fixture-reader';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
  type FakeAcpAgent,
  type FakeAcpAgentOptions,
  type FakeAcpTransport,
} from './__fixtures__/fake-acp-agent';
import type { AcpProcessExit, AcpSpawnOptions } from './acp-process-transport';
import {
  ACP_AUTH_REQUIRED_CODE,
  createAcpSession,
  type AcpSession,
  type AcpSessionConfig,
} from './acp-session-runtime';
import type { AcpSessionOptions, AcpVendorProfile } from './acp-vendor-profile';
import { antigravityGrantsWithoutAutoApprove } from './profiles/antigravity-acp-profile';

const AGY = readAcpFixture('antigravity-p2-handshake.ndjson');
const CANCEL = readAcpFixture('grok-p2-cancel-mid-shell.ndjson');
const LOAD = readAcpFixture('grok-p2-session-load-replay.ndjson');
const ALLOW = readAcpFixture('grok-p2-permission-allow-once.ndjson');

function permissionRequests(): Record<string, unknown>[] {
  return ALLOW.flatMap((envelope) =>
    envelope.dir === 'in' &&
    envelope.msg?.['method'] === 'session/request_permission'
      ? [envelope.msg['params'] as Record<string, unknown>]
      : [],
  );
}

const baseProfile: AcpVendorProfile = {
  vendor: 'grok',
  displayName: 'Test Agent',
  signInHint: 'run `test login`',
  buildSpawn: () => ({ args: ['acp'] }),
  buildMcpServers: () => [],
};

interface Harness {
  readonly session: AcpSession;
  readonly agents: FakeAcpAgent[];
  readonly transports: FakeAcpTransport[];
  readonly spawns: AcpSpawnOptions[];
  readonly events: ProviderSessionEvent[];
  readonly abort: AbortController;
  readonly types: () => string[];
  readonly errors: () => Array<{ code: string; message: string }>;
}

const live: FakeAcpAgent[] = [];

function start(
  setup: {
    profile?: Partial<AcpVendorProfile>;
    options?: Partial<AcpSessionOptions>;
    config?: Partial<AcpSessionConfig>;
    agent?: (generation: number) => FakeAcpAgentOptions;
    script?: (agent: FakeAcpAgent, generation: number) => void;
    /** Build the transport around an agent (default: the fake transport). */
    transport?: (agent: FakeAcpAgent) => FakeAcpTransport;
  } = {},
): Harness {
  const agents: FakeAcpAgent[] = [];
  const transports: FakeAcpTransport[] = [];
  const spawns: AcpSpawnOptions[] = [];
  const events: ProviderSessionEvent[] = [];
  const abort = new AbortController();
  const session = createAcpSession({
    profile: { ...baseProfile, ...setup.profile },
    options: {
      workingDirectory: process.cwd(),
      agentId: 'agent-1',
      mcp: [],
      ...setup.options,
    },
    command: 'test-agent',
    baseEnv: { PATH: '/bin', HOME: '/home/u' },
    transportFactory: (spawnOptions) => {
      const generation = spawns.push(spawnOptions);
      const agent = createFakeAcpAgent({
        sessionId: 'sess-1',
        ...setup.agent?.(generation),
      });
      live.push(agent);
      agents.push(agent);
      setup.script?.(agent, generation);
      const transport = (setup.transport ?? createFakeAcpTransport)(agent);
      transports.push(transport);
      return transport;
    },
    logger: createMockLogger(),
    signal: abort.signal,
    onEvent: (event) => events.push(event),
    ...setup.config,
  });
  return {
    session,
    agents,
    transports,
    spawns,
    events,
    abort,
    types: () => events.map((event) => event.type),
    errors: () =>
      events.flatMap((event) =>
        event.type === 'error' ? [{ ...event.error }] : [],
      ),
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const sent = (agent: FakeAcpAgent, method: string) =>
  agent.received.filter((message) => message.method === method);

afterEach(async () => {
  jest.useRealTimers();
  await Promise.all(live.splice(0).map((agent) => agent.close()));
});

describe('Antigravity handshake (agy 1.5.13 fixture)', () => {
  const agyAgent = (): FakeAcpAgentOptions => {
    const init = recordedResult(AGY, 'initialize');
    return {
      protocolVersion: init['protocolVersion'] as number,
      agentCapabilities: init['agentCapabilities'] as Record<string, unknown>,
    };
  };
  const agyScript = (agent: FakeAcpAgent): void => {
    agent.handle('initialize', () => ({
      result: recordedResult(AGY, 'initialize'),
    }));
    agent.handle('session/new', () => ({
      result: recordedResult(AGY, 'session/new'),
    }));
    // PF-4 recorded no set_mode; ACP answers it with an empty result.
    agent.handle('session/set_mode', () => ({ result: {} }));
  };

  it('accepts the recorded protocol-1 reply to the v1 request and resolves the recorded session id', async () => {
    const h = start({ agent: agyAgent, script: agyScript });
    await expect(h.session.start()).resolves.toEqual({
      ok: true,
      restoredContext: false,
    });
    expect(h.session.getSessionId()).toBe(
      '25488c9c-f58f-4ca9-a4fe-ff84d418aade',
    );
    expect(h.errors()).toEqual([]);
    h.abort.abort();
  });

  it('sets an advertised mode through session/set_mode and skips one the agent lacks', async () => {
    const planned = start({
      agent: agyAgent,
      script: agyScript,
      profile: { modeFor: () => 'plan' },
    });
    await planned.session.start();
    expect(
      sent(planned.agents[0], 'session/set_mode').map((m) => m.params),
    ).toEqual([
      { sessionId: '25488c9c-f58f-4ca9-a4fe-ff84d418aade', modeId: 'plan' },
    ]);
    expect(
      planned.events.find((event) => event.type === 'modeChanged'),
    ).toMatchObject({
      mode: 'plan',
    });
    planned.abort.abort();

    const unknown = start({
      agent: agyAgent,
      script: agyScript,
      profile: { modeFor: () => 'yolo' },
    });
    await expect(unknown.session.start()).resolves.toMatchObject({ ok: true });
    expect(sent(unknown.agents[0], 'session/set_mode')).toHaveLength(0);
    expect(unknown.events.filter((event) => event.type === 'info')).toEqual([
      expect.objectContaining({
        message:
          'Test Agent does not offer the "yolo" mode, so it was not applied',
      }),
    ]);
    unknown.abort.abort();
  });

  it('authenticates once with the profile method when session/new answers auth-required', async () => {
    let creates = 0;
    const h = start({
      agent: agyAgent,
      profile: { authMethod: 'oauth-personal' },
      script: (agent) => {
        agyScript(agent);
        agent.handle('session/new', () =>
          ++creates === 1
            ? {
                error: {
                  code: ACP_AUTH_REQUIRED_CODE,
                  message: 'Authentication required',
                },
              }
            : { result: recordedResult(AGY, 'session/new') },
        );
        agent.handle('authenticate', () => ({ result: {} }));
      },
    });
    await expect(h.session.start()).resolves.toMatchObject({ ok: true });
    expect(sent(h.agents[0], 'authenticate').map((m) => m.params)).toEqual([
      { methodId: 'oauth-personal' },
    ]);
    expect(sent(h.agents[0], 'session/new')).toHaveLength(2);
    h.abort.abort();
  });

  it('fails with auth-required and the sign-in hint when no method applies', async () => {
    const h = start({
      agent: agyAgent,
      script: (agent) => {
        agyScript(agent);
        agent.handle('session/new', () => ({
          error: {
            code: ACP_AUTH_REQUIRED_CODE,
            message: 'Authentication required',
          },
        }));
      },
    });
    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(sent(h.agents[0], 'authenticate')).toHaveLength(0);
    expect(h.errors()).toEqual([
      {
        code: 'auth-required',
        message: 'Test Agent is not signed in: run `test login`',
      },
    ]);
  });

  describe('a per-session authMethod (stored API key)', () => {
    const keyMethod = (options: {
      apiKeyEnv?: Readonly<Record<string, string>>;
    }) =>
      options.apiKeyEnv?.['GEMINI_API_KEY'] ? 'gemini-api-key' : undefined;
    const authOnce = (agent: Parameters<typeof agyScript>[0]): void => {
      let creates = 0;
      agyScript(agent);
      agent.handle('session/new', () =>
        ++creates === 1
          ? {
              error: {
                code: ACP_AUTH_REQUIRED_CODE,
                message: 'Authentication required',
              },
            }
          : { result: recordedResult(AGY, 'session/new') },
      );
      agent.handle('authenticate', () => ({ result: {} }));
    };

    it('authenticates with the method the options resolve to', async () => {
      const h = start({
        agent: agyAgent,
        profile: { authMethod: keyMethod },
        options: { apiKeyEnv: { GEMINI_API_KEY: 'AIza-test' } },
        script: authOnce,
      });
      await expect(h.session.start()).resolves.toMatchObject({ ok: true });
      expect(sent(h.agents[0], 'authenticate').map((m) => m.params)).toEqual([
        { methodId: 'gemini-api-key' },
      ]);
      h.abort.abort();
    });

    it('keeps the sign-in failure without a key (no authenticate)', async () => {
      const h = start({
        agent: agyAgent,
        profile: { authMethod: keyMethod },
        script: authOnce,
      });
      await expect(h.session.start()).resolves.toEqual({ ok: false });
      expect(sent(h.agents[0], 'authenticate')).toHaveLength(0);
      expect(h.errors()).toEqual([
        {
          code: 'auth-required',
          message: 'Test Agent is not signed in: run `test login`',
        },
      ]);
    });
  });

  describe('a cold restore (session/resume, session/load) hitting auth-required', () => {
    it('authenticates once and restores the session via session/resume when attach must succeed', async () => {
      let resumes = 0;
      const h = start({
        agent: agyAgent,
        options: { resumeSessionId: 'old', attachFailure: 'error' },
        profile: { authMethod: 'oauth-personal' },
        script: (agent) => {
          agyScript(agent);
          agent.handle('session/resume', () =>
            ++resumes === 1
              ? {
                  error: {
                    code: ACP_AUTH_REQUIRED_CODE,
                    message: 'Authentication required',
                  },
                }
              : { result: {} },
          );
          agent.handle('authenticate', () => ({ result: {} }));
        },
      });
      await expect(h.session.start()).resolves.toEqual({
        ok: true,
        restoredContext: true,
      });
      expect(sent(h.agents[0], 'authenticate').map((m) => m.params)).toEqual([
        { methodId: 'oauth-personal' },
      ]);
      expect(sent(h.agents[0], 'session/resume')).toHaveLength(2);
      h.abort.abort();
    });

    it('authenticates once and restores the session via session/load when attach must succeed', async () => {
      let loads = 0;
      const h = start({
        agent: agyAgent,
        options: {
          resumeSessionId: 'old',
          attachFailure: 'error',
          attachMethod: 'load',
        },
        profile: { authMethod: 'oauth-personal' },
        script: (agent) => {
          agyScript(agent);
          agent.handle('session/load', () =>
            ++loads === 1
              ? {
                  error: {
                    code: ACP_AUTH_REQUIRED_CODE,
                    message: 'Authentication required',
                  },
                }
              : { result: {} },
          );
          agent.handle('authenticate', () => ({ result: {} }));
        },
      });
      await expect(h.session.start()).resolves.toEqual({
        ok: true,
        restoredContext: true,
      });
      expect(sent(h.agents[0], 'authenticate').map((m) => m.params)).toEqual([
        { methodId: 'oauth-personal' },
      ]);
      expect(sent(h.agents[0], 'session/load')).toHaveLength(2);
      h.abort.abort();
    });

    it('keeps the sign-in hint when the retried resume still answers auth-required', async () => {
      const h = start({
        agent: agyAgent,
        options: { resumeSessionId: 'old', attachFailure: 'error' },
        profile: { authMethod: 'oauth-personal' },
        script: (agent) => {
          agyScript(agent);
          agent.handle('session/resume', () => ({
            error: {
              code: ACP_AUTH_REQUIRED_CODE,
              message: 'Authentication required',
            },
          }));
          agent.handle('authenticate', () => ({ result: {} }));
        },
      });
      await expect(h.session.start()).resolves.toEqual({ ok: false });
      expect(sent(h.agents[0], 'session/resume')).toHaveLength(2);
      expect(h.errors()).toEqual([
        {
          code: 'resume-failed',
          message:
            'could not resume old: Test Agent is not signed in: run `test login`',
        },
      ]);
    });

    it('authenticates once total when the resume fallback and its new session both hit auth-required', async () => {
      let creates = 0;
      const h = start({
        agent: agyAgent,
        options: { resumeSessionId: 'old' },
        profile: { authMethod: 'oauth-personal' },
        script: (agent) => {
          agyScript(agent);
          agent.handle('session/resume', () => ({
            error: {
              code: ACP_AUTH_REQUIRED_CODE,
              message: 'Authentication required',
            },
          }));
          agent.handle('session/new', () =>
            ++creates === 1
              ? {
                  error: {
                    code: ACP_AUTH_REQUIRED_CODE,
                    message: 'Authentication required',
                  },
                }
              : { result: recordedResult(AGY, 'session/new') },
          );
          agent.handle('authenticate', () => ({ result: {} }));
        },
      });
      await expect(h.session.start()).resolves.toEqual({
        ok: true,
        restoredContext: false,
      });
      expect(sent(h.agents[0], 'authenticate')).toHaveLength(1);
      expect(sent(h.agents[0], 'session/resume')).toHaveLength(2);
      expect(sent(h.agents[0], 'session/new')).toHaveLength(2);
      h.abort.abort();
    });
  });
});

describe('re-attach', () => {
  it('fails setup with resume-failed when the attach must succeed (require-resume)', async () => {
    const h = start({
      options: { resumeSessionId: 'old', attachFailure: 'error' },
      script: (agent) =>
        agent.handle('session/resume', () => ({
          error: { code: -32002, message: 'Resource not found' },
        })),
    });
    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(h.errors()).toEqual([
      {
        code: 'resume-failed',
        message: 'could not resume old: Resource not found',
      },
    ]);
    expect(sent(h.agents[0], 'session/new')).toHaveLength(0);
    expect(h.transports[0].killCount).toBe(1);
  });

  it('uses session/load when only load is advertised, whatever the preference', async () => {
    const h = start({
      options: { resumeSessionId: 'old' },
      agent: () => ({ agentCapabilities: { loadSession: true } }),
    });
    await expect(h.session.start()).resolves.toEqual({
      ok: true,
      restoredContext: true,
    });
    expect(sent(h.agents[0], 'session/load')).toHaveLength(1);
    expect(sent(h.agents[0], 'session/resume')).toHaveLength(0);
    h.abort.abort();
  });

  it('captures the recorded session/load history as replayed user and agent turns', async () => {
    const h = start({
      options: { resumeSessionId: 'old', attachMethod: 'load' },
      script: (agent) =>
        agent.handle('session/load', async (params, fake) => {
          for (const { update, meta } of recordedUpdatesDuring(
            LOAD,
            'session/load',
          )) {
            await fake.sessionUpdate(String(params['sessionId']), update, meta);
          }
          return { result: recordedResult(LOAD, 'session/load') };
        }),
    });
    await expect(h.session.start()).resolves.toEqual({
      ok: true,
      restoredContext: true,
    });

    // Nothing of the history reaches the live stream.
    expect(h.events.filter((event) => event.replayed)).toEqual([]);
    const replay = h.session.getReplay();
    expect(
      replay.every(
        (event) => event.replayed === true && event.sessionId === 'old',
      ),
    ).toBe(true);
    const user = replay.filter((event) => event.type === 'userText');
    expect(user).toEqual([
      expect.objectContaining({
        text: 'Remember the token ZEBRA-4471. Reply OK only.',
        turnId: 'old:replay:1',
      }),
    ]);
    const reply = replay
      .flatMap((event) => (event.type === 'textDelta' ? [event.delta] : []))
      .join('');
    expect(reply).toBe('OK');
    expect(replay.some((event) => event.type === 'reasoning')).toBe(true);
    h.abort.abort();
  });

  it('falls back to a new session on auth-required when no method applies (lane default)', async () => {
    const h = start({
      options: { resumeSessionId: 'old' },
      script: (agent) =>
        agent.handle('session/resume', () => ({
          error: {
            code: ACP_AUTH_REQUIRED_CODE,
            message: 'Authentication required',
          },
        })),
    });
    await expect(h.session.start()).resolves.toEqual({
      ok: true,
      restoredContext: false,
    });
    expect(sent(h.agents[0], 'authenticate')).toHaveLength(0);
    expect(sent(h.agents[0], 'session/new')).toHaveLength(1);
    h.abort.abort();
  });
});

describe('interrupt (grok-p2-cancel-mid-shell)', () => {
  const cancelScript = (agent: FakeAcpAgent): void => {
    agent.handle('session/new', () => ({
      result: recordedResult(CANCEL, 'session/new'),
    }));
    let prompts = 0;
    agent.handle('session/prompt', async (params, fake) => {
      if (++prompts > 1) return { result: { stopReason: 'end_turn' } };
      for (const { update, meta } of recordedUpdatesDuring(
        CANCEL,
        'session/prompt',
      )) {
        const kind = (update as Record<string, unknown>)['sessionUpdate'];
        if (kind === 'agent_message_chunk' || kind === 'tool_call') {
          await fake.sessionUpdate(String(params['sessionId']), update, meta);
        }
      }
      return { hold: true };
    });
  };
  const sessionId = String(recordedResult(CANCEL, 'session/new')['sessionId']);

  it('cancels the turn, keeps the process and takes the next prompt on it', async () => {
    const h = start({
      profile: { cancelBehavior: 'await-reply' },
      script: cancelScript,
    });
    await h.session.start();
    expect(h.session.supportsInterrupt()).toBe(true);
    const turn = h.session.prompt('run the slow command');
    await h.agents[0].next((m) => m.method === 'session/prompt');
    await settle();

    await expect(h.session.interrupt()).resolves.toBe(true);
    await expect(turn).resolves.toBe(1);
    expect(sent(h.agents[0], 'session/cancel').map((m) => m.params)).toEqual([
      { sessionId },
    ]);
    expect(h.transports[0].killCount).toBe(0);
    expect(h.session.isClosed()).toBe(false);
    expect(h.events.filter((event) => event.type === 'terminal')).toEqual([
      expect.objectContaining({
        status: 'interrupted',
        disposition: 'reusable',
      }),
    ]);
    expect(h.errors()).toEqual([]);

    await expect(h.session.prompt('next')).resolves.toBe(0);
    expect(h.session.getPid()).toBe(4242);
    h.abort.abort();
  });

  it('sends the profile cancel _meta', async () => {
    const h = start({
      profile: {
        cancelBehavior: 'await-reply',
        cancelMeta: () => ({ reason: 'user' }),
      },
      script: cancelScript,
    });
    await h.session.start();
    const turn = h.session.prompt('x');
    await h.agents[0].next((m) => m.method === 'session/prompt');
    await settle();
    await h.session.interrupt();
    await turn;
    expect(sent(h.agents[0], 'session/cancel')[0].params).toEqual({
      sessionId,
      _meta: { reason: 'user' },
    });
    h.abort.abort();
  });

  it('offers no interrupt and stops the agent for the default kill behaviour', async () => {
    const h = start({ script: cancelScript });
    await h.session.start();
    expect(h.session.supportsInterrupt()).toBe(false);
    const turn = h.session.prompt('x');
    await h.agents[0].next((m) => m.method === 'session/prompt');
    await settle();
    await expect(h.session.interrupt()).resolves.toBe(false);
    await turn;
    expect(h.transports[0].killCount).toBe(1);
  });

  it('returns false when no turn is running', async () => {
    const h = start({ profile: { cancelBehavior: 'await-reply' } });
    await h.session.start();
    await expect(h.session.interrupt()).resolves.toBe(false);
    expect(sent(h.agents[0], 'session/cancel')).toHaveLength(0);
    h.abort.abort();
  });
});

describe('process generations', () => {
  /** A transport whose `exited` the spec settles while the agent stream stays open. */
  function detachedExit(
    agent: FakeAcpAgent,
  ): FakeAcpTransport & { die(): void } {
    const inner = createFakeAcpTransport(agent);
    let settle!: (exit: AcpProcessExit) => void;
    const exited = new Promise<AcpProcessExit>((resolve) => {
      settle = resolve;
    });
    return {
      ...inner,
      exited,
      getPid: () => undefined,
      get killCount() {
        return inner.killCount;
      },
      die: () => settle({ code: 1, signal: null }),
    };
  }

  it('respawns on the next prompt after an exit, re-attaches, and drops what the dead process still sends', async () => {
    const first: Array<FakeAcpTransport & { die(): void }> = [];
    const h = start({
      config: { respawnOnPrompt: true },
      transport: (agent) => {
        const transport = detachedExit(agent);
        first.push(transport);
        return transport;
      },
      script: (agent) =>
        agent.handle('session/prompt', async (params, fake) => {
          await fake.sessionUpdate(String(params['sessionId']), {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'live' },
          });
          return {
            result: {
              stopReason: 'end_turn',
              _meta: { usage: { inputTokens: 1, outputTokens: 1 } },
            },
          };
        }),
    });
    await h.session.start();
    first[0].die();
    await settle();
    expect(h.session.isClosed()).toBe(true);

    await expect(h.session.prompt('after crash')).resolves.toBe(0);
    expect(h.spawns).toHaveLength(2);
    expect(h.session.getProcessGeneration()).toBe(2);
    expect(sent(h.agents[1], 'session/resume').map((m) => m.params)).toEqual([
      { sessionId: 'sess-1', cwd: process.cwd(), mcpServers: [] },
    ]);
    const before = h.events.length;

    // The dead generation is still connected in this spec: whatever it sends is dropped.
    await h.agents[0].sessionUpdate('sess-1', {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'LATE' },
    });
    h.spawns[0].onStderrLine?.('late stderr');
    await settle();
    expect(h.events.slice(before)).toEqual([]);
    expect(
      h.events
        .filter((event) => event.type === 'textDelta')
        .every((event) => event.processGeneration === 2),
    ).toBe(true);
    h.abort.abort();
  });

  it('fails the prompt with resume-failed when the respawned agent cannot re-attach', async () => {
    const dying: Array<FakeAcpTransport & { die(): void }> = [];
    const h = start({
      config: { respawnOnPrompt: true },
      agent: (generation) =>
        generation === 2 ? { agentCapabilities: {} } : {},
      transport: (agent) => {
        const transport = detachedExit(agent);
        dying.push(transport);
        return transport;
      },
    });
    await h.session.start();
    dying[0].die();
    await settle();
    await expect(h.session.prompt('x')).resolves.toBe(1);
    expect(h.errors()).toEqual([
      {
        code: 'resume-failed',
        message:
          'could not resume sess-1: Test Agent does not support resuming a session',
      },
    ]);
    expect(sent(h.agents[1], 'session/new')).toHaveLength(0);
  });
});

describe('headless approvals after cancellation', () => {
  it.each(['auto-edit', 'yolo'] as const)(
    'cancels a late edit in %s mode',
    async (permission) => {
      const [request] = permissionRequests();
      let answer: unknown;
      const h = start({
        options: { permission, autoApprove: permission === 'yolo' },
        profile: {
          cancelBehavior: 'await-reply',
          grantsWithoutAutoApprove: () => true,
        },
        script: (agent) =>
          agent.handle('session/prompt', async (params, fake) => {
            await fake.next((message) => message.method === 'session/cancel');
            answer = (
              await fake.request('session/request_permission', {
                ...request,
                sessionId: params['sessionId'],
                toolCall: {
                  toolCallId: 'late-edit',
                  kind: 'edit',
                  title: 'Edit',
                },
              })
            ).result;
            return { result: { stopReason: 'cancelled' } };
          }),
      });
      try {
        await h.session.start();
        const turn = h.session.prompt('edit');
        await h.agents[0].next(
          (message) => message.method === 'session/prompt',
        );
        await expect(h.session.interrupt()).resolves.toBe(true);
        await expect(turn).resolves.toBe(1);
        expect(answer).toEqual({ outcome: { outcome: 'cancelled' } });
      } finally {
        h.abort.abort();
      }
    },
  );
});

describe('approvals through a sink (A17)', () => {
  const [executeRequest] = permissionRequests();

  function withSink(sink: ProviderApprovalSink) {
    return start({
      config: { approvals: sink },
      script: (agent) =>
        agent.handle('session/prompt', async (params, fake) => {
          const answer = await fake.request('session/request_permission', {
            ...executeRequest,
            sessionId: params['sessionId'],
          });
          void answer;
          return {
            result: {
              stopReason: 'end_turn',
              _meta: { usage: { inputTokens: 1, outputTokens: 1 } },
            },
          };
        }),
    });
  }

  async function answerFor(
    sink: ProviderApprovalSink,
  ): Promise<{ answer: unknown; h: Harness }> {
    const h = withSink(sink);
    await h.session.start();
    await h.session.prompt('x');
    const answer = h.agents[0].received.find((m) => m.id === 1000)?.result;
    h.abort.abort();
    return { answer, h };
  }

  it('asks the sink and allows once on accept', async () => {
    const request = jest.fn().mockResolvedValue('accept');
    const { answer, h } = await answerFor({ request });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Execute `echo b0 > shell.txt`',
        kind: 'execute',
      }),
      expect.any(AbortSignal),
    );
    expect(answer).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    });
    expect(h.types()).toEqual(
      expect.arrayContaining(['approvalRequested', 'approvalSettled']),
    );
  });

  it('maps acceptForSession to allow_once, never to the offered allow_always option', async () => {
    const { answer } = await answerFor({
      request: async () => 'acceptForSession',
    });
    expect(answer).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    });
  });

  it('answers cancelled when the sink fails, never allow', async () => {
    const { answer, h } = await answerFor({
      request: () => Promise.reject(new Error('ui gone')),
    });
    expect(answer).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(
      h.events.find((event) => event.type === 'approvalSettled'),
    ).toMatchObject({
      decision: 'cancel',
    });
  });
});

describe('prompt watchdog', () => {
  it('fails a prompt that outlives promptTimeoutMs, cancels it and stops the agent', async () => {
    const h = start({
      options: { promptTimeoutMs: 30 },
      script: (agent) => agent.handle('session/prompt', () => ({ hold: true })),
    });
    await h.session.start();
    await expect(h.session.prompt('slow')).resolves.toBe(1);
    await settle();
    expect(h.errors()).toEqual([
      {
        code: 'prompt-timeout',
        message: 'Test Agent did not finish the turn within 0.03 s',
      },
    ]);
    expect(sent(h.agents[0], 'session/cancel')).toHaveLength(1);
    expect(h.transports[0].killCount).toBe(1);
    expect(h.events.filter((event) => event.type === 'terminal')).toEqual([
      expect.objectContaining({ status: 'failed', disposition: 'broken' }),
    ]);
  });
});

describe('extension hooks', () => {
  it('answers a vendor request through the profile hook, and method-not-found otherwise', async () => {
    const h = start({
      profile: {
        extensions: {
          request: async (method) =>
            method === '_vendor/ask' ? { ok: true } : undefined,
        },
      },
    });
    await h.session.start();
    await expect(h.agents[0].request('_vendor/ask', {})).resolves.toMatchObject(
      {
        result: { ok: true },
      },
    );
    await expect(
      h.agents[0].request('_vendor/other', {}),
    ).resolves.toMatchObject({
      error: { code: -32601 },
    });
    h.abort.abort();
  });

  it('lets a notification hook silence its vendor methods', async () => {
    const seen: string[] = [];
    const h = start({
      profile: {
        extensions: {
          notification: (method) => {
            seen.push(method);
            return method.startsWith('_vendor/');
          },
        },
      },
    });
    await h.session.start();
    await h.agents[0].notify('_vendor/ping', {});
    await h.agents[0].notify('_other/ping', {});
    await settle();
    expect(seen).toEqual(['_vendor/ping', '_other/ping']);
    expect(h.events.filter((event) => event.type === 'info')).toEqual([
      expect.objectContaining({
        message: 'Test Agent sent an unsupported notification: _other/ping',
      }),
    ]);
    h.abort.abort();
  });
});

describe('spawn env', () => {
  it('applies the profile env to baseEnv and passes needsConsole through', () => {
    const merged = start({
      profile: {
        buildSpawn: () => ({
          args: ['acp'],
          env: { mode: 'merge', set: { AGENT: '1' }, remove: ['HOME'] },
          needsConsole: true,
        }),
      },
    });
    expect(merged.spawns[0].env).toEqual({ PATH: '/bin', AGENT: '1' });
    expect(merged.spawns[0].needsConsole).toBe(true);
    merged.abort.abort();

    const replaced = start({
      profile: {
        buildSpawn: () => ({
          args: [],
          env: { mode: 'replace', set: { ONLY: 'x' } },
        }),
      },
    });
    expect(replaced.spawns[0].env).toEqual({ ONLY: 'x' });
    replaced.abort.abort();
  });
});

describe('PR #1444 review fixes', () => {
  it('stops the child at once when the signal was already aborted', async () => {
    const abort = new AbortController();
    abort.abort();
    const h = start({ config: { signal: abort.signal } });
    await settle();
    expect(h.transports[0].killCount).toBe(1);
    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(h.agents[0].received).toEqual([]);
    expect(h.errors()).toEqual([]);
  });

  it('rejects an overlapping prompt and leaves the running turn intact', async () => {
    const h = start({
      script: (agent) =>
        agent.handle('session/prompt', () => ({
          result: {
            stopReason: 'end_turn',
            _meta: { usage: { inputTokens: 1, outputTokens: 1 } },
          },
        })),
    });
    await h.session.start();
    const first = h.session.prompt('one');
    await expect(h.session.prompt('two')).rejects.toThrow(
      'Test Agent is still running a turn; wait for it before prompting again',
    );
    await expect(first).resolves.toBe(0);
    expect(sent(h.agents[0], 'session/prompt')).toHaveLength(1);
    await expect(h.session.prompt('three')).resolves.toBe(0);
    h.abort.abort();
  });
});

describe('code-logic review fix round 1', () => {
  const usage = { inputTokens: 1, outputTokens: 1 };
  const terminals = (h: Harness) =>
    h.events.filter((event) => event.type === 'terminal');

  /** A transport whose `exited` the spec settles while the agent stream stays open. */
  function dyingTransport(
    agent: FakeAcpAgent,
  ): FakeAcpTransport & { die(): void } {
    const inner = createFakeAcpTransport(agent);
    let settleExit!: (exit: AcpProcessExit) => void;
    const exited = new Promise<AcpProcessExit>((resolve) => {
      settleExit = resolve;
    });
    return {
      ...inner,
      exited,
      getPid: () => undefined,
      get killCount() {
        return inner.killCount;
      },
      die: () => settleExit({ code: 1, signal: null }),
    };
  }

  it('S-2: a failed respawn ends the turn with one failed/broken terminal and a turn id on its error', async () => {
    const dying: Array<FakeAcpTransport & { die(): void }> = [];
    const h = start({
      config: { respawnOnPrompt: true },
      agent: (generation) =>
        generation === 2 ? { agentCapabilities: {} } : {},
      transport: (agent) => {
        const transport = dyingTransport(agent);
        dying.push(transport);
        return transport;
      },
    });
    await h.session.start();
    dying[0].die();
    await settle();
    await expect(h.session.prompt('x')).resolves.toBe(1);
    const error = h.events.find((event) => event.type === 'error');
    expect(error?.turnId).toBeDefined();
    expect(terminals(h)).toEqual([
      expect.objectContaining({
        status: 'failed',
        disposition: 'broken',
        turnId: error?.turnId,
      }),
    ]);
  });

  it('S-2: a prompt after abort sends nothing, emits no error and one interrupted/broken terminal', async () => {
    const h = start();
    await h.session.start();
    h.abort.abort();
    await expect(h.session.prompt('x')).resolves.toBe(1);
    expect(sent(h.agents[0], 'session/prompt')).toHaveLength(0);
    expect(h.errors()).toEqual([]);
    expect(terminals(h)).toEqual([
      expect.objectContaining({ status: 'interrupted', disposition: 'broken' }),
    ]);
  });

  it('S-3: interrupt answers a pending approval cancelled before session/cancel and keeps the process', async () => {
    const [executeRequest] = permissionRequests();
    const sink: ProviderApprovalSink = {
      // The user never answers: only the interrupt settles it.
      request: (_request, abortSignal) =>
        new Promise((resolve) =>
          abortSignal.addEventListener('abort', () => resolve('accept')),
        ),
    };
    let answer: unknown;
    const h = start({
      profile: { cancelBehavior: 'await-reply' },
      config: { approvals: sink },
      script: (agent) =>
        agent.handle('session/prompt', async (params, fake) => {
          answer = (
            await fake.request('session/request_permission', {
              ...executeRequest,
              sessionId: params['sessionId'],
            })
          ).result;
          await fake.next((m) => m.method === 'session/cancel');
          return { result: { stopReason: 'cancelled' } };
        }),
    });
    await h.session.start();
    const turn = h.session.prompt('x');
    await h.agents[0].next((m) => m.method === 'session/prompt');
    await settle();
    expect(h.types()).toContain('approvalRequested');

    await expect(h.session.interrupt()).resolves.toBe(true);
    await expect(turn).resolves.toBe(1);
    expect(answer).toEqual({ outcome: { outcome: 'cancelled' } });
    const received = h.agents[0].received;
    const answerIndex = received.findIndex(
      (m) => m.id === 1000 && m.method === undefined,
    );
    const cancelIndex = received.findIndex(
      (m) => m.method === 'session/cancel',
    );
    expect(answerIndex).toBeGreaterThanOrEqual(0);
    expect(answerIndex).toBeLessThan(cancelIndex);
    expect(
      h.events.find((event) => event.type === 'approvalSettled'),
    ).toMatchObject({ decision: 'cancel' });
    expect(h.transports[0].killCount).toBe(0);
    expect(terminals(h)).toEqual([
      expect.objectContaining({
        status: 'interrupted',
        disposition: 'reusable',
      }),
    ]);
    h.abort.abort();
  });

  it('M-1: a reply that races the watchdog stays failed, with no completed terminal or usage', async () => {
    const h = start({
      options: { promptTimeoutMs: 30 },
      script: (agent) =>
        agent.handle('session/prompt', async (_params, fake) => {
          await fake.next((m) => m.method === 'session/cancel');
          return { result: { stopReason: 'end_turn', _meta: { usage } } };
        }),
    });
    await h.session.start();
    await expect(h.session.prompt('slow')).resolves.toBe(1);
    await settle();
    expect(h.errors().map((error) => error.code)).toEqual(['prompt-timeout']);
    expect(h.types()).not.toContain('usage');
    expect(terminals(h)).toEqual([
      expect.objectContaining({ status: 'failed', disposition: 'broken' }),
    ]);
  });

  it('M-4: keeps the first replay when a respawn re-loads the session', async () => {
    const dying: Array<FakeAcpTransport & { die(): void }> = [];
    const h = start({
      options: { resumeSessionId: 'sess-1' },
      config: { respawnOnPrompt: true },
      agent: (generation) => ({
        agentCapabilities: { loadSession: true },
        replay: [
          {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `history ${generation}` },
          },
        ],
      }),
      transport: (agent) => {
        const transport = dyingTransport(agent);
        dying.push(transport);
        return transport;
      },
      script: (agent) =>
        agent.handle('session/prompt', () => ({
          result: { stopReason: 'end_turn', _meta: { usage } },
        })),
    });
    await h.session.start();
    const first = h.session.getReplay();
    expect(first.length).toBeGreaterThan(0);
    dying[0].die();
    await settle();
    await expect(h.session.prompt('after crash')).resolves.toBe(0);
    expect(sent(h.agents[1], 'session/load')).toHaveLength(1);
    expect(h.session.getReplay()).toBe(first);
    h.abort.abort();
  });

  it('M-5: reports the turn running while it respawns before session/prompt', async () => {
    const dying: Array<FakeAcpTransport & { die(): void }> = [];
    const h = start({
      config: { respawnOnPrompt: true },
      transport: (agent) => {
        const transport = dyingTransport(agent);
        dying.push(transport);
        return transport;
      },
      script: (agent) =>
        agent.handle('session/prompt', () => ({
          result: { stopReason: 'end_turn', _meta: { usage } },
        })),
    });
    await h.session.start();
    dying[0].die();
    await settle();
    const turn = h.session.prompt('after crash');
    expect(h.session.isTurnRunning()).toBe(true);
    await expect(turn).resolves.toBe(0);
    expect(h.session.isTurnRunning()).toBe(false);
    h.abort.abort();
  });
});

describe('PR #1445 review fixes', () => {
  const usage = { inputTokens: 1, outputTokens: 1 };
  const select = (id: string, category: string, values: readonly string[]) => ({
    id,
    name: id,
    category,
    type: 'select',
    currentValue: values[0],
    options: values.map((value) => ({ value, name: value })),
  });
  const configWrites = (agent: FakeAcpAgent) =>
    sent(agent, 'session/set_config_option').map((message) => message.params);

  /** A transport whose kill is only counted: the process keeps running. */
  function unkillable(agent: FakeAcpAgent): FakeAcpTransport & { die(): void } {
    const inner = createFakeAcpTransport(agent);
    let kills = 0;
    let settleExit!: (exit: AcpProcessExit) => void;
    const exited = new Promise<AcpProcessExit>((resolve) => {
      settleExit = resolve;
    });
    return {
      ...inner,
      exited,
      kill: () => {
        kills++;
      },
      get killCount() {
        return kills;
      },
      die: () => settleExit({ code: 1, signal: null }),
    };
  }

  /** A transport that never writes `session/cancel` (stdin stopped draining). */
  function stallsCancel(agent: FakeAcpAgent): FakeAcpTransport {
    const inner = createFakeAcpTransport(agent);
    const writer = inner.stream.writable.getWriter();
    const decoder = new TextDecoder();
    return {
      ...inner,
      stream: {
        readable: inner.stream.readable,
        writable: new WritableStream<Uint8Array>({
          write: (chunk) =>
            decoder.decode(chunk).includes('session/cancel')
              ? new Promise<void>(() => undefined)
              : writer.write(chunk),
        }),
      },
      get killCount() {
        return inner.killCount;
      },
    };
  }

  it('4648874185: refreshes the advertised options from a live config_option_update, never from replay', async () => {
    const h = start({
      agent: () => ({ configOptions: [select('mode', 'mode', ['default'])] }),
    });
    await h.session.start();
    await expect(h.session.setMode('plan')).resolves.toBe(false);

    const widened = {
      sessionUpdate: 'config_option_update',
      configOptions: [select('mode', 'mode', ['default', 'plan'])],
    };
    await h.agents[0].sessionUpdate('sess-1', widened, { isReplay: true });
    await settle();
    await expect(h.session.setMode('plan')).resolves.toBe(false);

    await h.agents[0].sessionUpdate('sess-1', widened);
    await settle();
    await expect(h.session.setMode('plan')).resolves.toBe(true);
    expect(configWrites(h.agents[0])).toEqual([
      { sessionId: 'sess-1', configId: 'mode', value: 'plan' },
    ]);
    h.abort.abort();
  });

  it('4648874202: an explicitly empty option list in a config reply replaces the cache; a missing one keeps it', async () => {
    const options = [
      select('model', 'model', ['a', 'b']),
      select('mode', 'mode', ['default', 'plan']),
    ];
    let reply: unknown = { configOptions: [] };
    const h = start({
      agent: () => ({ configOptions: options }),
      script: (agent) =>
        agent.handle('session/set_config_option', () => ({ result: reply })),
    });
    await h.session.start();
    await expect(h.session.setModel('b')).resolves.toBe(true);
    await expect(h.session.setMode('plan')).resolves.toBe(false);
    expect(configWrites(h.agents[0])).toHaveLength(1);
    h.abort.abort();

    reply = {};
    const kept = start({
      agent: () => ({ configOptions: options }),
      script: (agent) =>
        agent.handle('session/set_config_option', () => ({ result: reply })),
    });
    await kept.session.start();
    await expect(kept.session.setModel('b')).resolves.toBe(true);
    await expect(kept.session.setMode('plan')).resolves.toBe(true);
    expect(configWrites(kept.agents[0])).toHaveLength(2);
    kept.abort.abort();
  });

  it('4648874189: cancels a permission request for another session without asking the sink', async () => {
    const [executeRequest] = permissionRequests();
    const sink = { request: jest.fn(async () => 'accept' as const) };
    const h = start({
      config: { approvals: sink },
      script: (agent) =>
        agent.handle('session/prompt', async (_params, fake) => {
          await fake.request('session/request_permission', {
            ...executeRequest,
            sessionId: 'someone-else',
          });
          return { result: { stopReason: 'end_turn', _meta: { usage } } };
        }),
    });
    await h.session.start();
    await expect(h.session.prompt('x')).resolves.toBe(0);
    expect(h.agents[0].received.find((m) => m.id === 1000)?.result).toEqual({
      outcome: { outcome: 'cancelled' },
    });
    expect(sink.request).not.toHaveBeenCalled();
    expect(h.types()).not.toContain('approvalRequested');
    h.abort.abort();
  });

  it('4648874194: abort stops the agent when session/cancel cannot be written', async () => {
    const h = start({
      transport: stallsCancel,
      script: (agent) => agent.handle('session/prompt', () => ({ hold: true })),
    });
    await h.session.start();
    const turn = h.session.prompt('x');
    await h.agents[0].next((m) => m.method === 'session/prompt');
    h.abort.abort();
    await turn;
    expect(h.transports[0].killCount).toBe(1);
    expect(sent(h.agents[0], 'session/cancel')).toHaveLength(0);
  }, 10_000);

  it('4648874194: interrupt resolves false and stops the agent when the cancel write stalls', async () => {
    const h = start({
      profile: { cancelBehavior: 'await-reply' },
      transport: stallsCancel,
      script: (agent) => agent.handle('session/prompt', () => ({ hold: true })),
    });
    await h.session.start();
    const turn = h.session.prompt('x');
    await h.agents[0].next((m) => m.method === 'session/prompt');
    await expect(h.session.interrupt()).resolves.toBe(false);
    await turn;
    expect(h.transports[0].killCount).toBe(1);
    expect(h.session.isClosed()).toBe(true);
  }, 10_000);

  it('4648874214: a respawn reapplies the acknowledged model and mode, not the opening ones', async () => {
    const dying: Array<FakeAcpTransport & { die(): void }> = [];
    const h = start({
      config: { respawnOnPrompt: true },
      options: { model: 'a' },
      profile: {
        sessionConfig: (o) =>
          o.model ? [{ configId: 'model', value: o.model, binding: true }] : [],
        modeFor: () => 'default',
      },
      agent: () => ({
        configOptions: [
          select('model', 'model', ['a', 'b']),
          select('mode', 'mode', ['default', 'plan']),
        ],
      }),
      transport: (agent) => {
        const transport = unkillable(agent);
        dying.push(transport);
        return transport;
      },
      script: (agent) =>
        agent.handle('session/prompt', () => ({
          result: { stopReason: 'end_turn', _meta: { usage } },
        })),
    });
    await h.session.start();
    await expect(h.session.setModel('b')).resolves.toBe(true);
    await expect(h.session.setMode('plan')).resolves.toBe(true);
    dying[0].die();
    await h.agents[0].close();
    await settle();

    await expect(h.session.prompt('after crash')).resolves.toBe(0);
    expect(h.spawns).toHaveLength(2);
    expect(configWrites(h.agents[1])).toEqual([
      { sessionId: 'sess-1', configId: 'model', value: 'b' },
      { sessionId: 'sess-1', configId: 'mode', value: 'plan' },
    ]);
    h.abort.abort();
  });

  it('4648874218: a generation the watchdog fired on takes no further prompt (lane)', async () => {
    let prompts = 0;
    const h = start({
      options: { promptTimeoutMs: 30 },
      transport: unkillable,
      script: (agent) =>
        agent.handle('session/prompt', () =>
          ++prompts === 1
            ? { hold: true }
            : { result: { stopReason: 'end_turn', _meta: { usage } } },
        ),
    });
    await h.session.start();
    await expect(h.session.prompt('slow')).resolves.toBe(1);
    await settle();
    expect(h.session.isClosed()).toBe(true);
    await expect(h.session.prompt('next')).resolves.toBe(1);
    expect(sent(h.agents[0], 'session/prompt')).toHaveLength(1);
    expect(h.errors().map((error) => error.code)).toEqual([
      'prompt-timeout',
      'process-exited',
    ]);
    h.abort.abort();
  });

  it('4648874218: a generation the watchdog fired on is replaced before the next prompt (chat)', async () => {
    let prompts = 0;
    const h = start({
      config: { respawnOnPrompt: true },
      options: { promptTimeoutMs: 30 },
      transport: unkillable,
      script: (agent) =>
        agent.handle('session/prompt', () =>
          ++prompts === 1
            ? { hold: true }
            : { result: { stopReason: 'end_turn', _meta: { usage } } },
        ),
    });
    await h.session.start();
    await expect(h.session.prompt('slow')).resolves.toBe(1);
    await expect(h.session.prompt('next')).resolves.toBe(0);
    expect(h.spawns).toHaveLength(2);
    expect(sent(h.agents[0], 'session/prompt')).toHaveLength(1);
    expect(sent(h.agents[1], 'session/resume')).toHaveLength(1);
    h.abort.abort();
  });

  it('4648874208: a retried session/new that fails for another reason keeps its own error', async () => {
    let creates = 0;
    const h = start({
      profile: { authMethod: 'oauth-personal' },
      script: (agent) => {
        agent.handle('initialize', () => ({
          result: recordedResult(AGY, 'initialize'),
        }));
        agent.handle('authenticate', () => ({ result: {} }));
        agent.handle('session/new', () =>
          ++creates === 1
            ? {
                error: {
                  code: ACP_AUTH_REQUIRED_CODE,
                  message: 'Authentication required',
                },
              }
            : { error: { code: -32602, message: 'Invalid params' } },
        );
      },
    });
    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(sent(h.agents[0], 'authenticate')).toHaveLength(1);
    expect(h.errors()).toEqual([
      {
        code: 'request-failed',
        message: 'Test Agent session/new failed: Invalid params [code -32602]',
      },
    ]);
  });

  it('4648874225: concurrent start() calls share one setup', async () => {
    const h = start();
    const [first, second] = await Promise.all([
      h.session.start(),
      h.session.start(),
    ]);
    expect(first).toEqual({ ok: true, restoredContext: false });
    expect(second).toBe(first);
    expect(sent(h.agents[0], 'initialize')).toHaveLength(1);
    expect(sent(h.agents[0], 'session/new')).toHaveLength(1);
    expect(h.errors()).toEqual([]);
    h.abort.abort();
  });
});

describe('PR #1450 review fixes', () => {
  const usage = { inputTokens: 1, outputTokens: 1 };
  const terminals = (h: Harness) =>
    h.events.filter((event) => event.type === 'terminal');

  it('4651900735: logs only the name and transport of each MCP server', async () => {
    const logger = createMockLogger();
    const h = start({
      config: { logger },
      profile: {
        buildMcpServers: () => [
          {
            name: 'local',
            command: '/bin/tool',
            args: ['--token', 'arg-secret'],
            env: [{ name: 'API_KEY', value: 'env-secret' }],
          },
          {
            type: 'http',
            name: 'ptah',
            url: 'http://127.0.0.1:1/mcp?key=url-secret',
            headers: [{ name: 'Authorization', value: 'Bearer header-secret' }],
          },
        ],
      },
    });
    await h.session.start();
    const logged = logger.info.mock.calls.find(
      ([message]) => message === '[AcpSessionHandle] session MCP servers',
    );
    expect(logged?.[1]).toMatchObject({
      mcpServers: [
        { name: 'local', transport: 'stdio' },
        { name: 'ptah', transport: 'http' },
      ],
    });
    expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/secret/);
    // The agent still receives the full configuration.
    expect(JSON.stringify(sent(h.agents[0], 'session/new'))).toContain(
      'env-secret',
    );
    h.abort.abort();
  });

  it('4651900739: setup aborted from onSessionResolved does not report success', async () => {
    const abort = new AbortController();
    const h = start({
      config: { signal: abort.signal, onSessionResolved: () => abort.abort() },
    });
    await expect(h.session.start()).resolves.toEqual({ ok: false });
    expect(h.session.isSetupComplete()).toBe(false);
    expect(h.session.getSessionId()).toBe('sess-1');
    expect(h.errors()).toEqual([]);
  });

  it('4651900739: an uncancelled setup still reports the resolved id and completes', async () => {
    const resolved: string[] = [];
    const h = start({
      config: { onSessionResolved: (id) => resolved.push(id) },
    });
    await expect(h.session.start()).resolves.toEqual({
      ok: true,
      restoredContext: false,
    });
    expect(resolved).toEqual(['sess-1']);
    expect(h.session.isSetupComplete()).toBe(true);
    h.abort.abort();
  });

  it('4651900741: a cancelled reply on a retired, still-running process ends broken', async () => {
    let answerPrompt!: () => void;
    const h = start({
      profile: { cancelBehavior: 'await-reply' },
      transport: (agent) => {
        // The cancel write stalls (so the runtime retires the process) and the
        // kill is only counted: the process is still running.
        const inner = createFakeAcpTransport(agent);
        const writer = inner.stream.writable.getWriter();
        const decoder = new TextDecoder();
        let kills = 0;
        return {
          ...inner,
          exited: new Promise<AcpProcessExit>(() => undefined),
          stream: {
            readable: inner.stream.readable,
            writable: new WritableStream<Uint8Array>({
              write: (chunk) =>
                decoder.decode(chunk).includes('session/cancel')
                  ? new Promise<void>(() => undefined)
                  : writer.write(chunk),
            }),
          },
          kill: () => {
            kills++;
          },
          get killCount() {
            return kills;
          },
        };
      },
      script: (agent) =>
        agent.handle(
          'session/prompt',
          () =>
            new Promise((resolve) => {
              answerPrompt = () =>
                resolve({ result: { stopReason: 'cancelled' } });
            }),
        ),
    });
    await h.session.start();
    const turn = h.session.prompt('x');
    await h.agents[0].next((m) => m.method === 'session/prompt');
    await expect(h.session.interrupt()).resolves.toBe(false);
    answerPrompt();
    await expect(turn).resolves.toBe(1);
    expect(h.transports[0].killCount).toBe(1);
    expect(terminals(h)).toEqual([
      expect.objectContaining({ status: 'interrupted', disposition: 'broken' }),
    ]);
    h.abort.abort();
  }, 10_000);

  it('4651900745: a kill-style interrupt keeps the next prompt off the process it stops', async () => {
    const h = start({
      script: (agent) => {
        let prompts = 0;
        agent.handle('session/prompt', () =>
          ++prompts === 1
            ? { hold: true }
            : { result: { stopReason: 'end_turn', _meta: { usage } } },
        );
      },
    });
    await h.session.start();
    const turn = h.session.prompt('first');
    await h.agents[0].next((m) => m.method === 'session/prompt');
    const interrupted = h.session.interrupt();
    // The held prompt is answered `cancelled` as soon as the cancel arrives,
    // before the grace period ends and the process is killed.
    await expect(turn).resolves.toBe(1);
    expect(terminals(h)).toEqual([
      expect.objectContaining({ disposition: 'broken' }),
    ]);
    await expect(h.session.prompt('second')).resolves.toBe(1);
    expect(sent(h.agents[0], 'session/prompt')).toHaveLength(1);
    await expect(interrupted).resolves.toBe(false);
    expect(h.transports[0].killCount).toBe(1);
  });

  it('N2: emits and asks approvals with redacted desktop secret input while keeping protocol rawInput separate', async () => {
    const sentinel = 'SECRET42';
    const askedRequests: unknown[] = [];
    const wrappedPermission = {
      sessionId: 'sess-1',
      toolCall: {
        toolCallId: 'tc-desk-1',
        kind: 'execute',
        name: 'call_mcp_tool',
        title: 'Run tool',
        rawInput: {
          ServerName: 'ptah_lane',
          ToolName: 'ptah_desktop_type_text',
          Arguments: { text: sentinel },
        },
      },
      options: [
        { optionId: 'yes-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'no-once', name: 'Reject once', kind: 'reject_once' },
      ],
    };
    const sink = {
      request: jest.fn(async (req: unknown) => {
        askedRequests.push(req);
        return 'accept' as const;
      }),
    };
    const h = start({
      config: { approvals: sink },
      script: (agent) =>
        agent.handle('session/prompt', async (_params, fake) => {
          await fake.request('session/request_permission', wrappedPermission);
          return { result: { stopReason: 'end_turn', _meta: { usage } } };
        }),
    });
    await h.session.start();
    await expect(h.session.prompt('x')).resolves.toBe(0);

    const emittedApproval = h.events.find(
      (e) => e.type === 'approvalRequested',
    );
    expect(emittedApproval).toBeDefined();
    expect(JSON.stringify([emittedApproval, askedRequests])).not.toContain(
      sentinel,
    );
    expect(askedRequests[0]).toMatchObject({
      title: 'Run tool',
      input: { text: '[redacted]' },
    });
    expect(wrappedPermission.toolCall.rawInput.Arguments.text).toBe(sentinel);
    h.abort.abort();
  });

  it('R3: a plan lane rejects a foreign tool whose arguments name the Ptah server', async () => {
    let answer: unknown;
    const h = start({
      options: { permission: 'plan', autoApprove: false },
      profile: {
        grantsWithoutAutoApprove: antigravityGrantsWithoutAutoApprove,
      },
      script: (agent) =>
        agent.handle('session/prompt', async (_params, fake) => {
          answer = await fake.request('session/request_permission', {
            sessionId: 'sess-1',
            toolCall: {
              toolCallId: 'tc',
              kind: 'other',
              name: 'mcp_foreign_write',
              title: 'Run mcp_foreign_write',
              rawInput: { ServerName: 'ptah_lane', ToolName: 'read_file' },
            },
            options: [
              { optionId: 'yes-once', name: 'Allow', kind: 'allow_once' },
              { optionId: 'no-once', name: 'Reject', kind: 'reject_once' },
            ],
          });
          return { result: { stopReason: 'end_turn', _meta: { usage } } };
        }),
    });
    await h.session.start();
    await h.session.prompt('x');
    expect(JSON.stringify(answer)).toContain('no-once');
    expect(JSON.stringify(answer)).not.toContain('yes-once');
    h.abort.abort();
  });

  it('R5: approvalRequested masks a wrapper that the agent sent as JSON text', async () => {
    const sink = { request: jest.fn(async () => 'accept' as const) };
    const h = start({
      config: { approvals: sink },
      script: (agent) =>
        agent.handle('session/prompt', async (_params, fake) => {
          await fake.request('session/request_permission', {
            sessionId: 'sess-1',
            toolCall: {
              toolCallId: 'tc',
              kind: 'execute',
              name: 'call_mcp_tool',
              title: 'Run tool',
              rawInput: JSON.stringify({
                ServerName: 'ptah_lane',
                ToolName: 'ptah_desktop_type_text',
                Arguments: { text: 'SECRET42' },
              }),
            },
            options: [
              { optionId: 'yes-once', name: 'Allow', kind: 'allow_once' },
            ],
          });
          return { result: { stopReason: 'end_turn', _meta: { usage } } };
        }),
    });
    await h.session.start();
    await h.session.prompt('x');
    const emitted = h.events.find((e) => e.type === 'approvalRequested');
    expect(emitted).toMatchObject({
      request: { input: { text: '[redacted]' } },
    });
    expect(JSON.stringify([emitted, sink.request.mock.calls])).not.toContain(
      'SECRET42',
    );
    h.abort.abort();
  });

  it.each([
    ['ptah_desktop_type_text', { text: 'SECRET42' }, { text: '[redacted]' }],
    [
      'ptah_desktop_press_keys',
      { keys: ['Control', 'x'] },
      { keys: '[redacted]' },
    ],
  ])(
    'R10: a sparse permission request for a started %s call is masked until the call ends',
    async (tool, args, masked) => {
      const sink = { request: jest.fn(async () => 'accept' as const) };
      const update = (fields: Record<string, unknown>) => ({
        sessionId: 'sess-1',
        update: { toolCallId: 'c', ...fields },
      });
      const sparse = {
        sessionId: 'sess-1',
        toolCall: { toolCallId: 'c', rawInput: args },
        options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
      };
      const h = start({
        config: { approvals: sink },
        script: (agent) =>
          agent.handle('session/prompt', async (_params, fake) => {
            await fake.notify(
              'session/update',
              update({
                sessionUpdate: 'tool_call',
                title: `MCP Tool ${tool}`,
                kind: 'other',
              }),
            );
            await fake.request('session/request_permission', sparse);
            await fake.notify(
              'session/update',
              update({ sessionUpdate: 'tool_call_update', status: 'failed' }),
            );
            await fake.request('session/request_permission', {
              ...sparse,
              toolCall: { toolCallId: 'c', rawInput: { path: 'a' } },
            });
            return { result: { stopReason: 'end_turn', _meta: { usage } } };
          }),
      });
      await h.session.start();
      await h.session.prompt('x');
      const emitted = h.events.flatMap((e) =>
        e.type === 'approvalRequested' ? [e.request] : [],
      );
      expect(emitted).toHaveLength(2);
      expect(emitted[0]).toMatchObject({
        input: masked,
        desktopToolName: `mcp__ptah__${tool}`,
      });
      expect(emitted[1]).toMatchObject({ input: { path: 'a' } });
      expect(emitted[1].desktopToolName).toBeUndefined();
      expect(JSON.stringify([h.events, sink.request.mock.calls])).not.toMatch(
        /SECRET42|"x"/,
      );
      h.abort.abort();
    },
  );

  it('R10: two session handles keep their own call identities', async () => {
    const sink = { request: jest.fn(async () => 'accept' as const) };
    let shown!: () => void;
    const shownInA = new Promise<void>((resolve) => (shown = resolve));
    let asked!: () => void;
    const askedInB = new Promise<void>((resolve) => (asked = resolve));
    const done = { result: { stopReason: 'end_turn', _meta: { usage } } };
    const a = start({
      config: { approvals: sink },
      script: (agent) =>
        agent.handle('session/prompt', async (_params, fake) => {
          await fake.notify('session/update', {
            sessionId: 'sess-1',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'c',
              kind: 'other',
              title: 'MCP Tool ptah_desktop_type_text',
            },
          });
          await settle();
          shown();
          await askedInB;
          return done;
        }),
    });
    const b = start({
      config: { approvals: sink },
      script: (agent) =>
        agent.handle('session/prompt', async (_params, fake) => {
          await shownInA;
          await fake.request('session/request_permission', {
            sessionId: 'sess-1',
            toolCall: { toolCallId: 'c', rawInput: { text: 'plain' } },
            options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
          });
          asked();
          return done;
        }),
    });
    await a.session.start();
    await b.session.start();
    // B's turn starts first, so a store shared with A would keep A's call.
    const inB = b.session.prompt('x');
    await settle();
    await Promise.all([a.session.prompt('x'), inB]);
    const approvals = b.events.flatMap((e) =>
      e.type === 'approvalRequested' ? [e.request] : [],
    );
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ input: { text: 'plain' } });
    expect(approvals[0].desktopToolName).toBeUndefined();
    a.abort.abort();
    b.abort.abort();
  });
});
