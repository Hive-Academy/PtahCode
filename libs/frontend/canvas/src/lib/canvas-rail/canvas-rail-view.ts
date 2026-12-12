import { InjectionToken, type Signal } from '@angular/core';
import type { ChildTabCloseSkipReason } from '@ptah-extension/shared';
import type { CanvasTile } from '../canvas.store';
import type { RailMoveBounds, RailTree } from './canvas-rail-tree';

/** One confirm-time candidate and the SDK session it held when counted. */
export interface RailClearCandidate {
  readonly tabId: string;
  readonly sessionId: string | null;
}

export interface RailClearFinishedView {
  readonly parentId: string;
  readonly parentTitle: string;
  /** Candidates in display order. */
  readonly candidates: readonly RailClearCandidate[];
}

export type RailClearCheck =
  | 'eligible'
  | 'gone'
  | 'moved'
  | 'session changed'
  | { blocked: ChildTabCloseSkipReason }
  | 'no longer finished';

export interface CanvasRailView {
  readonly tree: Signal<RailTree<CanvasTile>>;
  readonly visibleIds: Signal<readonly string[]>;
  readonly layoutKey: Signal<string>;
  /** Ids of the last rendered tree, including while Rename composition holds that tree. */
  readonly consumedTileIds: Signal<ReadonlySet<string>>;
  moveBounds(tabId: string): RailMoveBounds | null;
  focusRow(tabId: string): void;
  focusEscapeTarget(): boolean;
  /** Current parent title and eligible candidates, or null for an id without a parent row. */
  clearFinishedView(parentId: string): RailClearFinishedView | null;
  clearFinishedCheck(parentId: string, candidate: RailClearCandidate): RailClearCheck;
  focusClearFinishedTrigger(parentId: string): boolean;
}

export const CANVAS_RAIL_VIEW = new InjectionToken<CanvasRailView>('CanvasRailView');
