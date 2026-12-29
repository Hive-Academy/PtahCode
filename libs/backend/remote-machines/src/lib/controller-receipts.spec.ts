import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promises as fs } from 'node:fs';
import {
  IdSchema,
  type Id,
  type Receipt,
} from '@ptah-extension/worker-protocol';
import {
  ControllerLedgerError,
  ControllerReceiptsLedger,
  type ControllerLedgerFs,
  type ControllerLocation,
  type DraftRef,
} from './controller-receipts';

const id = (value: string): Id => IdSchema.parse(value);

function makeLocation(
  overrides: Partial<ControllerLocation> = {},
): ControllerLocation {
  return {
    machineId: id('machine-1'),
    workerId: id('worker-a'),
    label: 'Build Box',
    workspaceId: id('ws_0123456789ab'),
    workspaceLabel: 'Ptah',
    ...overrides,
  };
}

function makeDraft(overrides: Partial<DraftRef> = {}): DraftRef {
  return {
    draftId: id('draft-1'),
    ownerId: id('owner-1'),
    revision: 1,
    sessionId: null,
    ...overrides,
  };
}

describe('ControllerReceiptsLedger', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ptah-controller-ledger-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('mints and persists an immutable installation UUID across reopen and refuses caller-chosen installation IDs', async () => {
    const ledgerPath = join(root, 'controller-receipts.json');
    const first = await ControllerReceiptsLedger.open({ ledgerPath });
    const installation = first.installation;
    expect(installation.length).toBeGreaterThan(0);

    const reopened = await ControllerReceiptsLedger.open({ ledgerPath });
    expect(reopened.installation).toBe(installation);

    await expect(
      reopened.record(
        makeLocation(),
        {
          operationId: id('op-forged'),
          controllerId: id('caller-chosen-install'),
        },
        makeDraft(),
      ),
    ).rejects.toMatchObject({
      code: 'INSTALLATION_MISMATCH',
    });
    expect(reopened.get(id('op-forged'))).toBeUndefined();
  });

  it('persists commands durably without prompt text and stores protected drafts separately with revision-safe clear', async () => {
    const ledgerPath = join(root, 'controller-receipts.json');
    const draftsPath = join(root, 'protected-drafts.json');
    const ledger = await ControllerReceiptsLedger.open({
      ledgerPath,
      draftsPath,
      now: () => 1_700_000_000_000,
    });

    const location = makeLocation();
    const draft = makeDraft({ revision: 2 });
    const command = ledger.createCommand('op-1');
    const secretPrompt = 'super-secret-prompt-text-never-in-receipt-index';

    await ledger.saveProtectedDraft({
      draftId: draft.draftId,
      ownerId: draft.ownerId,
      revision: draft.revision,
      location,
      text: secretPrompt,
      sessionId: null,
      operationId: command.operationId,
    });
    await ledger.record(location, command, draft, 'session.start');

    const rawLedger = await readFile(ledgerPath, 'utf8');
    expect(rawLedger).not.toContain(secretPrompt);
    expect(rawLedger).toContain('op-1');

    const rawDrafts = await readFile(draftsPath, 'utf8');
    expect(rawDrafts).toContain(secretPrompt);

    // Clearing with a stale revision keeps the newer draft intact.
    expect(await ledger.clearProtectedDraft(draft.draftId, 1)).toBe(false);
    expect((await ledger.getProtectedDraft(draft.draftId))?.text).toBe(
      secretPrompt,
    );
    expect(await ledger.clearProtectedDraft(draft.draftId, 2)).toBe(true);
    expect(await ledger.getProtectedDraft(draft.draftId)).toBeNull();

    // Receipt update persists across reopen.
    const receipt: Receipt = {
      operationId: command.operationId,
      state: 'submitted',
      work: {
        workspaceId: location.workspaceId,
        workId: id('work-1'),
        generation: 1,
      },
      sessionId: id('sess-1'),
    };
    await ledger.updateReceipt(command.operationId, receipt);

    const reloaded = await ControllerReceiptsLedger.open({
      ledgerPath,
      draftsPath,
    });
    expect(reloaded.get(command.operationId)).toMatchObject({
      operationId: 'op-1',
      controllerId: ledger.installation,
      state: 'submitted',
      sessionId: 'sess-1',
      work: {
        workspaceId: location.workspaceId,
        workId: 'work-1',
        generation: 1,
      },
    });
  });

  it('rejects duplicate operation IDs and cross-checks worker replacement via isMine', async () => {
    const ledgerPath = join(root, 'controller-receipts.json');
    const ledger = await ControllerReceiptsLedger.open({ ledgerPath });
    const location = makeLocation({ workerId: id('worker-original') });
    const command = ledger.createCommand('op-dup');

    await ledger.record(location, command, makeDraft());
    await expect(
      ledger.record(location, command, makeDraft()),
    ).rejects.toMatchObject({
      code: 'DUPLICATE_OPERATION',
    });

    // Original worker matches ownership; replaced worker does NOT.
    expect(
      ledger.isMine(
        location.machineId,
        id('worker-original'),
        command.operationId,
      ),
    ).toBe(true);
    expect(
      ledger.isMine(
        location.machineId,
        id('worker-replaced'),
        command.operationId,
      ),
    ).toBe(false);
    expect(
      ledger.listForMachine(location.machineId, id('worker-original')),
    ).toHaveLength(1);
    expect(
      ledger.listForMachine(location.machineId, id('worker-replaced')),
    ).toHaveLength(0);
  });

  it('preserves the previous committed ledger and cleans up temp files on interrupted write', async () => {
    const ledgerPath = join(root, 'controller-receipts.json');
    let failStage: 'write' | 'sync' | 'rename' | null = null;

    const faultIo: ControllerLedgerFs = {
      stat: fs.stat.bind(fs),
      readFile: fs.readFile.bind(fs),
      mkdir: fs.mkdir.bind(fs),
      unlink: fs.unlink.bind(fs),
      open: async (path, flags, mode) => {
        const handle = await fs.open(path, flags, mode);
        if (typeof path === 'string' && path.includes('.tmp')) {
          return {
            ...handle,
            writeFile: async (...args: Parameters<typeof handle.writeFile>) => {
              if (failStage === 'write') {
                throw new Error('simulated mid-write crash');
              }
              return handle.writeFile(...args);
            },
            sync: async () => {
              if (failStage === 'sync') {
                throw new Error('simulated fsync failure');
              }
              return handle.sync();
            },
            close: () => handle.close(),
          } as unknown as Awaited<ReturnType<typeof fs.open>>;
        }
        return handle;
      },
      rename: async (oldPath, newPath) => {
        if (failStage === 'rename') {
          throw new Error('simulated rename crash');
        }
        return fs.rename(oldPath, newPath);
      },
    };

    const ledger = await ControllerReceiptsLedger.open({
      ledgerPath,
      io: faultIo,
    });
    const op1 = ledger.createCommand('op-committed');
    await ledger.record(makeLocation(), op1, makeDraft());

    for (const stage of ['write', 'sync', 'rename'] as const) {
      failStage = stage;
      const opFail = ledger.createCommand(`op-fail-${stage}`);
      await expect(
        ledger.record(makeLocation(), opFail, makeDraft()),
      ).rejects.toBeInstanceOf(ControllerLedgerError);
      expect(ledger.get(opFail.operationId)).toBeUndefined();
    }

    failStage = null;
    // Temp files were cleaned up and original committed record is intact on disk.
    const files = await readdir(root);
    expect(files.filter((name) => name.endsWith('.tmp'))).toEqual([]);

    const reopened = await ControllerReceiptsLedger.open({ ledgerPath });
    expect(reopened.installation).toBe(ledger.installation);
    expect(reopened.get(op1.operationId)).toBeDefined();
    expect(reopened.get(id('op-fail-write'))).toBeUndefined();
    expect(reopened.get(id('op-fail-sync'))).toBeUndefined();
    expect(reopened.get(id('op-fail-rename'))).toBeUndefined();
  });

  it('fails closed when the ledger file on disk is corrupt', async () => {
    const ledgerPath = join(root, 'controller-receipts.json');
    await writeFile(
      ledgerPath,
      '{"version": 1, "installation": "truncated',
      'utf8',
    );
    await expect(
      ControllerReceiptsLedger.open({ ledgerPath }),
    ).rejects.toMatchObject({
      code: 'CORRUPT_LEDGER',
    });
  });

  it('rejects saving an older protected draft revision over a newer revision (M1)', async () => {
    const ledgerPath = join(root, 'controller-receipts.json');
    const draftsPath = join(root, 'protected-drafts.json');
    const ledger = await ControllerReceiptsLedger.open({
      ledgerPath,
      draftsPath,
      now: () => 1_700_000_000_000,
    });
    const location = makeLocation();
    const draftId = id('draft-rev-guard');
    const ownerId = id('owner-1');

    await ledger.saveProtectedDraft({
      draftId,
      ownerId,
      revision: 4,
      location,
      text: 'revision-4-text',
      sessionId: null,
      operationId: null,
    });

    await expect(
      ledger.saveProtectedDraft({
        draftId,
        ownerId,
        revision: 3,
        location,
        text: 'stale-revision-3-text',
        sessionId: null,
        operationId: null,
      }),
    ).rejects.toMatchObject({
      code: 'DRAFT_REVISION_MISMATCH',
    });

    expect((await ledger.getProtectedDraft(draftId))?.revision).toBe(4);
    expect((await ledger.getProtectedDraft(draftId))?.text).toBe(
      'revision-4-text',
    );

    // Same revision update (e.g. binding operationId) and higher revision still succeed.
    await ledger.saveProtectedDraft({
      draftId,
      ownerId,
      revision: 4,
      location,
      text: 'revision-4-text',
      sessionId: null,
      operationId: id('op-rev-4'),
    });
    expect((await ledger.getProtectedDraft(draftId))?.operationId).toBe(
      'op-rev-4',
    );

    await ledger.saveProtectedDraft({
      draftId,
      ownerId,
      revision: 5,
      location,
      text: 'revision-5-text',
      sessionId: null,
      operationId: null,
    });
    expect((await ledger.getProtectedDraft(draftId))?.revision).toBe(5);
  });

  it('evicts oldest terminal entries when reaching entry or byte limits while keeping non-terminal entries (S3)', async () => {
    const ledgerPath = join(root, 'controller-receipts.json');
    let clock = 1_000;
    const ledger = await ControllerReceiptsLedger.open({
      ledgerPath,
      now: () => (clock += 10),
      maxLedgerEntries: 5,
    });
    const location = makeLocation();
    const workRef = {
      workspaceId: location.workspaceId,
      workId: id('work-1'),
      generation: 1,
    };

    // op-1: ended (oldest terminal)
    await ledger.record(location, ledger.createCommand('op-1'), makeDraft());
    await ledger.updateReceipt(id('op-1'), {
      operationId: id('op-1'),
      state: 'ended',
      work: workRef,
      sessionId: null,
    });

    // op-2: pending (non-terminal)
    await ledger.record(location, ledger.createCommand('op-2'), makeDraft());

    // op-3: refused (second oldest terminal)
    await ledger.record(location, ledger.createCommand('op-3'), makeDraft());
    await ledger.updateReceipt(id('op-3'), {
      operationId: id('op-3'),
      state: 'refused',
      error: { code: 'FULL', reason: 'busy' },
    });

    // op-4: applied (third oldest terminal)
    await ledger.record(location, ledger.createCommand('op-4'), makeDraft());
    await ledger.updateReceipt(id('op-4'), {
      operationId: id('op-4'),
      state: 'applied',
      result: { limit: 2, used: 1, revision: 1 },
    });

    // op-5: accepted (non-terminal)
    await ledger.record(location, ledger.createCommand('op-5'), makeDraft());
    await ledger.updateReceipt(id('op-5'), {
      operationId: id('op-5'),
      state: 'accepted',
      work: workRef,
      sessionId: null,
    });

    // Adding op-6 exceeds maxLedgerEntries=5: evicts op-1 (ended), keeps non-terminal op-2 & op-5.
    await ledger.record(location, ledger.createCommand('op-6'), makeDraft());
    expect(ledger.get(id('op-1'))).toBeUndefined();
    expect(ledger.get(id('op-2'))?.state).toBe('pending');
    expect(ledger.get(id('op-3'))?.state).toBe('refused');
    expect(ledger.get(id('op-4'))?.state).toBe('applied');
    expect(ledger.get(id('op-5'))?.state).toBe('accepted');
    expect(ledger.get(id('op-6'))?.state).toBe('pending');

    // Adding op-7 and op-8 evicts op-3 (refused) then op-4 (applied).
    await ledger.record(location, ledger.createCommand('op-7'), makeDraft());
    expect(ledger.get(id('op-3'))).toBeUndefined();
    await ledger.record(location, ledger.createCommand('op-8'), makeDraft());
    expect(ledger.get(id('op-4'))).toBeUndefined();

    // No terminal entries remain, so recording op-9 evicts op-5 (accepted)
    // while keeping all pending entries intact.
    await ledger.record(location, ledger.createCommand('op-9'), makeDraft());
    expect(ledger.get(id('op-5'))).toBeUndefined();
    expect(ledger.get(id('op-9'))?.state).toBe('pending');
    expect(ledger.get(id('op-2'))?.state).toBe('pending');

    // Now all 5 remaining entries (op-2, op-6, op-7, op-8, op-9) are pending.
    // Recording op-10 must fail with LEDGER_TOO_LARGE and keep all 5 intact.
    await expect(
      ledger.record(location, ledger.createCommand('op-10'), makeDraft()),
    ).rejects.toMatchObject({
      code: 'LEDGER_TOO_LARGE',
    });
    expect(ledger.get(id('op-10'))).toBeUndefined();
    expect(ledger.get(id('op-2'))).toBeDefined();
    expect(ledger.get(id('op-9'))).toBeDefined();
  });

  it('evicts oldest terminal entries when reaching the default 4 MiB byte cap before entry cap (S3)', async () => {
    const ledgerPath = join(root, 'controller-receipts-bytes.json');
    const initial = await ControllerReceiptsLedger.open({ ledgerPath });
    const installation = initial.installation;
    const location = makeLocation();
    const draft = makeDraft();

    // Build a valid ledger file just under 4 MiB filled mostly with terminal entries
    // plus one active pending entry, so adding one more entry would exceed 4 MiB.
    const entries: Record<string, unknown> = {};
    entries['op-active'] = {
      operationId: 'op-active',
      controllerId: installation,
      location,
      draft,
      method: 'session.start',
      state: 'pending',
      work: null,
      sessionId: null,
      recordedAt: 1,
      updatedAt: 1,
    };

    const sampleEntry = {
      operationId: 'op-term-00000',
      controllerId: installation,
      location,
      draft,
      method: 'session.start',
      state: 'ended',
      work: null,
      sessionId: null,
      recordedAt: 10,
      updatedAt: 10,
    };
    const samplePairSize =
      Buffer.byteLength(
        JSON.stringify(
          {
            version: 1,
            installation,
            entries: {
              'op-term-00000': sampleEntry,
              'op-term-00001': sampleEntry,
            },
          },
          null,
          2,
        ),
        'utf8',
      ) -
      Buffer.byteLength(
        JSON.stringify(
          {
            version: 1,
            installation,
            entries: { 'op-term-00000': sampleEntry },
          },
          null,
          2,
        ),
        'utf8',
      );
    const targetEntries = Math.floor((4 * 1024 * 1024 - 600) / samplePairSize);
    let count = 0;
    for (let i = 0; i < targetEntries; i++) {
      const opId = `op-term-${String(i).padStart(5, '0')}`;
      entries[opId] = {
        operationId: opId,
        controllerId: installation,
        location,
        draft,
        method: 'session.start',
        state: i % 3 === 0 ? 'ended' : i % 3 === 1 ? 'refused' : 'applied',
        work: null,
        sessionId: null,
        recordedAt: 100 + i,
        updatedAt: 100 + i,
      };
      count += 1;
    }

    let serialized =
      JSON.stringify({ version: 1, installation, entries }, null, 2) + '\n';
    while (Buffer.byteLength(serialized, 'utf8') > 4 * 1024 * 1024 - 16) {
      const excess =
        Buffer.byteLength(serialized, 'utf8') - (4 * 1024 * 1024 - 16);
      const drop = Math.max(1, Math.ceil(excess / samplePairSize));
      for (let j = 0; j < drop && count > 0; j++) {
        count -= 1;
        delete entries[`op-term-${String(count).padStart(5, '0')}`];
      }
      serialized =
        JSON.stringify({ version: 1, installation, entries }, null, 2) + '\n';
    }
    expect(count).toBeLessThan(10_000);
    await writeFile(ledgerPath, serialized, 'utf8');

    const ledger = await ControllerReceiptsLedger.open({
      ledgerPath,
      now: () => 999_999,
    });
    // Record two new commands to guarantee crossing the 4 MiB byte ceiling.
    await ledger.record(
      location,
      ledger.createCommand('op-after-4mib-1'),
      makeDraft(),
      'session.start',
    );
    await ledger.record(
      location,
      ledger.createCommand('op-after-4mib-2'),
      makeDraft(),
      'session.start',
    );

    expect(ledger.get(id('op-after-4mib-1'))?.state).toBe('pending');
    expect(ledger.get(id('op-after-4mib-2'))?.state).toBe('pending');
    expect(ledger.get(id('op-active'))?.state).toBe('pending');
    expect(ledger.get(id('op-term-00000'))).toBeUndefined();

    const diskContent = await readFile(ledgerPath, 'utf8');
    expect(Buffer.byteLength(diskContent, 'utf8')).toBeLessThanOrEqual(
      4 * 1024 * 1024,
    );
  });

  it('fills with accepted and submitted prompt receipts and evicts oldest once no terminal entry remains without evicting pending', async () => {
    const ledgerPath = join(root, 'controller-receipts-accepted.json');
    let clock = 2_000;
    const ledger = await ControllerReceiptsLedger.open({
      ledgerPath,
      now: () => (clock += 10),
      maxLedgerEntries: 4,
    });
    const location = makeLocation();
    const workRef = (n: number) => ({
      workspaceId: location.workspaceId,
      workId: id(`work-${n}`),
      generation: 1,
    });

    // op-1: accepted (oldest receipted prompt)
    await ledger.record(
      location,
      ledger.createCommand('op-1'),
      makeDraft(),
      'session.start',
    );
    await ledger.updateReceipt(id('op-1'), {
      operationId: id('op-1'),
      state: 'accepted',
      work: workRef(1),
      sessionId: null,
    });

    // op-2: pending (must never be evicted)
    await ledger.record(
      location,
      ledger.createCommand('op-2'),
      makeDraft(),
      'session.start',
    );

    // op-3: submitted (second oldest receipted prompt)
    await ledger.record(
      location,
      ledger.createCommand('op-3'),
      makeDraft(),
      'session.continue',
    );
    await ledger.updateReceipt(id('op-3'), {
      operationId: id('op-3'),
      state: 'submitted',
      work: workRef(3),
      sessionId: id('session-3'),
    });

    // op-4: ended (newer than op-1 and op-3, but terminal so it must be evicted first)
    await ledger.record(
      location,
      ledger.createCommand('op-4'),
      makeDraft(),
      'session.start',
    );
    await ledger.updateReceipt(id('op-4'), {
      operationId: id('op-4'),
      state: 'ended',
      work: workRef(4),
      sessionId: id('session-4'),
    });

    // op-5 exceeds maxLedgerEntries=4: must evict terminal op-4 first, keeping older op-1 & op-3.
    await ledger.record(
      location,
      ledger.createCommand('op-5'),
      makeDraft(),
      'session.start',
    );
    await ledger.updateReceipt(id('op-5'), {
      operationId: id('op-5'),
      state: 'accepted',
      work: workRef(5),
      sessionId: null,
    });
    expect(ledger.get(id('op-4'))).toBeUndefined();
    expect(ledger.get(id('op-1'))?.state).toBe('accepted');
    expect(ledger.get(id('op-2'))?.state).toBe('pending');
    expect(ledger.get(id('op-3'))?.state).toBe('submitted');
    expect(ledger.get(id('op-5'))?.state).toBe('accepted');

    // No terminal entries remain. Filling further with accepted entries must evict
    // oldest accepted/submitted (op-1, then op-3, then op-5) while never evicting pending op-2.
    await ledger.record(
      location,
      ledger.createCommand('op-6'),
      makeDraft(),
      'session.continue',
    );
    await ledger.updateReceipt(id('op-6'), {
      operationId: id('op-6'),
      state: 'accepted',
      work: workRef(6),
      sessionId: null,
    });
    expect(ledger.get(id('op-1'))).toBeUndefined();
    expect(ledger.get(id('op-2'))?.state).toBe('pending');
    expect(ledger.get(id('op-3'))?.state).toBe('submitted');

    await ledger.record(
      location,
      ledger.createCommand('op-7'),
      makeDraft(),
      'session.continue',
    );
    await ledger.updateReceipt(id('op-7'), {
      operationId: id('op-7'),
      state: 'accepted',
      work: workRef(7),
      sessionId: null,
    });
    expect(ledger.get(id('op-3'))).toBeUndefined();
    expect(ledger.get(id('op-2'))?.state).toBe('pending');
    expect(ledger.get(id('op-5'))?.state).toBe('accepted');

    // Fill remaining slots with pending entries (evicting op-5, op-6, op-7).
    await ledger.record(location, ledger.createCommand('op-8'), makeDraft());
    expect(ledger.get(id('op-5'))).toBeUndefined();
    await ledger.record(location, ledger.createCommand('op-9'), makeDraft());
    expect(ledger.get(id('op-6'))).toBeUndefined();
    await ledger.record(location, ledger.createCommand('op-10'), makeDraft());
    expect(ledger.get(id('op-7'))).toBeUndefined();

    // All 4 entries (op-2, op-8, op-9, op-10) are now pending: must never evict pending.
    await expect(
      ledger.record(location, ledger.createCommand('op-11'), makeDraft()),
    ).rejects.toMatchObject({ code: 'LEDGER_TOO_LARGE' });
    expect(ledger.get(id('op-2'))?.state).toBe('pending');
    expect(ledger.get(id('op-8'))?.state).toBe('pending');
    expect(ledger.get(id('op-9'))?.state).toBe('pending');
    expect(ledger.get(id('op-10'))?.state).toBe('pending');
    expect(ledger.get(id('op-11'))).toBeUndefined();

    // Also verify byte-cap eviction of accepted entries while preserving pending entries.
    const byteLedgerPath = join(
      root,
      'controller-receipts-accepted-bytes.json',
    );
    let byteClock = 3_000;
    const byteLedger = await ControllerReceiptsLedger.open({
      ledgerPath: byteLedgerPath,
      now: () => (byteClock += 10),
      maxLedgerEntries: 100,
      maxLedgerBytes: 2_600,
    });
    await byteLedger.record(
      location,
      byteLedger.createCommand('b-pending'),
      makeDraft(),
      'session.start',
    );
    for (let i = 1; i <= 8; i++) {
      const opId = `b-acc-${i}`;
      await byteLedger.record(
        location,
        byteLedger.createCommand(opId),
        makeDraft(),
        'session.start',
      );
      await byteLedger.updateReceipt(id(opId), {
        operationId: id(opId),
        state: 'accepted',
        work: workRef(i),
        sessionId: null,
      });
    }
    expect(byteLedger.get(id('b-pending'))?.state).toBe('pending');
    expect(byteLedger.get(id('b-acc-1'))).toBeUndefined();
    expect(byteLedger.get(id('b-acc-8'))?.state).toBe('accepted');
    const byteDisk = await readFile(byteLedgerPath, 'utf8');
    expect(Buffer.byteLength(byteDisk, 'utf8')).toBeLessThanOrEqual(2_600);
  });
});
