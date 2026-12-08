/**
 * PrReconcileScanStatusHolder — the last PR reconcile scan's skip counts per
 * workspace root (TASK_2026_2416, 0a.7).
 *
 * The Electron activation writes it after each `reconcileScanPass`; the
 * `tasks:prScanStatus` RPC reads it. In-process only: after a restart the
 * holder is empty until the first scan finishes, and the drawer says the
 * scan has not run yet. Keyed by normalized root, one entry per open
 * workspace folder, so it stays small.
 */
import { injectable } from 'tsyringe';
import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';

/** One scan's result as the drawer shows it. */
export interface PrReconcileScanStatus {
  /** Epoch milliseconds when the scan finished. */
  readonly at: number;
  /** Skip counts by reason, exactly as the scan reported them. */
  readonly skipped: Readonly<Record<string, number>>;
}

@injectable()
export class PrReconcileScanStatusHolder {
  private readonly byRoot = new Map<string, PrReconcileScanStatus>();

  /** Store the latest scan result for `workspaceRoot`, replacing the previous one. */
  record(
    workspaceRoot: string,
    skipped: Readonly<Record<string, number>>,
    at: number = Date.now(),
  ): void {
    this.byRoot.set(normalizeWorkspaceRoot(workspaceRoot), {
      at,
      skipped: { ...skipped },
    });
  }

  /** The latest scan result for `workspaceRoot`, or `null` when none has finished. */
  get(workspaceRoot: string): PrReconcileScanStatus | null {
    const status = this.byRoot.get(normalizeWorkspaceRoot(workspaceRoot));
    return status ? { at: status.at, skipped: { ...status.skipped } } : null;
  }
}
