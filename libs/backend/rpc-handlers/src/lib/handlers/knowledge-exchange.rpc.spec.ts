/**
 * The memory side of the knowledge exchange methods, on real migrated
 * databases. Only the dialogs and the preparation are fakes.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { IKnowledgeSearch } from '@ptah-extension/knowledge-contracts';
import {
  KnowledgeStore,
  type FsKnowledgeSourceReader,
  type KnowledgePipeline,
  type ScopeDecisionsAdapter,
} from '@ptah-extension/knowledge-ingestion';
import {
  MEMORY_IMPORT_QUARANTINE_REASON,
  MemoryStore,
} from '@ptah-extension/memory-curator';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type IEmbedder,
  type SqliteDatabase,
  type VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import { KnowledgeRpcHandlers } from './knowledge-rpc.handlers';

const Database = require('better-sqlite3') as new (
  file: string,
) => SqliteDatabase;

const ROOT = '/projects/shop';
const OTHER_ROOT = '/projects/received';
const CLOSED_ROOT = '/projects/closed';

describe('knowledge exchange memories', () => {
  let dir: string;
  let db: SqliteDatabase;
  let store: KnowledgeStore;
  let memories: MemoryStore;
  let openFiles: jest.Mock;
  let logger: Logger;
  let methods: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-exchange-'));
    logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as unknown as Logger;
    db = new Database(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    await new SqliteMigrationRunner(db, logger, undefined, dir).applyAll(
      MIGRATIONS,
      { vecExtensionLoaded: false },
    );
    store = new KnowledgeStore({ db });
    memories = new MemoryStore(
      logger,
      { db, vecExtensionLoaded: false, handleFatalWriteError: () => false },
      { dim: 384, modelId: '', embed: async () => [] } as unknown as IEmbedder,
      {
        available: false,
        getStatus: () => ({ available: false }),
      } as unknown as VecStatusService,
    );
    openFiles = jest.fn();
    methods = register(memories);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function register(memoryStore?: MemoryStore): typeof methods {
    const registered: typeof methods = new Map();
    new KnowledgeRpcHandlers(
      logger,
      {
        registerMethod: (
          name: string,
          handler: (params: unknown) => Promise<unknown>,
        ) => registered.set(name, handler),
      } as unknown as RpcHandler,
      store,
      {
        prepare: async (sourceId: string) => {
          store.setSourceState(sourceId, 'review');
          return { cancelled: false };
        },
      } as unknown as KnowledgePipeline,
      { search: jest.fn() } satisfies IKnowledgeSearch,
      {
        report: () => ({ oversized: [], skippedSymlinks: [] }),
      } as unknown as FsKnowledgeSourceReader,
      { resolve: jest.fn() } as unknown as ScopeDecisionsAdapter,
      { db },
      {
        getWorkspaceFolders: () => [ROOT, OTHER_ROOT],
      } as unknown as IWorkspaceProvider,
      null,
      null,
      { openFiles },
      memoryStore,
    ).register();
    return registered;
  }

  async function call(
    name: string,
    params: unknown,
    on = methods,
  ): Promise<unknown> {
    const method = on.get(name);
    if (!method) throw new Error(`No handler registered for ${name}`);
    return method(params);
  }

  describe('knowledge:discardImportedMemories', () => {
    const discard = (params: unknown, on = methods) =>
      call('knowledge:discardImportedMemories', params, on);

    const hold = (content: string, workspaceRoot: string | null) =>
      memories.insertMemoryWithChunks(
        {
          tier: 'recall',
          kind: 'fact',
          content,
          workspaceRoot,
          quarantine: { reason: MEMORY_IMPORT_QUARANTINE_REASON },
        },
        [{ ord: 0, text: content, tokenCount: 1 }],
      );

    const contents = () =>
      memories
        .all()
        .map((memory) => memory.content)
        .sort();

    it('discards in the open folder only and returns the real count', async () => {
      const ids = [
        await hold('held', ROOT),
        await hold('accepted', ROOT),
        await hold('elsewhere', OTHER_ROOT),
        await hold('unscoped', null),
      ];
      memories.restoreQuarantined({ ids: [ids[1]] }, ROOT);

      // The request names the folder in another spelling.
      expect(await discard({ ids, workspaceRoot: `${ROOT}/` })).toEqual({
        discarded: 1,
      });
      expect(contents()).toEqual(['accepted', 'elsewhere', 'unscoped']);
    });

    it.each([[{}], [{ workspaceRoot: null }]])(
      'discards the unscoped memories for %j',
      async (scope) => {
        const ids = [await hold('held', ROOT), await hold('unscoped', null)];
        expect(await discard({ ids, ...scope })).toEqual({ discarded: 1 });
        expect(contents()).toEqual(['held']);
      },
    );

    it('refuses a folder that is not open', async () => {
      const id = await hold('closed', CLOSED_ROOT);
      await expect(
        discard({ ids: [id], workspaceRoot: CLOSED_ROOT }),
      ).rejects.toMatchObject({ errorCode: 'UNAUTHORIZED_WORKSPACE' });
      expect(contents()).toEqual(['closed']);
    });

    it('refuses an empty list and one of more than 500 ids', async () => {
      const ids = Array.from({ length: 501 }, (_, n) => `id-${n}`);
      for (const refused of [[], ids]) {
        await expect(discard({ ids: refused })).rejects.toMatchObject({
          errorCode: 'INVALID_PARAMS',
        });
      }
      expect(await discard({ ids: ids.slice(1) })).toEqual({ discarded: 0 });
    });

    it('discards nothing on a host without memories', async () => {
      expect(await discard({ ids: ['id'] }, register())).toEqual({
        discarded: 0,
      });
    });
  });
});
