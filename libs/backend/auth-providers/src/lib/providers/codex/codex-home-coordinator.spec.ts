import 'reflect-metadata';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  defaultBetterSqlite3Factory,
  type SqliteDatabaseFactory,
} from '@ptah-extension/persistence-sqlite';
import type {
  ProcessExistsProbe,
  ProviderAccountLeaseHost,
} from '../../accounts/provider-account-host';
import { CodexHomeCoordinator } from './codex-home-coordinator';

const firstHost = { machine: 'first-machine-hash', pid: 100 };
const secondHost = { machine: 'second-machine-hash', pid: 100 };
const localPeer = { machine: firstHost.machine, pid: 101 };
const routeFingerprint = 'a'.repeat(64);
const otherFingerprint = 'b'.repeat(64);
const reservation = {
  routeFingerprint,
  kind: 'sign-in',
  ownerId: 'action-1',
} as const;

describe('CodexHomeCoordinator', () => {
  let directory: string;
  let filePath: string;
  let databases: ReturnType<SqliteDatabaseFactory>[];
  const open: SqliteDatabaseFactory = (file) => {
    const db = defaultBetterSqlite3Factory(file);
    databases.push(db);
    return db;
  };

  function coordinator(
    host: ProviderAccountLeaseHost,
    exists?: ProcessExistsProbe,
  ): CodexHomeCoordinator {
    return new CodexHomeCoordinator(filePath, open, host, exists);
  }

  function lease(owner = firstHost, expectedRevision = 0, runId = 'run-1') {
    return { routeFingerprint, expectedRevision, runId, owner };
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'codex-coordinator-'));
    filePath = join(directory, 'state', 'coordination.sqlite');
    databases = [];
  });

  afterEach(() => {
    for (const db of databases) {
      if (db.open) db.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    [firstHost, secondHost],
    [secondHost, firstHost],
  ])(
    'coordinates equal fingerprints and drops stale reads across hosts (%j then %j)',
    (writer, reader) => {
      const a = coordinator(writer);
      const b = coordinator(reader);
      const beforeMutation = b.currentEpoch(routeFingerprint);
      const hold = a.reserve(reservation);
      expect(hold.revision).toBe(beforeMutation + 1);
      expect(() =>
        b.reserve({ ...reservation, kind: 'sign-out', ownerId: 'action-2' }),
      ).toThrow(expect.objectContaining({ code: 'busy' }));
      expect(b.isCurrent(routeFingerprint, beforeMutation)).toBe(false);

      const duringMutation = b.currentEpoch(routeFingerprint);
      expect(b.isCurrent(routeFingerprint, duringMutation)).toBe(false);
      expect(a.releaseReservation(routeFingerprint, hold.reservationId)).toBe(
        true,
      );
      expect(b.isCurrent(routeFingerprint, duringMutation)).toBe(false);
      expect(b.currentEpoch(routeFingerprint)).toBe(hold.revision + 1);
      expect(b.isCurrent(routeFingerprint, hold.revision + 1)).toBe(true);
    },
  );

  it.each([
    [firstHost, secondHost],
    [secondHost, firstHost],
  ])(
    'allows simultaneous changes on different homes (%j then %j)',
    (first, second) => {
      const a = coordinator(first);
      const b = coordinator(second);
      const beforeMutation = a.currentEpoch(otherFingerprint);
      expect(a.reserve(reservation).revision).toBe(1);
      expect(b.isCurrent(otherFingerprint, beforeMutation)).toBe(true);
      expect(
        b.reserve({ ...reservation, routeFingerprint: otherFingerprint })
          .revision,
      ).toBe(1);
      expect(a.currentEpoch(routeFingerprint)).toBe(1);
    },
  );

  it('permits two leases on a home and blocks credential changes until both end', () => {
    const a = coordinator(firstHost);
    const b = coordinator(secondHost);
    const first = a.acquireLease(lease());
    const second = b.acquireLease(lease(secondHost, 0, 'run-2'));
    expect(first).not.toBe(second);
    expect(() => b.reserve(reservation)).toThrow(
      expect.objectContaining({ code: 'busy' }),
    );
    a.releaseLease(first);
    expect(() => a.reserve(reservation)).toThrow(
      expect.objectContaining({ code: 'busy' }),
    );
    b.releaseLease(second);
    expect(a.currentEpoch(routeFingerprint)).toBe(0);
    expect(a.reserve(reservation).revision).toBe(1);
  });

  it.each([localPeer, secondHost])(
    'refuses a lease owner that differs from the coordinator host (%j)',
    (owner) => {
      const factory = jest.fn(open);
      const a = new CodexHomeCoordinator(filePath, factory, firstHost);
      expect(() => a.acquireLease(lease(owner))).toThrow(
        new TypeError('Lease owner must match the coordinator host.'),
      );
      expect(factory).not.toHaveBeenCalled();
    },
  );

  it('blocks a run while a reservation exists and refuses its old revision after release', () => {
    const a = coordinator(firstHost);
    const b = coordinator(secondHost);
    const hold = a.reserve(reservation);
    expect(() => b.acquireLease(lease(secondHost))).toThrow(
      expect.objectContaining({ code: 'busy' }),
    );
    a.releaseReservation(routeFingerprint, hold.reservationId);
    expect(() => b.acquireLease(lease(secondHost))).toThrow(
      expect.objectContaining({ code: 'stale-revision' }),
    );
    expect(b.acquireLease(lease(secondHost, 2))).toEqual(expect.any(String));
  });

  it('drops a stale reservation completion even after a replacement has started', () => {
    const a = coordinator(firstHost);
    const b = coordinator(secondHost);
    const old = a.reserve(reservation);
    a.releaseReservation(routeFingerprint, old.reservationId);
    const replacement = b.reserve(reservation);
    expect(a.releaseReservation(routeFingerprint, old.reservationId)).toBe(
      false,
    );
    expect(a.currentEpoch(routeFingerprint)).toBe(replacement.revision);
    expect(a.listHolds(routeFingerprint)).toEqual([
      expect.objectContaining({ holdId: replacement.reservationId }),
    ]);
  });

  it('reclaims a local lease with a dead host and child', () => {
    const formerOwner = coordinator(localPeer);
    const nextOwner = coordinator(firstHost, () => false);
    const leaseId = formerOwner.acquireLease(lease(localPeer));
    formerOwner.recordLeaseChild(leaseId, 102);
    const hold = nextOwner.reserve(reservation);
    expect(hold.revision).toBe(1);
    expect(nextOwner.listHolds(routeFingerprint)).toEqual([
      expect.objectContaining({ holdId: hold.reservationId }),
    ]);
  });

  it('preserves a dead local host’s reservation while its recorded child is alive', () => {
    const formerOwner = coordinator(localPeer);
    const nextOwner = coordinator(firstHost, (pid) => pid === 102);
    const hold = formerOwner.reserve(reservation);
    formerOwner.recordReservationChild(
      routeFingerprint,
      hold.reservationId,
      102,
    );
    expect(() => nextOwner.reserve(reservation)).toThrow(
      expect.objectContaining({ code: 'busy' }),
    );
    expect(nextOwner.currentEpoch(routeFingerprint)).toBe(hold.revision);
    expect(nextOwner.isCurrent(routeFingerprint, hold.revision)).toBe(false);
  });

  it('reclaims a local reservation with a dead host and recorded child and invalidates its probes', () => {
    const formerOwner = coordinator(localPeer);
    const nextOwner = coordinator(firstHost, () => false);
    const abandoned = formerOwner.reserve(reservation);
    formerOwner.recordReservationChild(
      routeFingerprint,
      abandoned.reservationId,
      102,
    );
    expect(() =>
      nextOwner.acquireLease(lease(firstHost, abandoned.revision)),
    ).toThrow(expect.objectContaining({ code: 'stale-revision' }));
    expect(nextOwner.listHolds(routeFingerprint)).toEqual([]);
    expect(nextOwner.currentEpoch(routeFingerprint)).toBe(
      abandoned.revision + 1,
    );
    expect(nextOwner.isCurrent(routeFingerprint, abandoned.revision)).toBe(
      false,
    );
    expect(
      formerOwner.releaseReservation(routeFingerprint, abandoned.reservationId),
    ).toBe(false);
    expect(
      nextOwner.acquireLease(lease(firstHost, abandoned.revision + 1)),
    ).toEqual(expect.any(String));
  });

  it('records a reservation child only for the matching fingerprint and reservation ID', () => {
    const a = coordinator(firstHost);
    const hold = a.reserve(reservation);
    expect(() =>
      a.recordReservationChild(otherFingerprint, hold.reservationId, 102),
    ).toThrow(expect.objectContaining({ code: 'stale-revision' }));
    expect(() =>
      a.recordReservationChild(routeFingerprint, 'unknown-id', 102),
    ).toThrow(expect.objectContaining({ code: 'stale-revision' }));
    a.releaseReservation(routeFingerprint, hold.reservationId);
    expect(() =>
      a.recordReservationChild(routeFingerprint, hold.reservationId, 102),
    ).toThrow(expect.objectContaining({ code: 'stale-revision' }));
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'refuses invalid reservation child PID %s',
    (pid) => {
      const a = coordinator(firstHost);
      const hold = a.reserve(reservation);
      expect(() =>
        a.recordReservationChild(routeFingerprint, hold.reservationId, pid),
      ).toThrow(RangeError);
      const db = open(filePath);
      expect(
        db
          .prepare(
            'SELECT child_pid FROM codex_home_reservations WHERE reservation_id = ?',
          )
          .get(hold.reservationId),
      ).toEqual({ child_pid: null });
    },
  );

  it.each([
    ['remote machine', secondHost.machine, localPeer.pid, null],
    ['missing machine', null, localPeer.pid, null],
    ['missing pid', firstHost.machine, null, null],
    ['live host', firstHost.machine, 102, null],
    ['live child', firstHost.machine, localPeer.pid, 102],
  ])('preserves a holder with %s', (_case, machine, pid, childPid) => {
    const a = coordinator(localPeer);
    const b = coordinator(firstHost, (candidate) => candidate === 102);
    const leaseId = a.acquireLease(lease(localPeer));
    const db = open(filePath);
    db.prepare(
      'UPDATE codex_home_leases SET host_machine = ?, host_pid = ?, child_pid = ? WHERE lease_id = ?',
    ).run(machine, pid, childPid, leaseId);
    expect(() => b.reserve(reservation)).toThrow(
      expect.objectContaining({ code: 'busy' }),
    );
    expect(b.listHolds(routeFingerprint)).toEqual([
      {
        holdId: leaseId,
        kind: 'lease',
        sameMachine: machine === firstHost.machine,
        pid,
        ageMs: expect.any(Number),
      },
    ]);
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'refuses invalid child PID %s',
    (pid) => {
      const a = coordinator(firstHost);
      const leaseId = a.acquireLease(lease());
      expect(() => a.recordLeaseChild(leaseId, pid)).toThrow(RangeError);
      const db = open(filePath);
      expect(
        db
          .prepare('SELECT child_pid FROM codex_home_leases WHERE lease_id = ?')
          .get(leaseId),
      ).toEqual({ child_pid: null });
      a.releaseLease(leaseId);
      expect(() => a.recordLeaseChild(leaseId, 102)).toThrow(
        expect.objectContaining({ code: 'stale-revision' }),
      );
    },
  );

  it('requires confirmation, scopes manual release to the requested route, kind and id, and protects this host', () => {
    const a = coordinator(firstHost);
    const b = coordinator(secondHost);
    const local = a.acquireLease(lease());
    const remote = b.acquireLease(lease(secondHost));
    const request = {
      routeFingerprint,
      holdId: remote,
      kind: 'lease',
    } as const;

    expect(a.releaseHold(request)).toBe(false);
    expect(a.releaseHold({ ...request, confirm: false })).toBe(false);
    expect(
      a.releaseHold({
        ...request,
        routeFingerprint: otherFingerprint,
        confirm: true,
      }),
    ).toBe(false);
    expect(
      a.releaseHold({ ...request, kind: 'reservation', confirm: true }),
    ).toBe(false);
    expect(a.releaseHold({ ...request, holdId: local, confirm: true })).toBe(
      false,
    );
    expect(a.currentEpoch(routeFingerprint)).toBe(0);

    expect(a.releaseHold({ ...request, confirm: true })).toBe(true);
    expect(a.releaseHold({ ...request, confirm: true })).toBe(false);
    expect(b.currentEpoch(routeFingerprint)).toBe(1);
    expect(b.listHolds(routeFingerprint)).toEqual([
      expect.objectContaining({ holdId: local }),
    ]);
  });

  it('manually releases a foreign reservation and protects it from release by its own host', () => {
    const a = coordinator(firstHost);
    const b = coordinator(secondHost);
    const hold = a.reserve(reservation);
    const request = {
      routeFingerprint,
      holdId: hold.reservationId,
      kind: 'reservation',
      confirm: true,
    } as const;
    expect(a.releaseHold(request)).toBe(false);
    expect(b.releaseHold(request)).toBe(true);
    expect(a.currentEpoch(routeFingerprint)).toBe(hold.revision + 1);
    expect(a.releaseReservation(routeFingerprint, hold.reservationId)).toBe(
      false,
    );
  });

  it('reads through another connection while a writer owns the lock and leaves the database unchanged', () => {
    const a = coordinator(firstHost);
    const b = coordinator(secondHost);
    a.currentEpoch(routeFingerprint);
    b.currentEpoch(routeFingerprint);
    const db = open(filePath);
    const dataVersion = db.pragma('data_version', { simple: true });
    db.exec('BEGIN IMMEDIATE');
    try {
      expect(b.currentEpoch(routeFingerprint)).toBe(0);
      expect(b.isCurrent(routeFingerprint, 0)).toBe(true);
      expect(b.listHolds(routeFingerprint)).toEqual([]);
    } finally {
      db.exec('ROLLBACK');
    }
    expect(db.pragma('data_version', { simple: true })).toBe(dataVersion);
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM codex_home_state').get(),
    ).toEqual({ count: 0 });
  });

  it('refuses unavailable storage without opening an alternate file', () => {
    const badParent = join(directory, 'regular-file');
    writeFileSync(badParent, '');
    const factory = jest.fn(open);
    const a = new CodexHomeCoordinator(
      join(badParent, 'coordination.sqlite'),
      factory,
      firstHost,
    );
    expect(() => a.reserve(reservation)).toThrow(
      expect.objectContaining({ code: 'unavailable-storage' }),
    );
    expect(factory).not.toHaveBeenCalled();
  });

  it('refuses a future schema version without changing it', () => {
    coordinator(firstHost).currentEpoch(routeFingerprint);
    const db = open(filePath);
    db.pragma('user_version = 999');
    expect(() =>
      coordinator(secondHost).currentEpoch(routeFingerprint),
    ).toThrow(expect.objectContaining({ code: 'unavailable-storage' }));
    expect(db.pragma('user_version', { simple: true })).toBe(999);
  });

  it('rolls back a write when another connection upgrades the schema after open', () => {
    const a = coordinator(firstHost);
    expect(a.currentEpoch(routeFingerprint)).toBe(0);
    const db = open(filePath);
    db.pragma('user_version = 2');
    expect(() => a.reserve(reservation)).toThrow(
      expect.objectContaining({ code: 'unavailable-storage' }),
    );
    expect(db.pragma('user_version', { simple: true })).toBe(2);
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM codex_home_reservations').get(),
    ).toEqual({ count: 0 });
    // A second writer can take the lock, and the original connection can write again.
    db.pragma('user_version = 1');
    expect(a.reserve(reservation).revision).toBe(1);
  });

  it.each([false, true])(
    'rolls back a failed commit (schema initialized=%s)',
    (initialized) => {
      if (initialized) coordinator(firstHost).currentEpoch(routeFingerprint);
      const factory: SqliteDatabaseFactory = (file) => {
        const db = open(file);
        const exec = db.exec.bind(db);
        jest.spyOn(db, 'exec').mockImplementation((sql) => {
          if (sql === 'COMMIT') throw new Error(file);
          return exec(sql);
        });
        return db;
      };
      const a = new CodexHomeCoordinator(filePath, factory, firstHost);
      expect(() => a.reserve(reservation)).toThrow(
        expect.objectContaining({
          code: 'unavailable-storage',
          message: 'The local account operation could not be completed.',
        }),
      );
      const b = coordinator(secondHost);
      expect(b.currentEpoch(routeFingerprint)).toBe(0);
      expect(b.listHolds(routeFingerprint)).toEqual([]);
      expect(b.reserve(reservation).revision).toBe(1);
    },
  );
});
