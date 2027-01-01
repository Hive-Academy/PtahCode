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
import { setImmediate as nextTurn } from 'node:timers/promises';
import { inspect } from 'node:util';
import {
  KNOWLEDGE_CHAT_MODEL_DISCLOSURE,
  type IKnowledgeSearch,
} from '@ptah-extension/knowledge-contracts';
import {
  IMPORTED_SOURCE_ROOT_PREFIX,
  KnowledgeEmbedderUnavailableError,
  KnowledgePipeline,
  KnowledgeStore,
  MAX_EXCHANGE_FILE_BYTES,
  buildKnowledgeExport,
  isImportedSourceRoot,
  parseKnowledgeExport,
  type FsKnowledgeSourceReader,
  type ScopeDecisionsAdapter,
} from '@ptah-extension/knowledge-ingestion';
import {
  MEMORY_IMPORT_QUARANTINE_REASON,
  MemoryExportSectionSchema,
  MemoryStore,
  type MemoryExportItem,
} from '@ptah-extension/memory-curator';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type IEmbedder,
  type SqliteDatabase,
  type VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import type {
  IFileDialog,
  ISaveDialogProvider,
  SaveFileResult,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type {
  KnowledgeExportBaseResult,
  KnowledgeImportBaseParams,
  KnowledgeImportBaseResult,
  KnowledgeListImportedMemoriesParams,
  KnowledgeListImportedMemoriesResult,
  KnowledgeListSourcesResult,
} from '@ptah-extension/shared';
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

const OPEN_FOLDERS = [
  '/home/dev/projects/received',
  '/home/dev/projects/shop',
  '/home/dev/projects/empty',
];

type Methods = Map<string, (params: unknown) => Promise<unknown>>;

interface HandlerOptions {
  readonly db: SqliteDatabase;
  readonly store: KnowledgeStore;
  readonly prepare: jest.Mock;
  /** `null` stands for a host without the dialog. */
  readonly saveDialog?: ISaveDialogProvider | null;
  readonly fileDialog?: IFileDialog | null;
  /** Absent stands for a host without memories. */
  readonly memoryStore?: MemoryStore;
}

describe('KnowledgeRpcHandlers', () => {
  let dir: string;
  let db: SqliteDatabase;
  let store: KnowledgeStore;
  let methods: Methods;
  let search: jest.Mock;
  let prepare: jest.Mock;
  let recordResolve: jest.Mock;
  let showSaveAndWrite: jest.MockedFunction<
    ISaveDialogProvider['showSaveAndWrite']
  >;
  let openFiles: jest.MockedFunction<IFileDialog['openFiles']>;
  let logger: Record<'info' | 'warn' | 'error' | 'debug', jest.Mock>;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-rpc-'));
    logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    };
    ({ db, store } = await createStore('test.db'));
    search = jest.fn();
    prepare = jest.fn();
    recordResolve = jest.fn().mockResolvedValue({
      context: {
        branch: 'open',
        tenancyModel: null,
        choice: null,
        classes: {},
        conditions: [],
        resolvedByFallback: true,
        provenance: 'fallback',
      },
    });
    showSaveAndWrite = jest.fn();
    openFiles = jest.fn();
    methods = registerHandler({ db, store, prepare });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function createStore(
    fileName: string,
  ): Promise<{ db: SqliteDatabase; store: KnowledgeStore }> {
    const database = new Database(path.join(dir, fileName));
    database.pragma('foreign_keys = ON');
    await new SqliteMigrationRunner(
      database,
      logger as never,
      undefined,
      dir,
    ).applyAll(MIGRATIONS, { vecExtensionLoaded: false });
    return { db: database, store: new KnowledgeStore({ db: database }) };
  }

  function registerHandler(options: HandlerOptions): Methods {
    const registered: Methods = new Map();
    const { saveDialog = { showSaveAndWrite }, fileDialog = { openFiles } } =
      options;
    new KnowledgeRpcHandlers(
      logger as unknown as Logger,
      {
        registerMethod: (
          name: string,
          handler: (params: unknown) => Promise<unknown>,
        ) => registered.set(name, handler),
      } as unknown as RpcHandler,
      options.store,
      { prepare: options.prepare } as unknown as KnowledgePipeline,
      { search } satisfies IKnowledgeSearch,
      {
        report: () => ({ oversized: [], skippedSymlinks: [] }),
      } as unknown as FsKnowledgeSourceReader,
      { resolve: recordResolve } as unknown as ScopeDecisionsAdapter,
      { db: options.db },
      {
        getWorkspaceFolders: () => OPEN_FOLDERS,
      } as unknown as IWorkspaceProvider,
      null,
      saveDialog,
      fileDialog,
      options.memoryStore,
    ).register();
    return registered;
  }

  async function call(
    name: string,
    params?: unknown,
    on: Methods = methods,
  ): Promise<unknown> {
    const method = on.get(name);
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

  describe('decision gate on the search', () => {
    const scope = 'project';

    function bindBase(decisionBranch?: 'product-accepted' | 'class-accepted') {
      const baseId = seedBase();
      store.setBinding({
        baseId,
        scopeKey: scope,
        enabled: true,
        disclosureAcknowledged: true,
        ...(decisionBranch ? { decisionBranch } : {}),
      });
      search.mockResolvedValue({
        outcome: 'ok',
        branch: 'open',
        confidence: 'reranked',
        decisionProvenance: 'fallback',
        cards: [],
      });
      return baseId;
    }

    function decisionOfLastSearch() {
      return search.mock.calls.at(-1)?.[0].decision;
    }

    it('applies the stored state of an area to a free-text question', async () => {
      bindBase();
      store.setDecisionState(scope, 'tenancy-model', {
        branch: 'class-accepted',
        className: 'row-level',
      });

      await call('knowledge:search', {
        query: 'how do we isolate each tenant in the schema',
        workspaceRoot: scope,
      });

      expect(decisionOfLastSearch()).toMatchObject({
        branch: 'class-accepted',
        provenance: 'user-setting',
        classes: { 'tenancy-model': 'row-level' },
      });
    });

    it('applies the project-wide branch when the area has no state', async () => {
      bindBase('product-accepted');

      await call('knowledge:search', {
        query: 'which invoice layout do we send',
        workspaceRoot: scope,
      });

      expect(decisionOfLastSearch()).toMatchObject({
        branch: 'product-accepted',
        provenance: 'user-setting',
      });
    });

    it('still applies the stored state when the query is the area name', async () => {
      bindBase();
      store.setDecisionState(scope, 'billing-model', {
        branch: 'product-accepted',
        choice: 'metered',
      });

      await call('knowledge:search', {
        query: 'billing-model',
        workspaceRoot: scope,
      });

      expect(decisionOfLastSearch()).toMatchObject({
        branch: 'product-accepted',
        choice: 'metered',
      });
    });

    it('never reads a release from the text: no single area means open', async () => {
      bindBase('product-accepted');
      store.setDecisionState(scope, 'tenancy-model', {
        branch: 'class-accepted',
        className: 'row-level',
      });

      // No area word at all.
      await call('knowledge:search', {
        query: 'paging a feed',
        workspaceRoot: scope,
      });
      expect(decisionOfLastSearch()).toMatchObject({
        branch: 'open',
        resolvedByFallback: true,
      });

      // Two areas in one question: no single decision to look up.
      await call('knowledge:search', {
        query: 'tenant billing and login',
        workspaceRoot: scope,
      });
      expect(decisionOfLastSearch()).toMatchObject({ branch: 'open' });
      expect(recordResolve).not.toHaveBeenCalled();
    });

    it('answers open when there is no workspace root', async () => {
      const baseId = bindBase('product-accepted');

      await call('knowledge:search', {
        baseId,
        query: 'tenant isolation',
      });

      expect(decisionOfLastSearch()).toMatchObject({ branch: 'open' });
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

    describe('invisible characters in a review document', () => {
      // U+E0041 is a tag-block character: it renders as nothing.
      const TAG = String.fromCodePoint(0xe0041);

      async function reviewOf(extractedText: string) {
        const baseId = seedBase();
        const sourceId = store.addSource({
          baseId,
          kind: 'markdown-folder',
          title: 'Docs',
          rootPath: '/projects/docs',
          capturedDate: '2026-01-01',
        }).id;
        store.upsertDocument({
          sourceId,
          relativePath: 'notes.md',
          title: 'Notes',
          contentHash: 'h',
          extractedText,
          language: 'en',
          origin: 'unknown',
          qualityStatus: 'pass',
        });
        const review = (await call('knowledge:getReview', {
          sourceId,
        })) as {
          documents: { preview: string; hiddenCharacterCount: number }[];
        };
        return review.documents[0];
      }

      it('counts hidden characters in the whole text, not the preview', async () => {
        const doc = await reviewOf(`${'a'.repeat(450)}${TAG}${TAG}b`);
        expect(doc.hiddenCharacterCount).toBe(2);
        expect(doc.preview).toBe('a'.repeat(400));
      });

      it('shows a hidden character of the preview as a visible code', async () => {
        const doc = await reviewOf(`ab${TAG}cd`);
        expect(doc.hiddenCharacterCount).toBe(1);
        expect(doc.preview).toBe('ab⟦U+E0041⟧cd');
      });

      it('does not cut a character in two at the end of the preview', async () => {
        // The emoji is a surrogate pair that starts at position 399.
        const doc = await reviewOf(`${'a'.repeat(399)}\u{1F680}tail`);
        expect(doc.preview).toBe('a'.repeat(399));
        expect(doc.hiddenCharacterCount).toBe(0);
      });

      it('reports none for plain text', async () => {
        const doc = await reviewOf('Every page starts at one.\n\tIndented.');
        expect(doc.hiddenCharacterCount).toBe(0);
      });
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

  describe('commit after a stopped extraction', () => {
    function seedSource(): string {
      return store.addSource({
        baseId: seedBase(),
        kind: 'markdown-folder',
        title: 'Docs',
        rootPath: PRIVATE_PATH,
        capturedDate: '2026-01-01',
      }).id;
    }

    it('refuses to store, and does not extract or embed the unseen files', async () => {
      const sourceId = seedSource();
      prepare.mockResolvedValue({ cancelled: true });
      await call('knowledge:prepareSource', { sourceId });
      await new Promise((resolve) => setImmediate(resolve));
      expect(store.getSource(sourceId)?.syncState).toBe('review');
      expect(prepare).toHaveBeenCalledTimes(1);

      await expect(
        call('knowledge:commitSource', { sourceId }),
      ).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
        message: expect.stringContaining('Prepare the source again'),
      });
      expect(prepare).toHaveBeenCalledTimes(1);
    });

    it('stores the reviewed documents when the extraction finished', async () => {
      const sourceId = seedSource();
      store.setStageCursor({
        sourceId,
        stage: 'extract',
        completed: 1,
        total: 1,
        state: 'done',
        cursor: null,
      });
      prepare.mockResolvedValue({
        cancelled: false,
        keptDocumentCount: 1,
        chunkCount: 2,
        excludedDocumentCount: 0,
      });
      await expect(
        call('knowledge:commitSource', { sourceId }),
      ).resolves.toMatchObject({ storedDocumentCount: 1, storedChunkCount: 2 });
      expect(prepare).toHaveBeenCalledWith(
        sourceId,
        expect.objectContaining({ stopAtReview: false }),
      );
    });
  });

  describe('export and import', () => {
    const HOME = os.homedir();
    const PROSE =
      'The feed endpoint returns at most fifty entries for each page, and it does ' +
      'not return a partial page when the cursor is missing from the request.';
    const UNREADABLE = 'The file could not be read';

    let receiver: { db: SqliteDatabase; store: KnowledgeStore };
    let receiverPrepare: jest.Mock;
    let receiverMethods: Methods;
    /** Every message a caller received, for the path check in `afterEach`. */
    let messages: string[];

    beforeEach(async () => {
      messages = [];
      receiver = await createStore('receiver.db');
      receiverPrepare = jest.fn(async (sourceId: string) => {
        receiver.store.setSourceState(sourceId, 'review');
        return { cancelled: false };
      });
      receiverMethods = registerHandler({
        ...receiver,
        prepare: receiverPrepare,
      });
      // The migration runner logs through the same fake.
      for (const log of Object.values(logger)) log.mockClear();
    });

    afterEach(() => {
      jest.restoreAllMocks();
      receiver.db.close();
      const logged = Object.values(logger).flatMap((log) => log.mock.calls);
      const seen = JSON.stringify([messages, logged]);
      expect(seen).not.toContain(dir);
      expect(seen).not.toContain('/srv/private');
    });

    /** The rejection of a call. Fails when the call succeeds. */
    async function failure(run: Promise<unknown>): Promise<unknown> {
      const error = await run.then(
        () => {
          throw new Error('expected the call to be rejected');
        },
        (reason: unknown) => reason,
      );
      messages.push(error instanceof Error ? error.message : String(error));
      return error;
    }

    function invalid(message: unknown = expect.any(String)) {
      return { name: 'RpcUserError', errorCode: 'INVALID_PARAMS', message };
    }

    function importOnReceiver(): Promise<KnowledgeImportBaseResult> {
      return call(
        'knowledge:importBase',
        {},
        receiverMethods,
      ) as Promise<KnowledgeImportBaseResult>;
    }

    /** A stored base: 2 documents and a concept with 2 confirmed links. */
    function seedStoredBase(name = 'Team Handbook'): string {
      const baseId = seedBase(name);
      const sourceId = store.addSource({
        baseId,
        kind: 'markdown-folder',
        title: 'Docs',
        rootPath: PRIVATE_PATH,
        capturedDate: '2026-01-01',
      }).id;
      const [documentId] = ['paging.md', 'cursors.md'].map(
        (relativePath) =>
          store.upsertDocument({
            sourceId,
            relativePath,
            title: relativePath,
            contentHash: `hash-${relativePath}`,
            extractedText:
              `# Notes on ${relativePath}\n\n${PROSE}\n\n` +
              `Kept in ${PRIVATE_PATH}/a.md and ${HOME}/notes.`,
            language: 'en',
            origin: 'user-authored',
            qualityStatus: 'pass',
          }).document.id,
      );
      const [chunkId] = store.insertChunks([
        {
          documentId,
          sourceId,
          baseId,
          ord: 0,
          sectionPath: 'Paging',
          heading: 'Paging',
          anchor: 'paging',
          text: PROSE,
          tokenCount: 30,
        },
      ]);
      const conceptId = store.insertConcept({
        baseId,
        slug: 'paging',
        concept: 'Paging',
      });
      for (const linkId of [
        store.insertLink({
          conceptId,
          sourceId,
          role: 'explains',
          documentId,
          chunkId,
        }),
        store.insertLink({
          conceptId,
          sourceId,
          role: 'implements',
          filePath: 'src/paging.ts',
          lineStart: 3,
          lineEnd: 9,
          commitSha: '0123456789abcdef0123456789abcdef01234567',
        }),
      ]) {
        store.setLinkConfirmation(linkId, 'confirmed');
      }
      store.setSourceState(sourceId, 'ready');
      return baseId;
    }

    /** A stored base with `count` documents in each of its sources. */
    function seedLargeBase(titles: readonly string[], count: number): string {
      const baseId = seedBase('Large Handbook');
      for (const title of titles) {
        const sourceId = store.addSource({
          baseId,
          kind: 'markdown-folder',
          title,
          rootPath: `${PRIVATE_PATH}/${title}`,
          capturedDate: '2026-01-01',
        }).id;
        for (let n = 0; n < count; n += 1) {
          const relativePath = `${title}-${n}.md`;
          store.upsertDocument({
            sourceId,
            relativePath,
            title: relativePath,
            contentHash: `hash-${relativePath}`,
            extractedText: `# Notes on ${relativePath}\n\n${PROSE}`,
            language: 'en',
            origin: 'user-authored',
            qualityStatus: 'pass',
          });
        }
        store.setSourceState(sourceId, 'ready');
      }
      return baseId;
    }

    /** Writes a file into the temporary folder and lets the dialog return it. */
    function chooseFile(content: string | Uint8Array): string {
      const file = path.join(dir, 'shared.ptahkb.json');
      fs.writeFileSync(file, content);
      openFiles.mockResolvedValue([file]);
      return file;
    }

    function chooseExportedFile(): void {
      chooseFile(buildKnowledgeExport(store, seedStoredBase()).json);
    }

    describe('exportBase', () => {
      it('rejects an unknown base', async () => {
        expect(
          await failure(call('knowledge:exportBase', { baseId: 'missing' })),
        ).toMatchObject(invalid('Unknown knowledge base'));
        expect(showSaveAndWrite).not.toHaveBeenCalled();
      });

      it('refuses a base whose sources are not stored', async () => {
        const baseId = seedBase();
        await addSource(baseId);
        expect(
          await failure(call('knowledge:exportBase', { baseId })),
        ).toMatchObject(
          invalid(
            'This knowledge base has no stored source with a kept document, so there is nothing to export.',
          ),
        );
        expect(showSaveAndWrite).not.toHaveBeenCalled();
      });

      it('writes a valid file and returns the file name without its folder', async () => {
        const baseId = seedStoredBase();
        showSaveAndWrite.mockResolvedValue('/srv/private/out/x.ptahkb.json');
        const result = (await call('knowledge:exportBase', {
          baseId,
        })) as KnowledgeExportBaseResult;

        expect(showSaveAndWrite).toHaveBeenCalledTimes(1);
        const [options] = showSaveAndWrite.mock.calls[0];
        expect(options).toMatchObject({
          defaultFilename: 'team-handbook.ptahkb.json',
          filters: { 'Ptah knowledge base': ['json'] },
        });
        expect(Buffer.isBuffer(options.content)).toBe(true);
        const file = parseKnowledgeExport(options.content);
        expect(file.base.name).toBe('Team Handbook');
        expect(file.base.sources[0].documents).toHaveLength(2);
        expect(file.base.concepts[0].links).toHaveLength(2);

        expect(result).toEqual({
          saved: true,
          failed: false,
          fileName: 'x.ptahkb.json',
          sourceCount: 1,
          documentCount: 2,
          memoryCount: 0,
          byteSize: options.content.byteLength,
        });
        expect(JSON.stringify(result)).not.toContain('/srv/private');
      });

      it('leaves the source folder and the home folder out of the file', async () => {
        const baseId = seedStoredBase();
        showSaveAndWrite.mockResolvedValue('/srv/private/out/x.ptahkb.json');
        await call('knowledge:exportBase', { baseId });
        const json = showSaveAndWrite.mock.calls[0][0].content.toString('utf8');
        expect(json).toContain('The feed endpoint returns');
        expect(json).not.toContain(PRIVATE_PATH);
        expect(json).not.toContain(HOME);
      });

      it('reports a cancelled dialog as not saved', async () => {
        const baseId = seedStoredBase();
        showSaveAndWrite.mockResolvedValue(null);
        expect(await call('knowledge:exportBase', { baseId })).toMatchObject({
          saved: false,
          failed: false,
          fileName: null,
        });
      });

      it.each([
        [
          'saved',
          { status: 'saved', path: '/home/dev/out/x.ptahkb.json' },
          { saved: true, failed: false, fileName: 'x.ptahkb.json' },
        ],
        [
          'cancelled',
          { status: 'cancelled' },
          { saved: false, failed: false, fileName: null },
        ],
        [
          'failed',
          { status: 'failed' },
          { saved: false, failed: true, fileName: null },
        ],
      ] satisfies [
        string,
        SaveFileResult,
        Partial<KnowledgeExportBaseResult>,
      ][])(
        'maps a %s file of a host with saveFile',
        async (status, outcome, expected) => {
          const baseId = seedStoredBase();
          const saveFile = jest.fn().mockResolvedValue(outcome);
          const host = registerHandler({
            db,
            store,
            prepare,
            saveDialog: { showSaveAndWrite, saveFile },
          });

          const result = await call('knowledge:exportBase', { baseId }, host);

          expect(result).toMatchObject(expected);
          expect(JSON.stringify(result)).not.toContain('/home/dev');
          expect(saveFile).toHaveBeenCalledTimes(1);
          expect(showSaveAndWrite).not.toHaveBeenCalled();
          // Exact arguments: the log line carries no path.
          expect(logger.error.mock.calls).toEqual(
            status === 'failed'
              ? [['[knowledge] The export file could not be written']]
              : [],
          );
        },
      );

      it('says that a host without a save dialog cannot export', async () => {
        const baseId = seedStoredBase();
        const headless = registerHandler({
          db,
          store,
          prepare,
          saveDialog: null,
        });
        expect(
          await failure(call('knowledge:exportBase', { baseId }, headless)),
        ).toMatchObject(
          invalid('Exporting a knowledge base is not available on this host'),
        );
      });

      it('hides the path of a failed write from the caller and the log', async () => {
        const baseId = seedStoredBase();
        const error = new Error(
          `EACCES: permission denied, open '${PRIVATE_PATH}/x.ptahkb.json'`,
        );
        const saveFile = jest.fn();
        const host = registerHandler({
          db,
          store,
          prepare,
          saveDialog: { showSaveAndWrite, saveFile },
        });

        // A host that reports the failure, with a detail the contract omits.
        saveFile.mockResolvedValueOnce({ status: 'failed', error });
        const result = await call('knowledge:exportBase', { baseId }, host);
        expect(result).toMatchObject({
          saved: false,
          failed: true,
          fileName: null,
        });
        // `inspect` also prints the message of an Error, which JSON drops.
        expect(inspect(result, { depth: null })).not.toContain(PRIVATE_PATH);

        // A host that breaks the contract and throws.
        saveFile.mockRejectedValueOnce(error);
        const thrown = await failure(
          call('knowledge:exportBase', { baseId }, host),
        );
        expect(thrown).toMatchObject({
          message: 'Knowledge request failed',
          errorCode: 'PERSISTENCE_UNAVAILABLE',
        });
        expect(inspect(thrown, { depth: null })).not.toContain(PRIVATE_PATH);

        expect(saveFile).toHaveBeenCalledTimes(2);
        expect(showSaveAndWrite).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalledTimes(2);
        const logged = Object.values(logger).flatMap((log) => log.mock.calls);
        expect(inspect(logged, { depth: null })).not.toContain(PRIVATE_PATH);
      });
    });

    describe('importBase', () => {
      it('says that a host without a file dialog cannot import', async () => {
        const headless = registerHandler({
          ...receiver,
          prepare: receiverPrepare,
          fileDialog: null,
        });
        expect(
          await failure(call('knowledge:importBase', {}, headless)),
        ).toMatchObject(
          invalid('Importing a knowledge base is not available on this host'),
        );
      });

      it('creates nothing when the dialog is cancelled', async () => {
        openFiles.mockResolvedValue([]);
        expect(await importOnReceiver()).toEqual({
          imported: false,
          base: null,
          sourceCount: 0,
          documentCount: 0,
          droppedLinkCount: 0,
          renamed: false,
          memoriesImported: 0,
          memoryDuplicateCount: 0,
        });
        expect(receiver.store.listBases()).toEqual([]);
        expect(receiverPrepare).not.toHaveBeenCalled();
      });

      it('imports an exported file as a new base that waits for review', async () => {
        const existing = receiver.store.createBase({ name: 'Existing' });
        const file = path.join(dir, 'round-trip.ptahkb.json');
        showSaveAndWrite.mockImplementation(async ({ content }) => {
          fs.writeFileSync(file, content);
          return file;
        });
        const sentBaseId = seedStoredBase();
        const exported = await call('knowledge:exportBase', {
          baseId: sentBaseId,
        });
        openFiles.mockResolvedValue([file]);
        const result = await importOnReceiver();

        expect(openFiles).toHaveBeenCalledWith(
          expect.objectContaining({
            multiple: false,
            filters: { 'Ptah knowledge base': ['json'] },
          }),
        );
        // The fake pipeline writes no chunk, so the link to a passage is
        // dropped and the link to code stays.
        expect(result).toMatchObject({
          imported: true,
          base: {
            name: 'Team Handbook',
            sourceCount: 1,
            documentCount: 2,
            chunkCount: 0,
            conceptCount: 1,
          },
          sourceCount: 1,
          documentCount: 2,
          droppedLinkCount: 1,
          renamed: false,
        });
        const importedId = result.base?.id ?? '';
        expect([existing.id, sentBaseId]).not.toContain(importedId);
        expect(receiver.store.listBases()).toHaveLength(2);
        const [source] = receiver.store.listSources(importedId);
        expect(source.syncState).toBe('review');
        expect(isImportedSourceRoot(source.rootPath)).toBe(true);
        expect(receiverPrepare).toHaveBeenCalledTimes(1);
        expect(receiverPrepare).toHaveBeenCalledWith(
          source.id,
          expect.objectContaining({ stopAtReview: true }),
        );

        expect(receiver.store.getBase(existing.id)).toEqual(existing);
        expect(receiver.store.listSources(existing.id)).toEqual([]);
        expect(JSON.stringify([exported, result])).not.toContain(dir);
      });

      it('renames the new base when the name is taken', async () => {
        const existing = receiver.store.createBase({ name: 'Team Handbook' });
        chooseExportedFile();
        expect(await importOnReceiver()).toMatchObject({
          imported: true,
          renamed: true,
          base: { name: 'Team Handbook (imported)' },
        });
        expect(receiver.store.getBase(existing.id)).toEqual(existing);
      });

      it('refuses a file above the size limit without reading it', async () => {
        const readFile = jest.spyOn(fs.promises, 'readFile');
        // A sparse file: it has the size and uses no disk space.
        fs.truncateSync(chooseFile(''), MAX_EXCHANGE_FILE_BYTES + 1);
        expect(await failure(importOnReceiver())).toMatchObject(
          invalid(
            'This file is larger than the limit for a knowledge base file',
          ),
        );
        expect(readFile).not.toHaveBeenCalled();
      });

      it('names no path when the file does not exist', async () => {
        openFiles.mockResolvedValue([path.join(dir, 'missing.ptahkb.json')]);
        expect(await failure(importOnReceiver())).toMatchObject(
          invalid(UNREADABLE),
        );
      });

      it('names no path when the file has a size but cannot be read', async () => {
        // `stat` accepts a folder and `readFile` fails with EISDIR.
        openFiles.mockResolvedValue([dir]);
        expect(await failure(importOnReceiver())).toMatchObject(
          invalid(UNREADABLE),
        );
      });

      it('tells the user about a newer format version', async () => {
        const built = buildKnowledgeExport(store, seedStoredBase());
        chooseFile(
          JSON.stringify({ ...JSON.parse(built.json), formatVersion: 99 }),
        );
        expect(await failure(importOnReceiver())).toMatchObject(
          invalid(expect.stringContaining('format version 99')),
        );
        expect(receiver.store.listBases()).toEqual([]);
      });

      it.each([
        ['text that is not JSON', `notes from ${PRIVATE_PATH}`],
        ['JSON of another tool', JSON.stringify({ from: PRIVATE_PATH })],
      ])('refuses %s with a fixed message', async (_what, content) => {
        chooseFile(content);
        expect(await failure(importOnReceiver())).toMatchObject(
          invalid('This is not a Ptah knowledge base file.'),
        );
        expect(receiver.store.listBases()).toEqual([]);
      });

      it('runs one import at a time and accepts the next one after it', async () => {
        let choose: (files: readonly string[]) => void = () => undefined;
        openFiles.mockReturnValueOnce(
          new Promise((resolve) => {
            choose = resolve;
          }),
        );
        const first = importOnReceiver();
        expect(await failure(importOnReceiver())).toMatchObject(
          invalid('An import is already running'),
        );
        expect(openFiles).toHaveBeenCalledTimes(1);
        choose([]);
        await expect(first).resolves.toMatchObject({ imported: false });

        openFiles.mockResolvedValue([path.join(dir, 'missing.ptahkb.json')]);
        expect(await failure(importOnReceiver())).toMatchObject(
          invalid(UNREADABLE),
        );
        chooseExportedFile();
        await expect(importOnReceiver()).resolves.toMatchObject({
          imported: true,
        });
      });

      it('removes the new base and hides the cause when preparation fails', async () => {
        chooseExportedFile();
        receiverPrepare.mockRejectedValue(new Error(`cannot open ${dir}/x`));
        expect(await failure(importOnReceiver())).toMatchObject({
          message: 'Knowledge request failed',
          errorCode: 'PERSISTENCE_UNAVAILABLE',
        });
        expect(receiver.store.listBases()).toEqual([]);
        expect(logger.error).toHaveBeenCalledTimes(1);
      });
    });

    describe('memories', () => {
      const ROOT = '/home/dev/projects/shop';
      const OTHER_ROOT = '/home/dev/projects/bank';
      const BOT = '00000000-0000-4000-8000-00000000000a';
      const PENDING = {
        workspaceRoot: ROOT,
        reason: MEMORY_IMPORT_QUARANTINE_REASON,
      };

      let memories: MemoryStore;
      let receiverMemories: MemoryStore;
      let sending: Methods;
      let receiving: Methods;

      beforeEach(() => {
        memories = memoryStoreOn(db);
        receiverMemories = memoryStoreOn(receiver.db);
        sending = registerHandler({
          db,
          store,
          prepare,
          memoryStore: memories,
        });
        receiving = registerHandler({
          ...receiver,
          prepare: receiverPrepare,
          memoryStore: receiverMemories,
        });
      });

      function memoryStoreOn(database: SqliteDatabase): MemoryStore {
        return new MemoryStore(
          logger as unknown as Logger,
          {
            db: database,
            vecExtensionLoaded: false,
            handleFatalWriteError: () => false,
          },
          {
            dim: 384,
            modelId: 'test-model',
            embed: async () => [],
          } as unknown as IEmbedder,
          {
            available: false,
            getStatus: () => ({ available: false }),
          } as unknown as VecStatusService,
        );
      }

      function remember(
        on: MemoryStore,
        content: string,
        extra: Partial<
          Parameters<MemoryStore['insertMemoryWithChunks']>[0]
        > = {},
        passages: readonly string[] = [content],
      ) {
        return on.insertMemoryWithChunks(
          {
            tier: 'core',
            kind: 'preference',
            content,
            workspaceRoot: ROOT,
            ...extra,
          },
          passages.map((text, ord) => ({ ord, text, tokenCount: 1 })),
        );
      }

      /** Two memories of ROOT, one of another root, one of a bot at ROOT. */
      async function seedMemories(): Promise<void> {
        await remember(
          memories,
          `Uses tabs in ${ROOT}/src and ${HOME}/notes.`,
          { subject: 'indent' },
          ['Uses tabs.', 'Never spaces.'],
        );
        await remember(memories, 'Ships on Monday.', {
          tier: 'recall',
          kind: 'fact',
        });
        await remember(memories, 'The bank memory.', {
          workspaceRoot: OTHER_ROOT,
        });
        db.prepare(
          `INSERT INTO bots (id, schema_version, revision, definition_json,
             scope_kind, workspace_root, name, enabled, created_at, updated_at)
           VALUES (?, 1, 1, '{}', 'user', NULL, 'helper', 1, 1, 1)`,
        ).run(BOT);
        db.prepare(
          `INSERT INTO memories (id, workspace_root, tier, kind, content,
             created_at, updated_at, last_used_at, owner_bot_id)
           VALUES ('bot-memory', ?, 'core', 'fact', 'The bot memory.', 1, 1, 1, ?)`,
        ).run(ROOT, BOT);
      }

      async function exportWith(
        params: Record<string, unknown>,
        on = sending,
      ): Promise<{ result: KnowledgeExportBaseResult; json: string }> {
        showSaveAndWrite.mockResolvedValue('/srv/private/out/x.ptahkb.json');
        const result = (await call(
          'knowledge:exportBase',
          { baseId: seedStoredBase(), ...params },
          on,
        )) as KnowledgeExportBaseResult;
        const [options] = showSaveAndWrite.mock.calls[0];
        return { result, json: options.content.toString('utf8') };
      }

      async function chooseFileWithMemories(): Promise<void> {
        await seedMemories();
        const { json } = await exportWith({
          includeMemories: true,
          workspaceRoot: ROOT,
        });
        chooseFile(json);
      }

      function importInto(
        on = receiving,
        params: KnowledgeImportBaseParams = { workspaceRoot: ROOT },
      ): Promise<KnowledgeImportBaseResult> {
        return call(
          'knowledge:importBase',
          params,
          on,
        ) as Promise<KnowledgeImportBaseResult>;
      }

      function listImported(
        on = receiving,
        params: KnowledgeListImportedMemoriesParams = { workspaceRoot: ROOT },
      ): Promise<KnowledgeListImportedMemoriesResult> {
        return call(
          'knowledge:listImportedMemories',
          params,
          on,
        ) as Promise<KnowledgeListImportedMemoriesResult>;
      }

      it.each([
        ['not asked for', { workspaceRoot: ROOT }],
        [
          'asked for in a workspace that has none',
          { includeMemories: true, workspaceRoot: '/home/dev/projects/empty' },
        ],
        ['asked for without a workspace', { includeMemories: true }],
      ])('writes no memories key when they are %s', async (_what, params) => {
        await seedMemories();
        const { result, json } = await exportWith(params);
        expect(result.memoryCount).toBe(0);
        expect(JSON.parse(json)).not.toHaveProperty('memories');
      });

      it('writes only the ordinary memories of the requested workspace', async () => {
        await seedMemories();
        const { result, json } = await exportWith({
          includeMemories: true,
          workspaceRoot: ROOT,
        });
        expect(result.memoryCount).toBe(2);
        const section = parseKnowledgeExport(Buffer.from(json)).memories;
        expect(section).toMatchObject({
          scope: 'workspace',
          items: [
            { tier: 'core', kind: 'preference', subject: 'indent' },
            { tier: 'recall', kind: 'fact', content: 'Ships on Monday.' },
          ],
        });
        for (const absent of [
          'The bank memory.',
          'The bot memory.',
          ROOT,
          OTHER_ROOT,
          HOME,
        ]) {
          expect(json).not.toContain(absent);
        }
      });

      it('refuses to export memories on a host without them', async () => {
        const baseId = seedStoredBase();
        expect(
          await failure(
            call('knowledge:exportBase', { baseId, includeMemories: true }),
          ),
        ).toMatchObject(
          invalid('Exporting memories is not available on this host'),
        );
        expect(showSaveAndWrite).not.toHaveBeenCalled();
      });

      it('passes on the fixed message of a memory over the size limit', async () => {
        const baseId = seedStoredBase();
        await remember(memories, 'x'.repeat(64 * 1024 + 1), {}, ['x']);
        expect(
          await failure(
            call(
              'knowledge:exportBase',
              { baseId, includeMemories: true, workspaceRoot: ROOT },
              sending,
            ),
          ),
        ).toMatchObject(invalid(expect.stringContaining('64 KiB')));
        expect(showSaveAndWrite).not.toHaveBeenCalled();
      });

      it('imports memories only as rows that are held for review', async () => {
        await chooseFileWithMemories();
        const result = await importInto();
        expect(result).toMatchObject({
          imported: true,
          memoriesImported: 2,
          memoryDuplicateCount: 0,
        });
        expect(result.memoryImportIncomplete).toBeUndefined();
        const [source] = receiver.store.listSources(result.base?.id ?? '');
        expect(source.syncState).toBe('review');

        expect(receiverMemories.list({}).memories).toEqual([]);
        const held = receiverMemories.listQuarantined(PENDING);
        expect(held.total).toBe(2);
        expect(held.rows.map((row) => row.reason)).toEqual([
          'import:pending-review',
          'import:pending-review',
        ]);
        expect(receiverMemories.all()).toHaveLength(2);
      });

      it('holds imported memories in the receiving workspace only', async () => {
        const workspaceRoot = '/home/dev/projects/received';
        await chooseFileWithMemories();
        expect(await importInto(receiving, { workspaceRoot })).toMatchObject({
          memoriesImported: 2,
        });

        expect(
          receiverMemories.all().map((memory) => memory.workspaceRoot),
        ).toEqual([workspaceRoot, workspaceRoot]);
        expect(await listImported(receiving, { workspaceRoot })).toMatchObject({
          items: [{}, {}],
          total: 2,
        });
        for (const params of [
          { workspaceRoot: ROOT },
          { workspaceRoot: null },
          {},
        ]) {
          expect(await listImported(receiving, params)).toEqual({
            items: [],
            total: 0,
          });
        }
      });

      describe.each([
        ['a workspace that is not open', OTHER_ROOT],
        ['a child of an open folder', `${ROOT}/packages/api`],
      ])('for %s', (_what, workspaceRoot) => {
        const UNAUTHORIZED = {
          name: 'RpcUserError',
          errorCode: 'UNAUTHORIZED_WORKSPACE',
        };

        it('refuses an import before the dialog', async () => {
          await chooseFileWithMemories();
          expect(
            await failure(importInto(receiving, { workspaceRoot })),
          ).toMatchObject(UNAUTHORIZED);
          expect(openFiles).not.toHaveBeenCalled();
          expect(receiver.store.listBases()).toEqual([]);
        });

        it('refuses an export with memories before the dialog', async () => {
          const baseId = seedStoredBase();
          const run = call(
            'knowledge:exportBase',
            { baseId, includeMemories: true, workspaceRoot },
            sending,
          );
          expect(await failure(run)).toMatchObject(UNAUTHORIZED);
          expect(showSaveAndWrite).not.toHaveBeenCalled();
        });

        it('refuses to list the imported memories', async () => {
          expect(
            await failure(listImported(receiving, { workspaceRoot })),
          ).toMatchObject(UNAUTHORIZED);
        });
      });

      it('uses the spelling of the open folder, not the one of the request', async () => {
        await seedMemories();
        const { result, json } = await exportWith({
          includeMemories: true,
          workspaceRoot: `${ROOT}/`,
        });
        expect(result.memoryCount).toBe(2);
        chooseFile(json);
        await importInto(receiving, { workspaceRoot: `${ROOT}/` });
        expect(
          receiverMemories.all().map((memory) => memory.workspaceRoot),
        ).toEqual([ROOT, ROOT]);
        expect(
          await listImported(receiving, { workspaceRoot: `${ROOT}/` }),
        ).toMatchObject({ total: 2 });
      });

      it('counts the memories of a file that is imported again', async () => {
        await chooseFileWithMemories();
        await importInto();
        expect(await importInto()).toMatchObject({
          imported: true,
          renamed: true,
          memoriesImported: 0,
          memoryDuplicateCount: 2,
        });
        expect(receiverMemories.all()).toHaveLength(2);
      });

      it('writes nothing on a host that cannot import memories', async () => {
        await chooseFileWithMemories();
        expect(await failure(importInto(receiverMethods))).toMatchObject(
          invalid('This file holds memories, and this host cannot import them'),
        );
        expect(receiver.store.listBases()).toEqual([]);
        expect(receiverPrepare).not.toHaveBeenCalled();
      });

      it('writes nothing when the memory section is not valid', async () => {
        chooseFile(
          buildKnowledgeExport(store, seedStoredBase(), {
            memoriesSection: {
              scope: 'workspace',
              items: [{ content: PRIVATE_PATH, reviewed: true }],
            },
          }).json,
        );
        expect(await failure(importInto())).toMatchObject(
          invalid(
            'The memories in this file are not valid, so they cannot be imported.',
          ),
        );
        expect(receiver.store.listBases()).toEqual([]);
        expect(receiverMemories.all()).toEqual([]);
      });

      it.each(['duplicate lookup', 'first insert'])(
        'returns the committed base when the %s fails',
        async (stage) => {
          await chooseFileWithMemories();
          const error = new Error(`disk full at ${dir}/receiver.db`);
          if (stage === 'duplicate lookup') {
            jest
              .spyOn(receiverMemories, 'listForDuplicateCheck')
              .mockImplementationOnce(() => {
                throw error;
              });
          } else {
            jest
              .spyOn(receiverMemories, 'insertMemoryWithChunks')
              .mockRejectedValueOnce(error);
          }
          const result = await importInto();
          expect(result).toMatchObject({
            imported: true,
            base: { name: 'Team Handbook' },
            memoryImportIncomplete: true,
            memoriesImported: 0,
            memoryDuplicateCount: 0,
          });
          expect(JSON.stringify(result)).not.toContain(dir);
          expect(receiver.store.listBases().map((base) => base.id)).toEqual([
            result.base?.id,
          ]);
          expect(receiverMemories.all()).toEqual([]);
          expect(logger.error.mock.calls).toEqual([
            ['[knowledge] Storing imported memories failed'],
          ]);
          // The import guard was released. Cancelling must leave one base.
          openFiles.mockResolvedValue([]);
          expect(await importInto()).toMatchObject({ imported: false });
          expect(receiver.store.listBases()).toHaveLength(1);
        },
      );

      it('counts only completed writes and duplicates on a partial import', async () => {
        chooseFile(
          buildKnowledgeExport(store, seedStoredBase(), {
            memoriesSection: {
              scope: 'workspace',
              items: [
                FULL_ITEM,
                { ...FULL_ITEM, ref: 'm2' },
                { ...FULL_ITEM, ref: 'm3', content: 'Second memory.' },
                { ...FULL_ITEM, ref: 'm4', content: 'Unreached memory.' },
              ],
            },
          }).json,
        );
        const insert =
          receiverMemories.insertMemoryWithChunks.bind(receiverMemories);
        const writes = jest
          .spyOn(receiverMemories, 'insertMemoryWithChunks')
          .mockImplementationOnce(insert)
          .mockRejectedValueOnce(new Error(`disk full at ${dir}/receiver.db`));
        const result = await importInto();
        expect(result).toMatchObject({
          imported: true,
          base: { name: 'Team Handbook' },
          sourceCount: 1,
          documentCount: 2,
          memoriesImported: 1,
          memoryDuplicateCount: 1,
          memoryImportIncomplete: true,
        });
        expect(writes).toHaveBeenCalledTimes(2);
        expect(receiver.store.listBases()).toHaveLength(1);
        expect(receiver.store.listSources(result.base?.id ?? '')).toMatchObject(
          [{ syncState: 'review' }],
        );
        expect(receiverMemories.list({}).memories).toEqual([]);
        expect(receiverMemories.listQuarantined(PENDING).total).toBe(1);
        expect(await listImported()).toMatchObject({
          total: 1,
          items: [{ content: FULL_ITEM.content }],
        });
        expect(await listImported(receiving, { workspaceRoot: null })).toEqual({
          items: [],
          total: 0,
        });
        expect(logger.error.mock.calls).toEqual([
          ['[knowledge] Storing imported memories failed'],
        ]);
      });

      it('lists every source as running until the whole import ends', async () => {
        const DOCUMENTS = 60;
        const { store: received } = receiver;
        const pipeline = new KnowledgePipeline({
          store: received,
          reader: { walk: async () => [] },
          embedder: { embed: async () => [] },
          vectors: { write: async () => undefined },
        });
        receiverPrepare.mockImplementation(
          (...args: Parameters<KnowledgePipeline['prepare']>) =>
            pipeline.prepare(...args),
        );
        await remember(memories, 'Ships on Monday.');
        const { json } = await exportWith({
          baseId: seedLargeBase(['Docs', 'Guides'], DOCUMENTS),
          includeMemories: true,
          workspaceRoot: ROOT,
        });
        chooseFile(json);

        // Holds the import after its sources, before its memories.
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const insert =
          receiverMemories.insertMemoryWithChunks.bind(receiverMemories);
        const insertMemory = jest
          .spyOn(receiverMemories, 'insertMemoryWithChunks')
          .mockImplementationOnce(async (...args) => {
            await gate;
            return insert(...args);
          });

        let settled = false;
        const importing = importInto().finally(() => {
          settled = true;
        });
        const stored = () =>
          received.listBases().flatMap((base) => received.listSources(base.id));
        const until = async (reached: () => boolean) => {
          while (!settled && !reached()) await nextTurn();
          expect(settled).toBe(false);
        };
        const expectBusy = async () => {
          const sources = stored();
          expect(
            await call(
              'knowledge:listSources',
              { baseId: sources[0].baseId },
              receiving,
            ),
          ).toMatchObject({
            sources: sources.map(({ id }) => ({
              id,
              syncState: 'running',
              imported: true,
              importing: true,
            })),
          });
          for (const { id: sourceId } of sources) {
            expect(
              await failure(
                call('knowledge:commitSource', { sourceId }, receiving),
              ),
            ).toMatchObject(
              invalid(expect.stringContaining('still being imported')),
            );
          }
        };

        // The first source is finished, the second one is still prepared.
        await until(() => stored().length === 2);
        expect(
          stored()
            .map((s) => s.syncState)
            .sort(),
        ).toEqual(['idle', 'review']);
        await expectBusy();

        // Both sources are finished, the memories are not stored yet.
        await until(() => insertMemory.mock.calls.length > 0);
        expect(stored().map((s) => s.syncState)).toEqual(['review', 'review']);
        await expectBusy();

        release();
        const { base, documentCount } = await importing;
        expect(documentCount).toBe(2 * DOCUMENTS);
        const { sources } = (await call(
          'knowledge:listSources',
          { baseId: base?.id },
          receiving,
        )) as KnowledgeListSourcesResult;
        expect(sources).toMatchObject([
          { syncState: 'review', importing: false },
          { syncState: 'review', importing: false },
        ]);
      });

      it('lists the full text of imported memories and of no other row', async () => {
        const long = `${'A long memory. '.repeat(40)}The end.`;
        const id = await remember(
          receiverMemories,
          long,
          {
            workspaceRoot: null,
            subject: 'long',
            files: ['src/a.ts'],
            quarantine: { reason: MEMORY_IMPORT_QUARANTINE_REASON },
          },
          ['first passage', 'second passage'],
        );
        await remember(receiverMemories, 'Held for another reason.', {
          workspaceRoot: null,
          quarantine: { reason: 'poisoned' },
        });
        await remember(receiverMemories, 'Active.', { workspaceRoot: null });

        expect(await listImported(receiving, {})).toEqual({
          items: [
            {
              id,
              tier: 'core',
              kind: 'preference',
              subject: 'long',
              content: long,
              request: null,
              investigated: null,
              learned: null,
              completed: null,
              nextSteps: null,
              concepts: [],
              files: ['src/a.ts'],
              passages: ['first passage', 'second passage'],
            },
          ],
          total: 1,
        });
      });

      const FULL_ITEM: MemoryExportItem = {
        ref: 'm1',
        tier: 'recall',
        kind: 'event',
        type: 'decision',
        subject: 'seeded subject',
        content: 'Seeded content.',
        chunks: [
          { ord: 0, text: 'Seeded passage one.' },
          { ord: 1, text: 'Seeded passage two.' },
        ],
        salience: 0.5,
        decayRate: 0.1,
        request: 'Seeded request.',
        investigated: 'Seeded investigated.',
        learned: 'Seeded learned.',
        completed: 'Seeded completed.',
        nextSteps: 'Seeded next steps.',
        concepts: ['seeded concept'],
        files: ['src/seeded.ts'],
      };

      async function reviewOf(item: MemoryExportItem) {
        chooseFile(
          buildKnowledgeExport(store, seedStoredBase(), {
            memoriesSection: { scope: 'workspace', items: [item] },
          }).json,
        );
        expect(await importInto()).toMatchObject({ memoriesImported: 1 });
        const { items } = await listImported();
        expect(items).toHaveLength(1);
        return items[0];
      }

      it('shows every field of the file format in the review', async () => {
        // Not text to review: the id and numbers, and `type`, a fixed enum.
        // `chunks` is shown as `passages`. Any other new field must be shown.
        const notShown = ['ref', 'type', 'chunks', 'salience', 'decayRate'];
        const schemaKeys = Object.keys(
          MemoryExportSectionSchema.shape.items.element.shape,
        );
        expect(Object.keys(FULL_ITEM).sort()).toEqual([...schemaKeys].sort());

        const review = await reviewOf(FULL_ITEM);

        const seeded = new Map<string, unknown>(Object.entries(FULL_ITEM));
        const shown = schemaKeys.filter((key) => !notShown.includes(key));
        expect(review).toMatchObject(
          Object.fromEntries(shown.map((key) => [key, seeded.get(key)])),
        );
        expect(review.passages).toEqual(
          FULL_ITEM.chunks.map((chunk) => chunk.text),
        );
      });

      it('shows a summary field that the content does not mention', async () => {
        const review = await reviewOf({ ...FULL_ITEM, learned: 'HIDDEN' });
        expect(review.learned).toBe('HIDDEN');
      });

      it('lists nothing on a host without memories', async () => {
        expect(await listImported(receiverMethods)).toEqual({
          items: [],
          total: 0,
        });
      });
    });

    describe('an imported source that could not be stored', () => {
      it('goes back to review with the reason, and can be stored again', async () => {
        const embed = jest.fn(async (texts: readonly string[]) =>
          texts.map(() => Float32Array.from([0.1, 0.2])),
        );
        const pipeline = new KnowledgePipeline({
          store: receiver.store,
          reader: { walk: async () => [] },
          embedder: { embed },
          vectors: { write: async () => undefined },
        });
        receiverPrepare.mockImplementation(
          (...args: Parameters<KnowledgePipeline['prepare']>) =>
            pipeline.prepare(...args),
        );
        chooseExportedFile();
        const baseId = (await importOnReceiver()).base?.id ?? '';
        const [{ id: sourceId }] = receiver.store.listSources(baseId);
        const onReceiver = (name: string, params: unknown) =>
          call(name, params, receiverMethods);

        embed.mockRejectedValueOnce(
          new Error(
            `cannot open ${PRIVATE_PATH}/model.onnx ${'x'.repeat(999)}`,
          ),
        );
        expect(
          await failure(onReceiver('knowledge:commitSource', { sourceId })),
        ).toMatchObject({ errorCode: 'PERSISTENCE_UNAVAILABLE' });

        const listed = (await onReceiver('knowledge:listSources', {
          baseId,
        })) as KnowledgeListSourcesResult;
        expect(listed.sources).toMatchObject([
          {
            syncState: 'review',
            imported: true,
            lastError: expect.stringMatching(
              /^Storing failed: cannot open \[path\] x+$/,
            ),
          },
        ]);
        expect(listed.sources[0].lastError?.length).toBeLessThan(250);
        expect(receiver.store.getSource(sourceId)?.syncState).toBe('review');
        expect(
          await onReceiver('knowledge:getReview', { sourceId }),
        ).toMatchObject({ syncState: 'review', documents: [{}, {}] });

        expect(
          await onReceiver('knowledge:commitSource', { sourceId }),
        ).toMatchObject({ storedDocumentCount: 2 });
        expect(
          await onReceiver('knowledge:listSources', { baseId }),
        ).toMatchObject({ sources: [{ syncState: 'ready', lastError: null }] });
      });

      it.each([
        ['running', null, null],
        ['error', 'no model', 'Storing failed: no model'],
      ] as const)(
        'is listed as review when it was left as %s, unlike a source with a folder',
        async (state, stored, shown) => {
          const baseId = seedBase();
          for (const rootPath of [
            `${IMPORTED_SOURCE_ROOT_PREFIX}base:1`,
            PRIVATE_PATH,
          ]) {
            const { id } = store.addSource({
              baseId,
              kind: 'markdown-folder',
              title: rootPath === PRIVATE_PATH ? 'Folder' : 'Imported',
              rootPath,
              capturedDate: '2026-01-01',
            });
            store.setSourceState(id, state, stored);
          }
          const { sources } = (await call('knowledge:listSources', {
            baseId,
          })) as KnowledgeListSourcesResult;
          expect(sources).toHaveLength(2);
          expect(sources.find((s) => s.title === 'Imported')).toMatchObject({
            syncState: 'review',
            imported: true,
            lastError: shown,
          });
          expect(sources.find((s) => s.title === 'Folder')).toMatchObject({
            syncState: state,
            imported: false,
            lastError: stored && 'Source preparation failed',
          });
        },
      );

      it('stays running while its run is live, also when stored twice', async () => {
        const baseId = seedBase();
        const { id: sourceId } = store.addSource({
          baseId,
          kind: 'markdown-folder',
          title: 'Imported',
          rootPath: `${IMPORTED_SOURCE_ROOT_PREFIX}base:1`,
          capturedDate: '2026-01-01',
        });
        store.setStageCursor({
          sourceId,
          stage: 'extract',
          completed: 1,
          total: 1,
          state: 'done',
          cursor: null,
        });
        let finish: (outcome: unknown) => void = () => undefined;
        prepare.mockImplementation((id: string) => {
          store.setSourceState(id, 'running');
          return new Promise((resolve) => {
            finish = resolve;
          });
        });
        const first = call('knowledge:commitSource', { sourceId });
        expect(
          await failure(call('knowledge:commitSource', { sourceId })),
        ).toMatchObject(invalid(expect.stringContaining('already running')));
        expect(await call('knowledge:listSources', { baseId })).toMatchObject({
          sources: [
            { syncState: 'running', importing: false, lastError: null },
          ],
        });
        finish({ cancelled: false });
        await first;
      });
    });

    describe('a source whose import still runs', () => {
      const BUSY = 'This source is still being imported';

      it('is listed as running and refused until the import ends', async () => {
        const { store: received } = receiver;
        const on = (name: string, params: unknown) =>
          call(name, params, receiverMethods);
        // Left over from a closed app: the running import does not own it.
        const { id: stuckId } = received.addSource({
          baseId: received.createBase({ name: 'Older' }).id,
          kind: 'markdown-folder',
          title: 'Stuck',
          rootPath: `${IMPORTED_SOURCE_ROOT_PREFIX}older:1`,
          capturedDate: '2026-01-01',
        });
        received.setSourceState(stuckId, 'running');

        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const prepared = new Promise<string>((resolve) => {
          receiverPrepare.mockImplementationOnce(async (id: string) => {
            received.setSourceState(id, 'running');
            resolve(id);
            await gate;
            received.setSourceState(id, 'review');
            return { cancelled: false };
          });
        });
        chooseExportedFile();
        const importing = importOnReceiver();
        const sourceId = await prepared;
        const baseId = received.getSource(sourceId)?.baseId ?? '';

        expect(await on('knowledge:listSources', { baseId })).toMatchObject({
          sources: [{ id: sourceId, syncState: 'running', imported: true }],
        });
        expect(
          await on('knowledge:listSources', {
            baseId: received.getSource(stuckId)?.baseId,
          }),
        ).toMatchObject({ sources: [{ id: stuckId, syncState: 'review' }] });
        for (const name of [
          'knowledge:commitSource',
          'knowledge:deleteSource',
        ]) {
          expect(await failure(on(name, { sourceId }))).toMatchObject(
            invalid(expect.stringContaining(BUSY)),
          );
        }
        expect(receiverPrepare).toHaveBeenCalledTimes(1);

        release();
        await expect(importing).resolves.toMatchObject({ imported: true });
        expect(await on('knowledge:listSources', { baseId })).toMatchObject({
          sources: [{ id: sourceId, syncState: 'review' }],
        });
        await on('knowledge:commitSource', { sourceId });
        expect(receiverPrepare).toHaveBeenCalledTimes(2);
      });
    });

    describe('prepareSource', () => {
      function sourceAt(rootPath: string): string {
        return store.addSource({
          baseId: seedBase(),
          kind: 'markdown-folder',
          title: 'Docs',
          rootPath,
          capturedDate: '2026-01-01',
        }).id;
      }

      it('refuses an imported source, which has no folder', async () => {
        const sourceId = sourceAt(`${IMPORTED_SOURCE_ROOT_PREFIX}base:1`);
        for (const restart of [false, true]) {
          expect(
            await failure(
              call('knowledge:prepareSource', { sourceId, restart }),
            ),
          ).toMatchObject(
            invalid(expect.stringContaining('no folder to read')),
          );
        }
        expect(prepare).not.toHaveBeenCalled();
      });

      it('still prepares a source that has a folder', async () => {
        const sourceId = sourceAt(PRIVATE_PATH);
        prepare.mockResolvedValue({ cancelled: false });
        await call('knowledge:prepareSource', { sourceId });
        expect(prepare).toHaveBeenCalledWith(
          sourceId,
          expect.objectContaining({ stopAtReview: true }),
        );
      });
    });
  });
});
