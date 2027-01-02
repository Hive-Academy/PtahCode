import 'reflect-metadata';
import {
  MemoryOwnershipError,
  createAdmittedBotAccess,
  type AdmittedBotAccess,
  type MemoryOwnershipErrorCode,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';
import type { MemoryWriteRequest } from '@ptah-extension/platform-core';
import {
  BotMemoryAccess,
  type BotMemoryLiveness,
  type BotMemorySearch,
  type BotMemoryStore,
  type BotMemoryWriter,
} from './bot-memory-access';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import {
  MemorySearchService,
  type MemGetObservationsResponse,
} from './memory-search.service';
import { MemoryStore } from './memory.store';
import { MemoryWriterAdapter } from './memory-writer.adapter';
import { HostBridgeEmbedder } from './search-worker-host-embedder';
import type { ISqliteSearchWorker } from './search-worker.port';
import type { MemorySearchResponse } from './memory.types';
import {
  FIXTURE_BOT_A,
  FIXTURE_ROOT_W1,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';
import type { PartitionPrincipal } from './memory.store';
import type { QueueScope } from './memory-partition';

const W1 = '/ws/one';
const BOT_A = 'bot-a';
const BOT_B = 'bot-b';

const EMPTY_PAGE = { items: [], total: 0 } as never;
const HIT_PAGE = { hits: [], bm25Only: true } as never;

function mockSearch(): jest.Mocked<BotMemorySearch> {
  return {
    search: jest.fn().mockResolvedValue(HIT_PAGE),
    searchIndex: jest.fn().mockResolvedValue({ rows: [], bm25Only: true }),
    timeline: jest.fn().mockReturnValue({ rows: [], anchorIndex: -1 }),
    getObservations: jest
      .fn()
      .mockReturnValue({ memories: [], observationsBySession: {} }),
  } as unknown as jest.Mocked<BotMemorySearch>;
}

function mockStore(): jest.Mocked<BotMemoryStore> {
  return {
    listSnapshot: jest.fn().mockResolvedValue(EMPTY_PAGE),
    listAll: jest.fn().mockReturnValue(EMPTY_PAGE),
    getPartitionRevision: jest.fn().mockReturnValue(7),
    getById: jest.fn().mockReturnValue(null),
    getChunksAsync: jest.fn().mockResolvedValue([]),
    setPinned: jest.fn().mockReturnValue(true),
    forget: jest.fn(),
    restoreQuarantined: jest.fn().mockReturnValue({ restored: 0 }),
    appendChunks: jest.fn().mockResolvedValue('appended'),
    recordUse: jest.fn(),
  } as unknown as jest.Mocked<BotMemoryStore>;
}

function mockWriter(): jest.Mocked<BotMemoryWriter> {
  return {
    upsertOwned: jest.fn().mockResolvedValue({ status: 'inserted' }),
  } as unknown as jest.Mocked<BotMemoryWriter>;
}

function mockLiveness(
  live: Set<string> = new Set([BOT_A, BOT_B]),
): jest.Mocked<BotMemoryLiveness> & { live: Set<string> } {
  return {
    live,
    isLive: jest.fn((botId: string) => live.has(botId)),
    assertAvailable: jest.fn(),
  } as unknown as jest.Mocked<BotMemoryLiveness> & { live: Set<string> };
}

function setup(live?: Set<string>) {
  const search = mockSearch();
  const store = mockStore();
  const writer = mockWriter();
  const liveness = mockLiveness(live);
  const port = new BotMemoryAccess(search, store, writer, liveness);
  return { search, store, writer, liveness, port };
}

function ownedAccess(
  principalBotId = BOT_A,
  ownerBotId = principalBotId,
): AdmittedBotAccess {
  return createAdmittedBotAccess({
    principalBotId,
    partition: { kind: 'owned', ownerBotId, root: W1 },
    runRoot: W1,
  });
}

function workspaceAccess(principalBotId = BOT_A): AdmittedBotAccess {
  return createAdmittedBotAccess({
    principalBotId,
    partition: { kind: 'workspace', root: W1 },
    runRoot: W1,
  });
}

const WRITE_REQ = {
  subject: 's',
  content: 'c',
  workspaceRoot: W1,
} as unknown as MemoryWriteRequest;

/** One call per port method, with any access value. */
type PortCall = (port: BotMemoryAccess, access: unknown) => unknown;
const METHODS: ReadonlyArray<readonly [string, PortCall]> = [
  ['search', (p, a) => p.search(a as AdmittedBotAccess, 'query', 5)],
  ['searchIndex', (p, a) => p.searchIndex(a as AdmittedBotAccess, {})],
  [
    'timeline',
    (p, a) => p.timeline(a as AdmittedBotAccess, { anchorId: 'm1' }),
  ],
  [
    'getObservations',
    (p, a) => p.getObservations(a as AdmittedBotAccess, { ids: ['m1'] }),
  ],
  ['listSnapshot', (p, a) => p.listSnapshot(a as AdmittedBotAccess, 10)],
  ['listAll', (p, a) => p.listAll(a as AdmittedBotAccess)],
  ['getRevision', (p, a) => p.getRevision(a as AdmittedBotAccess)],
  ['getById', (p, a) => p.getById(a as AdmittedBotAccess, 'm1')],
  ['getChunks', (p, a) => p.getChunks(a as AdmittedBotAccess, 'm1')],
  ['setPinned', (p, a) => p.setPinned(a as AdmittedBotAccess, 'm1', true)],
  ['forget', (p, a) => p.forget(a as AdmittedBotAccess, 'm1')],
  [
    'restoreQuarantined',
    (p, a) => p.restoreQuarantined(a as AdmittedBotAccess, { all: true }),
  ],
  ['appendChunks', (p, a) => p.appendChunks(a as AdmittedBotAccess, 'm1', [])],
  ['recordUse', (p, a) => p.recordUse(a as AdmittedBotAccess, ['m1'])],
  ['upsertOwned', (p, a) => p.upsertOwned(a as AdmittedBotAccess, WRITE_REQ)],
];

/** Runs a sync or async call and returns its refusal code, if any. */
async function refusalOf(
  run: () => unknown,
): Promise<MemoryOwnershipErrorCode | null> {
  try {
    await run();
    return null;
  } catch (error: unknown) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
}

function allDelegateCalls(ctx: ReturnType<typeof setup>): number {
  const fns = [
    ...Object.values(ctx.search),
    ...Object.values(ctx.store),
    ...Object.values(ctx.writer),
  ] as jest.Mock[];
  return fns.reduce((sum, fn) => sum + fn.mock.calls.length, 0);
}

describe('BotMemoryAccess', () => {
  describe('admission before any I/O', () => {
    const invalidAccesses: ReadonlyArray<readonly [string, () => unknown]> = [
      ['undefined', () => undefined],
      ['an empty object', () => ({})],
      ['an unbranded copy', () => ({ ...ownedAccess() })],
    ];
    const cases = METHODS.flatMap(([name, call]) =>
      invalidAccesses.map(
        ([label, make]) => [name, label, call, make] as const,
      ),
    );

    it.each(cases)(
      '%s refuses %s with OWNER_CONTEXT_MISSING and touches nothing',
      async (_name, _label, call, make) => {
        const ctx = setup();
        await expect(refusalOf(() => call(ctx.port, make()))).resolves.toBe(
          'OWNER_CONTEXT_MISSING',
        );
        expect(allDelegateCalls(ctx)).toBe(0);
        expect(ctx.liveness.assertAvailable).not.toHaveBeenCalled();
        expect(ctx.liveness.isLive).not.toHaveBeenCalled();
      },
    );
  });

  describe('availability gate', () => {
    it.each(METHODS)(
      '%s refuses MEMORY_UNAVAILABLE when the gate is incomplete',
      async (_name, call) => {
        const ctx = setup();
        ctx.liveness.assertAvailable.mockImplementation(() => {
          throw new MemoryOwnershipError('MEMORY_UNAVAILABLE', 'incomplete');
        });
        await expect(
          refusalOf(() => call(ctx.port, ownedAccess())),
        ).resolves.toBe('MEMORY_UNAVAILABLE');
        expect(allDelegateCalls(ctx)).toBe(0);
        expect(ctx.liveness.isLive).not.toHaveBeenCalled();
      },
    );
  });

  describe('liveness', () => {
    it.each(METHODS)(
      '%s refuses OWNER_NOT_LIVE for a tombstoned principal',
      async (_name, call) => {
        const ctx = setup(new Set([BOT_B]));
        await expect(
          refusalOf(() => call(ctx.port, ownedAccess(BOT_A))),
        ).resolves.toBe('OWNER_NOT_LIVE');
        expect(allDelegateCalls(ctx)).toBe(0);
      },
    );

    it('refuses when the partition owner differs from a live principal and is not live', async () => {
      const ctx = setup(new Set([BOT_B]));
      await expect(
        refusalOf(() => ctx.port.search(ownedAccess(BOT_B, BOT_A), 'q')),
      ).resolves.toBe('OWNER_NOT_LIVE');
      expect(ctx.liveness.isLive).toHaveBeenCalledWith(BOT_A);
      expect(ctx.search.search).not.toHaveBeenCalled();
    });

    it('checks only the principal for a workspace partition', () => {
      const ctx = setup(new Set([BOT_A]));
      expect(ctx.port.getRevision(workspaceAccess(BOT_A))).toBe(7);
      expect(ctx.liveness.isLive.mock.calls).toEqual([[BOT_A]]);
    });

    const asyncReads: ReadonlyArray<
      readonly [string, (ctx: ReturnType<typeof setup>) => jest.Mock, PortCall]
    > = [
      ['search', (c) => c.search.search as jest.Mock, METHODS[0][1]],
      ['searchIndex', (c) => c.search.searchIndex as jest.Mock, METHODS[1][1]],
      ['listSnapshot', (c) => c.store.listSnapshot as jest.Mock, METHODS[4][1]],
      ['getChunks', (c) => c.store.getChunksAsync as jest.Mock, METHODS[8][1]],
    ];

    it.each(asyncReads)(
      '%s refuses a result that resolves after the principal was tombstoned',
      async (_name, delegate, call) => {
        const ctx = setup();
        const access = ownedAccess(BOT_A);
        let resolve: (value: unknown) => void = () => undefined;
        delegate(ctx).mockReturnValue(
          new Promise((r) => {
            resolve = r;
          }),
        );
        const pending = refusalOf(() => call(ctx.port, access));
        ctx.liveness.live.delete(BOT_A);
        resolve(HIT_PAGE);
        await expect(pending).resolves.toBe('OWNER_NOT_LIVE');
      },
    );

    it.each(['appendChunks', 'upsertOwned'])(
      '%s does not re-check liveness after its committed write',
      async (name) => {
        const ctx = setup();
        const call = METHODS.find(([n]) => n === name)?.[1];
        const pending = call?.(
          ctx.port,
          ownedAccess(BOT_A),
        ) as Promise<unknown>;
        ctx.liveness.live.delete(BOT_A);
        await expect(pending).resolves.toBeDefined();
      },
    );
  });

  describe('delegation in the access partition', () => {
    it('search passes the partition root, partition and bot principal', async () => {
      const ctx = setup();
      const access = ownedAccess();
      await expect(ctx.port.search(access, 'needle', 5)).resolves.toBe(
        HIT_PAGE,
      );
      expect(ctx.search.search).toHaveBeenCalledWith(
        'needle',
        5,
        { kind: 'workspace', root: W1 },
        access.partition,
        ['bot', BOT_A],
      );
    });

    it('searchIndex and timeline override the requested root with the partition root', async () => {
      const ctx = setup();
      const access = workspaceAccess();
      await ctx.port.searchIndex(access, {
        query: 'x',
        workspaceRoot: '/other',
      });
      expect(ctx.search.searchIndex).toHaveBeenCalledWith(
        { query: 'x', workspaceRoot: W1 },
        access.partition,
        ['bot', BOT_A],
      );
      await ctx.port.timeline(access, {
        anchorId: 'm1',
        workspaceRoot: '/other',
      });
      expect(ctx.search.timeline).toHaveBeenCalledWith(
        { anchorId: 'm1', workspaceRoot: W1 },
        access.partition,
      );
    });

    it('getObservations passes the partition and the access queue scope', async () => {
      const ctx = setup();
      const access = ownedAccess(BOT_B, BOT_A);
      await ctx.port.getObservations(access, { ids: ['m1'] });
      expect(ctx.search.getObservations).toHaveBeenCalledWith(
        { ids: ['m1'] },
        access.partition,
        { kind: 'bot', actingBotId: BOT_B, ownerBotId: BOT_A, root: W1 },
      );
    });

    it('store reads pass the partition and its root', async () => {
      const ctx = setup();
      const access = ownedAccess();
      await ctx.port.listSnapshot(access, 20);
      expect(ctx.store.listSnapshot).toHaveBeenCalledWith(
        W1,
        20,
        access.partition,
      );
      ctx.port.listAll(access, 'recall', 5, 10);
      expect(ctx.store.listAll).toHaveBeenCalledWith(
        W1,
        'recall',
        5,
        10,
        access.partition,
      );
      expect(ctx.port.getRevision(access)).toBe(7);
      expect(ctx.store.getPartitionRevision).toHaveBeenCalledWith(
        access.partition,
        'exact',
      );
      ctx.port.getById(access, 'm1');
      expect(ctx.store.getById).toHaveBeenCalledWith('m1', access.partition);
      await ctx.port.getChunks(access, 'm1');
      expect(ctx.store.getChunksAsync).toHaveBeenCalledWith(
        'm1',
        access.partition,
      );
    });

    it('store mutations pass the access as the partition principal', async () => {
      const ctx = setup();
      const access = ownedAccess();
      const principal: PartitionPrincipal = expect.objectContaining({
        partition: access.partition,
        principalBotId: BOT_A,
      });
      expect(ctx.port.setPinned(access, 'm1', true)).toBe(true);
      expect(ctx.store.setPinned).toHaveBeenCalledWith('m1', true, principal);
      ctx.port.forget(access, 'm1');
      expect(ctx.store.forget).toHaveBeenCalledWith('m1', principal);
      ctx.port.restoreQuarantined(access, { reason: 'r' });
      expect(ctx.store.restoreQuarantined).toHaveBeenCalledWith(
        { reason: 'r' },
        W1,
        principal,
      );
      const chunks = [{ chunkIndex: 0, content: 'c' }] as never;
      await expect(ctx.port.appendChunks(access, 'm1', chunks)).resolves.toBe(
        'appended',
      );
      expect(ctx.store.appendChunks).toHaveBeenCalledWith(
        'm1',
        chunks,
        { workspaceRoot: W1 },
        principal,
      );
    });

    it('upsertOwned passes the partition and the principal bot id', async () => {
      const ctx = setup();
      const access = ownedAccess();
      await ctx.port.upsertOwned(access, WRITE_REQ);
      expect(ctx.writer.upsertOwned).toHaveBeenCalledWith(
        access.partition,
        BOT_A,
        WRITE_REQ,
      );
    });
  });

  describe('recordUse', () => {
    /** A store fake whose rows live in partitions, like the real predicate. */
    function partitionedUsage(rows: Record<string, MemoryPartition>) {
      const used = new Map<string, number>();
      const recordUse = (
        ids: readonly string[],
        access?: PartitionPrincipal,
      ): void => {
        for (const id of ids) {
          const row = rows[id];
          if (
            row === undefined ||
            access === undefined ||
            JSON.stringify(row) !== JSON.stringify(access.partition)
          ) {
            continue;
          }
          used.set(id, (used.get(id) ?? 0) + 1);
        }
      };
      return { used, recordUse };
    }

    it('records only in-partition ids through the access partition', () => {
      const ctx = setup();
      const access = ownedAccess(BOT_A);
      const fake = partitionedUsage({
        mine: { kind: 'owned', ownerBotId: BOT_A, root: W1 },
        theirs: { kind: 'owned', ownerBotId: BOT_B, root: W1 },
        shared: { kind: 'workspace', root: W1 },
      });
      ctx.store.recordUse.mockImplementation(fake.recordUse);

      ctx.port.recordUse(access, ['mine', 'theirs', 'shared', 'missing']);

      expect(ctx.store.recordUse).toHaveBeenCalledTimes(1);
      expect(ctx.store.recordUse).toHaveBeenCalledWith(
        ['mine', 'theirs', 'shared', 'missing'],
        access,
      );
      expect([...fake.used.keys()]).toEqual(['mine']);
    });

    it('throws a refusal instead of recording for a tombstoned principal', () => {
      const ctx = setup(new Set());
      expect(() => ctx.port.recordUse(ownedAccess(BOT_A), ['m1'])).toThrow(
        MemoryOwnershipError,
      );
      expect(ctx.store.recordUse).not.toHaveBeenCalled();
    });
  });

  describe('foreign sessions', () => {
    it('getObservations of a session registered to another bot returns nothing', async () => {
      const ctx = setup();
      const response: MemGetObservationsResponse = {
        memories: [],
        observationsBySession: {
          'session-a': [
            {
              id: 1,
              kind: 'tool',
              toolName: 'Read',
              filePath: null,
              capturedAt: 1,
            },
          ],
        },
      };
      // The queue scope decides visibility: session-a belongs to BOT_A.
      ctx.search.getObservations.mockImplementation(
        (_req, _partition, scope?: QueueScope) =>
          scope?.kind === 'bot' && scope.actingBotId === BOT_A
            ? response
            : { memories: [], observationsBySession: {} },
      );

      const asB = await ctx.port.getObservations(workspaceAccess(BOT_B), {
        ids: ['m1'],
        includeQueueRows: true,
      });
      expect(asB.observationsBySession).toEqual({});

      const asA = await ctx.port.getObservations(workspaceAccess(BOT_A), {
        ids: ['m1'],
        includeQueueRows: true,
      });
      expect(Object.keys(asA.observationsBySession)).toEqual(['session-a']);
    });
  });

  describe('agent-sdk injector calls (batch B4)', () => {
    it('serves search(access, q, 5), recordUse, getRevision and listSnapshot with one access', async () => {
      const ctx = setup();
      const access = ownedAccess();
      await ctx.port.search(access, 'recall me', 5);
      ctx.port.recordUse(access, ['m1']);
      ctx.port.getRevision(access);
      await ctx.port.listSnapshot(access, 15);
      expect(ctx.search.search).toHaveBeenCalledTimes(1);
      expect(ctx.store.recordUse).toHaveBeenCalledWith(['m1'], access);
      expect(ctx.store.getPartitionRevision).toHaveBeenCalledTimes(1);
      expect(ctx.store.listSnapshot).toHaveBeenCalledWith(
        W1,
        15,
        access.partition,
      );
    });
  });

  describe('second-connection', () => {
    const TERM = 'zebrafishterm';
    const NEW_TERM = 'novelwritetoken';

    function logger(): Logger {
      return {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      } as unknown as Logger;
    }

    function vecStatus(available: boolean): VecStatusService {
      return {
        available,
        getStatus: () => ({ available }),
        on: () => ({ dispose: () => undefined }),
        refresh: () => undefined,
      } as unknown as VecStatusService;
    }

    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    async function code(fn: () => Promise<unknown>): Promise<string> {
      try {
        await fn();
      } catch (error: unknown) {
        if (error instanceof MemoryOwnershipError) return error.code;
        throw error;
      }
      return 'none';
    }

    function fixtureAccess(): AdmittedBotAccess {
      return createAdmittedBotAccess({
        principalBotId: FIXTURE_BOT_A,
        partition: {
          kind: 'owned',
          ownerBotId: FIXTURE_BOT_A,
          root: FIXTURE_ROOT_W1,
        },
        runRoot: FIXTURE_ROOT_W1,
      });
    }

    let fixture: MemoryOwnershipFixture;

    beforeEach(async () => {
      fixture = await createMemoryOwnershipFixture({
        logger: logger(),
        prefix: 'ptah-bot-access-second-conn-',
      });
      fixture.seedBot(FIXTURE_BOT_A);
    });

    afterEach(() => fixture.close());

    function buildStore(embedder: IEmbedder, vec: VecStatusService) {
      return new MemoryStore(
        logger(),
        fixture.connection,
        embedder,
        vec,
        null,
        fixture.liveness,
      );
    }

    function buildPort(
      embedder: IEmbedder,
      vec: VecStatusService,
      worker: ISqliteSearchWorker | null,
    ) {
      const store = buildStore(embedder, vec);
      const search = new MemorySearchService(
        logger(),
        fixture.connection,
        embedder,
        store,
        null as never,
        vec,
        undefined,
        worker,
      );
      const writer = new MemoryWriterAdapter(store, logger());
      return new BotMemoryAccess(search, store, writer, fixture.liveness);
    }

    const plainEmbedder = (): IEmbedder =>
      ({ embed: jest.fn(async () => []), dim: 384 }) as unknown as IEmbedder;

    const count = (sql: string, ...params: unknown[]): number =>
      (fixture.db.prepare(sql).get(...params) as { n: number }).n;

    const tableCounts = () => ({
      memories: count('SELECT count(*) AS n FROM memories'),
      chunks: count('SELECT count(*) AS n FROM memory_chunks'),
      ftsHits: count(
        'SELECT count(*) AS n FROM memory_chunks_fts WHERE memory_chunks_fts MATCH ?',
        NEW_TERM,
      ),
      ownedFtsHits: count(
        'SELECT count(*) AS n FROM memory_chunks_owned_fts WHERE memory_chunks_owned_fts MATCH ?',
        NEW_TERM,
      ),
    });

    function seedOwned(n: number): void {
      for (let i = 0; i < n; i++) {
        const id = `owned-${i}`;
        fixture.seedMemory({
          id,
          ownerBotId: FIXTURE_BOT_A,
          workspaceRoot: FIXTURE_ROOT_W1,
          subject: `subject ${i}`,
        });
        fixture.seedChunk({
          id: `chunk-${i}`,
          memoryId: id,
          text: `${TERM} ${i}`,
        });
      }
    }

    it('(a) refuses a worker reply that resolves after the tombstone, then refuses the next call before the worker', async () => {
      seedOwned(1);
      const reply = deferred<MemorySearchResponse>();
      const worker = {
        searchMemory: jest.fn(() => reply.promise),
      } as unknown as ISqliteSearchWorker;
      const port = buildPort(plainEmbedder(), vecStatus(false), worker);
      const access = fixtureAccess();

      const pending = code(() => port.search(access, TERM, 5));
      expect(worker.searchMemory).toHaveBeenCalledTimes(1);
      fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');
      reply.resolve({ hits: [], bm25Only: true });

      expect(await pending).toBe('OWNER_NOT_LIVE');
      expect(await code(() => port.search(access, TERM, 5))).toBe(
        'OWNER_NOT_LIVE',
      );
      expect(worker.searchMemory).toHaveBeenCalledTimes(1);
    });

    it('(b) refuses a rerank that resolves after the tombstone', async () => {
      seedOwned(6);
      const embedder = new HostBridgeEmbedder({
        dim: 384,
        modelId: 'fixture',
        canRerank: true,
        post: () => undefined,
      });
      const release = deferred<ReadonlyArray<{ id: string; score: number }>>();
      const started = deferred<void>();
      const rerank = jest.spyOn(embedder, 'rerank').mockImplementation(() => {
        started.resolve();
        return release.promise;
      });
      const port = buildPort(embedder, vecStatus(false), null);
      const access = fixtureAccess();

      const pending = code(() => port.search(access, TERM, 5));
      await started.promise;
      expect(rerank).toHaveBeenCalledTimes(1);
      fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');
      release.resolve([]);

      expect(await pending).toBe('OWNER_NOT_LIVE');
    });

    describe('(d) a write past the embedding await', () => {
      it('appendChunks refuses and leaves no chunk or FTS row', async () => {
        seedOwned(1);
        const gate = deferred<Float32Array[]>();
        const started = deferred<void>();
        const embedder = {
          dim: 384,
          embed: jest.fn(() => {
            started.resolve();
            return gate.promise;
          }),
        } as unknown as IEmbedder;
        const port = buildPort(embedder, vecStatus(true), null);
        const before = tableCounts();

        const pending = code(() =>
          port.appendChunks(fixtureAccess(), 'owned-0', [
            { ord: 0, text: `${NEW_TERM} appended`, tokenCount: 2 },
          ]),
        );
        await started.promise;
        fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');
        gate.resolve([]);

        expect(await pending).toBe('OWNER_NOT_LIVE');
        expect(tableCounts()).toEqual(before);
        expect(before.ftsHits + before.ownedFtsHits).toBe(0);
      });

      it('upsertOwned refuses and leaves no memory, chunk or FTS row', async () => {
        const gate = deferred<Float32Array[]>();
        const started = deferred<void>();
        const embedder = {
          dim: 384,
          embed: jest.fn(() => {
            started.resolve();
            return gate.promise;
          }),
        } as unknown as IEmbedder;
        const port = buildPort(embedder, vecStatus(true), null);
        const before = tableCounts();

        const pending = code(() =>
          port.upsertOwned(fixtureAccess(), {
            workspaceFingerprint: '0123456789abcdef',
            workspaceRoot: FIXTURE_ROOT_W1,
            subject: 'late-write',
            content: `${NEW_TERM} upserted`,
            tier: 'core',
            kind: 'preference',
            pinned: true,
          }),
        );
        await started.promise;
        fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');
        gate.resolve([]);

        expect(await pending).toBe('OWNER_NOT_LIVE');
        expect(tableCounts()).toEqual(before);
      });
    });
  });
});
