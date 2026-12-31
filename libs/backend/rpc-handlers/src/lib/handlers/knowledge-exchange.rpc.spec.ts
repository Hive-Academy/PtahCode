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
  buildKnowledgeExport,
  type FsKnowledgeSourceReader,
  type KnowledgePipeline,
  type ScopeDecisionsAdapter,
} from '@ptah-extension/knowledge-ingestion';
import {
  MEMORY_IMPORT_QUARANTINE_REASON,
  MemoryStore,
  type MemoryExportItem,
  type MemoryExportSection,
} from '@ptah-extension/memory-curator';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type IEmbedder,
  type SqliteDatabase,
  type VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import type {
  ISaveDialogProvider,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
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

  function register(
    memoryStore?: MemoryStore,
    saveDialog: ISaveDialogProvider | null = null,
  ): typeof methods {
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
      saveDialog,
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

  describe('knowledge:exportBase', () => {
    function seedExportableBase(): string {
      const baseId = store.createBase({ name: 'Handbook' }).id;
      const sourceId = store.addSource({
        baseId,
        kind: 'markdown-folder',
        title: 'Docs',
        rootPath: '/projects/docs',
        capturedDate: '2026-01-01',
      }).id;
      store.upsertDocument({
        sourceId,
        relativePath: 'paging.md',
        title: 'Paging',
        contentHash: 'hash-paging',
        extractedText: '# Paging\n\nEvery page of the list starts at one.',
        language: 'en',
        origin: 'user-authored',
        qualityStatus: 'pass',
      });
      store.setSourceState(sourceId, 'ready');
      return baseId;
    }

    it('asks the dialog for a private file when the host has saveFile', async () => {
      const saveFile = jest.fn().mockResolvedValue({ status: 'cancelled' });
      const showSaveAndWrite = jest.fn();
      const host = register(memories, { showSaveAndWrite, saveFile });

      await call(
        'knowledge:exportBase',
        { baseId: seedExportableBase() },
        host,
      );

      expect(saveFile).toHaveBeenCalledTimes(1);
      expect(saveFile).toHaveBeenCalledWith(
        expect.objectContaining({ private: true }),
      );
      expect(showSaveAndWrite).not.toHaveBeenCalled();
    });

    it('asks a host without saveFile for a private file as well', async () => {
      const showSaveAndWrite = jest.fn().mockResolvedValue(null);
      const host = register(memories, { showSaveAndWrite });

      await call(
        'knowledge:exportBase',
        { baseId: seedExportableBase() },
        host,
      );

      expect(showSaveAndWrite).toHaveBeenCalledWith(
        expect.objectContaining({ private: true }),
      );
    });
  });

  describe('knowledge:importBase', () => {
    function item(overrides: Partial<MemoryExportItem> = {}): MemoryExportItem {
      return {
        ref: 'm1',
        tier: 'recall',
        kind: 'fact',
        type: 'discovery',
        subject: null,
        content: 'Pages start at one.',
        chunks: [],
        salience: 0.4,
        decayRate: 0.01,
        request: null,
        investigated: null,
        learned: null,
        completed: null,
        nextSteps: null,
        concepts: [],
        files: [],
        ...overrides,
      };
    }

    /** Lets the dialog return a file with one base and this section. */
    function chooseFile(memoriesSection: MemoryExportSection): void {
      const baseId = store.createBase({ name: 'Handbook' }).id;
      const sourceId = store.addSource({
        baseId,
        kind: 'markdown-folder',
        title: 'Docs',
        rootPath: '/projects/docs',
        capturedDate: '2026-01-01',
      }).id;
      store.upsertDocument({
        sourceId,
        relativePath: 'paging.md',
        title: 'Paging',
        contentHash: 'hash-paging',
        extractedText: '# Paging\n\nEvery page of the list starts at one.',
        language: 'en',
        origin: 'user-authored',
        qualityStatus: 'pass',
      });
      store.setSourceState(sourceId, 'ready');
      const { json } = buildKnowledgeExport(store, baseId, { memoriesSection });
      const file = path.join(dir, 'shared.ptahkb.json');
      fs.writeFileSync(file, json);
      openFiles.mockResolvedValue([file]);
    }

    const importInto = (workspaceRoot: string | null) =>
      call('knowledge:importBase', { workspaceRoot });

    it('creates no base when redaction makes a memory too large', async () => {
      // 60,000 bytes in the file and 70,000 with every path replaced.
      const growing = '/tmp/ '.repeat(10_000);
      chooseFile({ scope: 'workspace', items: [item({ content: growing })] });

      for (let attempt = 0; attempt < 2; attempt += 1) {
        await expect(importInto(ROOT)).rejects.toMatchObject({
          errorCode: 'INVALID_PARAMS',
          message: 'The memories are larger than the limit of the export file.',
        });
      }
      expect(store.listBases()).toHaveLength(1);
      expect(memories.all()).toEqual([]);
    });

    it('creates no base for workspace memories when no folder is open', async () => {
      chooseFile({ scope: 'workspace', items: [item()] });
      await expect(importInto(null)).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
        message: 'Open a folder to import the memories in this file',
      });
      expect(store.listBases()).toHaveLength(1);
      expect(memories.all()).toEqual([]);
    });

    it.each([
      ['no memories', { scope: 'workspace', items: [] }, 0],
      ['unscoped memories', { scope: 'unscoped', items: [item()] }, 1],
    ] as const)(
      'imports a file with %s when no folder is open',
      async (_what, section, count) => {
        chooseFile({ scope: section.scope, items: [...section.items] });
        expect(await importInto(null)).toMatchObject({
          imported: true,
          memoriesImported: count,
        });
      },
    );
  });
});
