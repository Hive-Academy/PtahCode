export interface MergedTaskRecord {
  readonly prNumber: number;
  readonly prUrl: string;
}

export type MergedLedgerRead =
  | {
      readonly kind: 'ok';
      readonly repoKey: string;
      readonly merged: ReadonlyMap<string, MergedTaskRecord>;
      readonly repositoryRoots: readonly string[];
      readonly memoryRoot: string | null;
    }
  | {
      readonly kind: 'unavailable';
      readonly reason: 'root-unresolved' | 'timeout' | 'error';
    };

export interface TaskCompletionLedger {
  readMerged(workspaceRoot: string): Promise<MergedLedgerRead>;
  requestRescan(workspaceRoot: string): void;
}
