import type {
  AcpProviderSessionOpenRequest,
  ProviderApprovalSink,
  ProviderMcpAttachment,
  ProviderSession,
  ProviderSessionEvent,
} from '@ptah-extension/provider-session-contracts';
import type { IProcessSpawner } from '@ptah-extension/platform-core';
import {
  CustomAcpAgentEntrySchema,
  type CustomAcpAgentEntry,
  type CustomAcpAgentEntryInput,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
  type FakeAcpAgent,
  type FakeAcpAgentOptions,
  type FakeAcpMessage,
} from '../__fixtures__/fake-acp-agent';
import type { AcpSpawnOptions } from '../acp-process-transport';
import { createAcpProviderSessionRuntime } from '../acp-provider-session-runtime';
import { createAcpSession } from '../acp-session-runtime';
import type { AcpVendorProfile } from '../acp-vendor-profile';
import { copilotAcpProfile } from './copilot-acp-profile';
import { createCustomAcpProfile } from './custom-acp-profile';

const SECRET = 'sentinel "secret"\\value';
const ESCAPED_SECRET = JSON.stringify(SECRET).slice(1, -1);

const PTAH_HTTP: ProviderMcpAttachment = {
  name: 'ptah',
  url: 'http://127.0.0.1:9/mcp',
  headers: [{ name: 'Authorization', value: 'Bearer t' }],
};
const SSE: ProviderMcpAttachment = {
  ...PTAH_HTTP,
  name: 'events',
  type: 'sse',
};
const STDIO: ProviderMcpAttachment = {
  name: 'local',
  type: 'stdio',
  command: 'tool',
  args: [],
  env: [],
};

const ALLOW = { outcome: { outcome: 'selected', optionId: 'allow-1' } };
const REJECT = { outcome: { outcome: 'selected', optionId: 'reject-1' } };
const CANCELLED = { outcome: { outcome: 'cancelled' } };

const REQUEST_OPTIONS = [
  { optionId: 'allow-1', kind: 'allow_once', name: 'Allow' },
  { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' },
];

function entry(
  over: Partial<CustomAcpAgentEntryInput> = {},
): CustomAcpAgentEntry {
  return CustomAcpAgentEntrySchema.parse({
    id: 'my-agent',
    name: 'My agent',
    command: '/opt/my-agent',
    args: ['serve', '--acp', 'a b; echo $HOME'],
    env: { MODE: 'plain' },
    secretEnvNames: ['MY_TOKEN'],
    ...over,
  });
}

const live: FakeAcpAgent[] = [];

afterEach(async () => {
  await Promise.all(live.splice(0).map((agent) => agent.close()));
});

function createAgent(options: FakeAcpAgentOptions = {}): FakeAcpAgent {
  const agent = createFakeAcpAgent(options);
  live.push(agent);
  return agent;
}

/** Each prompt asks one permission; the client's answers land in `replies`. */
function asksPermission(
  agent: FakeAcpAgent,
  replies: FakeAcpMessage[],
  options: readonly unknown[] = REQUEST_OPTIONS,
): void {
  agent.handle('session/prompt', async (prompt, self) => {
    replies.push(
      await self.request('session/request_permission', {
        sessionId: prompt['sessionId'],
        toolCall: { toolCallId: 't1', kind: 'execute', title: 'Run tests' },
        options,
      }),
    );
    return { result: { stopReason: 'end_turn' } };
  });
}

function chat(profile: AcpVendorProfile, agentOptions?: FakeAcpAgentOptions) {
  const agent = createAgent(agentOptions);
  const logger = createMockLogger();
  const spawns: AcpSpawnOptions[] = [];
  const sink = { request: jest.fn(async () => 'accept' as const) };
  const runtime = createAcpProviderSessionRuntime({
    spawner: {} as IProcessSpawner,
    logger,
    profiles: [profile],
    transportFactory: (options) => {
      spawns.push(options);
      return createFakeAcpTransport(agent);
    },
  });
  return {
    agent,
    logger,
    spawns,
    sink,
    open: (over: Partial<AcpProviderSessionOpenRequest> = {}) =>
      runtime.open({
        profile: 'custom-acp',
        binaryPath: '/opt/my-agent',
        policy: { permission: 'yolo', cwd: process.cwd() },
        mcp: [],
        approvals: sink satisfies ProviderApprovalSink,
        baseEnv: { PATH: '/bin', MODE: 'inherited' },
        consumer: 'chat',
        runId: 'chat-1',
        ...over,
      }),
  };
}

async function runTurn(
  session: ProviderSession,
  text: string,
): Promise<ProviderSessionEvent[]> {
  const abort = new AbortController();
  const events: ProviderSessionEvent[] = [];
  const iterator = session.events(abort.signal)[Symbol.asyncIterator]();
  await session.prompt({ text });
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    events.push(next.value);
    if (next.value.type === 'terminal') break;
  }
  abort.abort();
  return events;
}

const paramsOf = (agent: FakeAcpAgent, method: string): unknown[] =>
  agent.received
    .filter((message) => message.method === method)
    .map((message) => message.params);

const logText = (logger: ReturnType<typeof createMockLogger>): string =>
  JSON.stringify(
    [logger.debug, logger.info, logger.warn, logger.error].flatMap(
      (log) => log.mock.calls,
    ),
  );

function expectNoSecret(text: string): void {
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain(ESCAPED_SECRET);
  expect(text).not.toContain(JSON.stringify(ESCAPED_SECRET).slice(1, -1));
}

describe('createCustomAcpProfile', () => {
  it('describes the agent without instructions, modes or sign-in', () => {
    const profile = createCustomAcpProfile(entry());
    expect(profile).toMatchObject({
      vendor: 'custom-acp',
      displayName: 'My agent',
      strictAdvertisedControls: true,
      alwaysAsk: true,
      cancelBehavior: 'kill',
    });
    expect(profile.authMethod).toBeUndefined();
    expect(profile.modeFor).toBeUndefined();
    expect(profile.instructionsMeta).toBeUndefined();
    expect(profile.sessionConfig?.({ reasoningEffort: 'high' })).toEqual([]);
    expect(
      profile.sessionConfig?.({ model: 'm1', reasoningEffort: 'high' }),
    ).toEqual([{ configId: 'model', value: 'm1', binding: true }]);
  });

  it('offers Ptah tools only when on, over the advertised transports', () => {
    const options = {
      workingDirectory: '/w',
      mcp: [PTAH_HTTP, SSE, STDIO],
    };
    const names = (
      ptahTools: 'on' | 'off',
      mcpCapabilities: { http?: boolean; sse?: boolean },
    ) =>
      createCustomAcpProfile(entry({ ptahTools }))
        .buildMcpServers(options, { mcpCapabilities })
        .map((server) => server.name);
    expect(names('off', { http: true, sse: true })).toEqual([]);
    expect(names('on', {})).toEqual(['local']);
    expect(names('on', { http: true })).toEqual(['ptah', 'local']);
    expect(names('on', { http: true, sse: true })).toEqual([
      'ptah',
      'events',
      'local',
    ]);
  });
});

describe('a custom ACP agent in a chat', () => {
  it('sends the user content unchanged and no MCP servers', async () => {
    const { agent, open } = chat(createCustomAcpProfile(entry()), {
      agentCapabilities: { mcpCapabilities: { http: true } },
    });
    const session = await open({ mcp: [PTAH_HTTP, STDIO] });
    await runTurn(session, 'hello agent');
    expect(paramsOf(agent, 'session/new')).toEqual([
      { cwd: process.cwd(), mcpServers: [] },
    ]);
    expect(paramsOf(agent, 'session/prompt')).toEqual([
      expect.objectContaining({
        prompt: [{ type: 'text', text: 'hello agent' }],
      }),
    ]);
    await session.close();
  });

  it('asks the approval sink in yolo and names the agent', async () => {
    const replies: FakeAcpMessage[] = [];
    const { agent, sink, open } = chat(createCustomAcpProfile(entry()));
    asksPermission(agent, replies);
    const session = await open();
    await session.setPermission('ask');
    await session.setPermission('yolo');
    const events = await runTurn(session, 'go');

    const title = 'Custom agent "My agent": Run tests';
    expect(sink.request).toHaveBeenCalledTimes(1);
    expect(sink.request).toHaveBeenCalledWith(
      expect.objectContaining({ title }),
      expect.anything(),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'approvalRequested',
        request: expect.objectContaining({ title }),
      }),
    );
    expect(replies[0]?.result).toEqual(ALLOW);
    await session.close();
  });

  it('keeps the yolo short-cut of a built-in profile', async () => {
    const replies: FakeAcpMessage[] = [];
    const { agent, sink, open } = chat(copilotAcpProfile);
    asksPermission(agent, replies);
    const session = await open({ profile: 'copilot' });
    const events = await runTurn(session, 'go');
    expect(sink.request).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === 'approvalRequested')).toBe(
      false,
    );
    expect(replies[0]?.result).toEqual(ALLOW);
    await session.close();
  });

  it('gives the secret to the child only, and redacts it in stderr lines and JSON-RPC errors', async () => {
    const { agent, logger, spawns, open } = chat(
      createCustomAcpProfile(entry(), { secretEnv: { MY_TOKEN: SECRET } }),
    );
    agent.handle('session/prompt', () => {
      spawns[0].onStderrLine?.(`MY_TOKEN=${SECRET}`);
      return {
        error: {
          code: -32603,
          message: `failed with ${SECRET}`,
          data: { message: `env MY_TOKEN=${SECRET}` },
        },
      };
    });
    const session = await open();
    expect(spawns).toHaveLength(1);
    expect(spawns[0]).toMatchObject({
      command: '/opt/my-agent',
      args: ['serve', '--acp', 'a b; echo $HOME'],
      env: { PATH: '/bin', MODE: 'plain', MY_TOKEN: SECRET },
    });
    const events = await runTurn(session, 'go');

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'diagnostic',
        line: 'MY_TOKEN=[redacted]',
      }),
    );
    expect(events.some((event) => event.type === 'error')).toBe(true);
    expectNoSecret(JSON.stringify(events));
    expect(logText(logger)).toContain('ACP request failed');
    expectNoSecret(logText(logger));
    await session.close();
  });
});

describe('a permission request without an approval sink', () => {
  async function answer(
    profile: AcpVendorProfile,
    options?: readonly unknown[],
  ): Promise<{ reply: unknown; infos: string[] }> {
    const agent = createAgent();
    const replies: FakeAcpMessage[] = [];
    asksPermission(agent, replies, options);
    const abort = new AbortController();
    const infos: string[] = [];
    const session = createAcpSession({
      profile,
      options: {
        workingDirectory: process.cwd(),
        permission: 'yolo',
        autoApprove: true,
        mcp: [],
      },
      command: 'agent',
      baseEnv: {},
      transportFactory: () => createFakeAcpTransport(agent),
      signal: abort.signal,
      onEvent: (event) => {
        if (event.type === 'info') infos.push(event.message);
      },
    });
    await session.start();
    await session.prompt('go');
    abort.abort();
    return { reply: replies[0]?.result, infos };
  }

  it('is refused for a custom agent, even in yolo with auto-approve', async () => {
    const profile: AcpVendorProfile = {
      ...createCustomAcpProfile(entry()),
      grantsWithoutAutoApprove: () => true,
    };
    const { reply, infos } = await answer(profile);
    expect(reply).toEqual(REJECT);
    expect(infos).toContain(
      'Refused permission for Run tests: auto-approve is off',
    );
  });

  it('is cancelled when the agent offers no reject option', async () => {
    const { reply } = await answer(createCustomAcpProfile(entry()), [
      REQUEST_OPTIONS[0],
    ]);
    expect(reply).toEqual(CANCELLED);
  });

  it('is still approved for a built-in profile', async () => {
    expect((await answer(copilotAcpProfile)).reply).toEqual(ALLOW);
  });
});
