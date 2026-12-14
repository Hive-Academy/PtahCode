import 'reflect-metadata';

// Avoid loading the CLI runtime's ESM-only workspace analysis dependencies.
jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    SDK_PTAH_CLI_REGISTRY: Symbol('registry'),
    SESSION_SPAWNER: Symbol('spawner'),
  },
}));
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createNativeSessionControls } from '../chat/codex-host/native-session-controls';
import { ConfigRpcHandlers } from '../handlers/config-rpc.handlers';
import { AgentRpcHandlers } from '../handlers/agent-rpc.handlers';
import { PermissionTransitionGuard, runWithRpcSource } from './index';

it('keeps setConfigQueue outside the guard and native apply and persistence inside it', async () => {
  const logger = createMockLogger();
  const guard = new PermissionTransitionGuard(logger);
  const serialize = jest.spyOn(guard, 'serialize');
  const events: string[] = [];
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const controls = createNativeSessionControls({
    store: {
      readGlobal: jest.fn(),
      writeGlobal: async (key) => {
        events.push(key);
        await wait;
      },
      readSecret: jest.fn(),
      writeSecret: jest.fn(),
      deleteSecret: jest.fn(),
      watchGlobal: jest.fn(),
      watchSecret: jest.fn(),
      flushSync: jest.fn(),
    },
    appScope: 'app.electron',
    settings: () => ({
      workspacePath: '/project',
      authKey: 'thirdParty.openai-codex',
      model: 'gpt-5',
      effort: 'low',
      permissionLevel: 'ask',
    }),
    adapter: {
      getSessionToken: jest.fn().mockReturnValue('token'),
      setSessionModel: jest.fn(),
      setSessionEffort: jest.fn(),
      setSessionPermissionLevel: jest.fn(async () => {
        events.push('apply');
      }),
      canSendFollowUp: () => false,
      interruptCurrentTurn: jest.fn(),
      executeSlashCommand: jest.fn(),
    },
    broadcaster: { streamEventsToWebview: jest.fn() },
    tabId: () => 'tab',
  });
  const handlers = new Map<string, (params: unknown) => Promise<unknown>>();
  const rpc = {
    registerMethod: (
      key: string,
      handler: (params: unknown) => Promise<unknown>,
    ) => handlers.set(key, handler),
  };
  const workspace = {
    getConfiguration: (_: string, _key: string, fallback: unknown) => fallback,
    setConfiguration: async (_: string, key: string) => {
      events.push(key);
    },
  };
  new ConfigRpcHandlers(
    ...([
      logger,
      rpc,
      { getWithDefault: (_: string, fallback: unknown) => fallback },
      {},
      {},
      { setPermissionLevel: jest.fn(), getPermissionLevel: () => 'ask' },
      {},
      { captureException: jest.fn() },
      {},
      {},
      {},
      null,
      controls,
      null,
      {},
      null,
      guard,
      workspace,
    ] as unknown as ConstructorParameters<typeof ConfigRpcHandlers>),
  ).register();
  // The guard resolves lane defaults through each CLI manifest and fails closed
  // without one, so the fixture provides a manifest where every mode is supported.
  const support = { state: 'supported', networkModes: ['allow', 'deny'] };
  const detection = {
    getAdapter: () => ({
      capabilities: () => ({
        permissionModes: {
          ask: support,
          plan: support,
          yolo: support,
          'auto-edit': support,
        },
        networkModes: { allow: support, deny: support },
      }),
    }),
  };
  new AgentRpcHandlers(
    ...([
      logger,
      rpc,
      detection,
      {},
      {},
      {},
      workspace,
      { get: () => true },
      {},
      {},
      {},
      {},
      {},
      {},
      guard,
    ] as unknown as ConstructorParameters<typeof AgentRpcHandlers>),
  ).register();

  const toggle = handlers.get('config:autopilot-toggle');
  const set = handlers.get('agent:setConfig');
  if (!toggle || !set) throw new Error('Permission handlers missing');
  const remote = {
    kind: 'remote',
    deviceId: 'device',
    clientId: 'client',
  } as const;
  const desktop = { kind: 'desktop' } as const;
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const first = runWithRpcSource(desktop, () =>
    toggle({ enabled: true, permissionLevel: 'plan', sessionId }),
  );
  const second = runWithRpcSource(remote, () => set({ cliLaneDefaults: {} }));
  const third = runWithRpcSource(desktop, () => set({ cliLaneDefaults: {} }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  // savePermission writes the level before the flag on enable, so a reader
  // never sees `enabled: true` paired with a stale level.
  expect(events).toEqual(['apply', 'autopilot.permissionLevel']);
  expect(
    serialize.mock.calls.map(([source, method]) => [source, method]),
  ).toEqual([
    [desktop, 'config:autopilot-toggle'],
    [remote, 'agent:setConfig'],
  ]);
  resume();
  await expect(Promise.all([first, second, third])).resolves.toMatchObject([
    { permissionLevel: 'plan' },
    { success: true },
    { success: true },
  ]);
  expect(events.slice(-2)).toEqual([
    'agentOrchestration.cliLaneDefaults',
    'agentOrchestration.cliLaneDefaults',
  ]);
  expect(serialize.mock.calls[2][0]).toBe(desktop);
});
