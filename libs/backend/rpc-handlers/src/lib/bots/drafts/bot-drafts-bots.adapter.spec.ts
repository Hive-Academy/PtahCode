import 'reflect-metadata';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  BotDomainError,
  BotDraftError,
  type BotApplicationService,
  type BotCatalogPort,
  type BotDraftRepositoryPort,
  type BotDraftRow,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import {
  MIGRATIONS,
  SqliteBotRepository,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import type { BotEditable, BotRecord } from '@ptah-extension/shared';
import { BotDraftsBotsAdapter } from './bot-drafts-bots.adapter';

const DRAFT_ID = '11111111-1111-4111-8111-111111111111';
const BOT_ID = '22222222-2222-4222-8222-222222222222';

function makeEditable(
  scope: BotEditable['scope'] = { kind: 'workspace', workspaceRoot: '/repo' },
): BotEditable {
  return {
    name: 'PR Reviewer',
    description: 'Reviews pull requests.',
    instructions: 'Check tests and types.',
    scope,
    runtime: { kind: 'default' },
    skills: [],
    toolRequirements: { allow: [], deny: [] },
    memoryScope:
      scope.kind === 'workspace'
        ? { kind: 'workspace', workspaceRoot: scope.workspaceRoot }
        : { kind: 'private' },
    triggers: [],
    approvalRules: { mode: 'ask' },
  };
}

function makeRecord(overrides: Partial<BotRecord> = {}): BotRecord {
  return {
    schemaVersion: 2,
    id: BOT_ID,
    revision: 1,
    name: 'PR Reviewer',
    description: 'Reviews pull requests.',
    instructions: 'Check tests and types.',
    scope: { kind: 'workspace', workspaceRoot: '/repo' },
    runtime: { kind: 'default' },
    skills: [],
    toolRequirements: { allow: [], deny: [] },
    memoryScope: { kind: 'workspace', workspaceRoot: '/repo' },
    triggers: [],
    approvalRules: { mode: 'ask' },
    enabled: false,
    createdAt: 1000,
    updatedAt: 1000,
    archivedAt: null,
    origin: { kind: 'wizard-generated', generationId: DRAFT_ID },
    ...overrides,
  };
}

function makeDraftRow(overrides: Partial<BotDraftRow> = {}): BotDraftRow {
  return {
    draftId: DRAFT_ID,
    sessionId: 'session-1',
    rootSessionId: 'session-1',
    sessionKind: 'top-level',
    sessionTitle: 'Chat 1',
    workspaceRoot: '/repo',
    surface: 'chat',
    operation: 'create',
    targetBotId: null,
    baseRevision: null,
    status: 'accepting',
    draftRevision: 1,
    clientKey: null,
    normalizedName: 'pr reviewer',
    proposedJson: JSON.stringify({ scope: 'workspace' }),
    proposedHash: 'a'.repeat(64),
    rationale: null,
    hintsJson: '[]',
    suggestedJson: '{}',
    createdAt: 1000,
    updatedAt: 1000,
    expiresAt: 2000,
    absoluteExpiresAt: 3000,
    supersededBy: null,
    acceptClaim: 'claim-1',
    acceptClaimedAt: 1000,
    resultJson: null,
    editedByUser: false,
    finalName: null,
    ...overrides,
  };
}

function createInMemorySqlite(): SqliteDatabase {
  const raw = new DatabaseSync(':memory:');
  const db: SqliteDatabase = {
    exec: (sql) => {
      raw.exec(sql);
    },
    prepare: (sql) => {
      const stmt = raw.prepare(sql);
      return {
        run: (...params: unknown[]) => {
          const result = stmt.run(...(params as SQLInputValue[]));
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get: (...params: unknown[]) =>
          stmt.get(...(params as SQLInputValue[])) as
            Record<string, unknown> | undefined,
        all: (...params: unknown[]) =>
          stmt.all(...(params as SQLInputValue[])) as Record<string, unknown>[],
        iterate: function* (...params: unknown[]) {
          yield* stmt.iterate(...(params as SQLInputValue[])) as Iterable<
            Record<string, unknown>
          >;
        },
      };
    },
    pragma: (pragma) => raw.exec(`PRAGMA ${pragma}`),
    close: () => {
      raw.close();
    },
    get open() {
      return raw.isOpen;
    },
    get inTransaction() {
      return raw.isTransaction;
    },
    transaction: (fn) => fn,
  };
  for (const version of [84, 105]) {
    const migration = MIGRATIONS.find((entry) => entry.version === version);
    if (!migration?.sql) throw new Error(`Migration ${version} missing`);
    db.exec(migration.sql);
  }
  return db;
}

describe('BotDraftsBotsAdapter', () => {
  it('create passes enabled=false, wizard-generated source, and authorized canonical workspaceRoot', async () => {
    const createdRecord = makeRecord({ enabled: false });
    const application = {
      get: jest.fn<
        ReturnType<BotApplicationService['get']>,
        Parameters<BotApplicationService['get']>
      >(),
      create: jest.fn<
        ReturnType<BotApplicationService['create']>,
        Parameters<BotApplicationService['create']>
      >(async () => ({ record: createdRecord, diagnostics: [] })),
      update: jest.fn<
        ReturnType<BotApplicationService['update']>,
        Parameters<BotApplicationService['update']>
      >(),
      setEnabled: jest.fn<
        ReturnType<BotApplicationService['setEnabled']>,
        Parameters<BotApplicationService['setEnabled']>
      >(),
    };
    const workspaceAuthorization: BotWorkspaceAuthorizationPort = {
      authorize: jest.fn(async () => '/repo'),
    };
    const adapter = new BotDraftsBotsAdapter({
      application,
      catalog: { read: jest.fn() } as BotCatalogPort,
      workspaceAuthorization,
      workspace: { getWorkspaceFolders: () => ['/repo'] },
      botRepository: { list: jest.fn(() => []) },
      draftRepository: { get: jest.fn(() => null) },
    });

    const result = await adapter.create({
      definition: makeEditable({ kind: 'workspace', workspaceRoot: '/repo/' }),
      enabled: false,
      draftId: DRAFT_ID,
    });

    expect(workspaceAuthorization.authorize).toHaveBeenCalledWith('/repo/');
    expect(application.create).toHaveBeenCalledWith(
      {
        definition: makeEditable({ kind: 'workspace', workspaceRoot: '/repo' }),
        source: { kind: 'wizard-generated', generationId: DRAFT_ID },
      },
      '/repo',
      { enabled: false },
    );
    expect(result).toEqual({ id: BOT_ID, revision: 1, enabled: false });
  });

  it('update preserves enabled and never forwards an enabled flag', async () => {
    const updatedRecord = makeRecord({ revision: 3, enabled: true });
    const application = {
      get: jest.fn<
        ReturnType<BotApplicationService['get']>,
        Parameters<BotApplicationService['get']>
      >(),
      create: jest.fn<
        ReturnType<BotApplicationService['create']>,
        Parameters<BotApplicationService['create']>
      >(),
      update: jest.fn<
        ReturnType<BotApplicationService['update']>,
        Parameters<BotApplicationService['update']>
      >(async () => ({ record: updatedRecord, diagnostics: [] })),
      setEnabled: jest.fn<
        ReturnType<BotApplicationService['setEnabled']>,
        Parameters<BotApplicationService['setEnabled']>
      >(),
    };
    const adapter = new BotDraftsBotsAdapter({
      application,
      catalog: { read: jest.fn() } as BotCatalogPort,
      workspaceAuthorization: { authorize: jest.fn(async (r) => r) },
      workspace: { getWorkspaceFolders: () => ['/repo'] },
      botRepository: { list: jest.fn(() => []) },
      draftRepository: { get: jest.fn(() => null) },
    });

    const def = makeEditable();
    const result = await adapter.update({
      id: BOT_ID,
      expectedRevision: 2,
      definition: def,
    });

    expect(application.update).toHaveBeenCalledWith(
      {
        id: BOT_ID,
        expectedRevision: 2,
        schemaVersion: 2,
        definition: def,
      },
      ['/repo'],
    );
    expect(application.setEnabled).not.toHaveBeenCalled();
    expect(result).toEqual({ id: BOT_ID, revision: 3, enabled: true });
  });

  it('maps BOT_REVISION_CONFLICT to REVISION_CONFLICT and keeps safe domain error messages', async () => {
    const application: jest.Mocked<
      Pick<BotApplicationService, 'get' | 'create' | 'update' | 'setEnabled'>
    > = {
      get: jest.fn(),
      create: jest.fn(),
      update: jest
        .fn()
        .mockRejectedValueOnce(
          new BotDomainError('BOT_REVISION_CONFLICT', 'Bot revision changed.'),
        )
        .mockRejectedValueOnce(
          new BotDomainError(
            'UNAUTHORIZED_WORKSPACE',
            'Workspace is not open.',
          ),
        ),
      setEnabled: jest.fn(),
    };
    const adapter = new BotDraftsBotsAdapter({
      application,
      catalog: { read: jest.fn() } as BotCatalogPort,
      workspaceAuthorization: { authorize: jest.fn(async (r) => r) },
      workspace: { getWorkspaceFolders: () => ['/repo'] },
      botRepository: { list: jest.fn(() => []) },
      draftRepository: { get: jest.fn(() => null) },
    });

    await expect(
      adapter.update({
        id: BOT_ID,
        expectedRevision: 1,
        definition: makeEditable(),
      }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });

    await expect(
      adapter.update({
        id: BOT_ID,
        expectedRevision: 1,
        definition: makeEditable(),
      }),
    ).rejects.toEqual(
      new BotDraftError('WORKSPACE_CHANGED', 'Workspace is not open.'),
    );
  });

  describe('bot change reports', () => {
    function setupWrites(onBotChanged: jest.Mock) {
      const application = {
        get: jest.fn(),
        create: jest.fn(),
        update: jest.fn(async () => ({
          record: makeRecord({ enabled: false }),
          diagnostics: [],
        })),
        setEnabled: jest.fn(async () => ({
          record: makeRecord({ enabled: true }),
          diagnostics: [],
        })),
      };
      const logger = { warn: jest.fn() };
      const adapter = new BotDraftsBotsAdapter({
        application,
        catalog: { read: jest.fn() } as BotCatalogPort,
        workspaceAuthorization: { authorize: jest.fn(async (r) => r) },
        workspace: { getWorkspaceFolders: () => ['/repo'] },
        botRepository: { list: jest.fn(() => []) },
        draftRepository: { get: jest.fn(() => null) },
        onBotChanged,
        logger,
      });
      const update = () =>
        adapter.update({
          id: BOT_ID,
          expectedRevision: 1,
          definition: makeEditable(),
        });
      const enable = () =>
        adapter.setEnabled({ id: BOT_ID, expectedRevision: 1, enabled: true });
      return { application, logger, update, enable };
    }

    it('reports the stored state after an update and an enable', async () => {
      const onBotChanged = jest.fn();
      const { update, enable } = setupWrites(onBotChanged);
      await update();
      expect(onBotChanged).toHaveBeenLastCalledWith({
        botId: BOT_ID,
        state: 'disabled',
      });
      await enable();
      expect(onBotChanged).toHaveBeenLastCalledWith({
        botId: BOT_ID,
        state: 'enabled',
      });
      expect(onBotChanged).toHaveBeenCalledTimes(2);
    });

    it('reports nothing when the write fails', async () => {
      const onBotChanged = jest.fn();
      const { application, update, enable } = setupWrites(onBotChanged);
      const failure = new BotDomainError('BOT_REVISION_CONFLICT', 'conflict');
      application.update.mockRejectedValueOnce(failure);
      application.setEnabled.mockRejectedValueOnce(failure);
      await expect(update()).rejects.toBeInstanceOf(BotDraftError);
      await expect(enable()).rejects.toBeInstanceOf(BotDraftError);
      expect(onBotChanged).not.toHaveBeenCalled();
    });

    it('keeps the write successful when the listener throws', async () => {
      const { logger, enable } = setupWrites(
        jest.fn(() => {
          throw new Error('listener');
        }),
      );
      await expect(enable()).resolves.toMatchObject({ enabled: true });
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });
  });

  it('findByOriginDraft finds an archived bot using SqliteBotRepository', async () => {
    const db = createInMemorySqlite();
    try {
      const botRepo = new SqliteBotRepository({ db }, { debug: jest.fn() });
      const archived = makeRecord({
        revision: 2,
        enabled: false,
        archivedAt: 2500,
        origin: { kind: 'wizard-generated', generationId: DRAFT_ID },
      });
      botRepo.save(makeRecord({ revision: 1, archivedAt: null }), null);
      botRepo.save(archived, 1);

      const draftRepository: Pick<BotDraftRepositoryPort, 'get'> = {
        get: jest.fn(() => makeDraftRow()),
      };
      const adapter = new BotDraftsBotsAdapter({
        application: {
          get: jest.fn(),
          create: jest.fn(),
          update: jest.fn(),
          setEnabled: jest.fn(),
        },
        catalog: { read: jest.fn() } as BotCatalogPort,
        workspaceAuthorization: { authorize: jest.fn(async (r) => r) },
        workspace: { getWorkspaceFolders: () => ['/repo'] },
        botRepository: botRepo,
        draftRepository,
      });

      await expect(adapter.findByOriginDraft(DRAFT_ID)).resolves.toEqual({
        record: archived,
        id: BOT_ID,
        revision: 2,
        enabled: false,
      });
    } finally {
      db.close();
    }
  });
});

it('forwards the draft selection and catalog warnings', async () => {
  const diagnostics = [
    { code: 'MODEL_UNRESOLVED', field: 'runtime.model' },
    { code: 'EFFORT_UNSUPPORTED', field: 'runtime.effort' },
    { code: 'MODEL_TIER_UNSUPPORTED', field: 'runtime.modelTier' },
    { code: 'TOOL_UNRESOLVED', field: 'toolRequirements' },
  ].map((diagnostic) => ({
    ...diagnostic,
    message: 'Selected value is unavailable.',
    severity: 'warning' as const,
  }));
  const read = jest.fn<
    ReturnType<BotCatalogPort['read']>,
    Parameters<BotCatalogPort['read']>
  >(async (_scope, selection) => ({
    status: selection ? 'available' : 'partial',
    mainProviders: [],
    lanes: [],
    skills: [],
    toolIds: [],
    diagnostics,
  }));
  const adapter = new BotDraftsBotsAdapter({
    application: {
      get: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      setEnabled: jest.fn(),
    },
    catalog: { read },
    workspaceAuthorization: { authorize: async (root) => root },
    workspace: { getWorkspaceFolders: () => ['/repo'] },
    botRepository: { list: () => [] },
    draftRepository: { get: () => null },
  });
  expect(adapter.isHostDeniedTool('mcp__ptah__execute_code')).toBe(true);
  expect(adapter.isHostDeniedTool('mcp__ptah__Task')).toBe(true);
  expect(adapter.isHostDeniedTool('ptah_agent_spawn')).toBe(true);
  expect(adapter.isHostDeniedTool('mcp__example__deploy')).toBe(false);
  const { scope, runtime, skills, toolRequirements } = makeEditable();
  const selection = { runtime, skills, toolRequirements };
  expect(await adapter.catalog(scope, selection)).toMatchObject({
    status: 'available',
    diagnostics,
  });
  expect(read).toHaveBeenCalledWith(scope, selection);
});

it('distinguishes a closed recovery workspace from a missing bot', async () => {
  const get = jest
    .fn()
    .mockRejectedValue(new BotDomainError('BOT_NOT_FOUND', 'Missing'));
  const adapter = new BotDraftsBotsAdapter({
    application: {
      get,
      create: jest.fn(),
      update: jest.fn(),
      setEnabled: jest.fn(),
    },
    catalog: { read: jest.fn() } as BotCatalogPort,
    workspaceAuthorization: { authorize: async (root) => root },
    workspace: { getWorkspaceFolders: () => ['/other'] },
    botRepository: { list: () => [] },
    draftRepository: { get: () => null },
  });
  await expect(adapter.get(BOT_ID, '/repo')).rejects.toMatchObject({
    code: 'WORKSPACE_CHANGED',
  });
  expect(get).not.toHaveBeenCalled();
  await expect(adapter.get(BOT_ID, '/other')).resolves.toBeNull();
});
