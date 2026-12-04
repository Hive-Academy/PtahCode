/**
 * BootScanFailureLedger against a real migrated database: an owner deferral
 * never spends an attempt (TASK_2026_2391).
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from '../testing/memory-ownership.fixture';
import { BootScanFailureLedger } from './boot-scan-failure-ledger';

const FP = 'fp-ledger';

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

function entry(sessionId: string, sessionMtimeMs: number | null = 100) {
  return {
    sessionId,
    workspaceRoot: '/ws',
    sessionPath: `/sessions/${sessionId}.jsonl`,
    sessionMtimeMs,
  };
}

describe('BootScanFailureLedger.recordDeferral', () => {
  let fixture: MemoryOwnershipFixture;
  let ledger: BootScanFailureLedger;

  function row(sessionId: string) {
    return fixture.db
      .prepare(
        `SELECT attempt_count, status, give_up_reason, last_failed_at
           FROM memory_boot_scan_failures
          WHERE workspace_fingerprint = ? AND session_id = ?`,
      )
      .get(FP, sessionId) as
      | {
          attempt_count: number;
          status: string;
          give_up_reason: string | null;
          last_failed_at: number;
        }
      | undefined;
  }

  beforeEach(async () => {
    const logger = makeLogger();
    fixture = await createMemoryOwnershipFixture({
      logger,
      prefix: 'ptah-boot-scan-ledger-',
    });
    ledger = new BootScanFailureLedger(fixture.connection, logger);
  });

  afterEach(() => {
    fixture.close();
  });

  it('records a new deferral as pending with no attempts', () => {
    expect(ledger.recordDeferral(FP, entry('s1'), 1_000)).toBe(true);
    expect(row('s1')).toMatchObject({ attempt_count: 0, status: 'pending' });
    expect(ledger.listPending(FP, 10)).toEqual([
      expect.objectContaining({ sessionId: 's1', attemptCount: 0 }),
    ]);
  });

  it('keeps the attempt count of a pending row and never gives it up', () => {
    ledger.recordFailure(FP, entry('s1'), 1_000);
    for (let i = 0; i < 5; i++) {
      expect(ledger.recordDeferral(FP, entry('s1'), 2_000 + i)).toBe(true);
    }
    expect(row('s1')).toMatchObject({ attempt_count: 1, status: 'pending' });
  });

  it('moves a deferred row behind the other pending rows', () => {
    ledger.recordFailure(FP, entry('a'), 1_000);
    ledger.recordFailure(FP, entry('b'), 2_000);
    ledger.recordDeferral(FP, entry('a'), 3_000);
    expect(ledger.listPending(FP, 10).map((e) => e.sessionId)).toEqual([
      'b',
      'a',
    ]);
  });

  it('leaves a given_up row terminal for the same file generation', () => {
    for (let i = 0; i < 3; i++) ledger.recordFailure(FP, entry('s1'), 1_000);
    expect(row('s1')?.status).toBe('given_up');
    expect(ledger.recordDeferral(FP, entry('s1'), 2_000)).toBe(true);
    expect(row('s1')).toMatchObject({
      attempt_count: 3,
      status: 'given_up',
      give_up_reason: 'max-attempts',
      last_failed_at: 1_000,
    });
  });

  it('reopens a given_up row with no attempts when the transcript changed', () => {
    for (let i = 0; i < 3; i++) ledger.recordFailure(FP, entry('s1'), 1_000);
    expect(ledger.recordDeferral(FP, entry('s1', 200), 2_000)).toBe(true);
    expect(row('s1')).toMatchObject({
      attempt_count: 0,
      status: 'pending',
      give_up_reason: null,
    });
  });

  it('returns false when the write fails', () => {
    const logger = makeLogger();
    const broken = new BootScanFailureLedger(
      {
        get db(): never {
          throw new Error('database closed');
        },
      } as unknown as MemoryOwnershipFixture['connection'],
      logger,
    );
    expect(broken.recordDeferral(FP, entry('s1'), 1_000)).toBe(false);
    expect(logger.warn).toHaveBeenCalled();
  });
});
