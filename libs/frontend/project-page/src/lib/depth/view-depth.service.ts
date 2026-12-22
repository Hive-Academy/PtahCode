import { Injectable, signal } from '@angular/core';

export type ViewDepth = 'simple' | 'technical';

/** One value for the user, not per project. */
export const VIEW_DEPTH_STORAGE_KEY = 'ptah.projectView.v1';

function isDepth(value: unknown): value is ViewDepth {
  return value === 'simple' || value === 'technical';
}

/**
 * The page-level depth: plain words (default) or the technical text. It is
 * remembered in local storage. Missing or blocked storage never throws: the
 * choice then lasts until the page closes.
 */
@Injectable({ providedIn: 'root' })
export class ViewDepthService {
  private readonly current = signal<ViewDepth>(this.read());

  public readonly depth = this.current.asReadonly();

  public set(depth: ViewDepth): void {
    this.current.set(depth);
    try {
      globalThis.localStorage.setItem(VIEW_DEPTH_STORAGE_KEY, depth);
    } catch {
      // Storage is blocked or full: keep the choice in memory only.
    }
  }

  private read(): ViewDepth {
    try {
      const stored = globalThis.localStorage.getItem(VIEW_DEPTH_STORAGE_KEY);
      return isDepth(stored) ? stored : 'simple';
    } catch {
      // degradation-audit: optional-capability - storage may be blocked; the
      // page starts in Simple view.
      return 'simple';
    }
  }
}
