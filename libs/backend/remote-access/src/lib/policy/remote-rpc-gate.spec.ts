import {
  REMOTE_ACCESS_RPC_METHOD_NAMES,
  REMOTE_ACCESS_RPC_PREFIX,
  RPC_METHOD_NAMES,
} from '@ptah-extension/shared';
import {
  checkRemoteRpc,
  classifyRemoteRpc,
  isSafeRemoteId,
  REMOTE_ALLOWED_METHODS,
  REMOTE_HOST_ONLY_METHODS,
} from './remote-rpc-gate';
it('rejects unknown names before admin prefix checking without echo', () =>
  expect(checkRemoteRpc('remoteAccess:unknown', {})).toEqual({
    allow: false,
    reason: 'unknown-method',
  }));
it.each(REMOTE_ACCESS_RPC_METHOD_NAMES)('blocks %s', (method) =>
  expect(checkRemoteRpc(method, {})).toMatchObject({
    allow: false,
    errorCode: 'REMOTE_FORBIDDEN',
  }),
);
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
  'settings:get',
  'settings:set',
  'llm:setProviderBaseUrl',
  'mcpDirectory:install',
  'mcpDirectory:setStdioApproval',
  'mcpDirectory:makeGlobal',
  'agent:installCli',
  'agent:e2eSeedPermission',
  'ptahCli:create',
  'ptahCli:update',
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
])('keeps %s on desktop', (method) => {
  expect(REMOTE_HOST_ONLY_METHODS.size).toBe(157);
  expect(checkRemoteRpc(method, {})).toEqual({
    allow: false,
    errorCode: 'HOST_ONLY',
    method,
    error: 'This action works only on the desktop.',
  });
});
it.each([
  'agent:setClaudeBuiltin',
  'auth:activateSavedCodexKey',
  'auth:clearWorkspaceOverride',
  'auth:codexLoginCancel',
  'auth:deleteStoredKey',
  'auth:getApiKeyStatus',
  'auth:getAuthStatus',
  'auth:saveSettings',
  'auth:setApiKey',
  'auth:setCodexActiveAccountConsent',
  'auth:setDirectAnthropicApiKey',
  'bots:create',
  'bots:update',
  'config:clearScopeOverride',
  'db:reset',
  'file:saveContent',
  'gateway:blockBinding',
  'gateway:getAllowList',
  'gateway:listBindings',
  'gateway:listDiscordGuilds',
  'git:addWorktree',
  'git:applyHunks',
  'git:checkout',
  'git:commit',
  'git:discard',
  'git:fetch',
  'git:operationAbort',
  'git:operationContinue',
  'git:pull',
  'git:push',
  'git:removeWorktree',
  'git:stage',
  'git:stashApply',
  'git:stashDrop',
  'git:stashPop',
  'git:unstage',
  'harness:initialize',
  'harness:load-presets',
  'harness:start-new-project',
  'indexing:acknowledgeDisclosure',
  'indexing:dismissStale',
  'indexing:resume',
  'indexing:setPipelineEnabled',
  'indexing:start',
  'llm:clearProviderBaseUrl',
  'llm:removeApiKey',
  'llm:setApiKey',
  'llm:setDefaultProvider',
  'machines:inventory',
  'machines:retry',
  'mcpDirectory:disconnectOAuth',
  'mcpDirectory:listInstalled',
  'provider:addAccount',
  'provider:addCustomEntry',
  'provider:cancelAccountSignIn',
  'provider:removeAccount',
  'provider:removeCustomEntry',
  'provider:renameAccount',
  'provider:revealAccountEmail',
  'provider:setAccountDefault',
  'provider:setAccountSelection',
  'provider:signOutAccount',
  'provider:updateCustomEntry',
  'ptahCli:delete',
  'review:clearBotToken',
  'review:getBotIdentity',
  'review:setBotToken',
  'review:setPublicationPause',
  'review:updateSettings',
  'session:rewindFiles',
  'skillSynthesis:applyProposal',
  'skillSynthesis:rebaseClone',
  'skillSynthesis:revertEnhancement',
  'skillSynthesis:saveCloneBody',
  'voice:setApiKey',
  'voice:setConfig',
  'voice:setTtsConfig',
  'webSearch:deleteApiKey',
  'webSearch:setApiKey',
])('keeps %s on desktop (D33 audit additions)', (method) =>
  expect(checkRemoteRpc(method, {})).toEqual({
    allow: false,
    errorCode: 'HOST_ONLY',
    method,
    error: 'This action works only on the desktop.',
  }),
);
it('classifies every RPC method exactly once: allowed, host-only or admin', () => {
  const unclassified: string[] = [];
  const doubled: string[] = [];
  for (const method of RPC_METHOD_NAMES) {
    const hits = [
      REMOTE_ALLOWED_METHODS.has(method),
      REMOTE_HOST_ONLY_METHODS.has(method),
      method.startsWith(REMOTE_ACCESS_RPC_PREFIX),
    ].filter(Boolean).length;
    if (hits === 0) unclassified.push(method);
    if (hits > 1) doubled.push(method);
  }
  expect(unclassified).toEqual([]);
  expect(doubled).toEqual([]);
  expect(REMOTE_ALLOWED_METHODS.size).toBe(379);
  expect(
    REMOTE_ALLOWED_METHODS.size +
      REMOTE_HOST_ONLY_METHODS.size +
      REMOTE_ACCESS_RPC_METHOD_NAMES.length,
  ).toBe(RPC_METHOD_NAMES.length);
});
it('fails closed: a known method missing from the allowlist is host-only', () =>
  expect(classifyRemoteRpc('session:list', {}, new Set())).toEqual({
    allow: false,
    errorCode: 'HOST_ONLY',
    method: 'session:list',
    error: 'This action works only on the desktop.',
  }));
it.each(['config:model-set', 'config:autopilot-toggle', 'session:rename'])(
  'keeps %s remote-callable',
  (method) => expect(checkRemoteRpc(method, {})).toMatchObject({ allow: true }),
);
it('regression: auth status reads carry key hints and are host-only', () => {
  for (const method of ['auth:getAuthStatus', 'auth:getApiKeyStatus'])
    expect(checkRemoteRpc(method, {})).toMatchObject({
      allow: false,
      errorCode: 'HOST_ONLY',
    });
});
it('refuses settings:set for any key, including the auto-approval key', () => {
  for (const params of [
    { key: 'agentOrchestration.codexAutoApprove', value: false },
    { key: 'ptahCliAgents', value: [] },
    null,
  ])
    expect(checkRemoteRpc('settings:set', params)).toMatchObject({
      allow: false,
      errorCode: 'HOST_ONLY',
    });
});
describe('remote agent:setConfig field allowlist', () => {
  const refused = { allow: false, errorCode: 'REMOTE_FORBIDDEN' } as const;
  it.each([
    ['codexAutoApprove', false],
    ['mcpExternalCallerAccess', 'read-only'],
    ['browserAllowLocalhost', false],
    ['mcpPort', 51821],
    ['disabledMcpNamespaces', []],
    ['cursorApiKey', 'cur-dummy-key'],
    ['cursorApiKey', ''],
    ['decisionModelJevApiKey', 'jev-dummy-key'],
    ['decisionModelJevApiKey', ''],
    ['decisionModelCustomApiKey', 'custom-dummy-key'],
    [
      'decisionModel',
      { kind: 'custom', baseUrl: 'https://x.test', model: 'm' },
    ],
    ['enabledClaudeBuiltinTools', []],
    ['enabledClaudeBuiltinTools', ['WebFetch']],
    ['enabledClaudeBuiltinSkills', []],
    ['enabledClaudeBuiltinSkills', ['pdf']],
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
        cursorApiKey: 'cur-dummy-key',
      }),
    ).toMatchObject(refused));
  it.each([null, undefined, 'x', ['codexModel']])(
    'refuses non-object params %j',
    (params) =>
      expect(checkRemoteRpc('agent:setConfig', params)).toMatchObject(refused),
  );
  it.each([
    { codexModel: 'gpt-5' },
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
    expect(
      checkRemoteRpc('agent:permissionResponse', { requestId }),
    ).toMatchObject({ error: 'Invalid request.' });
  },
);
