import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  IdSchema,
  type Capacity,
  type Ref,
} from '@ptah-extension/worker-protocol';
import {
  turnCapacityPath,
  workJournalPath,
  workerPaths,
  type WorkerPaths,
} from './paths';
import {
  CapacityStorageError,
  DEFAULT_TURN_CAPACITY,
  InvalidCapacityLimitError,
  MAX_TURN_CAPACITY,
  MIN_TURN_CAPACITY,
  TurnCapacity,
  parseCapacityLimit,
} from './turn-capacity';

function id(value: string) {
  return IdSchema.parse(value);
}

function makeRef(workspace: string, work: string, generation = 1): Ref {
  return {
    workspaceId: id(workspace),
    workId: id(work),
    generation,
  };
}

let home: string;
let paths: WorkerPaths;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'ptah-turn-capacity-'));
  paths = workerPaths(home);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('TurnCapacity', () => {
  it('defaults to 4, accepts CLI limit when unsaved, and saved atomic override wins at restart', async () => {
    const defaultCap = await TurnCapacity.open(paths);
    expect(defaultCap.snapshot()).toEqual({
      limit: DEFAULT_TURN_CAPACITY,
      used: 0,
      revision: 0,
    });
    expect(defaultCap.hasSavedOverride).toBe(false);

    const cliCap = await TurnCapacity.open(paths, { cliLimit: 7 });
    expect(cliCap.snapshot()).toEqual({ limit: 7, used: 0, revision: 0 });
    expect(cliCap.hasSavedOverride).toBe(false);

    const saved = await cliCap.setLimit(12);
    expect(saved).toEqual({ limit: 12, used: 0, revision: 1 });
    expect(cliCap.hasSavedOverride).toBe(true);

    // Check 0600 permissions, no temp files, and no prompt metadata.
    const capFile = turnCapacityPath(paths);
    expect((await stat(capFile)).mode & 0o777).toBe(0o600);
    expect(await readdir(paths.directory)).toEqual(['capacity.json']);
    const raw = await readFile(capFile, 'utf8');
    expect(JSON.parse(raw)).toMatchObject({ v: 1, limit: 12, revision: 1 });

    // Conflicting CLI limit on restart is overridden by the saved atomic file.
    const restarted = await TurnCapacity.open(paths, { cliLimit: 2 });
    expect(restarted.snapshot()).toEqual({ limit: 12, used: 0, revision: 1 });
    expect(restarted.hasSavedOverride).toBe(true);
  });

  it.each([false, true])(
    'advances the limit revision past a reservation during file sync (release: %s)',
    async (releaseDuringSync) => {
      let resumeSync!: () => void;
      let signalSyncStarted!: () => void;
      const syncStarted = new Promise<void>((resolve) => {
        signalSyncStarted = resolve;
      });
      const syncGate = new Promise<void>((resolve) => {
        resumeSync = resolve;
      });
      const cap = await TurnCapacity.open(paths, {
        syncFile: async (handle) => {
          signalSyncStarted();
          await syncGate;
          await handle.sync();
        },
      });
      const changes: Capacity[] = [];
      cap.onChange((capacity) => changes.push(capacity));
      const ref = makeRef('ws-1', 'work-a');
      const pendingLimit = cap.setLimit(8);
      await syncStarted;
      try {
        expect(cap.reserveStart(ref)).toMatchObject({
          ok: true,
          counted: true,
        });
        if (releaseDuringSync) {
          expect(cap.releaseCycle({ ...ref, cycle: 0 }).released).toBe(true);
        }
      } finally {
        resumeSync();
      }
      const revision = releaseDuringSync ? 3 : 2;
      await expect(pendingLimit).resolves.toEqual({
        limit: 8,
        used: releaseDuringSync ? 0 : 1,
        revision,
      });
      expect(changes.map((capacity) => capacity.revision)).toEqual(
        releaseDuringSync ? [1, 2, 3] : [1, 2],
      );
      expect(cap.snapshot()).toEqual(changes[changes.length - 1]);
    },
  );

  it.each(['reserveStart', 'countWake', 'setLimit'] as const)(
    'reports throwing listeners and completes %s without losing later notifications',
    async (operation) => {
      const errors: unknown[] = [];
      const options = {
        cliLimit: 1,
        onError: (error: unknown) => errors.push(error),
      };
      const cap = await TurnCapacity.open(paths, options);
      const failure = new Error('listener socket closed');
      cap.onChange(() => {
        throw failure;
      });
      const changes: Capacity[] = [];
      cap.onChange((capacity) => changes.push(capacity));
      const ref = makeRef('ws-1', 'work-a');

      if (operation === 'setLimit') {
        await expect(cap.setLimit(2)).resolves.toEqual({
          limit: 2,
          used: 0,
          revision: 1,
        });
        const restarted = await TurnCapacity.open(paths);
        expect(restarted.snapshot().limit).toBe(2);
      } else {
        const acquired =
          operation === 'reserveStart'
            ? cap.reserveStart(ref)
            : cap.countWake({ ...ref, cycle: 0 });
        expect(acquired).toEqual({
          ok: true,
          counted: true,
          capacity: { limit: 1, used: 1, revision: 1 },
        });
        expect(cap.releaseCycle({ ...ref, cycle: 0 }).released).toBe(true);
        expect(cap.snapshot().used).toBe(0);
        expect(cap.reserveStart(makeRef('ws-1', 'work-b')).ok).toBe(true);
      }
      expect(errors).toEqual(
        operation === 'setLimit' ? [failure] : [failure, failure, failure],
      );
      expect(changes).toHaveLength(errors.length);
      expect(changes[changes.length - 1]).toEqual(cap.snapshot());
    },
  );

  it('accepts whole integers 1–1024 only and rejects fractions, strings, zero, negative and overflow', async () => {
    expect(parseCapacityLimit(MIN_TURN_CAPACITY)).toBe(1);
    expect(parseCapacityLimit(4)).toBe(4);
    expect(parseCapacityLimit(MAX_TURN_CAPACITY)).toBe(1024);

    const invalidValues: unknown[] = [
      0,
      -1,
      -100,
      1.5,
      4.99,
      1024.1,
      1025,
      99999,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '4',
      '4px',
      '10 ',
      null,
      undefined,
      true,
      {},
    ];
    for (const candidate of invalidValues) {
      expect(() => parseCapacityLimit(candidate)).toThrow(
        InvalidCapacityLimitError,
      );
    }

    const cap = await TurnCapacity.open(paths);
    for (const candidate of invalidValues) {
      await expect(cap.setLimit(candidate)).rejects.toThrow(
        InvalidCapacityLimitError,
      );
    }
    expect(cap.snapshot().limit).toBe(4);
    await expect(cap.setLimit(1)).resolves.toMatchObject({ limit: 1 });
    await expect(cap.setLimit(1024)).resolves.toMatchObject({ limit: 1024 });
  });

  it('shares slots across grants/workspaces, counts starts once per cycle, and distinguishes FULL from CLOSING', async () => {
    const cap = await TurnCapacity.open(paths, { cliLimit: 2 });
    const changes: Capacity[] = [];
    const unsubscribe = cap.onChange((snapshot) => changes.push(snapshot));

    const refA = makeRef('ws-alpha', 'work-a', 1);
    const refB = makeRef('ws-beta', 'work-b', 2);
    const refC = makeRef('ws-gamma', 'work-c', 3);

    const first = cap.reserveStart(refA);
    expect(first).toEqual({
      ok: true,
      counted: true,
      capacity: { limit: 2, used: 1, revision: 1 },
    });

    // Repeat start on the exact same cycle is idempotent (counted once).
    const repeat = cap.reserveStart(refA, 0);
    expect(repeat).toEqual({
      ok: true,
      counted: false,
      capacity: { limit: 2, used: 1, revision: 1 },
    });

    const second = cap.reserveStart(refB);
    expect(second).toEqual({
      ok: true,
      counted: true,
      capacity: { limit: 2, used: 2, revision: 2 },
    });

    // Third start is refused with FULL and carries only aggregate capacity.
    const full = cap.reserveStart(refC);
    expect(full).toEqual({
      ok: false,
      error: {
        code: 'FULL',
        reason: 'Worker turn capacity is full',
        capacity: { limit: 2, used: 2, revision: 2 },
      },
    });
    expect(Object.keys(changes[changes.length - 1]).sort()).toEqual([
      'limit',
      'revision',
      'used',
    ]);

    // Closing is distinct from FULL even when capacity is available.
    cap.releaseCycle({ ...refB, cycle: 0 });
    cap.setClosing(true);
    const closing = cap.reserveStart(refC);
    expect(closing.ok).toBe(false);
    if (!closing.ok) {
      expect(closing.error.code).toBe('CLOSING');
    }
    unsubscribe();
  });

  it('runs background wakes above limit 1, counts each wake cycle once, and releases once', async () => {
    const cap = await TurnCapacity.open(paths, { cliLimit: 1 });
    const refA = makeRef('ws-1', 'work-a', 1);
    const refB = makeRef('ws-2', 'work-b', 2);

    expect(cap.reserveStart(refA, 0).ok).toBe(true);
    // Turn A finishes into sleeping state: cycle 0 released, ownership retained.
    expect(cap.releaseCycle({ ...refA, cycle: 0 })).toEqual({
      released: true,
      capacity: { limit: 1, used: 0, revision: 2 },
    });
    // Releasing cycle 0 again is a no-op.
    expect(cap.releaseCycle({ ...refA, cycle: 0 }).released).toBe(false);

    // Work B takes the single slot.
    expect(cap.reserveStart(refB, 0)).toMatchObject({
      ok: true,
      capacity: { limit: 1, used: 1 },
    });

    // Sleeping A wakes on cycle 1 ABOVE limit 1 -> used becomes 2.
    const wake1 = cap.countWake({ ...refA, cycle: 1 });
    expect(wake1).toEqual({
      ok: true,
      counted: true,
      capacity: { limit: 1, used: 2, revision: 4 },
    });

    // Duplicate wake for cycle 1 is not double-counted.
    const dupWake = cap.countWake({ ...refA, cycle: 1 });
    expect(dupWake).toEqual({
      ok: true,
      counted: false,
      capacity: { limit: 1, used: 2, revision: 4 },
    });

    // Releasing cycle 1 drops used to 1; duplicate release is a no-op.
    expect(cap.releaseCycle({ ...refA, cycle: 1 })).toEqual({
      released: true,
      capacity: { limit: 1, used: 1, revision: 5 },
    });
    expect(cap.releaseCycle({ ...refA, cycle: 1 })).toEqual({
      released: false,
      capacity: { limit: 1, used: 1, revision: 5 },
    });

    // Tombstoned ref rejects late wakes and never double-releases.
    const endedB = cap.releaseAllForRef(refB);
    expect(endedB).toEqual({
      releasedCount: 1,
      capacity: { limit: 1, used: 0, revision: 6 },
    });
    expect(cap.releaseAllForRef(refB).releasedCount).toBe(0);
    const lateWake = cap.countWake({ ...refB, cycle: 1 });
    expect(lateWake.ok).toBe(false);
    if (!lateWake.ok) {
      expect(lateWake.error.code).toBe('STALE');
    }
  });

  it('lowering limit below current usage stops nothing and rejects new starts until usage drops', async () => {
    const cap = await TurnCapacity.open(paths, { cliLimit: 4 });
    const refs = [
      makeRef('ws-1', 'w1', 1),
      makeRef('ws-1', 'w2', 2),
      makeRef('ws-1', 'w3', 3),
    ];
    for (const ref of refs) {
      expect(cap.reserveStart(ref).ok).toBe(true);
    }
    expect(cap.snapshot().used).toBe(3);

    const lowered = await cap.setLimit(1);
    expect(lowered).toMatchObject({ limit: 1, used: 3 });

    // New start is refused FULL while all 3 existing turns remain active.
    const refused = cap.reserveStart(makeRef('ws-1', 'w4', 4));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('FULL');

    expect(cap.activeCyclesForRef(refs[0])).toEqual([0]);
    expect(cap.activeCyclesForRef(refs[1])).toEqual([0]);
    expect(cap.activeCyclesForRef(refs[2])).toEqual([0]);

    cap.releaseCycle({ ...refs[0], cycle: 0 });
    cap.releaseCycle({ ...refs[1], cycle: 0 });
    expect(cap.snapshot().used).toBe(1);
    // Still at limit 1 -> refused.
    expect(cap.reserveStart(makeRef('ws-1', 'w4', 4)).ok).toBe(false);
    // Release last -> now below limit 1 -> admitted.
    cap.releaseCycle({ ...refs[2], cycle: 0 });
    expect(cap.reserveStart(makeRef('ws-1', 'w4', 4)).ok).toBe(true);
  });

  it('fails closed when file sync or directory sync rejects and cleans up temp files', async () => {
    const capFileFail = await TurnCapacity.open(paths, {
      cliLimit: 4,
      syncFile: async () => {
        throw new Error('simulated EIO on file sync');
      },
    });
    await expect(capFileFail.setLimit(10)).rejects.toThrow(
      CapacityStorageError,
    );
    expect(capFileFail.snapshot()).toEqual({ limit: 4, used: 0, revision: 0 });
    expect(capFileFail.hasSavedOverride).toBe(false);
    expect(await readdir(paths.directory)).toEqual([]);

    const capDirFail = await TurnCapacity.open(paths, {
      cliLimit: 4,
      syncDirectory: async () => {
        throw new Error('simulated EIO on dir sync');
      },
    });
    await expect(capDirFail.setLimit(9)).rejects.toThrow(CapacityStorageError);
    expect(capDirFail.snapshot()).toEqual({ limit: 4, used: 0, revision: 0 });
  });

  it('fails closed on corrupt capacity.json and derives fallback paths for legacy WorkerPaths literals', async () => {
    const legacyPaths: WorkerPaths = {
      directory: join(home, 'legacy'),
      workspaces: join(home, 'legacy', 'workspaces.json'),
      tokens: join(home, 'legacy', 'tokens.json'),
      adminKey: join(home, 'legacy', 'admin.key'),
      endpoint: join(home, 'legacy', 'endpoint.json'),
      events: join(home, 'legacy', 'events'),
    };
    expect(turnCapacityPath(legacyPaths)).toBe(
      join(home, 'legacy', 'capacity.json'),
    );
    expect(workJournalPath(legacyPaths)).toBe(
      join(home, 'legacy', 'work-journal.jsonl'),
    );

    const cap = await TurnCapacity.open(paths);
    await cap.setLimit(5);
    await writeFile(turnCapacityPath(paths), '{"v":1,"limit":9999}', 'utf8');
    await expect(TurnCapacity.open(paths)).rejects.toThrow(
      CapacityStorageError,
    );
  });
});
