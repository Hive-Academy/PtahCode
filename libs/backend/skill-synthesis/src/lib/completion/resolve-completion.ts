import type { HarvestedSpec } from '../spec-extractor';
import type { MergedTaskRecord } from './task-completion-ledger.port';

type TaskStatus = HarvestedSpec['taskStatus'];

export type LedgerState = 'ok' | 'unavailable' | 'not-bound';

export interface CompletionResolution {
  readonly completed: boolean;
  readonly source: 'close-out-store' | 'carrier' | 'pending';
  readonly note:
    | 'carrier-cancelled-but-merged'
    | 'close-out-store-unavailable'
    | null;
}

export function resolveCompletion(
  carrierStatus: TaskStatus,
  mergedRecord: MergedTaskRecord | null,
  ledgerState: LedgerState,
): CompletionResolution {
  if (mergedRecord !== null) {
    return {
      completed: true,
      source: 'close-out-store',
      note: carrierStatus === 'cancelled' ? 'carrier-cancelled-but-merged' : null,
    };
  }

  if (carrierStatus === 'done' || carrierStatus === 'cancelled') {
    return { completed: true, source: 'carrier', note: null };
  }

  return {
    completed: false,
    source: 'pending',
    note: ledgerState === 'ok' ? null : 'close-out-store-unavailable',
  };
}
