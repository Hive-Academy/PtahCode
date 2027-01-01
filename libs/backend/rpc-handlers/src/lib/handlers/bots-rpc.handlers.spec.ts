import 'reflect-metadata';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  BotCatalogAdapter,
  BOT_CATALOG_DEADLINE_MS,
} from '../bots/bot-catalog-adapter';
import { container } from 'tsyringe';
import {
  BotApplicationService,
  BotConversationService,
  BotDomainError,
  BOTS_TOKENS,
  registerBotsServices,
  type BotApplicationDependencies,
  type BotHostEvent,
  type BotRetentionParticipant,
  type BotSessionHostPort,
} from '@ptah-extension/bots';
import {
  BotRepositoryError,
  MIGRATIONS,
  PERSISTENCE_TOKENS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  type BotRepository,
  type SqliteDatabase,
  type StoredBot,
} from '@ptah-extension/persistence-sqlite';
import {
  BotEditableSchema,
  BotsConversationRpcSchemas,
  BotsRpcSchemas,
  RPC_METHOD_NAMES,
  type BotConversation,
  type BotDefinition,
  type BotRun,
  type BotScope,
  type BotSessionLink,
} from '@ptah-extension/shared';
import { RpcUserError } from '@ptah-extension/vscode-core';
import {
  BotsRpcHandlers,
  type BotApplicationResolver,
  type BotsRpcHandlerOptions,
} from './bots-rpc.handlers';

jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  resolveCliPath: jest.fn(async () => null),
  PTAH_CLI_AGENTS_CONFIG_KEY: 'ptahCliAgents',
}));
jest.mock('@ptah-extension/agent-sdk', () => ({
  CLAUDE_BUILTIN_TOOL_IDS: ['Workflow'],
  PROTECTED_CLAUDE_TOOLS: ['Read', 'Agent'],
  SAFE_TOOLS: ['Read', 'Grep', 'Glob'],
  DANGEROUS_TOOLS: ['Bash', 'Edit', 'Write'],
  NETWORK_TOOLS: ['WebFetch'],
  isBotHostDeniedTool: (id: string) => ['Agent', 'Workflow'].includes(id),
}));

const ROOT = 'C:\\Project';
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const scope: BotScope = { kind: 'workspace', workspaceRoot: ROOT };
const create = {
  definition: { name: 'Review', instructions: 'Review carefully.', scope },
};

/** Delete requires exactly one supported memory-owning participant. */
const memoryOwner: BotRetentionParticipant = {
  ownsMemory: true,
  inspect: () => ({
    memory: 0,
    history: 0,
    activeWork: false,
    supported: true,
  }),
  applyInTransaction: () => ({ memoryRemoved: 0 }),
};

function setup(
  overrides: Partial<BotApplicationDependencies> = {},
  resolver?: BotApplicationResolver,
  roots: readonly string[] = [ROOT],
  onBotChanged?: BotsRpcHandlerOptions['onBotChanged'],
) {
  const rows = new Map<string, StoredBot>();
  const repository: jest.Mocked<BotRepository> = {
    list: jest.fn<
      ReturnType<BotRepository['list']>,
      Parameters<BotRepository['list']>
    >((requested) =>
      [...rows.values()].filter(
        (row) =>
          !row.definition ||
          JSON.stringify(row.definition.scope) === JSON.stringify(requested),
      ),
    ),
    get: jest.fn<
      ReturnType<BotRepository['get']>,
      Parameters<BotRepository['get']>
    >((id, requested) => {
      const row = rows.get(id);
      return row?.definition &&
        JSON.stringify(row.definition.scope) === JSON.stringify(requested)
        ? row
        : null;
    }),
    revisions: jest.fn<
      ReturnType<BotRepository['revisions']>,
      Parameters<BotRepository['revisions']>
    >(() => []),
    save: jest.fn<
      ReturnType<BotRepository['save']>,
      Parameters<BotRepository['save']>
    >((definition) => {
      rows.set(definition.id, { raw: definition, definition, diagnostics: [] });
      return { changed: true, definition };
    }),
    delete: jest.fn<
      ReturnType<BotRepository['delete']>,
      Parameters<BotRepository['delete']>
    >((id, _scope, _revision, retention, hooks = []) => {
      for (const hook of hooks) hook(id, retention);
      rows.delete(id);
      return { revisionsRemoved: 1, imagesRemoved: 0 };
    }),
    stageAvatar: jest.fn<
      ReturnType<BotRepository['stageAvatar']>,
      Parameters<BotRepository['stageAvatar']>
    >((imageId, _scope, mediaType, bytes) => ({
      imageId,
      mediaType,
      bytes,
      ownerBotId: null,
      expiresAt: 10,
    })),
    readAvatar: jest.fn<
      ReturnType<BotRepository['readAvatar']>,
      Parameters<BotRepository['readAvatar']>
    >(() => null),
  };
  const authorize = jest.fn(async (root: string) => {
    const open = roots.find(
      (folder) => folder.toLowerCase() === root.toLowerCase(),
    );
    if (!open) throw new Error('Closed workspace');
    return open;
  });
  const app = new BotApplicationService({
    repository,
    catalog: {
      read: async () => ({
        status: 'available',
        mainProviders: [],
        lanes: [],
        skills: [],
        toolIds: [],
        diagnostics: [],
      }),
    },
    sourceReader: { read: async () => ({ items: [], diagnostics: [] }) },
    workspaceAuthorization: { authorize },
    retentionParticipants: [memoryOwner],
    now: () => 10,
    newId: () => ID,
    ...overrides,
  });
  const methods = new Map<string, (params: unknown) => Promise<unknown>>();
  const resolve = jest.fn(resolver ?? (() => app));
  const logger = { error: jest.fn() };
  const handler = new BotsRpcHandlers(
    {
      registerMethod: (name, callback) => {
        methods.set(name, callback);
      },
    },
    resolve,
    { getWorkspaceFolders: () => [...roots] },
    logger,
    { onBotChanged },
  );
  handler.register();
  const call = async (name: string, params: unknown): Promise<unknown> => {
    const callback = methods.get(name);
    if (!callback) throw new Error('Missing handler');
    return callback(params);
  };
  return { app, repository, rows, resolve, methods, call, authorize, logger };
}

describe('BotsRpcHandlers', () => {
  it('creates and updates with unverified selected skills when discovery exceeds the deadline', async () => {
    jest.useFakeTimers();
    try {
      const catalog = new BotCatalogAdapter({
        models: { fetchModels: jest.fn() },
        secrets: { getProviderKey: jest.fn() },
        sources: { resolve: () => new Promise(() => undefined) },
        config: { getWithDefault: jest.fn() },
        logger: { debug: jest.fn() },
      });
      const { call, repository } = setup({ catalog });
      const definition = {
        ...create.definition,
        skills: [{ id: 'unverified' }],
      };
      const pending = call('bots:create', { definition });
      await jest.advanceTimersByTimeAsync(BOT_CATALOG_DEADLINE_MS);
      const created = BotsRpcSchemas['bots:create'].result.parse(await pending);
      expect(created.record.skills).toEqual(definition.skills);
      expect(created.diagnostics.map(({ code }) => code)).toEqual(
        expect.arrayContaining(['SKILLS_UNAVAILABLE', 'SKILL_UNRESOLVED']),
      );
      const update = call('bots:update', {
        id: ID,
        expectedRevision: 1,
        schemaVersion: 2,
        definition: {
          ...BotEditableSchema.strip().parse(created.record),
          skills: [{ id: 'another-unverified' }],
        },
      });
      await jest.advanceTimersByTimeAsync(BOT_CATALOG_DEADLINE_MS);
      expect(
        BotsRpcSchemas['bots:update'].result.parse(await update).record
          .revision,
      ).toBe(2);
      expect(repository.save).toHaveBeenCalledTimes(2);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('registers each method once across composition and runtime surface wiring', () => {
    const registerMethod = jest.fn();
    const handler = new BotsRpcHandlers(
      { registerMethod },
      () => {
        throw new Error('Must stay lazy');
      },
      { getWorkspaceFolders: () => [] },
      { error: jest.fn() },
    );
    handler.register();
    handler.register();
    expect(registerMethod).toHaveBeenCalledTimes(
      BotsRpcHandlers.METHODS.length,
    );
  });

  it('gets, updates and deletes user bots without an open workspace', async () => {
    const { call, authorize } = setup({}, undefined, []);
    const created = BotsRpcSchemas['bots:create'].result.parse(
      await call('bots:create', {
        definition: { ...create.definition, scope: { kind: 'user' } },
      }),
    );
    await expect(call('bots:get', { id: ID })).resolves.toMatchObject({
      record: { scope: { kind: 'user' } },
    });
    const definition = {
      ...BotEditableSchema.strip().parse(created.record),
      name: 'Renamed',
    };
    await expect(
      call('bots:update', {
        id: ID,
        expectedRevision: 1,
        schemaVersion: 2,
        definition,
      }),
    ).resolves.toMatchObject({ record: { name: 'Renamed', revision: 2 } });
    await expect(
      call('bots:delete', {
        id: ID,
        expectedRevision: 2,
        retention: { memory: 'keep', history: 'keep' },
      }),
    ).resolves.toMatchObject({ tombstoned: true });
    expect(authorize).not.toHaveBeenCalled();
  });

  it('defaults create to the open root when scope is omitted', async () => {
    const { call } = setup({}, undefined, [ROOT]);
    const definition: Record<string, unknown> = { ...create.definition };
    delete definition['scope'];
    await expect(call('bots:create', { definition })).resolves.toMatchObject({
      record: { scope },
    });
  });

  it('defaults create to a user bot when scope is omitted and no folder is open', async () => {
    const { call } = setup({}, undefined, []);
    const definition: Record<string, unknown> = { ...create.definition };
    delete definition['scope'];
    await expect(call('bots:create', { definition })).resolves.toMatchObject({
      record: { scope: { kind: 'user' } },
    });
  });

  it('cannot find a workspace bot when no folders are open', async () => {
    const { call, rows } = setup({}, undefined, []);
    const record = BotsRpcSchemas['bots:create'].result.parse(
      await setup().call('bots:create', create),
    ).record;
    rows.set(ID, { raw: record, definition: record, diagnostics: [] });
    await expect(call('bots:get', { id: ID })).rejects.toMatchObject({
      errorCode: 'BOT_NOT_FOUND',
    });
  });

  it.each([ROOT, 'C:\\Second'])(
    'gets and updates a bot in open root %s and authorizes every root',
    async (target) => {
      const { call, authorize, repository } = setup({}, undefined, [
        ROOT,
        'C:\\Second',
      ]);
      const created = BotsRpcSchemas['bots:create'].result.parse(
        await call('bots:create', {
          definition: {
            ...create.definition,
            scope: { kind: 'workspace', workspaceRoot: target },
          },
        }),
      );
      authorize.mockClear();
      await expect(call('bots:get', { id: ID })).resolves.toMatchObject({
        record: { scope: { workspaceRoot: target } },
      });
      expect(authorize.mock.calls).toEqual([[ROOT], ['C:\\Second']]);
      const definition = {
        ...BotEditableSchema.strip().parse(created.record),
        name: 'Renamed',
      };
      await expect(
        call('bots:update', {
          id: ID,
          expectedRevision: 1,
          schemaVersion: 2,
          definition,
        }),
      ).resolves.toMatchObject({
        record: { scope: { workspaceRoot: target }, name: 'Renamed' },
      });
      expect(repository.get).toHaveBeenCalledWith(ID, {
        kind: 'workspace',
        workspaceRoot: target,
      });
    },
  );

  it('uses authorizer spelling and deduplicates authorized roots', async () => {
    const { call, repository } = setup(
      { workspaceAuthorization: { authorize: async () => ROOT } },
      undefined,
      [ROOT.toLowerCase(), ROOT],
    );
    await call('bots:create', create);
    repository.get.mockClear();
    await expect(call('bots:get', { id: ID })).resolves.toMatchObject({
      record: { id: ID },
    });
    expect(repository.get.mock.calls).toEqual([
      [ID, { kind: 'user' }],
      [ID, scope],
    ]);
  });

  it('refuses an ID present in multiple scopes instead of choosing or mutating one', async () => {
    const { call, repository } = setup({}, undefined, [ROOT, 'C:\\Second']);
    const record = BotsRpcSchemas['bots:create'].result.parse(
      await call('bots:create', create),
    ).record;
    repository.get.mockImplementation((_id, requested) => {
      const definition = { ...record, scope: requested };
      return { raw: definition, definition, diagnostics: [] };
    });
    await expect(call('bots:get', { id: ID })).rejects.toMatchObject({
      errorCode: 'BOT_REVISION_CONFLICT',
    });
    repository.save.mockClear();
    await expect(
      call('bots:set-enabled', { id: ID, expectedRevision: 1, enabled: false }),
    ).rejects.toMatchObject({ errorCode: 'BOT_REVISION_CONFLICT' });
    expect(repository.save).not.toHaveBeenCalled();
  });

  it.each([
    'BOT_ARCHIVED',
    'BOT_ACTIVE_WORK',
    'BOT_SCHEMA_UNSUPPORTED',
    'UNAUTHORIZED_WORKSPACE',
  ] as const)('preserves %s while withholding domain paths', async (code) => {
    const { call, app, logger } = setup();
    jest
      .spyOn(app, 'get')
      .mockRejectedValue(
        new BotDomainError(code, 'private C:\\Users\\secret /home/secret'),
      );
    await expect(call('bots:get', { id: ID })).rejects.toMatchObject({
      errorCode: code,
      message: 'Bot request was refused.',
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    new Error('private C:\\secret stack'),
    new RpcUserError('private /secret', 'INVALID_PARAMS'),
    'private /secret',
  ])(
    'logs unexpected errors and emits a generic internal failure: %p',
    async (error) => {
      const { call, app, logger } = setup();
      jest.spyOn(app, 'get').mockRejectedValue(error);
      const response = call('bots:get', { id: ID });
      await expect(response).rejects.toThrow('Bot request failed.');
      await expect(response).rejects.not.toBeInstanceOf(RpcUserError);
      expect(logger.error).toHaveBeenCalledWith(
        'Bot RPC request failed',
        error instanceof Error ? error : { error },
      );
    },
  );

  it('logs an invalid application reply as an internal failure', async () => {
    const { call, app, logger } = setup();
    const created = BotsRpcSchemas['bots:create'].result.parse(
      await call('bots:create', create),
    );
    jest.spyOn(app, 'get').mockResolvedValue({
      executionAvailable: false,
      record: { ...created.record, name: '' },
      diagnostics: [],
    });
    await expect(call('bots:get', { id: ID })).rejects.toThrow(
      'Bot request failed.',
    );
    expect(logger.error).toHaveBeenCalledWith(
      'Bot RPC request failed',
      expect.any(Error),
    );
  });
  it('delegates preview and avatar methods with validated replies and host context', async () => {
    const { call, app } = setup();
    const preview = jest.spyOn(app, 'previewImport').mockResolvedValue({
      executionAvailable: false,
      items: [],
      diagnostics: [],
    });
    const upload = jest
      .spyOn(app, 'uploadAvatar')
      .mockResolvedValue({ imageId: ID });
    const get = jest
      .spyOn(app, 'getAvatar')
      .mockResolvedValue({ mediaType: 'image/png', dataBase64: 'AAAA' });
    const input = {
      source: { kind: 'preset', presetId: 'preset' },
      targetScope: scope,
    };
    await expect(call('bots:preview-import', input)).resolves.toMatchObject({
      executionAvailable: false,
      items: [],
    });
    expect(preview).toHaveBeenCalledWith(input);
    const avatar = { scope, mediaType: 'image/png', dataBase64: 'AAAA' };
    await expect(call('bots:upload-avatar', avatar)).resolves.toEqual({
      imageId: ID,
    });
    expect(upload).toHaveBeenCalledWith(avatar);
    await expect(
      call('bots:get-avatar', { botId: ID, imageId: ID }),
    ).resolves.toEqual({ mediaType: 'image/png', dataBase64: 'AAAA' });
    expect(get).toHaveBeenCalledWith({ botId: ID, imageId: ID }, [ROOT]);
  });

  it('serves update, archive and restore through the application', async () => {
    const { call } = setup();
    const created = BotsRpcSchemas['bots:create'].result.parse(
      await call('bots:create', create),
    );
    const definition = {
      ...BotEditableSchema.strip().parse(created.record),
      name: 'Updated',
    };
    await expect(
      call('bots:update', {
        id: ID,
        expectedRevision: 1,
        schemaVersion: 2,
        definition,
      }),
    ).resolves.toMatchObject({ record: { id: ID } });
    await expect(
      call('bots:archive', { id: ID, expectedRevision: 2 }),
    ).resolves.toMatchObject({ record: { enabled: false, archivedAt: 10 } });
    await expect(
      call('bots:restore', { id: ID, expectedRevision: 3 }),
    ).resolves.toMatchObject({ record: { enabled: false, archivedAt: null } });
  });

  describe('bot change reports', () => {
    const writes = (definition: unknown) =>
      [
        [
          'bots:update',
          { expectedRevision: 1, schemaVersion: 2, definition },
          'enabled',
        ],
        [
          'bots:set-enabled',
          { expectedRevision: 2, enabled: false },
          'disabled',
        ],
        ['bots:set-enabled', { expectedRevision: 3, enabled: true }, 'enabled'],
        ['bots:archive', { expectedRevision: 4 }, 'archived'],
        ['bots:restore', { expectedRevision: 5 }, 'disabled'],
        [
          'bots:delete',
          {
            expectedRevision: 6,
            retention: { memory: 'keep', history: 'keep' },
          },
          'deleted',
        ],
      ] as const;
    async function createBot(call: ReturnType<typeof setup>['call']) {
      const { record } = BotsRpcSchemas['bots:create'].result.parse(
        await call('bots:create', create),
      );
      return writes({
        ...BotEditableSchema.strip().parse(record),
        name: 'Updated',
      });
    }

    it('reports the new state after each successful write', async () => {
      const onBotChanged = jest.fn();
      const { call } = setup({}, undefined, [ROOT], onBotChanged);
      const steps = await createBot(call);
      await call('bots:get', { id: ID });
      expect(onBotChanged).not.toHaveBeenCalled();

      for (const [index, [method, params, state]] of steps.entries()) {
        await call(method, { id: ID, ...params });
        expect(onBotChanged).toHaveBeenCalledTimes(index + 1);
        expect(onBotChanged).toHaveBeenLastCalledWith({ botId: ID, state });
      }
    });

    it('reports a stored write whose reply is invalid', async () => {
      const onBotChanged = jest.fn();
      const { call, app } = setup({}, undefined, [ROOT], onBotChanged);
      const created = BotsRpcSchemas['bots:create'].result.parse(
        await call('bots:create', create),
      );
      jest.spyOn(app, 'setEnabled').mockResolvedValue({
        record: { ...created.record, name: '', enabled: false },
        diagnostics: [],
      });
      await expect(
        call('bots:set-enabled', {
          id: ID,
          expectedRevision: 1,
          enabled: false,
        }),
      ).rejects.toThrow('Bot request failed.');
      expect(onBotChanged).toHaveBeenCalledWith({
        botId: ID,
        state: 'disabled',
      });
    });

    it('reports nothing when a write fails', async () => {
      const onBotChanged = jest.fn();
      const { call } = setup({}, undefined, [ROOT], onBotChanged);
      for (const [method, params] of await createBot(call)) {
        await expect(
          call(method, { id: ID, ...params, expectedRevision: 9 }),
        ).rejects.toBeInstanceOf(RpcUserError);
      }
      expect(onBotChanged).not.toHaveBeenCalled();
    });

    it('keeps the write successful when the listener throws', async () => {
      const { call, logger } = setup({}, undefined, [ROOT], () => {
        throw new Error('listener');
      });
      for (const [method, params] of await createBot(call)) {
        await expect(
          call(method, { id: ID, ...params }),
        ).resolves.toBeDefined();
      }
      expect(logger.error).toHaveBeenCalledTimes(6);
    });
  });

  it('registers all nineteen methods once without resolving storage or conversation', () => {
    const { methods, resolve } = setup();
    expect([...methods.keys()]).toEqual(BotsRpcHandlers.METHODS);
    expect(BotsRpcHandlers.METHODS).toHaveLength(19);
    expect(
      Object.keys({ ...BotsRpcSchemas, ...BotsConversationRpcSchemas }),
    ).toEqual(BotsRpcHandlers.METHODS);
    for (const method of BotsRpcHandlers.METHODS)
      expect(RPC_METHOD_NAMES.filter((name) => name === method)).toHaveLength(
        1,
      );
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each(['repository', 'application'])(
    'sanitizes an unbound %s resolver failure',
    async (kind) => {
      const child = container.createChildContainer();
      if (kind === 'repository') registerBotsServices(child);
      const resolver: BotApplicationResolver = () =>
        child.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION);
      const { call } = setup({}, resolver);
      await expect(call('bots:get', { id: ID })).rejects.toMatchObject({
        errorCode: 'PERSISTENCE_UNAVAILABLE',
        message: 'Bot storage is unavailable.',
      });
      await expect(call('bots:get', { id: ID })).rejects.toBeInstanceOf(
        RpcUserError,
      );
    },
  );

  it('rejects renderer workspace paths on ID-based operations and uses host context', async () => {
    const { call, authorize, resolve } = setup();
    await expect(
      call('bots:get', { id: ID, workspaceRoot: 'C:\\Other' }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    expect(resolve).not.toHaveBeenCalled();
    await expect(call('bots:get', { id: ID })).rejects.toMatchObject({
      errorCode: 'BOT_NOT_FOUND',
    });
    expect(authorize).toHaveBeenCalledWith(ROOT);
  });

  it('upgrades a V1 stored snapshot and historical revision to a V2 get reply', async () => {
    const { call, rows, repository } = setup();
    const created = BotsRpcSchemas['bots:create'].result.parse(
      await call('bots:create', create),
    );
    const { origin, ...fields } = created.record;
    void origin;
    const legacy: BotDefinition = {
      ...fields,
      schemaVersion: 1,
      runtime: { providerId: 'old', modelId: 'explicit' },
    };
    rows.set(ID, { raw: legacy, definition: legacy, diagnostics: [] });
    expect(await call('bots:get', { id: ID })).toMatchObject({
      record: {
        schemaVersion: 2,
        runtime: { kind: 'main', model: 'explicit' },
      },
    });
    rows.set(ID, {
      raw: created.record,
      definition: { ...created.record, revision: 2 },
      diagnostics: [],
    });
    repository.revisions.mockReturnValue([
      {
        botId: ID,
        revision: 1,
        schemaVersion: 1,
        definitionJson: JSON.stringify(legacy),
        createdAt: 10,
      },
    ]);
    expect(await call('bots:get', { id: ID, revision: 1 })).toMatchObject({
      record: { schemaVersion: 2, revision: 1 },
    });
  });

  it('hides tombstones even when get requests an old revision', async () => {
    const { call } = setup();
    await call('bots:create', create);
    await expect(
      call('bots:delete', {
        id: ID,
        expectedRevision: 1,
        retention: { memory: 'keep', history: 'keep' },
      }),
    ).resolves.toMatchObject({ tombstoned: true });
    for (const params of [{ id: ID }, { id: ID, revision: 1 }])
      await expect(call('bots:get', params)).rejects.toMatchObject({
        errorCode: 'BOT_NOT_FOUND',
      });
  });

  it('preserves unreadable items and unidentified row count in list replies', async () => {
    const { call, repository } = setup();
    repository.list
      .mockReturnValueOnce([
        {
          raw: { id: ID, schemaVersion: 99 },
          definition: null,
          diagnostics: ['unsupported-schema-version'],
        },
        { raw: {}, definition: null, diagnostics: ['invalid-row'] },
      ])
      .mockReturnValueOnce([]);
    await expect(
      call('bots:list', { workspaceRoot: ROOT }),
    ).resolves.toMatchObject({
      summaries: [],
      unidentifiedRowCount: 1,
      unreadable: [{ id: ID, schemaVersion: 99 }],
    });
  });

  it('maps optimistic concurrency conflicts to the typed refusal', async () => {
    const { call, repository } = setup();
    await call('bots:create', create);
    repository.save.mockImplementation(() => {
      throw new BotRepositoryError('conflict', 'private database path');
    });
    await expect(
      call('bots:set-enabled', { id: ID, expectedRevision: 1, enabled: false }),
    ).rejects.toMatchObject({ errorCode: 'BOT_REVISION_CONFLICT' });
    await expect(
      call('bots:archive', { id: ID, expectedRevision: 2 }),
    ).rejects.toMatchObject({ errorCode: 'BOT_REVISION_CONFLICT' });
  });

  it('refuses retention deletion when external ownership cannot be removed', async () => {
    const { call, repository } = setup({
      retentionParticipants: [
        {
          inspect: () => ({
            memory: 1,
            history: 0,
            activeWork: false,
            supported: true,
          }),
        },
        memoryOwner,
      ],
    });
    await call('bots:create', create);
    await expect(
      call('bots:delete', {
        id: ID,
        expectedRevision: 1,
        retention: { memory: 'purge', history: 'purge' },
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_RETENTION_UNAVAILABLE' });
    expect(repository.delete).not.toHaveBeenCalled();
  });

  it('refuses deletion without a memory-owning participant', async () => {
    const { call, repository } = setup({ retentionParticipants: [] });
    await call('bots:create', create);
    await expect(
      call('bots:delete', {
        id: ID,
        expectedRevision: 1,
        retention: { memory: 'keep', history: 'keep' },
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_RETENTION_UNAVAILABLE' });
    expect(repository.delete).not.toHaveBeenCalled();
  });

  it('rejects unknown fields, malformed data and newer write schemas before resolving', async () => {
    const { call, resolve } = setup();
    for (const params of [
      { ...create, extra: true },
      { ...create, schemaVersion: 3 },
      { definition: { name: '' } },
    ])
      await expect(call('bots:create', params)).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
      });
    await expect(
      call('bots:update', {
        id: ID,
        expectedRevision: 1,
        schemaVersion: 3,
        definition: BotEditableSchema.parse({
          ...create.definition,
          description: '',
          runtime: { kind: 'default' },
          skills: [],
          memoryScope: { kind: 'private' },
          toolRequirements: { allow: [], deny: [] },
          triggers: [],
          approvalRules: { mode: 'ask' },
        }),
      }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    expect(resolve).not.toHaveBeenCalled();
  });

  describe('bot conversation RPC methods', () => {
    const CONVERSATION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const RUN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const LINK_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const CLIENT_MSG_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const WORKSPACE_ROOT = '/workspace/project';

    const sampleLink: BotSessionLink = {
      id: LINK_ID,
      ordinal: 1,
      tabId: 'bot-tab-1',
      sessionId: 'sdk-session-1',
      state: 'active',
      predecessorId: null,
      successorId: null,
      failure: null,
      createdAt: 100,
      endedAt: null,
    };

    const sampleRun: BotRun = {
      id: RUN_ID,
      sequence: 1,
      kind: 'message',
      source: 'ui',
      state: 'running',
      prompt: 'Hello bot',
      botName: 'Review',
      revision: 1,
      config: null,
      steersRunId: null,
      sessionId: 'sdk-session-1',
      error: null,
      queuedAt: 100,
      startedAt: 101,
      endedAt: null,
    };

    const sampleConversation: BotConversation = {
      id: CONVERSATION_ID,
      botId: ID,
      botName: 'Review',
      workspaceRoot: WORKSPACE_ROOT,
      phase: 'idle',
      currentRevision: 1,
      activeRun: null,
      queued: [],
      activeLink: sampleLink,
      rolloverPrompt: null,
      lastRolloverFailure: null,
    };

    function setupConversation(
      options: Partial<BotsRpcHandlerOptions> = {},
      roots: readonly string[] = [WORKSPACE_ROOT],
    ) {
      const service: jest.Mocked<
        Pick<
          BotConversationService,
          'start' | 'open' | 'message' | 'stop' | 'status' | 'rollover' | 'runs'
        >
      > = {
        start: jest.fn<
          ReturnType<BotConversationService['start']>,
          Parameters<BotConversationService['start']>
        >(async () => ({ conversation: sampleConversation })),
        open: jest.fn<
          ReturnType<BotConversationService['open']>,
          Parameters<BotConversationService['open']>
        >(async () => ({
          conversation: { ...sampleConversation, activeLink: sampleLink },
          tabId: sampleLink.tabId,
        })),
        message: jest.fn<
          ReturnType<BotConversationService['message']>,
          Parameters<BotConversationService['message']>
        >(async (_input, source = 'ui') => ({
          run: { ...sampleRun, source },
          conversation: {
            ...sampleConversation,
            phase: 'working',
            activeRun: { ...sampleRun, source },
          },
        })),
        stop: jest.fn<
          ReturnType<BotConversationService['stop']>,
          Parameters<BotConversationService['stop']>
        >(async () => ({
          stoppedRunId: RUN_ID,
          cancelled: [],
          conversation: sampleConversation,
        })),
        status: jest.fn<
          ReturnType<BotConversationService['status']>,
          Parameters<BotConversationService['status']>
        >(async () => ({ conversation: sampleConversation })),
        rollover: jest.fn<
          ReturnType<BotConversationService['rollover']>,
          Parameters<BotConversationService['rollover']>
        >(async () => ({
          conversation: sampleConversation,
          outcome: 'rolled-over',
        })),
        runs: jest.fn<
          ReturnType<BotConversationService['runs']>,
          Parameters<BotConversationService['runs']>
        >(async () => ({
          runs: [sampleRun],
          links: [sampleLink],
          nextCursor: null,
        })),
      };
      const transcriptReader = {
        readTranscript: jest.fn(async () => ({
          entries: [
            {
              runId: RUN_ID,
              role: 'user' as const,
              text: 'Hello',
              timestamp: 1000,
            },
            {
              runId: RUN_ID,
              role: 'assistant' as const,
              text: 'Hi there!',
              timestamp: 1001,
            },
          ],
          nextCursor: null,
        })),
      };
      const resolveConversation = jest.fn(
        options.resolveConversation ??
          (() => service as unknown as BotConversationService),
      );
      const resolveTranscript = jest.fn(
        options.resolveTranscript ?? (() => transcriptReader),
      );
      const resolveApplication = jest.fn(
        () =>
          ({
            isExecutionAvailable: () => true,
          }) as unknown as BotApplicationService,
      );
      const methods = new Map<string, (params: unknown) => Promise<unknown>>();
      const logger = { error: jest.fn() };
      const handler = new BotsRpcHandlers(
        {
          registerMethod: (name, callback) => {
            methods.set(name, callback);
          },
        },
        resolveApplication,
        { getWorkspaceFolders: () => [...roots] },
        logger,
        {
          ...options,
          resolveConversation,
          resolveTranscript,
        },
      );
      handler.register();
      const call = async (name: string, params: unknown): Promise<unknown> => {
        const callback = methods.get(name);
        if (!callback) throw new Error('Missing handler');
        return callback(params);
      };
      return {
        service,
        transcriptReader,
        resolveConversation,
        resolveTranscript,
        resolveApplication,
        logger,
        call,
      };
    }

    it('resolves BOTS_TOKENS.CONVERSATION lazily only on invocation and sanitizes unbound failures', async () => {
      const { resolveConversation, resolveApplication, call } =
        setupConversation();
      expect(resolveConversation).not.toHaveBeenCalled();

      await call('bots:status', { botId: ID, workspaceRoot: WORKSPACE_ROOT });
      expect(resolveConversation).toHaveBeenCalledTimes(1);
      expect(resolveApplication).not.toHaveBeenCalled();

      await call('bots:stop', { botId: ID, workspaceRoot: WORKSPACE_ROOT });
      await call('bots:runs', { botId: ID, workspaceRoot: WORKSPACE_ROOT });
      expect(resolveApplication).not.toHaveBeenCalled();

      const child = container.createChildContainer();
      const { call: unboundCall } = setupConversation({
        resolveConversation: () =>
          child.resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION),
      });
      await expect(
        unboundCall('bots:start', { botId: ID, workspaceRoot: WORKSPACE_ROOT }),
      ).rejects.toMatchObject({
        errorCode: 'PERSISTENCE_UNAVAILABLE',
        message: 'Bot storage is unavailable.',
      });

      const methods = new Map<string, (params: unknown) => Promise<unknown>>();
      new BotsRpcHandlers(
        {
          registerMethod: (name, callback) => {
            methods.set(name, callback);
          },
        },
        resolveApplication,
        { getWorkspaceFolders: () => [WORKSPACE_ROOT] },
        { error: jest.fn() },
      ).register();
      const missingResolverCall = methods.get('bots:start');
      if (!missingResolverCall) throw new Error('Missing handler');
      await expect(
        missingResolverCall({ botId: ID, workspaceRoot: WORKSPACE_ROOT }),
      ).rejects.toMatchObject({
        errorCode: 'PERSISTENCE_UNAVAILABLE',
        message: 'Bot storage is unavailable.',
      });
    });

    it('routes all six conversation methods, validates params, and derives source from handler options', async () => {
      const { service, call } = setupConversation({ source: 'cli' });

      await expect(
        call('bots:start', { botId: ID, workspaceRoot: WORKSPACE_ROOT }),
      ).resolves.toMatchObject({ conversation: { id: CONVERSATION_ID } });
      expect(service.start).toHaveBeenCalledWith({
        botId: ID,
        workspaceRoot: WORKSPACE_ROOT,
      });

      // bots:open returns the link tab id and starts no run.
      await expect(
        call('bots:open', { botId: ID, workspaceRoot: WORKSPACE_ROOT }),
      ).resolves.toEqual({
        conversation: { ...sampleConversation, activeLink: sampleLink },
        tabId: sampleLink.tabId,
      });
      expect(service.open).toHaveBeenCalledWith({
        botId: ID,
        workspaceRoot: WORKSPACE_ROOT,
      });
      expect(service.message).not.toHaveBeenCalled();

      await expect(
        call('bots:message', {
          botId: ID,
          workspaceRoot: WORKSPACE_ROOT,
          prompt: 'Hello bot',
          clientMessageId: CLIENT_MSG_ID,
          mode: 'queue',
        }),
      ).resolves.toMatchObject({ run: { source: 'cli' } });
      expect(service.message).toHaveBeenCalledWith(
        {
          botId: ID,
          workspaceRoot: WORKSPACE_ROOT,
          prompt: 'Hello bot',
          clientMessageId: CLIENT_MSG_ID,
          mode: 'queue',
        },
        'cli',
        'cli',
      );

      await expect(
        call('bots:stop', { botId: ID, workspaceRoot: WORKSPACE_ROOT }),
      ).resolves.toMatchObject({ stoppedRunId: RUN_ID });
      expect(service.stop).toHaveBeenCalledWith({
        botId: ID,
        workspaceRoot: WORKSPACE_ROOT,
      });

      await expect(
        call('bots:status', { botId: ID, workspaceRoot: WORKSPACE_ROOT }),
      ).resolves.toMatchObject({ conversation: { id: CONVERSATION_ID } });

      await expect(
        call('bots:rollover', { botId: ID, workspaceRoot: WORKSPACE_ROOT }),
      ).resolves.toMatchObject({ outcome: 'rolled-over' });

      await expect(
        call('bots:runs', {
          botId: ID,
          workspaceRoot: WORKSPACE_ROOT,
          limit: 25,
        }),
      ).resolves.toMatchObject({ runs: [sampleRun], nextCursor: null });
      expect(service.runs).toHaveBeenCalledWith({
        botId: ID,
        workspaceRoot: WORKSPACE_ROOT,
        limit: 25,
      });

      const { service: defaultSourceService, call: defaultCall } =
        setupConversation();
      await expect(
        defaultCall('bots:message', {
          botId: ID,
          workspaceRoot: WORKSPACE_ROOT,
          prompt: 'Default UI',
          clientMessageId: CLIENT_MSG_ID,
          mode: 'if-idle',
        }),
      ).resolves.toMatchObject({ run: { source: 'ui' } });
      expect(defaultSourceService.message).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: 'Default UI' }),
        'ui',
        'tab',
      );
    });

    it('passes files and images to the bot service and sets the channel per caller', async () => {
      const image = { data: 'aGVsbG8=', mediaType: 'image/png' };
      const params = {
        botId: ID,
        workspaceRoot: WORKSPACE_ROOT,
        prompt: 'Look',
        clientMessageId: CLIENT_MSG_ID,
        mode: 'queue' as const,
        files: ['/workspace/a.ts'],
        images: [image],
      };
      const desktop = setupConversation();
      await desktop.call('bots:message', { ...params, voice: true });
      expect(desktop.service.message).toHaveBeenCalledWith(
        expect.objectContaining({
          files: ['/workspace/a.ts'],
          images: [image],
        }),
        'ui',
        'voice',
      );
      // The CLI channel wins over a voice marker.
      const cli = setupConversation({ source: 'cli' });
      await cli.call('bots:message', { ...params, voice: true });
      expect(cli.service.message).toHaveBeenCalledWith(
        expect.anything(),
        'cli',
        'cli',
      );
      // Over the chat turn bounds: refused before the service.
      const bounded = setupConversation();
      await expect(
        bounded.call('bots:message', {
          ...params,
          images: Array(17).fill(image),
        }),
      ).rejects.toBeDefined();
      expect(bounded.service.message).not.toHaveBeenCalled();
    });

    it('rejects invalid params and caller-supplied source without resolving conversation', async () => {
      const { resolveConversation, call } = setupConversation({ source: 'ui' });

      for (const [method, params] of [
        ['bots:start', { botId: 'not-a-uuid', workspaceRoot: WORKSPACE_ROOT }],
        [
          'bots:message',
          {
            botId: ID,
            workspaceRoot: WORKSPACE_ROOT,
            prompt: 'Hello',
            clientMessageId: CLIENT_MSG_ID,
            mode: 'queue',
            source: 'cli',
          },
        ],
        [
          'bots:message',
          {
            botId: ID,
            workspaceRoot: WORKSPACE_ROOT,
            prompt: '   ',
            clientMessageId: CLIENT_MSG_ID,
            mode: 'steer',
          },
        ],
        ['bots:runs', { botId: ID, workspaceRoot: WORKSPACE_ROOT, limit: 101 }],
        ['bots:status', { botId: ID, workspaceRoot: WORKSPACE_ROOT, extra: 1 }],
        [
          'bots:transcript',
          { botId: ID, workspaceRoot: WORKSPACE_ROOT, runId: 'not-a-uuid' },
        ],
        [
          'bots:transcript',
          { botId: ID, workspaceRoot: WORKSPACE_ROOT, limit: 101 },
        ],
      ] as const) {
        await expect(call(method, params)).rejects.toMatchObject({
          errorCode: 'INVALID_PARAMS',
        });
      }
      expect(resolveConversation).not.toHaveBeenCalled();
    });

    it('gates workspaceRoot with BotWorkspaceAuthorizationPort and forwards canonical open root', async () => {
      const { service, call } = setupConversation({}, [WORKSPACE_ROOT]);

      for (const badRoot of [
        '/workspace/other',
        '/workspace/project/../secret',
        'relative/path',
      ]) {
        await expect(
          call('bots:start', { botId: ID, workspaceRoot: badRoot }),
        ).rejects.toMatchObject({
          errorCode: 'UNAUTHORIZED_WORKSPACE',
          message: 'Bot request was refused.',
        });
      }
      expect(service.start).not.toHaveBeenCalled();

      await call('bots:start', {
        botId: ID,
        workspaceRoot: `${WORKSPACE_ROOT}/`,
      });
      expect(service.start).toHaveBeenCalledWith({
        botId: ID,
        workspaceRoot: WORKSPACE_ROOT,
      });
    });

    it.each([
      'BOT_DISABLED',
      'BOT_RUNTIME_UNSUPPORTED',
      'BOT_RESOURCE_MISSING',
      'BOT_POLICY_UNAVAILABLE',
      'BOT_ROLLOVER_IN_PROGRESS',
      'BOT_SESSION_OWNED',
    ] as const)(
      'maps BotDomainError %s to RpcUserError without leaking internal details',
      async (code) => {
        const { service, call } = setupConversation();
        service.message.mockRejectedValueOnce(
          new BotDomainError(code, 'C:\\private\\secret\\detail'),
        );
        const rejected = call('bots:message', {
          botId: ID,
          workspaceRoot: WORKSPACE_ROOT,
          prompt: 'Hi',
          clientMessageId: CLIENT_MSG_ID,
          mode: 'queue',
        });
        await expect(rejected).rejects.toBeInstanceOf(RpcUserError);
        await expect(rejected).rejects.toMatchObject({
          errorCode: code,
          message: 'Bot request was refused.',
        });
      },
    );

    it('logs unexpected conversation errors and invalid replies as internal failures', async () => {
      const { service, logger, call } = setupConversation();
      const failure = new Error('private sqlite path');
      service.stop.mockRejectedValueOnce(failure);
      const errCall = call('bots:stop', {
        botId: ID,
        workspaceRoot: WORKSPACE_ROOT,
      });
      await expect(errCall).rejects.toThrow('Bot request failed.');
      await expect(errCall).rejects.not.toBeInstanceOf(RpcUserError);
      expect(logger.error).toHaveBeenCalledWith(
        'Bot RPC request failed',
        failure,
      );

      service.status.mockResolvedValueOnce({
        conversation: {
          ...sampleConversation,
          botName: '',
        },
      });
      await expect(
        call('bots:status', { botId: ID, workspaceRoot: WORKSPACE_ROOT }),
      ).rejects.toThrow('Bot request failed.');
      expect(logger.error).toHaveBeenCalledTimes(2);
    });

    it('refuses bots:start, bots:message, and bots:rollover with PROVIDER_SESSION_UNAVAILABLE when executionAvailable=false while preserving bots:stop for running work', async () => {
      const toSqlValue = (input: unknown): SQLInputValue => {
        if (
          input === null ||
          typeof input === 'string' ||
          typeof input === 'number' ||
          typeof input === 'bigint' ||
          input instanceof Uint8Array
        ) {
          return input;
        }
        throw new Error('Unexpected SQLite parameter');
      };
      const raw = new DatabaseSync(':memory:');
      raw.exec('PRAGMA foreign_keys = ON');
      for (const version of [84, 105, 108]) {
        const migration = MIGRATIONS.find((entry) => entry.version === version);
        if (!migration?.sql) throw new Error(`Migration ${version} missing`);
        raw.exec(migration.sql);
      }
      const db: SqliteDatabase = {
        exec: (text) => raw.exec(text),
        prepare: (text) => {
          const stmt = raw.prepare(text);
          return {
            run: (...params: unknown[]) => {
              const result = stmt.run(...params.map(toSqlValue));
              return {
                changes: Number(result.changes),
                lastInsertRowid: result.lastInsertRowid,
              };
            },
            get: (...params: unknown[]) => stmt.get(...params.map(toSqlValue)),
            all: (...params: unknown[]) => stmt.all(...params.map(toSqlValue)),
            iterate: function* (...params: unknown[]) {
              yield* stmt.iterate(...params.map(toSqlValue));
            },
          };
        },
        pragma: (text) => raw.exec(`PRAGMA ${text}`),
        close: () => raw.close(),
        get open() {
          return raw.isOpen;
        },
        get inTransaction() {
          return raw.isTransaction;
        },
        transaction: (fn) => fn,
      };
      raw.exec(
        'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
      );
      MIGRATIONS.find((entry) => entry.version === 110)?.run?.(db);
      const botRepo = new SqliteBotRepository({ db }, { debug: jest.fn() });
      const runRepo = new SqliteBotRunRepository({ db }, { debug: jest.fn() });
      let now = 10_000;
      let seq = 0;
      botRepo.configure({ now: () => now });
      runRepo.configure({
        now: () => now,
        newId: () =>
          `30000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
      });

      const listeners = new Set<(event: BotHostEvent) => void>();
      const sessionHost = {
        resolve: jest.fn(async () => ({
          ok: true as const,
          runtime: 'claude-sdk' as const,
          providerId: 'claude-cli',
          model: 'claude-sonnet-4-6',
          hostDeny: [],
        })),
        start: jest.fn(async (input) => {
          const sessionId = `sdk-${input.tabId}`;
          for (const listener of listeners) {
            listener({ type: 'session-bound', tabId: input.tabId, sessionId });
          }
          return { started: true as const, sessionId };
        }),
        send: jest.fn(async () => ({ sent: true as const })),
        retireForRevision: jest.fn(async () => undefined),
        interruptTurn: jest.fn(async () => true),
        end: jest.fn(async () => undefined),
        contextUsage: jest.fn(() => null),
        summarize: jest.fn(async () => ({
          ok: true as const,
          text: 'summary',
        })),
        subscribe: jest.fn((listener: (event: BotHostEvent) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        }),
        isTurnActive: jest.fn(() => true),
        isProcessAlive: jest.fn(() => true),
        hostIdentity: jest.fn(() => ({ pid: process.pid, startedAt: 10_000 })),
      } satisfies BotSessionHostPort;

      const workspaceAuthorization = {
        authorize: jest.fn(async (root: string) => {
          if (root === WORKSPACE_ROOT) return WORKSPACE_ROOT;
          throw new Error('Closed');
        }),
      };
      const catalog = {
        read: async () => ({
          status: 'available' as const,
          mainProviders: [],
          lanes: [],
          skills: [],
          toolIds: [],
          diagnostics: [],
        }),
      };
      const sourceReader = {
        read: async () => ({ items: [], diagnostics: [] }),
      };

      let allowed = true;
      const child = container.createChildContainer();
      child.registerInstance(PERSISTENCE_TOKENS.BOT_REPOSITORY, botRepo);
      child.registerInstance(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY, runRepo);
      child.registerInstance(BOTS_TOKENS.SESSION_HOST, sessionHost);
      child.registerInstance(BOTS_TOKENS.CATALOG, catalog);
      child.registerInstance(BOTS_TOKENS.SOURCE_READER, sourceReader);
      child.registerInstance(
        BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
        workspaceAuthorization,
      );
      registerBotsServices(child, {
        now: () => ++now,
        newId: () => ID,
        executionAvailable: () => allowed,
      });

      const methods = new Map<string, (params: unknown) => Promise<unknown>>();
      const rpcHandler = new BotsRpcHandlers(
        {
          registerMethod: (name, cb) => {
            methods.set(name, cb);
          },
        },
        () => child.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION),
        { getWorkspaceFolders: () => [WORKSPACE_ROOT] },
        { error: jest.fn() },
        {
          resolveConversation: () =>
            child.resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION),
          source: 'ui',
          workspaceAuthorization,
        },
      );
      rpcHandler.register();
      const invoke = async (name: string, params: unknown) => {
        const cb = methods.get(name);
        if (!cb) throw new Error(`Missing ${name}`);
        return cb(params);
      };

      try {
        await invoke('bots:create', {
          definition: {
            name: 'Admitted Bot',
            instructions: 'Stay helpful.',
            scope: { kind: 'workspace', workspaceRoot: WORKSPACE_ROOT },
          },
        });
        await invoke('bots:message', {
          botId: ID,
          workspaceRoot: WORKSPACE_ROOT,
          prompt: 'Start running work',
          clientMessageId: CLIENT_MSG_ID,
          mode: 'queue',
        });
        expect(sessionHost.start).toHaveBeenCalledTimes(1);

        // Now flip the shared availability predicate to false (same behavior as static false).
        allowed = false;
        expect(
          await invoke('bots:list', { workspaceRoot: WORKSPACE_ROOT }),
        ).toMatchObject({ executionAvailable: false });
        expect(await invoke('bots:get', { id: ID })).toMatchObject({
          executionAvailable: false,
        });

        for (const [methodName, params] of [
          ['bots:start', { botId: ID, workspaceRoot: WORKSPACE_ROOT }],
          [
            'bots:message',
            {
              botId: ID,
              workspaceRoot: WORKSPACE_ROOT,
              prompt: 'Should be refused',
              clientMessageId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
              mode: 'queue',
            },
          ],
          ['bots:rollover', { botId: ID, workspaceRoot: WORKSPACE_ROOT }],
        ] as const) {
          await expect(invoke(methodName, params)).rejects.toMatchObject({
            errorCode: 'PROVIDER_SESSION_UNAVAILABLE',
            message: 'Bot execution is unavailable.',
          });
        }
        expect(sessionHost.start).toHaveBeenCalledTimes(1);
        expect(sessionHost.send).not.toHaveBeenCalled();

        // Stop must still work for the already-running turn.
        await expect(
          invoke('bots:stop', { botId: ID, workspaceRoot: WORKSPACE_ROOT }),
        ).resolves.toMatchObject({
          stoppedRunId: expect.any(String),
          conversation: { phase: 'idle', activeRun: null },
        });
        expect(sessionHost.interruptTurn).toHaveBeenCalledTimes(1);

        // Explicit static executionAvailable: false override with resolvable host & repo.
        const staticChild = container.createChildContainer();
        staticChild.registerInstance(
          PERSISTENCE_TOKENS.BOT_REPOSITORY,
          botRepo,
        );
        staticChild.registerInstance(
          PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
          runRepo,
        );
        staticChild.registerInstance(BOTS_TOKENS.SESSION_HOST, sessionHost);
        staticChild.registerInstance(BOTS_TOKENS.CATALOG, catalog);
        staticChild.registerInstance(BOTS_TOKENS.SOURCE_READER, sourceReader);
        staticChild.registerInstance(
          BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
          workspaceAuthorization,
        );
        registerBotsServices(staticChild, { executionAvailable: false });
        const staticMethods = new Map<
          string,
          (params: unknown) => Promise<unknown>
        >();
        new BotsRpcHandlers(
          {
            registerMethod: (name, cb) => {
              staticMethods.set(name, cb);
            },
          },
          () =>
            staticChild.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION),
          { getWorkspaceFolders: () => [WORKSPACE_ROOT] },
          { error: jest.fn() },
          {
            resolveConversation: () =>
              staticChild.resolve<BotConversationService>(
                BOTS_TOKENS.CONVERSATION,
              ),
            source: 'ui',
            workspaceAuthorization,
          },
        ).register();
        const invokeStatic = async (name: string, params: unknown) => {
          const cb = staticMethods.get(name);
          if (!cb) throw new Error(`Missing ${name}`);
          return cb(params);
        };
        expect(
          await invokeStatic('bots:list', { workspaceRoot: WORKSPACE_ROOT }),
        ).toMatchObject({ executionAvailable: false });
        await expect(
          invokeStatic('bots:start', {
            botId: ID,
            workspaceRoot: WORKSPACE_ROOT,
          }),
        ).rejects.toMatchObject({
          errorCode: 'PROVIDER_SESSION_UNAVAILABLE',
          message: 'Bot execution is unavailable.',
        });
        await expect(
          invokeStatic('bots:message', {
            botId: ID,
            workspaceRoot: WORKSPACE_ROOT,
            prompt: 'Refused under static false',
            clientMessageId: '12121212-1212-4121-8121-121212121212',
            mode: 'queue',
          }),
        ).rejects.toMatchObject({
          errorCode: 'PROVIDER_SESSION_UNAVAILABLE',
          message: 'Bot execution is unavailable.',
        });
        await expect(
          invokeStatic('bots:stop', {
            botId: ID,
            workspaceRoot: WORKSPACE_ROOT,
          }),
        ).resolves.toMatchObject({
          stoppedRunId: null,
          conversation: { phase: 'idle' },
        });
        staticChild
          .resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION)
          .dispose();

        // Missing dependencies must keep failing closed with PERSISTENCE_UNAVAILABLE.
        const missingHostChild = container.createChildContainer();
        missingHostChild.registerInstance(
          PERSISTENCE_TOKENS.BOT_REPOSITORY,
          botRepo,
        );
        missingHostChild.registerInstance(
          PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
          runRepo,
        );
        missingHostChild.registerInstance(BOTS_TOKENS.CATALOG, catalog);
        missingHostChild.registerInstance(
          BOTS_TOKENS.SOURCE_READER,
          sourceReader,
        );
        missingHostChild.registerInstance(
          BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
          workspaceAuthorization,
        );
        registerBotsServices(missingHostChild);
        const missingMethods = new Map<
          string,
          (params: unknown) => Promise<unknown>
        >();
        new BotsRpcHandlers(
          {
            registerMethod: (name, cb) => {
              missingMethods.set(name, cb);
            },
          },
          () =>
            missingHostChild.resolve<BotApplicationService>(
              BOTS_TOKENS.APPLICATION,
            ),
          { getWorkspaceFolders: () => [WORKSPACE_ROOT] },
          { error: jest.fn() },
          {
            resolveConversation: () =>
              missingHostChild.resolve<BotConversationService>(
                BOTS_TOKENS.CONVERSATION,
              ),
            source: 'ui',
            workspaceAuthorization,
          },
        ).register();
        const invokeMissing = async (name: string, params: unknown) => {
          const cb = missingMethods.get(name);
          if (!cb) throw new Error(`Missing ${name}`);
          return cb(params);
        };
        await expect(
          invokeMissing('bots:start', {
            botId: ID,
            workspaceRoot: WORKSPACE_ROOT,
          }),
        ).rejects.toMatchObject({
          errorCode: 'PERSISTENCE_UNAVAILABLE',
          message: 'Bot storage is unavailable.',
        });
      } finally {
        child
          .resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION)
          .dispose();
        raw.close();
      }
    });

    it('routes bots:transcript lazily, authorizes workspace, and stays available when execution is disabled', async () => {
      const { transcriptReader, resolveTranscript, resolveConversation, call } =
        setupConversation({
          executionAvailable: () => false,
        });
      expect(resolveTranscript).not.toHaveBeenCalled();

      await expect(
        call('bots:transcript', {
          botId: ID,
          workspaceRoot: WORKSPACE_ROOT,
          runId: RUN_ID,
          limit: 10,
        }),
      ).resolves.toMatchObject({
        entries: [
          { runId: RUN_ID, role: 'user', text: 'Hello', timestamp: 1000 },
          {
            runId: RUN_ID,
            role: 'assistant',
            text: 'Hi there!',
            timestamp: 1001,
          },
        ],
        nextCursor: null,
      });
      expect(resolveTranscript).toHaveBeenCalledTimes(1);
      expect(resolveConversation).not.toHaveBeenCalled();
      expect(transcriptReader.readTranscript).toHaveBeenCalledWith({
        botId: ID,
        workspaceRoot: WORKSPACE_ROOT,
        runId: RUN_ID,
        limit: 10,
      });

      const missingHandlerMethods = new Map<
        string,
        (params: unknown) => Promise<unknown>
      >();
      new BotsRpcHandlers(
        {
          registerMethod: (name, cb) => {
            missingHandlerMethods.set(name, cb);
          },
        },
        () => ({}) as BotApplicationService,
        { getWorkspaceFolders: () => [WORKSPACE_ROOT] },
        { error: jest.fn() },
      ).register();
      const missingTranscript = missingHandlerMethods.get('bots:transcript');
      if (!missingTranscript) throw new Error('Missing bots:transcript');
      await expect(
        missingTranscript({ botId: ID, workspaceRoot: WORKSPACE_ROOT }),
      ).rejects.toMatchObject({
        errorCode: 'PERSISTENCE_UNAVAILABLE',
        message: 'Bot storage is unavailable.',
      });
    });
  });
});
