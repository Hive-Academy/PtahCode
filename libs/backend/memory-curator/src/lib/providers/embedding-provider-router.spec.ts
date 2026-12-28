import 'reflect-metadata';
import { symlinkSync } from 'node:fs';
import { MemorySearchService } from '../memory-search.service';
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
import {
  VectorIndexRegistry,
  VectorIndexSchemaService,
} from '@ptah-extension/persistence-sqlite';
import { localSpace } from '../scoped-vector-search';
import { EmbeddingProviderRouter } from './embedding-provider-router';
import { EmbeddingHttpError, type EmbeddingTransport } from './embedding-http';
import { SearchWorkerHostCalls } from '../search-worker-host-calls';
import { HostBridgeEmbedder } from '../search-worker-host-embedder';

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

beforeEach(() => {
  const { db } = fixture;
  const schema = new VectorIndexSchemaService(db);
  for (const kind of ['memory', 'code'] as const)
    schema.ensure(localSpace(local), kind);
});
function select(root = folder('a'), endpoint = config.endpoint as string) {
  const { db } = fixture;
  configure(db, root, 0, { ...config, endpoint }, true);
  return publishSelection(root);
}
function publishSelection(root: string) {
  const { db } = fixture;
  const auth = authorize(db, root);
  if (!auth) throw new Error('No authorization');
  const registry = new VectorIndexRegistry(db);
  for (const kind of ['memory', 'code'] as const) {
    const schema = new VectorIndexSchemaService(db);
    schema.ensure(auth.space, kind);
    const route = schema.lookup(auth.space, kind, auth.revision);
    const lease = route && registry.claim(route, 'test', 30000, root);
    if (!lease) throw new Error('Missing test lease');
    const ready = registry.publish(
      lease,
      { stage: 'ready', cursor: null, completed: 0, total: 0 },
      () => true,
    );
    if (!ready) throw new Error('Missing test job');
    registry.release(ready);
  }
  return auth;
}
it('uses the source job for alias cache versions and vector coverage', async () => {
  const { root } = select();
  const alias = root + '-alias';
  symlinkSync(root, alias, 'junction');
  const service = new MemorySearchService(
    logger,
    fixture.connection,
    local,
    {} as never,
    {} as never,
    { available: true },
    undefined,
    null,
    router,
  );
  const source = service['indexVersion'](true, root);
  expect(source).toContain('ready');
  expect(service['indexVersion'](true, alias)).toEqual(source);
  await expect(
    service['vecSearchInner'](
      'needle',
      5,
      { kind: 'unowned', root: alias },
      performance.now() + 5000,
    ),
  ).resolves.toMatchObject({ degraded: false, partial: false });
});
it('keeps missing, unknown, unconsented and all-root queries local', async () => {
  configure(fixture.db, folder('a'), 0, config, false);
  for (const root of [undefined, folder('a'), folder('b'), ''])
    await router.query(root, 'code', 'query');
  expect(transport).not.toHaveBeenCalled();
  expect(secrets.getProviderKey).not.toHaveBeenCalled();
});
it('routes equal-width requests independently and resolves only the matching slot', async () => {
  const a = select(),
    b = select(folder('b'), 'https://two.example');
  const [first, second] = await Promise.all([
    router.query(folder('a'), 'code', 'a'),
    router.query(folder('b'), 'code', 'b'),
  ]);
  expect(first.route.namespaceId).not.toBe(second.route.namespaceId);
  expect(
    transport.mock.calls.map(([url, body]) => [url, body['input']]),
  ).toEqual([
    [a.config.endpoint, ['a']],
    [b.config.endpoint, ['b']],
  ]);
  expect(secrets.getProviderKey.mock.calls).toEqual([[a.slot], [b.slot]]);
});
it.each(['offline', 'missing', '401', '429', 'malformed', 'timeout'])(
  'returns the actual local route within the original deadline on %s',
  async (reason) => {
    select();
    jest.useFakeTimers();
    if (reason === 'missing')
      secrets.getProviderKey.mockResolvedValueOnce(undefined);
    else if (reason === 'timeout')
      transport.mockImplementationOnce(() => new Promise(() => undefined));
    else if (reason === 'malformed') transport.mockResolvedValueOnce({});
    else
      transport.mockRejectedValueOnce(
        reason === 'offline'
          ? new Error('test-secret')
          : new EmbeddingHttpError(Number(reason)),
      );
    const deadline = performance.now() + 3000;
    const pending = router.query(folder('a'), 'code', 'needle', deadline);
    await jest.advanceTimersByTimeAsync(1801);
    const result = await pending;
    expect(result.degraded).toBe(true);
    expect(result.route.selectionRevision).toBe(0);
    expect(local.embed).toHaveBeenCalledWith(['needle'], {
      inputType: 'query',
      deadlineMs: deadline,
    });
    expect(transport).toHaveBeenCalledTimes(reason === 'missing' ? 0 : 1);
  },
);
it('reserves local time and fences revocation while credentials are pending', async () => {
  select();
  await router.query(folder('a'), 'code', 'short', performance.now() + 1100);
  secrets.getProviderKey.mockImplementationOnce(async () => {
    configure(fixture.db, folder('a'), 1, { providerId: 'local' }, false);
    return 'test-secret';
  });
  expect((await router.query(folder('a'), 'code', 'revoked')).degraded).toBe(
    true,
  );
  expect(transport).not.toHaveBeenCalled();
});
it('returns local fallback metadata through the bridge without secrets', async () => {
  select();
  const parent = {
    kind: 'symbols' as const,
    workspaceRoot: folder('a'),
    query: 'needle',
    topK: 4,
    id: 1,
  };
  const host = new SearchWorkerHostCalls(local, logger);
  const wire: unknown[] = [];
  const bridge = new HostBridgeEmbedder({
    modelId: local.modelId,
    dim: 32,
    canRerank: true,
    lookup: () => selectedRoute(fixture.db, folder('a'), 'code'),
    post: (message) => {
      if (message.kind !== 'embed') throw new Error();
      wire.push(message);
      void host.answer(message, parent).then((reply) => {
        wire.push(reply);
        bridge.settle(reply);
      });
    },
  });
  transport.mockRejectedValueOnce(new Error('test-secret'));
  const answer = await bridge.withRequest(parent, () =>
    bridge.query(folder('a'), 'code', 'needle'),
  );
  expect(answer).toMatchObject({
    degraded: true,
    route: { selectionRevision: 0 },
  });
  expect(local.embed).toHaveBeenCalledWith(['needle'], {
    inputType: 'query',
    deadlineMs: undefined,
  });
  expect(JSON.stringify(wire)).not.toContain('test-secret');
  await bridge.dispose();
});
it('keeps mixed or forged rerank excerpts local', async () => {
  const { db } = fixture;
  configure(
    db,
    folder('a'),
    0,
    {
      ...config,
      providerId: 'voyage',
      endpoint: 'https://api.voyageai.com',
      rerankModel: 'rank',
    },
    true,
  );
  const candidates = [folder('a'), folder('b')].map((workspaceRoot, i) => {
    fixture.seedMemory({ id: 'm' + i, workspaceRoot });
    fixture.seedChunk({
      id: 'c' + i,
      memoryId: 'm' + i,
      text: workspaceRoot,
      ord: 0,
    });
    const row = db
      .prepare('SELECT rowid FROM memory_chunks WHERE id=?')
      .get('c' + i) as { rowid: number };
    return { id: String(row.rowid), text: workspaceRoot };
  });
  const ranker = router.reranker({ kind: 'unowned', root: folder('a') });
  await ranker?.rerank('q', candidates, 1);
  expect(local.rerank).toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it('reranks only verified text and retries the identical set locally on failure', async () => {
  const { db } = fixture;
  configure(
    db,
    folder('a'),
    0,
    {
      ...config,
      providerId: 'voyage',
      endpoint: 'https://api.voyageai.com',
      rerankModel: 'rank',
    },
    true,
  );
  fixture.seedMemory({ id: 'ma', workspaceRoot: folder('a') });
  fixture.seedChunk({ id: 'ca', memoryId: 'ma', text: 'excerpt', ord: 0 });
  const row = db
    .prepare("SELECT rowid FROM memory_chunks WHERE id='ca'")
    .get() as { rowid: number };
  const candidates = [{ id: String(row.rowid), text: 'excerpt' }];
  const ranker = router.reranker({ kind: 'unowned', root: folder('a') });
  transport.mockRejectedValueOnce(new EmbeddingHttpError(429));
  const deadline = performance.now() + 4500;
  await ranker?.rerank('q', candidates, 1, deadline);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(local.rerank).toHaveBeenCalledWith('q', candidates, 1, deadline);
  expect(ranker).toHaveProperty('degraded', true);
});

it('aborts dispatched calls on revoke and returns the local route', async () => {
  select();
  let begin!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>((resolve) => {
    begin = resolve;
  });
  transport.mockImplementationOnce(
    (_url, _body, _key, signal) => new Promise(() => begin(signal)),
  );
  const pending = router.query(folder('a'), 'code', 'waiting');
  const signal = await started;
  configure(fixture.db, folder('a'), 1, { providerId: 'local' }, false);
  router.invalidate(folder('a'));
  expect(signal.aborted).toBe(true);
  expect((await pending).route.selectionRevision).toBe(0);
});

it('uses local search until this workspace has coverage in a shared space', async () => {
  select(folder('a'));
  configure(fixture.db, folder('b'), 0, config, true);
  const result = await router.query(folder('b'), 'code', 'not indexed yet');
  expect(result.route.selectionRevision).toBe(0);
  expect(transport).not.toHaveBeenCalled();
});

const modes = ['native', 'embedding only', 'fallback', 'ranking fallback'];
it.each(modes)('checks worker reranking for %s', async (mode) => {
  const { db } = fixture;
  const root = folder('a');
  configure(
    db,
    root,
    0,
    {
      ...config,
      providerId: 'voyage',
      endpoint: 'https://api.voyageai.com',
      ...(mode === 'embedding only' ? {} : { rerankModel: 'rank' }),
    },
    true,
  );
  publishSelection(root);
  fixture.seedMemory({ id: 'ma', workspaceRoot: root });
  fixture.seedChunk({ id: 'ca', memoryId: 'ma', text: 'excerpt', ord: 0 });
  const row = db
    .prepare("SELECT rowid FROM memory_chunks WHERE id='ca'")
    .get() as { rowid: number };
  const candidate = { id: String(row.rowid), text: 'excerpt' };
  router.dispose();
  const embedder = { ...local, canRerank: mode === 'ranking fallback' };
  router = new EmbeddingProviderRouter(
    fixture.connection,
    embedder,
    secrets,
    transport,
  );
  const host = new SearchWorkerHostCalls(embedder, logger);
  const parent = {
    kind: 'memory' as const,
    id: 1,
    query: 'needle',
    workspaceRoot: root,
    topK: 1,
  };
  const partition = { kind: 'unowned' as const, root };
  const route = selectedRoute(db, root, 'memory');
  const bridge = new HostBridgeEmbedder({
    modelId: local.modelId,
    dim: 32,
    canRerank: embedder.canRerank,
    lookup: () => route,
    post: (message) => {
      if (message.kind === 'embed' || message.kind === 'rerank')
        void host
          .answer(message, parent, undefined, JSON.stringify(route))
          .then((reply) => bridge.settle(reply));
    },
  });
  await bridge.withRequest(parent, async () => {
    if (mode === 'fallback')
      transport.mockRejectedValueOnce(new Error('offline'));
    const response = await bridge.query(partition, 'memory', 'needle');
    expect(response.degraded).toBe(mode === 'fallback');
    if (mode === 'ranking fallback') {
      transport.mockRejectedValueOnce(new Error('offline'));
      await bridge
        .reranker(partition)
        ?.rerank('needle', [candidate], 1, performance.now() + 4500);
      expect(local.rerank).toHaveBeenCalledWith(
        'needle',
        [candidate],
        1,
        undefined,
      );
      return;
    }
    if (mode !== 'native') {
      expect(bridge.reranker(partition)).toBeNull();
      return;
    }
    transport.mockResolvedValueOnce({
      data: [{ index: 0, relevance_score: 0.75 }],
    });
    const ranker = bridge.reranker(partition);
    expect(
      await ranker?.rerank('needle', [candidate], 1, performance.now() + 4500),
    ).toEqual([{ id: candidate.id, score: 0.75 }]);
  });
  if (mode !== 'ranking fallback') expect(local.rerank).not.toHaveBeenCalled();
  await bridge.dispose();
});
