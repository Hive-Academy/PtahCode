import { recordEngineCard } from './pending-permissions';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  IdSchema,
  type Card,
  type Command,
  type Outcome,
  type Ref,
  type Scope,
} from '@ptah-extension/worker-protocol';
import { workJournalPath, workerPaths, type WorkerPaths } from './paths';
import {
  JournalStorageError,
  computeCommandFingerprint,
  deriveContainerName,
} from './work-journal';
import { WorkRegistry, type DurableChange } from './work-registry';

function id(value: string) {
  return IdSchema.parse(value);
}

function cmd(controller: string, op: string): Command {
  return { controllerId: id(controller), operationId: id(op) };
}

function scope(ws: string): Scope {
  return { workspaceId: id(ws) };
}

function makePermissionCard(ref: Ref, requestId: string): Card {
  return {
    workspaceId: ref.workspaceId,
    workId: ref.workId,
    generation: ref.generation,
    requestId: id(requestId),
    deadline: null,
    cause: 'hook',
    outcome: null,
    kind: 'permission',
    tool: 'Edit',
    argumentsJson: '{"path":"src/app.ts"}',
    always: true,
  };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const WORKER_ID = 'worker-registry-test-01';

let home: string;
let paths: WorkerPaths;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'ptah-work-registry-'));
  paths = workerPaths(home);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('WorkRegistry', () => {
  it('awaits journal sync before routing durable changes to the injected writer callback and publishes only after both syncs', async () => {
    const order: string[] = [];
    const writerEntered = createDeferred<void>();
    const writerGate = createDeferred<void>();
    const published: DurableChange[] = [];
    let delayNextWrite = false;

    const registry = await WorkRegistry.open(paths, {
      journal: {
        workerId: WORKER_ID,
        syncFile: async (handle, record) => {
          await handle.sync();
          order.push(`journal:${record.kind}`);
        },
      },
      writeDurableChange: async (change) => {
        order.push(`writer-start:${change.kind}`);
        if (delayNextWrite) {
          writerEntered.resolve();
          await writerGate.promise;
        }
        order.push(`writer-done:${change.kind}`);
      },
    });
    try {
      registry.onPublish((change) => {
        order.push(`publish:${change.kind}`);
        published.push(change);
      });

      const ws = scope('ws-1');
      const reserved = await registry.reserveWork({
        command: cmd('ctrl-1', 'op-1'),
        fingerprint: computeCommandFingerprint('session.start', ws, { n: 1 }),
        scope: ws,
        actorKey: 'actor-owner',
        displayName: 'Laptop',
      });
      if (reserved.status !== 'reserved') throw new Error('expected reserved');
      const ref = reserved.receipt.work;

      await registry.recordLaunchIntent(ref);
      await registry.recordSubmitted(ref, id('sess-1'));
      const card = makePermissionCard(ref, 'req-1');
      await registry.registerCard(card);

      const ansCmd = cmd('ctrl-1', 'op-ans-1');
      const claimed = await registry.claimAnswer({
        command: ansCmd,
        fingerprint: computeCommandFingerprint('permission.respond', card, {
          decision: 'allow',
        }),
        ref,
        requestId: card.requestId,
        answerKind: 'permission',
        actorKey: 'actor-owner',
        displayName: 'Laptop',
      });
      expect(claimed.status).toBe('claimed');

      // Delay the injected writer callback on settlement to prove publication waits for BOTH syncs.
      order.length = 0;
      published.length = 0;
      delayNextWrite = true;
      const outcome: Outcome = {
        kind: 'permission',
        value: { decision: 'allow' },
        by: { mine: false, displayName: 'Laptop' },
        operationId: ansCmd.operationId,
        source: 'client',
      };
      const settlePromise = registry.settleCard({
        ref,
        requestId: card.requestId,
        outcome,
        winningCommand: ansCmd,
        actorKey: 'actor-owner',
      });

      // Wait deterministically for journal sync to finish and writer callback to enter.
      await writerEntered.promise;
      expect(order).toEqual([
        'journal:answer-settlement',
        'writer-start:card.settled',
      ]);
      // Not published while writer callback is still pending!
      expect(published).toHaveLength(0);
      expect(registry.getPendingPublications()).toHaveLength(1);

      // Complete writer sync -> published marker synced -> observers notified.
      writerGate.resolve();
      const settled = await settlePromise;
      expect(settled.settled).toBe(true);
      expect(settled.published).toBe(true);
      expect(order).toEqual([
        'journal:answer-settlement',
        'writer-start:card.settled',
        'writer-done:card.settled',
        'journal:published',
        'publish:card.settled',
      ]);
      expect(published).toHaveLength(1);
      expect(registry.getPendingPublications()).toHaveLength(0);
    } finally {
      writerGate.resolve();
      await registry.close();
    }
  });

  it('fails closed when injected writer rejects and repairs unpublished settlement once at boot', async () => {
    const published1: DurableChange[] = [];
    let rejectSettlementWriter = false;

    const reg1 = await WorkRegistry.open(paths, {
      journal: { workerId: WORKER_ID },
      writeDurableChange: async (change) => {
        if (rejectSettlementWriter && change.kind === 'card.settled') {
          throw new Error('simulated R1 writer sync failure');
        }
      },
    });
    reg1.onPublish((change) => published1.push(change));

    const ws = scope('ws-1');
    const reserved = await reg1.reserveWork({
      command: cmd('ctrl-1', 'op-w1'),
      fingerprint: computeCommandFingerprint('session.start', ws, { w: 1 }),
      scope: ws,
    });
    if (reserved.status !== 'reserved') throw new Error('expected reserved');
    const ref = reserved.receipt.work;
    await reg1.recordLaunchIntent(ref);
    await reg1.recordSubmitted(ref, id('sess-w1'));
    const card = makePermissionCard(ref, 'req-w1');
    await reg1.registerCard(card);
    const ansCmd = cmd('ctrl-1', 'op-ans-w1');
    await reg1.claimAnswer({
      command: ansCmd,
      fingerprint: computeCommandFingerprint('permission.respond', card, {
        decision: 'deny',
      }),
      ref,
      requestId: card.requestId,
      answerKind: 'permission',
      displayName: 'Laptop',
    });

    rejectSettlementWriter = true;
    published1.length = 0;
    await expect(
      reg1.settleCard({
        ref,
        requestId: card.requestId,
        outcome: {
          kind: 'permission',
          value: { decision: 'deny', reason: 'not now' },
          by: { mine: false, displayName: 'Laptop' },
          operationId: ansCmd.operationId,
          source: 'client',
        },
        winningCommand: ansCmd,
      }),
    ).rejects.toThrow('simulated R1 writer sync failure');

    // Never published on writer rejection; stays queued in pending publications.
    expect(published1).toHaveLength(0);
    expect(reg1.getPendingPublications()).toHaveLength(1);
    await reg1.close();

    // Boot recovery publishes the durable settlement ONCE via healthy writer.
    const writtenAtBoot: DurableChange[] = [];
    const publishedAtBoot: DurableChange[] = [];
    const reg2 = await WorkRegistry.open(paths, {
      journal: { workerId: WORKER_ID },
      writeDurableChange: async (change) => {
        writtenAtBoot.push(change);
      },
    });
    reg2.onPublish((change) => publishedAtBoot.push(change));
    expect(reg2.recovery.pendingPublications).toHaveLength(1);
    const repaired = await reg2.publishPending();
    expect(repaired).toBe(1);
    expect(writtenAtBoot).toHaveLength(1);
    expect(writtenAtBoot[0].kind).toBe('card.settled');
    expect(publishedAtBoot).toHaveLength(1);
    await reg2.close();

    // Second restart publishes nothing (idempotent once-only publication).
    const reg3 = await WorkRegistry.open(paths, {
      journal: { workerId: WORKER_ID },
    });
    expect(reg3.recovery.pendingPublications).toHaveLength(0);
    expect(await reg3.publishPending()).toBe(0);
    await reg3.close();
  });

  it('holds slots for unresolved unknown work across restart, blocks only the same session, and admits unrelated work within capacity', async () => {
    const reg1 = await WorkRegistry.open(paths, {
      journal: { workerId: WORKER_ID },
      capacity: { cliLimit: 2 },
    });
    const ws1 = scope('ws-1');
    const sess1 = id('sess-blocked');
    const reserved = await reg1.reserveWork({
      command: cmd('ctrl-1', 'op-u1'),
      fingerprint: computeCommandFingerprint('session.continue', ws1, {
        sess1,
      }),
      scope: ws1,
      sessionId: sess1,
    });
    if (reserved.status !== 'reserved') throw new Error('expected reserved');
    const ref1 = reserved.receipt.work;
    await reg1.recordLaunchIntent(ref1);
    await reg1.recordOwnership(ref1, 'systemd');
    await reg1.recordProcesses(ref1, [{ pid: 9001, startedAt: 12345 }]);
    await reg1.recordSubmitted(ref1, sess1);

    // Register two cards: one settled, one left open before crash.
    const openCard = makePermissionCard(ref1, 'req-open');
    const settledCard = makePermissionCard(ref1, 'req-settled');
    await reg1.registerCard(openCard);
    await reg1.registerCard(settledCard);
    await reg1.settleCard({
      ref: ref1,
      requestId: settledCard.requestId,
      outcome: {
        kind: 'permission',
        value: { decision: 'allow' },
        by: { mine: false, displayName: 'Desk' },
        operationId: null,
        source: 'rule',
      },
    });
    await reg1.close();

    // Restart: ref1 is unknown, holds 1 slot, and exposes OwnerRecord for EnginePort.recover.
    const reg2 = await WorkRegistry.open(paths, {
      journal: { workerId: WORKER_ID },
      capacity: { cliLimit: 2 },
    });
    expect(reg2.capacity.snapshot()).toMatchObject({ limit: 2, used: 1 });
    expect(reg2.listUnresolvedOwners()).toEqual([
      {
        ref: ref1,
        containerName: deriveContainerName(ref1),
        form: 'systemd',
        records: [{ pid: 9001, startedAt: 12345 }],
      },
    ]);

    // Same session is blocked while unresolved.
    const sameSession = await reg2.reserveWork({
      command: cmd('ctrl-1', 'op-same-sess'),
      fingerprint: computeCommandFingerprint('session.continue', ws1, {
        again: true,
      }),
      scope: ws1,
      sessionId: sess1,
    });
    expect(sameSession.status).toBe('refused');
    if (sameSession.status === 'refused') {
      expect(sameSession.receipt.error.code).toBe('TURN_IN_FLIGHT');
    }

    // Unrelated session is admitted within spare capacity (used becomes 2).
    const unrelated = await reg2.reserveWork({
      command: cmd('ctrl-2', 'op-other-sess'),
      fingerprint: computeCommandFingerprint('session.start', scope('ws-2'), {
        other: true,
      }),
      scope: scope('ws-2'),
    });
    expect(unrelated.status).toBe('reserved');
    expect(reg2.capacity.snapshot().used).toBe(2);

    // Proving ref1 ended cancels ONLY the still-open card, preserves the settled decision,
    // marks ref1 interrupted, and frees ref1's slot once.
    const resolvedWork = await reg2.resolveRecoveredOwner(ref1, 'ended');
    expect(resolvedWork.state).toBe('interrupted');
    expect(reg2.capacity.snapshot().used).toBe(1);
    const openAfter = resolvedWork.cards.find(
      (c) => c.requestId === openCard.requestId,
    );
    const settledAfter = resolvedWork.cards.find(
      (c) => c.requestId === settledCard.requestId,
    );
    expect(openAfter?.outcome?.kind).toBe('cancelled');
    expect(settledAfter?.outcome?.kind).toBe('permission');
    expect(reg2.listUnresolvedOwners()).toHaveLength(0);
    await reg2.close();
  });

  it('atomically journals forced interruption and releases the slot exactly once across duplicates, restarts, and sync failures', async () => {
    const reg1 = await WorkRegistry.open(paths, {
      journal: { workerId: WORKER_ID },
      capacity: { cliLimit: 2 },
    });
    const ws = scope('ws-force');
    const reserved = await reg1.reserveWork({
      command: cmd('ctrl-1', 'op-f-start'),
      fingerprint: computeCommandFingerprint('session.start', ws, { f: 1 }),
      scope: ws,
    });
    if (reserved.status !== 'reserved') throw new Error('expected reserved');
    const ref = reserved.receipt.work;
    await reg1.recordLaunchIntent(ref);
    await reg1.close();

    // Reopen with failing sync on force-interrupt -> fails closed, slot stays held.
    let failForce = true;
    const regFail = await WorkRegistry.open(paths, {
      journal: {
        workerId: WORKER_ID,
        syncFile: async (handle, record) => {
          if (failForce && record.kind === 'force-interrupt') {
            throw new Error('simulated EIO on force-interrupt');
          }
          await handle.sync();
        },
      },
      capacity: { cliLimit: 2 },
    });
    expect(regFail.capacity.snapshot().used).toBe(1);

    const forceCmd = cmd('admin', 'op-force-1');
    const forceFp = computeCommandFingerprint('admin.work.stop', ref, {
      force: true,
    });
    await expect(
      regFail.forceInterrupt(forceCmd, ref, forceFp),
    ).rejects.toThrow(JournalStorageError);
    expect(regFail.capacity.snapshot().used).toBe(1);
    expect(regFail.getWork(ref)?.state).toBe('unknown');

    // Stale generation is refused without releasing any slot.
    const staleRef: Ref = { ...ref, generation: ref.generation + 99 };
    const stale = await regFail.forceInterrupt(
      cmd('admin', 'op-force-stale'),
      staleRef,
      computeCommandFingerprint('admin.work.stop', staleRef, { force: true }),
    );
    expect(stale.status).toBe('refused');
    if (stale.status === 'refused') {
      expect(stale.receipt.error.code).toBe('STALE');
    }
    expect(regFail.capacity.snapshot().used).toBe(1);

    // Allow sync: forceInterrupt atomically marks interrupted and releases slot ONCE.
    failForce = false;
    const forced = await regFail.forceInterrupt(forceCmd, ref, forceFp);
    expect(forced.status).toBe('interrupted');
    expect(forced.releasedSlot).toBe(true);
    expect(forced.capacity.used).toBe(0);
    if (forced.status === 'interrupted') {
      expect(forced.work.state).toBe('interrupted');
      expect(forced.receipt.state).toBe('applied');
    }

    // Reserve another work (used = 1), then replay duplicate force command -> must NOT release another slot!
    const other = await regFail.reserveWork({
      command: cmd('ctrl-2', 'op-other'),
      fingerprint: computeCommandFingerprint('session.start', ws, { f: 2 }),
      scope: ws,
    });
    expect(other.status).toBe('reserved');
    expect(regFail.capacity.snapshot().used).toBe(1);

    const dupForce = await regFail.forceInterrupt(forceCmd, ref, forceFp);
    expect(dupForce.status).toBe('existing');
    expect(dupForce.releasedSlot).toBe(false);
    expect(dupForce.receipt).toEqual(forced.receipt);
    expect(regFail.capacity.snapshot().used).toBe(1);

    // A second distinct force command on the already-interrupted ref also releases 0 slots.
    const secondForce = await regFail.forceInterrupt(
      cmd('admin', 'op-force-2'),
      ref,
      computeCommandFingerprint('admin.work.stop', ref, { force: true, n: 2 }),
    );
    expect(secondForce.status).toBe('existing');
    expect(secondForce.releasedSlot).toBe(false);
    expect(regFail.capacity.snapshot().used).toBe(1);
    await regFail.close();

    // Restart and repeat forceCmd once more -> returns same durable receipt, 0 slots released.
    const regAfterRestart = await WorkRegistry.open(paths, {
      journal: { workerId: WORKER_ID },
      capacity: { cliLimit: 2 },
    });
    const afterRestart = await regAfterRestart.forceInterrupt(
      forceCmd,
      ref,
      forceFp,
    );
    expect(afterRestart.status).toBe('existing');
    expect(afterRestart.receipt).toEqual(forced.receipt);
    expect(afterRestart.releasedSlot).toBe(false);
    expect(regAfterRestart.capacity.snapshot().used).toBe(0);
    await regAfterRestart.close();
  });

  it('tracks sleeping wake cycles above limit 1, capacity command idempotency, and recipient privacy projection', async () => {
    const promptSecret = 'PRIVATE_PROMPT_SENTINEL_XYZ';
    const reg = await WorkRegistry.open(paths, {
      journal: { workerId: WORKER_ID },
      capacity: { cliLimit: 1 },
    });
    const ws = scope('ws-1');
    const aRes = await reg.reserveWork({
      command: cmd('ctrl-owner', 'op-a'),
      fingerprint: computeCommandFingerprint('session.start', ws, {
        prompt: promptSecret,
      }),
      scope: ws,
      actorKey: 'actor-A',
      displayName: 'Alice Mac',
    });
    if (aRes.status !== 'reserved') throw new Error('expected reserved');
    const refA = aRes.receipt.work;
    await reg.recordLaunchIntent(refA);
    await reg.recordSubmitted(refA, id('sess-a'));

    // Turn A finishes into sleeping state: releases cycle 0 while keeping ownership.
    const sleeping = await reg.recordTurnEnded(
      refA,
      0,
      1,
      'sleeping',
      'Waiting on background task',
    );
    expect(sleeping.released).toBe(true);
    expect(sleeping.capacity.used).toBe(0);

    // Work B occupies limit 1.
    const bRes = await reg.reserveWork({
      command: cmd('ctrl-other', 'op-b'),
      fingerprint: computeCommandFingerprint('session.start', ws, { b: 1 }),
      scope: ws,
      actorKey: 'actor-B',
      displayName: 'Bob PC',
    });
    expect(bRes.status).toBe('reserved');
    expect(reg.capacity.snapshot().used).toBe(1);

    // Work A wakes on cycle 1 ABOVE limit 1 -> used becomes 2.
    const wake1 = await reg.recordWake({ ...refA, cycle: 1 });
    expect(wake1.ok).toBe(true);
    if (wake1.ok) {
      expect(wake1.counted).toBe(true);
      expect(wake1.capacity.used).toBe(2);
    }
    // Duplicate wake for cycle 1 is not double-counted.
    const wakeDup = await reg.recordWake({ ...refA, cycle: 1 });
    expect(wakeDup.ok).toBe(true);
    if (wakeDup.ok) {
      expect(wakeDup.counted).toBe(false);
      expect(wakeDup.capacity.used).toBe(2);
    }

    // Recipient projection: owner sees mine=true & real opId; peer sees mine=false & redacted alias.
    const ownerView = reg.projectWork(refA, 'actor-A');
    const peerView = reg.projectWork(refA, 'actor-B');
    expect(ownerView?.initiator).toEqual({
      mine: true,
      displayName: 'Alice Mac',
    });
    expect(ownerView?.operationId).toBe(id('op-a'));
    expect(peerView?.initiator).toEqual({
      mine: false,
      displayName: 'Alice Mac',
    });
    expect(peerView?.operationId).not.toBe(id('op-a'));
    expect(JSON.stringify(peerView)).not.toContain('ctrl-owner');

    // Capacity command idempotency and fence-before-fingerprint.
    const capCmd = cmd('ctrl-owner', 'op-cap-1');
    const capFp = computeCommandFingerprint('capacity.set', null, { limit: 6 });
    const capReceipt = await reg.updateCapacityLimit(capCmd, 6, capFp);
    expect(capReceipt).toEqual({
      operationId: capCmd.operationId,
      state: 'applied',
      result: { limit: 6, used: 2, revision: expect.any(Number) },
    });
    expect(await reg.updateCapacityLimit(capCmd, 6, capFp)).toEqual(capReceipt);
    const capConflict = await reg.updateCapacityLimit(
      capCmd,
      8,
      computeCommandFingerprint('capacity.set', null, { limit: 8 }),
    );
    expect(capConflict.state).toBe('refused');
    if (capConflict.state === 'refused') {
      expect(capConflict.error.code).toBe('ID_CONFLICT');
    }

    // Raw prompt sentinel never appears on disk.
    const disk = await readFile(workJournalPath(paths), 'utf8');
    expect(disk).not.toContain(promptSecret);

    // Rollback capacity slot if journal sync fails during reserveWork.
    await reg.close();
    const regFail = await WorkRegistry.open(paths, {
      journal: {
        workerId: WORKER_ID,
        syncFile: async (handle, record) => {
          if (record.kind === 'reservation') {
            throw new Error('sync fail on reserve');
          }
          await handle.sync();
        },
      },
    });
    const usedBefore = regFail.capacity.snapshot().used;
    await expect(
      regFail.reserveWork({
        command: cmd('ctrl-z', 'op-z'),
        fingerprint: computeCommandFingerprint('session.start', ws, { z: 1 }),
        scope: ws,
      }),
    ).rejects.toThrow(JournalStorageError);
    expect(regFail.capacity.snapshot().used).toBe(usedBefore);
    await regFail.close();
  });
});

it('refuses a claimed answer when a rule wins before client delivery, including on replay', async () => {
  const options = {
    journal: { workerId: WORKER_ID },
    writeDurableChange: async () => undefined,
  };
  const registry = await WorkRegistry.open(paths, options);
  const ws = scope('ws');
  const reserved = await registry.reserveWork({
    command: cmd('ctrl', 'start'),
    scope: ws,
    fingerprint: computeCommandFingerprint('session.start', ws, {}),
  });
  if (reserved.status !== 'reserved') throw new Error('expected reservation');
  const ref = reserved.receipt.work;
  await registry.recordLaunchIntent(ref);
  await registry.recordSubmitted(ref, id('s'));
  const card = makePermissionCard(ref, 'req');
  await registry.registerCard(card);
  const command = cmd('ctrl', 'answer');
  await registry.claimAnswer({
    command,
    fingerprint: computeCommandFingerprint('permission.respond', card, {
      decision: 'allow',
    }),
    ref,
    requestId: card.requestId,
    answerKind: 'permission',
    displayName: 'Laptop',
  });
  await recordEngineCard(registry, ref, {
    ...card,
    outcome: {
      kind: 'permission',
      value: { decision: 'deny' },
      by: { mine: false, displayName: 'Rule' },
      operationId: null,
      source: 'rule',
    },
  });
  const live = registry.journal.getReceipt(command);
  await registry.close();
  const next = await WorkRegistry.open(paths, options);
  const replay = next.journal.getReceipt(command);
  await next.close();
  const refused = { state: 'refused', error: { code: 'ALREADY_ANSWERED' } };
  expect([live, replay]).toMatchObject([refused, refused]);
});
