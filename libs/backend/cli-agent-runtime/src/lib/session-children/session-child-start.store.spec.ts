import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionChildRecord } from './session-child.registry';
import {
  piChildStartReceipt,
  SessionChildStartStore,
} from './session-child-start.store';

const record: SessionChildRecord = {
  childSessionId: '11111111-2222-4333-8444-555555555555',
  parentSessionId: 'parent-tab',
  parentSdkSessionId: 'parent-sdk',
  label: 'parser fix',
  task: 'private prompt',
  taskId: 'TASK_2026_001',
  branch: 'feat/child',
  baseRef: 'HEAD',
  workspaceRoot: '/workspace',
  worktreePath: '/worktree',
  deliverables: [],
  startedAt: '2026-11-29T00:00:00.000Z',
  subagentPtahTools: 'unavailable',
  turnsSettled: 0,
  reportsDelivered: 0,
  reportsRefused: 0,
  startup: { kind: 'queued', reason: 'memory', detail: 'Waiting for memory.' },
};

describe('SessionChildStartStore', () => {
  let directory: string;
  let file: string;
  const report = jest.fn();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ptah-start-store-'));
    file = join(directory, 'startup.json');
    report.mockClear();
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('serializes replacement and clearing without leaking the task prompt', async () => {
    const store = new SessionChildStartStore(file, report);
    expect(store.load()).toEqual([]);
    const queued = store.save([record]);
    const provisioning = store.save([
      { ...record, startup: { kind: 'provisioning', stage: 'checkout' } },
    ]);
    await Promise.all([queued, provisioning]);
    expect(await readFile(file, 'utf8')).not.toContain(record.task);
    expect(await readdir(directory)).toEqual(['startup.json']);
    expect(new SessionChildStartStore(file, report).load()).toMatchObject([
      {
        parentSdkSessionId: 'parent-sdk',
        startup: { kind: 'provisioning', stage: 'checkout' },
      },
    ]);
    const beforeClear = store.save([record]);
    store.saveAfterClear([]);
    expect(new SessionChildStartStore(file, report).load()).toEqual([]);
    await beforeClear;
    expect(new SessionChildStartStore(file, report).load()).toEqual([]);
    expect(report).not.toHaveBeenCalled();
  });

  it('restores approved start values and the instruction digest without saving the prompt', async () => {
    const store = new SessionChildStartStore(file, report);
    const receipt = piChildStartReceipt({
      action: 'start',
      target: 'copilot',
      folder: record.worktreePath,
      effectiveMode: 'ask',
      instruction: record.task,
      network: true,
      separateLaneSpending: true,
      options: { model: 'fixture' },
    });
    expect(receipt.instructionDigest).toMatch(/^[0-9a-f]{64}$/);
    await expect(
      store.save([{ ...record, piInstruction: receipt }]),
    ).resolves.toBe(true);
    expect(await readFile(file, 'utf8')).not.toContain(record.task);
    expect(store.load()[0].piInstruction).toEqual(receipt);
  });

  it('reports invalid storage and can write a fresh document', async () => {
    const store = new SessionChildStartStore(file, report);
    await writeFile(file, 'bad JSON');
    expect(store.load()).toEqual([]);
    expect(report).toHaveBeenCalledTimes(1);
    await store.save([record]);
    expect(store.load()).toMatchObject([
      { startup: { kind: 'queued', reason: 'memory' } },
    ]);
  });

  it('reports a failed write to the caller and keeps later saves usable', async () => {
    const store = new SessionChildStartStore(
      join(file, 'startup.json'),
      report,
    );
    await writeFile(file, 'file blocks the store directory');
    await expect(store.save([record])).resolves.toBe(false);
    expect(report).toHaveBeenCalledTimes(1);
    await rm(file);
    await expect(store.save([record])).resolves.toBe(true);
    expect(store.load()).toMatchObject([
      { childSessionId: record.childSessionId },
    ]);
  });
});
