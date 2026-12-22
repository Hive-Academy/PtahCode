import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { container as root, type DependencyContainer } from 'tsyringe';
import {
  SDK_TOKENS,
  SessionEndCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import {
  KNOWLEDGE_CONTRACT_TOKENS,
  KNOWLEDGE_SEARCH_TOKEN,
  NullKnowledgeDecisionGate,
  NullKnowledgeInjectionSink,
  NullKnowledgeProjectBinding,
  NullKnowledgeSearch,
  type IKnowledgeInjectionSink,
  type IKnowledgeProgressSink,
  type IKnowledgeProjectBinding,
  type IKnowledgeSearch,
} from '@ptah-extension/knowledge-contracts';
import {
  KnowledgeDecisionGate,
  KnowledgeDecisionResolver,
  KnowledgePipeline,
  KnowledgeSearchService,
  KnowledgeStore,
} from '@ptah-extension/knowledge-ingestion';
import { MEMORY_TOKENS } from '@ptah-extension/memory-curator';
import {
  MIGRATIONS,
  PERSISTENCE_TOKENS,
  SqliteMigrationRunner,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { registerKnowledgeComposition } from './knowledge-composition';

const Database = require('better-sqlite3') as new (
  file: string,
) => SqliteDatabase;
const vec = require('sqlite-vec') as { getLoadablePath(): string };

const DIM = 32;

function makeLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
}

function makeEmbedder(available = true) {
  return {
    dim: DIM,
    modelId: 'fake',
    space: {
      providerId: 'local',
      endpointId: 'local',
      modelId: 'fake',
      dim: DIM,
      formatRevision: 'v1',
    },
    available,
    embed: jest.fn(async (texts: readonly string[]) =>
      texts.map(() => {
        const vector = new Float32Array(DIM);
        vector[0] = 1;
        return vector;
      }),
    ),
    rerank: jest.fn(),
  };
}

describe('Electron DI — knowledge composition', () => {
  let container: DependencyContainer;
  let logger: ReturnType<typeof makeLogger>;
  let hostedRouter: jest.Mock;
  let dir: string;
  let db: SqliteDatabase | null;

  beforeEach(() => {
    container = root.createChildContainer();
    logger = makeLogger();
    hostedRouter = jest.fn(() => {
      throw new Error('knowledge must not resolve the hosted router');
    });
    container.register(MEMORY_TOKENS.EMBEDDING_ROUTER, {
      useFactory: hostedRouter,
    });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-composition-'));
    db = null;
  });

  afterEach(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function compose(): () => void {
    return registerKnowledgeComposition(container, logger as unknown as Logger);
  }

  /**
   * Composes first and opens the database second, as the app does. The
   * connection throws until then, like the real one.
   */
  async function boot(embedder: ReturnType<typeof makeEmbedder>) {
    const resolveEmbedder = jest.fn(() => embedder);
    container.register(PERSISTENCE_TOKENS.EMBEDDER, {
      useFactory: resolveEmbedder,
    });
    container.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      get db(): SqliteDatabase {
        if (!db) throw new Error('database is not open');
        return db;
      },
    });
    compose();
    expect(resolveEmbedder).not.toHaveBeenCalled();

    const opened = new Database(path.join(dir, 'test.db'));
    db = opened;
    opened.pragma('foreign_keys = ON');
    opened.loadExtension?.(vec.getLoadablePath());
    await new SqliteMigrationRunner(
      opened,
      logger as never,
      undefined,
      dir,
    ).applyAll(MIGRATIONS, { vecExtensionLoaded: true });

    const store = container.resolve(KnowledgeStore);
    const baseId = store.createBase({ name: 'Handbook' }).id;
    const docs = path.join(dir, 'docs');
    fs.mkdirSync(docs);
    fs.writeFileSync(
      path.join(docs, 'paging.md'),
      '# Paging\n\nThe feed endpoint returns at most fifty entries per page, and ' +
        'never a partial page without a cursor to continue from.\n',
    );
    const sourceId = store.addSource({
      baseId,
      kind: 'markdown-folder',
      title: 'Docs',
      rootPath: docs,
      capturedDate: '2026-01-01',
    }).id;
    return { store, baseId, sourceId };
  }

  function search(baseId: string) {
    return container.resolve<IKnowledgeSearch>(KNOWLEDGE_SEARCH_TOKEN).search({
      baseId,
      query: 'how many entries does the feed endpoint return per page',
      limit: 3,
      decision: {
        branch: 'open',
        tenancyModel: null,
        classes: {},
        choice: null,
        conditions: [],
        resolvedByFallback: true,
        provenance: 'fallback',
      },
    });
  }

  it('binds the real services over the absent ones', async () => {
    const { store, baseId } = await boot(makeEmbedder());
    expect(container.resolve(KnowledgePipeline)).toBeInstanceOf(
      KnowledgePipeline,
    );
    expect(container.resolve(KNOWLEDGE_SEARCH_TOKEN)).toBeInstanceOf(
      KnowledgeSearchService,
    );
    expect(
      container.resolve(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_GATE),
    ).toBeInstanceOf(KnowledgeDecisionGate);
    expect(
      container.resolve(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_RESOLVER),
    ).toBeInstanceOf(KnowledgeDecisionResolver);
    // The Null sink would silently empty the "Knowledge used" strip.
    expect(
      container.resolve(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_INJECTION_SINK),
    ).not.toBeInstanceOf(NullKnowledgeInjectionSink);

    const binding = container.resolve<IKnowledgeProjectBinding>(
      KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_PROJECT_BINDING,
    );
    const project = { workspaceRoot: 'project', sessionId: null };
    expect(await binding.enabledBaseId(project)).toBeNull();
    store.setBinding({
      baseId,
      scopeKey: 'project',
      enabled: true,
      disclosureAcknowledged: true,
    });
    expect(await binding.enabledBaseId(project)).toBe(baseId);
  });

  it('embeds and searches with the local worker, never the hosted router (U8)', async () => {
    const embedder = makeEmbedder();
    const { baseId, sourceId } = await boot(embedder);

    const outcome = await container
      .resolve(KnowledgePipeline)
      .prepare(sourceId);
    expect(outcome.chunkCount).toBeGreaterThan(0);
    expect(embedder.embed).toHaveBeenCalledWith(expect.any(Array), {
      inputType: 'document',
    });

    const result = await search(baseId);
    expect(result.outcome).toBe('ok');
    expect(embedder.embed).toHaveBeenLastCalledWith(
      [expect.stringContaining('feed endpoint')],
      { inputType: 'query' },
    );
    expect(hostedRouter).not.toHaveBeenCalled();
  });

  it('starts, refuses to embed and stays un-reranked when the worker is absent', async () => {
    const embedder = makeEmbedder(false);
    const { baseId, sourceId } = await boot(embedder);

    await expect(
      container.resolve(KnowledgePipeline).prepare(sourceId),
    ).rejects.toMatchObject({ name: 'KnowledgeEmbedderUnavailableError' });
    // Host injection withholds everything that is not `reranked`.
    expect(await search(baseId)).toMatchObject({ confidence: 'not-reranked' });
    expect(embedder.embed).not.toHaveBeenCalled();
    expect(hostedRouter).not.toHaveBeenCalled();
  });

  it('stays absent without a SQLite connection', () => {
    expect(compose).not.toThrow();
    expect(container.resolve(KNOWLEDGE_SEARCH_TOKEN)).toBeInstanceOf(
      NullKnowledgeSearch,
    );
    expect(
      container.resolve(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_PROJECT_BINDING),
    ).toBeInstanceOf(NullKnowledgeProjectBinding);
    expect(
      container.resolve(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_GATE),
    ).toBeInstanceOf(NullKnowledgeDecisionGate);
    expect(container.isRegistered(KnowledgeStore, true)).toBe(false);
  });

  describe('session end', () => {
    let registry: SessionEndCallbackRegistry;

    beforeEach(() => {
      container.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {});
      registry = new SessionEndCallbackRegistry(logger as unknown as Logger);
    });

    function endSession(): void {
      registry.notifyAll({ sessionId: 's1', workspaceRoot: 'project' });
    }

    it('forgets the ended session until it is disposed', () => {
      const forgetSession = jest.fn();
      container.registerInstance(
        SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY,
        registry,
      );
      container.registerInstance(SDK_TOKENS.SDK_KNOWLEDGE_PROMPT_INJECTOR, {
        forgetSession,
      });
      const dispose = compose();
      endSession();
      expect(forgetSession).toHaveBeenCalledWith('s1');
      dispose();
      endSession();
      expect(forgetSession).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['not registered', false],
      ['declined by its factory', true],
    ])('ignores an injector that is %s', (_label, registered) => {
      container.registerInstance(
        SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY,
        registry,
      );
      if (registered) {
        container.register(SDK_TOKENS.SDK_KNOWLEDGE_PROMPT_INJECTOR, {
          useFactory: () => undefined,
        });
      }
      compose();
      endSession();
      // The registry catches a throwing subscriber and logs it here.
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('does not throw without a session-end registry', () => {
      expect(compose).not.toThrow();
    });
  });

  describe('renderer sinks', () => {
    function composeWithManager(
      broadcastMessage: jest.Mock,
    ): IKnowledgeInjectionSink & IKnowledgeProgressSink {
      container.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
        get db(): SqliteDatabase {
          throw new Error('database is not open');
        },
      });
      container.registerInstance(TOKENS.WEBVIEW_MANAGER, { broadcastMessage });
      compose();
      return container.resolve<
        IKnowledgeInjectionSink & IKnowledgeProgressSink
      >(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_INJECTION_SINK);
    }

    it('pushes a redacted injection and a progress tick under their own message types', () => {
      const broadcastMessage = jest.fn(async () => undefined);
      const sink = composeWithManager(broadcastMessage);
      const injected = {
        sessionId: 's1',
        baseId: 'b1',
        decisionArea: 'authentication',
        toolName: 'AskUserQuestion',
        tokenCount: 10,
        injectedAt: 1,
        passages: [
          {
            chunkId: 'c1',
            conceptSlug: 'auth',
            heading: 'Sessions',
            excerpt: 'See /private/notes/auth.md for more',
            score: 0.5,
            vendors: [],
            classes: ['managed auth'],
            citation: {
              kind: 'document',
              documentId: 'd1',
              chunkId: 'c1',
              sourceId: 's',
              title: 'Auth',
              url: 'https://user:secret@example.test/auth',
              relativePath: '/private/notes/auth.md',
              anchor: 'sessions',
              sectionPath: 'Auth',
              docDate: null,
              docVersion: null,
              origin: 'user-authored',
              extractedAt: 2,
            },
          },
        ],
      } as never;
      const tick = { runId: 'r1', sourceId: 'a', stage: 'embed' } as never;
      sink.publish(injected);
      sink.publish(tick);
      const [firstType, wire] = broadcastMessage.mock.calls[0] as unknown as [
        string,
        {
          passages: {
            excerpt: string;
            citation: Record<string, unknown>;
          }[];
        },
      ];
      expect(firstType).toBe(MESSAGE_TYPES.KNOWLEDGE_INJECTED);
      // The wire citation has the fields the strip reads, never the raw ones.
      expect(wire.passages[0].citation).toMatchObject({
        relativePath: 'auth.md',
        url: null,
        anchor: 'sessions',
        startLine: null,
        endLine: null,
      });
      expect(wire.passages[0].citation).not.toHaveProperty('documentId');
      expect(wire.passages[0].excerpt).toBe('See [path] for more');
      expect(JSON.stringify(wire)).not.toContain('/private');
      expect(broadcastMessage).toHaveBeenNthCalledWith(
        2,
        MESSAGE_TYPES.KNOWLEDGE_PROGRESS,
        tick,
      );
    });

    it('drops a failed push without throwing', async () => {
      const sink = composeWithManager(
        jest.fn(async () => {
          throw new Error('window gone');
        }),
      );
      expect(() =>
        sink.publish({ sessionId: 's1', passages: [] } as never),
      ).not.toThrow();
      await new Promise((resolve) => setImmediate(resolve));
      expect(logger.warn).toHaveBeenCalledWith(
        '[Electron DI] Knowledge push dropped',
        expect.objectContaining({ type: MESSAGE_TYPES.KNOWLEDGE_INJECTED }),
      );
    });
  });

  it('is called in phase 2 after the SDK and memory-curator registrations', () => {
    const source = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    const call = source.indexOf(
      'registerKnowledgeComposition(container, logger);',
    );
    for (const earlier of [
      'registerSdkServices(container, logger, {',
      'registerMemoryCuratorServices(container, logger);',
    ]) {
      const at = source.indexOf(earlier);
      expect(at).toBeGreaterThan(-1);
      expect(call).toBeGreaterThan(at);
    }
  });
});
