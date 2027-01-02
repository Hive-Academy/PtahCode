/**
 * Ordinary-path compatibility spec (bots phase 2a, B3b part 9): adding bot-owned
 * rows (which live in `memory_chunks_owned_fts`) must not change any ordinary
 * (unowned) read. Each case seeds an unowned corpus, records the output, seeds
 * owned rows that share every query term, then compares against a fresh
 * service instance (no cache) with deep equality. Real migrated SQLite.
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type { IEmbedder } from '@ptah-extension/persistence-sqlite';
import { MemoryStore } from './memory.store';
import { ObservationQueueStore } from './observation-queue.store';
import { MemorySearchService } from './memory-search.service';
import {
  FIXTURE_BOT_A,
  FIXTURE_BOT_C,
  FIXTURE_NOW,
  FIXTURE_ROOT_W1,
  FIXTURE_ROOT_W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

const embedder = {
  embed: jest.fn(async () => []),
  dim: 384,
} as unknown as IEmbedder;

const vecOff = {
  available: false,
  getStatus: () => ({ available: false }),
  on: () => ({ dispose: () => undefined }),
  refresh: () => undefined,
};

const SESSION = 'compat-session';
const QUERIES = ['zebra', 'zebra quokka', 'quokka zebra marmot'];

interface Bm25Row {
  rowid: number;
  score: number;
}

describe('memory ownership compatibility (ordinary path unchanged by owned rows)', () => {
  let fixture: MemoryOwnershipFixture;
  let unownedIds: string[];

  beforeEach(async () => {
    jest.spyOn(Date, 'now').mockReturnValue(FIXTURE_NOW + 1_000);
    fixture = await createMemoryOwnershipFixture({
      logger: makeLogger(),
      prefix: 'ptah-memory-compat-',
    });
    seedUnowned();
  });

  afterEach(() => {
    fixture.close();
    jest.restoreAllMocks();
  });

  /** Unequal-length competing chunks across W1, W2 and a NULL root. */
  function seedUnowned(): void {
    const pad = (n: number): string => ' filler'.repeat(n);
    const specs: Array<{
      id: string;
      root: string | null;
      text: string;
      session?: string;
    }> = [
      { id: 'u1', root: FIXTURE_ROOT_W1, text: 'zebra' },
      { id: 'u2', root: FIXTURE_ROOT_W1, text: `zebra quokka${pad(3)}` },
      { id: 'u3', root: FIXTURE_ROOT_W1, text: `zebra zebra${pad(12)}` },
      { id: 'u4', root: FIXTURE_ROOT_W1, text: `quokka marmot${pad(1)}` },
      {
        id: 'u5',
        root: FIXTURE_ROOT_W1,
        text: `zebra quokka marmot${pad(25)}`,
      },
      {
        id: 'u6',
        root: FIXTURE_ROOT_W1,
        text: `quokka zebra${pad(6)}`,
        session: SESSION,
      },
      { id: 'u7', root: FIXTURE_ROOT_W2, text: `zebra quokka${pad(2)}` },
      { id: 'u8', root: null, text: `zebra marmot${pad(4)}` },
      { id: 'u9', root: FIXTURE_ROOT_W1, text: `marmot${pad(8)}` },
    ];
    unownedIds = specs.map((s) => s.id);
    for (const s of specs) {
      fixture.seedMemory({
        id: s.id,
        workspaceRoot: s.root,
        content: s.text,
        subject: `subject ${s.id}`,
        sessionId: s.session ?? null,
      });
      fixture.seedChunk({ id: `${s.id}-c`, memoryId: s.id, text: s.text });
    }
    fixture.seedQueueRow({
      sessionId: SESSION,
      workspaceRoot: FIXTURE_ROOT_W1,
    });
    fixture.seedQueueRow({
      sessionId: SESSION,
      workspaceRoot: FIXTURE_ROOT_W1,
    });
  }

  /** Owned rows sharing every query term, for two bots, in W1, W2 and user scope. */
  function seedOwned(): void {
    fixture.seedBot(FIXTURE_BOT_A);
    fixture.seedBot(FIXTURE_BOT_C);
    const pad = (n: number): string => ' filler'.repeat(n);
    let n = 0;
    for (const bot of [FIXTURE_BOT_A, FIXTURE_BOT_C]) {
      for (const root of [FIXTURE_ROOT_W1, FIXTURE_ROOT_W2, null]) {
        for (let i = 0; i < 6; i += 1) {
          n += 1;
          const id = `o${n}`;
          const text = `zebra quokka marmot${pad(i * 3)}`;
          fixture.seedMemory({
            id,
            ownerBotId: bot,
            workspaceRoot: root,
            content: text,
            sessionId: i === 0 ? SESSION : null,
          });
          fixture.seedChunk({ id: `${id}-c`, memoryId: id, text });
        }
      }
    }
    fixture.seedQueueRow({
      sessionId: SESSION,
      workspaceRoot: FIXTURE_ROOT_W1,
      ownerBotId: FIXTURE_BOT_A,
      actingBotId: FIXTURE_BOT_A,
    });
  }

  function makeService(): MemorySearchService {
    const logger = makeLogger();
    const store = new MemoryStore(
      logger,
      fixture.connection,
      embedder,
      vecOff as never,
      null,
      fixture.liveness,
    );
    const queue = new ObservationQueueStore(logger, fixture.connection);
    return new MemorySearchService(
      logger as never,
      fixture.connection as never,
      embedder,
      store,
      queue,
      vecOff as never,
    );
  }

  function rawBm25(table: string, query: string): Bm25Row[] {
    return fixture.db
      .prepare(
        `SELECT rowid AS rowid, bm25(${table}) AS score FROM ${table}
         WHERE ${table} MATCH ? ORDER BY score ASC, rowid ASC`,
      )
      .all(query) as Bm25Row[];
  }

  function ownedFtsCount(): number {
    return (
      fixture.db
        .prepare('SELECT COUNT(*) AS n FROM memory_chunks_owned_fts')
        .get() as { n: number }
    ).n;
  }

  it('keeps raw bm25 rows of the unowned FTS table exactly equal after owned rows are added', () => {
    const before = QUERIES.map((q) => rawBm25('memory_chunks_fts', q));
    expect(before.every((rows) => rows.length > 0)).toBe(true);
    expect(ownedFtsCount()).toBe(0);

    seedOwned();

    expect(ownedFtsCount()).toBe(36);
    const after = QUERIES.map((q) => rawBm25('memory_chunks_fts', q));
    expect(after).toEqual(before);
    // The owned rows are not indexed in the unowned table.
    const unownedRowCount = (
      fixture.db
        .prepare(
          `SELECT COUNT(*) AS n FROM memory_chunks_fts WHERE memory_chunks_fts MATCH 'marmot'`,
        )
        .get() as { n: number }
    ).n;
    // u4, u5, u8 and u9 contain "marmot"; none of the 36 owned chunks do here.
    expect(unownedRowCount).toBe(
      unownedIds.filter((id) => ['u4', 'u5', 'u8', 'u9'].includes(id)).length,
    );
  });

  it.each([
    ['limit at the candidate boundary', 3],
    ['limit + 1', 4],
    ['wide limit', 10],
  ])(
    'search/searchRich/searchIndex output is deep-equal (%s)',
    async (_n, topK) => {
      const W1_SCOPE = { kind: 'workspace', root: FIXTURE_ROOT_W1 } as const;
      const run = async (service: MemorySearchService): Promise<unknown> => {
        const out: unknown[] = [];
        for (const q of QUERIES) {
          out.push(await service.search(q, topK, { kind: 'all-workspaces' }));
          out.push(await service.search(q, topK, W1_SCOPE));
          out.push(await service.search(q, topK, W1_SCOPE, undefined));
          out.push(await service.searchRich(q, topK));
          out.push(await service.searchRich(q, topK, FIXTURE_ROOT_W1));
          out.push(await service.searchRich(q, topK, null));
          out.push(await service.searchIndex({ query: q, topK }));
          out.push(
            await service.searchIndex({
              query: q,
              topK,
              workspaceRoot: FIXTURE_ROOT_W1,
            }),
          );
          out.push(
            await service.searchIndex({ query: q, topK, workspaceRoot: '' }),
          );
        }
        return out;
      };

      const before = await run(makeService());
      seedOwned();
      const after = await run(makeService());
      expect(JSON.stringify(after)).toBe(JSON.stringify(before));
      expect(after).toEqual(before);
    },
  );

  it('never returns an owned memory id from an ordinary search', async () => {
    seedOwned();
    const service = makeService();
    const rich = await service.searchRich('zebra quokka marmot', 20);
    const index = await service.searchIndex({
      query: 'zebra quokka marmot',
      topK: 20,
    });
    const asText = JSON.stringify([rich, index]);
    expect(asText).not.toMatch(/"o\d+"/);
    expect(rich.hits.length).toBeGreaterThan(0);
  });

  it('timeline and getObservations are deep-equal with and without owned rows', async () => {
    const run = (service: MemorySearchService): unknown[] => [
      service.timeline({ anchorId: 'u2' }),
      service.timeline({ anchorId: 'u2', before: 2, after: 2 }),
      service.timeline({ anchorId: 'u2', workspaceRoot: FIXTURE_ROOT_W1 }),
      service.timeline({ anchorId: 'u7', before: 3, after: 3 }),
      service.timeline({ anchorId: 'u8', before: 3, after: 3 }),
      service.getObservations({ ids: ['u1', 'u6', 'u7', 'u8', 'missing'] }),
      service.getObservations({
        ids: ['u6', 'u1'],
        includeQueueRows: true,
      }),
    ];

    const before = run(makeService());
    seedOwned();
    const after = run(makeService());
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    expect(after).toEqual(before);
    // The ordinary lookup still resolves unowned ids at any root, and an owned id
    // is simply not found.
    const observed = makeService().getObservations({ ids: ['u7', 'o1'] });
    expect(JSON.stringify(observed)).toContain('"u7"');
    expect(JSON.stringify(observed)).not.toContain('"o1"');
  });

  it('timeline treats an owned anchor id as not found on the ordinary path', () => {
    seedOwned();
    const service = makeService();
    const before = (() => {
      try {
        return service.timeline({ anchorId: 'does-not-exist' });
      } catch (e) {
        return String(e);
      }
    })();
    const owned = (() => {
      try {
        return service.timeline({ anchorId: 'o1' });
      } catch (e) {
        return String(e);
      }
    })();
    expect(JSON.stringify(owned)).toBe(JSON.stringify(before));
  });
});
