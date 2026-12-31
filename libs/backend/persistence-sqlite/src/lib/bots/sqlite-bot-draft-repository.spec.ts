import 'reflect-metadata';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import { createMockLogger } from '../testing/mock-logger';
import { registerPersistenceSqliteServices } from '../di/register';
import { PERSISTENCE_TOKENS } from '../di/tokens';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { sql } from '../migrations/0107_bot_drafts';
import {
  SqliteBotDraftRepository,
  type BotDraftRow,
} from './sqlite-bot-draft-repository';

function value(input: unknown): SQLInputValue {
  if (
    input === null ||
    typeof input === 'string' ||
    typeof input === 'number' ||
    typeof input === 'bigint' ||
    input instanceof Uint8Array
  )
    return input;
  throw new Error('Unexpected SQL parameter');
}

function open(path = ':memory:') {
  const raw = new DatabaseSync(path);
  raw.exec(
    'PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 20;',
  );
  raw.exec(sql);
  const db: SqliteDatabase = {
    exec: (text) => raw.exec(text),
    prepare: (text) => {
      const stmt = raw.prepare(text);
      return {
        run: (...params: unknown[]) => {
          const result = stmt.run(...params.map(value));
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get: (...params: unknown[]) => stmt.get(...params.map(value)),
        all: (...params: unknown[]) => stmt.all(...params.map(value)),
        iterate: function* (...params: unknown[]) {
          yield* stmt.iterate(...params.map(value));
        },
      };
    },
    pragma: (pragma) => raw.exec(`PRAGMA ${pragma}`),
    close: () => raw.close(),
    get open() {
      return raw.isOpen;
    },
    get inTransaction() {
      return raw.isTransaction;
    },
    transaction: (fn) => fn,
  };
  const repo = new SqliteBotDraftRepository({ db });
  return { raw, db, repo };
}

function makeRow(overrides: Partial<BotDraftRow> = {}): BotDraftRow {
  const now = 1000;
  return {
    draftId: randomUUID(),
    sessionId: 'session-1',
    rootSessionId: 'root-session-1',
    sessionKind: 'top-level',
    sessionTitle: null,
    workspaceRoot: '/workspace',
    surface: 'chat',
    operation: 'create',
    targetBotId: null,
    baseRevision: null,
    status: 'pending-review',
    draftRevision: 1,
    clientKey: null,
    normalizedName: 'reviewer',
    proposedJson: '{"name":"Reviewer"}',
    proposedHash: 'a'.repeat(64),
    rationale: 'Helps review pull requests',
    hintsJson: '[]',
    suggestedJson: '{}',
    createdAt: now,
    updatedAt: now,
    expiresAt: now + 72 * 60 * 60 * 1000,
    absoluteExpiresAt: now + 7 * 24 * 60 * 60 * 1000,
    supersededBy: null,
    acceptClaim: null,
    acceptClaimedAt: null,
    resultJson: null,
    editedByUser: false,
    finalName: null,
    ...overrides,
  };
}

describe('SqliteBotDraftRepository', () => {
  let store: ReturnType<typeof open>;

  beforeEach(() => {
    store = open();
  });

  afterEach(() => {
    store.raw.close();
  });

  it('stores accepted name and edit metadata atomically with the claim', () => {
    const row = makeRow();
    store.repo.insert(row);
    expect(
      store.repo.claimAccept(row.draftId, 1, row.proposedHash, 'claim', 2000, {
        finalName: 'Edited',
        editedByUser: true,
      }),
    ).toBe(true);
    expect(store.repo.get(row.draftId)).toMatchObject({
      status: 'accepting',
      finalName: 'Edited',
      editedByUser: true,
    });
    expect(
      store.repo.claimAccept(row.draftId, 1, row.proposedHash, 'other', 2001, {
        finalName: 'Wrong',
        editedByUser: false,
      }),
    ).toBe(false);
    expect(store.repo.get(row.draftId)).toMatchObject({
      finalName: 'Edited',
      editedByUser: true,
    });
    expect(store.repo.releaseAccept(row.draftId, 'claim')).toBe(true);
    expect(store.repo.get(row.draftId)).toMatchObject({
      status: 'pending-review',
      finalName: null,
      editedByUser: false,
    });
  });

  it('applies the SQL idempotently without losing existing rows', () => {
    const row = makeRow({ clientKey: 'k1' });
    store.repo.insert(row);
    expect(() => store.raw.exec(sql)).not.toThrow();
    expect(store.repo.get(row.draftId)).toEqual(row);
  });

  it('inserts and reads all fields back (including null sessionTitle), storing editedByUser as INTEGER 0/1', () => {
    const rowFalse = makeRow({
      sessionId: 'child-session-1',
      rootSessionId: 'root-1',
      sessionKind: 'child',
      sessionTitle: null,
      surface: 'team-builder',
      operation: 'update',
      targetBotId: randomUUID(),
      baseRevision: 3,
      workspaceRoot: null,
      rationale: null,
      editedByUser: false,
    });
    const rowTrue = makeRow({
      sessionKind: 'top-level',
      sessionTitle: 'Main Chat',
      editedByUser: true,
      finalName: 'Final Bot',
      resultJson: '{"botId":"b1"}',
    });
    store.repo.insert(rowFalse);
    store.repo.insert(rowTrue);

    expect(store.repo.get(rowFalse.draftId)).toEqual(rowFalse);
    expect(store.repo.get(rowFalse.draftId)?.sessionTitle).toBeNull();
    expect(store.repo.get(rowTrue.draftId)).toEqual(rowTrue);
    expect(store.repo.get('missing-id')).toBeNull();

    const rawFalse = store.raw
      .prepare('SELECT edited_by_user FROM bot_drafts WHERE draft_id = ?')
      .get(rowFalse.draftId) as { edited_by_user: number };
    const rawTrue = store.raw
      .prepare('SELECT edited_by_user FROM bot_drafts WHERE draft_id = ?')
      .get(rowTrue.draftId) as { edited_by_user: number };
    expect(rawFalse.edited_by_user).toBe(0);
    expect(rawTrue.edited_by_user).toBe(1);
  });

  it('rejects invalid session_kind via CHECK constraint', () => {
    const invalidRow = makeRow({
      sessionKind: 'subagent' as BotDraftRow['sessionKind'],
    });
    expect(() => store.repo.insert(invalidRow)).toThrow();
  });

  it('enforces unique (session_id, client_key) when client_key is non-null, and allows multiple nulls', () => {
    const first = makeRow({ sessionId: 's1', clientKey: 'ck-1' });
    const duplicateSameSession = makeRow({
      sessionId: 's1',
      clientKey: 'ck-1',
    });
    const otherSessionSameKey = makeRow({ sessionId: 's2', clientKey: 'ck-1' });
    const nullKeyA = makeRow({ sessionId: 's1', clientKey: null });
    const nullKeyB = makeRow({ sessionId: 's1', clientKey: null });

    store.repo.insert(first);
    expect(() => store.repo.insert(duplicateSameSession)).toThrow();
    expect(() => store.repo.insert(otherSessionSameKey)).not.toThrow();
    expect(() => store.repo.insert(nullKeyA)).not.toThrow();
    expect(() => store.repo.insert(nullKeyB)).not.toThrow();

    expect(store.repo.findByClientKey('s1', 'ck-1')).toEqual(first);
    expect(store.repo.findByClientKey('s2', 'ck-1')).toEqual(
      otherSessionSameKey,
    );
    expect(store.repo.findByClientKey('s1', 'missing')).toBeNull();
  });

  it('findPendingCreateByName returns only pending-review create rows in that session and name', () => {
    const match1 = makeRow({
      sessionId: 's1',
      normalizedName: 'alpha',
      operation: 'create',
      status: 'pending-review',
      createdAt: 100,
    });
    const match2 = makeRow({
      sessionId: 's1',
      normalizedName: 'alpha',
      operation: 'create',
      status: 'pending-review',
      createdAt: 200,
    });
    const wrongOp = makeRow({
      sessionId: 's1',
      normalizedName: 'alpha',
      operation: 'update',
      targetBotId: randomUUID(),
      baseRevision: 1,
      status: 'pending-review',
    });
    const wrongStatus = makeRow({
      sessionId: 's1',
      normalizedName: 'alpha',
      operation: 'create',
      status: 'superseded',
    });
    const wrongSession = makeRow({
      sessionId: 's2',
      normalizedName: 'alpha',
      operation: 'create',
      status: 'pending-review',
    });
    const wrongName = makeRow({
      sessionId: 's1',
      normalizedName: 'beta',
      operation: 'create',
      status: 'pending-review',
    });

    for (const row of [
      match2,
      wrongOp,
      wrongStatus,
      wrongSession,
      wrongName,
      match1,
    ]) {
      store.repo.insert(row);
    }

    expect(store.repo.findPendingCreateByName('s1', 'alpha')).toEqual([
      match1,
      match2,
    ]);
    expect(store.repo.findPendingCreateByName('s1', 'gamma')).toEqual([]);
  });

  it('countPending counts pending-review and accepting rows across child sessions of the same root and globally', () => {
    const terminalStatuses: BotDraftRow['status'][] = [
      'created',
      'updated',
      'rejected',
      'expired',
      'superseded',
    ];
    for (const status of terminalStatuses) {
      store.repo.insert(
        makeRow({
          sessionId: 's1',
          rootSessionId: 'root-1',
          sessionKind: 'top-level',
          status,
        }),
      );
    }
    store.repo.insert(
      makeRow({
        sessionId: 's1-child-a',
        rootSessionId: 'root-1',
        sessionKind: 'child',
        sessionTitle: 'Child A',
        status: 'pending-review',
      }),
    );
    store.repo.insert(
      makeRow({
        sessionId: 's1-child-b',
        rootSessionId: 'root-1',
        sessionKind: 'child',
        sessionTitle: 'Child B',
        status: 'accepting',
      }),
    );
    store.repo.insert(
      makeRow({
        sessionId: 's2',
        rootSessionId: 'root-2',
        sessionKind: 'top-level',
        status: 'pending-review',
      }),
    );
    store.repo.insert(
      makeRow({
        sessionId: 's2-child',
        rootSessionId: 'root-2',
        sessionKind: 'child',
        status: 'accepting',
      }),
    );

    expect(store.repo.countPending({ rootSessionId: 'root-1' })).toBe(2);
    expect(store.repo.countPending({ rootSessionId: 'root-2' })).toBe(2);
    expect(store.repo.countPending({ rootSessionId: 'root-3' })).toBe(0);
    expect(store.repo.countPending({})).toBe(4);
  });

  it('replaceRevision updates conditionally on pending-review and expectedRevision', () => {
    const row = makeRow({ draftRevision: 1 });
    store.repo.insert(row);

    const patch = {
      draftRevision: 2,
      normalizedName: 'updated-name',
      proposedJson: '{"name":"Updated Name"}',
      proposedHash: 'b'.repeat(64),
      rationale: 'Updated rationale',
      hintsJson: '[{"kind":"link","line":1}]',
      suggestedJson: '{"approvalMode":"auto"}',
      updatedAt: 5000,
      expiresAt: 9000,
    };

    expect(store.repo.replaceRevision(row.draftId, 99, patch)).toBe(false);
    expect(store.repo.replaceRevision('missing', 1, patch)).toBe(false);
    expect(store.repo.replaceRevision(row.draftId, 1, patch)).toBe(true);
    expect(store.repo.get(row.draftId)).toEqual({
      ...row,
      ...patch,
    });

    expect(
      store.repo.setStatus(
        row.draftId,
        ['pending-review'],
        'rejected',
        undefined,
        1,
      ),
    ).toBe(false);
    expect(store.repo.get(row.draftId)?.status).toBe('pending-review');
    // Conditional fails when no longer pending-review
    expect(
      store.repo.setStatus(row.draftId, ['pending-review'], 'rejected'),
    ).toBe(true);
    expect(
      store.repo.replaceRevision(row.draftId, 2, {
        ...patch,
        draftRevision: 3,
      }),
    ).toBe(false);
  });

  it('setStatus transitions conditionally on from statuses and applies optional patch', () => {
    const row = makeRow({ status: 'pending-review', draftRevision: 1 });
    store.repo.insert(row);

    expect(store.repo.setStatus(row.draftId, [], 'expired')).toBe(false);
    expect(
      store.repo.setStatus(row.draftId, ['expired', 'rejected'], 'superseded'),
    ).toBe(false);

    expect(
      store.repo.setStatus(row.draftId, ['pending-review'], 'superseded', {
        supersededBy: 'draft-2',
        updatedAt: 2222,
      }),
    ).toBe(true);
    expect(store.repo.get(row.draftId)).toMatchObject({
      status: 'superseded',
      supersededBy: 'draft-2',
      updatedAt: 2222,
      expiresAt: row.expiresAt,
      draftRevision: 1,
      proposedHash: row.proposedHash,
    });

    // Renewing an expired draft via setStatus with revision/hash/expiry patch
    const expiredRow = makeRow({ status: 'expired', draftRevision: 2 });
    store.repo.insert(expiredRow);
    const newHash = 'c'.repeat(64);
    expect(
      store.repo.setStatus(
        expiredRow.draftId,
        ['expired', 'pending-review'],
        'pending-review',
        {
          supersededBy: null,
          updatedAt: 3000,
          expiresAt: 6000,
          draftRevision: 3,
          proposedHash: newHash,
        },
      ),
    ).toBe(true);
    expect(store.repo.get(expiredRow.draftId)).toMatchObject({
      status: 'pending-review',
      supersededBy: null,
      updatedAt: 3000,
      expiresAt: 6000,
      draftRevision: 3,
      proposedHash: newHash,
    });
  });

  it('claimAccept, releaseAccept, completeAccept and listStaleAccepting enforce claim and status guards', () => {
    const hash = 'd'.repeat(64);
    const row = makeRow({
      draftRevision: 2,
      proposedHash: hash,
      status: 'pending-review',
    });
    store.repo.insert(row);

    // Mismatched revision or hash fails
    expect(store.repo.claimAccept(row.draftId, 1, hash, 'claim-1', 2000)).toBe(
      false,
    );
    expect(
      store.repo.claimAccept(row.draftId, 2, 'e'.repeat(64), 'claim-1', 2000),
    ).toBe(false);
    expect(store.repo.claimAccept('missing', 2, hash, 'claim-1', 2000)).toBe(
      false,
    );

    // Claim succeeds
    expect(store.repo.claimAccept(row.draftId, 2, hash, 'claim-1', 2000)).toBe(
      true,
    );
    expect(store.repo.get(row.draftId)).toMatchObject({
      status: 'accepting',
      acceptClaim: 'claim-1',
      acceptClaimedAt: 2000,
    });

    // Second claim fails while accepting
    expect(store.repo.claimAccept(row.draftId, 2, hash, 'claim-2', 2100)).toBe(
      false,
    );

    // listStaleAccepting checks claimedBefore strictly
    expect(store.repo.listStaleAccepting(2000)).toEqual([]);
    expect(store.repo.listStaleAccepting(2001)).toHaveLength(1);

    // releaseAccept requires matching claim
    expect(store.repo.releaseAccept(row.draftId, 'wrong-claim')).toBe(false);
    expect(store.repo.releaseAccept(row.draftId, 'claim-1')).toBe(true);
    expect(store.repo.get(row.draftId)).toMatchObject({
      status: 'pending-review',
      acceptClaim: null,
      acceptClaimedAt: null,
    });
    expect(store.repo.releaseAccept(row.draftId, 'claim-1')).toBe(false);

    // completeAccept fails when not accepting
    expect(
      store.repo.completeAccept(
        row.draftId,
        'claim-1',
        'created',
        '{"botId":"b1"}',
        false,
        'Final',
        3000,
      ),
    ).toBe(false);

    // Re-claim and completeAccept
    expect(store.repo.claimAccept(row.draftId, 2, hash, 'claim-3', 4000)).toBe(
      true,
    );
    expect(
      store.repo.completeAccept(
        row.draftId,
        'wrong-claim',
        'created',
        '{"botId":"b1"}',
        true,
        'Final',
        4500,
      ),
    ).toBe(false);
    expect(
      store.repo.completeAccept(
        row.draftId,
        'claim-3',
        'updated',
        '{"botId":"b1","revision":2}',
        true,
        'Edited Bot',
        4500,
      ),
    ).toBe(true);
    expect(store.repo.get(row.draftId)).toMatchObject({
      status: 'updated',
      resultJson: '{"botId":"b1","revision":2}',
      editedByUser: true,
      finalName: 'Edited Bot',
      updatedAt: 4500,
      acceptClaim: null,
      acceptClaimedAt: null,
    });

    // Cannot complete a second time
    expect(
      store.repo.completeAccept(
        row.draftId,
        'claim-3',
        'updated',
        '{}',
        false,
        'Other',
        4600,
      ),
    ).toBe(false);
  });

  it('expireDue expires pending-review rows with expiresAt < now or absoluteExpiresAt < now and returns their ids', () => {
    const idleDue = makeRow({ expiresAt: 4999, absoluteExpiresAt: 10000 });
    const absDue = makeRow({ expiresAt: 10000, absoluteExpiresAt: 4999 });
    const exactBoundary = makeRow({ expiresAt: 5000, absoluteExpiresAt: 5000 });
    const future = makeRow({ expiresAt: 6000, absoluteExpiresAt: 10000 });
    const acceptingDue = makeRow({
      status: 'accepting',
      acceptClaim: 'c1',
      acceptClaimedAt: 100,
      expiresAt: 1000,
      absoluteExpiresAt: 2000,
    });
    const rejectedDue = makeRow({
      status: 'rejected',
      expiresAt: 1000,
      absoluteExpiresAt: 2000,
    });

    for (const row of [
      idleDue,
      absDue,
      exactBoundary,
      future,
      acceptingDue,
      rejectedDue,
    ]) {
      store.repo.insert(row);
    }

    const expiredIds = store.repo.expireDue(5000);
    expect(expiredIds.sort()).toEqual([idleDue.draftId, absDue.draftId].sort());
    expect(store.repo.get(idleDue.draftId)).toMatchObject({
      status: 'expired',
      updatedAt: 5000,
    });
    expect(store.repo.get(absDue.draftId)).toMatchObject({
      status: 'expired',
      updatedAt: 5000,
    });
    expect(store.repo.get(exactBoundary.draftId)?.status).toBe(
      'pending-review',
    );
    expect(store.repo.get(future.draftId)?.status).toBe('pending-review');
    expect(store.repo.get(acceptingDue.draftId)?.status).toBe('accepting');
    expect(store.repo.get(rejectedDue.draftId)?.status).toBe('rejected');
  });

  it('expireSession expires only pending-review rows of the target session', () => {
    const s1PendingA = makeRow({ sessionId: 's1', status: 'pending-review' });
    const s1PendingB = makeRow({ sessionId: 's1', status: 'pending-review' });
    const s1Accepting = makeRow({
      sessionId: 's1',
      status: 'accepting',
      acceptClaim: 'c1',
      acceptClaimedAt: 500,
    });
    const s1Created = makeRow({ sessionId: 's1', status: 'created' });
    const s2Pending = makeRow({ sessionId: 's2', status: 'pending-review' });

    for (const row of [
      s1PendingA,
      s1PendingB,
      s1Accepting,
      s1Created,
      s2Pending,
    ]) {
      store.repo.insert(row);
    }

    const expiredSessionIds = store.repo.expireSession('s1', 7777);
    expect(expiredSessionIds.sort()).toEqual(
      [s1PendingA.draftId, s1PendingB.draftId].sort(),
    );
    expect(store.repo.get(s1PendingA.draftId)).toMatchObject({
      status: 'expired',
      updatedAt: 7777,
    });
    expect(store.repo.get(s1PendingB.draftId)).toMatchObject({
      status: 'expired',
      updatedAt: 7777,
    });
    expect(store.repo.get(s1Accepting.draftId)?.status).toBe('accepting');
    expect(store.repo.get(s1Created.draftId)?.status).toBe('created');
    expect(store.repo.get(s2Pending.draftId)?.status).toBe('pending-review');
    expect(store.repo.expireSession('s1', 8888)).toEqual([]);
  });

  it('reads connection.db lazily and registers BOT_DRAFT_REPOSITORY singleton through DI', () => {
    let activeDb: SqliteDatabase | null = null;
    const lazyRepo = new SqliteBotDraftRepository({
      get db(): SqliteDatabase {
        if (!activeDb) throw new Error('Database not open');
        return activeDb;
      },
    });
    expect(() => lazyRepo.get(randomUUID())).toThrow('Database not open');
    activeDb = store.db;
    const row = makeRow();
    lazyRepo.insert(row);
    expect(lazyRepo.get(row.draftId)).toEqual(row);

    expect(PERSISTENCE_TOKENS.BOT_DRAFT_REPOSITORY).toBe(
      Symbol.for('PtahBotDraftRepository'),
    );
    const child = container.createChildContainer();
    const logger = createMockLogger();
    child.register(TOKENS.LOGGER, { useValue: logger });
    child.register(PERSISTENCE_TOKENS.SQLITE_DB_PATH, { useValue: ':memory:' });
    registerPersistenceSqliteServices(child, logger);
    child.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      useValue: { db: store.db },
    });

    const first = child.resolve<SqliteBotDraftRepository>(
      PERSISTENCE_TOKENS.BOT_DRAFT_REPOSITORY,
    );
    const second = child.resolve<SqliteBotDraftRepository>(
      PERSISTENCE_TOKENS.BOT_DRAFT_REPOSITORY,
    );
    expect(first).toBeInstanceOf(SqliteBotDraftRepository);
    expect(first).toBe(second);
    expect(first.get(row.draftId)).toEqual(row);
  });

  it('persists rows across closing and reopening an on-disk database', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ptah-bot-drafts-'));
    let first: ReturnType<typeof open> | undefined;
    let second: ReturnType<typeof open> | undefined;
    try {
      const dbPath = join(directory, 'bot-drafts.db');
      first = open(dbPath);
      const row = makeRow({
        clientKey: 'reopen-key',
        editedByUser: true,
        finalName: 'Persisted Bot',
      });
      first.repo.insert(row);
      first.raw.close();
      first = undefined;

      second = open(dbPath);
      expect(second.repo.get(row.draftId)).toEqual(row);
      expect(second.repo.findByClientKey(row.sessionId, 'reopen-key')).toEqual(
        row,
      );
    } finally {
      first?.raw.close();
      second?.raw.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
