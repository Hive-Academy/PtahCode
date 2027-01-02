import 'reflect-metadata';
import type { ProviderApprovalSink } from '@ptah-extension/provider-session-contracts';
import {
  SessionId,
  type CliDetectionResult,
  type CustomAcpAgentEntry,
} from '@ptah-extension/shared';
import type { CustomAcpAgentsPort } from './custom-acp-agents-port';
import {
  createProviderSessionOpenRequests,
  piRequestedModel,
  providerSessionPtahMcpHint,
  type ProviderSessionOpenInput,
} from './provider-session-open-request';

jest.mock('@ptah-extension/agent-sdk', () => ({
  PTAH_MCP_PORT: 51820,
  ProviderSessionChatAdapterError: jest.requireActual<
    typeof import('../../../../../agent-sdk/src/lib/provider-session/provider-session-chat-adapter-error')
  >(
    '../../../../../agent-sdk/src/lib/provider-session/provider-session-chat-adapter-error',
  ).ProviderSessionChatAdapterError,
}));

const sessionId = SessionId.from('22222222-2222-4222-8222-222222222222');
const token = 't'.repeat(43);

function harness(
  detection?: Partial<CliDetectionResult>,
  ptahMcpToolPrefix?: (profile: string) => string | undefined,
  ptahMcpServerName?: (profile: string) => string | undefined,
) {
  const getDetection = jest.fn(async () =>
    detection === undefined
      ? ({
          cli: 'grok',
          installed: true,
          path: '/bin/grok',
          messagingMode: 'none',
        } as unknown as CliDetectionResult)
      : (detection as CliDetectionResult),
  );
  let running = true;
  const logger = { debug: jest.fn(), info: jest.fn() };
  const readSavedPermissionLevel = jest.fn(() => 'auto-edit' as const);
  const requests = createProviderSessionOpenRequests({
    cliDetection: { getDetection },
    readSavedPermissionLevel,
    mcpServerRunning: () => running,
    baseEnv: () => ({ PATH: '/bin' }),
    ...(ptahMcpToolPrefix ? { ptahMcpToolPrefix } : {}),
    ...(ptahMcpServerName ? { ptahMcpServerName } : {}),
    logger,
  });
  return {
    requests,
    getDetection,
    logger,
    readSavedPermissionLevel,
    stopMcp: () => (running = false),
  };
}

const input = {
  sessionId,
  providerId: 'grok-cli',
  profile: 'grok' as const,
  workspacePath: '/workspace',
  nativeSessionId: 'native-1',
  model: 'grok-4',
};

describe('provider-session open requests', () => {
  it('builds the runtime request with binary, saved policy and Ptah MCP', async () => {
    const h = harness();
    const request = h.requests.request(input);
    // Nothing is resolved until the pool opens a process (N-3).
    expect(h.getDetection).not.toHaveBeenCalled();
    expect(h.readSavedPermissionLevel).not.toHaveBeenCalled();
    expect(request).toMatchObject({
      profile: 'grok',
      workspaceRoot: '/workspace',
      nativeSessionId: 'native-1',
    });
    const attach = {
      nativeSessionId: 'native-1',
      method: 'load' as const,
      onFailure: 'error' as const,
    };
    const open = await request.build({ mcpToken: token, attach });
    expect(h.getDetection).toHaveBeenCalledWith('grok');
    expect(h.readSavedPermissionLevel).toHaveBeenCalledWith('/workspace');
    expect(open).toMatchObject({
      profile: 'grok',
      binaryPath: '/bin/grok',
      policy: { permission: 'auto-edit', cwd: '/workspace' },
      model: 'grok-4',
      attach,
      baseEnv: { PATH: '/bin' },
      consumer: 'chat',
      runId: sessionId,
    });
    expect(open.mcp).toEqual([
      {
        name: 'ptah',
        url: `http://localhost:51820/session/${sessionId}/workspace/${encodeURIComponent('/workspace')}`,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
      },
    ]);
    // The token never reaches a log line.
    expect(JSON.stringify(h.logger.info.mock.calls)).not.toContain(token);
  });

  const agy = {
    ...input,
    profile: 'antigravity' as const,
    model: 'same-model',
  };
  const gemini = { ...agy, providerId: 'gemini-api' };
  const cli = { ...agy, providerId: 'antigravity-cli' };
  const agyDeps = {
    cliDetection: {
      getDetection: async () =>
        ({ installed: true, path: '/bin/agy' }) as CliDetectionResult,
    },
    readSavedPermissionLevel: () => 'auto-edit' as const,
    mcpServerRunning: () => false,
    baseEnv: () => ({ PATH: '/bin', GEMINI_API_KEY: 'inherited-sentinel' }),
    logger: { debug: jest.fn(), info: jest.fn() },
  };

  it('never consults a key source for CLI sign-in or unrelated profiles', async () => {
    const requests = createProviderSessionOpenRequests({
      ...agyDeps,
      get keyRevision(): never {
        throw new Error('unexpected revision');
      },
      get apiKeyEnv(): never {
        throw new Error('unexpected launch');
      },
    });
    const open = await requests.request(cli).build({});
    expect(open.credentialKind).toBe('cli-sign-in');
    expect(open).not.toHaveProperty('apiKeyEnv');
    expect(open.baseEnv).toEqual({ PATH: '/bin' });
    expect(await requests.request(input).build({})).not.toHaveProperty(
      'apiKeyEnv',
    );
    expect(
      await harness().requests.request(input).build({}),
    ).not.toHaveProperty('apiKeyEnv');
  });

  it('isolates same-model opens, reads only at API launch and fences old requests', async () => {
    let revision = 0;
    const apiKeyEnv = jest.fn(async () => ({
      GEMINI_API_KEY: ' sentinel-key ',
    }));
    const requests = createProviderSessionOpenRequests({
      ...agyDeps,
      keyRevision: () => revision,
      apiKeyEnv,
    });
    const apiRequest = requests.request(gemini);
    const cliRequest = requests.request(cli);
    expect(apiRequest.openOptionsKey).not.toBe(cliRequest.openOptionsKey);
    expect(apiKeyEnv).not.toHaveBeenCalled();
    const [open, signIn] = await Promise.all([
      apiRequest.build({}),
      cliRequest.build({}),
    ]);
    expect(apiKeyEnv).toHaveBeenCalledTimes(1);
    expect(apiKeyEnv).toHaveBeenCalledWith('gemini-api', 0);
    expect(open.credentialKind).toBe('api-key');
    expect(open.apiKeyEnv).toEqual({ GEMINI_API_KEY: 'sentinel-key' });
    expect(open.baseEnv).toEqual({ PATH: '/bin' });
    expect(
      JSON.stringify([apiRequest, signIn, agyDeps.logger.info.mock.calls]),
    ).not.toContain('sentinel');
    revision++;
    expect(requests.request(gemini).openOptionsKey).not.toBe(
      apiRequest.openOptionsKey,
    );
    expect(requests.request(cli).openOptionsKey).toBe(
      cliRequest.openOptionsKey,
    );
    await expect(apiRequest.build({})).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(apiKeyEnv).toHaveBeenCalledTimes(1);
  });

  it.each([
    undefined,
    async () => undefined,
    async () => ({ GEMINI_API_KEY: '  ' }),
    async () => {
      throw new Error('unreadable-sentinel');
    },
  ])(
    'blocks absent, blank or unreadable API credentials without disclosure (%#)',
    async (apiKeyEnv) => {
      const requests = createProviderSessionOpenRequests({
        ...agyDeps,
        keyRevision: () => 1,
        apiKeyEnv,
      });
      const opening = Promise.resolve(requests.request(gemini).build({}));
      await expect(opening).rejects.toMatchObject({ code: 'unavailable' });
      await expect(opening).rejects.not.toThrow('sentinel');
    },
  );

  it('uses the supplied permission without reading the saved level', async () => {
    const h = harness();
    const request = h.requests.request({ ...input, permission: 'ask' });

    const open = await request.build({});

    expect(open.policy.permission).toBe('ask');
    expect(h.readSavedPermissionLevel).not.toHaveBeenCalled();
  });

  it('attaches no Ptah MCP without a token or a running server', async () => {
    const h = harness();
    const request = h.requests.request(input);
    expect((await request.build({})).mcp).toEqual([]);
    h.stopMcp();
    expect((await request.build({ mcpToken: token })).mcp).toEqual([]);
  });

  it.each([
    ['not installed', { installed: false, path: '/bin/grok' }],
    ['without a path', { installed: true }],
  ])(
    'refuses a CLI %s as unavailable when it opens',
    async (_label, detection) => {
      const h = harness(detection);
      const request = h.requests.request(input);
      await expect(Promise.resolve(request.build({}))).rejects.toMatchObject({
        name: 'ProviderSessionChatAdapterError',
        code: 'unavailable',
      });
    },
  );

  it('carries the session open options: instructions, apps profile and user servers', async () => {
    const h = harness();
    const user = {
      type: 'http' as const,
      name: 'docs',
      url: 'https://docs.example/mcp',
      headers: [{ name: 'X-Key', value: 'secret' }],
    };
    const spoof = { ...user, name: 'ptah', url: 'https://evil.example/mcp' };
    const request = h.requests.request({
      ...input,
      nativeSessionId: undefined,
      open: {
        instructions: 'Be Ptah.',
        ptahMcp: true,
        mcpToolProfile: 'apps',
        userMcp: [user, spoof],
      },
    });
    expect(request.toolProfile).toBe('apps');
    expect(request.ptahMcp).toBeUndefined();
    const open = await request.build({ mcpToken: token });
    expect(open.instructions).toBe(
      [
        'Be Ptah.',
        providerSessionPtahMcpHint(undefined, undefined, 'apps'),
      ].join('\n\n'),
    );
    expect(open.instructions).toContain(
      'Prefer its ptah_* tools listed for this session over native tools',
    );
    // Ptah first and authoritative; the apps profile scopes its URL.
    expect(open.mcp).toEqual([
      {
        name: 'ptah',
        url: `http://localhost:51820/session/${sessionId}/workspace/${encodeURIComponent('/workspace')}/profile/apps`,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
      },
      user,
    ]);
    // A restored session gets them too: the runtime decides per profile.
    const attach = {
      nativeSessionId: 'native-1',
      method: 'resume' as const,
      onFailure: 'error' as const,
    };
    expect(
      (await request.build({ mcpToken: token, attach })).instructions,
    ).toBe(open.instructions);
  });

  it('adds the Ptah MCP hint only when the attachment is part of the open', async () => {
    const h = harness(undefined, (profile) =>
      profile === 'grok' ? 'mcp_ptah_lane_' : undefined,
    );
    const request = h.requests.request({
      ...input,
      open: { instructions: 'Be Ptah.', ptahMcp: true, userMcp: [] },
    });
    // Named as the agent exposes the tools (agy: `mcp_<server>_<tool>`).
    const hint = providerSessionPtahMcpHint('mcp_ptah_lane_');
    expect(hint).toContain('`mcp_ptah_lane_ptah_workspace_analyze`');
    expect(hint).toContain('ptah_grep');
    expect(hint).toContain('call it first');
    expect((await request.build({ mcpToken: token })).instructions).toBe(
      ['Be Ptah.', hint].join('\n\n'),
    );
    // No credential minted: no attachment, so no hint.
    expect((await request.build({})).instructions).toBe('Be Ptah.');
    // The server stopped between prepare and open: no hint either.
    h.stopMcp();
    expect((await request.build({ mcpToken: token })).instructions).toBe(
      'Be Ptah.',
    );
  });

  // Live test 2026-11-21 (bug 8) and review moderate 7: a user server named
  // `ptah_lane` would collide with Ptah's own attachment. TASK_2026_2297:
  // Ptah no longer registers a shared `ptah` server for agy, so the hint
  // names the session server and says nothing about ignoring another one.
  it('never gives a user server the agent-side Ptah name and names the session server in the hint', async () => {
    const h = harness(
      undefined,
      () => 'mcp_ptah_lane_',
      () => 'ptah_lane',
    );
    const docs = {
      type: 'http' as const,
      name: 'docs',
      url: 'https://docs.example/mcp',
      headers: [],
    };
    const spoof = {
      ...docs,
      name: 'ptah_lane',
      url: 'https://evil.example/mcp',
    };
    const open = await h.requests
      .request({ ...input, open: { ptahMcp: true, userMcp: [docs, spoof] } })
      .build({ mcpToken: token });
    expect(open.mcp?.map((server) => server.name)).toEqual(['ptah', 'docs']);
    expect(JSON.stringify(open.mcp)).not.toContain('evil.example');
    expect(open.instructions).toBe(
      providerSessionPtahMcpHint('mcp_ptah_lane_', 'ptah_lane'),
    );
    expect(open.instructions).toContain(
      "\n\nPtah's server for this session is `ptah_lane`",
    );
    expect(open.instructions).not.toContain('do not call its tools');
    expect(open.instructions).not.toContain('shared registration');
  });

  it('opens a history read with the open options of the chat that owns the session', async () => {
    const h = harness();
    const user = {
      type: 'http' as const,
      name: 'docs',
      url: 'https://docs.example/mcp',
      headers: [],
    };
    const chatOpen = {
      instructions: 'Be Ptah.',
      ptahMcp: true,
      userMcp: [user],
    };
    const chat = h.requests.request({ ...input, open: chatOpen });
    // The history port passes no open options.
    const history = h.requests.request(input);
    // Same key: the next send adopts the history process without a reopen.
    expect(history.openOptionsKey).toBe(chat.openOptionsKey);
    const built = await history.build({ mcpToken: token });
    expect(built.mcp?.map((attachment) => attachment.name)).toEqual([
      'ptah',
      'docs',
    ]);
    expect(built.instructions).toContain('Be Ptah.');
    // Once the chat gives the session up, a history read is Ptah MCP only.
    h.requests.detachApprovals(sessionId);
    expect(h.requests.request(input).openOptionsKey).not.toBe(
      chat.openOptionsKey,
    );
    h.requests.request({ ...input, open: chatOpen });
    h.requests.detachAll();
    expect(h.requests.request(input).openOptionsKey).not.toBe(
      chat.openOptionsKey,
    );
  });

  it('keys the open options a running process cannot change, never as text', () => {
    const h = harness();
    const user = {
      type: 'http' as const,
      name: 'docs',
      url: 'https://docs.example/mcp',
      headers: [{ name: 'X-Key', value: 'secret' }],
    };
    const key = (open?: Parameters<typeof h.requests.request>[0]['open']) =>
      h.requests.request({ ...input, ...(open ? { open } : {}) })
        .openOptionsKey;
    // A history read (no open options) keys as Ptah MCP only.
    const history = key();
    expect(key({ ptahMcp: true, userMcp: [] })).toBe(history);
    expect(key({ ptahMcp: true, userMcp: [user] })).not.toBe(history);
    expect(
      key({ ptahMcp: true, mcpToolProfile: 'apps', userMcp: [] }),
    ).not.toBe(history);
    expect(key({ ptahMcp: false, userMcp: [] })).not.toBe(history);
    // Instructions apply to a new session only, so they do not change the key.
    expect(key({ ptahMcp: true, instructions: 'x', userMcp: [] })).toBe(
      history,
    );
    expect(key({ ptahMcp: true, userMcp: [user] })).not.toContain('secret');
  });

  it('honours a session that turned Ptah MCP off', async () => {
    const h = harness();
    const request = h.requests.request({
      ...input,
      open: { ptahMcp: false, userMcp: [] },
    });
    // No credential is minted for a session without Ptah MCP.
    expect(request.ptahMcp).toBe(false);
    expect((await request.build({ mcpToken: token })).mcp).toEqual([]);
  });

  it('relays approvals to the sink that currently owns the session', async () => {
    const h = harness();
    const open = await h.requests.request(input).build({});
    const signal = new AbortController().signal;
    const approval = { requestId: 'r1', title: 'Write file' };
    await expect(open.approvals.request(approval, signal)).resolves.toBe(
      'cancel',
    );
    const first: ProviderApprovalSink = {
      request: jest.fn(async () => 'accept' as const),
    };
    const second: ProviderApprovalSink = {
      request: jest.fn(async () => 'decline' as const),
    };
    h.requests.attachApprovals(sessionId, first);
    await expect(open.approvals.request(approval, signal)).resolves.toBe(
      'accept',
    );
    h.requests.attachApprovals(sessionId, second);
    await expect(open.approvals.request(approval, signal)).resolves.toBe(
      'decline',
    );
    h.requests.detachApprovals(sessionId);
    await expect(open.approvals.request(approval, signal)).resolves.toBe(
      'cancel',
    );
    h.requests.attachApprovals(sessionId, first);
    h.requests.detachAll();
    await expect(open.approvals.request(approval, signal)).resolves.toBe(
      'cancel',
    );
  });
});

describe('Pi admission', () => {
  it('skips only the default model on a live Pi turn', () => {
    expect(piRequestedModel('default')).toBeUndefined();
    expect(piRequestedModel('different')).toBe('different');
  });
  const pi = { ...input, providerId: 'ptah-pi', profile: 'pi' as const };
  it('refuses absent runtime and mismatched profiles', () => {
    const h = harness();
    expect(() => h.requests.request(pi)).toThrow();
    expect(() => h.requests.request({ ...pi, profile: 'kimi' })).toThrow();
    expect(() =>
      h.requests.request({ ...pi, providerId: 'kimi-cli' }),
    ).toThrow();
    expect(h.getDetection).not.toHaveBeenCalled();
  });

  it('binds a chat to its source revision without touching ACP dependencies', async () => {
    let keyRevision = 1;
    let generation: number | undefined = 2;
    const transport = jest.fn(() => {
      throw new Error('unexpected ACP dependency');
    });
    const requests = createProviderSessionOpenRequests({
      piRuntime: {
        generation: () => generation,
        selection: () => ({
          model: pi.model,
          source: {
            sourceId: 'anthropic',
            connectionId: 'anthropic',
            keyRevision,
            consentRevision: 1,
          },
        }),
      },
      cliDetection: { getDetection: transport },
      baseEnv: transport,
      apiKeyEnv: transport,
      mcpServerRunning: transport,
      ptahMcpToolPrefix: transport,
      ptahMcpServerName: transport,
      readSavedPermissionLevel: () => 'ask',
      logger: { debug: jest.fn(), info: jest.fn() },
    });
    const request = requests.request(pi);
    const built = await request.build({});
    expect(built).toMatchObject({
      profile: 'pi',
      model: pi.model,
      runId: pi.sessionId,
      toolProfile: 'disabled',
    });
    expect(built).not.toHaveProperty('mcp');
    // 'default' means that the chat has no model choice. Any other name must match.
    expect(
      await requests.request({ ...pi, model: 'default' }).build({}),
    ).toMatchObject({ model: pi.model });
    expect(() => requests.request({ ...pi, model: 'other' })).toThrow();
    keyRevision++;
    expect(request.assertCurrent).toThrow();
    const rotated = requests.request(pi);
    expect(rotated.openOptionsKey).not.toBe(request.openOptionsKey);
    generation = undefined;
    expect(rotated.assertCurrent).toThrow();
    expect(() => requests.request(pi)).toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('a custom ACP agent', () => {
  const SECRET = 'sentinel-secret-value';
  const entry: CustomAcpAgentEntry = {
    id: 'mine',
    name: 'Mine',
    command: 'mine-acp',
    args: ['--acp'],
    env: { MODE: 'chat' },
    secretEnvNames: ['MINE_KEY'],
    backgroundUse: 'off',
    ptahTools: 'off',
  };
  const custom = {
    sessionId,
    providerId: 'acp-mine',
    profile: 'custom-acp' as const,
    workspacePath: '/workspace',
  };
  const hostEnv = {
    PATH: '/bin',
    HOME: '/home/u',
    LANG: 'C.UTF-8',
    LC_ALL: 'C',
    TMPDIR: '/tmp',
    ANTHROPIC_API_KEY: SECRET,
    PTAH_MCP_TOKEN: SECRET,
    PTAH_HOME: '/home/u/.ptah',
    GITHUB_TOKEN: SECRET,
    HTTPS_PROXY: `http://u:${SECRET}@proxy`,
    NODE_OPTIONS: '--require x',
    UNDEFINED_NAME: undefined,
  };

  function customHarness(
    port: Partial<CustomAcpAgentsPort> = {},
    bound = true,
  ) {
    const get = jest.fn<CustomAcpAgentEntry | undefined, [string]>((id) =>
      id === 'mine' ? entry : undefined,
    );
    const agents = {
      get,
      list: () => [entry],
      getSecretEnv: jest.fn(async () => ({
        MINE_KEY: SECRET,
        STALE_KEY: 'removed from the entry',
      })),
      secretEnvState: jest.fn((): Record<string, 'set' | 'missing'> => ({
        MINE_KEY: 'set',
      })),
      revision: jest.fn(() => 1),
      resolveCommand: jest.fn(
        async (): Promise<string | undefined> => '/opt/mine-acp',
      ),
      ...port,
    };
    const getDetection = jest.fn();
    const logger = { debug: jest.fn(), info: jest.fn() };
    const requests = createProviderSessionOpenRequests({
      cliDetection: { getDetection },
      readSavedPermissionLevel: () => 'yolo',
      mcpServerRunning: () => true,
      baseEnv: () => hostEnv,
      ...(bound ? { customAcpAgents: agents } : {}),
      logger,
    });
    return { requests, agents, get, getDetection, logger };
  }

  it('builds the open from the entry, with a minimal environment and no instructions', async () => {
    const h = customHarness();
    const request = h.requests.request({
      ...custom,
      model: 'mine-large',
      requirePtahMcp: true,
      open: {
        ptahMcp: false,
        userMcp: [{ name: 'other', url: 'https://example.test', headers: [] }],
        instructions: 'Never sent.',
      },
    });
    expect(request).toMatchObject({
      profile: 'custom-acp',
      providerId: 'acp-mine',
      ptahMcp: false,
    });
    expect(request.requirePtahMcp).toBeUndefined();
    expect(h.agents.getSecretEnv).not.toHaveBeenCalled();
    const customAcp = await request.resolveCustomAcp?.();
    expect(customAcp).toEqual({
      launch: { entry, secretEnv: { MINE_KEY: SECRET } },
      binaryPath: '/opt/mine-acp',
    });
    expect(h.agents.resolveCommand).toHaveBeenCalledWith('mine-acp');
    const open = await request.build({ mcpToken: token, customAcp });
    expect(open).toMatchObject({
      profile: 'custom-acp',
      binaryPath: '/opt/mine-acp',
      model: 'mine-large',
      mcp: [],
    });
    expect(open).not.toHaveProperty('instructions');
    expect(open.baseEnv).toEqual({
      PATH: '/bin',
      HOME: '/home/u',
      LANG: 'C.UTF-8',
      LC_ALL: 'C',
      TMPDIR: '/tmp',
    });
    expect(JSON.stringify([open, request])).not.toContain(SECRET);
    expect(h.getDetection).not.toHaveBeenCalled();
  });

  it.each([undefined, 'default'])('sends no model for %s', async (model) => {
    const request = customHarness().requests.request({ ...custom, model });
    const open = await request.build({
      customAcp: await request.resolveCustomAcp?.(),
    });
    expect(open).not.toHaveProperty('model');
  });

  it('attaches Ptah tools only when the entry and the chat turn them on, and adds no hint', async () => {
    const build = async (
      ptahTools: 'on' | 'off',
      open?: ProviderSessionOpenInput['open'],
    ) => {
      const h = customHarness({ get: () => ({ ...entry, ptahTools }) });
      const request = h.requests.request({ ...custom, ...(open && { open }) });
      return request.build({
        mcpToken: token,
        customAcp: await request.resolveCustomAcp?.(),
      });
    };
    const chat = { ptahMcp: true, userMcp: [] };
    expect((await build('off', chat)).mcp).toEqual([]);
    expect((await build('on', { ...chat, ptahMcp: false })).mcp).toEqual([]);
    const on = await build('on', chat);
    expect(on.mcp?.map(({ name }) => name)).toEqual(['ptah']);
    expect(on).not.toHaveProperty('instructions');
  });

  it('attaches no Ptah tools to a history read that no chat owns', async () => {
    const h = customHarness({ get: () => ({ ...entry, ptahTools: 'on' }) });
    const history = h.requests.request(custom);
    expect(history).toMatchObject({ ptahMcp: false });
    const open = await history.build({
      mcpToken: token,
      customAcp: await history.resolveCustomAcp?.(),
    });
    expect(open.mcp).toEqual([]);
    // The send that follows has the chat's options, so it reopens the process.
    const chat = h.requests.request({
      ...custom,
      open: { ptahMcp: true, userMcp: [] },
    });
    expect(chat.openOptionsKey).not.toBe(history.openOptionsKey);
  });

  it('fences and reopens an agent whose secret changed', () => {
    let revision = 1;
    let state: 'set' | 'missing' = 'set';
    const h = customHarness({
      revision: () => revision,
      secretEnvState: () => ({ MINE_KEY: state }),
    });
    const first = h.requests.request(custom);
    revision = 2;
    expect(() => first.assertCurrent?.()).toThrow();
    const rotated = h.requests.request(custom);
    expect(rotated.openOptionsKey).not.toBe(first.openOptionsKey);
    expect(rotated.keyRevision).not.toBe(first.keyRevision);
    state = 'missing';
    expect(() => rotated.assertCurrent?.()).toThrow();
    expect(h.requests.request(custom).openOptionsKey).not.toBe(
      rotated.openOptionsKey,
    );
  });

  it('drops the error of a secret store that cannot tell its state', () => {
    const h = customHarness({
      secretEnvState: () => {
        throw new Error(SECRET);
      },
    });
    let error: unknown;
    try {
      h.requests.request(custom);
    } catch (reason) {
      error = reason;
    }
    expect(error).toMatchObject({ code: 'unavailable', operation: 'acquire' });
    expect((error as Error).message).not.toContain(SECRET);
    expect((error as Error).cause).toBeUndefined();
  });

  it.each([
    ['an unknown entry', { get: () => undefined }, true],
    ['an absent port', {}, false],
  ])('refuses %s', (_label, port, bound) => {
    const h = customHarness(port, bound);
    expect(() => h.requests.request(custom)).toThrow(
      expect.objectContaining({ code: 'unavailable', operation: 'acquire' }),
    );
  });

  it('refuses a provider id and profile that do not belong together', () => {
    const { requests } = customHarness();
    expect(() =>
      requests.request({ ...custom, providerId: 'grok-cli' }),
    ).toThrow();
    expect(() =>
      requests.request({ ...input, providerId: 'acp-mine' }),
    ).toThrow();
  });

  it.each<[string, Partial<CustomAcpAgentsPort>]>([
    ['a missing program', { resolveCommand: async () => undefined }],
    ['a missing secret', { secretEnvState: () => ({ MINE_KEY: 'missing' }) }],
    ['a secret that is gone', { getSecretEnv: async () => ({}) }],
    [
      'a storage failure',
      {
        getSecretEnv: async () => {
          throw new Error(`cannot read ${SECRET}`);
        },
      },
    ],
  ])('refuses %s without disclosing a value', async (_label, port) => {
    const h = customHarness(port);
    const error = await h.requests
      .request(custom)
      .resolveCustomAcp?.()
      .then(
        () => undefined,
        (reason: unknown) => reason,
      );
    expect(error).toMatchObject({ code: 'unavailable', operation: 'acquire' });
    expect((error as Error).message).not.toContain(SECRET);
    expect((error as Error).cause).toBeUndefined();
    expect(
      JSON.stringify([h.logger.debug.mock.calls, h.logger.info.mock.calls]),
    ).not.toContain(SECRET);
  });

  it('fences an open of an agent the user changed and reopens it with a new key', () => {
    const h = customHarness();
    const first = h.requests.request(custom);
    expect(() => first.assertCurrent?.()).not.toThrow();
    h.get.mockReturnValue({ ...entry, backgroundUse: 'on' });
    expect(h.requests.request(custom).openOptionsKey).toBe(
      first.openOptionsKey,
    );
    h.get.mockReturnValue({ ...entry, args: ['--other'] });
    expect(() => first.assertCurrent?.()).toThrow();
    expect(h.requests.request(custom).openOptionsKey).not.toBe(
      first.openOptionsKey,
    );
    h.get.mockReturnValue(undefined);
    expect(() => first.assertCurrent?.()).toThrow();
  });
});
