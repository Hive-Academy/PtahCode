import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  MemoryOwnershipError,
  type MemoryOwnershipErrorCode,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';
import type { MemoryWriteRequest } from '@ptah-extension/platform-core';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import {
  MemoryWriterAdapter,
  formatSeedPrefix,
  parseSeedPrefix,
  sha256Hex,
} from './memory-writer.adapter';
import { MemoryStore } from './memory.store';
import { memoryId, type Memory } from './memory.types';
import {
  FIXTURE_BOT_A,
  FIXTURE_BOT_C,
  FIXTURE_ROOT_W1,
  FIXTURE_ROOT_W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
  type OwnershipCorpus,
} from './testing/memory-ownership.fixture';

interface StoreMock {
  findBySubjectAndTier: jest.Mock;
  forget: jest.Mock;
  insertMemoryWithChunks: jest.Mock;
}

interface LoggerMock {
  debug: jest.Mock;
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
}

function makeStore(initial: readonly Memory[] = []): StoreMock {
  const memories = [...initial];
  return {
    findBySubjectAndTier: jest.fn(
      (subject: string, tier: string): readonly Memory[] =>
        memories.filter((m) => m.subject === subject && m.tier === tier),
    ),
    forget: jest.fn(),
    insertMemoryWithChunks: jest.fn(
      async () => 'new-id-' + (Math.random() * 1e6).toFixed(0),
    ),
  };
}

function makeLogger(): LoggerMock {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function makeAdapter(
  store: StoreMock,
  logger: LoggerMock,
): MemoryWriterAdapter {
  return new MemoryWriterAdapter(
    store as unknown as MemoryStore,
    logger as unknown as Logger,
  );
}

function makeMemory(overrides: Partial<Memory> = {}): Memory {
  const now = Date.now();
  return {
    id: memoryId('mem-' + now),
    sessionId: null,
    workspaceRoot: '/workspace/foo',
    tier: 'core',
    kind: 'preference',
    subject: 'project-profile',
    content: 'body',
    sourceMessageIds: [],
    salience: 1,
    decayRate: 0,
    hits: 0,
    pinned: true,
    createdAt: now,
    updatedAt: now,
    lastUsedAt: now,
    expiresAt: null,
    request: null,
    investigated: null,
    learned: null,
    completed: null,
    nextSteps: null,
    type: 'discovery',
    concepts: [],
    files: [],
    ...overrides,
  };
}

const FP = '0123456789abcdef';
const FP_OTHER = 'fedcba9876543210';

const baseReq = {
  workspaceFingerprint: FP,
  workspaceRoot: '/workspace/foo',
  subject: 'project-profile',
  content: 'Hello world',
  tier: 'core' as const,
  kind: 'preference' as const,
  pinned: true,
};

describe('MemoryWriterAdapter.upsert', () => {
  it('upsert-inserts-when-no-match: writes a new memory with the prefix line', async () => {
    const store = makeStore([]);
    const logger = makeLogger();
    const adapter = makeAdapter(store, logger);

    const result = await adapter.upsert(baseReq);

    expect(store.findBySubjectAndTier).toHaveBeenCalledWith(
      'project-profile',
      'core',
      { kind: 'unowned', root: undefined },
    );
    expect(store.forget).not.toHaveBeenCalled();
    expect(store.insertMemoryWithChunks).toHaveBeenCalledTimes(1);
    const [insert, chunks] = store.insertMemoryWithChunks.mock.calls[0] as [
      {
        content: string;
        subject: string;
        workspaceRoot: string;
        tier: string;
        kind: string;
        pinned: boolean;
        salience: number;
        decayRate: number;
        sourceMessageIds: readonly string[];
        expiresAt: null;
        sessionId: null;
      },
      ReadonlyArray<{ ord: number; text: string; tokenCount: number }>,
    ];
    expect(insert.content.startsWith('<!-- ptah-seed:hash=')).toBe(true);
    expect(
      /^<!-- ptah-seed:hash=[a-f0-9]{64};fp=[a-f0-9]{16};v=1 -->\n/.test(
        insert.content,
      ),
    ).toBe(true);
    expect(insert.subject).toBe('project-profile');
    expect(insert.workspaceRoot).toBe('/workspace/foo');
    expect(insert.tier).toBe('core');
    expect(insert.kind).toBe('preference');
    expect(insert.pinned).toBe(true);
    expect(insert.salience).toBe(1.0);
    expect(insert.decayRate).toBe(0);
    expect(insert.sourceMessageIds).toEqual([]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].ord).toBe(0);
    expect(chunks[0].text).toBe(insert.content);
    expect(chunks[0].tokenCount).toBeGreaterThanOrEqual(1);
    expect(result.status).toBe('inserted');
    expect(typeof result.id).toBe('string');
  });

  it('upsert-replaces-when-content-changed: forgets existing then inserts', async () => {
    const oldHash = sha256Hex('project-profile old-content');
    const existing = makeMemory({
      id: memoryId('existing-1'),
      content: formatSeedPrefix(oldHash, FP) + 'old-content',
    });
    const store = makeStore([existing]);
    const logger = makeLogger();
    const adapter = makeAdapter(store, logger);

    const result = await adapter.upsert({ ...baseReq, content: 'new-content' });

    expect(store.forget).toHaveBeenCalledTimes(1);
    expect(store.forget).toHaveBeenCalledWith(existing.id);
    expect(store.insertMemoryWithChunks).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('replaced');
  });

  it('upsert-skips-when-hash-unchanged: zero forget, zero insert, debug log', async () => {
    const hash = sha256Hex('project-profile Hello world');
    const existing = makeMemory({
      id: memoryId('existing-unchanged'),
      content: formatSeedPrefix(hash, FP) + 'Hello world',
    });
    const store = makeStore([existing]);
    const logger = makeLogger();
    const adapter = makeAdapter(store, logger);

    const result = await adapter.upsert(baseReq);

    expect(store.forget).not.toHaveBeenCalled();
    expect(store.insertMemoryWithChunks).not.toHaveBeenCalled();
    expect(result).toEqual({ status: 'unchanged', id: existing.id });
    expect(logger.debug).toHaveBeenCalledWith(
      "[SetupWizard] Memory 'project-profile' unchanged; skipping reseed",
    );
  });

  it('upsert-survives-workspace-move: matches by fingerprint regardless of workspaceRoot', async () => {
    const hash = sha256Hex('project-profile Hello world');
    const existing = makeMemory({
      id: memoryId('existing-moved'),
      workspaceRoot: '/old/path',
      content: formatSeedPrefix(hash, FP) + 'Hello world',
    });
    const store = makeStore([existing]);
    const logger = makeLogger();
    const adapter = makeAdapter(store, logger);

    // Same content, new workspaceRoot — should be unchanged.
    const r1 = await adapter.upsert({
      ...baseReq,
      workspaceRoot: '/new/path',
      content: 'Hello world',
    });
    expect(r1).toEqual({ status: 'unchanged', id: existing.id });
    expect(store.forget).not.toHaveBeenCalled();
    expect(store.insertMemoryWithChunks).not.toHaveBeenCalled();

    // Now change content — should replace and write with new workspaceRoot.
    const r2 = await adapter.upsert({
      ...baseReq,
      workspaceRoot: '/new/path',
      content: 'Different body',
    });
    expect(r2.status).toBe('replaced');
    expect(store.forget).toHaveBeenCalledWith(existing.id);
    expect(store.insertMemoryWithChunks).toHaveBeenCalledTimes(1);
    const [insert] = store.insertMemoryWithChunks.mock.calls[0] as [
      { workspaceRoot: string },
      unknown,
    ];
    expect(insert.workspaceRoot).toBe('/new/path');
  });

  it('prefix-format-roundtrip: format then parse recovers the same fields', () => {
    const hash = sha256Hex('subj content');
    const fp = '0123456789abcdef';
    const prefixed = formatSeedPrefix(hash, fp) + 'arbitrary body';
    expect(parseSeedPrefix(prefixed)).toEqual({ hash, fp });

    // Body without prefix returns null.
    expect(parseSeedPrefix('just some markdown body')).toBeNull();
    expect(
      parseSeedPrefix('<!-- ptah-seed:hash=tooShort;fp=zz;v=1 -->\nbody'),
    ).toBeNull();
    // Wrong version line.
    expect(
      parseSeedPrefix(
        `<!-- ptah-seed:hash=${'a'.repeat(64)};fp=${'b'.repeat(16)};v=2 -->\nbody`,
      ),
    ).toBeNull();
  });

  it('multiple-stale-matches-cleanup: forgets all matches, inserts one new entry', async () => {
    const someHash = sha256Hex('whatever');
    const m1 = makeMemory({
      id: memoryId('stale-1'),
      content: formatSeedPrefix(someHash, FP) + 'a',
    });
    const m2 = makeMemory({
      id: memoryId('stale-2'),
      content: formatSeedPrefix(someHash, FP) + 'b',
    });
    const m3 = makeMemory({
      id: memoryId('stale-3'),
      content: formatSeedPrefix(someHash, FP) + 'c',
    });
    // Decoy: different fingerprint, must NOT be touched.
    const decoy = makeMemory({
      id: memoryId('decoy'),
      content: formatSeedPrefix(someHash, FP_OTHER) + 'd',
    });
    const store = makeStore([m1, m2, m3, decoy]);
    const logger = makeLogger();
    const adapter = makeAdapter(store, logger);

    const result = await adapter.upsert(baseReq);

    expect(store.forget).toHaveBeenCalledTimes(3);
    expect(store.forget).toHaveBeenCalledWith(m1.id);
    expect(store.forget).toHaveBeenCalledWith(m2.id);
    expect(store.forget).toHaveBeenCalledWith(m3.id);
    expect(store.forget).not.toHaveBeenCalledWith(decoy.id);
    expect(store.insertMemoryWithChunks).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('replaced');
  });
});

// ---------------------------------------------------------------------------
// Ownership (bots phase 2a, B3b): real migrated fixture database.
// ---------------------------------------------------------------------------

const FIXTURE_BOT_B = '00000000-0000-4000-8000-00000000000b';
const SEED_SUBJECT = 'project-profile';

function makeEmbedder(): IEmbedder {
  return {
    embed: jest.fn(async () => []),
    dim: 384,
  } as unknown as IEmbedder;
}

/** Vec off: these specs cover the row and chunk paths only. */
function makeVecStatus(): VecStatusService {
  return {
    available: false,
    getStatus: () => ({ available: false }),
    on: () => ({ dispose: () => undefined }),
    refresh: () => undefined,
  } as unknown as VecStatusService;
}

async function ownershipCode(
  fn: () => Promise<unknown>,
): Promise<MemoryOwnershipErrorCode | 'none'> {
  try {
    await fn();
  } catch (error: unknown) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
  return 'none';
}

type DbRow = Record<string, unknown>;

/** Whether a stored row (by owner and root) belongs to `p`. */
function inPartition(
  p: MemoryPartition,
  owner: unknown,
  root: unknown,
): boolean {
  switch (p.kind) {
    case 'owned':
      return owner === p.ownerBotId && root === p.root;
    case 'workspace':
      return owner === null && root === p.root;
    case 'unowned':
      return owner === null && (p.root === undefined || root === p.root);
  }
}

describe('MemoryWriterAdapter ownership (real fixture database)', () => {
  let fixture: MemoryOwnershipFixture;
  let corpus: OwnershipCorpus;
  let store: MemoryStore;
  let adapter: MemoryWriterAdapter;
  let aW1: MemoryPartition;
  let bW1: MemoryPartition;
  let cW1: MemoryPartition;
  const ordinary: MemoryPartition = { kind: 'unowned', root: undefined };

  const req = (
    content: string,
    workspaceRoot: string = FIXTURE_ROOT_W1,
  ): MemoryWriteRequest => ({
    workspaceFingerprint: FP,
    workspaceRoot,
    subject: SEED_SUBJECT,
    content,
    tier: 'core',
    kind: 'preference',
    pinned: true,
  });

  const memoryRows = (): DbRow[] =>
    fixture.db.prepare('SELECT * FROM memories ORDER BY id').all() as DbRow[];

  const chunkRows = (): DbRow[] =>
    fixture.db
      .prepare(
        `SELECT c.*, m.owner_bot_id AS parent_owner, m.workspace_root AS parent_root
           FROM memory_chunks c JOIN memories m ON m.id = c.memory_id
          ORDER BY c.id`,
      )
      .all() as DbRow[];

  /** Every memory and chunk row outside `p`, with every column. */
  const outside = (
    p: MemoryPartition,
  ): { memories: DbRow[]; chunks: DbRow[] } => ({
    memories: memoryRows().filter(
      (r) => !inPartition(p, r['owner_bot_id'], r['workspace_root']),
    ),
    chunks: chunkRows().filter(
      (r) => !inPartition(p, r['parent_owner'], r['parent_root']),
    ),
  });

  const everything = (): { memories: DbRow[]; chunks: DbRow[] } => ({
    memories: memoryRows(),
    chunks: chunkRows(),
  });

  const subjectRows = (): DbRow[] =>
    fixture.db
      .prepare(
        'SELECT id, owner_bot_id, workspace_root FROM memories WHERE subject = ? ORDER BY id',
      )
      .all(SEED_SUBJECT) as DbRow[];

  /** Writes in `p` and asserts that every row outside `p` is byte-identical. */
  async function writeIsolated(
    p: MemoryPartition,
    write: () => Promise<{ status: string; id: string }>,
  ): Promise<{ status: string; id: string }> {
    const before = outside(p);
    const result = await write();
    expect(outside(p)).toEqual(before);
    return result;
  }

  beforeEach(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger: makeLogger() as unknown as Logger,
      prefix: 'ptah-memory-writer-ownership-',
    });
    corpus = fixture.seedOwnershipCorpus();
    fixture.seedBot(FIXTURE_BOT_B);
    store = new MemoryStore(
      makeLogger() as unknown as Logger,
      fixture.connection,
      makeEmbedder(),
      makeVecStatus(),
      null,
      fixture.liveness,
    );
    adapter = new MemoryWriterAdapter(store, makeLogger() as unknown as Logger);
    aW1 = corpus.partitions.aW1;
    cW1 = corpus.partitions.cW1;
    bW1 = { kind: 'owned', ownerBotId: FIXTURE_BOT_B, root: FIXTURE_ROOT_W1 };
  });

  afterEach(() => fixture.close());

  it('2a.3 collision: A, B and ordinary write the same subject and each touches only its own partition', async () => {
    const a1 = await writeIsolated(aW1, () =>
      adapter.upsertOwned(aW1, FIXTURE_BOT_A, req('v1')),
    );
    expect(a1.status).toBe('inserted');

    // B does not see A's identical row.
    const b1 = await writeIsolated(bW1, () =>
      adapter.upsertOwned(bW1, FIXTURE_BOT_B, req('v1')),
    );
    expect(b1.status).toBe('inserted');

    // The ordinary upsert sees neither owned row, even with fingerprint and hash equal.
    const o1 = await writeIsolated(ordinary, () => adapter.upsert(req('v1')));
    expect(o1.status).toBe('inserted');

    expect(subjectRows()).toEqual(
      expect.arrayContaining([
        {
          id: a1.id,
          owner_bot_id: FIXTURE_BOT_A,
          workspace_root: FIXTURE_ROOT_W1,
        },
        {
          id: b1.id,
          owner_bot_id: FIXTURE_BOT_B,
          workspace_root: FIXTURE_ROOT_W1,
        },
        { id: o1.id, owner_bot_id: null, workspace_root: FIXTURE_ROOT_W1 },
      ]),
    );
    expect(subjectRows()).toHaveLength(3);

    // Identical content: exactly { unchanged, same id }, and nothing written anywhere.
    const revisionA = store.getPartitionRevision(aW1, 'exact');
    const all = everything();
    const aSame = await adapter.upsertOwned(aW1, FIXTURE_BOT_A, req('v1'));
    expect(aSame).toEqual({ status: 'unchanged', id: a1.id });
    expect(everything()).toEqual(all);
    expect(store.getPartitionRevision(aW1, 'exact')).toBe(revisionA);

    // Changed content: { replaced, new id }, other partitions byte-identical.
    const a2 = await writeIsolated(aW1, () =>
      adapter.upsertOwned(aW1, FIXTURE_BOT_A, req('v2')),
    );
    expect(a2).toEqual({ status: 'replaced', id: expect.any(String) });
    expect(a2.id).not.toBe(a1.id);
    expect(store.getById(memoryId(a1.id), aW1)).toBeNull();
    expect(store.getById(memoryId(a2.id), aW1)?.content).toContain('v2');

    const b2 = await writeIsolated(bW1, () =>
      adapter.upsertOwned(bW1, FIXTURE_BOT_B, req('v2')),
    );
    expect(b2.status).toBe('replaced');
    expect(b2.id).not.toBe(b1.id);

    // Ordinary replace deletes only its own row; the owned rows survive untouched.
    const o2 = await writeIsolated(ordinary, () => adapter.upsert(req('v2')));
    expect(o2.status).toBe('replaced');
    expect(o2.id).not.toBe(o1.id);
    const oSame = await adapter.upsert(req('v2'));
    expect(oSame).toEqual({ status: 'unchanged', id: o2.id });

    expect(subjectRows()).toHaveLength(3);
  });

  it('2a.3 collision: C (workspace W1) never sees A@W1, unowned W2 or NULL-root rows', async () => {
    const a1 = await adapter.upsertOwned(aW1, FIXTURE_BOT_A, req('v1'));
    const w2 = await adapter.upsert(req('v1', FIXTURE_ROOT_W2));
    expect(w2.status).toBe('inserted');
    const hash = sha256Hex(`${SEED_SUBJECT} v1`);
    const nullRootId = fixture.seedMemory({
      id: 'mem-seed-null-root',
      workspaceRoot: null,
      tier: 'core',
      kind: 'preference',
      subject: SEED_SUBJECT,
      content: formatSeedPrefix(hash, FP) + 'v1',
    });

    // Identical fingerprint and hash exist in three other places: C still inserts.
    const c1 = await writeIsolated(cW1, () =>
      adapter.upsertOwned(cW1, FIXTURE_BOT_C, req('v1')),
    );
    expect(c1.status).toBe('inserted');
    expect(subjectRows()).toEqual(
      expect.arrayContaining([
        { id: c1.id, owner_bot_id: null, workspace_root: FIXTURE_ROOT_W1 },
      ]),
    );

    const all = everything();
    expect(await adapter.upsertOwned(cW1, FIXTURE_BOT_C, req('v1'))).toEqual({
      status: 'unchanged',
      id: c1.id,
    });
    expect(everything()).toEqual(all);

    const c2 = await writeIsolated(cW1, () =>
      adapter.upsertOwned(cW1, FIXTURE_BOT_C, req('v2')),
    );
    expect(c2).toEqual({ status: 'replaced', id: expect.any(String) });
    expect(c2.id).not.toBe(c1.id);

    const ids = subjectRows().map((r) => r['id']);
    expect(ids).toEqual(
      expect.arrayContaining([a1.id, w2.id, nullRootId, c2.id]),
    );
    expect(ids).toHaveLength(4);
  });

  it('refuses a request root other than the partition root, writing nothing', async () => {
    const all = everything();
    expect(
      await ownershipCode(() =>
        adapter.upsertOwned(
          cW1,
          FIXTURE_BOT_C,
          req('elsewhere', FIXTURE_ROOT_W2),
        ),
      ),
    ).toBe('ROOT_RULE_VIOLATION');
    expect(everything()).toEqual(all);
  });

  it('refuses an unowned partition with OWNER_CONTEXT_MISSING, writing nothing', async () => {
    const all = everything();
    expect(
      await ownershipCode(() =>
        adapter.upsertOwned(
          { kind: 'unowned', root: FIXTURE_ROOT_W1 },
          FIXTURE_BOT_A,
          req('v1'),
        ),
      ),
    ).toBe('OWNER_CONTEXT_MISSING');
    expect(everything()).toEqual(all);
  });

  it('second connection (d, upsert): a bot tombstoned elsewhere makes upsertOwned throw OWNER_NOT_LIVE with no write', async () => {
    const a1 = await adapter.upsertOwned(aW1, FIXTURE_BOT_A, req('v1'));
    expect(a1.status).toBe('inserted');
    const revisionA = store.getPartitionRevision(aW1, 'exact');

    fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');
    const all = everything();

    expect(
      await ownershipCode(() =>
        adapter.upsertOwned(aW1, FIXTURE_BOT_A, req('v2')),
      ),
    ).toBe('OWNER_NOT_LIVE');
    // Identical content is refused too: liveness runs before the unchanged check.
    expect(
      await ownershipCode(() =>
        adapter.upsertOwned(aW1, FIXTURE_BOT_A, req('v1')),
      ),
    ).toBe('OWNER_NOT_LIVE');

    expect(everything()).toEqual(all);
    expect(store.getPartitionRevision(aW1, 'exact')).toBe(revisionA);

    // The ordinary path is unaffected by the bot tombstone.
    expect((await adapter.upsert(req('v1'))).status).toBe('inserted');
  });
});
