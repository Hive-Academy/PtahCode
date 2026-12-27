import 'reflect-metadata';
import * as targets from './providers/workspace-vector-targets';
import { configure, authorize } from './providers/workspace-embedding-settings';
import { EmbeddingProviderRouter } from './providers/embedding-provider-router';
import { embeddingDirectories } from './testing/embedding-directories.fixture';
import { DatabaseSync } from 'node:sqlite';
import type { StatsFs } from 'node:fs';
import { truncateSync, statSync } from 'node:fs';
import { InferenceQueue } from './embedder/inference-queue';
import { textHash } from './code-vector-keys';
import { scanCoverage } from './vector-coverage';
import { MemoryStore } from './memory.store';
import { VecStatusService } from '@ptah-extension/persistence-sqlite';
import {
  BackgroundWorkGovernor,
  type BackgroundWorkAdmission,
  type Logger,
} from '@ptah-extension/vscode-core';
import {
  VectorIndexRegistry,
  VectorIndexSchemaService,
  type Call,
  type IEmbedder,
  type VecStatusSnapshot,
} from '@ptah-extension/persistence-sqlite';
import type { ReembedProgressWire } from '@ptah-extension/shared';
import {
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';
import { ReembedCoordinator } from './reembed-coordinator';
import { localSpace } from './scoped-vector-search';

const warn = jest.fn();
const logger = {
  info: jest.fn(),
  warn,
  debug: jest.fn(),
  error: jest.fn(),
} as unknown as Logger;
let fixture: MemoryOwnershipFixture;
let coordinator: ReembedCoordinator;
const embed = jest.fn(async (texts: readonly string[], _call?: Call | number) =>
  texts.map(() => new Float32Array(32)),
);
const warmup = jest.fn(async () => undefined);
const provider: IEmbedder = {
  modelId: 'test',
  dim: 32,
  embed,
  warmup,
  dispose: async () => undefined,
};

function create(governor?: BackgroundWorkAdmission) {
  return new ReembedCoordinator(
    logger,
    fixture.connection,
    provider,
    { available: true },
    governor,
  );
}
function stage(target: ReembedProgressWire['stage']) {
  return new Promise<ReembedProgressWire>((resolve, reject) => {
    const sub = coordinator.on('change', (snapshot) => {
      if (snapshot.stage !== target && snapshot.stage !== 'failed') return;
      sub.dispose();
      if (snapshot.stage === target) resolve(snapshot);
      else reject(new Error(snapshot.reasonCode));
    });
  });
}
beforeEach(async () => {
  jest.clearAllMocks();
  fixture = await createMemoryOwnershipFixture({
    logger,
    prefix: 'ptah-reembed-',
  });
  coordinator = create();
});
afterEach(() => {
  coordinator.dispose();
  fixture.close();
});

it('boots once, publishes empty indexes and advances the wire generation on manual rebuild', async () => {
  const ready = stage('ready');
  coordinator.start();
  coordinator.start();
  expect(warmup).not.toHaveBeenCalled();
  const first = await ready;
  expect(first.memory).toEqual({ done: 0, total: 0 });
  expect(first.code).toEqual({ done: 0, total: 0 });
  expect(embed).not.toHaveBeenCalled();
  expect(warmup).toHaveBeenCalledTimes(1);
  const again = stage('ready');
  const manual = coordinator.ensure('memory', 'manual');
  expect(coordinator.ensure('memory', 'manual')).toBe(manual);
  await manual;
  expect((await again).generation).toBe(first.generation + 1);
});

it('normalizes duplicate hashes, counts reuse, and resolves local queries without a store dependency', async () => {
  for (const id of ['a', 'b']) {
    fixture.db
      .prepare(
        "INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,text_hash,token_count,created_at,updated_at) VALUES (?,?,'x','function','f','f','same',?,1,1,1)",
      )
      .run(id, id, id);
  }
  const ready = stage('ready');
  coordinator.start();
  expect((await ready).code).toEqual({ done: 1, total: 1 });
  expect(embed).toHaveBeenCalledTimes(1);
  expect(embed).toHaveBeenCalledWith(
    ['same'],
    expect.objectContaining({ inputType: 'document' }),
  );
  const result = await coordinator.query('a', 'code', 'q', 123);
  expect(result.degraded).toBe(false);
  expect(embed).toHaveBeenLastCalledWith(
    ['q'],
    expect.objectContaining({ inputType: 'query', deadlineMs: 123 }),
  );
});

function seed(size: number) {
  fixture.seedMemory({ id: 'm' });
  for (let i = 0; i < size; i++)
    fixture.seedChunk({
      id: 'chunk' + i,
      memoryId: 'm',
      text: 'text' + i,
      ord: i,
    });
}

it('rewrites a checkpointed background page on manual request', async () => {
  seed(33);
  let requested: Promise<void> | undefined;
  embed
    .mockImplementationOnce(async (texts) =>
      texts.map(() => new Float32Array(32)),
    )
    .mockImplementationOnce(async (texts) => {
      requested = coordinator.ensure('memory', 'manual');
      return texts.map(() => new Float32Array(32));
    });
  const ready = stage('ready');
  coordinator.start();
  await ready;
  await requested;
  expect(embed.mock.calls.map(([rows]) => rows.length)).toEqual([32, 1, 32, 1]);
});

it('resumes an already checkpointed full rebuild after restart', async () => {
  seed(33);
  embed
    .mockImplementationOnce(async (texts) =>
      texts.map(() => new Float32Array(32)),
    )
    .mockImplementationOnce(async (texts) => {
      coordinator.dispose();
      return texts.map(() => new Float32Array(32));
    });
  await expect(coordinator.ensure('memory', 'manual')).rejects.toThrow(
    'Rebuild stopped',
  );
  coordinator = create();
  await coordinator.ensure('memory', 'manual');
  expect(embed.mock.calls.map(([rows]) => rows.length)).toEqual([32, 1, 1]);
});
it('recounts deletions between the coverage scan and orphan pass', async () => {
  seed(1);
  let passes = 0;
  coordinator.on('change', ({ stage }) => {
    if (stage === 'embedding' && ++passes === 3)
      fixture.db.exec('DELETE FROM memory_chunks');
  });
  const ready = stage('ready');
  coordinator.start();
  expect((await ready).memory).toEqual({ done: 0, total: 0 });
});

it.each([false, true])(
  'ignores a disposed workspace page after restart (reject=%s)',
  async (reject) => {
    const router = new EmbeddingProviderRouter(fixture.connection, provider);
    coordinator = new ReembedCoordinator(
      logger,
      fixture.connection,
      provider,
      { available: true },
      null,
      null,
      router,
    );
    let entered!: () => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    let finish!: () => void;
    const page = new Promise<void>((resolve) => (finish = resolve));
    const spy = jest
      .spyOn(targets, 'pendingWorkspacePage')
      .mockReturnValue(async () => {
        entered();
        await page;
        if (reject) throw new Error('old run');
      });
    try {
      coordinator.start();
      await started;
      coordinator.dispose();
      coordinator.start(10000);
      const listener = jest.fn();
      coordinator.on('change', listener);
      finish();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(listener).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalledWith(
        '[reembed] Workspace indexing deferred',
      );
    } finally {
      spy.mockRestore();
      router.dispose();
    }
  },
);
it('resumes a failed second page, draining a write behind the cursor before ready', async () => {
  seed(33);
  const registry = new VectorIndexRegistry(fixture.db);
  embed
    .mockImplementationOnce(async (texts) =>
      texts.map(() => new Float32Array(32)),
    )
    .mockImplementationOnce(async () => {
      expect(fixture.db.inTransaction).toBe(false);
      throw new Error('ETIMEDOUT sensitive');
    });
  const failed = stage('failed');
  coordinator.start();
  const snapshot = await failed;
  expect(snapshot.reasonCode).toBe('offline');
  expect(snapshot.memory.done).toBe(32);
  expect(JSON.stringify(snapshot)).not.toContain('sensitive');
  expect(logger.warn).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ cause: 'ETIMEDOUT' }),
  );
  expect(JSON.stringify(warn.mock.calls)).not.toContain('sensitive');
  const route = new VectorIndexSchemaService(fixture.db).lookup(
    localSpace(provider),
    'memory',
  );
  if (!route) throw new Error('Expected route');
  expect(registry.job(route.namespaceId)?.leaseOwner).toBeNull();
  fixture.db
    .prepare("UPDATE memory_chunks SET text='changed' WHERE id='chunk0'")
    .run();
  registry.markDirty(route.namespaceId, {
    sourceKey: 'chunk0',
    sourceRevision: 'updated',
  });
  const ready = stage('ready');
  const retry = coordinator.retry();
  expect(coordinator.snapshot()?.stage).toBe('preparing');
  await retry;
  expect((await ready).memory).toEqual({ done: 33, total: 33 });
  expect(embed.mock.calls.slice(2).map(([texts]) => texts)).toEqual([
    ['changed'],
    ['text32'],
  ]);
  expect(registry.dirty(route.namespaceId)).toEqual([]);
});

it('waits for a competing lease and recovers after expiry', async () => {
  const route = new VectorIndexSchemaService(fixture.db).register(
    localSpace(provider),
    'memory',
  );
  const registry = new VectorIndexRegistry(fixture.db);
  expect(registry.claim(route, 'peer', 60000)).toBeTruthy();
  const waiting = stage('waiting');
  coordinator.start();
  await waiting;
  expect(warmup).not.toHaveBeenCalled();
  fixture.db.prepare('UPDATE embedding_index_jobs SET lease_expiry=0').run();
  await stage('ready');
  expect(registry.job(route.namespaceId)?.stage).toBe('ready');
});

it('admits a paced unit on governor timeout and cancels the in-flight page on shutdown', async () => {
  seed(1);
  let clear = false;
  const whenClear = jest.fn(async () => 'timeout' as const);
  coordinator = create({ isClear: () => clear, whenClear });
  const downloading = stage('downloading');
  coordinator.start();
  await downloading;
  expect(whenClear).toHaveBeenCalledWith(
    expect.objectContaining({ maxDeferMs: 5000 }),
  );
  expect(embed).not.toHaveBeenCalled();
  clear = true;
  await coordinator.retry();
  const parked = new Promise<AbortSignal | undefined>((resolve) => {
    embed.mockImplementationOnce(async (texts, call) => {
      resolve(typeof call === 'object' ? call.signal : undefined);
      return texts.map(() => new Float32Array(32));
    });
  });
  const signal = await parked;
  coordinator.dispose();
  expect(signal?.aborted).toBe(true);
  expect(
    fixture.db
      .prepare('SELECT stage,lease_owner FROM embedding_index_jobs')
      .get(),
  ).toMatchObject({ stage: 'embedding', lease_owner: null });
  expect(
    fixture.db.prepare('SELECT count(*) n FROM memory_chunks_vec_1').get(),
  ).toEqual({ n: 0 });
});

it('never schedules writer work on a query-only handle', async () => {
  fixture.db.pragma('query_only=1');
  coordinator.start();
  await expect(coordinator.ensure('memory', 'manual')).rejects.toThrow(
    'unavailable',
  );
  expect(coordinator.snapshot()).toBeUndefined();
  expect(
    fixture.db.prepare('SELECT 1 FROM embedding_index_jobs').get(),
  ).toBeUndefined();
  fixture.db.pragma('query_only=0');
});

it('restarts from committed schema, hash and vector pages without repeating inference', async () => {
  seed(33);
  fixture.db
    .exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<257)
 INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,token_count,created_at,updated_at)
 SELECT 'id'||n,'root','x','function','f','subject'||n,'same',1,1,1 FROM seq`);
  // Interrupt at the next admission after each durable transition, ignoring
  // lease renewal and reacquisition. No coordinator state survives a restart.
  const state = () =>
    JSON.stringify(
      fixture.db
        .prepare(
          `SELECT m.kind,m.schema_state,j.stage,j.cursor
 FROM embedding_index_meta m LEFT JOIN embedding_index_jobs j USING(namespace_id) ORDER BY m.kind`,
        )
        .all(),
    );
  let previous = state();
  const checkpoints: string[] = [];
  for (let restart = 0; restart < 20; restart++) {
    let interrupted!: () => void;
    const stopped = new Promise<'stopped'>((resolve) => {
      interrupted = () => resolve('stopped');
    });
    coordinator = create({
      isClear: () => state() === previous,
      whenClear: async () => {
        previous = state();
        checkpoints.push(previous);
        coordinator.dispose();
        interrupted();
        return 'timeout';
      },
    });
    const ready = stage('ready');
    coordinator.start();
    const result = await Promise.race([ready, stopped]);
    if (result !== 'stopped') {
      expect(result.memory).toEqual({ done: 33, total: 33 });
      expect(result.code).toEqual({ done: 1, total: 1 });
      expect(checkpoints.join()).toContain('"cursor":"256"');
      expect(embed.mock.calls.map(([texts]) => texts.length)).toEqual([
        32, 1, 1,
      ]);
      return;
    }
  }
  throw new Error('Rebuild did not converge');
});

it('repairs a missing physical row behind the committed cursor before ready', async () => {
  seed(33);
  embed
    .mockImplementationOnce(async (texts) =>
      texts.map(() => new Float32Array(32)),
    )
    .mockImplementationOnce(async (texts) => {
      fixture.db.exec('DELETE FROM memory_chunks_vec_1 WHERE rowid=1');
      return texts.map(() => new Float32Array(32));
    });
  await coordinator.ensure('memory', 'manual');
  expect(embed.mock.calls.map(([texts]) => texts.length)).toEqual([32, 1, 1]);
  expect(
    fixture.db.prepare('SELECT count(*) AS n FROM memory_chunks_vec_1').get(),
  ).toEqual({ n: 33 });
});

it('reserves offline namespaces, resumes on vec recovery and releases its subscription', async () => {
  let recover!: () => void;
  const dispose = jest.fn();
  const vec = {
    available: false,
    on: jest.fn(
      (_event: 'change', listener: (snapshot: VecStatusSnapshot) => void) => {
        recover = () => {
          vec.available = true;
          listener({ available: true } as VecStatusSnapshot);
        };
        return { dispose };
      },
    ),
  };
  coordinator = new ReembedCoordinator(
    logger,
    fixture.connection,
    provider,
    vec,
  );
  const offline = stage('failed');
  coordinator.start();
  expect((await offline).reasonCode).toBe('unavailable');
  expect(
    fixture.db.prepare('SELECT count(*) n FROM embedding_index_meta').get(),
  ).toEqual({ n: 2 });
  expect(warmup).not.toHaveBeenCalled();
  const ready = stage('ready');
  recover();
  await ready;
  coordinator.dispose();
  expect(dispose).toHaveBeenCalledTimes(1);
});

it('backs off without writes under a growing large WAL with a pinned reader and resumes at a stable size', async () => {
  // Pin only a relational snapshot. Loading vec0 into a second SQLite
  // implementation in this process replaces its native API dispatch table.
  let clear = false;
  coordinator = create({ isClear: () => clear, whenClear: async () => 'timeout' });
  const reader = new DatabaseSync(fixture.dbPath);
  const path = fixture.dbPath + '-wal';
  reader.exec('BEGIN; SELECT * FROM embedding_index_meta');
  const changes = () => fixture.db.prepare('SELECT total_changes() n').get();
  const clock = jest.spyOn(Date, 'now');
  try {
    const now = Date.now();
    clock.mockReturnValue(now);
    truncateSync(path, 1800 * 1024 * 1024);
    await coordinator['step']();
    const before = changes();
    const length = 1850 * 1024 * 1024;
    truncateSync(path, length);
    clock.mockReturnValue(now + 6000);
    await coordinator['step']();
    expect(coordinator.snapshot()?.reasonCode).toBe('checkpoint-pressure');
    expect(changes()).toEqual(before);
    expect(statSync(path).size).toBe(length);
    clear = true;
    await coordinator['step']();
    expect(changes()).not.toEqual(before);
    const ready = stage('ready');
    coordinator.start();
    await ready;
  } finally {
    reader.exec('ROLLBACK');
    reader.close();
    clock.mockRestore();
  }
});

it('budgets for new pages without reserving a second backup or the existing WAL', async () => {
  const filesystem = jest.requireActual<{
    statfs(path: string): Promise<StatsFs>;
  }>('node:fs/promises');
  const space = await filesystem.statfs(fixture.dbPath);
  const probe = jest.spyOn(filesystem, 'statfs');
  try {
    truncateSync(fixture.dbPath + '-wal', 1800 * 1024 * 1024);
    probe.mockResolvedValue({ ...space, bavail: 1024 * 1024, bsize: 1024 });
    await expect(
      coordinator['preflight'](fixture.db, new AbortController().signal),
    ).resolves.toBeUndefined();
    probe.mockResolvedValue({ ...space, bavail: 1 });
    await expect(
      coordinator['preflight'](fixture.db, new AbortController().signal),
    ).resolves.toBe('low-disk');
  } finally {
    probe.mockRestore();
  }
});

it('reclaims a retired table under low disk pressure without failing the preflight', async () => {
  const toReady = stage('ready');
  coordinator.start();
  await toReady;
  coordinator.dispose();
  coordinator = create({ isClear: () => false, whenClear: async () => 'timeout' });
  // A legacy pre-namespace vec0 table left behind by a retirement sweep
  // that was interrupted (e.g. by a restart).
  fixture.db.exec(
    'CREATE VIRTUAL TABLE memory_chunks_vec USING vec0(embedding FLOAT[32])',
  );
  expect(
    new VectorIndexSchemaService(fixture.db).hasRetiredTables(),
  ).toBe(true);
  const filesystem = jest.requireActual<{
    statfs(path: string): Promise<StatsFs>;
  }>('node:fs/promises');
  const space = await filesystem.statfs(fixture.dbPath);
  const probe = jest
    .spyOn(filesystem, 'statfs')
    .mockResolvedValue({ ...space, bavail: 1, bsize: 1 });
  try {
    const retiring = stage('retiring');
    await Promise.all([coordinator['step'](), retiring]);
    expect(probe).not.toHaveBeenCalled();
    expect(
      new VectorIndexSchemaService(fixture.db).hasRetiredTables(),
    ).toBe(false);
  } finally {
    probe.mockRestore();
  }
});

it('does not register or claim a namespace while pressure persists before acquisition', async () => {
  const path = fixture.dbPath + '-wal';
  const signal = new AbortController().signal;
  truncateSync(path, 1800 * 1024 * 1024);
  await coordinator['preflight'](fixture.db, signal);
  const changes = () => fixture.db.prepare('SELECT total_changes() n').get();
  const initial = changes();
  for (const size of [1850, 1900]) {
    truncateSync(path, size * 1024 * 1024);
    await coordinator['step']();
    expect(coordinator.snapshot()?.reasonCode).toBe('checkpoint-pressure');
    expect(changes()).toEqual(initial);
  }
  await coordinator['step']();
  expect(warmup).toHaveBeenCalledTimes(1);
});

it('does not claim or download when vec migrations are pending', async () => {
  fixture.db.exec('INSERT INTO schema_migrations_vec_pending VALUES(13)');
  await coordinator['step']();
  expect(coordinator.snapshot()?.reasonCode).toBe('unavailable');
  expect(warmup).not.toHaveBeenCalled();
  expect(
    fixture.db.prepare('SELECT 1 FROM embedding_index_jobs').get(),
  ).toBeUndefined();
});

it('renews across a cold download and classifies a failed fetch as offline', async () => {
  jest.useFakeTimers();
  try {
    const registry = new VectorIndexRegistry(fixture.db);
    const route = new VectorIndexSchemaService(fixture.db).register(
      localSpace(provider),
      'memory',
    );
    warmup.mockImplementationOnce(async () => {
      jest.advanceTimersByTime(160000);
      expect(registry.claim(route, 'peer', 60000)).toBeNull();
      throw new Error('fetch failed');
    });
    await coordinator['run']();
    expect(coordinator.snapshot()?.reasonCode).toBe('offline');
    expect(registry.job(route.namespaceId)?.leaseOwner).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

it.each(['SQLITE_BUSY_SNAPSHOT', 'SQLITE_LOCKED_SHAREDCACHE'])(
  'backs off for %s even with an opaque message',
  async (code) => {
    warmup.mockRejectedValueOnce(
      Object.assign(new Error('contention'), { code }),
    );
    await coordinator['run']();
    expect(coordinator.snapshot()).toMatchObject({
      stage: 'waiting',
      reasonCode: 'busy',
    });
  },
);

it('restarts after workspace close and removes orphan vectors before manual success', async () => {
  seed(1);
  const ready = stage('ready');
  coordinator.start();
  await ready;
  coordinator.dispose();
  coordinator.start();
  const add = fixture.db.prepare(
    'INSERT INTO memory_chunks_vec_1(rowid,embedding) VALUES(?,?)',
  );
  for (let i = 2; i < 36; i++)
    add.run(BigInt(i), Buffer.alloc(provider.dim * 4));
  await coordinator.ensure('memory', 'manual');
  expect(
    fixture.db.prepare('SELECT count(*) n FROM memory_chunks_vec_1').get(),
  ).toEqual({ n: 1 });
  await coordinator.query(undefined, 'code', 'after');
  expect(embed.mock.calls.at(-1)?.[1]).not.toHaveProperty('signal');
});

it('keeps inline memory writes ready and embeds deferred writes once', async () => {
  const ready = stage('ready');
  coordinator.start();
  await ready;
  const store = new MemoryStore(
    logger,
    fixture.connection,
    provider,
    new VecStatusService(logger, fixture.connection),
  );
  const insert = () =>
    store.insertMemoryWithChunks(
      { tier: 'core', kind: 'fact', content: 'body', workspaceRoot: '/ws' },
      [{ ord: 0, text: 'body', tokenCount: 1 }],
    );
  await insert();
  const job = () =>
    fixture.db
      .prepare(
        "SELECT stage FROM embedding_index_jobs JOIN embedding_index_meta USING(namespace_id) WHERE kind='memory'",
      )
      .get();
  expect(job()).toEqual({ stage: 'ready' });
  expect(embed).toHaveBeenCalledTimes(1);
  embed.mockResolvedValueOnce([]);
  await insert();
  expect(job()).toEqual({ stage: 'dirty' });
  const again = stage('ready');
  await coordinator.retry();
  await again;
  expect(embed).toHaveBeenCalledTimes(3);
});

it('repairs a legacy hash introduced after installation before inference', async () => {
  const ready = stage('ready');
  coordinator.start();
  await ready;
  const root = embeddingDirectories(() => fixture.dbPath)('repair');
  const db = fixture.db;
  configure(
    db,
    root,
    0,
    {
      providerId: 'openai-compat',
      endpoint: 'https://one.example',
      dimension: 32,
      model: 'm',
    },
    true,
  );
  const auth = authorize(db, root);
  if (!auth) throw new Error();
  const hosted = new VectorIndexSchemaService(db).register(
    auth.space,
    'code',
    auth.revision,
  );
  fixture.db.exec(
    "INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,text_hash,token_count,created_at,updated_at) VALUES('late','root','x','function','f','f','fresh','legacy',1,1,1)",
  );
  db.prepare('UPDATE code_symbols SET workspace_root=?').run(root);
  const route = new VectorIndexSchemaService(fixture.db).lookup(
    localSpace(provider),
    'code',
  );
  if (!route) throw new Error('missing code route');
  new VectorIndexRegistry(fixture.db).markDirty(route.namespaceId, {
    sourceKey: 'legacy',
    sourceRevision: 'old',
  });
  const again = stage('ready');
  await coordinator.retry();
  await again;
  expect(new VectorIndexRegistry(db).dirty(hosted.namespaceId, root)).toEqual([
    expect.objectContaining({
      sourceKey: expect.stringMatching(/^[a-f0-9]{64}$/),
    }),
  ]);
  expect(embed).toHaveBeenCalledTimes(1);
  expect(
    fixture.db.prepare('SELECT length(text_hash) n FROM code_symbols').get(),
  ).toEqual({ n: 64 });
});

function seedCoverage() {
  const { db } = fixture;
  const schema = new VectorIndexSchemaService(db);
  const memory = schema.ensure(localSpace(provider), 'memory');
  const code = schema.ensure(localSpace(provider), 'code');
  if (!memory || !code) throw new Error('Missing namespace');
  db.transaction(() => {
    seed(513);
    const insert = db.prepare(
      `INSERT INTO ${memory.table}(rowid,embedding) VALUES (?,?)`,
    );
    for (let i = 1; i <= 514; i++) {
      if (i !== 512) insert.run(BigInt(i), Buffer.alloc(128));
    }
    db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<1026)
      INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,text_hash,token_count,created_at,updated_at)
      SELECT 'id'||n,'root','x','function','f','subject'||n,'same',printf('%04d', n%513),1,1,1 FROM seq`);
    db.prepare(
      "INSERT INTO code_vector_keys(namespace_id,text_hash) VALUES (?,'unused')",
    ).run(code.namespaceId);
  })();
  return { memory, code };
}

it('pages counts and gaps across repeated hashes, covered pages and late orphans', () => {
  const { memory, code } = seedCoverage();
  const { db } = fixture;
  for (const kind of ['memory', 'code'] as const) {
    const count = scanCoverage(db, kind);
    expect(count.next()).toEqual({ done: false, value: [] });
    expect(db.inTransaction).toBe(false);
    expect(count.next()).toEqual({ done: false, value: [] });
    expect(count.next()).toEqual({ done: true, value: 513 });
  }
  const coverage = scanCoverage(db, 'memory', memory);
  expect(coverage.next()).toEqual({ done: false, value: [] });
  expect([...coverage].flat()).toEqual(['chunk511', 514]);
  const gaps = [...scanCoverage(db, 'code', code)];
  expect(gaps.every((page) => page.length <= 32)).toBe(true);
  expect(gaps.flat()).toHaveLength(514);
  expect(gaps.flat().at(-1)).toBe('unused');
});

it('returns to the governor between retirement batches and defers after a lost lease', async () => {
  const { db } = fixture;
  const schema = new VectorIndexSchemaService(db);
  const space = localSpace(provider);
  const handle = schema.ensure(space, 'memory');
  if (!handle) throw new Error('Missing namespace');
  const insert = db.prepare(
    'INSERT INTO code_symbols_vec(rowid,embedding) VALUES (?,?)',
  );
  db.transaction(() => {
    for (let i = 1; i <= 2048; i++)
      insert.run(BigInt(i), Buffer.alloc(384 * 4));
  })();
  db.exec('DROP TABLE memory_chunks_vec');
  const isClear = jest.fn(() => true);
  coordinator = create({ isClear, whenClear: async () => 'timeout' });
  await coordinator['step']();
  await coordinator['step']();
  const remaining = () =>
    db.prepare('SELECT count(*) n FROM code_symbols_vec_rowids').get();
  const afterFirst = remaining() as { n: number };
  expect(afterFirst.n).toBeGreaterThanOrEqual(1920);
  expect(afterFirst.n).toBeLessThan(2048);
  db.exec('UPDATE embedding_index_jobs SET lease_expiry=0');
  await coordinator['step']();
  expect(coordinator.snapshot()).toMatchObject({
    stage: 'waiting',
    reasonCode: 'busy',
  });
  expect(remaining()).toEqual(afterFirst);
  await coordinator['step']();
  expect((remaining() as { n: number }).n).toBeLessThan(afterFirst.n);
  expect(isClear).toHaveBeenCalledTimes(4);
});

describe('paced scheduler', () => {
  let governor: BackgroundWorkGovernor;
  let busy: boolean;
  let notify: () => void;
  let registry: VectorIndexRegistry;

  beforeEach(() => {
    jest.useFakeTimers();
    governor = new BackgroundWorkGovernor(logger);
    busy = true;
    governor.addForegroundSource({
      isForegroundBusy: () => busy,
      onForegroundChange(listener) {
        notify = listener;
        return () => undefined;
      },
    });
    registry = new VectorIndexRegistry(fixture.db);
    coordinator = new ReembedCoordinator(
      logger,
      { db: fixture.db, dbPath: ':memory:', isOpen: true },
      provider,
      { available: true },
      governor,
    );
  });

  afterEach(() => {
    governor.dispose();
    jest.useRealTimers();
  });

  async function until(done: () => boolean) {
    for (let i = 0; i < 150 && !done(); i++)
      await jest.advanceTimersToNextTimerAsync();
    expect(done()).toBe(true);
  }

  const ready = () => coordinator.snapshot()?.stage === 'ready';

  it('finishes both multi-page scans under permanent load and retains repair leases', async () => {
    const { memory, code } = seedCoverage();
    const wait = jest.spyOn(governor, 'whenClear');
    const job = () => registry.job(memory.namespaceId);
    coordinator.start();
    await until(() => !!coordinator['active']?.count);
    expect(registry.claim(memory, 'peer', 60000)).toBeNull();
    const owner = job()?.leaseOwner;
    await until(() => job()?.completed === 32);
    const first = Date.now();
    await until(() => job()?.completed === 96);
    expect(Date.now() - first).toBe(500);
    expect(job()?.leaseOwner).toBe(owner);
    fixture.db.exec(`DELETE FROM ${memory.table} WHERE rowid=1`);
    await until(() => !!coordinator['active']?.coverage);
    await until(() =>
      embed.mock.calls.some(([texts]) => texts.includes('text0')),
    );
    expect(registry.claim(memory, 'peer', 60000)).toBeNull();
    await until(ready);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(coordinator.snapshot()?.memory).toEqual({ done: 513, total: 513 });
    expect(registry.job(code.namespaceId)?.stage).toBe('ready');
    expect(registry.dirty(code.namespaceId)).toEqual([]);
    expect(
      fixture.db
        .prepare(`SELECT count(*) n FROM ${memory.table} WHERE rowid<=513`)
        .get(),
    ).toEqual({ n: 513 });
    expect(
      fixture.db.prepare(`SELECT 1 FROM ${memory.table} WHERE rowid=514`).get(),
    ).toBeUndefined();
  });

  it('finishes empty indexes and settles a standalone manual rebuild', async () => {
    coordinator.start();
    await until(ready);
    coordinator.dispose();
    coordinator = new ReembedCoordinator(
      logger,
      { db: fixture.db, dbPath: ':memory:', isOpen: true },
      provider,
      { available: true },
      governor,
    );
    const manual = coordinator.ensure('memory', 'manual');
    await until(ready);
    await manual;
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each(['before', 'waiting', 'warmup', 'scan'])(
    'stops manual work on governor disposal (%s)',
    async (when) => {
      if (when === 'before') governor.dispose();
      const stopped = expect(
        coordinator.ensure('memory', 'manual'),
      ).rejects.toThrow('Rebuild stopped');
      await jest.advanceTimersByTimeAsync(0);
      if (when === 'warmup' || when === 'scan') {
        await until(() => warmup.mock.calls.length > 0);
        if (when === 'scan') await jest.advanceTimersByTimeAsync(5000);
      }
      governor.dispose();
      await stopped;
      expect(coordinator.snapshot()?.stage).not.toBe('failed');
      expect(jest.getTimerCount()).toBe(0);
      expect(
        fixture.db
          .prepare('SELECT 1 FROM embedding_index_jobs WHERE lease_owner IS NOT NULL')
          .get(),
      ).toBeUndefined();
    },
  );

  it('requires fresh admission after clear during a wait and between ticks', async () => {
    const wait = jest.spyOn(governor, 'whenClear');
    coordinator.start();
    await jest.advanceTimersByTimeAsync(1000);
    const toggle = () => {
      busy = !busy;
      notify();
    };
    toggle();
    toggle();
    await jest.advanceTimersByTimeAsync(4999);
    expect(warmup).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(warmup).toHaveBeenCalledTimes(1);
    toggle();
    toggle();
    await jest.advanceTimersByTimeAsync(4999);
    expect(wait).toHaveBeenCalledTimes(3);
    expect(coordinator.snapshot()?.stage).toBe('downloading');
    toggle();
    await jest.advanceTimersByTimeAsync(100);
    expect(ready()).toBe(true);
  });

  it('protects warmup and publication pauses against queued and later wakeups', async () => {
    seed(65);
    const counts: number[] = [];
    coordinator.on('change', (snapshot) => counts.push(snapshot.memory.done));
    warmup.mockImplementationOnce(async () => {
      await coordinator.retry();
      return undefined;
    });
    coordinator.start();
    await until(() => warmup.mock.calls.length > 0);
    const first = coordinator['active']?.lease;
    await jest.advanceTimersByTimeAsync(4999);
    expect(coordinator['active']?.lease).toBe(first);
    expect(embed).not.toHaveBeenCalled();
    await until(() => embed.mock.calls.length > 0);
    expect(counts.at(-1)).toBe(32);
    const route = new VectorIndexSchemaService(fixture.db).lookup(
      localSpace(provider),
      'memory',
    );
    if (!route) throw new Error('Missing route');
    const peer = registry.claim(route, 'peer', 60000);
    if (!peer) throw new Error('Expected released lease');
    const next = registry.checkpoint(
      peer,
      { stage: 'embedding', cursor: '64', completed: 64, total: 65 },
      () => true,
    );
    if (!next) throw new Error('Peer checkpoint failed');
    registry.release(next);
    coordinator.refreshWorkspace('root');
    await coordinator.retry();
    await jest.advanceTimersByTimeAsync(4999);
    expect(embed).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(embed.mock.calls[1][0]).toEqual(['text64']);
    expect(counts).toContain(64);
    expect(counts.at(-1)).toBe(65);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    await until(ready);
  });

  it.each(['memory', 'code'] as const)(
    'advances %s under dirty refill and drains after an empty cursor page',
    async (kind) => {
      const memory = kind === 'memory';
      if (memory) seed(33);
      else {
        const insert = fixture.db.prepare(
          `INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,text_hash,token_count,created_at,updated_at)
           VALUES(?,'root','x','function','f',?,?,?,1,1,1)`,
        );
        for (let i = 0; i < 33; i++) {
          const value = 'text' + i;
          insert.run(value, value, value, textHash(value));
        }
      }
      const handle = new VectorIndexSchemaService(fixture.db).ensure(
        localSpace(provider),
        kind,
      );
      if (!handle) throw new Error('Missing route');
      const id = handle.namespaceId;
      const key = memory ? 'chunk0' : textHash('text0');
      const refill = (sourceRevision: string, sourceKey = key) =>
        registry.markDirty(id, { sourceKey, sourceRevision });
      const done = () => registry.job(id)?.completed;
      coordinator.start();
      await until(() => registry.job(id)?.stage === 'embedding');
      refill('first');
      await until(() => embed.mock.calls.length > 0);
      expect(done()).toBe(0);
      expect(registry.job(id)?.leaseOwner).toBeNull();
      const stages: string[] = [];
      coordinator.on('change', (snapshot) => stages.push(snapshot.stage));
      refill('overlap');
      await jest.advanceTimersByTimeAsync(5000);
      expect(done()).toBe(32);
      expect(registry.dirty(id)).toHaveLength(1);
      if (memory)
        fixture.db.exec("UPDATE memory_chunks SET text='edited' WHERE id='chunk0'");
      await until(() => registry.dirty(id).length === 0);
      refill('behind');
      await until(() => done() === 33);
      // Reclaiming the same job after a pause never drops back to preparing.
      expect(stages).toContain('embedding');
      expect(stages).not.toContain('preparing');
      await until(() => registry.dirty(id).length === 0);
      refill('deleted', 'tombstone');
      await until(() => coordinator['active']?.turn === 'drain');
      expect(registry.dirty(id)).toHaveLength(1);
      await until(ready);
      expect(registry.dirty(id)).toEqual([]);
      if (memory) expect(embed.mock.calls[1][0]).toHaveLength(31);
      const calls = embed.mock.calls.length;
      refill('dirty-only', 'deleted');
      await coordinator.retry();
      await until(ready);
      expect(embed).toHaveBeenCalledTimes(calls);
      expect(registry.dirty(id)).toEqual([]);
    },
  );

  it('keeps the coverage scan when an edit races a repair', async () => {
    seed(1);
    coordinator.start();
    await until(() => coordinator.snapshot()?.memory.done === 1);
    fixture.db.exec('DELETE FROM memory_chunks_vec_1 WHERE rowid=1');
    await until(() => !!coordinator['active']?.coverage);
    const index = coordinator['active'];
    if (!index) throw new Error('Missing repair lease');
    const scan = index.coverage;
    embed.mockImplementationOnce(async () => {
      registry.markDirty(index.lease.namespaceId, {
        sourceKey: 'chunk0',
        sourceRevision: 'edited',
      });
      return [new Float32Array(32)];
    });
    await until(() => coordinator.snapshot()?.stage === 'waiting');
    expect(coordinator['active']?.coverage).toBe(scan);
    await until(ready);
    expect(embed).toHaveBeenCalledTimes(3);
  });

  it('stops the heartbeat and scheduler on document failure', async () => {
    seed(1);
    embed.mockRejectedValueOnce(new Error('invalid result'));
    coordinator.start();
    await until(() => coordinator.snapshot()?.stage === 'failed');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('restarts the count after losing its lease', async () => {
    const { memory } = seedCoverage();
    coordinator.start();
    await until(() => !!coordinator['active']?.count);
    const scan = coordinator['active']?.count;
    fixture.db.exec('UPDATE embedding_index_jobs SET lease_expiry=0');
    await until(() => coordinator.snapshot()?.stage === 'waiting');
    expect(coordinator['active']).toBeUndefined();
    await until(() => !!coordinator['active']?.count);
    expect(coordinator['active']?.count).not.toBe(scan);
    await until(ready);
    expect(registry.job(memory.namespaceId)?.completed).toBe(513);
  });

  it('renews queued warmup and document leases under continuous searches', async () => {
    seed(1);
    const queue = new InferenceQueue();
    const request = { interactive: false, cancelled: () => false };
    let searching = true;
    const search = async () => {
      while (searching)
        await queue.enqueue(
          { ...request, interactive: true },
          () => new Promise<void>((resolve) => setTimeout(resolve, 45000)),
        );
    };
    const searches = Promise.all([search(), search()]);
    const waits: number[] = [];
    const queued = <T,>(value: T) => {
      const start = Date.now();
      return queue.enqueue(request, async () => {
        waits.push(Date.now() - start);
        return value;
      });
    };
    warmup.mockImplementationOnce(() => queued(undefined));
    embed.mockImplementationOnce((texts) =>
      queued(texts.map(() => new Float32Array(32))),
    );
    const manual = coordinator.ensure('memory', 'manual');
    await until(ready);
    await manual;
    searching = false;
    await jest.advanceTimersByTimeAsync(90000);
    await searches;
    expect(waits).toHaveLength(2);
    expect(Math.min(...waits)).toBeGreaterThan(120000);
    expect(coordinator.snapshot()?.memory.done).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});
