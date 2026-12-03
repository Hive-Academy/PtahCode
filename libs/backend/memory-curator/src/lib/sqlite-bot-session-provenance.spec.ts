import 'reflect-metadata';
import {
  MemoryOwnershipError,
  type IBotMemoryAdmission,
  type MemoryOwnershipErrorCode,
} from '@ptah-extension/memory-contracts';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import type { Logger } from '@ptah-extension/vscode-core';
import { MemoryOwnerResolver } from './memory-owner-resolver';
import { ObservationQueueStore } from './observation-queue.store';
import { SqliteBotSessionProvenance } from './sqlite-bot-session-provenance';
import {
  FIXTURE_BOT_A as BOT_A,
  FIXTURE_BOT_C as BOT_C,
  FIXTURE_ROOT_W1 as W1,
  FIXTURE_ROOT_W2 as W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

function makeLogger() {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

interface RawRow {
  session_id: string;
  role: string;
  state: string;
  bot_id: string | null;
  workspace_root: string | null;
  parent_session_id: string | null;
  alias_of: string | null;
  refusal_reason: string | null;
  updated_at: number;
}

function codeOf(fn: () => unknown): MemoryOwnershipErrorCode | 'none' {
  try {
    fn();
  } catch (error) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
  return 'none';
}

describe('SqliteBotSessionProvenance', () => {
  let fixture: MemoryOwnershipFixture;
  let db: SqliteDatabase;
  let logger: ReturnType<typeof makeLogger>;
  let store: SqliteBotSessionProvenance;

  const raw = (sessionId: string): RawRow | undefined =>
    db
      .prepare('SELECT * FROM bot_session_provenance WHERE session_id = ?')
      .get(sessionId) as RawRow | undefined;

  const count = (): number =>
    (
      db.prepare('SELECT COUNT(*) AS n FROM bot_session_provenance').get() as {
        n: number;
      }
    ).n;

  beforeEach(async () => {
    logger = makeLogger();
    fixture = await createMemoryOwnershipFixture({
      logger: logger as unknown as Logger,
      prefix: 'ptah-bot-provenance-',
    });
    db = fixture.db;
    fixture.seedBot(BOT_A);
    fixture.seedBot(BOT_C);
    store = new SqliteBotSessionProvenance(
      fixture.connection,
      fixture.liveness,
      logger,
    );
  });

  afterEach(() => {
    fixture.close();
  });

  describe('registerRoot', () => {
    it('stores an active root and treats identical re-registration as a no-op', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      const before = raw('s1');
      expect(store.get('s1')).toEqual({
        state: 'active',
        sessionId: 's1',
        role: 'root',
        botId: BOT_A,
        workspaceRoot: W1,
        parentSessionId: null,
        viaAlias: null,
      });

      expect(
        codeOf(() =>
          store.registerRoot({
            sessionId: 's1',
            botId: BOT_A,
            workspaceRoot: W1,
          }),
        ),
      ).toBe('none');
      expect(raw('s1')).toEqual(before);
      expect(count()).toBe(1);
    });

    it('durably refuses a conflicting registration, then throws', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });

      expect(
        codeOf(() =>
          store.registerRoot({
            sessionId: 's1',
            botId: BOT_C,
            workspaceRoot: W1,
          }),
        ),
      ).toBe('PROVENANCE_UNRESOLVED');

      expect(raw('s1')).toMatchObject({
        state: 'refused',
        bot_id: BOT_A,
        refusal_reason: 'conflicting-registration',
      });
      expect(store.get('s1')).toMatchObject({
        state: 'refused',
        refusalReason: 'conflicting-registration',
      });
      // The refusal is sticky: even the original registration is refused now.
      expect(
        codeOf(() =>
          store.registerRoot({
            sessionId: 's1',
            botId: BOT_A,
            workspaceRoot: W1,
          }),
        ),
      ).toBe('PROVENANCE_UNRESOLVED');
    });

    it('refuses a conflicting root at another workspace', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      expect(
        codeOf(() =>
          store.registerRoot({
            sessionId: 's1',
            botId: BOT_A,
            workspaceRoot: W2,
          }),
        ),
      ).toBe('PROVENANCE_UNRESOLVED');
      expect(raw('s1')?.state).toBe('refused');
    });

    it('rejects blank input before any write', () => {
      expect(
        codeOf(() =>
          store.registerRoot({ sessionId: ' ', botId: BOT_A, workspaceRoot: W1 }),
        ),
      ).toBe('PROVENANCE_UNRESOLVED');
      expect(
        codeOf(() =>
          store.registerRoot({ sessionId: 's1', botId: '', workspaceRoot: W1 }),
        ),
      ).toBe('OWNER_CONTEXT_MISSING');
      expect(
        codeOf(() =>
          store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: '' }),
        ),
      ).toBe('ROOT_RULE_VIOLATION');
      expect(count()).toBe(0);
    });
  });

  describe('registerChild', () => {
    it('copies the bot from an active parent', () => {
      store.registerRoot({ sessionId: 'p', botId: BOT_A, workspaceRoot: W1 });
      store.registerChild({
        sessionId: 'c',
        parentSessionId: 'p',
        workspaceRoot: W1,
      });
      expect(store.get('c')).toEqual({
        state: 'active',
        sessionId: 'c',
        role: 'child',
        botId: BOT_A,
        workspaceRoot: W1,
        parentSessionId: 'p',
        viaAlias: null,
      });
      expect(
        codeOf(() =>
          store.registerChild({
            sessionId: 'c',
            parentSessionId: 'p',
            workspaceRoot: W1,
          }),
        ),
      ).toBe('none');
    });

    it('stores a refused child for a missing parent, then throws', () => {
      expect(
        codeOf(() =>
          store.registerChild({
            sessionId: 'c',
            parentSessionId: 'nobody',
            workspaceRoot: W1,
          }),
        ),
      ).toBe('DELEGATE_ADMISSION_REFUSED');
      expect(raw('c')).toMatchObject({
        role: 'child',
        state: 'refused',
        bot_id: null,
        workspace_root: W1,
        parent_session_id: 'nobody',
        refusal_reason: 'parent-unknown',
      });
      expect(store.get('c')).toMatchObject({
        state: 'refused',
        refusalReason: 'parent-unknown',
      });
    });

    it('stores a refused child whose root differs from its parent root', () => {
      store.registerRoot({ sessionId: 'p', botId: BOT_A, workspaceRoot: W1 });
      expect(
        codeOf(() =>
          store.registerChild({
            sessionId: 'c',
            parentSessionId: 'p',
            workspaceRoot: W2,
          }),
        ),
      ).toBe('DELEGATE_ADMISSION_REFUSED');
      expect(raw('c')).toMatchObject({
        state: 'refused',
        refusal_reason: 'parent-root-mismatch',
      });
    });

    it('records the parent through its alias as the resolved session', () => {
      store.registerRoot({ sessionId: 'p0', botId: BOT_A, workspaceRoot: W1 });
      store.rekey('p0', 'p1');
      store.registerChild({
        sessionId: 'c',
        parentSessionId: 'p0',
        workspaceRoot: W1,
      });
      expect(raw('c')?.parent_session_id).toBe('p1');
    });

    it('accepts a repeated registration after its parent was re-keyed', () => {
      store.registerRoot({ sessionId: 'p0', botId: BOT_A, workspaceRoot: W1 });
      store.registerChild({
        sessionId: 'c',
        parentSessionId: 'p0',
        workspaceRoot: W1,
      });
      store.rekey('p0', 'p1');
      for (const parentSessionId of ['p0', 'p1']) {
        expect(
          codeOf(() =>
            store.registerChild({
              sessionId: 'c',
              parentSessionId,
              workspaceRoot: W1,
            }),
          ),
        ).toBe('none');
      }
      expect(raw('c')).toMatchObject({
        state: 'active',
        parent_session_id: 'p0',
      });
    });

    it('still refuses a repeated registration under a different parent', () => {
      store.registerRoot({ sessionId: 'p0', botId: BOT_A, workspaceRoot: W1 });
      store.registerRoot({ sessionId: 'q', botId: BOT_A, workspaceRoot: W1 });
      store.registerChild({
        sessionId: 'c',
        parentSessionId: 'p0',
        workspaceRoot: W1,
      });
      store.rekey('p0', 'p1');
      expect(
        codeOf(() =>
          store.registerChild({
            sessionId: 'c',
            parentSessionId: 'q',
            workspaceRoot: W1,
          }),
        ),
      ).toBe('PROVENANCE_UNRESOLVED');
      expect(raw('c')).toMatchObject({
        state: 'refused',
        refusal_reason: 'conflicting-registration',
      });
    });
  });

  describe('markUnresolved', () => {
    it('stores a refused row for an unknown session', () => {
      store.markUnresolved({ sessionId: 'u', role: 'child', reason: '' });
      expect(raw('u')).toMatchObject({
        role: 'child',
        state: 'refused',
        bot_id: null,
        workspace_root: null,
        parent_session_id: null,
        refusal_reason: 'unresolved',
      });
    });

    it('refuses an active session and leaves a refused one unchanged', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      store.markUnresolved({ sessionId: 's1', role: 'root', reason: 'owner-gone' });
      expect(store.get('s1')).toMatchObject({
        state: 'refused',
        refusalReason: 'owner-gone',
      });
      const before = raw('s1');
      store.markUnresolved({ sessionId: 's1', role: 'root', reason: 'other' });
      expect(raw('s1')).toEqual(before);
    });

    it('refuses the terminal row of an aliased session', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      store.rekey('s1', 's2');
      store.markUnresolved({ sessionId: 's1', role: 'root', reason: 'lost' });
      expect(raw('s2')).toMatchObject({
        state: 'refused',
        refusal_reason: 'lost',
      });
    });
  });

  describe('refuseIfAbsent', () => {
    it('stores a refused row for an unknown session and returns true', () => {
      expect(store.refuseIfAbsent('u', 'rekey-refused:X', 'child')).toBe(true);
      expect(raw('u')).toMatchObject({
        role: 'child',
        state: 'refused',
        bot_id: null,
        workspace_root: null,
        parent_session_id: null,
        alias_of: null,
        refusal_reason: 'rekey-refused:X',
      });
      expect(store.refuseIfAbsent('v', '')).toBe(true);
      expect(raw('v')).toMatchObject({
        role: 'root',
        refusal_reason: 'unresolved',
      });
    });

    it('leaves an active row untouched and returns false', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      const before = raw('s1');

      expect(store.refuseIfAbsent('s1', 'rekey-refused:X')).toBe(false);
      expect(raw('s1')).toEqual(before);
      expect(store.get('s1')).toMatchObject({ state: 'active', botId: BOT_A });
    });

    it('leaves an alias and its target untouched and returns false', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      store.rekey('s1', 's2');
      const alias = raw('s1');
      const target = raw('s2');

      expect(store.refuseIfAbsent('s1', 'rekey-refused:X')).toBe(false);
      expect(raw('s1')).toEqual(alias);
      expect(raw('s2')).toEqual(target);
      expect(store.get('s1')).toMatchObject({
        state: 'active',
        sessionId: 's2',
        viaAlias: 's1',
      });
    });
  });

  describe('with the ownership gate incomplete', () => {
    it('refuses every write entry point with MEMORY_UNAVAILABLE and writes nothing', () => {
      store.registerRoot({ sessionId: 'p1', botId: BOT_A, workspaceRoot: W1 });
      const before = raw('p1');
      fixture.gate.registrationComplete = false;

      expect(
        codeOf(() =>
          store.registerRoot({
            sessionId: 's1',
            botId: BOT_A,
            workspaceRoot: W1,
          }),
        ),
      ).toBe('MEMORY_UNAVAILABLE');
      expect(
        codeOf(() =>
          store.registerChild({
            sessionId: 'c1',
            parentSessionId: 'p1',
            workspaceRoot: W1,
          }),
        ),
      ).toBe('MEMORY_UNAVAILABLE');
      expect(
        codeOf(() =>
          store.markUnresolved({ sessionId: 'p1', role: 'root', reason: 'x' }),
        ),
      ).toBe('MEMORY_UNAVAILABLE');
      expect(codeOf(() => store.refuseIfAbsent('u', 'x'))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      expect(codeOf(() => store.rekey('p1', 'p2'))).toBe('MEMORY_UNAVAILABLE');

      expect(count()).toBe(1);
      expect(raw('p1')).toEqual(before);
      expect(db.inTransaction).toBe(false);
    });

    it('still re-keys a session without a provenance row as a no-op', () => {
      fixture.gate.registrationComplete = false;
      expect(codeOf(() => store.rekey('missing', 's2'))).toBe('none');
      expect(count()).toBe(0);
    });
  });

  describe('rekey', () => {
    it('aliases the old id to the new one and collapses existing aliases', () => {
      store.registerRoot({ sessionId: 's0', botId: BOT_A, workspaceRoot: W1 });
      store.rekey('s0', 's1');
      store.rekey('s1', 's2');

      expect(store.get('s2')).toMatchObject({
        state: 'active',
        sessionId: 's2',
        botId: BOT_A,
        viaAlias: null,
      });
      expect(store.get('s1')).toMatchObject({
        state: 'active',
        sessionId: 's2',
        viaAlias: 's1',
      });
      expect(raw('s0')?.alias_of).toBe('s2');
      expect(store.get('s0')).toMatchObject({
        state: 'active',
        sessionId: 's2',
        viaAlias: 's0',
      });

      // Repeating a completed re-key is a no-op.
      const before = raw('s1');
      store.rekey('s1', 's2');
      expect(raw('s1')).toEqual(before);
    });

    it('is a no-op for an unknown, blank or equal source', () => {
      store.rekey('missing', 's2');
      store.rekey('', 's2');
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      store.rekey('s1', 's1');
      expect(count()).toBe(1);
      expect(raw('s1')?.state).toBe('active');
    });

    it('refuses to re-key a session whose bot is no longer live', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      fixture.tombstoneOnSecondConnection(BOT_A, 'keep');

      expect(codeOf(() => store.rekey('s1', 's2'))).toBe('OWNER_NOT_LIVE');
      expect(raw('s1')?.state).toBe('active');
      expect(raw('s2')).toBeUndefined();
      expect(db.inTransaction).toBe(false);
    });

    it('refuses a target with another provenance and rolls back', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      store.registerRoot({ sessionId: 's2', botId: BOT_C, workspaceRoot: W1 });

      expect(codeOf(() => store.rekey('s1', 's2'))).toBe(
        'PROVENANCE_UNRESOLVED',
      );
      expect(raw('s1')).toMatchObject({ state: 'active', alias_of: null });
      expect(raw('s2')).toMatchObject({ state: 'active', bot_id: BOT_C });
    });

    it('refuses a source already aliased elsewhere and a cycle', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      store.rekey('s1', 's2');
      expect(codeOf(() => store.rekey('s1', 's3'))).toBe(
        'PROVENANCE_UNRESOLVED',
      );
      expect(codeOf(() => store.rekey('s2', 's1'))).toBe(
        'PROVENANCE_UNRESOLVED',
      );
      expect(raw('s3')).toBeUndefined();
    });

    it('keeps a refused parentless child refused with its alias set', () => {
      store.markUnresolved({ sessionId: 'c0', role: 'child', reason: 'orphan' });
      store.rekey('c0', 'c1');

      expect(raw('c0')).toMatchObject({ state: 'refused', alias_of: 'c1' });
      expect(raw('c1')).toMatchObject({
        state: 'refused',
        refusal_reason: 'orphan',
      });
      expect(store.get('c0')).toMatchObject({
        state: 'refused',
        sessionId: 'c1',
        refusalReason: 'orphan',
        viaAlias: 'c0',
      });
    });

    describe('through the observation queue re-key', () => {
      const queueStore = (): ObservationQueueStore =>
        new ObservationQueueStore(
          logger,
          fixture.connection,
          fixture.liveness,
          store,
        );

      it('stores a refused final id when the bot was tombstoned before the id resolved', () => {
        store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
        fixture.tombstoneOnSecondConnection(BOT_A, 'keep');
        const queue = queueStore();

        expect(codeOf(() => queue.backfillSessionId('s1', 's2'))).toBe(
          'OWNER_NOT_LIVE',
        );
        expect(raw('s1')).toMatchObject({ state: 'active', alias_of: null });
        expect(raw('s2')).toMatchObject({
          role: 'root',
          state: 'refused',
          refusal_reason: 'rekey-refused:OWNER_NOT_LIVE',
        });
        expect(db.inTransaction).toBe(false);

        // The resolver (and the boot scan through it) refuses the final id
        // rather than reading it as an ordinary session.
        const resolver = new MemoryOwnerResolver(
          store,
          { admit: jest.fn() } as unknown as IBotMemoryAdmission,
          { assertAvailable: jest.fn() } as unknown as ConstructorParameters<
            typeof MemoryOwnerResolver
          >[2],
          logger as unknown as Logger,
        );
        expect(codeOf(() => resolver.resolveForSession('s2', W1))).toBe(
          'PROVENANCE_UNRESOLVED',
        );
        queue.dispose();
      });

      it('leaves a final id that already has provenance unchanged on refusal', () => {
        store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
        store.registerRoot({ sessionId: 's2', botId: BOT_C, workspaceRoot: W1 });
        const queue = queueStore();

        expect(codeOf(() => queue.backfillSessionId('s1', 's2'))).toBe(
          'PROVENANCE_UNRESOLVED',
        );
        expect(raw('s2')).toMatchObject({ state: 'active', bot_id: BOT_C });
        queue.dispose();
      });

      it('records nothing for an ordinary session and re-keys it as before', () => {
        const queue = queueStore();

        expect(queue.backfillSessionId('o1', 'o2')).toBe(0);
        expect(raw('o2')).toBeUndefined();
        queue.dispose();
      });
    });

    it('rekeyInTransaction rolls back with the caller transaction', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      db.exec('BEGIN IMMEDIATE');
      store.rekeyInTransaction('s1', 's2');
      expect(raw('s1')?.alias_of).toBe('s2');
      db.exec('ROLLBACK');

      expect(raw('s1')).toMatchObject({ state: 'active', alias_of: null });
      expect(raw('s2')).toBeUndefined();
    });
  });

  describe('get', () => {
    it('returns null for an unknown session', () => {
      expect(store.get('nobody')).toBeNull();
    });

    it('reports a broken alias as refused', () => {
      store.registerRoot({ sessionId: 's1', botId: BOT_A, workspaceRoot: W1 });
      store.rekey('s1', 's2');
      db.prepare("DELETE FROM bot_session_provenance WHERE session_id = 's2'").run();
      expect(store.get('s1')).toMatchObject({
        state: 'refused',
        sessionId: 's1',
        refusalReason: 'alias-target-missing',
      });
    });

    it('propagates a lookup failure instead of reporting no row', () => {
      const broken = new SqliteBotSessionProvenance(
        {
          get db(): SqliteDatabase {
            throw new Error('database is closed');
          },
        },
        fixture.liveness,
        logger,
      );
      expect(() => broken.get('s1')).toThrow('database is closed');
    });
  });
});
