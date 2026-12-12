import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SqliteDatabaseFactory } from '@ptah-extension/persistence-sqlite';
import {
  CURRENT_LEASE_HOST,
  leaseOwnerGone,
  processExists,
  type ProcessExistsProbe,
  type ProviderAccountLeaseHost,
  type ProviderAccountLeaseOwner,
} from '../../accounts/provider-account-host';
import { ProviderAccountStoreError } from '../../accounts/provider-account-route';
import type { CodexCredentialRevisionReader } from './codex-home-registry';

type Database = ReturnType<SqliteDatabaseFactory>;
type ReservationKind =
  'sign-in' | 'sign-out' | 'api-key' | 'device-auth' | 'slot-key-push';
type HoldKind = 'reservation' | 'lease';

interface HoldRow extends ProviderAccountLeaseOwner {
  readonly holdId: string;
  readonly kind: HoldKind;
  readonly createdAt: number;
}

interface CodexHomeHold {
  readonly holdId: string;
  readonly kind: HoldKind;
  readonly sameMachine: boolean;
  readonly pid: number | null;
  readonly ageMs: number;
}

const SCHEMA_VERSION = 1;
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS codex_home_state (
    route_fingerprint TEXT NOT NULL PRIMARY KEY,
    credential_revision INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS codex_home_reservations (
    route_fingerprint TEXT NOT NULL PRIMARY KEY,
    reservation_id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    host_pid INTEGER,
    host_machine TEXT,
    child_pid INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS codex_home_leases (
    lease_id TEXT NOT NULL PRIMARY KEY,
    route_fingerprint TEXT NOT NULL,
    run_id TEXT NOT NULL,
    host_pid INTEGER,
    host_machine TEXT,
    child_pid INTEGER,
    credential_revision INTEGER NOT NULL,
    acquired_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS codex_home_leases_route ON codex_home_leases(route_fingerprint);
`;

function assertChildPid(childPid: number): void {
  if (!Number.isSafeInteger(childPid) || childPid <= 0)
    throw new RangeError('Invalid child PID.');
}

export class CodexHomeCoordinator implements CodexCredentialRevisionReader {
  private database?: Database;

  constructor(
    private readonly filePath: string,
    private readonly factory: SqliteDatabaseFactory,
    private readonly host: ProviderAccountLeaseHost = CURRENT_LEASE_HOST,
    private readonly exists: ProcessExistsProbe = processExists,
  ) {}

  currentEpoch(routeFingerprint: string): number {
    return this.read((db) => this.readRevision(db, routeFingerprint));
  }

  reserve({
    routeFingerprint,
    kind,
    ownerId,
  }: {
    routeFingerprint: string;
    kind: ReservationKind;
    ownerId: string;
  }): { reservationId: string; revision: number } {
    const reserved = this.write((db) => {
      if (this.reclaim(db, routeFingerprint).length > 0) return null;

      const reservationId = randomUUID();
      db.prepare(
        `
        INSERT INTO codex_home_reservations
          (route_fingerprint, reservation_id, kind, owner_id, host_pid, host_machine, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(
        routeFingerprint,
        reservationId,
        kind,
        ownerId,
        this.host.pid,
        this.host.machine,
        Date.now(),
      );
      return {
        reservationId,
        revision: this.bumpRevision(db, routeFingerprint),
      };
    });
    if (reserved === null) throw new ProviderAccountStoreError('busy');
    return reserved;
  }

  recordReservationChild(
    routeFingerprint: string,
    reservationId: string,
    childPid: number,
  ): void {
    assertChildPid(childPid);
    const updated = this.write(
      (db) =>
        db
          .prepare(
            'UPDATE codex_home_reservations SET child_pid = ? WHERE route_fingerprint = ? AND reservation_id = ?',
          )
          .run(childPid, routeFingerprint, reservationId).changes,
    );
    if (updated === 0) throw new ProviderAccountStoreError('stale-revision');
  }

  /** False means the reservation was already released or replaced. */
  releaseReservation(routeFingerprint: string, reservationId: string): boolean {
    return this.write((db) => {
      if (!this.deleteHold(db, routeFingerprint, reservationId, 'reservation'))
        return false;
      this.bumpRevision(db, routeFingerprint);
      return true;
    });
  }

  acquireLease({
    routeFingerprint,
    expectedRevision,
    runId,
    owner,
  }: {
    routeFingerprint: string;
    expectedRevision: number;
    runId: string;
    owner: ProviderAccountLeaseHost;
  }): string {
    if (owner.pid !== this.host.pid || owner.machine !== this.host.machine) {
      throw new TypeError('Lease owner must match the coordinator host.');
    }
    const result = this.write((db) => {
      const holds = this.reclaim(db, routeFingerprint);
      if (holds.some((hold) => hold.kind === 'reservation'))
        return { code: 'busy' } as const;
      if (this.readRevision(db, routeFingerprint) !== expectedRevision) {
        return { code: 'stale-revision' } as const;
      }

      const leaseId = randomUUID();
      db.prepare(
        `
        INSERT INTO codex_home_leases
          (lease_id, route_fingerprint, run_id, host_pid, host_machine, credential_revision, acquired_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(
        leaseId,
        routeFingerprint,
        runId,
        owner.pid,
        owner.machine,
        expectedRevision,
        Date.now(),
      );
      return { leaseId };
    });
    if (result.code) throw new ProviderAccountStoreError(result.code);
    return result.leaseId;
  }

  recordLeaseChild(leaseId: string, childPid: number): void {
    assertChildPid(childPid);
    const updated = this.write(
      (db) =>
        db
          .prepare(
            'UPDATE codex_home_leases SET child_pid = ? WHERE lease_id = ?',
          )
          .run(childPid, leaseId).changes,
    );
    if (updated === 0) throw new ProviderAccountStoreError('stale-revision');
  }

  releaseLease(leaseId: string): void {
    this.write((db) =>
      db
        .prepare('DELETE FROM codex_home_leases WHERE lease_id = ?')
        .run(leaseId),
    );
  }

  isCurrent(routeFingerprint: string, revision: number): boolean {
    return this.read((db) =>
      Boolean(
        db
          .prepare(
            `
      SELECT 1
      WHERE COALESCE((SELECT credential_revision FROM codex_home_state WHERE route_fingerprint = ?), 0) = ?
        AND NOT EXISTS (SELECT 1 FROM codex_home_reservations WHERE route_fingerprint = ?)
    `,
          )
          .get(routeFingerprint, revision, routeFingerprint),
      ),
    );
  }

  listHolds(routeFingerprint: string): readonly CodexHomeHold[] {
    const now = Date.now();
    return this.read((db) =>
      this.readHolds(db, routeFingerprint).map((hold) => ({
        holdId: hold.holdId,
        kind: hold.kind,
        sameMachine: hold.machine === this.host.machine,
        pid: hold.pid,
        ageMs: Math.max(0, now - hold.createdAt),
      })),
    );
  }

  /** False means confirmation was missing, the hold was absent, or this host owns it. */
  releaseHold({
    routeFingerprint,
    holdId,
    kind,
    confirm,
  }: {
    routeFingerprint: string;
    holdId: string;
    kind: HoldKind;
    confirm?: boolean;
  }): boolean {
    if (confirm !== true) return false;
    return this.write((db) => {
      const hold = this.readHolds(db, routeFingerprint).find(
        (row) => row.holdId === holdId && row.kind === kind,
      );
      if (
        !hold ||
        (hold.machine === this.host.machine && hold.pid === this.host.pid)
      )
        return false;
      if (!this.deleteHold(db, routeFingerprint, holdId, kind)) return false;
      this.bumpRevision(db, routeFingerprint);
      return true;
    });
  }

  private readRevision(db: Database, routeFingerprint: string): number {
    const row = db
      .prepare(
        'SELECT credential_revision FROM codex_home_state WHERE route_fingerprint = ?',
      )
      .get(routeFingerprint) as { credential_revision: number } | undefined;
    return row?.credential_revision ?? 0;
  }

  private bumpRevision(db: Database, routeFingerprint: string): number {
    db.prepare(
      `
      INSERT INTO codex_home_state (route_fingerprint, credential_revision, updated_at)
      VALUES (?, 1, ?)
      ON CONFLICT(route_fingerprint) DO UPDATE SET
        credential_revision = credential_revision + 1,
        updated_at = excluded.updated_at
    `,
    ).run(routeFingerprint, Date.now());
    return this.readRevision(db, routeFingerprint);
  }

  private readHolds(db: Database, routeFingerprint: string): HoldRow[] {
    return db
      .prepare(
        `
      SELECT reservation_id AS holdId, 'reservation' AS kind, host_pid AS pid,
             host_machine AS machine, child_pid AS childPid, created_at AS createdAt
      FROM codex_home_reservations WHERE route_fingerprint = ?
      UNION ALL
      SELECT lease_id, 'lease', host_pid, host_machine, child_pid, acquired_at
      FROM codex_home_leases WHERE route_fingerprint = ?
      ORDER BY createdAt, holdId
    `,
      )
      .all(routeFingerprint, routeFingerprint) as HoldRow[];
  }

  private deleteHold(
    db: Database,
    routeFingerprint: string,
    holdId: string,
    kind: HoldKind,
  ): boolean {
    const sql =
      kind === 'reservation'
        ? 'DELETE FROM codex_home_reservations WHERE route_fingerprint = ? AND reservation_id = ?'
        : 'DELETE FROM codex_home_leases WHERE route_fingerprint = ? AND lease_id = ?';
    return db.prepare(sql).run(routeFingerprint, holdId).changes > 0;
  }

  private reclaim(db: Database, routeFingerprint: string): HoldRow[] {
    return this.readHolds(db, routeFingerprint).filter((hold) => {
      if (!leaseOwnerGone(hold, this.host, this.exists)) return true;
      this.deleteHold(db, routeFingerprint, hold.holdId, hold.kind);
      if (hold.kind === 'reservation') this.bumpRevision(db, routeFingerprint);
      return false;
    });
  }

  private read<T>(operation: (db: Database) => T): T {
    try {
      return operation(this.open());
    } catch {
      throw new ProviderAccountStoreError('unavailable-storage');
    }
  }

  private write<T>(operation: (db: Database) => T): T {
    return this.read((db) =>
      this.immediate(db, () => {
        this.readSupportedVersion(db);
        return operation(db);
      }),
    );
  }

  private immediate<T>(db: Database, operation: (db: Database) => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation(db);
      db.exec('COMMIT');
      return result;
    } finally {
      if (db.inTransaction) db.exec('ROLLBACK');
    }
  }

  private readSupportedVersion(db: Database): number {
    const version = db.pragma('user_version', { simple: true });
    if (typeof version !== 'number' || version > SCHEMA_VERSION) {
      throw new ProviderAccountStoreError('unavailable-storage');
    }
    return version;
  }

  private open(): Database {
    if (this.database) return this.database;

    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const db = this.factory(this.filePath);
    try {
      db.pragma('busy_timeout = 5000');
      const version = this.readSupportedVersion(db);
      if (db.pragma('journal_mode = WAL', { simple: true }) !== 'wal') {
        throw new ProviderAccountStoreError('unavailable-storage');
      }
      if (version < SCHEMA_VERSION) {
        this.immediate(db, () => {
          // A second opener may have migrated while this connection waited for the lock.
          if (this.readSupportedVersion(db) < SCHEMA_VERSION) {
            db.exec(SCHEMA);
            db.pragma(`user_version = ${SCHEMA_VERSION}`);
          }
        });
      }
      this.database = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }
}
