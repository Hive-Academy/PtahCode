/**
 * Unit tests for `KnowledgeRpcHandlers` (`knowledge:*`).
 *
 * The store is real, on a temporary migrated database, because most methods
 * are thin projections of it. Retrieval and preparation are faked: they have
 * their own specs in `knowledge-ingestion`.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  KNOWLEDGE_CHAT_MODEL_DISCLOSURE,
  type IKnowledgeSearch,
} from '@ptah-extension/knowledge-contracts';
import {
  KnowledgeEmbedderUnavailableError,
  KnowledgeStore,
  type FsKnowledgeSourceReader,
  type KnowledgePipeline,
  type ScopeDecisionsAdapter,
} from '@ptah-extension/knowledge-ingestion';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  ALLOWED_METHOD_PREFIXES,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import { KnowledgeRpcHandlers, toWireCitation } from './knowledge-rpc.handlers';

const Database = require('better-sqlite3') as new (
  file: string,
) => SqliteDatabase;

const PRIVATE_PATH = '/srv/private/handbook';

describe('KnowledgeRpcHandlers', () => {
  let dir: string;
  let db: SqliteDatabase;
  let store: KnowledgeStore;
  let methods: Map<string, (params: unknown) => Promise<unknown>>;
  let search: jest.Mock;
  let prepare: jest.Mock;
  let logger: Record<'info' | 'warn' | 'error' | 'debug', jest.Mock>;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-rpc-'));
    db = new Database(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    };
    await new SqliteMigrationRunner(
      db,
      logger as never,
      undefined,
      dir,
    ).applyAll(MIGRATIONS, { vecExtensionLoaded: false });
    store = new KnowledgeStore({ db });
    methods = new Map();
    search = jest.fn();
    prepare = jest.fn();
    new KnowledgeRpcHandlers(
      logger as unknown as Logger,
      {
        registerMethod: (
          name: string,
          handler: (params: unknown) => Promise<unknown>,
        ) => methods.set(name, handler),
      } as unknown as RpcHandler,
      store,
      { prepare } as unknown as KnowledgePipeline,
      { search } satisfies IKnowledgeSearch,
      {
        report: () => ({ oversized: [], skippedSymlinks: [] }),
      } as unknown as FsKnowledgeSourceReader,
      { resolve: jest.fn() } as unknown as ScopeDecisionsAdapter,
      { db },
    ).register();
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function call(name: string, params?: unknown): Promise<unknown> {
    const method = methods.get(name);
    if (!method) throw new Error(`No handler registered for ${name}`);
    return method(params);
  }

  function seedBase(name = 'Handbook'): string {
    return store.createBase({ name }).id;
  }

  function addSource(baseId: string, title = 'Docs') {
    return call('knowledge:addSource', {
      baseId,
      kind: 'markdown-folder',
      title,
      rootPath: PRIVATE_PATH,
      capturedDate: '2026-01-01',
    });
  }

  it('registers exactly its declared methods under an allowed prefix', () => {
    expect([...methods.keys()].sort()).toEqual(
      [...KnowledgeRpcHandlers.METHODS].sort(),
    );
    expect(ALLOWED_METHOD_PREFIXES).toContain('knowledge:');
  });

  it.each([...KnowledgeRpcHandlers.METHODS])(
    '%s rejects unknown parameters',
    async (name) => {
      await expect(call(name, { unexpected: true })).rejects.toMatchObject({
        name: 'RpcUserError',
        errorCode: 'INVALID_PARAMS',
      });
    },
  );

  it('creates a base, adds a source and lists both', async () => {
    const created = await call('knowledge:createBase', { name: 'Handbook' });
    expect(created).toMatchObject({ base: { name: 'Handbook' } });
    const [{ id: baseId }] = store.listBases();
    await addSource(baseId);
    expect(await call('knowledge:listSources', { baseId })).toMatchObject({
      sources: [{ baseId, title: 'Docs', kind: 'markdown-folder' }],
    });
    expect(await call('knowledge:listBases')).toMatchObject({
      bases: [{ id: baseId, sourceCount: 1, chunkCount: 0 }],
    });
  });

  it('never sends an absolute path to the renderer', async () => {
    const baseId = seedBase(`Handbook (${PRIVATE_PATH})`);
    const added = await addSource(baseId, `Docs from ${PRIVATE_PATH}`);
    const bases = await call('knowledge:listBases');
    expect(JSON.stringify([added, bases])).not.toContain(PRIVATE_PATH);
    expect(added).toMatchObject({
      source: { title: 'Docs from [path]', rootPath: 'Docs from [path]' },
    });
  });

  it('rejects a source for a base that does not exist', async () => {
    await expect(addSource('missing')).rejects.toMatchObject({
      errorCode: 'INVALID_PARAMS',
    });
  });

  it('enables a base only with the disclosure acknowledged', async () => {
    const enable = {
      baseId: seedBase(),
      workspaceRoot: 'project',
      enabled: true,
    };
    await expect(call('knowledge:setBinding', enable)).rejects.toThrow(
      KNOWLEDGE_CHAT_MODEL_DISCLOSURE,
    );
    await call('knowledge:setBinding', {
      ...enable,
      disclosureAcknowledged: true,
    });
    expect(
      await call('knowledge:getBinding', { workspaceRoot: 'project' }),
    ).toMatchObject({ baseId: enable.baseId, enabled: true });
  });

  it('answers no-enabled-base without searching', async () => {
    expect(
      await call('knowledge:search', {
        query: 'paging',
        workspaceRoot: 'project',
      }),
    ).toMatchObject({ outcome: 'no-enabled-base', cards: [] });
    expect(search).not.toHaveBeenCalled();
  });

  it('searches the enabled base and redacts the cards', async () => {
    const baseId = seedBase();
    store.setBinding({
      baseId,
      scopeKey: 'project',
      enabled: true,
      disclosureAcknowledged: true,
    });
    search.mockResolvedValue({
      outcome: 'ok',
      branch: 'open',
      confidence: 'reranked',
      decisionProvenance: 'fallback',
      cards: [
        {
          conceptId: 'c',
          slug: 'paging',
          concept: 'Paging',
          summary: `See ${PRIVATE_PATH}/paging.md for more`,
          coverage: 'document-only',
          binding: 'neutral',
          passages: [],
          documentCitations: [],
          codeCitations: [],
        },
      ],
    });
    const result = await call('knowledge:search', {
      query: 'paging',
      workspaceRoot: 'project',
    });
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ baseId, query: 'paging' }),
    );
    expect(result).toMatchObject({
      outcome: 'ok',
      cards: [{ concept: 'Paging', summary: 'See [path] for more' }],
    });
  });

  describe('credentials in citation metadata', () => {
    // Joined at runtime so a secret scanner does not flag this file.
    const token = ['sk', 'ant', 'api03', 'FAKE0000000000000000'].join('-');
    const citation = {
      kind: 'document',
      chunkId: 'c',
      documentId: 'd',
      sourceId: 's',
      relativePath: 'Guides/v2/getting-started-with-the-widget-feed.md',
      title: 'Getting started',
      url: 'https://docs.example.com/Guides/v2/getting-started-with-the-widget-feed',
      anchor: 'intro',
      origin: 'user-authored',
      extractedAt: 1,
    } as unknown as Parameters<typeof toWireCitation>[0];

    it('redacts the path and drops the query and fragment of the URL', () => {
      const wire = toWireCitation({
        ...citation,
        relativePath: `exports/${token}/notes.md`,
        url: `https://docs.example.com/${token}/page?sig=opaque-value#${token}`,
      } as typeof citation);
      expect(wire.relativePath).toBe('exports/[REDACTED]/notes.md');
      expect(wire.url).toBe('https://docs.example.com/[REDACTED]/page');
    });

    it('leaves an ordinary path and URL unchanged', () => {
      expect(toWireCitation(citation)).toMatchObject({
        relativePath: 'Guides/v2/getting-started-with-the-widget-feed.md',
        title: 'Getting started',
        url: 'https://docs.example.com/Guides/v2/getting-started-with-the-widget-feed',
      });
    });

    it('redacts the path in the review and the URL of a source', async () => {
      const baseId = seedBase();
      const sourceId = store.addSource({
        baseId,
        kind: 'markdown-folder',
        title: 'Docs',
        rootPath: PRIVATE_PATH,
        sourceUrl: 'https://docs.example.com/handbook?sig=opaque-value',
        capturedDate: '2026-01-01',
      }).id;
      store.upsertDocument({
        sourceId,
        relativePath: `${token}.md`,
        title: 'Notes',
        contentHash: 'h',
        extractedText: 'text',
        language: 'en',
        origin: 'unknown',
        qualityStatus: 'pass',
      });
      const review = await call('knowledge:getReview', { sourceId });
      expect(JSON.stringify(review)).not.toContain(token);
      const sources = await call('knowledge:listSources', { baseId });
      expect(JSON.stringify(sources)).toContain(
        '"sourceUrl":"https://docs.example.com/handbook"',
      );
    });
  });

  it('hides an internal failure from the caller and the log', async () => {
    const baseId = seedBase();
    search.mockRejectedValue(new Error(`cannot open ${PRIVATE_PATH}`));
    await expect(
      call('knowledge:search', { query: 'paging', baseId }),
    ).rejects.toMatchObject({
      message: 'Knowledge request failed',
      errorCode: 'PERSISTENCE_UNAVAILABLE',
    });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(PRIVATE_PATH);
  });

  it('names an unavailable local embedder instead of a generic failure', async () => {
    const baseId = seedBase();
    search.mockRejectedValue(
      new KnowledgeEmbedderUnavailableError(
        'The local knowledge embedder failed',
      ),
    );
    await expect(
      call('knowledge:search', { query: 'paging', baseId }),
    ).rejects.toMatchObject({
      message: expect.stringContaining(
        'local embedding model is not available',
      ),
      errorCode: 'PERSISTENCE_UNAVAILABLE',
    });
    expect(JSON.stringify(logger.error.mock.calls)).toContain(
      'KnowledgeEmbedderUnavailableError',
    );
  });

  it('refuses a second preparation of a source that is still running', async () => {
    const sourceId = store.addSource({
      baseId: seedBase(),
      kind: 'markdown-folder',
      title: 'Docs',
      rootPath: PRIVATE_PATH,
      capturedDate: '2026-01-01',
    }).id;
    let finish: (outcome: { cancelled: boolean }) => void = () => undefined;
    prepare.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await call('knowledge:prepareSource', { sourceId });
    await expect(
      call('knowledge:prepareSource', { sourceId }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    finish({ cancelled: false });
  });
});
