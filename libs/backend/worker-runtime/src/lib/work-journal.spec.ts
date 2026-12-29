import {
  open,
  type FileHandle,
  appendFile,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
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
  JournalCorruptError,
  JournalStorageError,
  WorkJournal,
  computeCommandFingerprint,
  deriveContainerName,
  type JournalRecord,
} from './work-journal';

function id(value: string) {
  return IdSchema.parse(value);
}

function cmd(controller: string, op: string): Command {
  return { controllerId: id(controller), operationId: id(op) };
}

function scope(ws: string): Scope {
  return { workspaceId: id(ws) };
}

function permissionCard(ref: Ref, requestId: string): Card {
  return {
    workspaceId: ref.workspaceId,
    workId: ref.workId,
    generation: ref.generation,
    requestId: id(requestId),
    deadline: null,
    cause: 'hook',
    outcome: null,
    kind: 'permission',
    tool: 'Bash',
    argumentsJson: '{"command":"ls"}',
    always: true,
  };
}

const WORKER_ID = 'worker-machine-test-01';

let home: string;
let paths: WorkerPaths;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'ptah-work-journal-'));
  paths = workerPaths(home);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('WorkJournal', () => {
  it('enforces lookup-first fencing before fingerprint matching, including across restart', async () => {
    const journal1 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    const key = cmd('ctrl-1', 'op-late-1');
    const ws = scope('ws-1');

    const fenced = await journal1.lookupOrFence({
      ...key,
      workspaceId: ws.workspaceId,
    });
    expect(fenced).toEqual({
      operationId: key.operationId,
      state: 'refused',
      error: { code: 'NOT_FOUND', reason: 'Operation was not admitted' },
    });

    // Late admission with any fingerprint is rejected as NOT_FOUND before fingerprint check.
    const lateBeforeRestart = await journal1.claim(
      key,
      computeCommandFingerprint('session.start', ws, { prompt: 'hello' }),
      ws,
    );
    expect(lateBeforeRestart).toEqual(fenced);
    await journal1.close();

    // Restart and try late admission with a different fingerprint and scope.
    const journal2 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    const lateAfterRestart = await journal2.claim(
      key,
      computeCommandFingerprint('session.start', scope('ws-other'), {
        prompt: 'completely-different',
      }),
      scope('ws-other'),
    );
    expect(lateAfterRestart).toEqual(fenced);
    await journal2.close();
  });

  it('preserves claim-first across restart, rejects ID reuse with different input, and isolates outside-scope lookups', async () => {
    const journal1 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    const key = cmd('ctrl-1', 'op-claim-1');
    const ws = scope('ws-1');
    const fp = computeCommandFingerprint('session.start', ws, {
      prompt: 'first',
    });

    const claimed = await journal1.claim(key, fp, ws);
    expect(claimed.state).toBe('accepted');
    if (claimed.state !== 'accepted') throw new Error('expected accepted');

    // Advance through intent + submitted so the receipt is durably submitted.
    await journal1.recordIntent(claimed.work);
    await journal1.recordSubmitted(claimed.work, id('sess-1'));

    // Same-scope lookup returns the durable submitted receipt.
    const lookupBefore = await journal1.lookupOrFence({
      ...key,
      workspaceId: ws.workspaceId,
    });
    expect(lookupBefore).toEqual({
      operationId: key.operationId,
      state: 'submitted',
      work: claimed.work,
      sessionId: id('sess-1'),
    });

    // Outside-scope lookup must not disclose or overwrite the receipt.
    const outsideScope = await journal1.lookupOrFence({
      ...key,
      workspaceId: id('ws-foreign'),
    });
    expect(outsideScope.state).toBe('refused');
    if (outsideScope.state === 'refused') {
      expect(outsideScope.error.code).toBe('NOT_FOUND');
    }
    await journal1.close();

    // Restart: lookup-after-claim still returns durable submitted receipt,
    // and different fingerprint returns ID_CONFLICT.
    const journal2 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    const lookupAfter = await journal2.lookupOrFence({
      ...key,
      workspaceId: ws.workspaceId,
    });
    expect(lookupAfter).toEqual(lookupBefore);

    const conflict = await journal2.claim(
      key,
      computeCommandFingerprint('session.start', ws, { prompt: 'tampered' }),
      ws,
    );
    expect(conflict.state).toBe('refused');
    if (conflict.state === 'refused') {
      expect(conflict.error.code).toBe('ID_CONFLICT');
    }
    await journal2.close();
  });

  it('serializes competing claims and lookup races under one mutex', async () => {
    const journal = await WorkJournal.open(paths, { workerId: WORKER_ID });
    const key = cmd('ctrl-race', 'op-race-1');
    const ws = scope('ws-1');
    const fp1 = computeCommandFingerprint('session.start', ws, { a: 1 });
    const fp2 = computeCommandFingerprint('session.start', ws, { a: 2 });

    const [r1, r2, r3] = await Promise.all([
      journal.claim(key, fp1, ws),
      journal.claim(key, fp2, ws),
      journal.lookupOrFence({ ...key, workspaceId: ws.workspaceId }),
    ]);

    expect(r1.state).toBe('accepted');
    expect(r2.state).toBe('refused');
    if (r2.state === 'refused') expect(r2.error.code).toBe('ID_CONFLICT');
    expect(r3).toEqual(r1);

    // Reverse race: lookup enters first before late claim.
    const key2 = cmd('ctrl-race', 'op-race-2');
    const [l1, c2] = await Promise.all([
      journal.lookupOrFence({ ...key2, workspaceId: ws.workspaceId }),
      journal.claim(key2, fp2, ws),
    ]);
    expect(l1.state).toBe('refused');
    if (l1.state === 'refused') expect(l1.error.code).toBe('NOT_FOUND');
    expect(c2).toEqual(l1);
    await journal.close();
  });

  it('fails closed on sync failure at every record stage without mutating state or leaking unsynced bytes', async () => {
    let failKind: JournalRecord['kind'] | null = 'fence';
    const journal = await WorkJournal.open(paths, {
      workerId: WORKER_ID,
      syncFile: async (handle, record) => {
        if (record.kind === failKind) {
          throw new Error(`simulated sync failure on ${record.kind}`);
        }
        await handle.sync();
      },
    });

    const key = cmd('ctrl-1', 'op-sync-fail');
    const ws = scope('ws-1');
    const fp = computeCommandFingerprint('session.start', ws, { n: 1 });

    // 1. Fence sync fails -> key remains unseen so a subsequent claim succeeds.
    await expect(
      journal.lookupOrFence({ ...key, workspaceId: ws.workspaceId }),
    ).rejects.toThrow(JournalStorageError);
    expect(journal.getReceipt(key)).toBeUndefined();

    // 2. Reservation sync fails -> key still unseen.
    failKind = 'reservation';
    await expect(journal.claim(key, fp, ws)).rejects.toThrow(
      JournalStorageError,
    );
    expect(journal.getReceipt(key)).toBeUndefined();
    expect(journal.listWorkEntries()).toHaveLength(0);

    // Allow reservation, fail intent.
    failKind = 'intent';
    const accepted = await journal.claim(key, fp, ws);
    if (accepted.state !== 'accepted') throw new Error('expected accepted');
    await expect(journal.recordIntent(accepted.work)).rejects.toThrow(
      JournalStorageError,
    );
    expect(journal.getWorkEntry(accepted.work)?.stage).toBe('reserved');

    // Allow intent, fail ownership & processes & submitted.
    failKind = 'ownership';
    await journal.recordIntent(accepted.work);
    await expect(
      journal.recordOwnership(accepted.work, 'systemd'),
    ).rejects.toThrow(JournalStorageError);
    expect(journal.getOwnerRecord(accepted.work)?.form).toBeNull();

    failKind = 'processes';
    await journal.recordOwnership(accepted.work, 'tree');
    await expect(
      journal.recordProcesses(accepted.work, [{ pid: 4242, startedAt: 100 }]),
    ).rejects.toThrow(JournalStorageError);
    expect(journal.getOwnerRecord(accepted.work)?.records).toEqual([]);

    failKind = 'submitted';
    await expect(journal.recordSubmitted(accepted.work, null)).rejects.toThrow(
      JournalStorageError,
    );
    expect(journal.getWorkEntry(accepted.work)?.submitted).toBe(false);

    // Allow submitted + card, fail answer-claim and answer-settlement.
    failKind = 'answer-claim';
    await journal.recordSubmitted(accepted.work, id('sess-sync'));
    const card = permissionCard(accepted.work, 'req-1');
    await journal.recordCardRegistered(card);
    const ansCmd = cmd('ctrl-1', 'op-ans-1');
    const ansFp = computeCommandFingerprint('permission.respond', card, {
      decision: 'allow',
    });
    await expect(
      journal.claimAnswer({
        command: ansCmd,
        fingerprint: ansFp,
        ref: accepted.work,
        requestId: card.requestId,
        answerKind: 'permission',
        displayName: 'Laptop',
      }),
    ).rejects.toThrow(JournalStorageError);
    expect(
      journal.getWorkEntry(accepted.work)?.cards.get(card.requestId)
        ?.answerDelivery,
    ).toBe('open');

    failKind = 'answer-settlement';
    const claimedAns = await journal.claimAnswer({
      command: ansCmd,
      fingerprint: ansFp,
      ref: accepted.work,
      requestId: card.requestId,
      answerKind: 'permission',
      displayName: 'Laptop',
    });
    expect(claimedAns.status).toBe('claimed');
    const outcome: Outcome = {
      kind: 'permission',
      value: { decision: 'allow' },
      by: { mine: false, displayName: 'Laptop' },
      operationId: ansCmd.operationId,
      source: 'client',
    };
    await expect(
      journal.recordAnswerSettlement({
        ref: accepted.work,
        requestId: card.requestId,
        outcome,
        winningCommand: ansCmd,
      }),
    ).rejects.toThrow(JournalStorageError);
    expect(
      journal.getWorkEntry(accepted.work)?.cards.get(card.requestId)
        ?.answerDelivery,
    ).toBe('claimed');

    await journal.close();

    // Verify reopened journal is clean and matches last synced state (no leaked failed writes).
    const reopened = await WorkJournal.open(paths, { workerId: WORKER_ID });
    expect(reopened.recovery.truncatedTornTail).toBe(false);
    expect(reopened.getWorkEntry(accepted.work)?.recoveryStatus).toBe(
      'unknown-submitted',
    );
    expect(
      reopened.getWorkEntry(accepted.work)?.cards.get(card.requestId)
        ?.answerDelivery,
    ).toBe('unknown');
    await reopened.close();
  });

  it('recovers every crash point in order without re-execution or fabricated outcomes', async () => {
    const ws = scope('ws-crash');
    const runScenario = async (
      killAt:
        | 'after-reservation'
        | 'after-intent-before-send'
        | 'after-send-before-submitted'
        | 'after-submitted'
        | 'after-answer-claim'
        | 'after-settlement-before-publish'
        | 'after-publish',
    ) => {
      const scenarioHome = await mkdtemp(
        join(tmpdir(), `ptah-crash-${killAt}-`),
      );
      const scenarioPaths = workerPaths(scenarioHome);
      let engineSubmissions = 0;
      let resolverReleases = 0;
      const startKey = cmd('ctrl-a', `op-start-${killAt}`);
      const startFp = computeCommandFingerprint('session.start', ws, {
        killAt,
      });
      const ansKey = cmd('ctrl-a', `op-ans-${killAt}`);
      const ansFp = computeCommandFingerprint('permission.respond', ws, {
        killAt,
      });

      const j1 = await WorkJournal.open(scenarioPaths, { workerId: WORKER_ID });
      const res = await j1.reserve({
        command: startKey,
        fingerprint: startFp,
        scope: ws,
        displayName: 'Desk',
      });
      if (res.status !== 'reserved') throw new Error('expected reserved');
      const ref = res.receipt.work;
      let reqId: ReturnType<typeof id> | null = null;
      let settlementChangeId: string | null = null;

      if (killAt !== 'after-reservation') {
        const owner = await j1.recordIntent(ref);
        expect(owner.containerName).toBe(deriveContainerName(ref));
        if (killAt !== 'after-intent-before-send') {
          // Simulate engine receiving prompt.
          engineSubmissions += 1;
          if (killAt !== 'after-send-before-submitted') {
            await j1.recordSubmitted(ref, id('sess-crash'));
            if (killAt !== 'after-submitted') {
              const card = permissionCard(ref, 'req-crash');
              reqId = card.requestId;
              await j1.recordCardRegistered(card);
              const claimed = await j1.claimAnswer({
                command: ansKey,
                fingerprint: ansFp,
                ref,
                requestId: reqId,
                answerKind: 'permission',
                displayName: 'Desk',
              });
              expect(claimed.status).toBe('claimed');
              resolverReleases += 1;
              if (killAt !== 'after-answer-claim') {
                const settled = await j1.recordAnswerSettlement({
                  ref,
                  requestId: reqId,
                  outcome: {
                    kind: 'permission',
                    value: { decision: 'allow' },
                    by: { mine: false, displayName: 'Desk' },
                    operationId: ansKey.operationId,
                    source: 'client',
                  },
                  winningCommand: ansKey,
                });
                settlementChangeId = settled.changeId;
                if (killAt === 'after-publish' && settlementChangeId) {
                  await j1.recordPublished(settlementChangeId);
                }
              }
            }
          }
        }
      }
      await j1.close();

      // Reopen fresh worker journal and redeliver the exact same start key.
      const j2 = await WorkJournal.open(scenarioPaths, { workerId: WORKER_ID });
      const redeliveredStart = await j2.reserve({
        command: startKey,
        fingerprint: startFp,
        scope: ws,
      });
      expect(redeliveredStart.status).toBe('existing');
      const workEntry = j2.getWorkEntry(ref);
      const ansReceipt = j2.getReceipt(ansKey);
      const cardEntry = reqId ? workEntry?.cards.get(reqId) : undefined;
      const result = {
        engineSubmissions,
        resolverReleases,
        startReceipt: redeliveredStart.receipt,
        recoveryStatus: workEntry?.recoveryStatus,
        workState: workEntry?.work.state,
        unresolvedCount: j2.listUnresolvedOwners().length,
        ownerContainerName: j2.getOwnerRecord(ref)?.containerName,
        ansReceipt,
        cardDelivery: cardEntry?.answerDelivery,
        cardOutcomeKind: cardEntry?.card.outcome?.kind ?? null,
        pendingSettlementPublished: settlementChangeId
          ? j2
              .getPendingPublications()
              .some((item) => item.changeId === settlementChangeId)
          : false,
      };
      await j2.close();
      await rm(scenarioHome, { recursive: true, force: true });
      return result;
    };

    // 1. After reservation (before intent): not-run, 0 prompts, no orphan.
    const r1 = await runScenario('after-reservation');
    expect(r1.engineSubmissions).toBe(0);
    expect(r1.recoveryStatus).toBe('not-run');
    expect(r1.unresolvedCount).toBe(0);
    expect(r1.startReceipt.state).toBe('refused');
    if (r1.startReceipt.state === 'refused') {
      expect(r1.startReceipt.error.code).toBe('CLOSING');
    }

    // 2. After intent, before send: unknown, 0 prompts, orphan recoverable by containerName.
    const r2 = await runScenario('after-intent-before-send');
    expect(r2.engineSubmissions).toBe(0);
    expect(r2.recoveryStatus).toBe('unknown');
    expect(r2.workState).toBe('unknown');
    expect(r2.startReceipt.state).toBe('unknown');
    expect(r2.unresolvedCount).toBe(1);
    expect(r2.ownerContainerName).toMatch(/^ptah-work-.*\.scope$/);

    // 3. After send (1 prompt), before submitted record: unknown, <=1 prompt, never re-dispatched.
    const r3 = await runScenario('after-send-before-submitted');
    expect(r3.engineSubmissions).toBe(1);
    expect(r3.recoveryStatus).toBe('unknown');
    expect(r3.workState).toBe('unknown');
    expect(r3.startReceipt.state).toBe('unknown');
    expect(r3.unresolvedCount).toBe(1);

    // 4. After submitted record: work unknown, receipt submitted, <=1 prompt.
    const r4 = await runScenario('after-submitted');
    expect(r4.engineSubmissions).toBe(1);
    expect(r4.recoveryStatus).toBe('unknown-submitted');
    expect(r4.workState).toBe('unknown');
    expect(r4.startReceipt.state).toBe('submitted');
    expect(r4.unresolvedCount).toBe(1);

    // 5. After answer claim, before settlement: answer receipt unknown, delivery unknown (not fabricated!).
    const r5 = await runScenario('after-answer-claim');
    expect(r5.resolverReleases).toBe(1);
    expect(r5.ansReceipt?.state).toBe('unknown');
    expect(r5.cardDelivery).toBe('unknown');
    expect(r5.cardOutcomeKind).toBe('unknown');

    // 6. After settlement, before publication: durable decision preserved, pending publication at boot.
    const r6 = await runScenario('after-settlement-before-publish');
    expect(r6.ansReceipt?.state).toBe('applied');
    expect(r6.cardDelivery).toBe('settled');
    expect(r6.cardOutcomeKind).toBe('permission');
    expect(r6.pendingSettlementPublished).toBe(true);

    // 7. After publication: settled and NOT queued for duplicate publication.
    const r7 = await runScenario('after-publish');
    expect(r7.ansReceipt?.state).toBe('applied');
    expect(r7.pendingSettlementPublished).toBe(false);
  });

  it('truncates torn last records at every step including the launch-to-PID gap and rejects interior corruption', async () => {
    const filePath = workJournalPath(paths);
    const ws = scope('ws-torn');
    const key = cmd('ctrl-t', 'op-torn-1');
    const fp = computeCommandFingerprint('session.start', ws, { torn: true });

    // Case A: Torn reservation -> truncated cleanly, key unseen -> next claim runs once.
    const j0 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    await j0.close();
    await appendFile(
      filePath,
      '{"v":1,"kind":"reservation","controllerId":"ctrl-t","operationId":"op-torn-1"',
      'utf8',
    );
    const j1 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    expect(j1.recovery.truncatedTornTail).toBe(true);
    expect(j1.getReceipt(key)).toBeUndefined();
    const res = await j1.reserve({ command: key, fingerprint: fp, scope: ws });
    if (res.status !== 'reserved') throw new Error('expected reserved');
    const ref = res.receipt.work;
    const ownerAfterIntent = await j1.recordIntent(ref);
    await j1.recordOwnership(ref, 'tree');
    await j1.recordProcesses(ref, [{ pid: 1001, startedAt: 5000 }]);
    await j1.close();

    // Case B: Torn processes record (launch-to-PID gap) -> keeps containerName, form, and prior PIDs only.
    await appendFile(
      filePath,
      '{"v":1,"kind":"processes","ref":{"workspaceId":"ws-torn","workId":"partial',
      'utf8',
    );
    const j2 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    expect(j2.recovery.truncatedTornTail).toBe(true);
    expect(j2.getOwnerRecord(ref)).toEqual({
      ref,
      containerName: ownerAfterIntent.containerName,
      form: 'tree',
      records: [{ pid: 1001, startedAt: 5000 }],
    });
    expect(j2.getWorkEntry(ref)?.work.stopOwnership).toBe('recorded-tree');

    // Cumulative PID merge deduplicates and persists across restart without leaking into Work.
    await j2.recordProcesses(ref, [
      { pid: 1001, startedAt: 5000 },
      { pid: 1002, startedAt: 5010 },
    ]);
    const serializedWork = JSON.stringify(j2.getWorkEntry(ref)?.work);
    expect(serializedWork).not.toContain('1001');
    expect(serializedWork).not.toContain('1002');
    await j2.close();

    // Case C: Torn submitted record with trailing newline but invalid JSON -> truncated, still unknown.
    await appendFile(filePath, '{"v":1,"kind":"submitted","broken":\n', 'utf8');
    const j3 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    expect(j3.recovery.truncatedTornTail).toBe(true);
    expect(j3.getOwnerRecord(ref)?.records).toEqual([
      { pid: 1001, startedAt: 5000 },
      { pid: 1002, startedAt: 5010 },
    ]);
    expect(j3.getReceipt(key)?.state).toBe('unknown');

    // Case D: Torn answer-claim, torn answer-settlement, and torn published records.
    await j3.recordSubmitted(ref, id('sess-torn'));
    const card = permissionCard(ref, 'req-torn');
    await j3.recordCardRegistered(card);
    await j3.close();

    // Torn answer-claim leaves card open.
    await appendFile(filePath, '{"v":1,"kind":"answer-claim","ref":', 'utf8');
    const j4 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    expect(j4.recovery.truncatedTornTail).toBe(true);
    expect(
      j4.getWorkEntry(ref)?.cards.get(card.requestId)?.answerDelivery,
    ).toBe('open');
    const ansCmd = cmd('ctrl-t', 'op-torn-ans');
    const ansFp = computeCommandFingerprint('permission.respond', card, {
      decision: 'allow',
    });
    await j4.claimAnswer({
      command: ansCmd,
      fingerprint: ansFp,
      ref,
      requestId: card.requestId,
      answerKind: 'permission',
      displayName: 'Desk',
    });
    await j4.close();

    // Torn answer-settlement falls back to answer-claim (unknown, never fabricated as settled).
    await appendFile(
      filePath,
      '{"v":1,"kind":"answer-settlement","ref":{"workspaceId":"ws-torn"',
      'utf8',
    );
    const j5 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    expect(j5.recovery.truncatedTornTail).toBe(true);
    expect(
      j5.getWorkEntry(ref)?.cards.get(card.requestId)?.answerDelivery,
    ).toBe('unknown');
    expect(j5.getReceipt(ansCmd)?.state).toBe('unknown');
    const settled = await j5.recordAnswerSettlement({
      ref,
      requestId: card.requestId,
      outcome: {
        kind: 'permission',
        value: { decision: 'allow' },
        by: { mine: false, displayName: 'Desk' },
        operationId: ansCmd.operationId,
        source: 'client',
      },
      winningCommand: ansCmd,
    });
    await j5.close();

    // Torn published record keeps the durable settlement queued for boot publication.
    await appendFile(filePath, '{"v":1,"kind":"published","changeId":', 'utf8');
    const j6 = await WorkJournal.open(paths, { workerId: WORKER_ID });
    expect(j6.recovery.truncatedTornTail).toBe(true);
    expect(
      j6
        .getPendingPublications()
        .some((item) => item.changeId === settled.changeId),
    ).toBe(true);
    await j6.close();

    // Case E: Interior corrupt line fails closed with JournalCorruptError.
    const goodContents = await readFile(filePath, 'utf8');
    const lines = goodContents.trimEnd().split('\n');
    const corrupted = [
      lines[0],
      '{"v":1,"kind":"corrupt-interior"}',
      ...lines.slice(1),
    ].join('\n');
    await writeFile(filePath, `${corrupted}\n`, 'utf8');
    await expect(
      WorkJournal.open(paths, { workerId: WORKER_ID }),
    ).rejects.toThrow(JournalCorruptError);
  });

  it('keeps worker journal 0600, verifies workerId on reopen, and never persists raw prompts or secrets', async () => {
    const promptSentinel = 'SUPER_SECRET_USER_PROMPT_DO_NOT_PERSIST_994411';
    const tokenSentinel = 'ptw1.0123456789AB.verysecrettokenvalue';
    const ws = scope('ws-privacy');
    const key = cmd('ctrl-p', 'op-privacy-1');
    const fp = computeCommandFingerprint('session.start', ws, {
      prompt: promptSentinel,
    });

    const journal = await WorkJournal.open(paths, { workerId: WORKER_ID });
    await journal.reserve({
      command: key,
      fingerprint: fp,
      scope: ws,
      title: `Session with ${tokenSentinel}`,
      displayName: 'Workstation',
    });
    await journal.close();

    const filePath = workJournalPath(paths);
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
    const rawDisk = await readFile(filePath, 'utf8');
    expect(rawDisk).not.toContain(promptSentinel);
    expect(rawDisk).not.toContain('verysecrettokenvalue');

    await expect(
      WorkJournal.open(paths, { workerId: 'different-worker-id' }),
    ).rejects.toThrow(JournalCorruptError);
  });
});

const openJournal = () => WorkJournal.open(paths, { workerId: WORKER_ID });
const start = cmd('ctrl', 'start');
async function reserveTurn(journal: WorkJournal) {
  const ws = scope('ws');
  const reserved = await journal.reserve({
    command: start,
    scope: ws,
    fingerprint: computeCommandFingerprint('session.start', ws, {}),
  });
  if (reserved.status !== 'reserved') throw new Error('expected reservation');
  await journal.recordIntent(reserved.receipt.work);
  return reserved.receipt.work;
}

it.each(['accepted', 'unknown', 'restart', 'submitted'])(
  'ends work with %s submission evidence across replay',
  async (stage) => {
    let journal = await openJournal();
    const ref = await reserveTurn(journal);
    if (stage === 'unknown')
      await journal.recordApplied(start, {
        state: 'unknown',
        operationId: start.operationId,
        work: ref,
      });
    if (stage === 'submitted') await journal.recordSubmitted(ref, null);
    if (stage === 'restart') {
      await journal.close();
      journal = await openJournal();
    }
    await journal.recordWorkEnded(ref, 'failed', 'stopped');
    const live = journal.getReceipt(start);
    await journal.close();
    const reopened = await openJournal();
    const replay = reopened.getReceipt(start);
    await reopened.close();
    const expected =
      stage === 'accepted'
        ? { state: 'refused', error: { code: 'CLOSING' } }
        : { state: stage === 'submitted' ? 'ended' : 'unknown' };
    expect([live, replay]).toMatchObject([expected, expected]);
  },
);

it('restores the last confirmed question wait on replay', async () => {
  const journal = await openJournal();
  const ref = await reserveTurn(journal);
  await journal.recordSubmitted(ref, null);
  const work = journal.getWorkEntry(ref)?.work;
  if (!work) throw new Error('missing work');
  for (const questionMs of [60000, 120000]) {
    const key = cmd('ctrl', 'wait-' + questionMs);
    await journal.recordApplied(key, {
      operationId: key.operationId,
      state: 'applied',
      result: { ...work, wait: { ...work.wait, questionMs } },
    });
  }
  await journal.close();
  const next = await openJournal();
  await next.close();
  expect(next.getWorkEntry(ref)?.work.wait.questionMs).toBe(120000);
});

it('finishes a short journal write before appending another record', async () => {
  const journal = await openJournal();
  const probe = await open(workJournalPath(paths), 'r');
  const proto = Object.getPrototypeOf(probe) as FileHandle;
  await probe.close();
  const original = proto.write;
  const spy = jest.spyOn(proto, 'write').mockImplementationOnce(function (
    this: FileHandle,
    data: unknown,
    ...args: unknown[]
  ) {
    return Reflect.apply(original, this, [
      Buffer.from(String(data)).subarray(0, 7),
      0,
      7,
      args[2] ?? args[0],
    ]);
  });
  try {
    await reserveTurn(journal);
  } finally {
    spy.mockRestore();
    await journal.close();
  }
  const next = await openJournal();
  await next.close();
  expect(next.getReceipt(start)?.state).toBe('unknown');
});
