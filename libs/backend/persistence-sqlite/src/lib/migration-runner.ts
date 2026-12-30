/**
 * SqliteMigrationRunner — applies numbered SQL migrations to a SQLite DB.
 *
 * Behaviour:
 *  - Forward-only: refuses to start if the DB reports a `schema_migrations`
 *    version higher than the highest version bundled with this build (the
 *    user must upgrade Ptah).
 *  - Idempotent: if a migration's version is already in `schema_migrations`,
 *    it is silently skipped.
 *  - Atomic per migration: each migration's SQL plus its bookkeeping row is
 *    wrapped in `BEGIN IMMEDIATE` / `COMMIT`. A failure mid-way reverts that
 *    migration; previously-applied migrations remain.
 *
 * The runner does NOT manage the connection itself — open/close is the
 * responsibility of {@link SqliteConnectionService}. The runner only needs a
 * minimal `SqliteDatabase` shape so it can be unit-tested without a real
 * better-sqlite3 instance.
 */
import type { SessionStoreLogger } from './session-store-logger';
import type { Migration } from './migrations';
import type { SqliteDatabase } from './sqlite-connection.service';
import { KEEP_BY_KIND, type IBackupService } from './backup.service';
import {
  archiveSkillPipeline,
  FIRST_DESTRUCTIVE_SKILL_PIPELINE_VERSION,
} from './skill-pipeline-archive';

/** Result of an `applyAll` run — useful for telemetry. */
export interface MigrationRunResult {
  /** Versions that were freshly applied during this call. */
  readonly appliedVersions: number[];
  /** Versions that were already present and therefore skipped. */
  readonly skippedVersions: number[];
  /**
   * Highest version present after the run, including versions a peer
   * connection applied while this run was in progress.
   */
  readonly finalVersion: number;
}

export class SqliteMigrationRunner {
  private _lastAppliedVersion = 0;

  /**
   * The `finalVersion` of the last `applyAll` run (including versions a peer
   * connection applied meanwhile), or 0 if none.
   */
  get lastAppliedVersion(): number {
    return this._lastAppliedVersion;
  }

  constructor(
    private readonly db: SqliteDatabase,
    private readonly logger: SessionStoreLogger,
    private readonly backupService?: IBackupService,
    private readonly archiveRoot?: string,
    /** Monotonic clock in ms. Injectable so specs are deterministic. */
    private readonly now: () => number = () => performance.now(),
  ) {}

  /**
   * Apply every migration in {@link migrations} that is not yet recorded in
   * `schema_migrations`. Migrations are processed in ascending `version`
   * order regardless of input order.
   *
   * @param migrations - List of migrations to apply.
   * @param options.vecExtensionLoaded - When `false`, each migration's base
   *   `sql` still applies; any `vecSql` is deferred into
   *   `schema_migrations_vec_pending`, and pure-vec migrations
   *   (`requiresVec: true` with no base `sql`) are skipped + deferred without
   *   being recorded as applied. When `true`, deferred vec statements are
   *   caught up at the end of the run. This keeps base relational + FTS5
   *   tables available even when the sqlite-vec native extension is missing.
   *
   * @throws Error if the DB reports a version higher than the bundled max
   *         (forward-only invariant per architecture §8.5).
   */
  async applyAll(
    migrations: readonly Migration[],
    options: { vecExtensionLoaded?: boolean } = {},
  ): Promise<MigrationRunResult> {
    const vecLoaded = options.vecExtensionLoaded !== false; // default true for backward compat
    if (migrations.length === 0) {
      return { appliedVersions: [], skippedVersions: [], finalVersion: 0 };
    }
    const bookkeepingStart = this.now();
    this.ensureBookkeepingTable();
    const sorted = [...migrations].sort((a, b) => a.version - b.version);
    const bundledMaxVersion = sorted[sorted.length - 1].version;
    const applied = this.readAppliedVersions();
    const dbMaxVersion = applied.size === 0 ? 0 : Math.max(...applied);

    if (dbMaxVersion > bundledMaxVersion) {
      throw new Error(
        `SqliteMigrationRunner: database reports schema_migrations version ${dbMaxVersion}, ` +
          `but this build only bundles up to ${bundledMaxVersion}. Refusing to downgrade. ` +
          `Upgrade the application, or restore a backup made before the upgrade. ` +
          `Do not delete the database: it holds the user data.`,
      );
    }

    const pending = sorted.filter((m) => !applied.has(m.version));
    this.logger.info('[persistence-sqlite] migration bookkeeping', {
      durationMs: roundMs(this.now() - bookkeepingStart),
      pendingVersions: pending.map((m) => m.version),
    });
    const canRotate =
      pending.length === 0 ||
      (this.backupService &&
        (await this.backupBeforeMigration(this.backupService, pending.length)));

    const appliedNow: number[] = [];
    const skippedNow: number[] = [];
    // Versions a peer connection recorded after this connection's ledger read.
    const peerAppliedNow: number[] = [];
    const vecPendingSet = vecLoaded
      ? new Set(this.readPendingVecVersions())
      : new Set<number>();

    let archiveVerified = false;
    const ensureArchiveOnce = (): void => {
      if (archiveVerified) return;
      this.ensureArchive(sorted, appliedNow, vecLoaded);
      archiveVerified = true;
    };

    for (const migration of sorted) {
      if (applied.has(migration.version)) {
        skippedNow.push(migration.version);
        continue;
      }
      if (vecPendingSet.has(migration.version)) {
        skippedNow.push(migration.version);
        continue;
      }
      if (migration.version === FIRST_DESTRUCTIVE_SKILL_PIPELINE_VERSION) {
        ensureArchiveOnce();
      }
      const isPureVec =
        migration.requiresVec === true && migration.sql === undefined;
      if (isPureVec && !vecLoaded) {
        this.deferVecMigration(migration.version);
        this.logger.warn(
          `[persistence-sqlite] deferring vec-only migration ${migration.version} (${migration.name}) — sqlite-vec not loaded; will run when vec becomes available`,
        );
        skippedNow.push(migration.version);
        continue;
      }
      const migrationStart = this.now();
      if (!this.applyOne(migration, vecLoaded)) {
        skippedNow.push(migration.version);
        peerAppliedNow.push(migration.version);
        this.logger.info(
          '[persistence-sqlite] migration applied by a peer connection',
          {
            version: migration.version,
          },
        );
        continue;
      }
      appliedNow.push(migration.version);
      this.logger.info('[persistence-sqlite] migration applied', {
        version: migration.version,
        durationMs: roundMs(this.now() - migrationStart),
      });
    }

    if (vecLoaded) {
      if (
        this.readPendingVecVersions().some(
          (version) => version === FIRST_DESTRUCTIVE_SKILL_PIPELINE_VERSION,
        )
      ) {
        ensureArchiveOnce();
      }
      this.runVecCatchUp(sorted, appliedNow);
    }

    // A peer-applied version is present in the ledger after the run, so it
    // counts toward the final version just like one this connection applied.
    const finalVersion = Math.max(
      dbMaxVersion,
      ...appliedNow,
      ...peerAppliedNow,
      0,
    );
    this._lastAppliedVersion = finalVersion;
    // Also clean up on current-schema boots. Preserve every recovery point
    // if the backup failed or the migration threw.
    if (canRotate && this.backupService) {
      this.logger.info('[persistence-sqlite] pre-migration rotation started');
      const rotateStart = this.now();
      await this.backupService.rotate(
        'pre-migration',
        KEEP_BY_KIND['pre-migration'],
      );
      this.logger.info('[persistence-sqlite] pre-migration rotation finished', {
        durationMs: roundMs(this.now() - rotateStart),
      });
    }
    if (appliedNow.length > 0) {
      this.logger.info('[persistence-sqlite] migrations applied', {
        appliedVersions: appliedNow,
        skippedVersions: skippedNow,
        finalVersion,
      });
    } else {
      this.logger.debug('[persistence-sqlite] migrations up to date', {
        finalVersion,
      });
    }

    return {
      appliedVersions: appliedNow,
      skippedVersions: skippedNow,
      finalVersion,
    };
  }

  /**
   * Take the pre-migration backup. Logs start/settle lines so a
   * blocked main loop is visible: `mainWaitExcessMs` is the wall time main
   * waited beyond the worker-reported duration.
   */
  private async backupBeforeMigration(
    backupService: IBackupService,
    pendingCount: number,
  ): Promise<boolean> {
    this.logger.info('[persistence-sqlite] pre-migration backup requested', {
      pendingCount,
    });
    const start = this.now();
    let backupDest: string | null = null;
    try {
      backupDest = await backupService.backup('pre-migration');
    } catch (err: unknown) {
      this.logger.warn(
        '[persistence-sqlite] pre-migration backup failed (non-fatal)',
        { error: err instanceof Error ? err.message : String(err) },
      );
    }
    const mainWaitMs = roundMs(this.now() - start);
    const workerDurationMs =
      backupDest === null ? null : (backupService.lastWorkerDurationMs ?? null);
    this.logger.info('[persistence-sqlite] pre-migration backup settled', {
      succeeded: backupDest !== null,
      mainWaitMs,
      workerDurationMs,
      mainWaitExcessMs:
        workerDurationMs === null
          ? null
          : roundMs(mainWaitMs - workerDurationMs),
    });
    return backupDest !== null;
  }

  /** Returns the set of versions already recorded in `schema_migrations`. */
  readAppliedVersions(): Set<number> {
    this.ensureBookkeepingTable();
    const rows = this.db
      .prepare('SELECT version FROM schema_migrations')
      .all() as Array<{ version: number }>;
    return new Set(rows.map((r) => Number(r.version)));
  }

  /**
   * Apply a single migration. Branches on whether the migration declares `run`
   * or `sql`:
   *
   * - `sql` path (standard): executes inside a single `BEGIN IMMEDIATE`
   *   transaction that also records bookkeeping and bumps `user_version`.
   * - `run` path (VACUUM-safe): calls `migration.run(db)` OUTSIDE any
   *   transaction, then records bookkeeping in a separate post-run transaction.
   *   If `run()` throws, the bookkeeping transaction is NOT attempted.
   *
   * A migration's `vecSql` (vec0 tables) is applied in the same transaction
   * when `vecLoaded`; otherwise the base `sql` is recorded applied and the
   * version is queued in `schema_migrations_vec_pending` for later catch-up.
   *
   * A migration providing more than one of `sql`+`run`, `run`+`vecSql`, or
   * `requiresVec`+`sql` is a configuration error — this method throws
   * immediately so the misconfiguration surfaces at apply-time.
   *
   * `PRAGMA user_version = N` is written inside the bookkeeping transaction
   * so it rolls back atomically with the INSERT if something goes wrong.
   *
   * Returns `false` when the `sql` path finds, under the write lock, that a
   * peer connection already applied the version (TASK_2026_2312_c3ef review).
   */
  private applyOne(migration: Migration, vecLoaded: boolean): boolean {
    const hasSql = migration.sql !== undefined;
    const hasRun = migration.run !== undefined;
    const hasVecSql = migration.vecSql !== undefined;

    if (hasSql && hasRun) {
      throw new Error(
        `SqliteMigrationRunner: migration ${migration.version} (${migration.name}) ` +
          'defines both sql and run — a migration must provide exactly one.',
      );
    }
    if (hasRun && hasVecSql) {
      throw new Error(
        `SqliteMigrationRunner: migration ${migration.version} (${migration.name}) ` +
          'defines both run and vecSql — a migration must provide exactly one.',
      );
    }
    if (migration.requiresVec === true && hasSql) {
      throw new Error(
        `SqliteMigrationRunner: migration ${migration.version} (${migration.name}) ` +
          'sets requiresVec but also defines sql — requiresVec means the entire body is vec0 (use vecSql, no base sql).',
      );
    }

    if (hasRun && migration.run !== undefined) {
      const runFn = migration.run;
      try {
        runFn(this.db);
      } catch (err: unknown) {
        throw new Error(
          `SqliteMigrationRunner: migration ${migration.version} (${migration.name}) run() failed: ` +
            stringifyError(err),
        );
      }
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db
          .prepare(
            'INSERT OR REPLACE INTO schema_migrations(version, applied_at) VALUES (?, ?)',
          )
          .run(migration.version, Date.now());
        this.writeUserVersion(migration.version);
        this.db.exec('COMMIT');
      } catch (err: unknown) {
        this.db.exec('ROLLBACK');
        throw new Error(
          `SqliteMigrationRunner: migration ${migration.version} (${migration.name}) bookkeeping failed: ` +
            stringifyError(err),
        );
      }
      return true;
    }
    const sql = migration.sql ?? '';
    const applyVecNow = hasVecSql && vecLoaded;
    const deferVec = hasVecSql && !vecLoaded;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Electron and the CLI can open one database file at the same time. Both
      // read the ledger before either takes the write lock, so a peer may have
      // applied this migration meanwhile. Under the lock the ledger is current:
      // replaying a non-idempotent statement (ADD COLUMN) would fail the open.
      const appliedByPeer = this.db
        .prepare('SELECT 1 FROM schema_migrations WHERE version = ?')
        .get(migration.version);
      if (appliedByPeer !== undefined) {
        this.db.exec('COMMIT');
        return false;
      }
      if (sql.length > 0) this.db.exec(sql);
      if (applyVecNow && migration.vecSql !== undefined) {
        this.db.exec(migration.vecSql);
      }
      this.db
        .prepare(
          'INSERT OR REPLACE INTO schema_migrations(version, applied_at) VALUES (?, ?)',
        )
        .run(migration.version, Date.now());
      if (deferVec) {
        this.db
          .prepare(
            'INSERT OR IGNORE INTO schema_migrations_vec_pending(version) VALUES (?)',
          )
          .run(migration.version);
      }
      this.writeUserVersion(migration.version);
      this.db.exec('COMMIT');
    } catch (err: unknown) {
      this.db.exec('ROLLBACK');
      throw new Error(
        `SqliteMigrationRunner: migration ${migration.version} (${migration.name}) failed: ` +
          stringifyError(err),
      );
    }
    if (deferVec) {
      this.logger.warn(
        `[persistence-sqlite] migration ${migration.version} (${migration.name}) applied base schema only — sqlite-vec not loaded; vec index deferred`,
      );
    }
    return true;
  }

  /**
   * Ensure the `schema_migrations` table exists. The 0001 migration creates
   * it `IF NOT EXISTS` so this is safe to call before applying it.
   */
  private ensureBookkeepingTable(): void {
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations_vec_pending (version INTEGER PRIMARY KEY)',
    );
  }

  /** Record a version whose `vecSql` (or pure-vec body) still needs vec to run. */
  private deferVecMigration(version: number): void {
    this.ensureBookkeepingTable();
    this.db
      .prepare(
        'INSERT OR IGNORE INTO schema_migrations_vec_pending(version) VALUES (?)',
      )
      .run(version);
  }

  /** Versions awaiting their deferred vec statements, ascending. */
  readPendingVecVersions(): number[] {
    this.ensureBookkeepingTable();
    const rows = this.db
      .prepare('SELECT version FROM schema_migrations_vec_pending')
      .all() as Array<{ version: number }>;
    return rows.map((r) => Number(r.version)).sort((a, b) => a - b);
  }

  /**
   * Apply deferred vec statements once sqlite-vec is available. Idempotent and
   * safe to run on every boot: for each version in
   * `schema_migrations_vec_pending`, apply the migration's `vecSql` (and, for
   * a pure-vec migration that was never recorded, record it applied), then
   * clear the pending row. Versions whose migration is no longer bundled are
   * dropped from the pending table.
   */
  private ensureArchive(
    sorted: readonly Migration[],
    appliedNow: number[],
    vecLoaded: boolean,
  ): void {
    if (vecLoaded) {
      this.runVecCatchUp(sorted, appliedNow, {
        maxVersion: FIRST_DESTRUCTIVE_SKILL_PIPELINE_VERSION - 1,
        fatal: true,
      });
    } else if (
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?",
        )
        .get('skill_candidates_vec') !== undefined
    ) {
      throw new Error(
        'SqliteMigrationRunner: skill_candidates_vec exists but sqlite-vec is unavailable; archive preflight failed',
      );
    }
    const archiveStart = this.now();
    const receipt = archiveSkillPipeline(this.db, this.archiveRoot);
    this.logger.info('[persistence-sqlite] verified skill pipeline archive', {
      durationMs: roundMs(this.now() - archiveStart),
      archivePath: receipt.archivePath,
      reused: receipt.maintenance?.reused ?? false,
      pruned: receipt.maintenance?.pruned ?? 0,
    });
  }

  catchUpAfterReload(migrations: readonly Migration[]): void {
    const applied: number[] = [];
    if (
      this.readPendingVecVersions().includes(
        FIRST_DESTRUCTIVE_SKILL_PIPELINE_VERSION,
      )
    ) {
      this.ensureArchive(migrations, applied, true);
    }
    this.runVecCatchUp(migrations, applied, { fatal: true });
  }

  private runVecCatchUp(
    sorted: readonly Migration[],
    appliedNow: number[],
    options: { maxVersion?: number; fatal?: boolean } = {},
  ): void {
    const { maxVersion = Number.POSITIVE_INFINITY, fatal = false } = options;
    const pending = this.readPendingVecVersions().filter(
      (version) => version <= maxVersion,
    );
    if (pending.length === 0) return;
    const byVersion = new Map(sorted.map((m) => [m.version, m]));
    const recordedApplied = this.readAppliedVersions();
    for (const version of pending) {
      const migration = byVersion.get(version);
      if (migration === undefined || migration.vecSql === undefined) {
        this.clearVecPending(version);
        continue;
      }
      const isPureVec =
        migration.requiresVec === true && migration.sql === undefined;
      const needsApplyRecord = isPureVec && !recordedApplied.has(version);
      const vecStart = this.now();
      this.db.exec('BEGIN IMMEDIATE');
      try {
        // A peer may have completed this DDL after our initial ledger read.
        // In particular, replaying 0007 would drop its new memory index.
        if (!this.readPendingVecVersions().includes(version)) {
          this.db.exec('COMMIT');
          continue;
        }
        this.db.exec(migration.vecSql);
        if (needsApplyRecord) {
          this.db
            .prepare(
              'INSERT OR REPLACE INTO schema_migrations(version, applied_at) VALUES (?, ?)',
            )
            .run(version, Date.now());
        }
        this.db
          .prepare(
            'DELETE FROM schema_migrations_vec_pending WHERE version = ?',
          )
          .run(version);
        this.db.exec('COMMIT');
      } catch (err: unknown) {
        this.db.exec('ROLLBACK');
        if (fatal) {
          throw new Error(
            `SqliteMigrationRunner: vec catch-up ${version} failed: ${stringifyError(err)}`,
            { cause: err },
          );
        }
        this.logger.warn(
          `[persistence-sqlite] vec catch-up for migration ${version} (${migration.name}) failed; left deferred, vector search stays disabled until next boot: ` +
            stringifyError(err),
        );
        continue;
      }
      if (needsApplyRecord && !appliedNow.includes(version)) {
        appliedNow.push(version);
      }
      this.logger.info(
        `[persistence-sqlite] applied deferred vec index for migration ${version} (${migration.name})`,
        { durationMs: roundMs(this.now() - vecStart) },
      );
    }
    const finalApplied = this.readAppliedVersions();
    const maxApplied = finalApplied.size === 0 ? 0 : Math.max(...finalApplied);
    this.db.exec(`PRAGMA user_version = ${maxApplied}`);
  }

  /**
   * Sets `user_version` to the highest applied version. A lower version that
   * arrives after a higher one (a late-merged migration) must run, but it must
   * not move `user_version` back down. Call it inside the bookkeeping
   * transaction, after the version row is recorded.
   */
  private writeUserVersion(appliedVersion: number): void {
    const rows = this.db
      .prepare('SELECT version FROM schema_migrations')
      .all() as Array<{ version: number }>;
    const highest = rows.reduce(
      (max, row) => Math.max(max, Number(row.version)),
      appliedVersion,
    );
    this.db.exec(`PRAGMA user_version = ${highest}`);
  }

  private clearVecPending(version: number): void {
    this.db
      .prepare('DELETE FROM schema_migrations_vec_pending WHERE version = ?')
      .run(version);
  }
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function stringifyError(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
