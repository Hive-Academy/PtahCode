/**
 * `MemoryStore.discardQuarantinedImports` on a real migrated database. A row is
 * deleted only while it is an import held for review in exactly that scope.
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import { MEMORY_IMPORT_QUARANTINE_REASON } from './exchange/memory-import-quarantine';
import { MemoryStore } from './memory.store';
import {
  FIXTURE_BOT_A,
  FIXTURE_ROOT_W1,
  FIXTURE_ROOT_W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
  type SeedMemoryInput,
} from './testing/memory-ownership.fixture';

describe('MemoryStore.discardQuarantinedImports', () => {
  let fixture: MemoryOwnershipFixture;
  let store: MemoryStore;

  beforeEach(async () => {
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as Logger;
    fixture = await createMemoryOwnershipFixture({
      logger,
      prefix: 'ptah-memory-discard-',
    });
    store = new MemoryStore(
      logger,
      fixture.connection,
      { dim: 384, modelId: '', embed: async () => [] } as unknown as IEmbedder,
      {
        available: false,
        getStatus: () => ({ available: false }),
      } as unknown as VecStatusService,
      null,
      fixture.liveness,
    );
  });

  afterEach(() => fixture.close());

  function hold(content: string, workspaceRoot: string | null) {
    return store.insertMemoryWithChunks(
      {
        tier: 'recall',
        kind: 'fact',
        content,
        workspaceRoot,
        concepts: ['paging'],
        quarantine: { reason: MEMORY_IMPORT_QUARANTINE_REASON },
      },
      [content, 'zephyr passage'].map((text, ord) => ({
        ord,
        text,
        tokenCount: 1,
      })),
    );
  }

  const storedIds = () =>
    store
      .all()
      .map((memory) => String(memory.id))
      .sort();
  const count = (sql: string, ...params: unknown[]) =>
    (fixture.connection.db.prepare(sql).get(...params) as { n: number }).n;

  it('deletes a held import with its chunks and index rows', async () => {
    const id = await hold('first', FIXTURE_ROOT_W1);
    const kept = await hold('second', FIXTURE_ROOT_W1);

    expect(store.discardQuarantinedImports([id], FIXTURE_ROOT_W1)).toEqual({
      discarded: 1,
    });

    expect(storedIds()).toEqual([kept]);
    expect(
      count('SELECT COUNT(*) AS n FROM memory_chunks WHERE memory_id = ?', id),
    ).toBe(0);
    expect(
      count(
        `SELECT COUNT(*) AS n FROM memory_chunks_fts WHERE memory_chunks_fts MATCH 'zephyr'`,
      ),
    ).toBe(1);
    expect(
      count(
        'SELECT COUNT(*) AS n FROM memory_concepts_fts WHERE memory_id = ?',
        id,
      ),
    ).toBe(0);
  });

  it('keeps a memory that was accepted after it was listed', async () => {
    const id = await hold('accepted', FIXTURE_ROOT_W1);
    const listed = store.listQuarantined({
      workspaceRoot: FIXTURE_ROOT_W1,
      reason: MEMORY_IMPORT_QUARANTINE_REASON,
    }).rows;
    store.restoreQuarantined({ ids: [id] }, FIXTURE_ROOT_W1);
    const revision = store.getWriteCounter(FIXTURE_ROOT_W1);

    expect(
      store.discardQuarantinedImports(
        listed.map((row) => row.id),
        FIXTURE_ROOT_W1,
      ),
    ).toEqual({ discarded: 0 });

    expect(store.getActiveById(listed[0].id)?.content).toBe('accepted');
    expect(store.getWriteCounter(FIXTURE_ROOT_W1)).toBe(revision);
  });

  it('counts only the rows that it deleted', async () => {
    const held = await hold('held', FIXTURE_ROOT_W1);
    const accepted = await hold('accepted', FIXTURE_ROOT_W1);
    store.restoreQuarantined({ ids: [accepted] }, FIXTURE_ROOT_W1);

    expect(
      store.discardQuarantinedImports(
        [held, held, accepted, 'missing'],
        FIXTURE_ROOT_W1,
      ),
    ).toEqual({ discarded: 1 });
    expect(storedIds()).toEqual([accepted]);
  });

  it('keeps every row that is not an import held in that scope', () => {
    fixture.seedBot(FIXTURE_BOT_A);
    const held = { quarantineReason: MEMORY_IMPORT_QUARANTINE_REASON };
    const rows: SeedMemoryInput[] = [
      { id: 'other-root', workspaceRoot: FIXTURE_ROOT_W2, ...held },
      { id: 'spaced-root', workspaceRoot: `${FIXTURE_ROOT_W1} `, ...held },
      { id: 'unscoped', workspaceRoot: null, ...held },
      {
        id: 'rule-held',
        workspaceRoot: FIXTURE_ROOT_W1,
        quarantineReason: 'rule:some-rule',
      },
      { id: 'active', workspaceRoot: FIXTURE_ROOT_W1 },
      {
        id: 'bot-owned',
        workspaceRoot: FIXTURE_ROOT_W1,
        ownerBotId: FIXTURE_BOT_A,
        ...held,
      },
    ];
    for (const row of rows) fixture.seedMemory(row);
    const ids = rows.map((row) => row.id);

    expect(store.discardQuarantinedImports(ids, FIXTURE_ROOT_W1)).toEqual({
      discarded: 0,
    });
    expect(storedIds()).toEqual([...ids].sort());

    // `null` is the unscoped rows, not every workspace.
    expect(store.discardQuarantinedImports(ids, null)).toEqual({
      discarded: 1,
    });
    expect(storedIds()).toEqual(ids.filter((id) => id !== 'unscoped').sort());
  });

  it('advances the search revision of the scope once per call', async () => {
    const ids = [
      await hold('first', FIXTURE_ROOT_W1),
      await hold('second', FIXTURE_ROOT_W1),
    ];
    const before = store.getWriteCounter(FIXTURE_ROOT_W1);
    store.discardQuarantinedImports(ids, FIXTURE_ROOT_W1);
    expect(store.getWriteCounter(FIXTURE_ROOT_W1)).toBe(before + 1);
  });
});
