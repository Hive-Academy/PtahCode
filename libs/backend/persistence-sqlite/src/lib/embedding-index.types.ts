import type { Space } from './embedder/embedder.interface';

export const LOCAL_INDEX_SCOPE = '*';
export type IndexKind = 'memory' | 'code';
export type Route = Readonly<{
  namespaceId: number;
  generation: number;
  dim: number;
  selectionRevision: number;
}>;

export interface VectorIndexHandle extends Route {
  readonly kind: IndexKind;
  readonly space: Space;
  readonly table: string;
}

export interface IndexProgress {
  readonly stage: string;
  readonly cursor: string | null;
  readonly completed: number;
  readonly total: number;
  readonly errorCode?: string | null;
}

export interface IndexJob extends IndexProgress {
  readonly generation: number;
  readonly selectionRevision: number;
  readonly sequence: number;
  readonly leaseOwner: string | null;
  readonly leaseExpiry: number | null;
  readonly updatedAt: number;
}

export interface IndexLease extends Route {
  readonly scope: string;
  readonly owner: string;
  readonly sequence: number;
}

export interface DirtyKey {
  readonly sourceKey: string;
  readonly sourceRevision: string;
}
