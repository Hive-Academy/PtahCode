import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from '../testing/memory-ownership.fixture';
import {
  authorize,
  configure,
  selectedRoute,
} from './workspace-embedding-settings';
import { EmbeddingProviderRouter } from './embedding-provider-router';
import { type EmbeddingTransport } from './embedding-http';
import {
  pendingWorkspacePage,
  workspaceProgress,
  queueWorkspaceVectors,
} from './workspace-vector-targets';
import { textHash } from '../code-vector-keys';
import { MemorySearchService } from '../memory-search.service';
import { MemoryStore } from '../memory.store';
import { ObservationQueueStore } from '../observation-queue.store';
import { CodeSymbolStore } from '../code-symbol.store';

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
} as unknown as Logger;
const config = {
  providerId: 'openai-compat',
  endpoint: 'https://one.example',
  model: 'model',
  dimension: 32,
} as const;
let fixture: MemoryOwnershipFixture;
beforeEach(async () => {
  fixture = await createMemoryOwnershipFixture({ logger });
});
afterEach(() => fixture.close());

const local = {
  dim: 32,
  modelId: 'local-test',
  dispose: async () => undefined,
  embed: jest.fn(async () => [new Float32Array(32)]),
  rerank: jest.fn(async () => [{ id: '1', score: 1 }]),
};
const secrets = {
  getProviderKey: jest.fn(
    async (_slot: string): Promise<string | undefined> => 'test-secret',
  ),
};
const transport = jest.fn<
  ReturnType<EmbeddingTransport>,
  Parameters<EmbeddingTransport>
>();
let router: EmbeddingProviderRouter;
beforeEach(() => {
  jest.clearAllMocks();
  router = new EmbeddingProviderRouter(
    fixture.connection,
    local,
    secrets,
    transport,
  );
  transport.mockImplementation(async (_url, body) => ({
    data: (body['input'] as string[]).map((_, index) => ({
      index,
      embedding: Array(32).fill(1),
    })),
  }));
});
afterEach(() => {
  router.dispose();
  jest.useRealTimers();
});

async function drain() {
  for (let i = 0; i < 120; i++) {
    const page = pendingWorkspacePage(fixture.db, router, 'host');
    if (!page) return;
    await page();
  }
  throw new Error('Workspace did not drain');
}
function seed(root: string, id: string) {
  const { db } = fixture;
  fixture.seedMemory({ id, workspaceRoot: root });
  fixture.seedChunk({ memoryId: id, id: 'chunk' + id, text: id, ord: 0 });
  db.prepare(
    "INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,text_hash,token_count,created_at,updated_at) VALUES (?,?,'x','function','f',?,'same',?,1,1,1)",
  ).run(id, root, id, textHash('same'));
}
it('shares one verified code key across ten roots and releases the last reference on revoke', async () => {
  const { db } = fixture;
  for (let i = 0; i < 10; i++) {
    seed('/w' + i, 'm' + i);
    configure(db, '/w' + i, 0, config, true);
  }
  seed('/unauthorized', 'private');
  await drain();
  expect(
    transport.mock.calls.filter(([, body]) =>
      JSON.stringify(body).includes('same'),
    ),
  ).toHaveLength(1);
  expect(JSON.stringify(transport.mock.calls)).not.toContain('private');
  const keys = () => db.prepare('SELECT * FROM code_vector_keys').all();
  expect(keys()).toHaveLength(1);
  for (let i = 0; i < 9; i++)
    configure(db, '/w' + i, 1, { providerId: 'local' }, false);
  await drain();
  expect(keys()).toHaveLength(1);
  configure(db, '/w9', 1, { providerId: 'local' }, false);
  await drain();
  expect(keys()).toHaveLength(0);
});
it('resumes after outage and processes writes behind the cursor outside transactions', async () => {
  const { db } = fixture;
  seed('/a', 'm');
  configure(db, '/a', 0, config, true);
  const auth = authorize(db, '/a');
  if (!auth) throw new Error();
  transport.mockRejectedValueOnce(new Error('offline'));
  await expect(drain()).rejects.toThrow();
  router.dispose();
  router = new EmbeddingProviderRouter(
    fixture.connection,
    local,
    secrets,
    transport,
  );
  await drain();
  expect(workspaceProgress(db, auth).stage).toBe('ready');
  seed('/a', 'a');
  queueWorkspaceVectors(db, 'memory', ['chunka'], 'a');
  expect(workspaceProgress(db, auth).stage).not.toBe('ready');
  await drain();
  expect(workspaceProgress(db, auth).memory.done).toBe(2);
  expect(selectedRoute(db, '/a', 'memory')?.namespaceId).not.toBe(
    selectedRoute(db, '/a', 'code')?.namespaceId,
  );
});
it('fences publication during a model change', async () => {
  const { db } = fixture;
  seed('/a', 'm');
  configure(db, '/a', 0, config, true);
  transport.mockImplementationOnce(async () => {
    expect(db.inTransaction).toBe(false);
    configure(db, '/a', 1, { ...config, model: 'other' }, false);
    return { data: [{ index: 0, embedding: Array(32).fill(1) }] };
  });
  await expect(drain()).rejects.toThrow();
  await drain();
  expect(transport).toHaveBeenCalledTimes(1);
  expect(selectedRoute(db, '/a', 'memory')).toBeNull();
});

it('searches both scoped tables directly without a local index', async () => {
  const { db, connection } = fixture;
  seed('/a', 'ma');
  seed('/b', 'mb');
  configure(db, '/a', 0, config, true);
  await drain();
  const vec = { available: true };
  const store = new MemoryStore(logger, connection, local, vec);
  const memory = new MemorySearchService(
    logger,
    connection,
    local,
    store,
    new ObservationQueueStore(logger, connection),
    vec,
    undefined,
    null,
    router,
  );
  const code = new CodeSymbolStore(
    logger,
    connection,
    local,
    vec,
    null,
    router,
  );
  transport.mockClear();
  const partition = { kind: 'workspace' as const, root: '/a' };
  await memory.searchRich('unmatched', 5, '/b', undefined, partition);
  await memory.searchIndex(
    { query: 'unmatched', workspaceRoot: '/b' },
    partition,
  );
  expect(transport).not.toHaveBeenCalled();
  const memories = await memory.searchRich('unmatched', 5, '/a');
  expect(memories.bm25Only).toBe(false);
  expect(memories.hits.map((hit) => hit.memory.id)).toEqual(['ma']);
  const symbols = await code.searchSymbols('unmatched', 5, '/a');
  expect(symbols.bm25Only).toBe(false);
  expect(symbols.hits).toHaveLength(1);
  expect(local.embed).not.toHaveBeenCalled();
});

it('sends each workspace’s memory and code only to its chosen endpoint during catch-up', async () => {
  const { db } = fixture;
  const roots = ['/a', '/b'];
  for (const root of roots) {
    const id = 'memory' + root;
    seed(root, id);
    const code = 'code' + root;
    db.prepare('UPDATE code_symbols SET text=?,text_hash=? WHERE id=?').run(
      code,
      textHash(code),
      id,
    );
    configure(
      db,
      root,
      0,
      { ...config, endpoint: 'https://' + root.slice(1) + '.example' },
      true,
    );
  }
  await drain();
  for (const root of roots) {
    const endpoint = authorize(db, root)?.config.endpoint;
    const texts = transport.mock.calls
      .filter(([url]) => url === endpoint)
      .flatMap(([, body]) => body['input']);
    expect(texts).toEqual(['memory' + root, 'code' + root]);
  }
});
