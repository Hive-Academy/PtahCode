/**
 * Export and import of memories, on real migrated databases: one that sends
 * and one that receives.
 */
import 'reflect-metadata';
import { homedir } from 'node:os';
import { z } from 'zod';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import { MemorySearchService } from '../memory-search.service';
import { MemoryStore } from '../memory.store';
import type { MemoryInsert, MemoryKind, MemoryTier } from '../memory.types';
import { ObservationQueueStore } from '../observation-queue.store';
import {
  FIXTURE_ROOT_W1,
  FIXTURE_ROOT_W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from '../testing/memory-ownership.fixture';
import {
  MEMORY_EXCHANGE_LIMITS,
  MEMORY_KINDS,
  MEMORY_TIERS,
  MEMORY_TYPES,
  MemoryExchangeError,
  type MemoryExportItem,
  type MemoryExportSection,
} from './memory-exchange-format';
import { buildMemoryExportSection } from './memory-exporter';
import {
  MEMORY_IMPORT_QUARANTINE_REASON,
  importMemoryExportSection,
  parseMemoryExportSection,
} from './memory-importer';

/** Invented, and split so no scanner takes it for a real one. */
const SECRET = ['ghp', 'x1Y2z3'.repeat(6)].join('_');
const PENDING = {
  workspaceRoot: null,
  reason: MEMORY_IMPORT_QUARANTINE_REASON,
};

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

const embedder = {
  dim: 384,
  modelId: 'test-model',
  embed: async () => [],
} as unknown as IEmbedder;

const vecStatus = {
  available: false,
  getStatus: () => ({ available: false }),
  on: () => ({ dispose: () => undefined }),
  refresh: () => undefined,
} as unknown as VecStatusService;

interface Side {
  readonly fixture: MemoryOwnershipFixture;
  readonly store: MemoryStore;
}

async function openSide(): Promise<Side> {
  const logger = makeLogger();
  const fixture = await createMemoryOwnershipFixture({
    logger,
    prefix: 'ptah-memory-exchange-',
  });
  const store = new MemoryStore(
    logger,
    fixture.connection,
    embedder,
    vecStatus,
    null,
    fixture.liveness,
  );
  return { fixture, store };
}

function add(
  store: MemoryStore,
  insert: Partial<MemoryInsert> = {},
  chunks: readonly string[] = [insert.content ?? 'plain content'],
): Promise<string> {
  return store.insertMemoryWithChunks(
    {
      tier: 'recall',
      kind: 'fact',
      content: 'plain content',
      workspaceRoot: FIXTURE_ROOT_W1,
      ...insert,
    },
    chunks.map((text, ord) => ({ ord, text, tokenCount: 1 })),
  );
}

function item(overrides: Partial<MemoryExportItem> = {}): MemoryExportItem {
  return {
    ref: 'm1',
    tier: 'recall',
    kind: 'fact',
    type: 'discovery',
    subject: 'paging',
    content: 'Pages start at one.',
    chunks: [{ ord: 0, text: 'Pages start at one.' }],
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

function sectionOf(...items: MemoryExportItem[]): MemoryExportSection {
  return { scope: 'unscoped', items };
}

/** What a host does with a section it does not trust. */
async function importSection(
  store: MemoryStore,
  raw: unknown,
  options?: Parameters<typeof importMemoryExportSection>[2],
): ReturnType<typeof importMemoryExportSection> {
  return importMemoryExportSection(
    store,
    parseMemoryExportSection(raw),
    options,
  );
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof MemoryExchangeError) return error.code;
    throw error;
  }
  return 'none';
}

describe('memory exchange', () => {
  let sender: Side;
  let receiver: Side;

  beforeEach(async () => {
    sender = await openSide();
    receiver = await openSide();
  });

  afterEach(() => {
    sender.fixture.close();
    receiver.fixture.close();
  });

  const exportW1 = () =>
    buildMemoryExportSection(sender.store, { workspaceRoot: FIXTURE_ROOT_W1 });

  /** What a host does: write JSON, read it back, import it. */
  const transfer = async () => {
    // The receiver has no open folder, which only unscoped memories allow.
    const json = JSON.stringify({ ...exportW1().section, scope: 'unscoped' });
    return importSection(receiver.store, JSON.parse(json));
  };

  const imported = () => receiver.store.listQuarantined(PENDING).rows;

  it('keeps tier, kind, type, subject and every field over a round trip', async () => {
    const combinations: Array<[MemoryTier, MemoryKind]> = MEMORY_TIERS.flatMap(
      (tier) =>
        MEMORY_KINDS.map((kind): [MemoryTier, MemoryKind] => [tier, kind]),
    );
    for (const [index, [tier, kind]] of combinations.entries()) {
      await add(
        sender.store,
        {
          tier,
          kind,
          type: MEMORY_TYPES[index % MEMORY_TYPES.length],
          subject: `Subject-${tier}-${kind}`,
          content: `content ${index}`,
          salience: 0.4,
          decayRate: 0.02,
          request: 'r',
          investigated: 'i',
          learned: 'l',
          completed: 'c',
          nextSteps: 'n',
          concepts: ['paging', 'cursors'],
          files: ['src/a.ts'],
          pinned: true,
          expiresAt: 5,
        },
        [`content ${index}`, 'a merged part'],
      );
    }

    expect(await transfer()).toEqual({ importedCount: 12, duplicateCount: 0 });

    const rows = receiver.store.all();
    for (const [index, [tier, kind]] of combinations.entries()) {
      const row = rows.find((r) => r.subject === `Subject-${tier}-${kind}`);
      expect(row).toMatchObject({
        tier,
        kind,
        type: MEMORY_TYPES[index % MEMORY_TYPES.length],
        content: `content ${index}`,
        salience: 0.4,
        decayRate: 0.02,
        request: 'r',
        investigated: 'i',
        learned: 'l',
        completed: 'c',
        nextSteps: 'n',
        concepts: ['paging', 'cursors'],
        files: ['src/a.ts'],
        workspaceRoot: null,
        sessionId: null,
        sourceMessageIds: [],
        pinned: false,
        hits: 0,
        expiresAt: null,
      });
      expect(
        row && receiver.store.getChunks(row.id).map((c) => c.text),
      ).toEqual([`content ${index}`, 'a merged part']);
    }
  });

  it('stores imports quarantined and activates them only on restore', async () => {
    await add(sender.store, {
      subject: 'lighthouse',
      content: 'zephyr lighthouse briefing',
    });
    await transfer();
    const { store, fixture } = receiver;
    const search = new MemorySearchService(
      makeLogger(),
      fixture.connection,
      embedder,
      store,
      new ObservationQueueStore(makeLogger(), fixture.connection),
      vecStatus,
    );

    const [row] = imported();
    expect(row).toMatchObject({
      subject: 'lighthouse',
      workspaceRoot: null,
      reason: MEMORY_IMPORT_QUARANTINE_REASON,
    });
    expect(store.list()).toMatchObject({ memories: [], total: 0 });
    expect((await search.search('zephyr')).hits).toEqual([]);
    expect(store.findMergeCandidates(['lighthouse'], null)).toEqual([]);
    expect(store.getActiveById(row.id)).toBeNull();

    expect(store.restoreQuarantined({ ids: [row.id] }, null)).toEqual({
      restored: 1,
    });
    expect(store.list({ workspaceRoot: null }).memories).toHaveLength(1);
    expect((await search.search('zephyr')).hits).toHaveLength(1);
    expect(store.getActiveById(row.id)?.subject).toBe('lighthouse');
    expect(imported()).toEqual([]);
  });

  it('holds imports in the receiving workspace and activates them there only', async () => {
    const { store } = receiver;
    await importSection(store, sectionOf(item()), {
      workspaceRoot: FIXTURE_ROOT_W1,
    });
    const totalIn = (workspaceRoot: string | null) =>
      store.list({ workspaceRoot }).total;
    const heldIn = (workspaceRoot: string | null) =>
      store.listQuarantined({ ...PENDING, workspaceRoot }).rows;

    const [row] = heldIn(FIXTURE_ROOT_W1);
    expect(row.workspaceRoot).toBe(FIXTURE_ROOT_W1);
    expect(heldIn(FIXTURE_ROOT_W2)).toEqual([]);
    expect(heldIn(null)).toEqual([]);
    expect(totalIn(FIXTURE_ROOT_W1)).toBe(0);

    // Another scope cannot activate it.
    for (const other of [FIXTURE_ROOT_W2, null]) {
      expect(store.restoreQuarantined({ ids: [row.id] }, other)).toEqual({
        restored: 0,
      });
    }
    expect(
      store.restoreQuarantined({ ids: [row.id] }, FIXTURE_ROOT_W1),
    ).toEqual({ restored: 1 });

    expect(
      store.list({ workspaceRoot: FIXTURE_ROOT_W1 }).memories.map((m) => m.id),
    ).toEqual([row.id]);
    expect(totalIn(FIXTURE_ROOT_W2)).toBe(0);
    expect(totalIn(null)).toBe(0);
  });

  it('puts no private data in the exported JSON', async () => {
    const hostile = [
      `see ${homedir()}/notes.md and ${FIXTURE_ROOT_W1}/src/a.ts`,
      `escaped ${FIXTURE_ROOT_W1.replaceAll('/', '\\\\')}\\\\b.ts`,
      'other /home/dev/client/x.ts, C:\\Users\\dev\\y.ts',
      'share \\\\fileserver\\somebody\\z and file:///srv/somebody/q',
      'extra /extra-root/project/k.ts',
      `key ${SECRET}`,
      'route /api/users/42',
    ].join('\n');
    const id = await add(sender.store, {
      subject: `subject ${homedir()} ${SECRET}`,
      content: hostile,
      sessionId: 'session-to-hide',
      sourceMessageIds: ['message-to-hide'],
      request: hostile,
      investigated: hostile,
      learned: hostile,
      completed: hostile,
      nextSteps: hostile,
      concepts: [hostile],
      files: [
        `${FIXTURE_ROOT_W1}/src/inside.ts`,
        './src/plain.ts',
        `src/${SECRET}/c.ts`,
        `${homedir()}/outside.ts`,
        `${FIXTURE_ROOT_W1}-other/sibling.ts`,
        'C:\\Users\\dev\\d.ts',
        '~/home-relative.ts',
        '../escape.ts',
        `${FIXTURE_ROOT_W1}/../w2/escape.ts`,
      ],
    });
    const chunkId = sender.store.getChunks(
      sender.store.list().memories[0].id,
    )[0].id;

    const { section } = buildMemoryExportSection(sender.store, {
      workspaceRoot: FIXTURE_ROOT_W1,
      extraLocalRoots: ['/extra-root/project'],
    });
    const json = JSON.stringify(section);

    for (const forbidden of [
      homedir(),
      FIXTURE_ROOT_W1,
      'fixture\\\\',
      '/extra-root',
      '/home/dev',
      'fileserver',
      SECRET,
      'session-to-hide',
      'message-to-hide',
      id,
      chunkId,
    ]) {
      expect(json).not.toContain(forbidden);
    }
    expect(section.items[0].content).toContain('[path]/src/a.ts');
    expect(section.items[0].content).toContain('route /api/users/42');
    expect(section.items[0].files).toEqual([
      'src/inside.ts',
      'src/plain.ts',
      'src/[REDACTED]/c.ts',
    ]);
    expect(Object.keys(section.items[0]).sort()).toEqual(
      Object.keys(item()).sort(),
    );
  });

  it('exports only the active, unowned memories of one scope', async () => {
    // Bot-owned, quarantined, W1, W2, NULL-root and ''-root rows.
    const corpus = sender.fixture.seedOwnershipCorpus();
    const contentOf = (id: string) =>
      sender.store.all().find((row) => row.id === id)?.content;
    const exported = (workspaceRoot: string | null) => {
      const result = buildMemoryExportSection(sender.store, { workspaceRoot });
      expect(result.count).toBe(result.section.items.length);
      return {
        scope: result.section.scope,
        contents: result.section.items.map((row) => row.content),
      };
    };

    expect(exported(FIXTURE_ROOT_W1)).toEqual({
      scope: 'workspace',
      contents: [contentOf(corpus.memories.cW1)],
    });
    expect(exported(FIXTURE_ROOT_W2)).toEqual({
      scope: 'workspace',
      contents: [contentOf(corpus.memories.ordinaryW2)],
    });
    for (const root of [null, '']) {
      expect(exported(root)).toEqual({
        scope: 'unscoped',
        contents: [contentOf(corpus.memories.ordinaryNullRoot)],
      });
    }
  });

  it('reads every page of a tier', async () => {
    for (let i = 0; i < 1_001; i++) {
      sender.fixture.seedMemory({
        id: `row-${i}`,
        workspaceRoot: FIXTURE_ROOT_W1,
        content: `unique ${i}`,
      });
    }
    const { section, count } = exportW1();
    expect(count).toBe(1_001);
    expect(new Set(section.items.map((row) => row.content)).size).toBe(1_001);
    expect(new Set(section.items.map((row) => row.ref)).size).toBe(1_001);
  });

  describe('duplicates', () => {
    it('skips an equal item of the same file, also without a subject', async () => {
      const result = await importSection(
        receiver.store,
        sectionOf(
          item(),
          item({
            ref: 'm2',
            subject: ' PAGING ',
            content: 'Pages  start\nat one.',
          }),
          item({ ref: 'm3', subject: null }),
          item({ ref: 'm4', subject: null }),
        ),
      );
      expect(result).toEqual({ importedCount: 2, duplicateCount: 2 });
    });

    it.each(['paging', null])(
      'skips a match with an active or quarantined row (subject %s)',
      async (subject) => {
        const { store } = receiver;
        const section = sectionOf(item({ subject }));
        expect(await importSection(store, section)).toEqual({
          importedCount: 1,
          duplicateCount: 0,
        });
        // The first import is still quarantined.
        expect(await importSection(store, section)).toEqual({
          importedCount: 0,
          duplicateCount: 1,
        });
        store.restoreQuarantined({ ids: imported().map((r) => r.id) }, null);
        // Now it is active.
        expect(await importSection(store, section)).toEqual({
          importedCount: 0,
          duplicateCount: 1,
        });
        expect(store.all()).toHaveLength(1);
      },
    );

    it('matches a stored memory whose text the export redacts', async () => {
      await add(sender.store, {
        workspaceRoot: null,
        subject: 'notes',
        content: `look in ${homedir()}/notes.md`,
      });
      const { section } = buildMemoryExportSection(sender.store, {
        workspaceRoot: null,
      });
      expect(await importSection(sender.store, section)).toEqual({
        importedCount: 0,
        duplicateCount: 1,
      });
    });

    it('imports a near-duplicate and leaves the existing memory as it was', async () => {
      const { store } = receiver;
      await add(store, { workspaceRoot: null, subject: 'paging' });
      const before = store.list();
      const result = await importSection(
        store,
        sectionOf(
          item(),
          item({ ref: 'm2', content: 'Pages start at zero.' }),
          item({ ref: 'm3', tier: 'core' }),
          item({ ref: 'm4', kind: 'preference' }),
        ),
      );
      expect(result).toEqual({ importedCount: 4, duplicateCount: 0 });
      expect(store.list()).toEqual(before);
    });

    it('does not compare with the rows of a workspace or a bot', async () => {
      const { store, fixture } = receiver;
      const corpus = fixture.seedOwnershipCorpus();
      const owned = store.all().find((r) => r.id === corpus.memories.aW1);
      const same = item({
        tier: owned?.tier,
        kind: owned?.kind,
        subject: owned?.subject ?? null,
        content: owned?.content,
      });
      await add(store, { subject: 'paging', content: item().content });
      expect(
        await importSection(store, sectionOf(item(), { ...same, ref: 'm2' })),
      ).toEqual({ importedCount: 2, duplicateCount: 0 });
    });

    it('compares only with the rows of the receiving scope', async () => {
      const { store } = receiver;
      const importInto = (workspaceRoot: string | null) =>
        importSection(store, sectionOf(item()), { workspaceRoot });
      const added = { importedCount: 1, duplicateCount: 0 };
      const skipped = { importedCount: 0, duplicateCount: 1 };

      expect(await importInto(FIXTURE_ROOT_W1)).toEqual(added);
      expect(await importInto(FIXTURE_ROOT_W2)).toEqual(added);
      expect(await importInto(null)).toEqual(added);
      // Held rows count, and so do accepted ones.
      expect(await importInto(FIXTURE_ROOT_W1)).toEqual(skipped);
      const held = store.listQuarantined({
        ...PENDING,
        workspaceRoot: FIXTURE_ROOT_W2,
      }).rows;
      expect(
        store.restoreQuarantined(
          { ids: held.map((r) => r.id) },
          FIXTURE_ROOT_W2,
        ),
      ).toEqual({ restored: 1 });
      expect(await importInto(FIXTURE_ROOT_W2)).toEqual(skipped);
      expect(await importInto(null)).toEqual(skipped);
    });
  });

  describe('an untrusted file', () => {
    it.each([
      ['a tier', { tier: 'permanent' }],
      ['a kind', { kind: 'command' }],
      ['a type', { type: 'other' }],
      ['a key', { quarantine: null }],
      ['a review key', { reviewed: true }],
      ['a reference', { ref: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }],
      ['a number', { salience: Number.POSITIVE_INFINITY }],
      ['a chunk order', { chunks: [0, 0].map((ord) => ({ ord, text: 'x' })) }],
      ['a chunk key', { chunks: [{ ord: 0, text: 'x', embedding: [1] }] }],
    ])('refuses %s it does not know', async (_name, override) => {
      const raw = { scope: 'workspace', items: [{ ...item(), ...override }] };
      expect(codeOf(() => parseMemoryExportSection(raw))).toBe('invalid');
      await expect(importSection(receiver.store, raw)).rejects.toBeInstanceOf(
        MemoryExchangeError,
      );
      expect(receiver.store.all()).toEqual([]);
    });

    it('refuses an unknown key of the section and a wrong shape', () => {
      const raw = { ...sectionOf(item()), trusted: true };
      expect(codeOf(() => parseMemoryExportSection(raw))).toBe('invalid');
      expect(codeOf(() => parseMemoryExportSection(null))).toBe('invalid');
    });

    it('writes nothing when a later item is not valid', async () => {
      const bad = { ...item({ ref: 'm2' }), tier: 'x' as MemoryTier };
      await expect(
        importSection(receiver.store, sectionOf(item(), bad)),
      ).rejects.toMatchObject({ code: 'invalid' });
      expect(receiver.store.all()).toEqual([]);
    });

    it('reports a breached cap, with a message that quotes nothing', () => {
      const big = 'é'.repeat(MEMORY_EXCHANGE_LIMITS.textBytes / 2 + 1);
      const chunks = Array.from({ length: 101 }, (_, ord) => ({
        ord,
        text: 'x',
      }));
      const many = Array.from({ length: 5_001 }, () => item());
      for (const section of [
        sectionOf(item({ content: big })),
        sectionOf(item({ chunks })),
        sectionOf(...many),
      ]) {
        expect(codeOf(() => parseMemoryExportSection(section))).toBe(
          'too-large',
        );
      }
      expect(new MemoryExchangeError('too-large').message).toBe(
        'The memories are larger than the limit of the export file.',
      );
    });

    it('reports a breached cap inside a list as a cap', () => {
      const big = 'x'.repeat(MEMORY_EXCHANGE_LIMITS.textBytes + 1);
      for (const override of [
        { chunks: [{ ord: 0, text: big }] },
        { concepts: [big] },
        { files: ['a.ts', big] },
      ]) {
        const section = sectionOf(item(override));
        expect(codeOf(() => parseMemoryExportSection(section))).toBe(
          'too-large',
        );
      }
      // A wrong value next to a breached cap still makes the item invalid.
      const mixed = { ...item({ files: [big] }), tier: 'permanent' };
      expect(
        codeOf(() =>
          parseMemoryExportSection({ scope: 'workspace', items: [mixed] }),
        ),
      ).toBe('invalid');
    });

    describe('with a bad value in every entry', () => {
      const previous = z.config().customError;
      let reported = 0;

      // Zod asks this hook for the message of each value it refuses, so the
      // count is the number of bad values that were checked.
      beforeEach(() => {
        reported = 0;
        z.config({
          customError: () => {
            reported += 1;
            return undefined;
          },
        });
      });

      afterEach(() => {
        z.config({ customError: previous });
      });

      it.each([
        ['files', Array.from({ length: 190 }, (_, n) => n)],
        ['concepts', [1, 2, 3, 4, 5]],
        ['chunks', Array.from({ length: 100 }, (_, n) => n)],
      ])('stops at the first bad entry of %s', (key, values) => {
        const bad = { ...item(), tier: 'permanent', [key]: values };
        const raw = {
          scope: 'workspace',
          items: Array.from(
            { length: MEMORY_EXCHANGE_LIMITS.items },
            () => bad,
          ),
        };

        expect(codeOf(() => parseMemoryExportSection(raw))).toBe('invalid');
        // The hook is live: the first bad item reports its tier and one entry.
        expect(reported).toBeGreaterThan(0);
        expect(reported).toBeLessThanOrEqual(5);
      });
    });

    it('redacts and clamps again before it stores', async () => {
      const hostile = `read /home/dev/a.ts with ${SECRET}`;
      await importSection(
        receiver.store,
        sectionOf(
          item({
            subject: hostile,
            content: hostile,
            chunks: [{ ord: 0, text: hostile }],
            learned: hostile,
            concepts: [hostile],
            files: ['/home/dev/a.ts', '../../b.ts', 'src/ok.ts'],
            salience: 1e9,
            decayRate: -4,
          }),
        ),
      );
      const [row] = receiver.store.all();
      const stored = JSON.stringify([row, receiver.store.getChunks(row.id)]);
      expect(stored).not.toContain('/home/dev');
      expect(stored).not.toContain(SECRET);
      expect(row.files).toEqual(['src/ok.ts']);
      expect(row).toMatchObject({ salience: 1, decayRate: 0 });
    });

    it('makes one chunk from the content when the item has none', async () => {
      await importSection(receiver.store, sectionOf(item({ chunks: [] })));
      const [row] = receiver.store.all();
      expect(receiver.store.getChunks(row.id)).toMatchObject([
        { ord: 0, text: item().content, tokenCount: 5 },
      ]);
    });
  });

  describe('export caps', () => {
    it.each([
      ['a text', { content: 'x'.repeat(64 * 1024 + 1) }, ['x']],
      ['the chunks', {}, Array.from({ length: 101 }, () => 'x')],
      [
        'the files',
        { files: Array.from({ length: 1_001 }, (_, i) => `${i}`) },
        ['x'],
      ],
    ])('refuses above the cap of %s', async (_name, insert, chunks) => {
      await add(sender.store, insert, chunks);
      expect(codeOf(exportW1)).toBe('too-large');
    });

    it('refuses more than 5,000 memories, also over several tiers', () => {
      sender.fixture.db.exec('BEGIN');
      for (let i = 0; i < 5_001; i++) {
        sender.fixture.seedMemory({
          id: `row-${i}`,
          workspaceRoot: FIXTURE_ROOT_W1,
          tier: i % 2 === 0 ? 'core' : 'recall',
        });
      }
      sender.fixture.db.exec('COMMIT');
      expect(codeOf(exportW1)).toBe('too-large');
    });
  });
});

describe('MemoryStore quarantined insert', () => {
  it('sets both columns in the INSERT and leaves other inserts active', async () => {
    const { fixture, store } = await openSide();
    try {
      fixture.db.exec(
        `CREATE TABLE seen (quarantined_at INTEGER, reason TEXT);
         CREATE TEMP TRIGGER watch AFTER INSERT ON memories BEGIN
           INSERT INTO seen VALUES (NEW.quarantined_at, NEW.quarantine_reason);
         END;`,
      );
      await add(store, { quarantine: { reason: 'why' } });
      await add(store);
      expect(fixture.db.prepare('SELECT * FROM seen').all()).toEqual([
        { quarantined_at: expect.any(Number), reason: 'why' },
        { quarantined_at: null, reason: null },
      ]);
    } finally {
      fixture.close();
    }
  });
});
