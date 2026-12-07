import { SKILL_SYNTHESIS_TOKENS } from '../di/tokens';
import { resolveCompletion, type LedgerState } from './resolve-completion';
import type { MergedLedgerRead } from './task-completion-ledger.port';

describe('resolveCompletion', () => {
  const mergedRecord = { prNumber: 42, prUrl: 'https://example.com/pull/42' };
  const ledgerStates: readonly LedgerState[] = ['ok', 'unavailable', 'not-bound'];

  it.each([
    ['in_review', null],
    ['in_progress', null],
    ['done', null],
    ['cancelled', 'carrier-cancelled-but-merged'],
  ] as const)(
    'prefers a merged record over a %s carrier',
    (carrierStatus, note) => {
      expect(resolveCompletion(carrierStatus, mergedRecord, 'ok')).toEqual({
        completed: true,
        source: 'close-out-store',
        note,
      });
    },
  );

  it.each(['done', 'cancelled'] as const)(
    'preserves completion for a %s carrier without a merged record',
    (carrierStatus) => {
      for (const ledgerState of ledgerStates) {
        expect(resolveCompletion(carrierStatus, null, ledgerState)).toEqual({
          completed: true,
          source: 'carrier',
          note: null,
        });
      }
    },
  );

  it.each(['in_review', 'in_progress', 'blocked'] as const)(
    'keeps a %s carrier pending when the ledger is unavailable or not bound',
    (carrierStatus) => {
      for (const ledgerState of ['unavailable', 'not-bound'] as const) {
        expect(resolveCompletion(carrierStatus, null, ledgerState)).toEqual({
          completed: false,
          source: 'pending',
          note: 'close-out-store-unavailable',
        });
      }
    },
  );

  it.each(['in_review', 'in_progress', 'blocked'] as const)(
    'keeps a %s carrier pending without a note when the ledger is empty',
    (carrierStatus) => {
      const ledger: MergedLedgerRead = {
        kind: 'ok',
        repoKey: 'repo',
        merged: new Map(),
        repositoryRoots: ['/repo'],
        memoryRoot: null,
      };

      expect(
        resolveCompletion(
          carrierStatus,
          ledger.merged.get('task') ?? null,
          ledger.kind,
        ),
      ).toEqual({ completed: false, source: 'pending', note: null });
    },
  );

  // TASK_2026_2412 0d.7: harvest does NOT use git-derived merged evidence. The
  // ledger is the close-out store only and the carrier is read raw, so a task
  // whose effective `done` comes from git alone stays pending.
  it('keeps an in_review carrier with git-only merged evidence pending', () => {
    const ledger: MergedLedgerRead = {
      kind: 'ok',
      repoKey: 'repo',
      merged: new Map(), // the close-out store has no record; git evidence is not consulted
      repositoryRoots: ['/repo'],
      memoryRoot: null,
    };
    expect(resolveCompletion('in_review', ledger.merged.get('TASK_2026_001') ?? null, ledger.kind))
      .toEqual({ completed: false, source: 'pending', note: null });
  });
});

describe('TASK_COMPLETION_LEDGER token', () => {
  it('uses the shared symbol key', () => {
    expect(SKILL_SYNTHESIS_TOKENS.TASK_COMPLETION_LEDGER).toBe(
      Symbol.for('PtahTaskCompletionLedger'),
    );
  });
});
