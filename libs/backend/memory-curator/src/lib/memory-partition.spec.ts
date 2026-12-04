import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  MemoryOwnershipError,
  createAdmittedBotAccess,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';
import {
  ORDINARY_PRINCIPAL,
  ORDINARY_QUEUE_SCOPE,
  UNOWNED_ALL_REVISION_KEY,
  UNOWNED_NULL_REVISION_KEY,
  botCacheKeyPrincipal,
  eligibleChunkRowidsSql,
  partitionCacheScope,
  partitionPredicate,
  partitionRevisionKey,
  queueScopeFromAccess,
  queueScopePredicate,
  revisionKeyForChange,
  type QueueScope,
  type RootMode,
  type SqlFragment,
} from './memory-partition';
import {
  FIXTURE_BOT_A,
  FIXTURE_BOT_C,
  FIXTURE_ROOT_W1,
  FIXTURE_ROOT_W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
  type OwnershipCorpus,
} from './testing/memory-ownership.fixture';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error: unknown) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
  return undefined;
}

const unowned = (root: string | null | undefined): MemoryPartition => ({
  kind: 'unowned',
  root,
});
const ownedA = (root: string): MemoryPartition => ({
  kind: 'owned',
  ownerBotId: FIXTURE_BOT_A,
  root,
});
const workspace = (root: string): MemoryPartition => ({
  kind: 'workspace',
  root,
});
const MODES: readonly RootMode[] = ['search', 'exact', 'id'];

describe('partitionPredicate (SQL text)', () => {
  it.each<[RootMode, string | null | undefined, string, unknown[]]>([
    ['search', undefined, 'm.owner_bot_id IS NULL', []],
    ['search', '', 'm.owner_bot_id IS NULL', []],
    ['search', null, 'm.owner_bot_id IS NULL AND m.workspace_root IS NULL', []],
    [
      'search',
      'W1',
      'm.owner_bot_id IS NULL AND m.workspace_root IS ?',
      ['W1'],
    ],
    ['exact', undefined, 'm.owner_bot_id IS NULL', []],
    ['exact', '', 'm.owner_bot_id IS NULL AND m.workspace_root IS ?', ['']],
    ['exact', null, 'm.owner_bot_id IS NULL AND m.workspace_root IS NULL', []],
    ['exact', 'W1', 'm.owner_bot_id IS NULL AND m.workspace_root IS ?', ['W1']],
    ['id', undefined, 'm.owner_bot_id IS NULL', []],
    ['id', '', 'm.owner_bot_id IS NULL', []],
    ['id', null, 'm.owner_bot_id IS NULL', []],
    ['id', 'W1', 'm.owner_bot_id IS NULL', []],
  ])('unowned in %s mode with root %p', (mode, root, sql, params) => {
    expect(partitionPredicate(unowned(root), mode)).toEqual({ sql, params });
  });

  it.each(MODES)('owned pins owner and exact root in %s mode', (mode) => {
    expect(partitionPredicate(ownedA('W1'), mode)).toEqual({
      sql: 'm.owner_bot_id = ? AND m.workspace_root = ?',
      params: [FIXTURE_BOT_A, 'W1'],
    });
  });

  it.each(MODES)('workspace pins the exact root in %s mode', (mode) => {
    expect(partitionPredicate(workspace('W1'), mode)).toEqual({
      sql: 'm.owner_bot_id IS NULL AND m.workspace_root = ?',
      params: ['W1'],
    });
  });

  it('qualifies with a custom alias and leaves columns bare for ""', () => {
    expect(partitionPredicate(ownedA('W1'), 'id', 'mem').sql).toBe(
      'mem.owner_bot_id = ? AND mem.workspace_root = ?',
    );
    expect(partitionPredicate(unowned(null), 'exact', '').sql).toBe(
      'owner_bot_id IS NULL AND workspace_root IS NULL',
    );
  });

  it.each(['m.x', '1m', 'm; DROP TABLE memories', ' m'])(
    'rejects the alias %p',
    (alias) => {
      expect(() => partitionPredicate(unowned(undefined), 'id', alias)).toThrow(
        /Invalid SQL alias/,
      );
    },
  );

  it.each<[string, MemoryPartition, string]>([
    [
      'owned, blank bot id',
      { kind: 'owned', ownerBotId: ' ', root: 'W1' },
      'OWNER_CONTEXT_MISSING',
    ],
    [
      'owned, blank root',
      { kind: 'owned', ownerBotId: FIXTURE_BOT_A, root: '' },
      'ROOT_RULE_VIOLATION',
    ],
    [
      'workspace, blank root',
      { kind: 'workspace', root: '  ' },
      'ROOT_RULE_VIOLATION',
    ],
  ])('throws for %s', (_label, p, code) => {
    for (const mode of MODES) {
      expect(codeOf(() => partitionPredicate(p, mode))).toBe(code);
      expect(codeOf(() => partitionCacheScope(p, mode))).toBe(code);
    }
  });

  it('builds the vec0 pre-filter over active chunks of the partition', () => {
    expect(eligibleChunkRowidsSql(ownedA('W1'), 'search')).toEqual({
      sql:
        'SELECT mc.rowid FROM memory_chunks mc JOIN memories m ON m.id = mc.memory_id ' +
        'WHERE m.quarantined_at IS NULL AND m.owner_bot_id = ? AND m.workspace_root = ?',
      params: [FIXTURE_BOT_A, 'W1'],
    });
  });
});

describe('partition predicates against the fixture database', () => {
  let fixture: MemoryOwnershipFixture;
  let corpus: OwnershipCorpus;

  beforeAll(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger: makeLogger(),
      prefix: 'ptah-memory-partition-',
    });
    corpus = fixture.seedOwnershipCorpus();
  });

  afterAll(() => fixture.close());

  const memoryIds = (where: SqlFragment): string[] =>
    (
      fixture.db
        .prepare(`SELECT m.id FROM memories m WHERE ${where.sql} ORDER BY m.id`)
        .all(...where.params) as Array<{ id: string }>
    ).map((r) => r.id);

  const ids = (...keys: Array<keyof OwnershipCorpus['memories']>): string[] =>
    keys.map((k) => corpus.memories[k]).sort();

  const allUnowned = (): string[] =>
    ids(
      'cW1',
      'cW1Quarantined',
      'ordinaryW2',
      'ordinaryNullRoot',
      'ordinaryEmptyRoot',
    );

  it.each<[RootMode, string | null | undefined, () => string[]]>([
    ['search', undefined, allUnowned],
    ['search', '', allUnowned],
    ['search', null, () => ids('ordinaryNullRoot')],
    ['search', FIXTURE_ROOT_W1, () => ids('cW1', 'cW1Quarantined')],
    ['exact', undefined, allUnowned],
    ['exact', '', () => ids('ordinaryEmptyRoot')],
    ['exact', null, () => ids('ordinaryNullRoot')],
    ['exact', FIXTURE_ROOT_W1, () => ids('cW1', 'cW1Quarantined')],
    ['id', undefined, allUnowned],
    ['id', '', allUnowned],
    ['id', null, allUnowned],
    ['id', FIXTURE_ROOT_W1, allUnowned],
  ])(
    'unowned %s with root %p never reaches owned rows',
    (mode, root, expected) => {
      expect(memoryIds(partitionPredicate(unowned(root), mode))).toEqual(
        expected(),
      );
    },
  );

  it.each(MODES)('owned(A, W1) reads only A at W1 in %s mode', (mode) => {
    expect(memoryIds(partitionPredicate(corpus.partitions.aW1, mode))).toEqual(
      ids('aW1', 'aW1Quarantined'),
    );
    expect(memoryIds(partitionPredicate(corpus.partitions.aW2, mode))).toEqual(
      ids('aW2'),
    );
  });

  it.each(MODES)(
    'workspace(W1) reads only unowned W1 rows in %s mode',
    (mode) => {
      expect(
        memoryIds(partitionPredicate(corpus.partitions.cW1, mode)),
      ).toEqual(ids('cW1', 'cW1Quarantined'));
    },
  );

  it('eligible chunk rowids exclude quarantined parents and other partitions', () => {
    const chunkIds = (p: MemoryPartition): string[] => {
      const inner = eligibleChunkRowidsSql(p, 'search');
      return (
        fixture.db
          .prepare(
            `SELECT id FROM memory_chunks WHERE rowid IN (${inner.sql}) ORDER BY id`,
          )
          .all(...inner.params) as Array<{ id: string }>
      ).map((r) => r.id);
    };
    expect(chunkIds(corpus.partitions.aW1)).toEqual([corpus.chunks.aW1]);
    expect(chunkIds(corpus.partitions.cW1)).toEqual([corpus.chunks.cW1]);
    expect(chunkIds(corpus.partitions.ordinaryAll)).toEqual(
      [
        corpus.chunks.cW1,
        corpus.chunks.ordinaryW2,
        corpus.chunks.ordinaryNullRoot,
        corpus.chunks.ordinaryEmptyRoot,
      ].sort(),
    );
  });

  it.each<[keyof OwnershipCorpus['queueScopes']]>([
    ['ordinary'],
    ['aW1'],
    ['aW2'],
    ['cW1'],
  ])('queue scope %s selects exactly its own rows', (group) => {
    const where = queueScopePredicate(corpus.queueScopes[group]);
    const rows = fixture.db
      .prepare(
        `SELECT id FROM observation_queue WHERE session_id = ? AND ${where.sql} ORDER BY id`,
      )
      .all(corpus.mixedSessionId, ...where.params) as Array<{ id: number }>;
    expect(rows.map((r) => r.id)).toEqual([...corpus.queue[group]]);
  });
});

describe('partition cache scope and revision keys', () => {
  it.each<[RootMode, string | null | undefined, unknown]>([
    ['search', undefined, ['unowned', 'all']],
    ['search', '', ['unowned', 'all']],
    ['search', null, ['unowned', 'null']],
    ['search', 'W1', ['unowned', 'named', 'W1']],
    ['exact', undefined, ['unowned', 'all']],
    ['exact', '', ['unowned', 'named', '']],
    ['exact', null, ['unowned', 'null']],
    ['id', 'W1', ['unowned', 'all']],
    ['id', null, ['unowned', 'all']],
  ])('unowned %s with root %p', (mode, root, scope) => {
    expect(partitionCacheScope(unowned(root), mode)).toEqual(scope);
  });

  it.each(MODES)('owned keeps owner and root in %s mode', (mode) => {
    expect(partitionCacheScope(ownedA('W1'), mode)).toEqual([
      'owned',
      FIXTURE_BOT_A,
      'W1',
    ]);
  });

  it.each(MODES)(
    'workspace(W1) shares unowned W1 scope and revision in %s mode',
    (mode) => {
      const ws = partitionCacheScope(workspace('W1'), mode);
      const ordinary = partitionCacheScope(unowned('W1'), 'exact');
      expect(ws).toEqual(ordinary);
      expect(JSON.stringify(ws)).toBe(JSON.stringify(ordinary));
      expect(partitionRevisionKey(ws)).toEqual(partitionRevisionKey(ordinary));
      expect(partitionRevisionKey(ws)).toEqual({ map: 'unowned', key: 'W1' });
    },
  );

  it('maps scopes to distinct revision keys', () => {
    expect(partitionRevisionKey(['unowned', 'all'])).toEqual({
      map: 'unowned',
      key: UNOWNED_ALL_REVISION_KEY,
    });
    expect(partitionRevisionKey(['unowned', 'null'])).toEqual({
      map: 'unowned',
      key: UNOWNED_NULL_REVISION_KEY,
    });
    expect(partitionRevisionKey(['unowned', 'named', ''])).toEqual({
      map: 'unowned',
      key: '',
    });
    expect(partitionRevisionKey(['owned', FIXTURE_BOT_A, 'W1'])).toEqual({
      map: 'owned',
      key: JSON.stringify([FIXTURE_BOT_A, 'W1']),
    });
    expect(UNOWNED_NULL_REVISION_KEY).not.toBe(UNOWNED_ALL_REVISION_KEY);
  });

  it('a change bumps the key its readers use', () => {
    expect(revisionKeyForChange({ ownerBotId: null, root: 'W1' })).toEqual(
      partitionRevisionKey(partitionCacheScope(workspace('W1'), 'id')),
    );
    expect(revisionKeyForChange({ ownerBotId: null, root: null })).toEqual({
      map: 'unowned',
      key: UNOWNED_NULL_REVISION_KEY,
    });
    expect(revisionKeyForChange({ ownerBotId: null, root: '' })).toEqual({
      map: 'unowned',
      key: '',
    });
    expect(
      revisionKeyForChange({ ownerBotId: FIXTURE_BOT_A, root: 'W1' }),
    ).toEqual(partitionRevisionKey(partitionCacheScope(ownedA('W1'), 'id')));
  });

  it('separates the ordinary principal from a bot principal', () => {
    const access = createAdmittedBotAccess({
      principalBotId: FIXTURE_BOT_C,
      partition: workspace('W1'),
      runRoot: 'W1',
    });
    expect(ORDINARY_PRINCIPAL).toEqual(['ordinary']);
    expect(botCacheKeyPrincipal(access)).toEqual(['bot', FIXTURE_BOT_C]);
  });
});

describe('queue scopes', () => {
  it('builds the ordinary predicate', () => {
    expect(queueScopePredicate(ORDINARY_QUEUE_SCOPE)).toEqual({
      sql: 'owner_bot_id IS NULL AND acting_bot_id IS NULL',
      params: [],
    });
    expect(queueScopePredicate(ORDINARY_QUEUE_SCOPE, 'q').sql).toBe(
      'q.owner_bot_id IS NULL AND q.acting_bot_id IS NULL',
    );
  });

  it('builds the bot predicate with actor, owner and exact root', () => {
    const scope: QueueScope = {
      kind: 'bot',
      actingBotId: FIXTURE_BOT_C,
      ownerBotId: null,
      root: FIXTURE_ROOT_W1,
    };
    expect(queueScopePredicate(scope)).toEqual({
      sql: 'acting_bot_id = ? AND owner_bot_id IS ? AND workspace_root = ?',
      params: [FIXTURE_BOT_C, null, FIXTURE_ROOT_W1],
    });
  });

  it.each<[string, QueueScope, string]>([
    [
      'blank actor',
      { kind: 'bot', actingBotId: '', ownerBotId: null, root: 'W1' },
      'OWNER_CONTEXT_MISSING',
    ],
    [
      'blank root',
      {
        kind: 'bot',
        actingBotId: FIXTURE_BOT_A,
        ownerBotId: FIXTURE_BOT_A,
        root: ' ',
      },
      'ROOT_RULE_VIOLATION',
    ],
  ])('rejects a bot scope with a %s', (_label, scope, code) => {
    expect(codeOf(() => queueScopePredicate(scope))).toBe(code);
  });

  it('derives owned and workspace scopes from an admitted access', () => {
    const owned = createAdmittedBotAccess({
      principalBotId: FIXTURE_BOT_A,
      partition: ownedA(FIXTURE_ROOT_W2),
      runRoot: FIXTURE_ROOT_W2,
    });
    expect(queueScopeFromAccess(owned)).toEqual({
      kind: 'bot',
      actingBotId: FIXTURE_BOT_A,
      ownerBotId: FIXTURE_BOT_A,
      root: FIXTURE_ROOT_W2,
    });
    const ws = createAdmittedBotAccess({
      principalBotId: FIXTURE_BOT_C,
      partition: workspace(FIXTURE_ROOT_W1),
      runRoot: FIXTURE_ROOT_W1,
    });
    expect(queueScopeFromAccess(ws)).toEqual({
      kind: 'bot',
      actingBotId: FIXTURE_BOT_C,
      ownerBotId: null,
      root: FIXTURE_ROOT_W1,
    });
  });
});
