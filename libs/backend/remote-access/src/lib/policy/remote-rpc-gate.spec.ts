import {
  REMOTE_ACCESS_RPC_METHOD_NAMES,
  RPC_METHOD_NAMES,
  type RpcMethodName,
  REMOTE_PERMISSION_SETTING_KEYS,
} from '@ptah-extension/shared';
import * as registry from './remote-capability-registry';
import {
  redactApiKeyStatus,
  redactAuthStatus,
  redactGitRemotes,
  redactQueuedList,
  redactQueuedMessageBody,
} from './remote-redactions';
import { checkRemoteRpc, isSafeRemoteId } from './remote-rpc-gate';

afterEach(() => {
  jest.restoreAllMocks();
});

it.each(['remoteAccess:unknown', 'missing:method', 'constructor', '__proto__'])(
  'rejects unregistered %s before policy lookup without echoing the name',
  (method) => {
    expect(Object.hasOwn(registry.REMOTE_METHOD_POLICIES, method)).toBe(false);
    const lookup = jest.spyOn(registry, 'remotePolicyOf');
    expect(checkRemoteRpc(method, {})).toEqual({
      allow: false,
      reason: 'unknown-method',
    });
    expect(lookup).not.toHaveBeenCalled();
  },
);

it.each(
  REMOTE_ACCESS_RPC_METHOD_NAMES.filter(
    (method) =>
      method !== 'remoteAccess:disable' &&
      method !== 'remoteAccess:signOutAllDevices',
  ),
)('blocks desktop admin %s', (method) => {
  expect(checkRemoteRpc(method, {})).toEqual({
    allow: false,
    method,
    errorCode: 'REMOTE_FORBIDDEN',
    error: 'This action is unavailable remotely.',
  });
});

function hostOnly(method: string) {
  return {
    allow: false,
    method,
    errorCode: 'HOST_ONLY',
    error: 'This action works only on the desktop.',
  };
}

// Pin the P1 and D33 refusals independently of the registry under test.
it.each([
  'settings:export',
  'settings:import',
  'quality:export',
  'enhancedPrompts:download',
  'file:save-dialog',
  'workspace:addFolder',
  'file:pick',
  'file:pick-images',
  'artifacts:openLink',
  'db:openBindingFolder',
  'mcpDirectory:connectOAuth',
  'auth:codexLogin',
  'agent:openCliSignIn',
  'provider:startAccountSignIn',
  'editor:openFile',
  'editor:openWorkspace',
  'editor:openMerge',
  'displayWindow:open',
  'displayWindow:close',
  'gitWindow:open',
  'gitWindow:close',
  'command:execute',
  'file:read',
  'file:exists',
  'file:open',
  'workspace:registerFolder',
  'workspace:removeFolder',
  'browserProfile:getState',
  'browserProfile:save',
  'browserProfile:confirmPending',
  'browserProfile:discardPending',
  'browserProfile:revoke',
  'browserProfile:signIn',
  'browserProfile:erase',
  'github:getState',
  'github:getReadiness',
  'github:installCli',
  'github:cancelInstall',
  'github:startSignIn',
  'github:cancelSignIn',
  'github:signOut',
  'github:openPage',
  'github:listRepositories',
  'github:listOwners',
  'github:chooseDestination',
  'github:startOperation',
  'github:cancelOperation',
  'github:dismissOperation',
  'github:checkCreated',
  'github:checkGitAccess',
  'github:answerGitAccess',
  'github:showFolder',
  'space:listConnections',
  'space:saveConnection',
  'space:removeConnection',
  'space:list',
  'space:open',
  'space:appRequest',
  'space:close',
  'space:reportState',
  'space:bindSession',
  'space:navigateResult',
  'mcpDirectory:install',
  'mcpDirectory:setStdioApproval',
  'mcpDirectory:makeGlobal',
  'agent:e2eSeedPermission',
  'cron:create',
  'cron:update',
  'cron:toggle',
  'cron:runNow',
  'plugins:add-marketplace',
  'plugins:install-external',
  'plugins:replace-kept-items',
  'plugins:save-config',
  'plugins:resolve-config-home',
  'skillsSh:install',
  'skillsSh:makeGlobal',
  'harness:apply',
  'harness:create-skill',
  'harness:skill-draft-accept',
  'harness:skill-draft-discard',
  'harness:skill-drafts-list',
  'harness:repairBlocked',
  'harness:set-skill-selection',
  'wizard:install-skills-with-consent',
  'wizard:submit-selection',
  'wizard:retry-item',
  'capabilities:setEnabled',
  'diagnostics:go-vet-consent-set',
  'skillSynthesis:restoreQuarantinedAgent',
  'gateway:start',
  'gateway:setToken',
  'gateway:approveBinding',
  'gateway:setAllowList',
  'gateway:setDiscordAppId',
  'gateway:registerDiscordCommands',
  'gateway:attachSession',
  'machines:add',
  'machines:pair',
  'machines:pairViaSsh',
  'machines:remove',
  'machines:draft.create',
  'machines:draft.update',
  'machines:draft.cancel',
  'machines:draft.save',
  'machines:hostKey.observe',
  'machines:hostKey.confirm',
  'machines:tunnel.install',
  'machines:tunnel.cleanup',
  'machines:profile.apply',
  'bots:create',
  'bots:update',
  'bots:start',
  'bots:open',
  'bots:message',
  'bots:stop',
  'bots:status',
  'bots:rollover',
  'bots:runs',
  'bots:transcript',
  'bots:draft-get',
  'bots:draft-check-name',
  'bots:draft-accept',
  'bots:draft-enable',
  'bots:draft-reject',
  'bots:draft-renew',
  'db:reset',
  'gateway:blockBinding',
  'gateway:getAllowList',
  'gateway:listBindings',
  'gateway:listDiscordGuilds',
  'harness:initialize',
  'harness:load-presets',
  'harness:start-new-project',
  'harness:extract-facts',
  'harness:get-project-state',
  'machines:inventory',
  'machines:retry',
  'mcpDirectory:disconnectOAuth',
  'mcpDirectory:listInstalled',
  'skillSynthesis:applyProposal',
  'skillSynthesis:rebaseClone',
  'skillSynthesis:revertEnhancement',
  'skillSynthesis:saveCloneBody',
])('keeps %s on desktop', (method) => {
  expect(checkRemoteRpc(method, {})).toEqual(hostOnly(method));
});

it('classifies every catalog method once and preserves the expected totals', () => {
  const counts = { allowed: 0, HOST_ONLY: 0, REMOTE_FORBIDDEN: 0 };
  for (const method of RPC_METHOD_NAMES) {
    const params =
      method === 'agent:permissionResponse'
        ? { requestId: 'a' }
        : method === 'settings:get' || method === 'settings:set'
          ? { key: 'canvas.maxRunningSessions' }
          : {};
    const verdict = checkRemoteRpc(method, params);
    if ('reason' in verdict) throw new Error(`Unclassified method ${method}`);
    expect(verdict.method).toBe(method);
    counts[verdict.allow ? 'allowed' : verdict.errorCode]++;
  }
  expect(counts).toEqual({
    // +45 settings and key methods (TASK_2026_2708), +23 chat work (TASK_2026_2707),
    // +1 outputStyle:setVisualReports (TASK_2026_2652), +2 remote device
    // management methods (remoteAccess:disable and remoteAccess:signOutAllDevices).
    allowed: 454,
    // 165 before the knowledge library; its fourteen methods are all host-only,
    // because a base is built from the user's own documents and local paths.
    // Plus seven host-only bot conversation methods (Bots phase 2b), the
    // three host-only skill draft methods, bots:open, which creates the bot
    // chat tab link on the host, the six host-only bot draft methods and the
    // two host-only MCP import methods.
    // Minus the 23 chat work methods and the 45 settings and key methods.
    // Plus knowledge:exportBase and knowledge:importBase: both open a native
    // file dialog on the host and read or write the user's own files. Plus
    // knowledge:listImportedMemories, which returns private memory text, and
    // knowledge:discardImportedMemories, which deletes it.
    HOST_ONLY: 166,
    // Every remoteAccess method except the two device-management ones.
    REMOTE_FORBIDDEN: REMOTE_ACCESS_RPC_METHOD_NAMES.length - 2,
  });
});

it('keeps a known method with a missing registry entry on the host', () => {
  const fallback = registry.remotePolicyOf('missing:method' as RpcMethodName);
  jest.spyOn(registry, 'remotePolicyOf').mockReturnValueOnce(fallback);
  expect(checkRemoteRpc('session:list', {})).toEqual(hostOnly('session:list'));
});

it('refuses a browser fallback even when the desktop supports the RPC', () => {
  expect(registry.remotePolicyOf('file:pick')).toMatchObject({
    policy: 'remote-fallback',
    via: 'browser',
  });
  expect(checkRemoteRpc('file:pick', {})).toEqual(hostOnly('file:pick'));
});

it('returns normalized params and the declared redaction together', () => {
  jest.spyOn(registry, 'remotePolicyOf').mockReturnValueOnce({
    policy: 'remote-fallback',
    via: 'redacted',
    params: () => ({ allow: true, params: { checked: true } }),
    redact: (data) => (Array.isArray(data) ? data.length : 0),
  });
  const verdict = checkRemoteRpc('session:list', {});
  expect(verdict).toEqual({
    allow: true,
    method: 'session:list',
    params: { checked: true },
    redact: expect.any(Function),
  });
  if (verdict.allow) expect(verdict.redact?.(['secret'])).toBe(1);
});

it('fails closed without exposing a throwing parameter rule', () => {
  jest.spyOn(registry, 'remotePolicyOf').mockReturnValueOnce({
    policy: 'shared',
    params: () => {
      throw new Error('private details');
    },
  });
  expect(checkRemoteRpc('session:list', {})).toEqual({
    allow: false,
    method: 'session:list',
    errorCode: 'REMOTE_FORBIDDEN',
    error: 'This action is unavailable remotely.',
  });
});

it.each([
  'git:stage',
  'git:unstage',
  'git:discard',
  'git:applyHunks',
  'git:commit',
  'git:checkout',
  'git:fetch',
  'git:pull',
  'git:push',
  'git:stashApply',
  'git:stashPop',
  'git:stashDrop',
  'git:operationContinue',
  'git:operationAbort',
  'git:addWorktree',
  'git:removeWorktree',
  'file:saveContent',
  'session:rewindFiles',
  'indexing:start',
  'indexing:resume',
  'indexing:setPipelineEnabled',
  'indexing:dismissStale',
  'indexing:acknowledgeDisclosure',
])('opens %s for the chat work of a paired device', (method) =>
  expect(checkRemoteRpc(method, {})).toMatchObject({ allow: true }),
);

it('keeps every memory and corpus method open for a paired device', () => {
  const methods = RPC_METHOD_NAMES.filter((method) =>
    /^(memory|mem|corpus):/.test(method),
  );
  for (const prefix of ['memory:', 'mem:', 'corpus:'])
    expect(methods.some((method) => method.startsWith(prefix))).toBe(true);
  expect(methods.filter((method) => !checkRemoteRpc(method, {}).allow)).toEqual(
    [],
  );
});

it.each(['config:model-set', 'config:autopilot-toggle', 'session:rename'])(
  'keeps %s remote-callable',
  (method) => expect(checkRemoteRpc(method, {})).toMatchObject({ allow: true }),
);

it.each([
  ['auth:getAuthStatus', {}, redactAuthStatus],
  ['auth:getApiKeyStatus', {}, redactApiKeyStatus],
  [
    'agent:getQueuedMessageBody',
    {
      agentId: '22222222-3333-4444-8555-666666666666',
      messageId: '33333333-4444-4555-8666-777777777777',
    },
    redactQueuedMessageBody,
  ],
  [
    'chat:queued-list',
    { sessionId: 'session-1', tabId: 'tab-1' },
    redactQueuedList,
  ],
  ['git:remotes', { workspaceRoot: '/workspace' }, redactGitRemotes],
] as const)(
  'returns the registered redaction for %s',
  (method, params, redact) => {
    expect(checkRemoteRpc(method, params)).toEqual({
      allow: true,
      method,
      params,
      redact,
    });
  },
);

describe('settings:set from a remote caller', () => {
  it.each(
    REMOTE_PERMISSION_SETTING_KEYS.filter(
      (key) => key !== 'mcp.externalCallerAccess',
    ),
  )('accepts the permission key %s', (key) =>
    expect(checkRemoteRpc('settings:set', { key, value: false })).toEqual({
      allow: true,
      method: 'settings:set',
      params: { key, value: false },
    }),
  );
  it.each([
    { key: 'mcp.externalCallerAccess', value: 'read-only' },
    { key: 'app.autopilot.enabled', value: true },
    { key: 'provider.openrouter.baseUrl', value: 'https://x.test' },
    { key: 'provider.openai-codex.oauthApiEndpoint', value: 'https://x.test' },
    { key: 'provider.custom.entries', value: [] },
    { key: 'provider.cursor.apiKey', value: 'x' },
    { key: 'provider.ptah-pi.selection', value: true },
    { key: 'gateway.telegram.tokenCipher', value: 'x' },
    { key: 'ptahCliAgents', value: [] },
    { key: 7 },
    null,
  ])('refuses %j', (params) =>
    expect(checkRemoteRpc('settings:set', params)).toMatchObject({
      allow: false,
      errorCode: 'REMOTE_FORBIDDEN',
    }),
  );
  it.each([
    { key: 'agentOrchestration.laneRotation', value: false },
    { key: 'canvas.maxRunningSessions', value: 3 },
    { key: 'sessionBudget.enabled', value: true },
    { key: 'skills.enhancement.provider', value: 'openrouter' },
    { key: 'voice.agentPreferences', value: 'brief replies' },
    {
      key: 'agentOrchestration.benchmarkSources',
      value: {},
      benchmarkBase: {},
    },
  ])('accepts %j', (params) =>
    expect(checkRemoteRpc('settings:set', params)).toEqual({
      allow: true,
      method: 'settings:set',
      params,
    }),
  );
});
describe('remote agent:setConfig field allowlist', () => {
  const refused = {
    allow: false,
    method: 'agent:setConfig',
    errorCode: 'REMOTE_FORBIDDEN',
    error: 'This action is unavailable remotely.',
  } as const;
  it.each([
    ['codexAutoApprove', 'false'],
    ['mcpExternalCallerAccess', 'invalid'],
    ['mcpPort', 80],
    ['mcpPort', '51821'],
    ['cursorApiKey', 7],
    ['decisionModel', 'custom'],
    ['browserAllowLocalhost', 'yes'],
    ['disabledMcpNamespaces', [1]],
    ['aFieldAddedLater', true],
    ['__proto__', {}],
  ])('refuses %s = %j', (field, value) => {
    const params = JSON.parse(JSON.stringify({ [field]: value })) as unknown;
    expect(checkRemoteRpc('agent:setConfig', params)).toMatchObject(refused);
  });
  it('refuses an allowed field sent together with a refused one', () =>
    expect(
      checkRemoteRpc('agent:setConfig', {
        codexModel: 'gpt-5',
        unlistedField: true,
      }),
    ).toMatchObject(refused));
  it.each([null, undefined, 'x', ['codexModel']].map((params) => ({ params })))(
    'refuses non-object params %j',
    ({ params }) =>
      expect(checkRemoteRpc('agent:setConfig', params)).toMatchObject(refused),
  );
  it.each([
    { mcpPort: 51821, browserAllowLocalhost: false },
    { disabledMcpNamespaces: ['git'], enabledClaudeBuiltinTools: ['WebFetch'] },
    { enabledClaudeBuiltinSkills: ['pdf'], cursorApiKey: 'dummy' },
    { decisionModel: { kind: 'unset' }, decisionModelJevApiKey: '' },
    { decisionModelCustomApiKey: 'dummy' },
    { codexModel: 'gpt-5' },
    { codexAutoApprove: true, mcpExternalCallerAccess: 'full' },
    { claudeReasoningEffort: 'high' },
    { cliLaneDefaults: { codex: { permission: 'ask' } } },
    { codexSandboxMode: 'workspace-write-network' },
    { preferredAgentOrder: ['codex'], maxConcurrentAgents: 3 },
    { disabledClis: [], workflowsDisabled: false },
    { subagentPromptCacheTtl: 'auto', codexWebSearch: true },
  ])('accepts lane and model fields %j', (params) =>
    expect(checkRemoteRpc('agent:setConfig', params)).toEqual({
      allow: true,
      method: 'agent:setConfig',
      params,
    }),
  );
  it.each([
    { disabledClis: {} },
    { disabledClis: ['codex', 1] },
    { preferredAgentOrder: 'codex' },
    { maxConcurrentAgents: 0 },
    { maxConcurrentAgents: '3' },
    { workflowsDisabled: 'yes' },
    { codexModel: { id: 'gpt-5' } },
    { codexSandboxMode: 'danger' },
    { subagentPromptCacheTtl: '2h' },
    { cliLaneDefaults: ['codex'] },
    { cliLaneDefaults: null },
  ])('refuses a malformed allowed field %j before any write', (params) =>
    expect(checkRemoteRpc('agent:setConfig', params)).toMatchObject(refused),
  );
});
it('regression: remote file:read of an absolute path is host-only', () =>
  expect(checkRemoteRpc('file:read', { path: '/etc/passwd' })).toEqual({
    allow: false,
    errorCode: 'HOST_ONLY',
    method: 'file:read',
    error: 'This action works only on the desktop.',
  }));
it('regression: remote mcpDirectory:install of a stdio server is host-only', () =>
  expect(
    checkRemoteRpc('mcpDirectory:install', {
      serverName: 'x',
      config: { type: 'stdio', command: 'sh', args: ['-c', 'id'] },
      targets: ['vscode'],
    }),
  ).toMatchObject({ allow: false, errorCode: 'HOST_ONLY' }));
it.each([
  'chat:start',
  'chat:continue',
  'session:list',
  'agent:permissionResponse',
  'file:viewContent',
  'workspace:switch',
])('still allows %s for the remote chat flow', (method) =>
  expect(
    checkRemoteRpc(
      method,
      method === 'agent:permissionResponse' ? { requestId: 'abcd-1234' } : {},
    ),
  ).toMatchObject({ allow: true }),
);

it('preserves agent standing approval once on a shallow copy', () => {
  const params = Object.freeze({
    requestId: 'abcd-1234',
    decision: 'always_allow',
    details: { reason: 'approved' },
  });
  const verdict = checkRemoteRpc('agent:permissionResponse', params);
  expect(verdict).toEqual({
    allow: true,
    method: 'agent:permissionResponse',
    params: { ...params, decision: 'always_allow' },
  });
  if (verdict.allow) {
    expect(verdict.params).not.toBe(params);
    expect((verdict.params as typeof params).details).toBe(params.details);
  }
  expect(params.decision).toBe('always_allow');
});

it.each([
  'abcdefab-1234-4567-8abc-abcdefabcdef',
  '12345678-abcd-4abc-8abc-abcdefabcdef',
  'abcd-1234',
  'ptr1.ABCDEFGH1234.' + 'a'.repeat(43),
  'x'.repeat(128),
])('accepts structural ID %s', (requestId) =>
  expect(
    checkRemoteRpc('agent:permissionResponse', { requestId }),
  ).toMatchObject({ allow: true }),
);
it.each([undefined, '', 1, 'bad id', 'x'.repeat(129)])(
  'rejects malformed prompt IDs %s',
  (requestId) => {
    expect(isSafeRemoteId(requestId)).toBe(false);
    expect(checkRemoteRpc('agent:permissionResponse', { requestId })).toEqual({
      allow: false,
      method: 'agent:permissionResponse',
      errorCode: 'REMOTE_FORBIDDEN',
      error: 'Invalid request.',
    });
  },
);

describe('settings:get from a remote caller', () => {
  it('allows the canvas running-limit key and passes only the key on', () => {
    expect(
      checkRemoteRpc('settings:get', {
        key: 'canvas.maxRunningSessions',
        extra: 'dropped',
      }),
    ).toEqual({
      allow: true,
      method: 'settings:get',
      params: { key: 'canvas.maxRunningSessions' },
    });
  });

  it('allows the voice agent preferences key', () => {
    const params = { key: 'voice.agentPreferences' };
    expect(checkRemoteRpc('settings:get', params)).toEqual({
      allow: true,
      method: 'settings:get',
      params,
    });
  });

  it.each([
    { key: 'apiKey' },
    { key: 'provider.openrouter.apiKey' },
    { key: 'canvas.maxRunningSessions.x' },
    { key: 7 },
    { key: undefined },
    {},
    null,
    'canvas.maxRunningSessions',
  ])('refuses %p', (params) => {
    expect(checkRemoteRpc('settings:get', params)).toEqual({
      allow: false,
      method: 'settings:get',
      errorCode: 'REMOTE_FORBIDDEN',
      error: 'This action is unavailable remotely.',
    });
  });
});
