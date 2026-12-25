import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  Injectable,
  type Signal,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  LAYOUT_BREAKPOINT_QUERIES,
  type LayoutBreakpoint,
} from './layout-breakpoints';

/**
 * Exposes the active responsive layout breakpoint (`compact`, `medium`, or
 * `expanded`) as Angular signals backed exclusively by `window.matchMedia`
 * change listeners. Falls back to `expanded` when `matchMedia` is absent.
 */
@Injectable({ providedIn: 'root' })
export class LayoutBreakpointService {
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _breakpoint = signal<LayoutBreakpoint>('expanded');

  readonly breakpoint: Signal<LayoutBreakpoint> =
    this._breakpoint.asReadonly();
  readonly isCompact: Signal<boolean> = computed(
    () => this._breakpoint() === 'compact',
  );
  readonly isMedium: Signal<boolean> = computed(
    () => this._breakpoint() === 'medium',
  );
  readonly isExpanded: Signal<boolean> = computed(
    () => this._breakpoint() === 'expanded',
  );
  readonly isBelowExpanded: Signal<boolean> = computed(
    () => this._breakpoint() !== 'expanded',
  );

  constructor() {
    const win = this.document.defaultView;
    const matchMedia = win?.matchMedia;
    if (typeof matchMedia !== 'function') {
      return;
    }

    const compactMql = matchMedia.call(win, LAYOUT_BREAKPOINT_QUERIES.compact);
    const mediumMql = matchMedia.call(win, LAYOUT_BREAKPOINT_QUERIES.medium);
    const expandedMql = matchMedia.call(
      win,
      LAYOUT_BREAKPOINT_QUERIES.expanded,
    );

    const resolve = (): LayoutBreakpoint => {
      if (compactMql.matches) return 'compact';
      if (mediumMql.matches) return 'medium';
      if (expandedMql.matches) return 'expanded';
      return 'expanded';
    };

    this._breakpoint.set(resolve());

    let destroyed = false;
    const onChange = (): void => {
      if (destroyed) return;
      this._breakpoint.set(resolve());
    };

    const lists = [compactMql, mediumMql, expandedMql];
    for (const mql of lists) {
      mql.addEventListener('change', onChange);
    }

    this.destroyRef.onDestroy(() => {
      destroyed = true;
      for (const mql of lists) {
        mql.removeEventListener('change', onChange);
      }
    });
  }
}
