import * as fs from 'node:fs';
import * as path from 'node:path';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SessionStoreLogger } from '../session-store-logger';
import {
  defaultBetterSqlite3Factory,
  type SqliteDatabase,
  type SqliteDatabaseFactory,
} from '../sqlite-connection.service';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';
import type { ReadOnlyUsageConnection, UsageStore } from './usage-analytics-sql';

// No mmap or temp_store tuning: this file holds small rows. Applied with exec
// so a test can run on node:sqlite, which has no pragma() method.
const SESSION_STORE_PRAGMAS = [
  'PRAGMA journal_mode = WAL',
  'PRAGMA foreign_keys = ON',
  'PRAGMA synchronous = NORMAL',
  'PRAGMA busy_timeout = 5000',
] as const;

/**
 * The connection to `sessions.sqlite`.
 *
 * Opened on first use rather than with ptah.sqlite: that one opens late in
 * boot (boot-heavy-services), while sessions are read and written from the
 * first seconds. Electron and the CLI both open this file; WAL and
 * busy_timeout cover the two processes.
 *
 * `close()` is final: a later `ready()` rejects instead of opening a second
 * connection, so a write that races a shutdown fails rather than landing on a
 * connection nobody closes.
 */
export class SessionStoreDatabase implements UsageStore {
  private database: SqliteDatabase | null = null;
  private opening: Promise<SqliteDatabase> | null = null;
  private closed = false;
  private readonly readOnlyConnections = new Set<{ close: () => void }>();

  constructor(
    private readonly dbPath: string,
    private readonly logger: SessionStoreLogger,
    private readonly factory: SqliteDatabaseFactory = defaultBetterSqlite3Factory,
  ) {}

  get path(): string {
    return this.dbPath;
  }

  /** The open, migrated connection. Opens it on the first call. */
  ready(): Promise<SqliteDatabase> {
    if (this.closed) return Promise.reject(new Error('Session store is closed'));
    if (this.database) return Promise.resolve(this.database);
    this.opening ??= this.open().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  /**
   * Opens a separate read-only connection to the same WAL database for
   * multi-slice snapshot reads. Returns `null` for in-memory or non-WAL
   * databases where holding a read transaction across yields is unsafe.
   */
  async openReadOnlyConnection(): Promise<ReadOnlyUsageConnection | null> {
    if (this.closed) throw new Error('Session store is closed');
    const primary = await this.ready();
    if (this.closed) throw new Error('Session store is closed');
    if (
      this.dbPath === ':memory:' ||
      this.dbPath.startsWith('file::memory:') ||
      !isWalJournalMode(primary)
    ) {
      return null;
    }
    const conn = this.factory(this.dbPath);
    let connClosed = false;
    const entry: { close: () => void } = {
      close: () => closeOnce(),
    };
    const closeOnce = (): void => {
      if (connClosed) return;
      connClosed = true;
      this.readOnlyConnections.delete(entry);
      conn.close();
    };
    try {
      conn.exec('PRAGMA query_only = ON');
      conn.exec('PRAGMA busy_timeout = 5000');
      if (!isWalJournalMode(conn)) {
        closeOnce();
        return null;
      }
      if (this.closed) {
        closeOnce();
        throw new Error('Session store is closed');
      }
    } catch (error: unknown) {
      closeOnce();
      throw error;
    }
    this.readOnlyConnections.add(entry);
    return {
      exec: (sql) => conn.exec(sql),
      prepare: (sql) => conn.prepare(sql),
      close: closeOnce,
      get isOpen(): boolean {
        return !connClosed;
      },
    };
  }

  close(): void {
    this.closed = true;
    const db = this.database;
    this.database = null;
    for (const reader of [...this.readOnlyConnections]) {
      reader.close();
    }
    this.readOnlyConnections.clear();
    db?.close();
  }

  private async open(): Promise<SqliteDatabase> {
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const db = this.factory(this.dbPath);
    try {
      for (const pragma of SESSION_STORE_PRAGMAS) db.exec(pragma);
      const result = await new SqliteMigrationRunner(db, this.logger).applyAll(
        SESSION_STORE_MIGRATIONS,
        { vecExtensionLoaded: false },
      );
      this.logger.info('[persistence-sqlite] session store open', {
        dbPath: this.dbPath,
        applied: result.appliedVersions,
        finalVersion: result.finalVersion,
      });
    } catch (error: unknown) {
      db.close();
      throw error;
    }
    if (this.closed) {
      // close() ran while this open was migrating: do not keep a connection nobody will close.
      db.close();
      throw new Error('Session store is closed');
    }
    this.database = db;
    return db;
  }
}

function isWalJournalMode(db: Pick<SqliteDatabase, 'prepare'>): boolean {
  try {
    const row = db.prepare('PRAGMA journal_mode').get() as
      | { journal_mode?: unknown }
      | undefined;
    return typeof row?.journal_mode === 'string' && row.journal_mode.toLowerCase() === 'wal';
  } catch {
    // degradation-audit: optional-capability - an unknown journal mode only
    // rules out the second read-only connection. Reads use the primary one.
    return false;
  }
}
