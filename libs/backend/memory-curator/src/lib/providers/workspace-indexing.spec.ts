import 'reflect-metadata';
import { renameSync, mkdirSync } from 'node:fs';
import { VectorIndexRegistry } from '@ptah-extension/persistence-sqlite';
import { embeddingDirectories } from '../testing/embedding-directories.fixture';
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

const folder = embeddingDirectories(() => fixture.dbPath);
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
it.each([1, 2])(
  'fences old jobs at revision %i after a move and path reuse',
  async (revision) => {
    const { db } = fixture;
    const root = folder('reuse');
    for (let i = 0; i < revision; i++) configure(db, root, i, config, true);
    await drain();
    renameSync(root, root + '-moved');
    expect(configure(db, root + '-moved', revision, config, true)).toBe(true);
    mkdirSync(root);
    expect(configure(db, root, 0, config, true)).toBe(true);
    expect(selectedRoute(db, root, 'memory')).toBeNull();
    await drain();
    expect(
      selectedRoute(db, root, 'memory')?.selectionRevision,
    ).toBeGreaterThan(revision);
  },
);
it('restarts a retiring job before the first textual chunk ID', async () => {
  const { db } = fixture;
  const root = folder('retire');
  fixture.seedMemory({ id: 'm', workspaceRoot: root });
  fixture.seedChunk({ id: '001', memoryId: 'm', ord: 0, text: 'restore' });
  configure(db, root, 0, config, true);
  await drain();
  renameSync(root, root + '-away');
  await pendingWorkspacePage(db, router, 'host')?.();
  renameSync(root + '-away', root);
  await drain();
  expect(sent()).toEqual(['restore', 'restore']);
});
it('queues only uncovered hosted hashes on fingerprint hits', async () => {
  const { db, connection } = fixture;
  const root = folder('fp');
  seed(root, 'x');
  db.prepare(
    "INSERT INTO code_symbol_files(workspace_root,file_path,fingerprint,updated_at) VALUES(?,'x','fp',1)",
  ).run(root);
  configure(db, root, 0, config, true);
  await drain();
  const store = new CodeSymbolStore(logger, connection, local, {
    available: true,
  });
  const auth = authorize(db, root);
  if (!auth) throw new Error();
  expect(store.isFileUnchanged(root, 'x', 'fp')).toBe(true);
  expect(workspaceProgress(db, auth).stage).toBe('ready');
  db.exec('DELETE FROM code_vector_keys');
  expect(store.isFileUnchanged(root, 'x', 'fp')).toBe(true);
  expect(workspaceProgress(db, auth).stage).toBe('embedding');
});
it('shares one verified code key across ten roots and releases the last reference on revoke', async () => {
  const { db } = fixture;
  for (let i = 0; i < 10; i++) {
    seed(folder('w' + i), 'm' + i);
    configure(db, folder('w' + i), 0, config, true);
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
    configure(db, folder('w' + i), 1, { providerId: 'local' }, false);
  await drain();
  expect(keys()).toHaveLength(1);
  configure(db, folder('w9'), 1, { providerId: 'local' }, false);
  await drain();
  expect(keys()).toHaveLength(0);
});
it('resumes after outage and processes writes behind the cursor outside transactions', async () => {
  const { db } = fixture;
  seed(folder('a'), 'm');
  configure(db, folder('a'), 0, config, true);
  const auth = authorize(db, folder('a'));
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
  seed(folder('a'), 'a');
  queueWorkspaceVectors(db, 'memory', ['chunka'], 'a');
  expect(workspaceProgress(db, auth).stage).not.toBe('ready');
  await drain();
  expect(workspaceProgress(db, auth).memory.done).toBe(2);
  expect(selectedRoute(db, folder('a'), 'memory')?.namespaceId).not.toBe(
    selectedRoute(db, folder('a'), 'code')?.namespaceId,
  );
});
it('fences publication during a model change', async () => {
  const { db } = fixture;
  seed(folder('a'), 'm');
  configure(db, folder('a'), 0, config, true);
  transport.mockImplementationOnce(async () => {
    expect(db.inTransaction).toBe(false);
    configure(db, folder('a'), 1, { ...config, model: 'other' }, false);
    return { data: [{ index: 0, embedding: Array(32).fill(1) }] };
  });
  await expect(drain()).rejects.toThrow();
  await drain();
  expect(transport).toHaveBeenCalledTimes(1);
  expect(selectedRoute(db, folder('a'), 'memory')).toBeNull();
});

it('searches both scoped tables directly without a local index', async () => {
  const { db, connection } = fixture;
  seed(folder('a'), 'ma');
  seed(folder('b'), 'mb');
  configure(db, folder('a'), 0, config, true);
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
  const partition = { kind: 'workspace' as const, root: folder('a') };
  await memory.searchRich('unmatched', 5, folder('b'), undefined, partition);
  await memory.searchIndex(
    { query: 'unmatched', workspaceRoot: folder('b') },
    partition,
  );
  expect(transport).not.toHaveBeenCalled();
  const memories = await memory.searchRich('unmatched', 5, folder('a'));
  expect(memories.bm25Only).toBe(false);
  expect(memories.hits.map((hit) => hit.memory.id)).toEqual(['ma']);
  const symbols = await code.searchSymbols('unmatched', 5, folder('a'));
  expect(symbols.bm25Only).toBe(false);
  expect(symbols.hits).toHaveLength(1);
  expect(local.embed).not.toHaveBeenCalled();
});

it('sends each workspace’s memory and code only to its chosen endpoint during catch-up', async () => {
  const { db } = fixture;
  const roots = [folder('a'), folder('b')];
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
      { ...config, endpoint: 'https://' + root.slice(-1) + '.example' },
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

function chunk(id: string, text: string, quarantineReason?: string) {
  fixture.seedMemory({ id, workspaceRoot: folder('a'), quarantineReason });
  fixture.seedChunk({ memoryId: id, id: 'chunk' + id, text, ord: 0 });
}
const sent = () =>
  transport.mock.calls.flatMap(([, body]) => body['input'] as string[]);
it('skips permanently ineligible rows and legacy hashes while finishing both indexes', async () => {
  const { db } = fixture,
    root = folder('a');
  seed(root, 'valid');
  db.exec("UPDATE code_symbols SET text_hash='legacy' WHERE id='valid'");
  chunk('empty', '');
  chunk('large', 'é'.repeat(40001));
  configure(db, root, 0, config, true);
  await drain();
  expect(sent()).toEqual(['valid']);
  expect(selectedRoute(db, root, 'code')).toBeTruthy();
  expect(selectedRoute(db, root, 'memory')).toBeTruthy();
});
it('persists a paid batch before a later request fails', async () => {
  const { db } = fixture,
    root = folder('a');
  chunk('a', 'x'.repeat(80000));
  chunk('b', 'second');
  configure(db, root, 0, config, true);
  await pendingWorkspacePage(db, router, 'host')?.();
  transport.mockRejectedValueOnce(new Error('offline'));
  await expect(drain()).rejects.toThrow();
  router.invalidate(root);
  await drain();
  expect(sent().map((text) => text.length)).toEqual([80000, 6, 6]);
});
it('retains paid siblings after an in-flight edit and defers the changed page', async () => {
  const { db } = fixture,
    root = folder('a');
  chunk('a', 'first');
  chunk('b', 'other');
  configure(db, root, 0, config, true);
  transport.mockImplementationOnce(async () => {
    db.exec("UPDATE memory_chunks SET text='edited' WHERE id='chunkb'");
    return {
      data: [0, 1].map((index) => ({ index, embedding: Array(32).fill(1) })),
    };
  });
  await expect(drain()).rejects.toThrow('sources changed');
  await drain();
  expect(sent()).toEqual(['first', 'other', 'edited']);
});
it('reports failed publication to the coordinator for idle backoff', async () => {
  const { db } = fixture,
    root = folder('a');
  chunk('a', 'first');
  configure(db, root, 0, config, true);
  chunk('b', 'second');
  const spy = jest
    .spyOn(VectorIndexRegistry.prototype, 'publish')
    .mockReturnValueOnce(null);
  try {
    await expect(drain()).rejects.toThrow('publication deferred');
  } finally {
    spy.mockRestore();
  }
  db.exec("UPDATE memory_chunks SET text='edited' WHERE id='chunkb'");
  await drain();
  expect(sent()).toEqual(['first', 'second', 'edited']);
});
it('scopes code deletions and queues restored memories', async () => {
  const { db, connection } = fixture,
    root = folder('a');
  seed(folder('b'), 'unrelated');
  chunk('hidden', 'restored', 'test');
  configure(db, root, 0, config, true);
  await drain();
  const auth = authorize(db, root);
  if (!auth) throw new Error();
  const vec = { available: true };
  const code = new CodeSymbolStore(logger, connection, local, vec);
  code.purgeWorkspace(folder('b'));
  expect(workspaceProgress(db, auth).stage).toBe('ready');
  const store = new MemoryStore(logger, connection, local, vec);
  expect(store.restoreQuarantined({ ids: ['hidden'] }, root)).toEqual({
    restored: 1,
  });
  expect(workspaceProgress(db, auth).stage).toBe('embedding');
  await drain();
  expect(sent()).toEqual(['restored']);
});
