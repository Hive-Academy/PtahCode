import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  MIGRATIONS,
  SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import {
  OBSERVATION_TOOL_INPUT_MAX_BYTES,
  OBSERVATION_TOOL_RESPONSE_MAX_BYTES,
  ObservationQueueStore,
  type ObservationQueueInsert,
} from './observation-queue.store';
import { MemoryOwnershipError } from '@ptah-extension/memory-contracts';
import type { QueueScope } from './memory-partition';
import {
  FIXTURE_BOT_A,
  FIXTURE_BOT_C,
  FIXTURE_ROOT_W1,
  FIXTURE_ROOT_W2,
  createMemoryOwnershipFixture,
  type CorpusGroup,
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

function makeTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-obs-queue-test-'));
  return path.join(dir, 'ptah.db');
}

export interface RawStatement {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  iterate(...params: unknown[]): IterableIterator<unknown>;
}

interface RawDb {
  exec(sql: string): void;
  prepare(sql: string): RawStatement;
  close(): void;
}

/**
 * better-sqlite3 when its native binary matches the running Node ABI, the
 * built-in `node:sqlite` binding otherwise. Mirrors
 * `observation-queue.store.rekey.spec.ts` — a spec whose subject is a SQLite
 * access pattern should not go dark because a prebuilt `.node` is stale.
 */
function resolveOpener(): ((file: string) => RawDb) | null {
  try {
    const Database = require('better-sqlite3') as new (file: string) => RawDb;
    new Database(':memory:').close();
    return (file) => new Database(file);
  } catch {
    // Falls through to the built-in binding.
  }
  try {
    const { DatabaseSync } = require('node:sqlite') as {
      DatabaseSync: new (file: string) => RawDb;
    };
    new DatabaseSync(':memory:').close();
    return (file) => new DatabaseSync(file);
  } catch {
    return null;
  }
}

/**
 * Complete a raw handle so it satisfies `SqliteDatabase`.
 *
 * `ObservationQueueStore.flush` writes its batch through `db.transaction(...)`,
 * which better-sqlite3 provides and `node:sqlite`'s `DatabaseSync` does not.
 */
function asSqliteDatabase(db: RawDb): unknown {
  const native = db as unknown as {
    transaction?: (fn: (...args: unknown[]) => unknown) => unknown;
  };
  if (typeof native.transaction === 'function') return db;
  return {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare(sql),
    close: () => db.close(),
    transaction:
      (fn: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) => {
        db.exec('BEGIN');
        try {
          const out = fn(...args);
          db.exec('COMMIT');
          return out;
        } catch (error: unknown) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
  };
}

describe('ObservationQueueStore (native-gated)', () => {
  let nativeAvailable = false;
  try {
    require.resolve('better-sqlite3');
    const Database = require('better-sqlite3') as new (file: string) => {
      close(): void;
    };
    const probe = new Database(':memory:');
    probe.close();
    nativeAvailable = true;
  } catch {
    nativeAvailable = false;
  }

  const maybe = nativeAvailable ? it : it.skip;

  async function bootstrap(): Promise<{
    service: SqliteConnectionService;
    store: ObservationQueueStore;
  }> {
    const dbPath = makeTempDbPath();
    const logger = makeLogger();
    const service = new SqliteConnectionService(dbPath, logger);
    await service.openAndMigrate();
    const store = new ObservationQueueStore(logger, service);
    return { service, store };
  }

  maybe('limits a scheduled transaction and schedules the rest', async () => {
    const { service, store } = await bootstrap();
    jest.useFakeTimers();
    try {
      for (let i = 0; i < 20; i++)
        store.enqueue({
          sessionId: 'capped',
          workspaceRoot: null,
          kind: 'tool-use',
        });
      // The scheduled tick writes one bounded batch, then schedules the rest.
      jest.runOnlyPendingTimers();
      expect(store.pendingCount).toBe(4);
      jest.runOnlyPendingTimers();
      expect(store.pendingCount).toBe(0);
      expect(store.countUnprocessed('capped')).toBe(20);
    } finally {
      store.dispose();
      service.close();
      jest.useRealTimers();
    }
  });

  maybe(
    'insert + drainForSession returns rows in capture order, oldest first',
    async () => {
      const { service, store } = await bootstrap();
      try {
        const baseRow: ObservationQueueInsert = {
          sessionId: 'session-α',
          workspaceRoot: '/ws/A',
          kind: 'tool-use',
          toolName: 'Read',
        };
        store.enqueue(baseRow);
        store.enqueue({ ...baseRow, kind: 'assistant-turn', toolName: null });
        store.enqueue({ ...baseRow, kind: 'user-prompt', toolName: null });

        // No timer wait: `drainForSession` flushes the pending batch first, so
        // batching is invisible to every reader (TASK_2026_323 B2).
        const drained = store.drainForSession('session-α');
        expect(drained.length).toBe(3);
        expect(drained[0].kind).toBe('tool-use');
        expect(drained[1].kind).toBe('assistant-turn');
        expect(drained[2].kind).toBe('user-prompt');
        expect(store.pendingCount).toBe(0);
      } finally {
        service.close();
      }
    },
  );

  maybe(
    'drainForSession respects the limit clamp (max 2000, min 1)',
    async () => {
      const { service, store } = await bootstrap();
      try {
        for (let i = 0; i < 5; i++) {
          store.enqueue({
            sessionId: 'session-β',
            workspaceRoot: null,
            kind: 'tool-use',
          });
        }
        expect(store.drainForSession('session-β', 2).length).toBe(2);
        expect(store.drainForSession('session-β', 0).length).toBe(1);
      } finally {
        service.close();
      }
    },
  );

  maybe(
    'markProcessed sets processed_at and excludes rows from subsequent drains',
    async () => {
      const { service, store } = await bootstrap();
      try {
        store.enqueue({
          sessionId: 'session-γ',
          workspaceRoot: '/ws/B',
          kind: 'tool-use',
        });
        store.enqueue({
          sessionId: 'session-γ',
          workspaceRoot: '/ws/B',
          kind: 'assistant-turn',
        });

        const drained = store.drainForSession('session-γ');
        expect(drained.length).toBe(2);
        store.markProcessed(drained.map((r) => r.id));

        expect(store.drainForSession('session-γ').length).toBe(0);
        expect(store.countUnprocessed('session-γ')).toBe(0);
      } finally {
        service.close();
      }
    },
  );

  maybe('truncates tool_response_text to 16 KB at insert', async () => {
    const { service, store } = await bootstrap();
    try {
      const oversized = 'x'.repeat(OBSERVATION_TOOL_RESPONSE_MAX_BYTES + 4096);
      store.enqueue({
        sessionId: 'session-δ',
        workspaceRoot: null,
        kind: 'tool-use',
        toolName: 'Read',
        toolResponseText: oversized,
      });
      const [row] = store.drainForSession('session-δ');
      const text = row.toolResponseText ?? '';
      const byteLen = Buffer.byteLength(text, 'utf8');
      expect(byteLen).toBeLessThanOrEqual(OBSERVATION_TOOL_RESPONSE_MAX_BYTES);
      expect(byteLen).toBeGreaterThan(0);
    } finally {
      service.close();
    }
  });

  maybe(
    'countUnprocessed reports only unprocessed rows for the session',
    async () => {
      const { service, store } = await bootstrap();
      try {
        store.enqueue({
          sessionId: 'session-ε',
          workspaceRoot: null,
          kind: 'tool-use',
        });
        store.enqueue({
          sessionId: 'session-ε',
          workspaceRoot: null,
          kind: 'tool-use',
        });
        expect(store.countUnprocessed('session-ε')).toBe(2);
        const drained = store.drainForSession('session-ε');
        store.markProcessed([drained[0].id]);
        expect(store.countUnprocessed('session-ε')).toBe(1);
      } finally {
        service.close();
      }
    },
  );

  maybe(
    'peekForSession returns most-recent rows regardless of processed_at and does NOT mark processed',
    async () => {
      const { service, store } = await bootstrap();
      try {
        store.enqueue({
          sessionId: 'session-peek',
          workspaceRoot: '/ws',
          kind: 'tool-use',
          toolName: 'Read',
        });
        store.enqueue({
          sessionId: 'session-peek',
          workspaceRoot: '/ws',
          kind: 'assistant-turn',
        });
        const drained = store.drainForSession('session-peek');
        store.markProcessed(drained.map((r) => r.id));

        const peeked = store.peekForSession('session-peek', 10);
        expect(peeked.length).toBe(2);
        expect(peeked[0].capturedAt).toBeGreaterThanOrEqual(
          peeked[peeked.length - 1].capturedAt,
        );

        const stillUnprocessed = store.countUnprocessed('session-peek');
        expect(stillUnprocessed).toBe(0);

        const reDrained = store.drainForSession('session-peek');
        expect(reDrained.length).toBe(0);
      } finally {
        service.close();
      }
    },
  );

  maybe('peekForSession clamps limit between 1 and 500', async () => {
    const { service, store } = await bootstrap();
    try {
      for (let i = 0; i < 3; i++) {
        store.enqueue({
          sessionId: 'session-clamp',
          workspaceRoot: null,
          kind: 'tool-use',
        });
      }
      expect(store.peekForSession('session-clamp', 0).length).toBe(1);
      expect(store.peekForSession('session-clamp', 2).length).toBe(2);
    } finally {
      service.close();
    }
  });

  maybe(
    'onCapture fires for every successful insert and dispose detaches',
    async () => {
      const { service, store } = await bootstrap();
      try {
        const events: Array<{
          sessionId: string;
          workspaceRoot: string | null;
          kind: string;
          timestamp: number;
        }> = [];
        const sub = store.onCapture((evt) => {
          events.push({
            sessionId: evt.sessionId,
            workspaceRoot: evt.workspaceRoot,
            kind: evt.kind,
            timestamp: evt.timestamp,
          });
        });
        const before = Date.now();
        store.enqueue({
          sessionId: 'session-η',
          workspaceRoot: '/ws/H',
          kind: 'file-read',
          toolName: 'Read',
        });
        store.enqueue({
          sessionId: 'session-η',
          workspaceRoot: '/ws/H',
          kind: 'tool-use',
          toolName: 'Bash',
        });
        // Capture events are published from `flush`, after the batch commits —
        // the event's contract is "this row is in the table".
        expect(events.length).toBe(0);
        store.flush();
        expect(events.length).toBe(2);
        expect(events[0]).toMatchObject({
          sessionId: 'session-η',
          workspaceRoot: '/ws/H',
          kind: 'file-read',
        });
        expect(events[1].kind).toBe('tool-use');
        expect(events[0].timestamp).toBeGreaterThanOrEqual(before);
        sub.dispose();
        store.enqueue({
          sessionId: 'session-η',
          workspaceRoot: '/ws/H',
          kind: 'user-prompt',
        });
        store.flush();
        expect(events.length).toBe(2);
      } finally {
        service.close();
      }
    },
  );

  maybe(
    'onCapture listener errors are isolated; other listeners still fire',
    async () => {
      const { service, store } = await bootstrap();
      try {
        const seen: string[] = [];
        store.onCapture(() => {
          throw new Error('listener-fail');
        });
        store.onCapture((evt) => {
          seen.push(evt.kind);
        });
        store.enqueue({
          sessionId: 'session-θ',
          workspaceRoot: null,
          kind: 'commit',
        });
        store.flush();
        expect(seen).toEqual(['commit']);
      } finally {
        service.close();
      }
    },
  );

  /**
   * TASK_2026_295 — a row with an empty session id is refused, not written.
   *
   * Such a row is un-drainable and un-reapable by construction: every read
   * filters `WHERE session_id = ?` and nothing queries `''`, so it is never
   * drained and never marked processed, so it could only ever leave the table
   * uncurated, as a stuck row quarantined by `ObservationRetentionStore` after
   * the grace window — while `countUnprocessed('')` kept counting it.
   */
  maybe(
    'refuses a row with an empty sessionId — nothing reaches the table',
    async () => {
      const { service, store } = await bootstrap();
      try {
        const captured: string[] = [];
        store.onCapture((evt) => captured.push(evt.kind));

        store.enqueue({
          sessionId: '',
          workspaceRoot: '/ws/A',
          kind: 'tool-use',
          toolName: 'Read',
        });
        store.enqueue({
          sessionId: '   ',
          workspaceRoot: '/ws/A',
          kind: 'assistant-turn',
        });

        const total = service.db
          .prepare(`SELECT COUNT(*) AS n FROM observation_queue`)
          .get() as { n: number };
        expect(total.n).toBe(0);
        expect(store.countUnprocessed('')).toBe(0);
        expect(store.drainForSession('')).toEqual([]);
        expect(store.peekForSession('')).toEqual([]);
        // No capture event either — a refused row is not an observation.
        expect(captured).toEqual([]);
      } finally {
        service.close();
      }
    },
  );

  maybe('still writes a row for a real sessionId (control)', async () => {
    const { service, store } = await bootstrap();
    try {
      store.enqueue({
        sessionId: 'session-ι',
        workspaceRoot: '/ws/A',
        kind: 'tool-use',
        toolName: 'Read',
      });
      expect(store.countUnprocessed('session-ι')).toBe(1);
    } finally {
      service.close();
    }
  });
});

/**
 * TASK_2026_295 — the same refusal, pinned WITHOUT the native binary.
 *
 * The round-trip block above is gated on `better-sqlite3` loading, which it
 * does not do under every runner. The guard is the one thing here that must
 * never regress unobserved, so it is also asserted against a statement stub:
 * an empty session id means no statement is ever run and no capture event is
 * published.
 */
describe('ObservationQueueStore — empty sessionId is refused (TASK_2026_295)', () => {
  function makeStubbedStore(): {
    store: ObservationQueueStore;
    runMock: jest.Mock;
    captured: string[];
  } {
    const runMock = jest.fn();
    const connection = {
      db: {
        prepare: jest.fn(() => ({ run: runMock, all: jest.fn(() => []) })),
        transaction: (fn: () => unknown) => fn,
      },
    } as unknown as SqliteConnectionService;
    const store = new ObservationQueueStore(makeLogger(), connection);
    const captured: string[] = [];
    store.onCapture((evt) => captured.push(evt.kind));
    return { store, runMock, captured };
  }

  it('runs no statement and emits no capture event for an empty sessionId', () => {
    const { store, runMock, captured } = makeStubbedStore();
    store.enqueue({
      sessionId: '',
      workspaceRoot: '/ws/A',
      kind: 'tool-use',
      toolName: 'Read',
    });
    store.flush();
    expect(runMock).not.toHaveBeenCalled();
    expect(captured).toEqual([]);
  });

  it('runs no statement for a whitespace-only sessionId', () => {
    const { store, runMock, captured } = makeStubbedStore();
    store.enqueue({
      sessionId: '  ',
      workspaceRoot: null,
      kind: 'assistant-turn',
    });
    store.flush();
    expect(runMock).not.toHaveBeenCalled();
    expect(captured).toEqual([]);
  });

  it('writes and publishes for a real sessionId (control)', () => {
    const { store, runMock, captured } = makeStubbedStore();
    store.enqueue({
      sessionId: '8f1c7d2e-2a5b-4b6e-9d3f-0c1a2b3c4d5e',
      workspaceRoot: '/ws/A',
      kind: 'commit',
    });
    store.flush();
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(captured).toEqual(['commit']);
  });
});

/**
 * TASK_2026_323 blocker B2 — the write path is batched, the read path is
 * bounded, and the prepared statements are cached.
 *
 * All three exist because better-sqlite3 runs on the calling thread, which in
 * Electron is the thread that owns every `BrowserWindow`. What is asserted here
 * is not throughput; it is that the batching cannot be OBSERVED by a reader,
 * because the moment it can, the curator silently curates a transcript missing
 * the observations that justified running it.
 */
describe('ObservationQueueStore — batching, budget and statement cache', () => {
  /**
   * Driver-agnostic, unlike the round-trip block above.
   *
   * That block gates on better-sqlite3, which does not load on a Node whose
   * ABI the installed native binary was not built for — and skipping is exactly
   * the wrong answer for the invariants below, which are the ones a regression
   * would make invisible. `node:sqlite`'s `DatabaseSync` is the fallback; it
   * lacks `transaction()`, which {@link asSqliteDatabase} supplies. Migration
   * `0016` is the whole schema for `observation_queue` (`0039` only deletes
   * orphaned rows), so applying it alone is sufficient and skips the
   * sqlite-vec migrations the fallback driver cannot load.
   */
  const opener = resolveOpener();
  const maybe = opener ? it : it.skip;
  // 0016 creates the queue; the owner and actor columns of 0088 follow, since
  // every queue statement names them (the rest of 0088 needs other tables).
  const sql0016 = `${MIGRATIONS.find((m) => m.version === 16)?.sql ?? ''};
    ALTER TABLE observation_queue ADD COLUMN owner_bot_id TEXT NULL;
    ALTER TABLE observation_queue ADD COLUMN acting_bot_id TEXT NULL;`;

  const openStore = (
    dbPath: string,
    logger = makeLogger(),
  ): {
    raw: RawDb;
    connection: SqliteConnectionService;
    store: ObservationQueueStore;
  } => {
    const raw = (opener as (file: string) => RawDb)(dbPath);
    raw.exec(sql0016);
    const connection = {
      db: asSqliteDatabase(raw),
    } as unknown as SqliteConnectionService;
    return {
      raw,
      connection,
      store: new ObservationQueueStore(logger, connection),
    };
  };

  function bootstrap(): {
    service: { db: { prepare(sql: string): RawStatement }; close(): void };
    store: ObservationQueueStore;
    dbPath: string;
  } {
    const dbPath = makeTempDbPath();
    const { raw, store } = openStore(dbPath);
    return {
      service: {
        db: { prepare: (sql: string) => raw.prepare(sql) },
        close: () => raw.close(),
      },
      store,
      dbPath,
    };
  }

  maybe('enqueue does not write; the row lands on flush', async () => {
    const { service, store } = await bootstrap();
    try {
      store.enqueue({
        sessionId: 'batch-a',
        workspaceRoot: null,
        kind: 'tool-use',
      });
      expect(store.pendingCount).toBe(1);

      const raw = service.db
        .prepare(`SELECT COUNT(*) AS n FROM observation_queue`)
        .get() as { n: number };
      expect(raw.n).toBe(0);

      store.flush();
      expect(store.pendingCount).toBe(0);
      expect(
        (
          service.db
            .prepare(`SELECT COUNT(*) AS n FROM observation_queue`)
            .get() as { n: number }
        ).n,
      ).toBe(1);
    } finally {
      service.close();
    }
  });

  /**
   * The invariant the whole design rests on. `MemoryTriggerService.invokeCurate`
   * drains immediately after a Stop hook enqueued the turn's observations; if
   * the drain could miss them the curator would run on an empty transcript and
   * then mark nothing processed.
   */
  maybe('every read flushes first — no timer wait needed', async () => {
    const { service, store } = await bootstrap();
    try {
      store.enqueue({
        sessionId: 'batch-b',
        workspaceRoot: null,
        kind: 'assistant-turn',
        assistantMessage: 'hello',
      });
      expect(store.drainForSession('batch-b').length).toBe(1);

      store.enqueue({
        sessionId: 'batch-b',
        workspaceRoot: null,
        kind: 'user-prompt',
      });
      expect(store.countUnprocessed('batch-b')).toBe(2);

      store.enqueue({
        sessionId: 'batch-b',
        workspaceRoot: null,
        kind: 'commit',
      });
      expect(store.peekForSession('batch-b').length).toBe(3);
      expect(store.pendingCount).toBe(0);
    } finally {
      service.close();
    }
  });

  maybe('a full batch flushes without waiting for the timer', async () => {
    const { service, store } = await bootstrap();
    try {
      for (let i = 0; i < 64; i++) {
        store.enqueue({
          sessionId: 'batch-c',
          workspaceRoot: null,
          kind: 'tool-use',
        });
      }
      // The threshold commits one bounded transaction immediately.
      expect(store.pendingCount).toBe(48);
      const row = service.db
        .prepare(
          "SELECT COUNT(*) AS n FROM observation_queue WHERE session_id = 'batch-c'",
        )
        .get() as { n: number };
      expect(row.n).toBe(16);
    } finally {
      service.close();
    }
  });

  maybe('public flush drains every pending batch', () => {
    const { service, store } = bootstrap();
    try {
      for (let i = 0; i < 48; i++) {
        store.enqueue({
          sessionId: 'public-flush',
          workspaceRoot: null,
          kind: 'tool-use',
        });
      }
      store.flush();
      expect(store.pendingCount).toBe(0);
      expect(store.countUnprocessed('public-flush')).toBe(48);
    } finally {
      service.close();
    }
  });

  maybe(
    'synchronous reads and rekey drain every pending bounded batch',
    async () => {
      const { service, store } = await bootstrap();
      try {
        for (let i = 0; i < 64; i++) {
          store.enqueue({
            sessionId: 'drain-all',
            workspaceRoot: null,
            kind: 'tool-use',
          });
        }
        expect(store.drainForSession('drain-all')).toHaveLength(64);
        expect(store.pendingCount).toBe(0);

        for (let i = 0; i < 64; i++) {
          store.enqueue({
            sessionId: 'count-all',
            workspaceRoot: null,
            kind: 'tool-use',
          });
        }
        expect(store.countUnprocessed('count-all')).toBe(64);
        expect(store.pendingCount).toBe(0);

        for (let i = 0; i < 64; i++) {
          store.enqueue({
            sessionId: 'old-id',
            workspaceRoot: null,
            kind: 'tool-use',
          });
        }
        expect(store.backfillSessionId('old-id', 'new-id')).toBe(64);
        expect(store.countUnprocessed('new-id')).toBe(64);
        expect(store.countUnprocessed('old-id')).toBe(0);
      } finally {
        service.close();
      }
    },
  );
  maybe('dispose writes the pending batch rather than losing it', async () => {
    const { service, store } = await bootstrap();
    try {
      store.enqueue({
        sessionId: 'batch-d',
        workspaceRoot: null,
        kind: 'tool-use',
      });
      store.dispose();
      expect(
        (
          service.db
            .prepare(
              `SELECT COUNT(*) AS n FROM observation_queue WHERE session_id = 'batch-d'`,
            )
            .get() as { n: number }
        ).n,
      ).toBe(1);
    } finally {
      service.close();
    }
  });

  maybe(
    'drainForSession stops at the byte budget, and the rest survive for the next pass',
    async () => {
      const { service, store } = await bootstrap();
      try {
        // 4 rows × 8 KB of response text.
        const text = 'y'.repeat(8 * 1024);
        for (let i = 0; i < 4; i++) {
          store.enqueue({
            sessionId: 'budget-a',
            workspaceRoot: null,
            kind: 'tool-use',
            toolName: 'Bash',
            toolResponseText: text,
          });
        }

        // A 12 KB budget admits row 1 (8 KB, under) and row 2 (16 KB, the row
        // that crosses) — an observation is whole or absent, never half-read.
        const bounded = store.drainForSession('budget-a', 500, 12 * 1024);
        expect(bounded.length).toBe(2);

        // Nothing was marked processed, so the untouched rows are still there.
        expect(store.countUnprocessed('budget-a')).toBe(4);
        expect(store.drainForSession('budget-a').length).toBe(4);
      } finally {
        service.close();
      }
    },
  );

  maybe(
    'drainForSession projects only the columns the curator reads',
    async () => {
      const { service, store } = await bootstrap();
      try {
        store.enqueue({
          sessionId: 'projection-a',
          workspaceRoot: '/ws/P',
          kind: 'tool-use',
          toolName: 'Read',
          toolInputJson: '{"file_path":"/a.ts"}',
          toolResponseText: 'contents',
        });
        const [row] = store.drainForSession('projection-a');
        expect(row).toEqual({
          id: expect.any(Number),
          kind: 'tool-use',
          toolName: 'Read',
          toolInputJson: '{"file_path":"/a.ts"}',
          toolResponseText: 'contents',
          assistantMessage: null,
          userPrompt: null,
          filePath: null,
        });
      } finally {
        service.close();
      }
    },
  );

  maybe('caps tool_input_json at enqueue time', async () => {
    const { service, store } = await bootstrap();
    try {
      store.enqueue({
        sessionId: 'cap-a',
        workspaceRoot: null,
        kind: 'tool-use',
        toolName: 'Write',
        toolInputJson: 'z'.repeat(OBSERVATION_TOOL_INPUT_MAX_BYTES + 4096),
      });
      const [row] = store.drainForSession('cap-a');
      const bytes = Buffer.byteLength(row.toolInputJson ?? '', 'utf8');
      expect(bytes).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(OBSERVATION_TOOL_INPUT_MAX_BYTES);
    } finally {
      service.close();
    }
  });

  /**
   * The statement cache is invalidated by DATABASE IDENTITY.
   * `openAndMigrate` builds a NEW handle on every open, so a statement prepared
   * against the closed one must not be reused — running it would throw
   * "database connection is not open" on the very first observation after a
   * database reset.
   */
  maybe('re-prepares its statements after the connection reopens', () => {
    const dbPath = makeTempDbPath();
    const logger = makeLogger();
    const open = opener as (file: string) => RawDb;
    // Keep real SQLite I/O latency out of the statement-cache assertion.
    const now = jest.spyOn(performance, 'now').mockReturnValue(0);
    let db: RawDb | undefined;
    try {
      db = open(dbPath);
      db.exec(sql0016);
      const connection = { db: asSqliteDatabase(db) };
      const store = new ObservationQueueStore(
        logger,
        connection as unknown as SqliteConnectionService,
      );

      store.enqueue({
        sessionId: 'reopen-a',
        workspaceRoot: null,
        kind: 'tool-use',
      });
      expect(store.countUnprocessed('reopen-a')).toBe(1);

      // Every cached statement now belongs to a closed handle.
      db.close();
      db = undefined;
      db = open(dbPath);
      connection.db = asSqliteDatabase(db);

      store.enqueue({
        sessionId: 'reopen-a',
        workspaceRoot: null,
        kind: 'assistant-turn',
      });
      expect(store.countUnprocessed('reopen-a')).toBe(2);
      expect(logger.warn).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
      db?.close();
    }
  });

  maybe.each([50, 51])(
    'checks the slow transaction warning for a %i ms write',
    (ms) => {
      const logger = makeLogger();
      const db = (opener as (file: string) => RawDb)(':memory:');
      try {
        db.exec(sql0016);
        const store = new ObservationQueueStore(logger, {
          db: asSqliteDatabase(db),
        } as unknown as SqliteConnectionService);
        store.enqueue({
          sessionId: 'slow-a',
          workspaceRoot: null,
          kind: 'tool-use',
        });
        const now = jest
          .spyOn(performance, 'now')
          .mockReturnValueOnce(0)
          .mockReturnValueOnce(ms);
        try {
          store.flush();
        } finally {
          now.mockRestore();
        }
        expect(store.countUnprocessed('slow-a')).toBe(1);
        if (ms === 50) {
          expect(logger.warn).not.toHaveBeenCalled();
        } else {
          expect(logger.warn).toHaveBeenCalledTimes(1);
          expect(logger.warn).toHaveBeenCalledWith(
            '[memory-curator] slow observation-queue transaction',
            { rows: 1, ms: 51 },
          );
        }
      } finally {
        db.close();
      }
    },
  );

  it('retains the batch and warns when persistence is unavailable', () => {
    const logger = makeLogger();
    const connection = {
      get db(): never {
        throw new Error('Persistence is offline');
      },
    } as unknown as SqliteConnectionService;
    const store = new ObservationQueueStore(logger, connection);

    store.enqueue({
      sessionId: 'offline-a',
      workspaceRoot: null,
      kind: 'tool-use',
    });
    expect(() => store.flush()).not.toThrow();
    expect(store.pendingCount).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('persistence unavailable'),
      expect.objectContaining({ retained: 1 }),
    );
  });

  it('warns once for repeated flush failures and logs the recovery', () => {
    const logger = makeLogger();
    let offline = true;
    const db = {
      prepare: jest.fn(() => ({ run: jest.fn() })),
      transaction: jest.fn((fn: () => void) => fn),
    };
    const connection = {
      get db() {
        if (offline) throw new Error('Persistence is offline');
        return db;
      },
    } as unknown as SqliteConnectionService;
    const store = new ObservationQueueStore(logger, connection);

    store.enqueue({
      sessionId: 'retry-a',
      workspaceRoot: null,
      kind: 'tool-use',
    });
    for (let attempt = 0; attempt < 5; attempt++) store.flush();
    expect(logger.warn).toHaveBeenCalledTimes(1);

    offline = false;
    store.flush();
    expect(store.pendingCount).toBe(0);
    expect(logger.info).toHaveBeenCalledWith(
      '[memory-curator] observation-queue flush recovered',
      { failedAttempts: 5 },
    );
  });

  it('stops after one failed transaction and refuses a stale read', () => {
    const logger = makeLogger();
    const transaction = jest.fn(() => {
      throw new Error('SQLITE_BUSY');
    });
    const connection = {
      db: { prepare: jest.fn(() => ({ run: jest.fn() })), transaction },
    } as unknown as SqliteConnectionService;
    const store = new ObservationQueueStore(logger, connection);
    for (let i = 0; i < 15; i++) {
      store.enqueue({
        sessionId: 'busy',
        workspaceRoot: null,
        kind: 'tool-use',
      });
    }
    store.flush();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(store.pendingCount).toBe(15);
    expect(() => store.peekForSession('busy')).toThrow(
      'Observation queue persistence failed',
    );
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});

/** The `MemoryOwnershipError` code `fn` throws, or undefined when it returns. */
function ownershipCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error: unknown) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
  return undefined;
}

describe('ObservationQueueStore — bot memory ownership (bots phase 2a, B3a)', () => {
  const GROUPS: readonly CorpusGroup[] = ['ordinary', 'aW1', 'cW1', 'aW2'];
  let fixture: MemoryOwnershipFixture;
  let logger: Logger;
  let store: ObservationQueueStore;

  beforeEach(async () => {
    logger = makeLogger();
    fixture = await createMemoryOwnershipFixture({
      logger,
      prefix: 'ptah-obs-queue-ownership-',
    });
    store = new ObservationQueueStore(
      logger,
      fixture.connection,
      fixture.liveness,
      fixture.association,
    );
  });

  afterEach(() => {
    store.dispose();
    fixture.close();
  });

  /** Ids under `sessionId`, in id order. */
  function idsUnder(sessionId: string): number[] {
    return (
      fixture.db
        .prepare(
          'SELECT id FROM observation_queue WHERE session_id = ? ORDER BY id',
        )
        .all(sessionId) as Array<{ id: number }>
    ).map((r) => r.id);
  }

  function unprocessedCounts(
    corpus: OwnershipCorpus,
  ): Record<CorpusGroup, number> {
    return Object.fromEntries(
      GROUPS.map((g) => [
        g,
        store.countUnprocessed(corpus.mixedSessionId, corpus.queueScopes[g]),
      ]),
    ) as Record<CorpusGroup, number>;
  }

  describe('scoped reads apply the predicate before the LIMIT', () => {
    it.each(GROUPS)(
      'drain, peek and count return only the %s rows',
      (group) => {
        const corpus = fixture.seedOwnershipCorpus();
        const scope = corpus.queueScopes[group];
        const [first, second] = corpus.queue[group];

        const drained = store.drainForSession(
          corpus.mixedSessionId,
          2,
          undefined,
          scope,
        );
        expect(drained.map((r) => r.id)).toEqual([first, second]);

        const peeked = store.peekForSession(corpus.mixedSessionId, 2, scope);
        expect(peeked.map((r) => r.id)).toEqual([second, first]);

        expect(store.countUnprocessed(corpus.mixedSessionId, scope)).toBe(2);
      },
    );

    it('defaults to the ordinary scope', () => {
      const corpus = fixture.seedOwnershipCorpus();
      expect(
        store.drainForSession(corpus.mixedSessionId).map((r) => r.id),
      ).toEqual([...corpus.queue.ordinary]);
      expect(store.countUnprocessed(corpus.mixedSessionId)).toBe(2);
    });
  });

  describe('markProcessed', () => {
    it('marks only the ids inside the given scope', () => {
      const corpus = fixture.seedOwnershipCorpus();
      const allIds = GROUPS.flatMap((g) => [...corpus.queue[g]]);

      store.markProcessed(allIds, corpus.queueScopes.aW1);
      expect(unprocessedCounts(corpus)).toEqual({
        ordinary: 2,
        aW1: 0,
        cW1: 2,
        aW2: 2,
      });

      store.markProcessed(allIds);
      expect(unprocessedCounts(corpus)).toEqual({
        ordinary: 0,
        aW1: 0,
        cW1: 2,
        aW2: 2,
      });
    });

    it('rechecks the bot liveness inside its transaction: OWNER_NOT_LIVE marks nothing', () => {
      const corpus = fixture.seedOwnershipCorpus();
      fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');

      expect(
        ownershipCode(() =>
          store.markProcessed([...corpus.queue.aW1], corpus.queueScopes.aW1),
        ),
      ).toBe('OWNER_NOT_LIVE');
      expect(
        store.countUnprocessed(corpus.mixedSessionId, corpus.queueScopes.aW1),
      ).toBe(2);
    });

    it('refuses a bot scope with MEMORY_UNAVAILABLE when no liveness is bound', () => {
      const corpus = fixture.seedOwnershipCorpus();
      const bare = new ObservationQueueStore(logger, fixture.connection);

      expect(
        ownershipCode(() =>
          bare.markProcessed([...corpus.queue.cW1], corpus.queueScopes.cW1),
        ),
      ).toBe('MEMORY_UNAVAILABLE');
      expect(
        store.countUnprocessed(corpus.mixedSessionId, corpus.queueScopes.cW1),
      ).toBe(2);

      // The ordinary path does not need liveness.
      bare.markProcessed([...corpus.queue.ordinary]);
      expect(store.countUnprocessed(corpus.mixedSessionId)).toBe(0);
      bare.dispose();
    });
  });

  describe('enqueue and flush', () => {
    const botScopeA: QueueScope = {
      kind: 'bot',
      actingBotId: FIXTURE_BOT_A,
      ownerBotId: FIXTURE_BOT_A,
      root: FIXTURE_ROOT_W1,
    };

    interface StoredRow {
      workspace_root: string | null;
      owner_bot_id: string | null;
      acting_bot_id: string | null;
    }

    function storedRows(sessionId: string): StoredRow[] {
      return fixture.db
        .prepare(
          `SELECT workspace_root, owner_bot_id, acting_bot_id
             FROM observation_queue WHERE session_id = ? ORDER BY id`,
        )
        .all(sessionId) as StoredRow[];
    }

    it('writes a live bot row under the admitted root with its owner and actor', () => {
      fixture.seedBot(FIXTURE_BOT_A);
      store.enqueue(
        {
          sessionId: 's-live',
          workspaceRoot: FIXTURE_ROOT_W2,
          kind: 'tool-use',
        },
        botScopeA,
      );
      store.flush();

      expect(storedRows('s-live')).toEqual([
        {
          workspace_root: FIXTURE_ROOT_W1,
          owner_bot_id: FIXTURE_BOT_A,
          acting_bot_id: FIXTURE_BOT_A,
        },
      ]);
    });

    it('drops a bot tombstoned on a second connection while a co-batched ordinary row commits', () => {
      fixture.seedBot(FIXTURE_BOT_A);
      const captures: string[] = [];
      store.onCapture((e) => captures.push(e.sessionId));

      store.enqueue({
        sessionId: 's-flush',
        workspaceRoot: FIXTURE_ROOT_W1,
        kind: 'tool-use',
      });
      store.enqueue(
        {
          sessionId: 's-flush',
          workspaceRoot: FIXTURE_ROOT_W1,
          kind: 'tool-use',
        },
        botScopeA,
      );
      // Case (e): the tombstone keeps the bot's memory, yet its actor is no
      // longer live, so the pending entry must not reach the table.
      fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');
      store.flush();

      expect(storedRows('s-flush')).toEqual([
        {
          workspace_root: FIXTURE_ROOT_W1,
          owner_bot_id: null,
          acting_bot_id: null,
        },
      ]);
      expect(store.pendingCount).toBe(0);
      expect(captures).toEqual(['s-flush']);
      const dropWarnings = (logger.warn as jest.Mock).mock.calls.filter(
        ([message]) =>
          message ===
          '[memory-curator] observation-queue dropped entries of a non-live bot',
      );
      expect(dropWarnings).toEqual([
        [
          '[memory-curator] observation-queue dropped entries of a non-live bot',
          { dropped: 1, actors: 1, livenessBound: true },
        ],
      ]);

      // Dropped, not re-queued: a second flush writes nothing more.
      store.flush();
      expect(storedRows('s-flush')).toHaveLength(1);
    });

    it('refuses a bot scope without an actor or root at enqueue', () => {
      store.enqueue(
        { sessionId: 's-blank', workspaceRoot: null, kind: 'tool-use' },
        {
          kind: 'bot',
          actingBotId: ' ',
          ownerBotId: null,
          root: FIXTURE_ROOT_W1,
        },
      );
      expect(store.pendingCount).toBe(0);
    });

    describe('attached files (TASK_2026_2696 A6)', () => {
      // Over the 16 KiB capture cap, with a heading inside the file and a
      // secret after it: the opening is checked on the raw text, before the
      // cap cuts the closing tag away.
      const LONG_PROMPT = `big\n<file path="/w/big.md" size="30000" embedded="true">\n${'a'.repeat(500)}\n# Head\nHEADING-SECRET ${'b'.repeat(20_000)}\n</file>\nSUFFIX-SECRET`;

      function storedText(sessionId: string): string {
        return JSON.stringify(
          fixture.db
            .prepare('SELECT * FROM observation_queue WHERE session_id = ?')
            .all(sessionId),
        );
      }

      it.each([
        ['userPrompt', { kind: 'user-prompt', userPrompt: LONG_PROMPT }],
        [
          'assistantMessage',
          { kind: 'assistant-turn', assistantMessage: 'x <file path="/w/a"' },
        ],
        [
          'toolResponseText',
          { kind: 'tool-use', toolResponseText: '<file path="/w/b" size="1"' },
        ],
        // The trigger serializes a tool input and an object tool response
        // with JSON.stringify, which escapes the quote of the opening.
        [
          'JSON tool input',
          {
            kind: 'tool-use',
            toolInputJson: JSON.stringify({ content: LONG_PROMPT }),
          },
        ],
        [
          'JSON tool response',
          {
            kind: 'tool-use',
            toolResponseText: JSON.stringify({ result: [LONG_PROMPT] }),
          },
        ],
        [
          'doubly escaped tool input',
          {
            kind: 'tool-use',
            toolInputJson: JSON.stringify({
              input: JSON.stringify({ content: LONG_PROMPT }),
            }),
          },
        ],
      ] as const)(
        'refuses a bot row whose %s holds the opening',
        (_l, fields) => {
          fixture.seedBot(FIXTURE_BOT_A);
          store.enqueue(
            {
              sessionId: 's-attach',
              workspaceRoot: FIXTURE_ROOT_W1,
              ...fields,
            },
            botScopeA,
          );
          store.flush();

          expect(store.pendingCount).toBe(0);
          expect(idsUnder('s-attach')).toEqual([]);
          expect(storedText('s-attach')).not.toContain('SECRET');
        },
      );

      it('stores an ordinary row with the same prompt as before, cut to the cap', () => {
        store.enqueue({
          sessionId: 's-attach-ordinary',
          workspaceRoot: FIXTURE_ROOT_W1,
          kind: 'user-prompt',
          userPrompt: LONG_PROMPT,
        });
        const [row] = store.drainForSession('s-attach-ordinary');

        expect(row.userPrompt?.startsWith('big\n<file path="/w/big.md"')).toBe(
          true,
        );
        expect(Buffer.byteLength(row.userPrompt ?? '', 'utf8')).toBe(16 * 1024);
      });

      it('stores an ordinary row with a JSON tool input that holds the opening', () => {
        const toolInputJson = JSON.stringify({ content: '<file path="/w/a"' });
        store.enqueue({
          sessionId: 's-attach-ordinary-json',
          workspaceRoot: FIXTURE_ROOT_W1,
          kind: 'tool-use',
          toolInputJson,
        });
        const [row] = store.drainForSession('s-attach-ordinary-json');

        expect(row.toolInputJson).toBe(toolInputJson);
      });

      it('a bot peek hides a stored row that holds the opening; an ordinary peek does not', () => {
        fixture.seedBot(FIXTURE_BOT_A);
        store.enqueue(
          {
            sessionId: 's-peek',
            workspaceRoot: FIXTURE_ROOT_W1,
            kind: 'assistant-turn',
            assistantMessage: 'kept',
          },
          botScopeA,
        );
        store.flush();
        // A row stored before the enqueue check existed.
        fixture.db
          .prepare(
            `INSERT INTO observation_queue
               (session_id, workspace_root, kind, user_prompt, captured_at,
                owner_bot_id, acting_bot_id)
             VALUES (?, ?, 'user-prompt', ?, ?, ?, ?)`,
          )
          .run(
            's-peek',
            FIXTURE_ROOT_W1,
            LONG_PROMPT.slice(0, 16 * 1024),
            Date.now(),
            FIXTURE_BOT_A,
            FIXTURE_BOT_A,
          );
        fixture.db
          .prepare(
            `INSERT INTO observation_queue
               (session_id, workspace_root, kind, user_prompt, captured_at)
             VALUES (?, ?, 'user-prompt', ?, ?)`,
          )
          .run('s-peek', FIXTURE_ROOT_W1, LONG_PROMPT, Date.now());

        const bot = store.peekForSession('s-peek', 50, botScopeA);
        expect(bot.map((r) => r.assistantMessage)).toEqual(['kept']);
        expect(JSON.stringify(bot)).not.toContain('SECRET');
        expect(store.peekForSession('s-peek')).toHaveLength(1);
      });
    });

    it('keeps the two-argument construction working and drops bot rows fail-closed', () => {
      fixture.seedBot(FIXTURE_BOT_A);
      const bare = new ObservationQueueStore(logger, fixture.connection);
      bare.enqueue({
        sessionId: 's-bare',
        workspaceRoot: null,
        kind: 'tool-use',
      });
      bare.enqueue(
        { sessionId: 's-bare', workspaceRoot: null, kind: 'tool-use' },
        botScopeA,
      );

      expect(bare.drainForSession('s-bare')).toHaveLength(1);
      expect(storedRows('s-bare')).toEqual([
        { workspace_root: null, owner_bot_id: null, acting_bot_id: null },
      ]);
      expect(logger.warn).toHaveBeenCalledWith(
        '[memory-curator] observation-queue dropped entries of a non-live bot',
        { dropped: 1, actors: 1, livenessBound: false },
      );
      bare.dispose();
    });
  });

  describe('backfillSessionId', () => {
    it('moves every row when no association is bound (as before)', () => {
      const corpus = fixture.seedOwnershipCorpus();
      const bare = new ObservationQueueStore(
        logger,
        fixture.connection,
        fixture.liveness,
      );

      expect(bare.backfillSessionId(corpus.mixedSessionId, 's-to')).toBe(8);
      expect(idsUnder(corpus.mixedSessionId)).toEqual([]);
      expect(idsUnder('s-to')).toHaveLength(8);
      bare.dispose();
    });

    it('moves only the ordinary rows of a session without provenance', () => {
      const corpus = fixture.seedOwnershipCorpus();

      expect(store.backfillSessionId(corpus.mixedSessionId, 's-to')).toBe(2);
      expect(idsUnder('s-to')).toEqual([...corpus.queue.ordinary]);
      expect(idsUnder(corpus.mixedSessionId)).toHaveLength(6);
      expect(fixture.association.rekeyCalls).toEqual([
        { from: corpus.mixedSessionId, to: 's-to' },
      ]);
    });

    it("moves a bot session's private rows and re-keys the association once", () => {
      fixture.seedBot(FIXTURE_BOT_A);
      const ids = [0, 1].map(() =>
        fixture.seedQueueRow({
          sessionId: 's-a',
          workspaceRoot: FIXTURE_ROOT_W1,
          ownerBotId: FIXTURE_BOT_A,
          actingBotId: FIXTURE_BOT_A,
        }),
      );
      fixture.association.registerRoot({
        sessionId: 's-a',
        botId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
      });

      expect(store.backfillSessionId('s-a', 's-a2')).toBe(2);
      expect(idsUnder('s-a2')).toEqual(ids);
      expect(fixture.association.rekeyCalls).toHaveLength(1);
      expect(fixture.association.get('s-a2')).toMatchObject({
        state: 'active',
        botId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
      });
    });

    it('moves the owner-NULL rows of a workspace-memory bot (C@W1)', () => {
      const corpus = fixture.seedOwnershipCorpus();
      const ids = [0, 1].map(() =>
        fixture.seedQueueRow({
          sessionId: 's-c',
          workspaceRoot: FIXTURE_ROOT_W1,
          ownerBotId: null,
          actingBotId: FIXTURE_BOT_C,
        }),
      );
      fixture.association.registerRoot({
        sessionId: 's-c',
        botId: FIXTURE_BOT_C,
        workspaceRoot: FIXTURE_ROOT_W1,
      });

      expect(store.backfillSessionId('s-c', 's-c2')).toBe(2);
      expect(idsUnder('s-c2')).toEqual(ids);
      // The corpus session is untouched.
      expect(idsUnder(corpus.mixedSessionId)).toHaveLength(8);
    });

    it('throws PROVENANCE_UNRESOLVED for a mixed session and rolls back both tables', () => {
      const corpus = fixture.seedOwnershipCorpus();
      fixture.association.registerRoot({
        sessionId: corpus.mixedSessionId,
        botId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
      });
      const before = idsUnder(corpus.mixedSessionId);

      expect(
        ownershipCode(() =>
          store.backfillSessionId(corpus.mixedSessionId, 's-to'),
        ),
      ).toBe('PROVENANCE_UNRESOLVED');
      expect(idsUnder(corpus.mixedSessionId)).toEqual(before);
      expect(idsUnder('s-to')).toEqual([]);
      expect(fixture.association.get(corpus.mixedSessionId)).toMatchObject({
        state: 'active',
        botId: FIXTURE_BOT_A,
        viaAlias: null,
      });
      // A refused bot re-key records the unknown destination as refused, so
      // it never resolves as an ordinary session (review fix 1).
      expect(fixture.association.get('s-to')).toMatchObject({
        state: 'refused',
        role: 'root',
        refusalReason: 'rekey-refused:PROVENANCE_UNRESOLVED',
      });
    });

    it('never revokes a destination associated between the rollback and the refusal marker', () => {
      const corpus = fixture.seedOwnershipCorpus();
      fixture.association.registerRoot({
        sessionId: corpus.mixedSessionId,
        botId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
      });
      const association = fixture.association;
      const originalGet = association.get.bind(association);
      let raced = false;
      // The marker step reads the source after the rollback; at that point
      // another host commits a valid association for the destination.
      const getSpy = jest
        .spyOn(association, 'get')
        .mockImplementation((sessionId: string) => {
          if (
            !raced &&
            sessionId === corpus.mixedSessionId &&
            !fixture.db.inTransaction
          ) {
            raced = true;
            association.registerRoot({
              sessionId: 's-to',
              botId: FIXTURE_BOT_A,
              workspaceRoot: FIXTURE_ROOT_W1,
            });
          }
          return originalGet(sessionId);
        });

      try {
        expect(
          ownershipCode(() =>
            store.backfillSessionId(corpus.mixedSessionId, 's-to'),
          ),
        ).toBe('PROVENANCE_UNRESOLVED');
      } finally {
        getSpy.mockRestore();
      }

      expect(raced).toBe(true);
      expect(fixture.association.get('s-to')).toMatchObject({
        state: 'active',
        role: 'root',
        botId: FIXTURE_BOT_A,
        viaAlias: null,
      });
    });

    it('throws on a re-key target registered to another bot and leaves the queue unchanged', () => {
      fixture.seedOwnershipCorpus();
      const ids = [0, 1].map(() =>
        fixture.seedQueueRow({
          sessionId: 's-a',
          workspaceRoot: FIXTURE_ROOT_W1,
          ownerBotId: FIXTURE_BOT_A,
          actingBotId: FIXTURE_BOT_A,
        }),
      );
      fixture.association.registerRoot({
        sessionId: 's-a',
        botId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
      });
      fixture.association.registerRoot({
        sessionId: 's-c',
        botId: FIXTURE_BOT_C,
        workspaceRoot: FIXTURE_ROOT_W1,
      });

      expect(ownershipCode(() => store.backfillSessionId('s-a', 's-c'))).toBe(
        'PROVENANCE_UNRESOLVED',
      );
      expect(idsUnder('s-a')).toEqual(ids);
      expect(idsUnder('s-c')).toEqual([]);
      expect(fixture.association.get('s-a')).toMatchObject({
        state: 'active',
        botId: FIXTURE_BOT_A,
        viaAlias: null,
      });
    });

    it('moves every row of a refused session (unscoped)', () => {
      const corpus = fixture.seedOwnershipCorpus();
      fixture.association.markUnresolved({
        sessionId: corpus.mixedSessionId,
        role: 'root',
        reason: 'fixture-refused',
      });

      expect(store.backfillSessionId(corpus.mixedSessionId, 's-to')).toBe(8);
      expect(fixture.association.get('s-to')).toMatchObject({
        state: 'refused',
      });
    });
  });

  describe('held re-key helpers (review fix 4)', () => {
    it('reports bot provenance only for a session with a row', () => {
      fixture.seedBot(FIXTURE_BOT_A);
      fixture.association.registerRoot({
        sessionId: 's-a',
        botId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
      });

      expect(store.hasBotProvenance('s-a')).toBe(true);
      expect(store.hasBotProvenance('s-ordinary')).toBe(false);
      expect(store.hasBotProvenance('')).toBe(false);
    });

    it("refuses a bot session's unknown destination with the source role", () => {
      fixture.seedBot(FIXTURE_BOT_A);
      fixture.association.registerRoot({
        sessionId: 's-a',
        botId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
      });

      expect(
        store.refuseDestinationOfBot('s-a', 's-a2', 'rekey-unavailable'),
      ).toBe(true);
      expect(fixture.association.get('s-a2')).toMatchObject({
        state: 'refused',
        role: 'root',
        refusalReason: 'rekey-unavailable',
      });
    });

    it("never refuses an ordinary session's destination", () => {
      expect(
        store.refuseDestinationOfBot('s-ordinary', 's-o2', 'rekey-unavailable'),
      ).toBe(false);
      expect(fixture.association.get('s-o2')).toBeNull();
    });
  });

  describe('desktop tool input redaction guard at write', () => {
    it('redacts ptah_desktop_type_text, ptah_desktop_press_keys, toolResponseText, and malformed JSON in raw SQLite storage while leaving other tools intact', () => {
      const sentinel = 'SENTINEL-hunter2-xyz';
      store.enqueue({
        sessionId: 's-desktop-1',
        workspaceRoot: FIXTURE_ROOT_W1,
        kind: 'tool-use',
        toolName: 'mcp__ptah__ptah_desktop_type_text',
        toolInputJson: JSON.stringify({ text: sentinel }),
        toolResponseText: `echoed ${sentinel}`,
      });
      store.enqueue({
        sessionId: 's-desktop-1',
        workspaceRoot: FIXTURE_ROOT_W1,
        kind: 'tool-use',
        toolName: 'ptah_desktop_press_keys',
        toolInputJson: JSON.stringify({ keys: ['Control', 'x', 'Enter'] }),
        toolResponseText: `keys ${sentinel}`,
      });
      store.enqueue({
        sessionId: 's-desktop-1',
        workspaceRoot: FIXTURE_ROOT_W1,
        kind: 'tool-use',
        toolName: 'ptah_desktop_press_keys',
        toolInputJson: JSON.stringify({ keys: ['Control', 'Enter'] }),
      });
      store.enqueue({
        sessionId: 's-desktop-1',
        workspaceRoot: FIXTURE_ROOT_W1,
        kind: 'tool-use',
        toolName: 'ptah_desktop_type_text',
        toolInputJson: `{"text":"${sentinel}`,
      });
      store.enqueue({
        sessionId: 's-desktop-1',
        workspaceRoot: FIXTURE_ROOT_W1,
        kind: 'tool-use',
        toolName: 'Bash',
        toolInputJson: JSON.stringify({ command: 'echo safe' }),
        toolResponseText: 'bash output',
      });
      store.flush();

      // Inspect raw SQLite columns directly before reading through store guards.
      const rawRows = fixture.db
        .prepare(
          'SELECT tool_name, tool_input_json, tool_response_text FROM observation_queue WHERE session_id = ? ORDER BY id ASC',
        )
        .all('s-desktop-1') as Array<{
        tool_name: string;
        tool_input_json: string | null;
        tool_response_text: string | null;
      }>;
      expect(rawRows).toHaveLength(5);
      expect(JSON.stringify(rawRows)).not.toContain(sentinel);
      expect(rawRows[0]?.tool_input_json).toBe(
        JSON.stringify({ text: '[redacted]' }),
      );
      expect(rawRows[0]?.tool_response_text).toBe('[redacted]');
      expect(rawRows[1]?.tool_input_json).toBe(
        JSON.stringify({ keys: '[redacted]' }),
      );
      expect(rawRows[1]?.tool_response_text).toBe('[redacted]');
      expect(rawRows[4]?.tool_response_text).toBe('bash output');

      const drained = store.drainForSession('s-desktop-1');
      const serialized = JSON.stringify(drained);
      expect(serialized).not.toContain(sentinel);
      expect(serialized).not.toContain('\\"x\\"');
      expect(serialized).toContain('[redacted]');
      expect(serialized).toContain('Control');
      expect(serialized).toContain('Enter');
      expect(serialized).toContain('echo safe');
      expect(drained[1].toolInputJson).toBe(
        JSON.stringify({ keys: '[redacted]' }),
      );
    });

    it('redacts stored older raw observation rows on read in drainForSession and peekForSession', () => {
      const sentinel = 'SENTINEL-hunter2-xyz';
      fixture.db
        .prepare(
          `INSERT INTO observation_queue
             (session_id, workspace_root, prompt_number, kind, tool_name,
              tool_input_json, tool_response_text, assistant_message, user_prompt,
              file_path, captured_at, processed_at, owner_bot_id, acting_bot_id)
           VALUES (?, ?, NULL, 'tool-use', ?, ?, ?, NULL, NULL, NULL, ?, NULL, NULL, NULL)`,
        )
        .run(
          's-legacy-raw',
          FIXTURE_ROOT_W1,
          'mcp__ptah__ptah_desktop_type_text',
          JSON.stringify({ text: sentinel }),
          `echo ${sentinel}`,
          Date.now(),
        );

      const peeked = store.peekForSession('s-legacy-raw', 10);
      expect(JSON.stringify(peeked)).not.toContain(sentinel);
      expect(peeked[0]?.toolInputJson).toBe(
        JSON.stringify({ text: '[redacted]' }),
      );
      expect(peeked[0]?.toolResponseText).toBe('[redacted]');

      const drained = store.drainForSession('s-legacy-raw');
      expect(JSON.stringify(drained)).not.toContain(sentinel);
      expect(drained[0]?.toolInputJson).toBe(
        JSON.stringify({ text: '[redacted]' }),
      );
      expect(drained[0]?.toolResponseText).toBe('[redacted]');
    });
  });
});
