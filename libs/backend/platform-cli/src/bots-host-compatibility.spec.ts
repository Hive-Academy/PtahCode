import 'reflect-metadata';
// This suite crosses the backend barrel; use the workspace's host API test double.
jest.mock('vscode', () => jest.requireActual('../../../../__mocks__/vscode'), {
  virtual: true,
});
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';
import type { WriteStream } from 'node:fs';
import { container as rootContainer } from 'tsyringe';
import {
  MIGRATIONS,
  PERSISTENCE_TOKENS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  registerPersistenceSqliteServices,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  BOTS_TOKENS,
  BotApplicationService,
  BotConversationService,
  type BotSessionHostPort,
} from '@ptah-extension/bots';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  BotEditableSchema,
  BotsConversationRpcSchemas,
  BotsRpcSchemas,
} from '@ptah-extension/shared';
import {
  PLATFORM_TOKENS,
  type IFileSystemProvider,
  type IWorkspaceProvider,
  type IOutputChannel,
} from '@ptah-extension/platform-core';
import { registerPlatformCliServices } from './registration';
import { CliCommandRegistry } from './implementations/cli-command-registry';

function parameter(input: unknown): SQLInputValue {
  if (input === null) return null;
  if (
    typeof input === 'string' ||
    typeof input === 'number' ||
    typeof input === 'bigint' ||
    input instanceof Uint8Array
  )
    return input;
  throw new Error('Unexpected SQLite parameter');
}

/** Same database port used by Electron, backed by Node SQLite to avoid native ABI coupling. */
function open(file: string): SqliteDatabase {
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  return {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => {
      const statement = raw.prepare(sql);
      return {
        run: (...params: unknown[]) => {
          const result = statement.run(...params.map(parameter));
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get: (...params: unknown[]) => statement.get(...params.map(parameter)),
        all: (...params: unknown[]) => statement.all(...params.map(parameter)),
        iterate: function* (...params: unknown[]) {
          yield* statement.iterate(...params.map(parameter));
        },
      };
    },
    pragma: (sql) => raw.exec(`PRAGMA ${sql}`),
    close: () => raw.close(),
    get open() {
      return raw.isOpen;
    },
    get inTransaction() {
      return raw.isTransaction;
    },
    transaction: (fn) => fn,
  };
}

describe('bots shared host compatibility', () => {
  it('edits through the CLI application and reads committed revisions through a fresh Electron-equivalent repository', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ptah-bots-hosts-'));
    const child = rootContainer.createChildContainer();
    const file = join(root, 'ptah.db');
    const cliDb = open(file);
    let electronDb: SqliteDatabase | undefined;
    const streams: WriteStream[] = [];
    const fsModule = jest.requireActual<typeof import('node:fs')>('node:fs');
    const createStream = fsModule.createWriteStream;
    const streamSpy = jest
      .spyOn(fsModule, 'createWriteStream')
      .mockImplementation((...args: Parameters<typeof createStream>) => {
        const stream = createStream(...args);
        streams.push(stream);
        return stream;
      });
    try {
      // Apply the production migrations, without importing another project's private module.
      for (const fileName of [
        '0084_bots.ts',
        '0105_bot_runs.ts',
        '0108_bot_run_attachments.ts',
      ]) {
        const migration = readFileSync(
          join(
            __dirname,
            '../../persistence-sqlite/src/lib/migrations',
            fileName,
          ),
          'utf8',
        );
        const sql = /export const sql = `([\s\S]*?)`/.exec(migration)?.[1];
        if (!sql) throw new Error(`Migration SQL missing in ${fileName}`);
        cliDb.exec(sql);
      }
      const delegationMigration = MIGRATIONS.find(
        (entry) => entry.version === 110,
      );
      if (!delegationMigration?.run) throw new Error('Migration 110 missing');
      cliDb.exec(
        'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
      );
      delegationMigration.run(cliDb);
      child.registerInstance(TOKENS.LOGGER, createMockLogger());
      const logger = child.resolve<Logger>(TOKENS.LOGGER);
      registerPlatformCliServices(child, {
        appPath: root,
        userDataPath: root,
        workspacePath: root,
      });
      const workspace = child.resolve<IWorkspaceProvider>(
        PLATFORM_TOKENS.WORKSPACE_PROVIDER,
      );
      expect(workspace.getWorkspaceFolders()).toEqual([root]);
      const fs = child.resolve<IFileSystemProvider>(
        PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER,
      );
      expect(typeof fs.readFileBoundedNoFollow).toBe('function');
      const commands = child.resolve<CliCommandRegistry>(
        PLATFORM_TOKENS.COMMAND_REGISTRY,
      );
      const before = commands.getRegisteredCommands();
      child.registerInstance(PERSISTENCE_TOKENS.SQLITE_DB_PATH, file);
      registerPersistenceSqliteServices(child, logger);
      child.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
        db: cliDb,
      });
      const repository = child.resolve<SqliteBotRepository>(
        PERSISTENCE_TOKENS.BOT_REPOSITORY,
      );
      const runRepository = child.resolve<SqliteBotRunRepository>(
        PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
      );
      expect(runRepository).toBeInstanceOf(SqliteBotRunRepository);
      expect(Object.values(BOTS_TOKENS)).toHaveLength(9);
      // 19 includes bots:open, which opens a bot conversation in a chat tab.
      expect(
        Object.keys(BotsRpcSchemas).length +
          Object.keys(BotsConversationRpcSchemas).length,
      ).toBe(19);
      const sessionHost: BotSessionHostPort = {
        resolve: async () => ({
          ok: true,
          runtime: 'claude-sdk',
          providerId: 'claude-cli',
          model: 'claude-sonnet-4-6',
          hostDeny: [],
        }),
        start: async () => ({ started: true }),
        send: async () => ({ sent: true }),
        retireForRevision: async () => undefined,
        interruptTurn: async () => true,
        end: async () => undefined,
        contextUsage: () => null,
        summarize: async () => ({ ok: true, text: 'summary' }),
        subscribe: () => () => undefined,
      };
      const conversationService = new BotConversationService({
        botRepository: repository,
        runRepository,
        workspaceAuthorization: { authorize: async (p) => p },
        sessionHost,
        logger,
      });
      const application = new BotApplicationService({
        repository,
        retentionParticipants: [],
        sourceReader: { read: async () => ({ items: [], diagnostics: [] }) },
        workspaceAuthorization: { authorize: async (path) => path },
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
        executionAvailable: true,
        logger,
      });
      const start = Date.now();
      const created = await application.create({
        definition: {
          name: 'CLI bot',
          instructions: 'Help',
          scope: { kind: 'user' },
        },
      });
      const editable = BotEditableSchema.parse({
        name: 'Edited in CLI',
        description: '',
        instructions: 'Help',
        scope: { kind: 'user' },
        runtime: { kind: 'default' },
        memoryScope: { kind: 'private' },
        skills: [],
        toolRequirements: { allow: [], deny: [] },
        triggers: [],
        approvalRules: { mode: 'ask' },
      });
      const updated = await application.update({
        schemaVersion: 2,
        id: created.record.id,
        expectedRevision: 1,
        definition: editable,
      });
      expect(updated.record.updatedAt).toBeGreaterThanOrEqual(start);
      const started = await conversationService.start({
        botId: created.record.id,
        workspaceRoot: root,
      });
      expect(started.conversation.botId).toBe(created.record.id);
      const enqueued = await conversationService.message(
        {
          botId: created.record.id,
          workspaceRoot: root,
          prompt: 'Check compatibility',
          clientMessageId: '11111111-1111-4111-8111-111111111111',
          mode: 'queue',
        },
        'cli',
      );
      expect(enqueued.run.source).toBe('cli');
      conversationService.dispose();

      electronDb = open(file);
      const electronRepository = new SqliteBotRepository(
        { db: electronDb },
        logger,
      );
      const electronRunRepository = new SqliteBotRunRepository(
        { db: electronDb },
        logger,
      );
      expect(
        electronRepository.get(created.record.id, { kind: 'user' })?.definition,
      ).toEqual(updated.record);
      expect(
        electronRepository.revisions(created.record.id, { kind: 'user' }),
      ).toHaveLength(2);
      const snapshot = electronRunRepository.findConversation(
        created.record.id,
        root,
      );
      expect(snapshot?.conversation.id).toBe(started.conversation.id);
      const runs = electronRunRepository.listRuns({
        conversationId: started.conversation.id,
        limit: 10,
      });
      expect(runs.runs.map((r) => r.id)).toEqual([enqueued.run.id]);
      expect(runs.runs[0]?.source).toBe('cli');
      expect(commands.getRegisteredCommands()).toEqual(before);
      // Default Date.now is also used for repository-owned staged avatar expiry.
      const staged = repository.stageAvatar(
        'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        { kind: 'user' },
        'image/png',
        new Uint8Array([1]),
      );
      const day = 24 * 60 * 60 * 1000;
      expect(staged.expiresAt).toBeGreaterThanOrEqual(start + day);
      expect(staged.expiresAt).toBeLessThanOrEqual(Date.now() + day);
    } finally {
      electronDb?.close();
      cliDb.close();
      if (child.isRegistered(PLATFORM_TOKENS.OUTPUT_CHANNEL)) {
        child.resolve<IOutputChannel>(PLATFORM_TOKENS.OUTPUT_CHANNEL).dispose();
      }
      await Promise.all(streams.map((stream) => finished(stream)));
      streamSpy.mockRestore();
      await child.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
