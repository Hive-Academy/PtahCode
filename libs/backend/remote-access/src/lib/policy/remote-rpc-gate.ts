import {
  RPC_METHOD_NAMES,
  REMOTE_ACCESS_RPC_PREFIX,
  CODEX_SANDBOX_MODES,
  SUBAGENT_PROMPT_CACHE_TTL_SETTINGS,
  type AgentSetConfigParams,
  type RpcMethodName,
} from '@ptah-extension/shared';
import {
  REMOTE_FIRE_AND_FORGET_TYPES,
  type RemoteFireAndForgetType,
} from '../ports';
import { SAFE_ID_PATTERN } from '../remote-access.constants';
const known: ReadonlySet<string> = new Set(RPC_METHOD_NAMES);
/** Methods that drive desktop-only UI: native dialogs, windows, sign-in pages, the host editor. */
const DESKTOP_UI_METHODS = [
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
  'file:open',
  'displayWindow:open',
  'displayWindow:close',
  'gitWindow:open',
  'gitWindow:close',
  'command:execute',
] as const satisfies readonly RpcMethodName[];

/** Host files by arbitrary path, or widening the roots the file policy trusts. */
const HOST_FILE_METHODS = [
  'file:read',
  'file:exists',
  'workspace:registerFolder',
  'workspace:removeFolder',
] as const satisfies readonly RpcMethodName[];

/** Secrets: readable settings values, or redirecting a stored key to a new endpoint. */
const SECRET_METHODS = [
  'settings:get',
  'llm:setProviderBaseUrl',
] as const satisfies readonly RpcMethodName[];

/**
 * Credentials and accounts: key writes and deletes, key hints (the last four
 * characters of a stored key, returned by `auth:getAuthStatus` and
 * `auth:getApiKeyStatus`), account sign-in state, bot tokens and OAuth links,
 * auth routing overrides, and MCP server configs that can carry secrets.
 */
const CREDENTIAL_ACCOUNT_METHODS = [
  'auth:getAuthStatus',
  'auth:getApiKeyStatus',
  'auth:saveSettings',
  'auth:setApiKey',
  'auth:setDirectAnthropicApiKey',
  'auth:deleteStoredKey',
  'auth:clearWorkspaceOverride',
  'auth:codexLoginCancel',
  'auth:activateSavedCodexKey',
  'auth:setCodexActiveAccountConsent',
  'config:clearScopeOverride',
  'llm:setApiKey',
  'llm:removeApiKey',
  'llm:clearProviderBaseUrl',
  'llm:setDefaultProvider',
  'provider:addAccount',
  'provider:removeAccount',
  'provider:renameAccount',
  'provider:revealAccountEmail',
  'provider:setAccountDefault',
  'provider:setAccountSelection',
  'provider:signOutAccount',
  'provider:cancelAccountSignIn',
  'provider:addCustomEntry',
  'provider:updateCustomEntry',
  'provider:removeCustomEntry',
  'voice:setApiKey',
  'webSearch:setApiKey',
  'webSearch:deleteApiKey',
  'review:setBotToken',
  'review:clearBotToken',
  'review:getBotIdentity',
  'mcpDirectory:disconnectOAuth',
  'mcpDirectory:listInstalled',
] as const satisfies readonly RpcMethodName[];

/**
 * Config the host later executes or acts on: workspace files and skills,
 * harness presets, bots and their approval modes, indexing pipelines against
 * a caller-selected root, voice model sources, review publication settings.
 */
const EXECUTABLE_CONFIG_METHODS = [
  'file:saveContent',
  'agent:setClaudeBuiltin',
  'bots:create',
  'bots:update',
  'ptahCli:delete',
  'harness:initialize',
  'harness:load-presets',
  'harness:start-new-project',
  'skillSynthesis:applyProposal',
  'skillSynthesis:rebaseClone',
  'skillSynthesis:revertEnhancement',
  'skillSynthesis:saveCloneBody',
  'indexing:start',
  'indexing:resume',
  'indexing:setPipelineEnabled',
  'indexing:dismissStale',
  'indexing:acknowledgeDisclosure',
  'voice:setConfig',
  'voice:setTtsConfig',
  'review:updateSettings',
  'review:setPublicationPause',
] as const satisfies readonly RpcMethodName[];

/** Git operations that change the repository, contact a remote or run hooks. */
const GIT_MUTATION_METHODS = [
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
] as const satisfies readonly RpcMethodName[];

/** Destructive: wipes host state, or restores files outside a checked root. */
const DESTRUCTIVE_METHODS = [
  'db:reset',
  'session:rewindFiles',
] as const satisfies readonly RpcMethodName[];

/**
 * Config the host later executes (MCP servers, CLI installs and definitions,
 * cron jobs, plugins, skills, generated agents) and the consents that stand in
 * for an approval prompt.
 */
const HOST_EXECUTION_METHODS = [
  'settings:set',
  'mcpDirectory:install',
  'mcpDirectory:setStdioApproval',
  'mcpDirectory:makeGlobal',
  'agent:installCli',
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
] as const satisfies readonly RpcMethodName[];

/** Desktop-only security state: external access channels, host trust, quarantine, test seams. */
const SECURITY_STATE_METHODS = [
  'agent:e2eSeedPermission',
  'skillSynthesis:restoreQuarantinedAgent',
  'gateway:start',
  'gateway:setToken',
  'gateway:approveBinding',
  'gateway:setAllowList',
  'gateway:setDiscordAppId',
  'gateway:registerDiscordCommands',
  'gateway:attachSession',
  'gateway:blockBinding',
  'gateway:getAllowList',
  'gateway:listBindings',
  'gateway:listDiscordGuilds',
  'machines:inventory',
  'machines:retry',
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
] as const satisfies readonly RpcMethodName[];

export const REMOTE_HOST_ONLY_METHODS: ReadonlySet<RpcMethodName> =
  new Set<RpcMethodName>([
    ...DESKTOP_UI_METHODS,
    ...HOST_FILE_METHODS,
    ...SECRET_METHODS,
    ...CREDENTIAL_ACCOUNT_METHODS,
    ...HOST_EXECUTION_METHODS,
    ...EXECUTABLE_CONFIG_METHODS,
    ...GIT_MUTATION_METHODS,
    ...DESTRUCTIVE_METHODS,
    ...SECURITY_STATE_METHODS,
  ]);

/**
 * Every method a remote caller may reach. The gate is fail-closed: a method
 * listed in neither this set nor {@link REMOTE_HOST_ONLY_METHODS} is refused as
 * host-only, so a new RPC method stays desktop-only until it is classified
 * here. `agent:setConfig` and `agent:permissionResponse` are also
 * parameter-checked in {@link checkRemoteRpc}.
 */
const REMOTE_ALLOWED_METHOD_LIST = [
  'agent:backgroundList',
  'agent:cancelCliInstall',
  'agent:cancelMessage',
  'agent:cancelParentDelivery',
  'agent:detectClis',
  'agent:getCapabilityMatrix',
  'agent:getClaudeBuiltins',
  'agent:getCliInstallState',
  'agent:getConfig',
  'agent:getLaneComposerOptions',
  'agent:getLanePlanLimits',
  'agent:getMessageReceipt',
  'agent:getQueuedMessageBody',
  'agent:getRoutingEvidence',
  'agent:listCliModels',
  'agent:listDecisionModels',
  'agent:listMessageReceipts',
  'agent:listParentDeliveries',
  'agent:outcomeSignals',
  'agent:pendingPermissions',
  'agent:permissionResponse',
  'agent:previewMessage',
  'agent:resumeCliSession',
  'agent:retryMessage',
  'agent:retryParentDelivery',
  'agent:sendMessage',
  'agent:setConfig',
  'agent:stop',
  'analytics:spendSummary',
  'artifacts:list',
  'attention:getSnapshot',
  'auth:cancelDraftVerification',
  'auth:checkConnection',
  'auth:getCodexReadiness',
  'auth:getEffectiveRoute',
  'auth:getHealth',
  'auth:getScope',
  'auth:getStatus',
  'auth:testConnection',
  'auth:verifyDraftConnection',
  'autocomplete:agents',
  'autocomplete:commands',
  'boot:getReadiness',
  'bots:archive',
  'bots:delete',
  'bots:get',
  'bots:get-avatar',
  'bots:list',
  'bots:preview-import',
  'bots:restore',
  'bots:set-enabled',
  'bots:upload-avatar',
  'capabilities:getEffective',
  'capabilities:getState',
  'chat:abort',
  'chat:agent-sessions',
  'chat:cancel-queued-start',
  'chat:carry-over',
  'chat:carry-over-check',
  'chat:continue',
  'chat:dismiss-resumable-subagents',
  'chat:history-page',
  'chat:pending-questions',
  'chat:queued-list',
  'chat:queued-steer',
  'chat:queued-withdraw',
  'chat:resume',
  'chat:running-agents',
  'chat:setStreamViewport',
  'chat:start',
  'chat:subagent-query',
  'chat:tab-closed',
  'config:autopilot-get',
  'config:autopilot-toggle',
  'config:effort-get',
  'config:effort-set',
  'config:getScopes',
  'config:model-get',
  'config:model-set',
  'config:model-switch',
  'config:models-list',
  'config:pricing-get',
  'context:getAllFiles',
  'context:getFileSuggestions',
  'corpus:build',
  'corpus:delete',
  'corpus:get',
  'corpus:list',
  'corpus:prime',
  'corpus:query',
  'corpus:rebuild',
  'corpus:reprime',
  'corpus:suggest',
  'cron:delete',
  'cron:get',
  'cron:list',
  'cron:nextFire',
  'cron:runs',
  'db:health',
  'db:reloadVec',
  'diagnostics:go-vet-consent-get',
  'displayWindow:action',
  'displayWindow:getState',
  'displayWindow:publishState',
  'displayWindow:status',
  'editor:detectTargets',
  'embedder:retry',
  'embedder:status',
  'enhancedPrompts:cancel',
  'enhancedPrompts:getPromptContent',
  'enhancedPrompts:getRunState',
  'enhancedPrompts:getStatus',
  'enhancedPrompts:regenerate',
  'enhancedPrompts:runWizard',
  'enhancedPrompts:setEnabled',
  'file:viewBinary',
  'file:viewContent',
  'gateway:detachSession',
  'gateway:getDiscordAppId',
  'gateway:listMessages',
  'gateway:status',
  'gateway:stop',
  'gateway:test',
  'git:branches',
  'git:cancelOperation',
  'git:diffFile',
  'git:generateCommitMessage',
  'git:info',
  'git:lastCommit',
  'git:log',
  'git:prStatus',
  'git:remotes',
  'git:reviewChanges',
  'git:reviewFile',
  'git:showFile',
  'git:stashList',
  'git:stashShow',
  'git:tags',
  'git:turnChangeSets',
  'git:watchRoots',
  'git:worktrees',
  'gitWindow:getScope',
  'gitWindow:publishScope',
  'gitWindow:setMode',
  'gitWindow:status',
  'harness:analyze-intent',
  'harness:design-agents',
  'harness:discover-mcp',
  'harness:dismiss-install-migration-notice',
  'harness:generate-claude-md',
  'harness:generate-document',
  'harness:generate-prompt',
  'harness:generate-skills',
  'harness:get-install-migration-notice',
  'harness:get-proposal',
  'harness:get-skill-selection',
  'harness:health',
  'harness:reconcile',
  'harness:remove',
  'harness:save-preset',
  'harness:search-skills',
  'harness:suggest-config',
  'harness:workflow-prompt',
  'indexing:cancel',
  'indexing:getStatus',
  'indexing:pause',
  'llm:getDefaultProvider',
  'llm:getProviderBaseUrl',
  'llm:getProviderStatus',
  'llm:listProviderModels',
  'llm:listVsCodeModels',
  'llm:setDefaultModel',
  'llm:validateApiKeyFormat',
  'machines:list',
  'machines:permission.respond',
  'machines:readiness',
  'machines:session.attach',
  'machines:session.continue',
  'machines:session.detach',
  'machines:session.replay',
  'machines:session.start',
  'machines:session.stop',
  'machines:sessions',
  'machines:sshAliases',
  'machines:storage.preflight',
  'machines:workspaces',
  'mcpDirectory:getDetails',
  'mcpDirectory:getOAuthRedirectUri',
  'mcpDirectory:getPopular',
  'mcpDirectory:listOAuthConnected',
  'mcpDirectory:oauthStatus',
  'mcpDirectory:probeOAuthDiscovery',
  'mcpDirectory:search',
  'mcpDirectory:uninstall',
  'mem:getObservations',
  'mem:searchIndex',
  'mem:timeline',
  'memory:diagnostics',
  'memory:forget',
  'memory:get',
  'memory:getTriggers',
  'memory:graph',
  'memory:list',
  'memory:listQuarantined',
  'memory:pin',
  'memory:purgeBySubjectPattern',
  'memory:purgeJunk',
  'memory:rebuildIndex',
  'memory:restoreQuarantined',
  'memory:runNow',
  'memory:search',
  'memory:searchSymbols',
  'memory:setTriggers',
  'memory:stats',
  'memory:unpin',
  'outputStyle:activate',
  'outputStyle:delete',
  'outputStyle:diagnose',
  'outputStyle:get',
  'outputStyle:list',
  'outputStyle:save',
  'peerSession:list',
  'peerSession:send',
  'plugins:browse-marketplace',
  'plugins:get-config',
  'plugins:list-available',
  'plugins:list-marketplaces',
  'plugins:list-skills',
  'plugins:remove-marketplace',
  'plugins:uninstall-external',
  'provider:clearModelTier',
  'provider:getAccountStatus',
  'provider:getAccountUsage',
  'provider:getAmbientClaudeStatus',
  'provider:getBackgroundEligibility',
  'provider:getModelTiers',
  'provider:getPlanLimits',
  'provider:listAccounts',
  'provider:listCustomEntries',
  'provider:listModels',
  'provider:setModelTier',
  'provider:testCustomEntry',
  'ptahCli:list',
  'ptahCli:listModels',
  'ptahCli:testConnection',
  'quality:getAssessment',
  'quality:getHistory',
  'review:exportRun',
  'review:getRun',
  'review:getSettings',
  'review:listFindings',
  'review:listLanes',
  'review:listRepositories',
  'review:listRuns',
  'review:refresh',
  'review:rerun',
  'review:respondToFinding',
  'review:retryHead',
  'session:addPrLink',
  'session:childTabsCloseResult',
  'session:cli-output-page',
  'session:cli-sessions',
  'session:delete',
  'session:forkSession',
  'session:getOrganization',
  'session:handoffChain',
  'session:handoffCloseResult',
  'session:handoffStatus',
  'session:handoffWorkStatus',
  'session:linkTask',
  'session:list',
  'session:listForTasks',
  'session:load',
  'session:removePrLink',
  'session:rename',
  'session:setOrganization',
  'session:stats-batch',
  'session:status',
  'session:unlinkTask',
  'session:validate',
  'settings:getMotion',
  'settings:setMotion',
  'setup-status:get-status',
  'skillSynthesis:clearStaleSpecs',
  'skillSynthesis:getAgentModels',
  'skillSynthesis:getClone',
  'skillSynthesis:getHistoryBody',
  'skillSynthesis:getScorecardDetail',
  'skillSynthesis:getScorecards',
  'skillSynthesis:harvestSpecs',
  'skillSynthesis:invocationStats',
  'skillSynthesis:keepClone',
  'skillSynthesis:listClones',
  'skillSynthesis:listQuarantinedAgents',
  'skillSynthesis:listSpecs',
  'skillSynthesis:previewEnhancement',
  'skillSynthesis:setAgentModel',
  'skillsSh:detectRecommended',
  'skillsSh:getPopular',
  'skillsSh:listInstalled',
  'skillsSh:search',
  'skillsSh:uninstall',
  'subagent:background',
  'subagent:history-page',
  'subagent:send-message',
  'subagent:stop',
  'surface:action',
  'surface:change',
  'surface:operation',
  'surface:read',
  'surface:select',
  'tasks:adopt',
  'tasks:board',
  'tasks:bulkUpdateLabel',
  'tasks:bulkUpdateStatus',
  'tasks:create',
  'tasks:doctorPlan',
  'tasks:generateRegistry',
  'tasks:get',
  'tasks:getArtifact',
  'tasks:getDigest',
  'tasks:getViews',
  'tasks:gitReconcileReport',
  'tasks:hygieneApply',
  'tasks:hygieneDiff',
  'tasks:hygienePlan',
  'tasks:hygieneRestore',
  'tasks:hygieneUndo',
  'tasks:list',
  'tasks:listFolderEntries',
  'tasks:prScanStatus',
  'tasks:readFolderMarkdown',
  'tasks:reindex',
  'tasks:rows',
  'tasks:saveViews',
  'tasks:sweepFinished',
  'tasks:updateMetadata',
  'tasks:updateStatus',
  'update:check-now',
  'update:get-state',
  'update:mark-downloaded',
  'usage:getDimensionTotals',
  'voice:downloadModel',
  'voice:downloadTtsModel',
  'voice:getConfig',
  'voice:getProviderConfig',
  'voice:getTtsConfig',
  'voice:listProviders',
  'voice:listVoices',
  'voice:setProviderConfig',
  'voice:synthesize',
  'voice:testConnection',
  'voice:transcribe',
  'webSearch:getApiKeyStatus',
  'webSearch:getConfig',
  'webSearch:setConfig',
  'webSearch:test',
  'wizard:analysis-status',
  'wizard:cancel',
  'wizard:cancel-analysis',
  'wizard:cancel-skill-install',
  'wizard:deep-analyze',
  'wizard:generate-skill-draft',
  'wizard:get-generation-run-state',
  'wizard:get-project-guidance',
  'wizard:get-resumable-run',
  'wizard:get-setup-model',
  'wizard:get-skill-review',
  'wizard:list-analyses',
  'wizard:load-analysis',
  'wizard:preview-generation',
  'wizard:preview-skills-for-consent',
  'wizard:recommend-analysis-skills',
  'wizard:recommend-skills',
  'wizard:search-skills',
  'wizard:set-setup-model',
  'workspace:getInfo',
  'workspace:listRecent',
  'workspace:switch',
] as const satisfies readonly RpcMethodName[];

export const REMOTE_ALLOWED_METHODS: ReadonlySet<RpcMethodName> =
  new Set<RpcMethodName>(REMOTE_ALLOWED_METHOD_LIST);

/**
 * The only `agent:setConfig` fields a remote caller may send (D34). Every
 * other field, including one added to `AgentSetConfigParams` later, is
 * refused. Left out on purpose:
 * - credentials: `cursorApiKey`, `decisionModelJevApiKey`,
 *   `decisionModelCustomApiKey`, and `decisionModel` (a custom selection
 *   carries the base URL that the stored key and prompts are sent to);
 * - tool and skill opt-ins: `enabledClaudeBuiltinTools`,
 *   `enabledClaudeBuiltinSkills`, `disabledMcpNamespaces`;
 * - desktop security state: `codexAutoApprove`, `mcpExternalCallerAccess`,
 *   `browserAllowLocalhost`, `mcpPort`.
 * Lane permission fields stay allowed: the permission transition guard in
 * `agent:setConfig` refuses a remote move to yolo.
 */
type FieldCheck = (value: unknown) => boolean;
const isString: FieldCheck = (v) => typeof v === 'string';
const isBoolean: FieldCheck = (v) => typeof v === 'boolean';
const isStringList: FieldCheck = (v) =>
  Array.isArray(v) && v.every((item) => typeof item === 'string');
const isPlainObject: FieldCheck = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const isOneOf =
  (values: readonly string[]): FieldCheck =>
  (v) =>
    typeof v === 'string' && values.includes(v);

/** Each allowed field with the value check it must pass before any write. */
const REMOTE_AGENT_CONFIG_FIELDS: Readonly<
  Partial<Record<keyof AgentSetConfigParams, FieldCheck>>
> = {
  // The handler parses lane rows with a strict schema.
  cliLaneDefaults: isPlainObject,
  codexSandboxMode: isOneOf(CODEX_SANDBOX_MODES),
  preferredAgentOrder: isStringList,
  maxConcurrentAgents: (v) => Number.isInteger(v) && (v as number) > 0,
  disabledClis: isStringList,
  workflowsDisabled: isBoolean,
  subagentPromptCacheTtl: isOneOf(SUBAGENT_PROMPT_CACHE_TTL_SETTINGS),
  codexWebSearch: isBoolean,
  codexModel: isString,
  copilotModel: isString,
  cursorModel: isString,
  antigravityModel: isString,
  grokModel: isString,
  opencodeModel: isString,
  piModel: isString,
  claudeModel: isString,
  codexReasoningEffort: isString,
  copilotReasoningEffort: isString,
  grokReasoningEffort: isString,
  antigravityReasoningEffort: isString,
  piReasoningEffort: isString,
  claudeReasoningEffort: isString,
};

function isRemoteAgentConfig(obj: object): boolean {
  return Object.entries(obj).every(([field, value]) => {
    const check = Object.hasOwn(REMOTE_AGENT_CONFIG_FIELDS, field)
      ? REMOTE_AGENT_CONFIG_FIELDS[field as keyof AgentSetConfigParams]
      : undefined;
    return check !== undefined && check(value);
  });
}
export type GateVerdict =
  | { allow: true; method: RpcMethodName }
  | { allow: false; reason: 'unknown-method' }
  | {
      allow: false;
      errorCode: 'HOST_ONLY' | 'REMOTE_FORBIDDEN';
      error: string;
      method: RpcMethodName;
    };
export function isSafeRemoteId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}
export function isRemoteFireAndForget(
  type: string,
): type is RemoteFireAndForgetType {
  return REMOTE_FIRE_AND_FORGET_TYPES.some((t) => t === type);
}
function isKnown(method: string): method is RpcMethodName {
  return known.has(method);
}
export function checkRemoteRpc(method: string, params: unknown): GateVerdict {
  return classifyRemoteRpc(method, params, REMOTE_ALLOWED_METHODS);
}

/**
 * The gate with its allowlist passed in. Not exported from the package
 * barrel: it exists so the spec can prove that a method missing from the
 * allowlist is refused. Production code calls {@link checkRemoteRpc}.
 */
export function classifyRemoteRpc(
  method: string,
  params: unknown,
  allowed: ReadonlySet<RpcMethodName>,
): GateVerdict {
  if (!isKnown(method)) return { allow: false, reason: 'unknown-method' };
  const forbidden = {
    allow: false,
    method,
    errorCode: 'REMOTE_FORBIDDEN',
    error: 'This action is unavailable remotely.',
  } as const;
  if (method.startsWith(REMOTE_ACCESS_RPC_PREFIX)) return forbidden;
  if (REMOTE_HOST_ONLY_METHODS.has(method) || !allowed.has(method))
    return {
      allow: false,
      method,
      errorCode: 'HOST_ONLY',
      error: 'This action works only on the desktop.',
    };
  const obj =
    params !== null && typeof params === 'object' && !Array.isArray(params)
      ? params
      : null;
  if (method === 'agent:setConfig' && (!obj || !isRemoteAgentConfig(obj)))
    return forbidden;
  if (
    method === 'agent:permissionResponse' &&
    (!obj || !('requestId' in obj) || !isSafeRemoteId(obj.requestId))
  )
    return { ...forbidden, error: 'Invalid request.' };
  return { allow: true, method };
}
