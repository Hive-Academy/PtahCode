import type { RemoteReachableMethod } from '@ptah-extension/remote-access';
import * as handlers from '@ptah-extension/rpc-handlers';
import type {
  LeakFixture,
  SweepHarness,
} from './remote-response-secrets.fixtures';

type Family = (h: SweepHarness) => void;
type Drive = (
  register: Family,
  branch: unknown,
  params?: unknown,
) => Extract<LeakFixture, { drive: unknown }>;

/** The parts of the main fixture file that the settings and key methods use. */
export interface SettingsFixtureKit {
  readonly drive: Drive;
  /** A planted key. A device sends it and the stores hold it. */
  readonly key: string;
  readonly secrets: object;
  readonly sdk: object;
  readonly scopes: object;
  readonly codex: object;
  readonly storage: object;
  readonly workspace: object;
  readonly models: object;
  readonly cliRegistry: object;
  readonly telemetry: object;
  readonly ambient: object;
  readonly broadcaster: object;
  readonly entry: { readonly id: string };
  readonly account: { readonly profileId: string };
  readonly agentId: string;
  readonly auth: Family;
  readonly llm: Family;
  readonly webSearch: Family;
  readonly ptahCli: Family;
  readonly voice: Family;
  readonly agent: Family;
  readonly settings: Family;
}

const done = async () => undefined;
const yes = async () => true;
const success = { success: true };
const providerId = 'openrouter';

export function settingsLeakFixtures(kit: SettingsFixtureKit) {
  const { drive, key } = kit;
  const planted = { apiKey: key, accessToken: key };
  // The read fixtures refuse a write. These methods write, so give each shared
  // port the write members, and give an unused `{}` port the cache reset.
  const writable = new Map<object, object>([
    [
      kit.secrets,
      {
        ...kit.secrets,
        getProviderKey: async (id: string) =>
          id.startsWith('ptahCli.') ? undefined : key,
        setProviderKey: done,
        setProtectedProviderKey: yes,
        deleteProviderKey: done,
        setCredential: done,
        deleteCredential: done,
      },
    ],
    [kit.storage, { ...kit.storage, store: done, delete: done }],
    [
      kit.sdk,
      {
        ...kit.sdk,
        reset: done,
        applyWorkspaceAuthChange: (_path: string, write: () => Promise<void>) =>
          write(),
      },
    ],
    [
      kit.scopes,
      {
        ...kit.scopes,
        clearMoreSpecific: done,
        clearOverride: done,
        inspect: () => [],
      },
    ],
    [kit.models, { ...kit.models, clearCache: done }],
    [
      kit.cliRegistry,
      {
        ...kit.cliRegistry,
        createAgent: async () => ({
          id: kit.agentId,
          name: 'Sweep',
          providerId,
        }),
        updateAgent: done,
        deleteAgent: done,
      },
    ],
  ]);
  const writes =
    (family: Family): Family =>
    (h) => {
      const register: SweepHarness['register'] = (Handler, ...ports) =>
        h.register(
          Handler,
          ...ports.map((port) => {
            if (typeof port !== 'object' || port === null) return port;
            return (
              writable.get(port) ??
              (Object.getPrototypeOf(port) === Object.prototype &&
              !Object.keys(port).length
                ? { clearCache: done, cancelLogin: () => false }
                : port)
            );
          }),
        );
      family(Object.assign(Object.create(h) as SweepHarness, { register }));
    };
  const providers: Family = (h) => {
    const entry = { ...kit.entry, ...planted };
    h.register(
      handlers.ProviderRpcHandlers,
      h.config,
      writable.get(kit.secrets),
      kit.models,
      {},
      kit.sdk,
      {},
      {},
      kit.codex,
      {},
      kit.telemetry,
      {
        load: () => ({ entries: [], dropped: [] }),
        get: (id: string) => (id === entry.id ? entry : undefined),
        add: async () => entry,
        update: async () => entry,
        remove: yes,
      },
      h.checks,
    );
  };
  const accounts: Family = (h) => {
    const row = { ...kit.account, ...planted };
    h.register(
      handlers.ProviderAccountRpcHandlers,
      {
        list: () => [row],
        selection: () => ({ profileId: kit.account.profileId, revision: 1 }),
        add: () => row,
        rename: () => row,
        remove: () => undefined,
        select: () => undefined,
        setDefault: () => undefined,
      },
      kit.workspace,
      kit.broadcaster,
      {
        onStateChanged: () => () => undefined,
        signOut: async () => ({ code: 'ok', ...planted }),
        cancelSignIn: async () => ({ code: 'cancelled', ...planted }),
        revealEmail: async () => ({
          ok: true,
          email: 'account@example.test',
          ...planted,
        }),
      },
      kit.ambient,
    );
  };
  const scopes: Family = (h) =>
    h.register(
      handlers.ConfigScopeRpcHandlers,
      writable.get(kit.scopes),
      writable.get(kit.sdk),
      { invalidateAuthStatusCache: () => undefined },
    );
  const pi: Family = (h) =>
    h.bind(
      new handlers.PiSettingsRpcHandlers(
        h.rpc,
        () => async () => ({
          supported: true,
          status: 'ready',
          sources: [],
          consent: true,
        }),
        () => undefined,
      ),
    );
  const claude = { provider: 'claude', workspaceRoot: '/sweep' };
  const change = { ...claude, requestId: kit.agentId };
  const profile = { profileId: kit.account.profileId, expectedRevision: 1 };
  const selection = {
    kind: 'named',
    profileId: kit.account.profileId,
    expectedProfileRevision: 1,
  };
  const agentParams = { id: kit.agentId };
  const slot = {
    providerId: 'openai-compat',
    endpoint: 'https://example.invalid/v1',
  };
  const config = { ...slot, model: 'embed', dimension: 512 };
  const snapshot = { config, hasKey: true };
  const embedder: Family = (h) =>
    h.register(
      handlers.EmbedderRpcHandlers,
      {},
      kit.workspace,
      { db: {} },
      { enabled: true },
      undefined,
      writable.get(kit.secrets),
    );
  function embeddingWrite(params: object, expected: object): LeakFixture {
    return {
      ...drive(embedder, expected),
      async drive(h) {
        embedder(h);
        const settings = await h.rpc.handleMessage({
          method: 'embedder:settings',
          params: {},
          correlationId: 'settings',
        });
        if (!settings.success) throw new Error('Missing embedding settings');
        const { workspaceRevision } = settings.data as {
          workspaceRevision: string;
        };
        return h.call({ ...params, workspaceRevision });
      },
    };
  }
  const reviewSettings = {
    repositories: [],
    maintainerLogins: ['maintainer'],
    pollMinutes: 30,
    globalPublicationPaused: true,
    laneCapPerPr: 6,
    confidenceFloor: 0.8,
    maxNewInline: 10,
    fallbackFamilies: [],
  };
  const review: Family = (h) =>
    h.register(
      handlers.ReviewRpcHandlers,
      {},
      {
        getSettings: async () => reviewSettings,
        updateSettings: async () => reviewSettings,
        getLiveGate: async () => null,
        setLiveGate: done,
        setPublicationPause: done,
      },
      {},
      {},
      {},
      {},
      {},
      { get: async () => key, store: done, delete: done },
      async () => Response.json({ login: 'review-bot', token: key }),
    );

  return {
    'auth:saveSettings': drive(writes(kit.auth), success, {
      authMethod: 'thirdParty',
      providerApiKey: key,
    }),
    'auth:setApiKey': drive(writes(kit.auth), success, {
      provider: providerId,
      apiKey: key,
    }),
    'auth:setDirectAnthropicApiKey': drive(writes(kit.auth), success, {
      apiKey: key,
    }),
    'auth:deleteStoredKey': drive(writes(kit.auth), success, { providerId }),
    'auth:clearWorkspaceOverride': drive(writes(kit.auth), success),
    'auth:codexLoginCancel': drive(writes(kit.auth), {}),
    'auth:activateSavedCodexKey': drive(
      writes(kit.auth),
      {},
      {
        expectedRevision: 1,
      },
    ),
    'auth:setCodexActiveAccountConsent': drive(
      writes(kit.auth),
      {},
      {
        confirmed: true,
        expectedRevision: 1,
      },
    ),
    'config:clearScopeOverride': drive(scopes, success, { key: 'authMethod' }),
    'embedder:configure': embeddingWrite(
      { config, expectedRevision: 1, allowHosted: false },
      snapshot,
    ),
    'embedder:key': embeddingWrite(
      { ...slot, action: 'set', value: key },
      { hasKey: true },
    ),
    'embedder:settings': drive(embedder, snapshot),
    'llm:setApiKey': drive(writes(kit.llm), success, {
      provider: providerId,
      apiKey: key,
    }),
    'llm:removeApiKey': drive(writes(kit.llm), success, {
      provider: providerId,
    }),
    'llm:setProviderBaseUrl': drive(writes(kit.llm), success, {
      provider: providerId,
      baseUrl: 'https://new.example.invalid/v1',
      apiKey: key,
    }),
    'llm:clearProviderBaseUrl': drive(writes(kit.llm), success, {
      provider: 'ollama',
    }),
    'llm:setDefaultProvider': drive(writes(kit.llm), success, {
      provider: providerId,
    }),
    'provider:addAccount': drive(
      accounts,
      { ok: true },
      {
        ...change,
        label: 'Work',
      },
    ),
    'provider:renameAccount': drive(
      accounts,
      { ok: true },
      {
        ...change,
        ...profile,
        label: 'Work',
      },
    ),
    'provider:removeAccount': drive(
      accounts,
      { ok: true },
      {
        ...change,
        ...profile,
      },
    ),
    'provider:setAccountSelection': drive(
      accounts,
      { ok: true },
      {
        ...change,
        scope: 'main',
        selection,
        expectedSelectionRevision: 1,
      },
    ),
    'provider:setAccountDefault': drive(
      accounts,
      { ok: true },
      {
        ...change,
        selection,
        expectedSelectionRevisions: { main: 1, lane: 1 },
      },
    ),
    'provider:signOutAccount': drive(
      accounts,
      { ok: true },
      { ...change, ...profile },
    ),
    'provider:cancelAccountSignIn': drive(
      accounts,
      { ok: true },
      {
        ...change,
        profileId: kit.account.profileId,
        operationId: kit.agentId,
      },
    ),
    'provider:revealAccountEmail': drive(
      accounts,
      { ok: true, email: 'account@example.test' },
      {
        profileId: kit.account.profileId,
      },
    ),
    'provider:piSettings': drive(pi, { status: 'ready' }, { action: 'read' }),
    'provider:addCustomEntry': drive(
      providers,
      { entry: { id: kit.entry.id } },
      {
        entry: { ...kit.entry, id: 'new-sweep' },
        apiKey: key,
      },
    ),
    'provider:updateCustomEntry': drive(
      providers,
      { entry: { id: kit.entry.id } },
      {
        id: kit.entry.id,
        changes: { baseUrl: 'https://new.example.invalid/v1' },
        apiKey: key,
      },
    ),
    'provider:removeCustomEntry': drive(
      providers,
      { removed: true },
      {
        id: kit.entry.id,
      },
    ),
    'voice:setApiKey': drive(
      (h) =>
        h.register(
          handlers.VoiceRpcHandlers,
          kit.workspace,
          {},
          {},
          kit.broadcaster,
          { setKey: done },
          {},
        ),
      { ok: true },
      { providerId: 'elevenlabs', apiKey: key },
    ),
    'voice:setConfig': drive(
      kit.voice,
      { ok: true },
      {
        whisperModel: 'base.en',
      },
    ),
    'voice:setTtsConfig': drive(kit.voice, { ok: true }, { voice: 'af_heart' }),
    'webSearch:setApiKey': drive(
      (h) =>
        h.register(
          handlers.WebSearchRpcHandlers,
          writable.get(kit.storage),
          kit.workspace,
          kit.telemetry,
        ),
      success,
      { provider: 'tavily', apiKey: key },
    ),
    'webSearch:deleteApiKey': drive(writes(kit.webSearch), success, {
      provider: 'tavily',
    }),
    'review:setBotToken': drive(review, { ok: true }, { token: key }),
    'review:clearBotToken': drive(review, { ok: true }),
    'review:getBotIdentity': drive(review, { login: 'review-bot' }),
    'review:updateSettings': drive(
      review,
      { pollMinutes: 30 },
      { settings: reviewSettings },
    ),
    'review:setPublicationPause': drive(review, { ok: true }, { paused: true }),
    'agent:setClaudeBuiltin': drive(kit.agent, success, {
      kind: 'tool',
      id: 'Workflow',
      enabled: true,
    }),
    'agent:installCli': drive(
      (h) =>
        h.register(handlers.CliSetupRpcHandlers, {
          start: async () => ({ ok: true }),
        }),
      { ok: true },
      { providerId: 'openai-codex' },
    ),
    'ptahCli:create': drive(writes(kit.ptahCli), success, {
      name: 'Sweep',
      providerId,
      apiKey: key,
    }),
    'ptahCli:update': drive(writes(kit.ptahCli), success, {
      ...agentParams,
      apiKey: key,
    }),
    'ptahCli:delete': drive(writes(kit.ptahCli), success, agentParams),
    'settings:set': drive(kit.settings, success, {
      key: 'agentOrchestration.laneRotation',
      value: false,
    }),
  } satisfies Partial<Record<RemoteReachableMethod, LeakFixture>>;
}
