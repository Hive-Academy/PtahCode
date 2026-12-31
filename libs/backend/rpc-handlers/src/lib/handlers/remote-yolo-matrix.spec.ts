import 'reflect-metadata';

// Avoid loading the CLI runtime's ESM-only workspace analysis dependencies.
jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    SDK_PTAH_CLI_REGISTRY: Symbol('registry'),
    SESSION_SPAWNER: Symbol('spawner'),
  },
}));
import { createMockLogger } from '@ptah-extension/shared/testing';
import { AgentRpcHandlers } from './agent-rpc.handlers';
import { ChatRpcHandlers } from './chat-rpc.handlers';
import { ConfigRpcHandlers } from './config-rpc.handlers';
import { SettingsRpcHandlers } from './settings-rpc.handlers';
import {
  clientIdReference,
  PermissionTransitionGuard,
  runWithRpcSource,
  type RpcSource,
} from '../remote-access';

const id = 'abcdefab-1234-4567-8abc-abcdefabcdef';
const enabled = 'autopilot.enabled';
const level = 'autopilot.permissionLevel';
const legacy = 'agentOrchestration.codexSandboxMode';
const defaults = 'agentOrchestration.cliLaneDefaults';
const danger = 'danger-full-access';
const lower = 'workspace-write-network';
const toggle = 'config:autopilot-toggle';
const agent = 'agent:setConfig';
const setting = 'settings:set';
const desktop = { kind: 'desktop' } as const;
const remote = {
  kind: 'remote',
  deviceId: 'device',
  clientId: 'client',
} as const;

function harness(
  initial: Record<string, unknown> = {},
  live = 'ask',
  codexYoloNetworks = ['allow'],
) {
  const data = new Map(Object.entries(initial));
  const logger = createMockLogger();
  const methods = new Map<string, (params: unknown) => Promise<unknown>>();
  const rpc = {
    registerMethod: (key: string, fn: (params: unknown) => Promise<unknown>) =>
      methods.set(key, fn),
  };
  const call = (source: RpcSource, key: string, params: unknown) =>
    runWithRpcSource(source, () => {
      const method = methods.get(key);
      if (!method) throw new Error(key);
      return method(params);
    });
  const guard = new PermissionTransitionGuard(logger);
  const sentry = { captureException: jest.fn() };
  const write = jest.fn(async (key: string, value: unknown) => {
    data.set(key, value);
  });
  const read = (key: string, fallback: unknown) =>
    data.has(key) ? data.get(key) : fallback;
  const workspace = {
    getConfiguration: (_: string, key: string, fallback: unknown) =>
      read(key, fallback),
    setConfiguration: (_: string, key: string, value: unknown) =>
      write(key, value),
  };
  const support = { state: 'supported', networkModes: ['allow', 'deny'] };
  const detection = {
    getAdapter: (cli: string) => ({
      capabilities: () => ({
        permissionModes: {
          ask: support,
          plan: support,
          yolo:
            cli === 'codex'
              ? { ...support, networkModes: codexYoloNetworks }
              : support,
          'auto-edit': support,
        },
        networkModes: { allow: support, deny: support },
      }),
    }),
  };
  const session = { permissionLevel: live };
  let sdk = 'ask';
  const permission = {
    getPermissionLevel: () => sdk,
    setPermissionLevel: jest.fn((value: string) => {
      sdk = value;
    }),
    handleResponse: jest.fn(() => true),
    applyExternalCallerAccess: jest.fn(),
  };
  const model = jest.fn();
  const adapter = { getActiveSessionIds: jest.fn(() => [id]) };
  const controls = {
    setPermission: jest.fn(
      async (
        _: string,
        value: string,
        options: { autopilot: { enabled: boolean; permissionLevel: string } },
      ) => {
        session.permissionLevel = value;
        await write(enabled, options.autopilot.enabled);
        await write(level, options.autopilot.permissionLevel);
      },
    ),
  };
  new ConfigRpcHandlers(
    ...([
      logger,
      rpc,
      { getWithDefault: read, set: write },
      adapter,
      {},
      permission,
      {},
      sentry,
      { selectedModel: { set: model } },
      {},
      {},
      { find: () => session },
      controls,
      null,
      {},
      null,
      guard,
      workspace,
    ] as unknown as ConstructorParameters<typeof ConfigRpcHandlers>),
  ).register();
  permission.setPermissionLevel.mockClear();
  new SettingsRpcHandlers(
    ...([
      logger,
      rpc,
      {},
      {},
      {},
      {},
      workspace,
      {},
      guard,
      detection,
    ] as unknown as ConstructorParameters<typeof SettingsRpcHandlers>),
  ).register();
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
      { isRegistered: () => true, resolve: () => permission },
      {},
      {},
      {},
      {},
      guard,
    ] as unknown as ConstructorParameters<typeof AgentRpcHandlers>),
  ).register();
  const continueSession = jest.fn(async () => ({
    success: true,
    permissionLevel: session.permissionLevel,
  }));
  new ChatRpcHandlers(
    ...([
      logger,
      rpc,
      sentry,
      {},
      {},
      { continueSession },
      {},
      {},
      permission,
      {},
      null,
      null,
      null,
      undefined,
      undefined,
      { route: jest.fn().mockResolvedValue({ kind: 'ordinary' }) },
    ] as unknown as ConstructorParameters<typeof ChatRpcHandlers>),
  ).register();
  function unchanged() {
    expect(write).not.toHaveBeenCalled();
    expect(Object.fromEntries(data)).toEqual(initial);
    expect(controls.setPermission).not.toHaveBeenCalled();
    expect(permission.setPermissionLevel).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
    expect(sentry.captureException).not.toHaveBeenCalled();
  }
  return {
    call,
    unchanged,
    data,
    model,
    permission,
    logger,
    adapter,
    session,
    continueSession,
  };
}

type Selection = [
  string,
  string,
  Record<string, unknown>,
  Record<string, unknown>,
];
const selection = { enabled: true, permissionLevel: 'yolo' };
const saved = { [enabled]: true, [level]: 'yolo' };
const off = { [enabled]: false, [level]: 'yolo' };
const selections: Selection[] = [
  ['1 explicit live session', toggle, { ...selection, sessionId: id }, saved],
  ['1 saved only', toggle, { ...selection, sessionId: null }, {}],
  ['1 most recent session', toggle, selection, saved],
  ['1 disabled saved level', toggle, { ...selection, enabled: false }, {}],
  [
    '2 level while off',
    setting,
    { key: level, value: 'yolo' },
    { [enabled]: false },
  ],
  [
    '2 level while on',
    setting,
    { key: level, value: 'yolo' },
    { [enabled]: true, [level]: 'ask' },
  ],
  ['3 reactivation', setting, { key: enabled, value: true }, off],
  [
    '3 reactivation via model',
    'config:model-set',
    { model: 'new', autopilot: true },
    off,
  ],
  ['4 legacy', agent, { codexSandboxMode: danger }, { [legacy]: lower }],
  [
    '5 codex from auto-edit',
    agent,
    { cliLaneDefaults: { codex: { permission: 'yolo' } } },
    { [defaults]: { codex: { permission: 'auto-edit' } } },
  ],
  [
    '5 other CLI from ask',
    agent,
    { cliLaneDefaults: { claude: { permission: 'yolo' } } },
    { [defaults]: { claude: { permission: 'ask' } } },
  ],
  [
    '5 codex from network deny to explicit yolo',
    agent,
    { cliLaneDefaults: { codex: { permission: 'yolo', network: 'allow' } } },
    { [defaults]: { codex: { network: 'deny' } } },
  ],
  [
    '5 codex row sandbox from network allow to explicit yolo',
    agent,
    { cliLaneDefaults: { codex: { permission: 'yolo' } } },
    { [defaults]: { codex: { network: 'allow' } } },
  ],
  [
    '5 codex lane escalation by network change alone',
    agent,
    { cliLaneDefaults: { codex: { network: 'allow' } } },
    { [defaults]: { codex: { network: 'deny' } } },
  ],
  [
    '6 mixed',
    agent,
    {
      codexSandboxMode: lower,
      cliLaneDefaults: { claude: { permission: 'yolo' } },
      codexReasoningEffort: 'high',
    },
    { [legacy]: danger, [defaults]: { claude: { permission: 'ask' } } },
  ],
  ['7 legacy', setting, { key: legacy, value: danger }, { [legacy]: lower }],
  [
    '7 row',
    setting,
    { key: defaults, value: { codex: { permission: 'yolo' } } },
    { [legacy]: lower },
  ],
  [
    '7 replacing a network-only Codex row with yolo',
    setting,
    { key: defaults, value: { codex: { permission: 'yolo' } } },
    { [defaults]: { codex: { network: 'deny' } } },
  ],
  [
    '7 deletion reveals legacy',
    setting,
    { key: defaults, value: {} },
    { [legacy]: danger, [defaults]: { codex: { permission: 'ask' } } },
  ],
];

describe.each([desktop, remote])('$kind permission changes', (source) => {
  it.each(selections)('%s', async (_, method, params, initial) => {
    const h = harness(initial);
    const result = h.call(source, method, params);
    await expect(result).resolves.toMatchObject(
      method === toggle
        ? { enabled: params['enabled'], permissionLevel: 'yolo' }
        : { success: true },
    );
    if (method === setting)
      expect(h.data.get(String(params['key']))).toEqual(params['value']);
    if (method === toggle) {
      expect(h.data.get(level)).toBe('yolo');
      expect(h.data.get(enabled)).toBe(params['enabled']);
      const live = params['enabled'] ? 'yolo' : 'ask';
      expect(h.permission.getPermissionLevel()).toBe(live);
      expect(h.session.permissionLevel).toBe(
        params['sessionId'] === null ? 'ask' : live,
      );
    }
    if (params['codexSandboxMode'])
      expect(h.data.get(legacy)).toBe(params['codexSandboxMode']);
    if (method === agent)
      expect(h.data.get(defaults)).toMatchObject(
        params['cliLaneDefaults'] ?? {
          codex: expect.objectContaining({ permission: 'yolo' }),
        },
      );
    if (method === 'config:model-set') {
      expect(h.model).toHaveBeenCalled();
      expect(h.data.get(enabled)).toBe(true);
    }
    if (method === toggle && !('sessionId' in params))
      expect(h.adapter.getActiveSessionIds).toHaveBeenCalledTimes(1);
  });
  it.each([
    {
      name: 'clearing a desktop-lowered Codex sandbox',
      initial: { [legacy]: lower },
      method: agent,
      params: { cliLaneDefaults: { codex: null } },
      rows: {},
    },
    {
      name: 'clearing the Claude permission',
      initial: { [defaults]: { claude: { permission: 'ask' } } },
      method: agent,
      params: { cliLaneDefaults: { claude: { permission: null } } },
      rows: { claude: {} },
    },
    {
      name: 'replacing the Claude defaults with an empty map',
      initial: { [defaults]: { claude: { permission: 'ask' } } },
      method: setting,
      params: { key: defaults, value: {} },
      rows: {},
    },
  ])('$name', async ({ initial, method, params, rows }) => {
    const h = harness(initial);
    const result = h.call(source, method, params);
    await expect(result).resolves.toMatchObject({ success: true });
    expect(h.data.get(defaults)).toEqual(rows);
    expect(h.data.get(legacy)).toBeUndefined();
  });
  it.each([
    ['5 codex', 'codex'],
    ['5 other CLI', 'claude'],
  ])('%s accepts explicit yolo when already effective', async (_, cli) => {
    const h = harness({});
    const cliLaneDefaults = { [cli]: { permission: 'yolo' } };
    await expect(
      h.call(source, agent, { cliLaneDefaults }),
    ).resolves.toMatchObject({ success: true });
    expect(h.data.get(defaults)).toEqual(cliLaneDefaults);
  });
  it('allows clearing auto-edit when Codex network deny still resolves to auto-edit', async () => {
    const h = harness({
      [defaults]: { codex: { permission: 'auto-edit', network: 'deny' } },
    });
    await expect(
      h.call(source, agent, {
        cliLaneDefaults: { codex: { permission: null } },
      }),
    ).resolves.toMatchObject({ success: true });
    expect(h.data.get(defaults)).toEqual({ codex: { network: 'deny' } });
    expect(h.data.get(legacy)).toBe('workspace-write-no-network');
  });
  it('allows clearing an already effective yolo selection', async () => {
    const h = harness({ [legacy]: danger });
    await expect(
      h.call(source, agent, { cliLaneDefaults: { codex: null } }),
    ).resolves.toMatchObject({ success: true });
    expect(h.data.get(legacy)).toBeUndefined();
  });
  it('4 accepts a lower legacy mode', async () => {
    const h = harness({ [legacy]: danger });
    await expect(
      h.call(source, agent, { codexSandboxMode: lower }),
    ).resolves.toMatchObject({ success: true });
    expect(h.data.get(legacy)).toBe(lower);
  });
  it('4 applies a Codex patch after the legacy mode', async () => {
    const h = harness();
    await expect(
      h.call(source, agent, {
        codexSandboxMode: danger,
        cliLaneDefaults: { codex: { permission: 'auto-edit' } },
      }),
    ).resolves.toMatchObject({ success: true });
    expect(h.data.get(legacy)).toBe(lower);
  });
  it.each([setting, agent])(
    '%s raises a lowered chat sandbox with a saved Codex row',
    async (method) => {
      const rows = { codex: { permission: 'auto-edit', network: 'allow' } };
      const h = harness({ [defaults]: rows, [legacy]: lower });
      const params =
        method === setting
          ? { key: legacy, value: danger }
          : { cliLaneDefaults: { codex: { permission: 'yolo' } } };
      const result = h.call(source, method, params);
      await expect(result).resolves.toMatchObject({ success: true });
      expect(h.data.get(legacy)).toBe(danger);
      expect(h.data.get(defaults)).toEqual(
        method === setting
          ? rows
          : { codex: { permission: 'yolo', network: 'allow' } },
      );
    },
  );
  it('7 preserves the saved Codex row when chat already defaults to full access', async () => {
    const rows = { codex: { permission: 'ask' } };
    const h = harness({ [defaults]: rows });
    await expect(
      h.call(source, setting, { key: legacy, value: danger }),
    ).resolves.toMatchObject({ success: true });
    expect(h.data.get(defaults)).toEqual(rows);
    expect(h.data.get(legacy)).toBe(danger);
  });
  it('8 preserves an existing yolo selection on a network patch', async () => {
    // This parity case uses an adapter that supports yolo with either network.
    const h = harness(
      { [defaults]: { codex: { permission: 'yolo' } } },
      'ask',
      ['allow', 'deny'],
    );
    await expect(
      h.call(source, agent, {
        cliLaneDefaults: { codex: { network: 'deny' } },
      }),
    ).resolves.toMatchObject({ success: true });
    expect(h.data.get(defaults)).toEqual({
      codex: { permission: 'yolo', network: 'deny' },
    });
  });
  it('9 lets chat continue in a session the desktop set to yolo', async () => {
    const h = harness();
    await h.call(desktop, toggle, { ...selection, sessionId: id });
    const params = { sessionId: id, tabId: id, prompt: 'continue' };
    await expect(h.call(source, 'chat:continue', params)).resolves.toEqual({
      success: true,
      permissionLevel: 'yolo',
    });
    expect(h.continueSession).toHaveBeenCalledWith(params);
  });
});

it('refuses an unsupported saved pair before a remote replacement writes', async () => {
  const h = harness({
    [defaults]: { codex: { permission: 'yolo', network: 'deny' } },
  });
  await expect(
    h.call(remote, setting, { key: defaults, value: {} }),
  ).rejects.toMatchObject({
    errorCode: 'REMOTE_FORBIDDEN',
  });
  h.unchanged();
});

it('checks the live SDK level independently', async () => {
  const h = harness(saved, 'yolo');
  h.permission.setPermissionLevel('ask');
  h.permission.setPermissionLevel.mockClear();
  await expect(h.call(remote, toggle, selection)).resolves.toMatchObject(
    selection,
  );
  expect(h.permission.getPermissionLevel()).toBe('yolo');
});

it.each([
  [toggle, { enabled: 'yes', permissionLevel: 'ask' }],
  [toggle, { enabled: true, permissionLevel: 'bad' }],
  [setting, { key: enabled, value: 1 }],
  [setting, { key: legacy, value: 'bad' }],
  [setting, { key: defaults, value: { codex: { extra: true } } }],
  [
    agent,
    {
      cliLaneDefaults: { codex: { extra: true } },
      codexReasoningEffort: 'high',
    },
  ],
  [agent, { codexSandboxMode: 'bad' }],
] as const)('refuses malformed remote %s %j', async (method, params) => {
  const h = harness();
  await expect(h.call(remote, method, params)).rejects.toMatchObject({
    errorCode: 'REMOTE_FORBIDDEN',
  });
  h.unchanged();
});

it('matches the original answer id but logs only its reference and source', async () => {
  const h = harness();
  await expect(
    h.call(remote, 'agent:permissionResponse', {
      requestId: id,
      decision: 'allow',
      reason: 'secret',
    }),
  ).resolves.toEqual({ success: true });
  expect(h.permission.handleResponse).toHaveBeenCalledWith(
    id,
    expect.objectContaining({ id }),
    'remote',
  );
  expect(h.logger.debug).toHaveBeenCalledWith(
    'RPC: agent:permissionResponse called',
    { requestId: clientIdReference(id), source: 'device' },
  );
  expect(JSON.stringify(h.logger.debug.mock.calls)).not.toMatch(
    /1234-4567|secret|"allow"/,
  );
});

for (const source of [remote, desktop]) {
  it(`accepts auto-approve and persists MCP access for ${source.kind}`, async () => {
    const h = harness();
    for (const codexAutoApprove of [true, false]) {
      for (const mcpExternalCallerAccess of ['full', 'read-only']) {
        expect(
          await h.call(source, agent, {
            codexAutoApprove,
            mcpExternalCallerAccess,
          }),
        ).toEqual({ success: true });
        // The handler has never written this field, for any source.
        expect(h.data.has('agentOrchestration.codexAutoApprove')).toBe(false);
        expect(h.data.get('mcp.externalCallerAccess')).toBe(
          mcpExternalCallerAccess,
        );
        expect(h.permission.applyExternalCallerAccess).toHaveBeenLastCalledWith(
          mcpExternalCallerAccess,
        );
      }
    }
  });
}

it.each([true, false])(
  'persists remote auto-approve %s through settings:set',
  async (value) => {
    const key = 'agentOrchestration.codexAutoApprove';
    const h = harness({ [key]: !value });
    await expect(h.call(remote, setting, { key, value })).resolves.toEqual({
      success: true,
    });
    expect(h.data.get(key)).toBe(value);
  },
);

it('applies a device MCP access downgrade to live bindings through agent:setConfig', async () => {
  const h = harness({ 'mcp.externalCallerAccess': 'full' });
  expect(
    await h.call(remote, agent, { mcpExternalCallerAccess: 'read-only' }),
  ).toEqual({ success: true });
  expect(h.data.get('mcp.externalCallerAccess')).toBe('read-only');
  expect(h.permission.applyExternalCallerAccess).toHaveBeenCalledTimes(1);
  expect(h.permission.applyExternalCallerAccess).toHaveBeenCalledWith(
    'read-only',
  );
});
