/**
 * The memory side of the knowledge exchange methods, on real migrated
 * databases. Only the dialogs and the preparation are fakes.
 */
import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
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

  describe('knowledge:listImportedMemories', () => {
    const list = (params: unknown = { workspaceRoot: ROOT }) =>
      call('knowledge:listImportedMemories', params) as Promise<{
        items: { id: string; content: string }[];
        total: number;
      }>;

    const hold = (content: string, passage: string) =>
      memories.insertMemoryWithChunks(
        {
          tier: 'recall',
          kind: 'fact',
          content,
          workspaceRoot: ROOT,
          quarantine: { reason: MEMORY_IMPORT_QUARANTINE_REASON },
        },
        [{ ord: 0, text: passage, tokenCount: 1 }],
      );

    it('keeps the answer within a size budget and reports the real total', async () => {
      const big = 'x'.repeat(100 * 1024);
      for (let n = 0; n < 40; n += 1) await hold(`${n}${big}`, `${n}${big}`);

      const result = await list();

      expect(result.total).toBe(40);
      expect(result.items.length).toBeGreaterThan(0);
      expect(result.items.length).toBeLessThan(result.total);
      expect(JSON.stringify(result).length).toBeLessThan(2.5 * 1024 * 1024);
    });

    it('always returns the first memory, even when it is over the budget', async () => {
      const huge = 'y'.repeat(3 * 1024 * 1024);
      await hold(huge, 'short');
      await hold(`z${huge}`, 'short');

      const result = await list();

      expect(result.total).toBe(2);
      expect(result.items).toHaveLength(1);
    });

    it('returns every memory when they fit in the budget', async () => {
      await hold('one', 'one');
      await hold('two', 'two');
      const result = await list();
      expect(result.items).toHaveLength(2);
      expect(result.total).toBe(2);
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

    // A named pipe is a path that is not a regular file: it reports size 0 and
    // a read of it does not end.
    (process.platform === 'win32' ? it.skip : it)(
      'refuses a path that is not a regular file and stays ready',
      async () => {
        const pipe = path.join(dir, 'pipe.ptahkb.json');
        execFileSync('mkfifo', [pipe]);
        openFiles.mockResolvedValue([pipe]);

        await expect(importInto(ROOT)).rejects.toMatchObject({
          errorCode: 'INVALID_PARAMS',
          message: 'The file could not be read',
        });

        // A second import is not refused as "already running".
        chooseFile({ scope: 'workspace', items: [item()] });
        expect(await importInto(ROOT)).toMatchObject({ imported: true });
      },
      2_000,
    );

    it('refuses a file above the size limit before it reads the file', async () => {
      const big = path.join(dir, 'big.ptahkb.json');
      fs.writeFileSync(big, '');
      fs.truncateSync(big, 64 * 1024 * 1024 + 1);
      openFiles.mockResolvedValue([big]);
      const read = jest.spyOn(fs.promises, 'readFile');
      try {
        await expect(importInto(ROOT)).rejects.toMatchObject({
          errorCode: 'INVALID_PARAMS',
          message:
            'This file is larger than the limit for a knowledge base file',
        });
        expect(read).not.toHaveBeenCalled();
      } finally {
        read.mockRestore();
      }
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
