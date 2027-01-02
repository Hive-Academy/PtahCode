import 'reflect-metadata';
import { permissionsLeakFixtures } from './remote-response-secrets.permissions.fixtures';
import { settingsLeakFixtures } from './remote-response-secrets.settings.fixtures';
import { MachinesRpcHandlers } from '@ptah-extension/remote-machines';
import assert from 'node:assert/strict';
import { container } from 'tsyringe';
import { NativeApiKeyAccess } from '@ptah-extension/auth-providers';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  remotePolicyOf,
  type RemoteReachableMethod,
  type RpcResponseEnvelope,
} from '@ptah-extension/remote-access';
import * as handlers from '@ptah-extension/rpc-handlers';
import { IMPLEMENTATION_PLAN_FILE } from '@ptah-extension/shared';
import { RpcHandler, TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { chatWorkFixtures } from './remote-response-secrets.chat-work.fixtures';

type Method = RemoteReachableMethod;
type Driven = {
  drive: (h: SweepHarness) => Promise<RpcResponseEnvelope>;
  expect: (data: unknown) => void;
  allow?: { rule: string; path: string; reason: string }[];
};
export type LeakFixture =
  | Driven
  | {
      noHostSecret: { producers: readonly string[]; reason: string };
    };

const anthropic = 'sk-ant-api03-CANARY_Anthropic_' + 'a1B'.repeat(24) + 'An7X';
const provider = 'sk-or-v1-CANARY_Provider_' + 'b2C'.repeat(16) + 'Pr8Y';
const gemini = 'AIzaSyCANARY_Gemini_' + 'c3D'.repeat(8) + 'Gm9Z';
const botToken = '123456789:CANARY_Bot_0123456789abcdefBt6Q';
const deviceToken = 'ptr1.CANARY_Device_0123456789abcdefDv5W';
const remoteUrl = 'https://canary-user:CANARY_TOKEN@example.invalid/r.git';
export const canaries = [
  'CANARY_',
  'canary-user',
  ...[anthropic, provider, gemini, botToken, deviceToken].map((value) =>
    value.slice(-4),
  ),
];

const root = '/sweep';
const model = { id: 'claude-sonnet-4-5', name: 'Sweep', contextLength: 8192 };
const authSecrets = {
  setProviderKey: async () => assert.fail('unexpected write'),
  deleteProviderKey: async () => assert.fail('unexpected delete'),
  getCredential: async () => anthropic,
  hasCredential: async () => Boolean(anthropic),
  getProviderKey: async (id: string) =>
    id === 'antigravity' || id === 'gemini' ? gemini : provider,
  hasProviderKey: async () => Boolean(provider),
};
const providerId = 'openrouter';
const settings: Record<string, unknown> = {
  authMethod: 'thirdParty',
  anthropicProviderId: providerId,
  'llm.defaultProvider': providerId,
  'provider.openrouter.baseUrl':
    'https://user:password-sentinel@example.invalid/v1',
  'provider.z-ai.baseUrl': 'https://example.invalid/v1?token=query-sentinel',
  // Not on this computer: the health check echoes only scheme://host:port.
  'provider.unsloth-studio.baseUrl':
    'https://canary-user:CANARY_TOKEN@example.invalid:8443/v1?token=query-sentinel',
  'webSearch.providers': ['tavily'],
  'webSearch.maxResults': 7,
  'canvas.maxRunningSessions': 15,
};
const read = (key: string, fallback?: unknown) => settings[key] ?? fallback;
const scopeResolver = {
  write: async () => undefined,
  getActivePath: () => root,
  effectiveKey: (key: string) => key,
  read: (key: string) => read(key),
};
const workspace = {
  getConfiguration: (_section: string, key: string, fallback?: unknown) =>
    read(key, fallback),
  setConfiguration: async () => undefined,
  getWorkspaceRoot: () => root,
  getWorkspaceFolders: () => [root],
};
const sdk = {
  getHealth: () => ({ status: 'available' }),
  clearModelCache: () => undefined,
};
const sessions = {
  probe: async () => ({
    antigravity: {
      installed: true,
      authenticated: true,
      signInHint: 'signed in',
    },
  }),
};
const ambient = { read: async () => ({ state: 'connected' }) };
const codex = {
  getTokenStatus: async () => ({ authenticated: true, stale: false }),
};
const telemetry = {
  captureException: (error: Error) => {
    throw error;
  },
};
const discovery = {
  getCopilotModels: async () => [model],
  getCodexModels: async () => [model],
};
const storage = { get: async () => provider };
const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  trace: () => undefined,
};

// Match only the branch discriminators. Additional fields must reach the leak check.
function contains(data: unknown, branch: unknown): boolean {
  if (Array.isArray(branch)) {
    if (!Array.isArray(data)) return false;
    if (!branch.length) return !data.length;
    return branch.every((row) => data.some((item) => contains(item, row)));
  }
  if (!branch || typeof branch !== 'object') return Object.is(data, branch);
  return (
    !!data &&
    typeof data === 'object' &&
    Object.entries(branch).every(
      ([key, value]) =>
        Object.hasOwn(data, key) && contains(Reflect.get(data, key), value),
    )
  );
}

type Registration = { register(): void };
type Family = (h: SweepHarness) => void;
const route = 'auth:getEffectiveRoute';
const saved = { status: 'saved' };

// These handler classes are absent from the public barrel.
// Keep the test loader in the spec, outside the application compiler's type environment.
export interface InternalHandlers {
  GitWorkflowRpcHandlers: typeof import('../../../../libs/backend/rpc-handlers/src/lib/handlers/git-workflow-rpc.handlers').GitWorkflowRpcHandlers;
  GitChangeSetRpcHandlers: typeof import('../../../../libs/backend/rpc-handlers/src/lib/handlers/git-change-set-rpc.handlers').GitChangeSetRpcHandlers;
  TasksEvidenceRpcHandlers: typeof import('../../../../libs/backend/rpc-handlers/src/lib/handlers/tasks-evidence-rpc.handlers').TasksEvidenceRpcHandlers;
  SurfaceRpcHandlers: typeof import('../../../../libs/backend/rpc-handlers/src/lib/handlers/surface-rpc.handlers').SurfaceRpcHandlers;
  PeerSessionRpcHandlers: typeof import('../../../../libs/backend/rpc-handlers/src/lib/handlers/peer-session-rpc.handlers').PeerSessionRpcHandlers;
  DiagnosticsConsentRpcHandlers: typeof import('../../../../libs/backend/rpc-handlers/src/lib/handlers/diagnostics-consent-rpc.handlers').DiagnosticsConsentRpcHandlers;
}

export class SweepHarness {
  private readonly scope = container.createChildContainer();
  readonly rpc = new RpcHandler(
    logger as unknown as Logger,
    undefined,
    undefined,
  );
  readonly native = new NativeApiKeyAccess(authSecrets);
  readonly checks = new handlers.ConnectionCheckRecorder();
  readonly config = {
    get: read,
    getWithDefault: read,
    set: async () => undefined,
  };

  constructor(
    readonly method: Method,
    readonly internal: InternalHandlers,
    readonly mode:
      'normal' | 'pre-fix' | 'missing-provider' | 'storage-error' = 'normal',
  ) {
    this.scope.registerInstance(TOKENS.RPC_HANDLER, this.rpc);
    this.scope.registerInstance(TOKENS.LOGGER, logger);
    this.scope.registerInstance(PLATFORM_TOKENS.SECRET_STORAGE, storage);
  }

  // Bind partial adapters at the constructor boundary. Never fall back to host DI.
  bind(instance: Registration) {
    instance.register();
  }

  register<T extends Registration, Args extends unknown[]>(
    Handler: new (...args: Args) => T,
    ...ports: unknown[]
  ) {
    const instance: T = Reflect.construct(Handler, [
      this.scope.resolve(TOKENS.LOGGER),
      this.scope.resolve(TOKENS.RPC_HANDLER),
      ...ports,
    ]);
    this.scope.registerInstance(Handler, instance);
    this.scope.resolve(Handler).register();
    return instance;
  }

  async call(params: unknown): Promise<RpcResponseEnvelope> {
    return handlers.runWithRpcSource(
      { kind: 'remote', deviceId: 'device', clientId: 'client' },
      async () => {
        const invoke = (method: Method, input: unknown) =>
          this.rpc.handleMessage({
            method,
            params: input,
            correlationId: 'sweep',
          });
        if (this.method === route) {
          const auth = await invoke('auth:getAuthStatus', {});
          assert(auth.success);
          const status = auth.data as {
            nativeApiKeyStatus: Record<string, { keyHint: string }>;
          };
          const key = status.nativeApiKeyStatus['gemini-api'];
          const expected = { ...saved, keyHint: '•••• ' + gemini.slice(-4) };
          assert.match(key.keyHint, /^•••• .{4}$/u);
          assert(
            auth.success &&
              contains(auth.data, {
                nativeApiKeyStatus: { 'gemini-api': expected },
              }),
            'internal auth status must contain the seeded Gemini hint',
          );
          if (this.mode === 'pre-fix') {
            // Preserve the real route construction and restore only its old projection.
            const fixed = await invoke(route, params);
            assert(fixed.success);
            const result = fixed.data as { providers: { id: string }[] };
            this.rpc.registerMethod(route, async () => ({
              ...result,
              providers: result.providers.map((row) =>
                row.id === 'gemini-api'
                  ? { ...row, nativeApiKeyStatus: key }
                  : row,
              ),
            }));
          }
        }
        const response = await invoke(this.method, params);
        const policy = remotePolicyOf(this.method);
        const data =
          response.success && 'redact' in policy
            ? policy.redact(response.data)
            : response.data;
        return { ...response, type: 'rpc:response', data };
      },
    );
  }
}

function drive(
  register: Family,
  branch: unknown,
  params: unknown = {},
  allow?: Driven['allow'],
): Driven {
  return {
    async drive(h) {
      register(h);
      return h.call(params);
    },
    expect(data) {
      assert(
        contains(data, branch),
        'expected ' + JSON.stringify(branch) + ' in ' + JSON.stringify(data),
      );
    },
    allow,
  };
}
export type DriveFixture = typeof drive;

function llm(h: SweepHarness) {
  h.register(
    handlers.LlmRpcHandlers,
    telemetry,
    storage,
    discovery,
    h.config,
    authSecrets,
    h.checks,
    undefined,
    h.native,
    sessions,
  );
}

function auth(h: SweepHarness) {
  const draft = {
    verify: async () => ({ outcome: 'verified', latencyMs: 3 }),
    cancel: async () => ({ cancelled: true }),
  };
  h.register(
    handlers.AuthRpcHandlers,
    h.config,
    authSecrets,
    sdk,
    {},
    { resolveActiveAuth: () => ({ authMethod: 'thirdParty', providerId }) },
    codex,
    {},
    { performHealthCheck: async () => ({ available: true }) },
    telemetry,
    scopeResolver,
    draft,
    h.checks,
    h.native,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { read: async () => ({ installed: true, ready: true }) },
    sessions,
    ambient,
  );
  if (h.method === route && h.mode !== 'missing-provider') llm(h);
}

function localHealth(h: SweepHarness) {
  h.register(handlers.LocalProviderHealthRpcHandlers, h.config, authSecrets);
}

function webSearch(h: SweepHarness) {
  h.register(handlers.WebSearchRpcHandlers, storage, workspace, telemetry);
}

const id = 'abcdefab-1234-4567-8abc-abcdefabcdef';
const ok = { ok: true };
const success = { success: true };
const broadcaster = { broadcastMessage: async () => undefined };
const dispose = () => undefined;
const cli = {
  id,
  name: 'Test agent',
  providerId,
  credentialSource: 'instance',
};
const cliRegistry = {
  listAgents: async () => [cli],
  testConnection: async () => success,
};
const models = {
  registerDynamicFetcher: () => undefined,
  reapplyTiersForWarmedCatalog: () => undefined,
  fetchModels: async (_id: string, key: string) => {
    assert.equal(key, provider);
    return { source: 'live', models: [model], totalCount: 1 };
  },
  getModelTiers: () => ({ sonnet: model.id }),
  setModelTier: async () => undefined,
  clearModelTier: async () => undefined,
};
const custom = {
  id: 'custom-sweep',
  name: 'Sweep',
  lane: 'openai',
  baseUrl: 'https://example.invalid/v1',
  defaultTiers: { sonnet: model.id, opus: model.id, haiku: model.id },
};
const snapshot = {
  status: 'available',
  owner: 'claude',
  windows: [{ used: 1 }],
};
function providers(h: SweepHarness) {
  h.register(
    handlers.ProviderRpcHandlers,
    h.config,
    authSecrets,
    models,
    {},
    sdk,
    { active: () => ({ ANTHROPIC_API_KEY: anthropic }) },
    {},
    codex,
    {},
    telemetry,
    { load: () => ({ entries: [custom], dropped: [] }), get: () => custom },
    h.checks,
    {
      ownerSnapshotForProvider: async () => ({ kind: 'owner', snapshot }),
      snapshot: async () => ({ owners: [snapshot] }),
    },
    {},
    ambient,
    { getEligibility: async () => ({ eligible: true, providerId }) },
  );
}
const account = {
  profileId: id,
  provider: 'claude',
  label: 'Work',
  state: 'signed-in',
  accessToken: deviceToken,
};
function accounts(h: SweepHarness) {
  h.register(
    handlers.ProviderAccountRpcHandlers,
    {
      list: () => [account],
      selection: () => ({ profileId: id, revision: 1 }),
    },
    workspace,
    broadcaster,
    { onStateChanged: () => dispose, readStatus: async () => ({ code: 'ok' }) },
    ambient,
  );
}
function ptahCli(h: SweepHarness) {
  h.register(
    handlers.PtahCliRpcHandlers,
    cliRegistry,
    telemetry,
    models,
    authSecrets,
  );
}
function voice(h: SweepHarness) {
  const local = {
    isReady: async () => ({ ready: true }),
    downloadModel: async () => ({ alreadyPresent: true }),
    listVoices: async () => [{ id: 'alto', label: 'Alto', apiKey: provider }],
    transcribe: async () => ({ text: 'hello' }),
    synthesize: async () => ({
      audio: Buffer.from('sound'),
      mimeType: 'audio/wav',
    }),
  };
  h.register(
    handlers.VoiceRpcHandlers,
    workspace,
    {
      activeProviderId: () => 'elevenlabs',
      activeStt: () => local,
      activeTts: () => local,
      setProvider: async () => undefined,
      downloadEvents: { onDownload: () => ({ dispose }) },
    },
    {
      getTts: () => local,
      getStt: () => local,
      listProviders: () => [
        { id: 'elevenlabs', supports: { tts: true, stt: true } },
      ],
    },
    broadcaster,
    { isConfigured: () => Boolean(provider), getKey: () => provider },
    { testConnection: async () => success },
  );
}
function git(h: SweepHarness) {
  h.register(
    handlers.GitRpcHandlers,
    workspace,
    {
      getBranches: respond({ branches: ['main'] }),
      getWorktrees: respond([{ path: root }]),
      diffFile: respond({ ...diff, originalPath: diff.path }),
      reviewFile: respond(diff),
      reviewChanges: respond({ files: [diff] }),
      showFile: respond({ content: 'save()' }),
      resolveRepositoryRoot: async (dir: string) => dir,
      getTags: respond({ tags: ['v1'] }),
      stashList: respond({ entries: [commit] }),
      stashShow: respond(diff),
      getLastCommit: respond(commit),
      getRemotes: async () => ({
        remotes: [{ name: 'origin', fetchUrl: remoteUrl, pushUrl: remoteUrl }],
      }),
      getGitInfo: async () => ({
        isGitRepo: true,
        branch: {
          branch: 'main',
          upstream: 'origin/main',
          ahead: 1,
          behind: 0,
        },
        files: [],
      }),
    },
    broadcaster,
    {},
  );
}
const message = { clientMessageId: id, content: 'queued question' };
function queued(h: SweepHarness) {
  const item = {
    ...message,
    files: [root + '/' + deviceToken],
    images: [{ mediaType: 'image/png', data: provider }],
  };
  const chatSession = {
    startSession: respond(session),
    continueSession: respond(success),
    resumeSession: respond(session),
    abortSession: respond(success),
    noteTabClosed: respond(success),
    getRunningAgents: respond({ agents: [child] }),
    listBackgroundAgents: () => ({ agents: [child] }),
  };
  h.register(
    handlers.ChatRpcHandlers,
    telemetry,
    {},
    {},
    chatSession,
    { readPage: respond({ events: [event] }) },
    { isAttached: () => false },
    { listPendingQuestions: () => [pending] },
    { check: respond({ available: true }), carryOver: respond(session) },
    {
      listUiDescriptors: () => [session],
      cancelQueuedStart: respond({ kind: 'cancelled' }),
      dismissFailedStart: respond({ kind: 'dismissed' }),
    },
    { updateViewport: respond(undefined) },
    { list: () => [item], withdraw: respond(true), steer: respond(ok) },
    workspace,
    broadcaster,
    { route: async () => ({ kind: 'ordinary' as const }) },
  );
}
function motion(h: SweepHarness) {
  h.register(handlers.SettingsRpcHandlers, {}, {}, {}, {}, workspace);
}
const platform = 'telegram';
function gateway(h: SweepHarness) {
  const binding = { id, platform, pairingCode: deviceToken };
  h.register(
    handlers.GatewayRpcHandlers,
    {
      on: () => dispose,
      status: () => ({
        enabled: true,
        adapters: [{ platform, running: true, botToken }],
      }),
      getDiscordAppId: () => '12345',
      stop: async () => undefined,
      sendTest: async () => ok,
      detachSession: () => ({ ...ok, binding }),
      listMessages: () => [{ id, bindingId: id, body: 'hello', botToken }],
    },
    broadcaster,
    { assertNotBotOwned: async () => undefined },
  );
}
const bot = {
  id,
  revision: 1,
  name: 'Assistant',
  description: 'Local',
  enabled: true,
  scope: { kind: 'user' },
  runtime: { kind: 'default' },
  archivedAt: null,
  updatedAt: 1,
};
const record = {
  ...bot,
  schemaVersion: 2,
  instructions: 'Help',
  memoryScope: { kind: 'private' },
  skills: [],
  triggers: [],
  toolRequirements: { allow: [], deny: [] },
  approvalRules: { mode: 'ask' },
  createdAt: 1,
  origin: { kind: 'manual' },
};
function bots(h: SweepHarness) {
  const service = {
    list: async () => ({
      executionAvailable: false,
      summaries: [bot],
      unidentifiedRowCount: 0,
      unreadable: [],
      archivedCount: 0,
    }),
    archive: respond(botWrite),
    restore: respond(botWrite),
    setEnabled: respond(botWrite),
    getAvatar: respond(avatar),
    uploadAvatar: respond({ imageId: id }),
    delete: respond({
      id,
      tombstoned: true,
      retention,
      removed: { memory: 0, history: 0, avatars: 1 },
    }),
    previewImport: respond({
      executionAvailable: false,
      items: [],
      diagnostics: [],
    }),
    get: async () => ({ executionAvailable: false, record, diagnostics: [] }),
  };
  const handler = Reflect.construct(handlers.BotsRpcHandlers, [
    h.rpc,
    () => {
      if (h.mode === 'storage-error')
        throw new Error('Cannot open storage ' + deviceToken);
      return service;
    },
    workspace,
    logger,
  ]);
  handler.register();
}

const permission = {
  getPermissionLevel: () => 'ask',
  setPermissionLevel: () => undefined,
};
function config(h: SweepHarness) {
  const setting = (value: string) => ({
    get: () => value,
    set: async () => undefined,
  });
  if (h.method === 'config:getScopes') {
    h.register(
      handlers.ConfigScopeRpcHandlers,
      {
        ...scopeResolver,
        inspect: () => [{ key: 'authMethod', value: 'thirdParty' }],
        hasOverride: () => true,
      },
      sdk,
      {},
    );
    return;
  }
  h.register(
    handlers.ConfigRpcHandlers,
    h.config,
    {
      ...sdk,
      getActiveSessionIds: () => [],
      getSupportedModels: async () => [
        { value: model.id, displayName: model.name },
      ],
      getApiModels: async () => [],
    },
    {
      ...models,
      resolveActiveProviderId: () => providerId,
      getCachedModelIds: () => [model.id],
    },
    permission,
    {
      resolve: () => model.id,
      detectTier: () => 'sonnet',
      isSubscriptionCovered: () => false,
    },
    telemetry,
    { selectedModel: setting(model.id) },
    { effort: setting('high') },
    { ensureHydrated: async () => true },
    undefined,
    undefined,
    scopeResolver,
    { active: () => ({ ANTHROPIC_API_KEY: anthropic }) },
    undefined,
    new handlers.PermissionTransitionGuard(logger),
    workspace,
  );
}

const repo = { owner: 'example', name: 'project' };
const attempt = { attemptId: 'attempt-1' };
const run = {
  ...attempt,
  repo,
  prNumber: 42,
  headSha: 'a'.repeat(40),
  trigger: 'manual',
  configHash: null,
  status: 'succeeded',
  createdAt: '2026-01-01T00:00:00Z',
  startedAt: null,
  completedAt: null,
  deadlineAt: null,
  coverage: ['save'],
  stages: [],
};
const finding = { title: 'Lost update', line: 3, path: 'src/save.ts' };
function review(h: SweepHarness) {
  const repositories = [
    { ...repo, enabled: true, dryRun: true, publicationPaused: false },
  ];
  const preferences = {
    repositories,
    maintainerLogins: ['maintainer'],
    pollMinutes: 30,
    globalPublicationPaused: true,
    laneCapPerPr: 6,
    confidenceFloor: 0.8,
    maxNewInline: 10,
    fallbackFamilies: [],
  };
  const query = {
    getRun: async () => run,
    listRuns: async () => ({
      runs: [run],
      nextCursor: null,
      poll: {
        status: 'succeeded',
        error: null,
        lastSuccessAt: run.createdAt,
        lastErrorAt: null,
      },
    }),
    listFindings: async (_id: string, secrets: string[]) => {
      assert(secrets.includes(botToken));
      return [
        {
          ...finding,
          schemaVersion: 1,
          lens: 'correctness-lifecycle',
          failureMode: 'overwrite',
          affectedBehavior: 'save',
          scenario: 'concurrent edits',
          evidence: [{ path: finding.path, line: 3, excerpt: 'save()' }],
          affectedCaller: null,
          severity: 'Major',
          category: 'functional',
          confidence: 0.9,
          verification: 'cross-family',
          suggestedDiff: null,
          fixPrompt: 'serialize writes',
        },
      ];
    },
    listPublishedTitles: async () => [
      { ...finding, findingId: 'f1', publishedTitle: finding.title },
    ],
  };
  h.register(
    handlers.ReviewRpcHandlers,
    query,
    {
      getSettings: async () => preferences,
      listRepositories: async () => repositories,
      getLiveGate: async () => null,
    },
    {
      exportRun: async () => ({
        fileName: 'review.md',
        content: finding.title,
      }),
    },
    { hasToken: async () => Boolean(botToken) },
    { retry: async () => undefined },
    { pollAndRecord: async () => undefined },
    { getPull: async () => ({ state: 'open', headSha: run.headSha }) },
    { get: async () => botToken },
    fetch,
    { eligibility: () => ({ eligible: true }) },
    {
      redactionSecrets: async () => [botToken, anthropic],
      baseConfig: async () => null,
      checkoutRoot: async () => null,
    },
    { replyToFinding: async () => undefined },
    { getWorkspaceFolders: () => [] },
    {
      listFindingThreads: async () => ({
        complete: true,
        threads: [
          {
            ...finding,
            id: 'thread',
            resolved: false,
            body: '### 🟠 Major · Lost update\n<!-- ptah-review:finding:f1 -->',
            replies: [],
          },
        ],
      }),
    },
    {
      read: async () => ({ settings: { pool: [], pins: {} }, corrupt: false }),
    },
    {
      list: async () => ({
        blockedModels: [],
        lanes: [
          {
            id: 'codex',
            label: 'Codex',
            family: 'openai',
            limitState: 'confirmed-room',
            catalog: {
              status: 'read',
              models: [model.id],
              truncated: false,
              verifiable: true,
            },
          },
        ],
      }),
    },
  );
}

const server = {
  name: 'example',
  serverKey: 'example',
  serverUrl: 'https://example.invalid/mcp',
};
const redirectUri = 'http://127.0.0.1/callback';
function directory(h: SweepHarness) {
  const instance = h.register(
    handlers.McpDirectoryRpcHandlers,
    workspace,
    telemetry,
    authSecrets,
    {},
    {},
    storage,
    { isRegistered: () => false },
  );
  // The constructor owns these adapters. Replace their I/O before dispatch,
  // retaining the registry's reference to the original provider instance.
  Object.assign(Reflect.get(instance, 'registryProvider'), {
    listServers: async () => ({ servers: [server] }),
    getPopular: async () => [server],
    getServerDetails: async () => server,
  });
  Object.assign(Reflect.get(instance, 'oauthService'), {
    describeRedirectUri: async () => redirectUri,
    status: async () => (deviceToken ? 'connected' : 'disconnected'),
    probeDiscovery: async () => ({ dynamicRegistration: true }),
  });
  Object.assign(Reflect.get(instance, 'oauthManifest'), {
    list: () => [server],
  });
  Object.assign(Reflect.get(instance, 'installService'), {
    uninstall: async () => [{ target: 'claude', success: true }],
  });
}
const pluginConfig = { enabledPluginIds: ['sweep'], lastUpdated: 1 };
const loader = {
  resolvePluginPaths: () => [root],
  hasWorkspaceState: () => true,
  getWorkspacePluginConfig: () => pluginConfig,
  getConfigHomeStatus: () => ({ state: 'ready' }),
};
function plugins(h: SweepHarness) {
  h.register(
    handlers.PluginRpcHandlers,
    {
      ...loader,
      getAvailablePlugins: () => [skill],
      discoverSkillsForPlugins: () => [skill],
      getWorkspacePluginConfigForWrite: respond(pluginConfig),
      saveWorkspacePluginConfig: respond(undefined),
    },
    { propagateWithReport: respond({ health }) },
    workspace,
    { invalidateCache: dispose },
    telemetry,
    {
      listMarketplaces: () => ({ marketplaces: [market] }),
      browse: respond({ plugins: [skill] }),
      removeMarketplace: respond(true),
    },
    { uninstall: respond(true) },
    { findInstalled: () => ({ mcpServers: [] }) },
    { isRegistered: () => false },
  );
}
const skill = { id: 'sweep', name: 'Sweep', description: 'test skill' };
const health = {
  workspaceRoot: root,
  targets: [{ target: 'claude', detected: true }],
};
function harness(h: SweepHarness) {
  h.register(
    handlers.HarnessRpcHandlers,
    telemetry,
    loader,
    {},
    workspace,
    {},
    {
      resolve: () => ({
        get: async () => ({ sessionId: id, skills: [skill] }),
      }),
    },
    { discoverAvailableSkills: () => [skill], getAvailableAgents: () => [cli] },
    {
      buildSuggestionFromPersona: async () => ({ skills: [skill] }),
      analyzeIntent: async () => ({ intent: 'review' }),
    },
    { designSubagentFleet: async () => ({ agents: [cli] }) },
    { generateSkillSpecs: async () => ({ skills: [skill] }) },
    { generateComprehensiveDocument: async () => ({ content: 'Document' }) },
    {
      buildPromptSections: () => ({ role: 'Review' }),
      buildClaudeMdContent: () => 'Instructions',
    },
    {
      writePresetToDisk: async () => '/sweep/preset',
      sanitizeFileName: () => 'preset',
    },
    {},
    { composePrompt: async () => ({ prompt: 'Configure' }) },
    { discoverMcpServers: async () => ({ servers: [server] }) },
    {},
    {},
    {
      health: async () => health,
      reconcile: async () => health,
      remove: async () => health,
    },
    { getSelection: async () => ({ selectedSkillIds: [skill.id] }) },
  );
}
function notice(h: SweepHarness) {
  h.register(handlers.InstallScopeNoticeRpcHandlers, {
    readNotice: async () => ({
      counts: { retired: 1, removed: 1, kept: 0, onDisk: 0 },
      keptPaths: [],
      onDisk: [],
    }),
    dismissNotice: async () => true,
  });
}
const lane = { cli: 'codex', installed: true };
const detect = {
  detectAll: async () => [lane],
  refresh: async () => [lane],
  getAdapter: () => ({ capabilities: () => ({}) }),
};
const startedAt = '2026-01-01T00:00:00Z';
const pending = { agentId: id, requestId: id, laneGeneration: startedAt };
function agent(h: SweepHarness) {
  const runtime = {
    handleResponse: () => true,
    getPendingCliAgentPermissions: () => [pending],
    resumeRequest: async () => ({ agentId: id }),
  };
  h.register(
    handlers.AgentRpcHandlers,
    detect,
    cliRegistry,
    {
      stop: async () => ({ status: 'stopped' }),
      findAgentInfo: () => ({
        status: 'running',
        parentSessionId: id,
        startedAt,
      }),
    },
    {},
    workspace,
    {
      get: (_key: string, fallback: unknown) =>
        fallback === false ? true : fallback,
    },
    {
      listAll: async () => ({
        codex: [model],
        copilot: [],
        cursor: [],
        antigravity: [],
        opencode: [],
        pi: [],
        grok: [],
      }),
    },
    {
      isRegistered: () =>
        h.method === 'agent:pendingPermissions' ||
        h.method === 'agent:permissionResponse',
      resolve: () => runtime,
    },
    authSecrets,
    {},
    {},
    { getStatus: async () => ({ configured: true }) },
    new handlers.PermissionTransitionGuard(logger),
  );
}

const session = { sessionId: id };
const project = { workspaceRoot: root };
const running = { status: 'running' };
const targetAgent = { agentId: id };
const receipt = { ...targetAgent, messageId: id };
const delivery = { deliveryId: 'lane-delivery:' + id };
const port = (value: unknown) => ({
  isRegistered: () => true,
  resolve: () => value,
});
const respond = (value: unknown) => async () => value;
// A held lane turn as the coordinator stores it: host file paths and image bytes.
const queuedBody = {
  text: 'queued question',
  turn: {
    model: model.id,
    files: [root + '/.ptah/notes.txt'],
    images: [{ mediaType: 'image/png', data: 'aW1hZ2U=' }],
  },
};
function messaging(h: SweepHarness) {
  h.bind(
    Reflect.construct(handlers.AgentMessageRpcHandlers, [
      h.rpc,
      {
        preview: respond({ delivery: 'queue' }),
        send: respond(receipt),
        getReceipt: respond(receipt),
        listReceipts: respond([receipt]),
        getMessage: respond(queuedBody),
        retry: respond(receipt),
        cancel: respond(receipt),
        turnOptions: respond({
          models: [model],
          efforts: ['high'],
          commands: [],
        }),
      },
      {
        list: () => [{ id: delivery.deliveryId }],
        toView: () => delivery,
        retry: respond(delivery),
        cancel: respond(delivery),
      },
      {},
    ]),
  );
}
function install(h: SweepHarness) {
  h.register(handlers.CliSetupRpcHandlers, {
    cancel: respond(true),
    getState: () => running,
  });
}
function completions(h: SweepHarness) {
  h.register(
    handlers.AutocompleteRpcHandlers,
    { searchAgents: respond({ agents: [cli] }) },
    { searchCommands: respond({ commands: [{ name: 'review' }] }) },
    telemetry,
  );
}
const fileList = { files: ['src/save.ts'] };
// A non-empty patch tells a served row from a hidden one. It needs the git
// header lines: a patch whose file name cannot be read is hidden.
const hygieneFiles = {
  files: [
    {
      path: 'src/save.ts',
      patch:
        'diff --git a/src/save.ts b/src/save.ts\n--- a/src/save.ts\n+++ b/src/save.ts\n@@ -0,0 +1 @@\n+save()\n',
    },
  ],
};
function context(h: SweepHarness) {
  h.register(
    handlers.ContextRpcHandlers,
    { getAllFiles: respond(fileList), getFileSuggestions: respond(fileList) },
    telemetry,
  );
}
const enabled = { enabled: ['review'] };
function capabilities(h: SweepHarness) {
  h.register(handlers.CapabilityRpcHandlers, workspace, {
    list: respond(enabled),
    resolve: respond(enabled),
  });
}
function indexer(h: SweepHarness) {
  h.register(handlers.IndexingRpcHandlers, {
    getStatus: respond({ state: 'paused' }),
    pause: dispose,
    cancel: dispose,
  });
}
const ready = { ready: true };
function embedding(h: SweepHarness) {
  h.register(handlers.EmbedderRpcHandlers, {
    getStatus: () => ready,
    ensureReady: respond(undefined),
    retry: respond(undefined),
  });
}
function updates(h: SweepHarness) {
  h.register(handlers.UpdateRpcHandlers, {
    triggerCheck: respond(undefined),
    markDownloaded: respond(undefined),
    getCurrentState: () => ({ status: 'downloaded' }),
  });
}
const score = { score: 80, antiPatterns: [] };
function quality(h: SweepHarness) {
  h.register(
    handlers.QualityRpcHandlers,
    { getIntelligence: respond({ qualityAssessment: score }) },
    { getHistory: () => [score], recordAssessment: respond(undefined) },
    {},
    workspace,
    {},
    telemetry,
  );
}
const cell = { kind: 'unknown' };
const profile = {
  family: 'openai',
  model: 'gpt-5',
  cells: {
    plan: cell,
    implement: cell,
    review: cell,
    research: cell,
    tests: cell,
    docs: cell,
  },
};
function matrix(h: SweepHarness) {
  h.register(
    handlers.CapabilityMatrixRpcHandlers,
    port({
      readMergedView: respond({ profiles: [profile] }),
      load: respond([]),
    }),
  );
}
function artifacts(h: SweepHarness) {
  h.register(
    handlers.ArtifactRpcHandlers,
    port({
      find: () => ({ config: { projectPath: root }, tabId: id }),
      list: respond({ artifacts: [] }),
    }),
  );
}

const identity = { id };
const corpusName = { name: 'sweep' };
const corpusEntry = { id, ...corpusName, ...project, count: 2 };
const deleted = { deleted: 1 };
function corpus(h: SweepHarness) {
  h.register(
    handlers.CorpusRpcHandlers,
    {
      listCorpora: () => [corpusEntry],
      buildCorpus: respond(corpusEntry),
      primeCorpus: respond(session),
      reprimeCorpus: respond(session),
      queryCorpus: respond(session),
      rebuildCorpus: respond({ added: 1, removed: 0 }),
      deleteCorpus: respond({ deleted: true }),
    },
    { suggestCorpora: () => [{ suggestedName: 'sweep', filter: corpusName }] },
  );
}
function jobs(h: SweepHarness) {
  h.register(handlers.CronRpcHandlers, {
    list: () => [identity],
    get: () => identity,
    delete: () => true,
    runs: () => [session],
    nextFire: () => 1000,
  });
}
const note = {
  id,
  ...project,
  ...session,
  subject: 'Review',
  content: 'Review changes',
};
const query = { query: 'Review' };
const page = { rows: [note], total: 1 };
const memories = { memories: [note] };
function observations(h: SweepHarness) {
  h.register(
    handlers.MemRpcHandlers,
    {
      searchIndex: respond(page),
      timeline: () => page,
      getObservations: () => memories,
    },
    { recordUse: dispose },
    workspace,
  );
}
const active = { enabled: true };
function memory(h: SweepHarness) {
  const chunk = { id, memoryId: id, text: note.content };
  const stats = {
    outcome: 'completed',
    created: 1,
    extracted: 1,
    merged: 0,
    skipped: 0,
  };
  const triggers = {
    userPromptSubmit: active,
    postToolUse: active,
    turnComplete: active,
    episode: active,
    sessionEnd: active,
    bootScan: true,
  };
  h.register(
    handlers.MemoryRpcHandlers,
    {
      list: () => ({ ...memories, total: 1 }),
      getActiveById: () => note,
      getChunksAsync: respond([chunk]),
      recordUse: dispose,
      setPinned: () => true,
      forget: dispose,
      rebuildIndex: respond({ indexed: 1 }),
      graphSnapshot: respond({ nodes: [note], edges: [] }),
      stats: () => ({ core: 1 }),
      purgeBySubjectPattern: () => 1,
      listQuarantined: () => page,
      restoreQuarantined: () => ({ restored: 1 }),
    },
    {
      count: () => 1,
      searchAsync: respond({ items: [identity], total: 1 }),
      purgeJunk: () => 1,
    },
    { searchRich: respond({ hits: [{ memory: note, chunk, score: 1 }] }) },
    { curate: respond(stats), pushEvent: dispose },
    {
      getSnapshot: respond({
        lastRunStats: stats,
        recentEvents: [],
        dbHealth: { coherent: true },
        triggers,
      }),
    },
    {
      ...workspace,
      getConfiguration: (_section: string, _key: string, fallback: unknown) =>
        typeof fallback === 'boolean' ? true : fallback,
    },
  );
}

const taskId = 'TASK_2026_2466_f5f4';
const taskRef = { taskId };
const task = {
  id: taskId,
  folderName: taskId,
  title: 'Review',
  status: 'in_progress',
  labels: [],
};
const taskResult = { ...success, task };
const batch = { batchId: '20261010-100000' };
const bulk = { results: [{ taskId, ok: true }] };
const file = { ...taskRef, file: IMPLEMENTATION_PLAN_FILE };
function tasks(h: SweepHarness) {
  const write = respond(taskResult);
  const index = {
    onDidChangeIndex: dispose,
    ensureStarted: respond(undefined),
    applyFolderChange: respond(undefined),
    list: respond({
      tasks: [task],
      excluded: [],
      excludedCount: 0,
      specsDirExists: true,
    }),
    getDetail: respond(task),
    readArtifact: respond(task.title),
    readFolderMarkdown: respond({ content: task.title }),
    listFolderEntries: respond({ entries: [file] }),
    reindex: respond({ indexedCount: 1 }),
  };
  const state = (value: unknown) => ({
    get: () => value,
    set: respond(undefined),
  });
  h.register(
    handlers.TasksRpcHandlers,
    broadcaster,
    workspace,
    index,
    {
      adoptFolder: write,
      create: write,
      updateStatus: write,
      updateMetadata: write,
    },
    { generate: respond({ includedCount: 1 }) },
    {
      plan: respond({
        ok: true,
        plan: { contractVersion: 1, actions: [], warnings: [] },
      }),
    },
    { sweep: respond({ deleted: [], candidates: [task] }) },
    { savedViews: state([]), activeViewId: state(null) },
    { getDigest: respond(taskRef) },
    null,
    { get: () => ({ at: 123, skipped: {} }) },
    null,
  );
}
const hygieneRowId = `repair:${taskId}`;
function hygiene(h: SweepHarness) {
  const outcome = (value: unknown) => respond({ ok: true, value });
  h.register(handlers.TasksHygieneRpcHandlers, broadcaster, workspace, {
    plan: outcome({ planId: id, rows: [] }),
    apply: outcome(batch),
    undo: outcome(batch),
    diff: outcome(hygieneFiles),
    restore: outcome(taskRef),
    // The remote apply check accepts only rows that the held plan knows.
    successorsFor: () => new Map([[hygieneRowId, []]]),
  });
}
const tab = { ...session, tabId: id };
const metadata = {
  get: respond({ ...session, workspaceId: root, name: 'Review' }),
};
const link = { ...session, taskId };
const pr = { ...session, url: 'https://github.com/example/project/pull/42' };
function organization(h: SweepHarness) {
  const change = respond({
    ok: true,
    organization: { tasks: [], prs: [], pinned: true },
  });
  h.register(
    handlers.SessionOrganizationRpcHandlers,
    workspace,
    metadata,
    {},
    {
      onDidChange: dispose,
      queryWorkspace: () => new Map(),
      countChildren: () => new Map(),
      isAvailable: () => true,
      listTaskLinks: () => [],
      setOrganization: change,
      linkSessionTask: change,
      unlinkSessionTask: change,
      addSessionPrLink: change,
      removeSessionPrLink: change,
    },
  );
}
function handoff(h: SweepHarness) {
  h.register(
    handlers.SessionHandoffChainRpcHandlers,
    { read: respond([id]) },
    metadata,
    { status: respond(ready) },
    { find: () => undefined },
    undefined,
    undefined,
    undefined,
    {
      listTrackedAgents: () => [
        { ...targetAgent, ...running, parentSessionId: id, cli: 'codex' },
      ],
    },
  );
}
const summary = {
  version: 1,
  generatedAt: '2026-10-20T00:00:00.000Z',
  timeZone: 'UTC',
  fromDay: '2026-10-13',
  untilDayExclusive: '2026-10-20',
  facts: [],
  sources: [],
  pricing: { source: 'bundled', asOf: null },
};
const attention = {
  key: 'permission:request-1',
  generation: 12,
  kind: 'permission',
  severity: 'warning',
  label: 'Permission needed',
  actionLabel: 'Open Ptah',
  sessionTitle: 'Review',
  target: { workspaceId: 'workspace-1', sessionId: 'session-1' },
};

const clone = { kind: 'command', slug: 'sweep' };
const history = { ts: '1720000000', path: root, hasSkillMd: true };
function synthesis(h: SweepHarness) {
  const mirror = {
    listHistory: respond([history]),
    readCloneOrigin: respond(null),
    listClones: respond([clone]),
    getUserLayerRoots: () => ({ commands: root }),
    keepClone: respond(clone),
    listQuarantinedAgents: respond({ quarantined: [], notOwned: ['sweep'] }),
  };
  const scorecard = {
    getInvocationStats: () => ({ invocationCount: 5 }),
    getScorecards: () => ({ sweep: score }),
    getWinRates: () => ({ sweep: { winRate: 1 } }),
    getPhaseScorecards: () => [],
    getScorecardDetail: respond({ slug: 'sweep', rows: [score] }),
  };
  h.register(
    handlers.SkillsSynthesisRpcHandlers,
    telemetry,
    workspace,
    {
      generateProposal: respond({
        proposed: true,
        proposedBody: 'Review changes',
      }),
    },
    {
      listAll: () => [clone],
      getBySlug: () => clone,
      setDiverged: dispose,
      setPending: dispose,
    },
    mirror,
    {
      listSpecs: respond([taskRef]),
      harvest: respond({ harvested: 1 }),
      clearStaleSpecs: respond({
        cleared: 1,
        mode: 'archive',
        taskIds: [taskId],
      }),
    },
    scorecard,
    { resolve: () => active },
    port({
      layersForPath: () => ({ machine: {}, workspace: {} }),
      update: respond(undefined),
      listForClassification: respond(null),
    }),
  );
}
const listedSkill = { ...skill, skillId: 'sweep', installs: 42 };
function skills(h: SweepHarness) {
  h.register(
    handlers.SkillsShRpcHandlers,
    workspace,
    { search: respond([listedSkill]), invalidateInstallCaches: dispose },
    {
      listInstalled: respond([listedSkill]),
      installedSlugs: respond(new Set(['sweep'])),
      listRoots: respond([{ scope: 'workspace', slugs: ['sweep'] }]),
      uninstall: respond(success),
    },
    { propagateWithReport: respond({ health }) },
  );
}
const style = { name: 'Concise', tier: 'builtin' };
const writable = { ...style, tier: 'user' };
const decision = { path: 'none' };
function styles(h: SweepHarness) {
  h.register(
    handlers.OutputStyleRpcHandlers,
    {
      discover: respond({
        styles: [style, { ...writable, fileName: 'Concise.md' }],
        invalid: [],
        active: { ...style, missing: false },
      }),
      resolveWorkspaceRoot: () => root,
    },
    {
      save: respond({ ok: true, location: { displayPath: 'Concise.md' } }),
      delete: respond(ok),
    },
    { resolve: () => decision },
    {},
    // The global half serves the "Visual reports" switch (TASK_2026_2652).
    {
      get: read,
      set: respond(undefined),
      readGlobal: () => true,
      writeGlobal: respond(undefined),
    },
    scopeResolver,
  );
}

const botWrite = { record, diagnostics: [] };
const botRef = { id, expectedRevision: 1 };
const avatar = { mediaType: 'image/png', dataBase64: 'aGVsbG8=' };
const retention = { memory: 'keep', history: 'keep' };
const diff = { path: 'src/save.ts', ...success };
const commit = { hash: run.headSha, message: 'Save' };
const revision = { baseSha: 'b'.repeat(40), headSha: run.headSha };
function workflow(h: SweepHarness) {
  h.register(
    h.internal.GitWorkflowRpcHandlers,
    workspace,
    {
      cancelOperation: () => true,
      getLog: respond({ commits: [commit] }),
      getBranches: respond({ current: 'main' }),
      readPrStatus: respond({ number: 42 }),
    },
    { generate: respond({ message: 'Save' }) },
    {},
  );
}
const scope = {
  ...project,
  version: 1,
  sequence: 1,
  repoRoot: root,
  mode: 'follow-session',
  active: null,
  pinnedTabId: null,
  open: [],
  unresolved: false,
};
const accepted = { accepted: true };
function gitWindow(h: SweepHarness) {
  h.bind(
    Reflect.construct(handlers.GitWindowRpcHandlers, [
      h.rpc,
      port({
        isOpen: () => true,
        getScope: () => scope,
        publishScope: () => ({ ...accepted, scope }),
        setMode: () => true,
      }),
    ]),
  );
}
function watch(h: SweepHarness) {
  h.register(
    handlers.GitWatchRpcHandlers,
    workspace,
    {},
    {},
    {
      setLease: (_lease: string, roots: string[]) => ({
        watched: roots,
        evicted: [],
      }),
    },
  );
}
const display = { tabId: id, revision: 1, state: { title: 'Review' } };
function windowHost(h: SweepHarness) {
  h.register(
    handlers.DisplayWindowRpcHandlers,
    port({
      supported: true,
      isOpen: () => true,
      getState: () => display,
      publishState: () => true,
      relayAction: () => true,
    }),
  );
}
function database(h: SweepHarness) {
  h.register(
    handlers.PersistenceRpcHandlers,
    {
      unavailable: null,
      lastMigrationVersion: 2,
      db: { pragma: () => 1 },
      dbPath: root + '/db',
      reloadVecExtension: () => ok,
    },
    {},
    {
      refresh: dispose,
      getStatus: () => ({ available: true, diagnostic: ok }),
    },
  );
}
const folder = { path: root };
function folders(h: SweepHarness) {
  h.register(
    handlers.WorkspaceRpcHandlers,
    workspace,
    { getActiveFolder: () => root, setActiveFolder: dispose },
    {},
    { switchWorkspace: respond(id) },
    { scanAndImport: respond(1) },
    {},
    { isRegistered: () => false },
    { list: respond([folder]), record: respond(undefined) },
  );
}
function peers(h: SweepHarness) {
  h.register(
    h.internal.PeerSessionRpcHandlers,
    { list: respond({ sessions: [session] }) },
    { send: respond({ outcome: 'queued' }) },
    metadata,
    { assertNotBotOwned: async () => undefined },
  );
}

const location = { workspacePath: root };
const runId = { runId: id };
const guidanceTab = {
  ...location,
  tabId: id,
  workflow: 'setup-project-prompt',
};
const generationTab = { ...guidanceTab, workflow: 'setup-agent-generation' };
const effective = { provider: providerId, model: model.id };
const setupTarget = {
  readSetupPair: () => effective,
  commitSetupPair: respond(null),
  resolveSetupTarget: respond({
    kind: 'ready-sdk',
    saved: { ...effective, provenance: 'set' },
    snapshot: { providerId, model: model.id, apiKey: provider },
    target: effective,
  }),
};
const manifest = {
  ...runId,
  slug: 'sweep',
  phases: {},
  lifecycle: 'completed',
};
const analysis = {
  manifest,
  stackSummary: { source: 'analysis', items: [{ name: 'TypeScript' }] },
};
const recommendations = { skills: [skill], judge: { status: 'completed' } };
const draft = {
  ...runId,
  proposalId: id,
  proposalName: 'Review',
  items: [
    {
      itemId: id,
      name: 'TypeScript',
      kind: 'language',
      evidence: 'tsconfig.json',
      buildReasons: [],
    },
  ],
};
const preview = 'example/team/sweep';
const projectAnalysis = {
  analysis: { projectType: 'angular', frameworks: ['Angular'] },
};
const resultOf = (value: unknown) => ({ value, isErr: () => false });
function setup(h: SweepHarness) {
  const services = {
    ...setupTarget,
    getPort: () => 1234,
    getSlugDir: () => root,
    getActiveRun: () => null,
    analyzeWorkspace: respond(resultOf(manifest)),
    cancelAnalysis: dispose,
    toResponse: () => analysis,
    getStatus: respond(
      h.method === 'setup-status:get-status' ? resultOf(ready) : ready,
    ),
    findLatestResumableRun: respond({ manifest, slugDir: root }),
    list: respond([manifest]),
    loadMultiPhase: respond(analysis),
    loadByRunId: respond(analysis),
    link: respond(ok),
    generateDraft: respond({ draft: skill }),
    recommendAnalysis: respond(recommendations),
    recommend: respond([skill]),
    select: () => [{ skill, score: 1, evidence: [] }],
    readSkillReview: respond({
      review: recommendations,
      reviewedAt: startedAt,
    }),
    writeSkillReview: respond(true),
    getGuidance: respond({ content: 'Review' }),
    hasScripts: () => false,
    inspectScripts: () => ({ hasScripts: false, scriptFiles: [] }),
    computeContentHash: () => run.headSha,
  };
  const instance = h.register(
    handlers.SetupRpcHandlers,
    loader,
    workspace,
    {
      resolve: (token: unknown) =>
        token === PLATFORM_TOKENS.MEMORY_WRITER ? null : services,
    },
    telemetry,
    { search: respond([skill]) },
  );
  if (h.method === 'wizard:cancel-skill-install') {
    // Map.set, not the file's own async `set` — void-mark so the
    // degradation-audit floating-promise heuristic (name-only, not
    // type-aware) does not mistake this synchronous call for the other one.
    void Reflect.get(instance, 'skillInstallRuns').set(
      id,
      new AbortController(),
    );
  }
}
function prompts(h: SweepHarness) {
  const state = { ...active, generatedAt: startedAt };
  return h.register(
    handlers.EnhancedPromptsRpcHandlers,
    {
      getStatus: respond(state),
      setEnabled: respond(undefined),
      getFullCombinedPromptContent: respond('Review'),
      runWizard: respond({ ...success, state }),
      regenerate: respond({ ...success, status: state }),
    },
    {},
    loader,
    setupTarget,
    setupTarget,
    workspace,
    {},
    telemetry,
    broadcaster,
  );
}
function generation(h: SweepHarness) {
  h.register(
    handlers.WizardGenerationRpcHandlers,
    loader,
    workspace,
    port({ getCurrentSession: () => null }),
    telemetry,
    { locateBound: respond(null) },
    { abort: () => true },
    { preview: respond({ agents: [cli] }) },
  );
}

const market = { source: 'example/team' };
const external = { pluginId: 'external:example/team/sweep' };
const machine = { machineId: id };
const remoteSession = { ...machine, ...session };
const machineWorkspace = { ...machine, workspaceId: id };
const preflight = {
  keyring: 'available',
  credentialStorage: 'keyring',
  decision: 'allowed',
};
function machines(h: SweepHarness) {
  h.bind(
    Reflect.construct(MachinesRpcHandlers, [
      h.rpc,
      {
        list: respond([machine]),
        sshAliases: respond(['work']),
        readiness: respond(ready),
        attach: respond(session),
        detach: respond(ok),
        storagePreflight: respond(preflight),
        call: async (_machine: string, method: string) => {
          if (method === 'workspaces.list') return [project];
          if (method === 'sessions.list') return [session];
          return method === 'permission.respond' ? ok : session;
        },
      },
    ]),
  );
}
const surfaceRef = { routingId: id, surfaceId: id };
const operationId = 'op-1700000000000-abcdefgh';
const operation = { ...surfaceRef, revision: 1, operationId };
const applied = { status: 'applied', operationId, revision: 2 };
function surface(h: SweepHarness) {
  h.register(
    h.internal.SurfaceRpcHandlers,
    {
      read: () => surfaceRef,
      change: () => applied,
      select: () => applied,
      operationStatus: () => applied,
      resolveAction: () => ({ status: 'declared', action: 'surface.submit' }),
      beginSubmit: () => ({
        status: 'dispatch',
        ticket: { routingId: id, message: 'Review' },
      }),
      settleSubmit: () => applied,
    },
    { dispatch: respond(accepted) },
  );
}
const viewPath = { path: root + '/sample' };
function view(h: SweepHarness) {
  h.register(handlers.FileViewRpcHandlers, {
    resolveForView: respond({
      kind: 'file',
      realPath: viewPath.path,
      lexicalPath: viewPath.path,
      root,
      sizeBytes: 8,
    }),
  });
}

const queuedItem = { ...tab, clientMessageId: id };
const child = {
  ...targetAgent,
  toolCallId: id,
  agentType: 'review',
  ...running,
  startedAt: 1,
};
const event = { id, eventType: 'message', content: 'Review' };
function subagents(h: SweepHarness) {
  h.register(
    handlers.SubagentRpcHandlers,
    {
      getResumableBySession: () => [child],
      dismissResumable: () => [id],
    },
    telemetry,
    {
      sendToSubagent: respond(undefined),
      stopSubagent: respond(undefined),
      backgroundTask: respond(true),
    },
    workspace,
    {
      readSubagentEvents: respond({
        status: 'ok',
        agentId: id,
        events: [event],
        truncated: false,
      }),
    },
    { ...metadata, dismissResumableSubagents: respond(undefined) },
  );
}
const namedSession = { ...session, name: 'Review' };
const stats = { ...session, status: 'ok', messageCount: 1 };
function sessionHandlers(h: SweepHarness) {
  const ref = {
    ...namedSession,
    workspaceId: root,
    cliSessions: [targetAgent],
    createdAt: 1,
    lastActiveAt: 2,
  };
  const closer = { complete: () => true };
  h.register(
    handlers.SessionRpcHandlers,
    {
      get: respond(ref),
      getForWorkspace: respond([ref]),
      delete: respond(undefined),
      rename: respond(undefined),
      getCliSessionsForRestore: respond([targetAgent]),
      getAgentOutputPage: respond({ output: 'Review' }),
    },
    { readStats: respond([stats]) },
    telemetry,
    workspace,
    {},
    {},
    { forkSession: respond(session), isSessionActive: () => true },
    { gateSessionAccount: respond(undefined), recordSessionStop: dispose },
    { get: () => ({ phase: 'generating' }) },
    { get: () => ({ servers: [server], notices: [] }) },
    { retitle: respond(undefined) },
    { remove: respond(undefined) },
    {},
    {
      beginDelete: respond(undefined),
      markMetadataDeleted: respond(undefined),
      completeDelete: respond('deleted'),
    },
    null,
    null,
    null,
    null,
    null,
    closer,
    null,
    null,
    closer,
    undefined,
    undefined,
    { assertNotBotOwned: async () => undefined },
  );
}

export const REMOTE_LEAK_FIXTURES: Record<RemoteReachableMethod, LeakFixture> =
  {
    ...chatWorkFixtures(drive),
    'auth:getEffectiveRoute': drive(auth, {
      providers: [{ id: 'gemini-api', nativeApiKeyStatus: saved }],
    }),
    'auth:getAuthStatus': drive(
      auth,
      { hasApiKey: true, nativeApiKeyStatus: { 'gemini-api': saved } },
      {},
      [0, 1, 7, 8, 9, 10, 11, 12].map((index) => ({
        rule: 'MASKED_HINT_PATTERN',
        path: 'data.availableProviders[' + index + '].maskedKeyDisplay',
        reason:
          'Static provider catalogue sample, independent of stored credentials',
      })),
    ),
    'auth:getApiKeyStatus': drive(auth, {
      providers: [{ provider: providerId, hasApiKey: true }],
    }),
    'auth:getStatus': drive(auth, {
      provider: providerId,
      isAuthenticated: true,
    }),
    'auth:getHealth': drive(auth, { health: { status: 'available' } }),
    'auth:testConnection': drive(auth, {
      success: true,
      health: { status: 'available' },
    }),
    'auth:checkConnection': drive(auth, { status: 'verified' }, { providerId }),
    'auth:getScope': drive(auth, { activePath: root }),
    'auth:getCodexReadiness': drive(auth, { ready: true }),
    'auth:verifyDraftConnection': drive(
      auth,
      { outcome: 'verified' },
      {
        probeId: 'probe',
        providerId,
        authMode: 'apiKey',
        credential: { kind: 'stored' },
      },
    ),
    'auth:cancelDraftVerification': drive(
      auth,
      { cancelled: true },
      { probeId: 'probe' },
    ),
    'llm:getProviderStatus': drive(llm, {
      providers: [{ name: 'gemini-api', hasApiKey: true }],
    }),
    'llm:getDefaultProvider': drive(llm, { provider: providerId }),
    'llm:getProviderBaseUrl': drive(
      llm,
      { baseUrl: 'https://example.invalid/v1' },
      { provider: providerId },
    ),
    'llm:listProviderModels': drive(
      llm,
      { models: [{ id: model.id }] },
      { provider: 'copilot' },
    ),
    'llm:listVsCodeModels': drive(llm, [{ id: model.id }]),
    'llm:setDefaultModel': drive(
      llm,
      { success: true },
      { provider: providerId, model: model.id },
    ),
    'llm:validateApiKeyFormat': drive(
      llm,
      { valid: true },
      { provider: 'anthropic', apiKey: anthropic },
    ),
    'webSearch:getApiKeyStatus': drive(
      webSearch,
      { configured: true },
      { provider: 'tavily' },
    ),
    'webSearch:getConfig': drive(webSearch, {
      providers: ['tavily'],
      maxResults: 7,
    }),
    'webSearch:setConfig': drive(
      webSearch,
      { success: true },
      { providers: ['tavily'], maxResults: 8 },
    ),
    'webSearch:test': drive(webSearch, {
      results: [{ provider: 'tavily', success: true }],
    }),
    'provider:listAccounts': drive(
      accounts,
      { ok: true, snapshot: { accounts: [{ profileId: id }] } },
      { provider: 'claude', workspaceRoot: root },
    ),
    'provider:getAccountStatus': drive(
      accounts,
      { ok: true, account: { profileId: id } },
      { provider: 'claude', profileId: id },
    ),
    'provider:getAmbientClaudeStatus': drive(
      accounts,
      { ok: true, status: { state: 'connected' } },
      { provider: 'claude' },
    ),
    'provider:getAccountUsage': drive(
      providers,
      { status: 'available', windows: snapshot.windows },
      { providerId },
    ),
    'provider:getPlanLimits': drive(providers, { owners: [snapshot] }),
    'provider:getBackgroundEligibility': drive(providers, {
      eligible: true,
      providerId,
    }),
    'provider:listModels': drive(
      providers,
      { models: [{ id: model.id }], source: 'live' },
      { providerId },
    ),
    'provider:getModelTiers': drive(
      providers,
      { sonnet: model.id },
      { providerId, scope: 'mainAgent' },
    ),
    'provider:setModelTier': drive(providers, success, {
      providerId,
      scope: 'mainAgent',
      tier: 'sonnet',
      modelId: model.id,
    }),
    'provider:clearModelTier': drive(providers, success, {
      providerId,
      scope: 'mainAgent',
      tier: 'sonnet',
    }),
    'provider:listCustomEntries': drive(providers, { entries: [custom] }),
    'provider:testCustomEntry': drive(providers, ok, { id: custom.id }),
    'provider:localHealth': drive(
      localHealth,
      {
        state: 'unavailable',
        notLocal: true,
        address: 'https://example.invalid:8443',
      },
      { providerId: 'unsloth-studio' },
    ),
    'ptahCli:list': drive(ptahCli, { agents: [cli] }),
    'ptahCli:listModels': drive(
      ptahCli,
      { source: 'live', models: [{ id: model.id }] },
      { id },
    ),
    'ptahCli:testConnection': drive(ptahCli, success, { id }),
    'voice:getConfig': drive(voice, { ok: true, config: { downloaded: true } }),
    'voice:getTtsConfig': drive(voice, {
      ok: true,
      config: { downloaded: true },
    }),
    'voice:getProviderConfig': drive(voice, {
      ok: true,
      config: { elevenlabs: { apiKeyConfigured: true } },
    }),
    'voice:listProviders': drive(voice, {
      ok: true,
      active: { tts: 'elevenlabs' },
    }),
    'voice:listVoices': drive(
      voice,
      { voices: [{ id: 'alto' }] },
      { providerId: 'elevenlabs' },
    ),
    'voice:downloadModel': drive(voice, { ok: true, alreadyPresent: true }),
    'voice:downloadTtsModel': drive(voice, { ok: true, alreadyPresent: true }),
    'voice:setProviderConfig': drive(voice, ok, { ttsProvider: 'local' }),
    'voice:testConnection': drive(voice, ok, {
      providerId: 'elevenlabs',
      apiKey: provider,
    }),
    'voice:synthesize': drive(
      voice,
      { ok: true, mimeType: 'audio/wav' },
      { text: 'hello' },
    ),
    'voice:transcribe': drive(
      voice,
      { transcript: 'hello' },
      { audioBase64: 'YWJj', mimeType: 'audio/wav' },
    ),
    'git:info': drive(git, {
      isGitRepo: true,
      branch: { upstream: 'origin/main' },
    }),
    'git:remotes': drive(git, {
      remotes: [
        {
          name: 'origin',
          fetchUrl: 'https://example.invalid/r.git',
          pushUrl: 'https://example.invalid/r.git',
        },
      ],
    }),
    'chat:queued-list': drive(
      queued,
      {
        items: [
          {
            ...message,
            files: ['(host file)'],
            images: [{ mediaType: 'image/png', data: '' }],
          },
        ],
      },
      { sessionId: id, tabId: id },
    ),
    ...permissionsLeakFixtures(),
    ...settingsLeakFixtures({
      drive,
      key: provider,
      secrets: authSecrets,
      sdk,
      scopes: scopeResolver,
      codex,
      storage,
      workspace,
      models,
      cliRegistry,
      telemetry,
      ambient,
      broadcaster,
      entry: custom,
      account,
      agentId: id,
      auth,
      llm,
      webSearch,
      ptahCli,
      voice,
      agent,
      settings: motion,
    }),
    'settings:get': drive(
      motion,
      { success: true, value: 15 },
      { key: 'canvas.maxRunningSessions' },
    ),
    'settings:getMotion': drive(motion, {
      success: true,
      preference: 'always',
    }),
    'settings:setMotion': drive(motion, success, { preference: 'always' }),
    'gateway:status': drive(gateway, {
      enabled: true,
      adapters: [{ platform, running: true }],
    }),
    'gateway:stop': drive(gateway, ok),
    'gateway:test': drive(gateway, ok, { platform }),
    'gateway:getDiscordAppId': drive(gateway, { applicationId: '12345' }),
    'gateway:detachSession': drive(
      gateway,
      { ok: true, binding: { id, pairingCode: null } },
      { bindingId: id },
    ),
    'gateway:listMessages': drive(
      gateway,
      { messages: [{ body: 'hello' }] },
      { bindingId: id },
    ),
    'bots:get': drive(bots, { record: { id, name: bot.name } }, { id }),
    'bots:list': drive(bots, { summaries: [bot] }, { workspaceRoot: root }),
    'config:autopilot-get': drive(config, {
      enabled: false,
      permissionLevel: 'ask',
    }),
    'config:autopilot-toggle': drive(
      config,
      { enabled: true, permissionLevel: 'auto-edit' },
      { enabled: true, permissionLevel: 'auto-edit' },
    ),
    'config:effort-get': drive(config, { effort: 'high' }),
    'config:effort-set': drive(
      config,
      { effort: 'medium' },
      { effort: 'medium' },
    ),
    'config:model-get': drive(config, { model: model.id }),
    'config:model-set': drive(config, success, { model: model.id }),
    'config:model-switch': drive(
      config,
      { model: model.id },
      { model: model.id },
    ),
    'config:models-list': drive(config, { models: [{ id: model.id }] }),
    'config:pricing-get': drive(config, { hydrated: true }),
    'config:getScopes': drive(
      config,
      { entries: [{ key: 'authMethod' }] },
      { keys: ['authMethod'] },
      [
        {
          rule: 'SECRET_FIELD_NAMES',
          path: 'data.entries[0].key',
          reason: 'Logical setting name authMethod',
        },
      ],
    ),
    'review:getSettings': drive(review, {
      hasToken: true,
      settings: { repositories: [repo] },
    }),
    'review:getRun': drive(review, attempt, attempt),
    'review:listRuns': drive(review, { runs: [attempt] }),
    'review:listFindings': drive(review, { findings: [finding] }, attempt),
    'review:listLanes': drive(review, { lanes: [{ id: 'codex' }] }),
    'review:listRepositories': drive(review, [repo]),
    'review:exportRun': drive(review, { fileName: 'review.md' }, attempt),
    'review:refresh': drive(review, ok, { repo }),
    'review:respondToFinding': drive(
      review,
      { ok: true, threadId: 'thread' },
      { ...attempt, ...finding, action: 'accept' },
    ),
    'review:retryHead': drive(review, ok, { repo, prNumber: 42 }),
    'review:rerun': {
      drive: async (h) => {
        review(h);
        return h.call({ ...attempt, dryRun: true });
      },
      expect: (data) =>
        assert.match((data as typeof attempt).attemptId, /^[A-Z0-9]{26}$/),
    },
    'mcpDirectory:getDetails': drive(directory, server, { name: server.name }),
    'mcpDirectory:getPopular': drive(directory, { servers: [server] }),
    'mcpDirectory:search': drive(
      directory,
      { servers: [server] },
      { query: 'example' },
    ),
    'mcpDirectory:getOAuthRedirectUri': drive(directory, { redirectUri }),
    'mcpDirectory:listOAuthConnected': drive(directory, { servers: [server] }),
    'mcpDirectory:oauthStatus': drive(
      directory,
      { state: 'connected' },
      { serverKey: server.serverKey },
    ),
    'mcpDirectory:probeOAuthDiscovery': drive(
      directory,
      { supported: true },
      { serverUrl: server.serverUrl },
    ),
    'mcpDirectory:uninstall': drive(
      directory,
      { results: [success] },
      { serverKey: server.serverKey },
    ),
    'plugins:get-config': drive(plugins, pluginConfig),
    'harness:get-install-migration-notice': drive(notice, {
      notice: { counts: { deleted: 1 } },
    }),
    'harness:dismiss-install-migration-notice': drive(notice, success),
    'harness:health': drive(harness, health),
    'harness:reconcile': drive(harness, health),
    'harness:remove': drive(harness, health, { confirm: true }),
    'harness:get-proposal': drive(
      harness,
      { proposal: { sessionId: id } },
      { sessionId: id },
    ),
    'harness:get-skill-selection': drive(harness, {
      selectedSkillIds: [skill.id],
    }),
    'harness:workflow-prompt': drive(
      harness,
      { prompt: 'Configure' },
      { mode: 'configure-harness', intent: 'review' },
    ),
    'harness:analyze-intent': drive(
      harness,
      { intent: 'review' },
      { input: 'Review the code' },
    ),
    'harness:design-agents': drive(
      harness,
      { agents: [cli] },
      { persona: 'reviewer' },
    ),
    'harness:discover-mcp': drive(harness, { servers: [server] }),
    'harness:generate-claude-md': drive(
      harness,
      { content: 'Instructions' },
      { config: pluginConfig },
    ),
    'harness:generate-document': drive(
      harness,
      { content: 'Document' },
      { config: pluginConfig },
    ),
    'harness:generate-prompt': drive(
      harness,
      { generatedPrompt: 'Review' },
      { persona: 'reviewer' },
    ),
    'harness:generate-skills': drive(
      harness,
      { skills: [skill] },
      { persona: 'reviewer' },
    ),
    'harness:save-preset': drive(
      harness,
      { presetId: 'preset' },
      { name: 'preset', config: pluginConfig },
    ),
    'harness:search-skills': drive(
      harness,
      { results: [skill] },
      { query: 'sweep' },
    ),
    'harness:suggest-config': drive(
      harness,
      { skills: [skill] },
      { personaDescription: 'reviewer' },
    ),
    'agent:getConfig': drive(agent, {
      cursorApiKeyStored: true,
      decisionModel: { configured: true },
    }),
    'agent:setConfig': drive(agent, success, { maxConcurrentAgents: 2 }),
    'agent:detectClis': drive(agent, { clis: [lane] }),
    'agent:getClaudeBuiltins': drive(agent, {
      syncedSkills: [{ id: 'anthropic-skills:sweep' }],
    }),
    'agent:listCliModels': drive(agent, { codex: [model] }),
    'agent:pendingPermissions': drive(agent, [pending]),
    'agent:permissionResponse': drive(agent, success, {
      requestId: id,
      decision: 'deny',
    }),
    'agent:resumeCliSession': drive(
      agent,
      { success: true, agentId: id },
      { cli: 'codex', task: 'review', cliSessionId: id },
    ),
    'agent:stop': drive(agent, success, { agentId: id }),
    'agent:cancelMessage': drive(messaging, receipt, receipt),
    'agent:retryMessage': drive(messaging, receipt, receipt),
    'agent:sendMessage': drive(messaging, receipt, {
      ...targetAgent,
      message: 'hello',
    }),
    'agent:getMessageReceipt': drive(messaging, receipt, receipt),
    'agent:getQueuedMessageBody': drive(
      messaging,
      {
        text: queuedBody.text,
        turn: {
          model: model.id,
          files: ['(host file)'],
          images: [{ mediaType: 'image/png', data: '' }],
        },
      },
      receipt,
    ),
    'agent:listMessageReceipts': drive(messaging, { receipts: [receipt] }),
    'agent:listParentDeliveries': drive(messaging, { deliveries: [delivery] }),
    'agent:cancelParentDelivery': drive(messaging, delivery, delivery),
    'agent:retryParentDelivery': drive(messaging, delivery, delivery),
    'agent:previewMessage': drive(
      messaging,
      { delivery: 'queue' },
      targetAgent,
    ),
    'agent:getLaneComposerOptions': drive(
      messaging,
      { efforts: ['high'] },
      targetAgent,
    ),
    'agent:cancelCliInstall': drive(
      install,
      { cancelled: true },
      { providerId: 'openai-codex' },
    ),
    'agent:getCliInstallState': drive(
      install,
      { state: running },
      { providerId: 'openai-codex' },
    ),
    'autocomplete:agents': drive(
      completions,
      { agents: [cli] },
      { query: 'test' },
    ),
    'autocomplete:commands': drive(
      completions,
      { commands: [{ name: 'review' }] },
      { query: 'rev' },
    ),
    'context:getAllFiles': drive(context, fileList, project),
    'context:getFileSuggestions': drive(context, fileList, { query: 'save' }),
    'capabilities:getState': drive(capabilities, enabled),
    'capabilities:getEffective': drive(capabilities, enabled),
    'indexing:pause': drive(indexer, { accepted: true, state: 'paused' }),
    'indexing:cancel': drive(indexer, {
      accepted: true,
      state: 'never-indexed',
    }),
    'indexing:getStatus': drive(
      indexer,
      { status: { state: 'paused' } },
      project,
    ),
    'embedder:status': drive(embedding, { status: ready }),
    'embedder:retry': drive(embedding, { ...ok, status: ready }),
    'update:check-now': drive(updates, success),
    'update:get-state': drive(updates, { state: { status: 'downloaded' } }),
    'update:mark-downloaded': drive(updates, success, { version: '1.0.0' }),
    'quality:getHistory': drive(quality, { entries: [score] }),
    'quality:getAssessment': drive(quality, {
      intelligence: { qualityAssessment: score },
    }),
    'agent:getCapabilityMatrix': drive(matrix, { profiles: [profile] }),
    'artifacts:list': drive(artifacts, { artifacts: [] }, session),
    'editor:detectTargets': drive(
      (h) => h.register(handlers.EditorRpcHandlers, { detect: respond([cli]) }),
      { targets: [cli] },
    ),
    'boot:getReadiness': drive(
      (h) =>
        h.register(handlers.BootRpcHandlers, { getReadiness: () => ready }),
      ready,
    ),
    'usage:getDimensionTotals': drive(
      (h) =>
        h.register(handlers.UsageRpcHandlers, {
          getUsageDimensionTotals: respond({ tokens: 72 }),
        }),
      { tokens: 72 },
      session,
    ),
    'agent:outcomeSignals': drive(
      (h) =>
        h.register(
          handlers.AgentOutcomeRpcHandlers,
          port({
            agentSignals: respond({ sweep: 1 }),
            isPersistent: () => true,
          }),
        ),
      { signals: { sweep: 1 } },
      { slugs: ['sweep'] },
    ),
    'agent:listDecisionModels': drive(
      (h) =>
        h.register(handlers.DecisionModelCatalogRpcHandlers, {
          list: respond({ models: [model], filter: 'all', undetermined: 0 }),
        }),
      { models: [model] },
      { source: 'ollama' },
    ),
    'agent:getLanePlanLimits': drive(
      (h) =>
        h.register(handlers.LanePlanLimitsRpcHandlers, {
          build: () => ({
            agent: { list: respond([lane]), limits: respond([]) },
          }),
        }),
      { lanes: 0, rows: [] },
    ),
    'corpus:build': drive(
      corpus,
      { corpus: corpusEntry },
      { ...corpusName, ...project },
    ),
    'corpus:get': drive(corpus, { corpus: corpusEntry }, corpusName),
    'corpus:list': drive(corpus, { corpora: [corpusEntry] }),
    'corpus:prime': drive(corpus, session, corpusName),
    'corpus:reprime': drive(corpus, session, corpusName),
    'corpus:query': drive(corpus, session, {
      ...corpusName,
      question: 'what changed?',
    }),
    'corpus:rebuild': drive(corpus, { added: 1 }, corpusName),
    'corpus:delete': drive(corpus, { deleted: true }, corpusName),
    'corpus:suggest': drive(
      corpus,
      { suggestions: [{ suggestedName: 'sweep' }] },
      project,
    ),
    'cron:list': drive(jobs, { jobs: [identity] }),
    'cron:get': drive(jobs, { job: identity }, identity),
    'cron:delete': drive(jobs, ok, identity),
    'cron:runs': drive(jobs, { runs: [session] }, identity),
    'cron:nextFire': drive(jobs, { nextRunAt: 1000 }, identity),
    'mem:getObservations': drive(observations, memories, { ids: [id] }),
    'mem:timeline': drive(observations, { rows: [note] }, { anchorId: id }),
    'mem:searchIndex': drive(observations, { rows: [note] }, query),
    'memory:get': drive(memory, { memory: note }, identity),
    'memory:list': drive(memory, memories),
    'memory:forget': drive(memory, success, identity),
    'memory:pin': drive(memory, { pinned: true }, identity),
    'memory:unpin': drive(memory, { pinned: false, ...success }, identity),
    'memory:search': drive(memory, { hits: [{ memory: note }] }, query),
    'memory:stats': drive(memory, { core: 1 }),
    'memory:searchSymbols': drive(memory, { items: [identity] }, query),
    'memory:graph': drive(memory, { nodes: [note] }),
    'memory:rebuildIndex': drive(memory, { indexed: 1 }),
    'memory:purgeJunk': drive(memory, deleted, project),
    'memory:purgeBySubjectPattern': drive(memory, deleted, {
      ...project,
      pattern: 'Review',
      mode: 'substring',
    }),
    'memory:listQuarantined': drive(memory, { items: [identity] }),
    'memory:restoreQuarantined': drive(
      memory,
      { restored: 1 },
      { ...project, ids: [id] },
    ),
    'memory:getTriggers': drive(memory, active),
    'memory:setTriggers': drive(memory, active, {
      triggers: { bootScan: true },
    }),
    'memory:runNow': drive(
      memory,
      { ...success, stats: { created: 1 } },
      { ...project, ...session },
    ),
    'memory:diagnostics': drive(memory, { dbHealth: { coherent: true } }),
    'tasks:adopt': drive(tasks, taskResult, {
      folderName: taskId,
      title: 'Review',
      type: 'FEATURE',
      status: task.status,
    }),
    'tasks:board': drive(tasks, { columns: { in_progress: [task] } }),
    'tasks:bulkUpdateLabel': drive(tasks, bulk, {
      taskIds: [taskId],
      label: 'review',
      mode: 'add',
    }),
    'tasks:bulkUpdateStatus': drive(tasks, bulk, {
      taskIds: [taskId],
      status: 'done',
    }),
    'tasks:create': drive(tasks, taskResult, {
      title: task.title,
      type: 'FEATURE',
      description: 'Review changes',
    }),
    'tasks:doctorPlan': drive(tasks, { ...ok, plan: { contractVersion: 1 } }),
    'tasks:generateRegistry': drive(tasks, { ...success, includedCount: 1 }),
    'tasks:get': drive(tasks, { task }, taskRef),
    'tasks:getArtifact': drive(tasks, { content: task.title }, file),
    'tasks:getDigest': drive(tasks, { digest: taskRef }, taskRef),
    'tasks:getViews': drive(tasks, { views: [], skipped: 0 }),
    'tasks:list': drive(tasks, { tasks: [task] }),
    'tasks:listFolderEntries': drive(
      tasks,
      { entries: [file] },
      { ...taskRef, directory: '' },
    ),
    'tasks:prScanStatus': drive(tasks, { lastScanAt: 123 }),
    'tasks:readFolderMarkdown': drive(tasks, { content: task.title }, file),
    'tasks:reindex': drive(tasks, { indexedCount: 1 }),
    'tasks:rows': drive(tasks, { rows: [task] }, { folderNames: [taskId] }),
    'tasks:saveViews': drive(tasks, success, { views: [], activeViewId: null }),
    'tasks:sweepFinished': drive(
      tasks,
      { candidates: [task] },
      { olderThanDays: 30, apply: false },
    ),
    'tasks:updateMetadata': drive(tasks, taskResult, {
      ...taskRef,
      patch: { status: 'done' },
    }),
    'tasks:updateStatus': drive(tasks, taskResult, {
      ...taskRef,
      status: 'done',
    }),
    'tasks:hygienePlan': drive(hygiene, { plan: { planId: id } }),
    'tasks:hygieneApply': drive(
      hygiene,
      { result: batch },
      { planId: id, rowIds: [hygieneRowId] },
    ),
    'tasks:hygieneUndo': drive(hygiene, batch, batch),
    'tasks:hygieneDiff': drive(hygiene, hygieneFiles, batch),
    'tasks:hygieneRestore': drive(hygiene, taskRef, taskRef),
    'session:addPrLink': drive(organization, ok, pr),
    'session:removePrLink': drive(organization, ok, pr),
    'session:linkTask': drive(organization, ok, { ...link, role: 'primary' }),
    'session:unlinkTask': drive(organization, ok, link),
    'session:getOrganization': drive(organization, ok, session),
    'session:setOrganization': drive(organization, ok, {
      ...session,
      pinned: true,
    }),
    'session:listForTasks': drive(
      organization,
      { available: true, links: {} },
      { workspacePath: root, taskIds: [taskId] },
    ),
    'session:handoffChain': drive(handoff, { sessions: [session] }, session),
    'session:handoffStatus': drive(handoff, ready, tab),
    'session:handoffWorkStatus': drive(handoff, { state: 'busy' }, tab),
    'analytics:spendSummary': drive(
      (h) =>
        h.register(handlers.AnalyticsRpcHandlers, workspace, {
          summarize: respond(summary),
        }),
      { pricing: summary.pricing },
      { range: 7 },
    ),
    'attention:getSnapshot': drive(
      (h) =>
        h.register(handlers.AttentionRpcHandlers, {
          pendingNotices: () => [
            { ...attention, question: provider, toolArgs: deviceToken },
          ],
        }),
      { notices: [{ generation: 12, title: 'Review' }] },
      {},
      [
        {
          rule: 'SECRET_FIELD_NAMES',
          path: 'data.notices[0].key',
          reason: 'Permission notice identity',
        },
      ],
    ),
    'skillSynthesis:listClones': drive(synthesis, { clones: [clone] }),
    'skillSynthesis:getClone': drive(
      synthesis,
      { clone, body: 'Review instructions' },
      clone,
    ),
    'skillSynthesis:getHistoryBody': drive(
      synthesis,
      { body: 'Review instructions' },
      { ...clone, ts: history.ts },
    ),
    'skillSynthesis:keepClone': drive(synthesis, clone, clone),
    'skillSynthesis:previewEnhancement': drive(
      synthesis,
      { proposed: true },
      clone,
    ),
    'skillSynthesis:invocationStats': drive(
      synthesis,
      { stats: { total: 5 } },
      clone,
    ),
    'skillSynthesis:getScorecards': drive(
      synthesis,
      { scorecards: { sweep: { winRate: 1 } } },
      { slugs: ['sweep'] },
    ),
    'skillSynthesis:getScorecardDetail': drive(
      synthesis,
      { rows: [score] },
      { slug: 'sweep' },
    ),
    'skillSynthesis:listQuarantinedAgents': drive(synthesis, {
      notOwned: ['sweep'],
    }),
    'skillSynthesis:listSpecs': drive(synthesis, { specs: [taskRef] }),
    'skillSynthesis:harvestSpecs': drive(synthesis, { harvested: 1 }),
    'skillSynthesis:clearStaleSpecs': drive(
      synthesis,
      { cleared: 1 },
      { mode: 'archive' },
    ),
    'skillSynthesis:getAgentModels': drive(synthesis, project, project),
    'skillSynthesis:setAgentModel': drive(
      synthesis,
      { classification: 'empty' },
      {
        ...project,
        slug: 'sweep',
        provider: 'claude',
        scope: 'workspace',
        value: null,
      },
    ),
    'skillsSh:search': drive(
      skills,
      { skills: [listedSkill] },
      { query: 'sweep' },
    ),
    'skillsSh:getPopular': drive(skills, { skills: [{ skillId: 'sweep' }] }),
    'skillsSh:listInstalled': drive(skills, { skills: [listedSkill] }),
    'skillsSh:uninstall': drive(skills, success, { name: 'sweep' }),
    'skillsSh:detectRecommended': drive(skills, {
      detectedTechnologies: { languages: ['typescript'] },
    }),
    'outputStyle:list': drive(styles, { styles: [style] }),
    'outputStyle:get': drive(styles, { style }, style),
    'outputStyle:activate': drive(styles, success, { name: null }),
    'outputStyle:diagnose': drive(styles, { decision }),
    'outputStyle:setVisualReports': drive(
      styles,
      { success: true, enabled: true },
      { enabled: true },
    ),
    'outputStyle:save': drive(styles, success, {
      ...writable,
      description: 'Test',
      body: 'Brief',
      keepCodingInstructions: true,
    }),
    'outputStyle:delete': drive(styles, success, writable),
    'bots:archive': drive(bots, botWrite, botRef),
    'bots:restore': drive(bots, botWrite, botRef),
    'bots:set-enabled': drive(bots, botWrite, { ...botRef, ...active }),
    'bots:delete': drive(bots, { tombstoned: true }, { ...botRef, retention }),
    'bots:get-avatar': drive(bots, avatar, { botId: id, imageId: id }),
    'bots:upload-avatar': drive(
      bots,
      { imageId: id },
      { ...avatar, scope: bot.scope },
    ),
    'bots:preview-import': drive(
      bots,
      { executionAvailable: false, items: [] },
      { source: { kind: 'preset', presetId: id }, targetScope: bot.scope },
    ),
    'git:branches': drive(git, { branches: ['main'] }),
    'git:diffFile': drive(git, diff, {
      path: diff.path,
      comparison: 'worktree',
    }),
    'git:showFile': drive(git, { content: 'save()' }, { path: diff.path }),
    'git:lastCommit': drive(git, commit),
    'git:worktrees': drive(git, { worktrees: [folder] }),
    'git:tags': drive(git, { tags: ['v1'] }),
    'git:stashList': drive(git, { entries: [commit] }),
    'git:stashShow': drive(git, diff, { index: 0 }),
    'git:reviewChanges': drive(
      git,
      { files: [diff] },
      { base: 'main', head: 'HEAD' },
    ),
    'git:reviewFile': drive(git, diff, { ...revision, path: diff.path }),
    'git:log': drive(workflow, { commits: [commit] }),
    'git:generateCommitMessage': drive(workflow, { message: 'Save' }),
    'git:cancelOperation': drive(
      workflow,
      { cancelled: true },
      { operationId: id },
    ),
    'git:prStatus': drive(workflow, { number: 42 }),
    'gitWindow:status': drive(gitWindow, { open: true }),
    'gitWindow:getScope': drive(gitWindow, scope),
    'gitWindow:publishScope': drive(gitWindow, accepted, { scope }),
    'gitWindow:setMode': drive(gitWindow, accepted, {
      mode: 'pinned',
      tabId: id,
    }),
    'displayWindow:status': drive(windowHost, { supported: true, open: true }),
    'displayWindow:getState': drive(windowHost, { state: display }),
    'displayWindow:publishState': drive(
      windowHost,
      { delivered: true },
      display,
    ),
    'displayWindow:action': drive(
      windowHost,
      { relayed: true },
      { tabId: id, action: { type: 'attach' } },
    ),
    'db:health': drive(database, { isOpen: true, vecExtensionLoaded: true }),
    'db:reloadVec': drive(database, ok),
    'workspace:getInfo': drive(folders, { root }),
    'workspace:listRecent': drive(folders, { workspaces: [folder] }),
    'workspace:switch': drive(folders, success, folder),
    'peerSession:list': drive(peers, { sessions: [session] }),
    'peerSession:send': drive(
      peers,
      { outcome: 'queued' },
      { ...session, fromSessionId: 'sender', message: 'hello' },
    ),
    'git:watchRoots': drive(
      watch,
      { watched: [root] },
      { roots: [root], leaseId: 'lease' },
    ),
    'git:turnChangeSets': drive(
      (h) =>
        h.bind(
          Reflect.construct(h.internal.GitChangeSetRpcHandlers, [
            h.rpc,
            { list: respond([diff]) },
          ]),
        ),
      { changeSets: [diff] },
      session,
    ),
    'tasks:gitReconcileReport': drive(
      (h) =>
        h.register(
          h.internal.TasksEvidenceRpcHandlers,
          workspace,
          { scan: respond({ tasks: [], excluded: [] }) },
          { read: respond({ ok: true, snapshot: { base: 'main' } }) },
        ),
      { ok: true, base: 'main' },
    ),
    'diagnostics:go-vet-consent-get': drive(
      (h) =>
        h.register(
          h.internal.DiagnosticsConsentRpcHandlers,
          workspace,
          {},
          {},
          { globalStoragePath: root },
        ),
      { supported: false, state: 'off' },
    ),
    'wizard:analysis-status': drive(setup, ready),
    'wizard:cancel-analysis': drive(setup, { cancelled: true }),
    'wizard:cancel-skill-install': drive(
      setup,
      { cancelled: true },
      { installRunId: id },
    ),
    'wizard:deep-analyze': drive(setup, { manifest }),
    'wizard:generate-skill-draft': drive(setup, { draft: skill }, draft),
    'wizard:get-project-guidance': drive(
      setup,
      { content: 'Review' },
      projectAnalysis,
    ),
    'wizard:get-resumable-run': drive(setup, { analysis: { manifest } }),
    'wizard:get-setup-model': drive(setup, { effective }),
    'wizard:set-setup-model': drive(
      setup,
      { committed: null },
      { provider: '', model: '' },
    ),
    'wizard:get-skill-review': drive(setup, { review: recommendations }, runId),
    'wizard:list-analyses': drive(setup, { analyses: [manifest] }),
    'wizard:load-analysis': drive(setup, { manifest }, { filename: 'sweep' }),
    'wizard:preview-skills-for-consent': drive(
      setup,
      { skills: [{ skillName: preview, contentHash: run.headSha }] },
      { skills: [preview] },
    ),
    'wizard:recommend-analysis-skills': drive(setup, recommendations, runId),
    'wizard:recommend-skills': drive(
      setup,
      { skills: [{ skill }] },
      projectAnalysis,
    ),
    'wizard:search-skills': drive(setup, { skills: [skill] }, query),
    'enhancedPrompts:getStatus': drive(prompts, active, location),
    'enhancedPrompts:getPromptContent': drive(
      prompts,
      { content: 'Review' },
      location,
    ),
    'enhancedPrompts:runWizard': drive(
      prompts,
      { ...success, generatedAt: startedAt },
      location,
    ),
    'enhancedPrompts:setEnabled': drive(
      prompts,
      { ...success, ...active },
      { ...location, ...active },
    ),
    'enhancedPrompts:regenerate': drive(
      prompts,
      { ...success, status: active },
      location,
    ),
    'enhancedPrompts:getRunState': drive(
      prompts,
      { run: null },
      { tabBinding: guidanceTab },
    ),
    'enhancedPrompts:cancel': {
      async drive(h) {
        const supervisor = Reflect.get(prompts(h), 'guidanceRuns');
        const { binding } = supervisor.start(
          guidanceTab,
          'analysis',
          providerId,
          model.id,
        );
        return h.call({ tabBinding: binding });
      },
      expect: (data) => assert(contains(data, { cancelled: true })),
    },
    'wizard:cancel': drive(generation, { cancelled: true }),
    'wizard:get-generation-run-state': drive(
      generation,
      { run: null },
      { tabBinding: generationTab },
    ),
    'wizard:preview-generation': drive(
      generation,
      { agents: [cli] },
      { selectedAgentIds: ['sweep'] },
    ),
    'setup-status:get-status': drive(setup, ready),
    'agent:getRoutingEvidence': drive(
      (h) =>
        h.register(
          handlers.RoutingEvidenceRpcHandlers,
          port({
            ...cliRegistry,
            lookup: respond([]),
            read: respond({ lanes: [lane] }),
          }),
          detect,
          workspace,
        ),
      { lanes: [lane] },
    ),
    'plugins:list-available': drive(plugins, { plugins: [skill] }),
    'plugins:list-skills': drive(
      plugins,
      { skills: [skill] },
      { pluginIds: [skill.id] },
    ),
    'plugins:list-marketplaces': drive(plugins, { marketplaces: [market] }),
    'plugins:browse-marketplace': drive(plugins, { plugins: [skill] }, market),
    'plugins:remove-marketplace': drive(plugins, { removed: true }, market),
    'plugins:uninstall-external': drive(plugins, { removed: true }, external),
    'machines:list': drive(machines, [machine]),
    'machines:sshAliases': drive(machines, ['work']),
    'machines:readiness': drive(machines, ready, machine),
    'machines:workspaces': drive(machines, { workspaces: [project] }, machine),
    'machines:sessions': drive(
      machines,
      { sessions: [session] },
      machineWorkspace,
    ),
    'machines:session.attach': drive(machines, session, remoteSession),
    'machines:session.detach': drive(machines, ok, remoteSession),
    'machines:session.replay': drive(machines, session, {
      ...remoteSession,
      afterSeq: 1,
    }),
    'machines:session.start': drive(machines, session, {
      ...machineWorkspace,
      prompt: 'Review',
    }),
    'machines:session.continue': drive(machines, session, {
      ...remoteSession,
      prompt: 'Continue',
    }),
    'machines:session.stop': drive(machines, session, remoteSession),
    'machines:permission.respond': drive(machines, ok, {
      ...remoteSession,
      requestId: id,
      decision: 'deny',
    }),
    'machines:storage.preflight': drive(machines, preflight, {
      ...machine,
      revision: 1,
    }),
    'surface:read': drive(surface, surfaceRef, surfaceRef),
    'surface:change': drive(surface, applied, {
      ...operation,
      componentId: 'input',
      value: 'test',
    }),
    'surface:select': drive(surface, applied, {
      ...operation,
      selection: null,
    }),
    'surface:action': drive(
      surface,
      { status: 'applied' },
      { ...operation, actionId: 'submit' },
    ),
    'surface:operation': drive(
      surface,
      { status: 'applied', revision: 2 },
      { routingId: id, operationId },
    ),
    'file:viewContent': drive(
      view,
      { ...success, content: 'Review' },
      viewPath,
    ),
    'file:viewBinary': drive(view, { ...success, mime: 'image/png' }, viewPath),
    'chat:start': drive(queued, session, { tabId: id }),
    'chat:continue': drive(queued, success, {
      ...queuedItem,
      prompt: 'Review',
    }),
    'chat:abort': drive(queued, success, session),
    'chat:resume': drive(queued, session, tab),
    'chat:tab-closed': drive(queued, success, tab),
    'chat:history-page': drive(
      queued,
      { events: [event] },
      { ...session, cursor: '1' },
    ),
    'chat:pending-questions': drive(queued, { questions: [pending] }, session),
    'chat:agent-sessions': drive(queued, { sessions: [session] }, project),
    'chat:running-agents': drive(queued, { agents: [child] }, session),
    'chat:cancel-queued-start': drive(
      queued,
      { kind: 'cancelled' },
      { ...project, childSessionId: id },
    ),
    'chat:dismiss-failed-start': drive(
      queued,
      { kind: 'dismissed' },
      { ...project, childSessionId: id },
    ),
    'chat:carry-over': drive(queued, session, { ...tab, ...location }),
    'chat:carry-over-check': drive(
      queued,
      { available: true },
      { ...session, ...location },
    ),
    'chat:queued-withdraw': drive(queued, { withdrawn: true }, queuedItem),
    'chat:queued-steer': drive(queued, ok, queuedItem),
    'chat:setStreamViewport': drive(
      queued,
      { acceptedProtocolVersion: 2 },
      { protocolVersion: 2, visibleTabIds: [id] },
    ),
    'agent:backgroundList': drive(queued, { agents: [child] }, session),
    'chat:subagent-query': drive(subagents, { subagents: [child] }, session),
    'chat:dismiss-resumable-subagents': drive(subagents, success, {
      ...session,
      toolCallIds: [id],
    }),
    'subagent:background': drive(
      subagents,
      { backgrounded: true },
      { ...session, toolUseId: id },
    ),
    'subagent:history-page': drive(
      subagents,
      { status: 'ok' },
      { ...session, toolCallId: id },
    ),
    'subagent:send-message': drive(subagents, ok, {
      ...session,
      parentToolUseId: id,
      text: 'Review',
    }),
    'subagent:stop': drive(subagents, ok, link),
    'session:list': drive(
      sessionHandlers,
      { sessions: [{ id, name: 'Review' }] },
      location,
    ),
    'session:load': drive(sessionHandlers, session, session),
    'session:rename': drive(sessionHandlers, success, namedSession),
    'session:validate': drive(
      sessionHandlers,
      { exists: true },
      { ...session, ...location },
    ),
    'session:delete': drive(sessionHandlers, success, session),
    'session:forkSession': drive(
      sessionHandlers,
      { newSessionId: id },
      session,
    ),
    'session:status': drive(
      sessionHandlers,
      { isActive: true, isStreaming: true },
      session,
    ),
    'session:stats-batch': drive(
      sessionHandlers,
      { sessionStats: [stats] },
      { ...location, sessionIds: [id] },
    ),
    'session:cli-sessions': drive(
      sessionHandlers,
      { cliSessions: [targetAgent] },
      session,
    ),
    'session:cli-output-page': drive(
      sessionHandlers,
      { output: 'Review' },
      { ...session, ...targetAgent },
    ),
    'session:handoffCloseResult': drive(sessionHandlers, accepted, {
      requestId: id,
      outcome: 'closed',
    }),
    'session:childTabsCloseResult': drive(sessionHandlers, accepted, {
      requestId: id,
      results: [{ tabId: id, outcome: 'closed' }],
    }),
  };
