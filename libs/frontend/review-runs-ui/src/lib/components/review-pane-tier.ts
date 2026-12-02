import { DOCUMENT } from '@angular/common';
import { computed, DestroyRef, inject, signal } from '@angular/core';

/** Viewport dimensions used by the review inbox; releases its listener with its owner. */
export function reviewPaneTier(): { hasLeading: () => boolean; listWidth: () => number } {
  const view = inject(DOCUMENT).defaultView;
  const destroyRef = inject(DestroyRef);
  const width = signal(view?.innerWidth ?? 0);
  const update = (): void => width.set(view?.innerWidth ?? 0);
  view?.addEventListener('resize', update);
  destroyRef.onDestroy(() => view?.removeEventListener('resize', update));
  return {
    hasLeading: computed(() => width() >= 1800),
    listWidth: computed(() => width() >= 1280 ? 320 : width() >= 1024 ? 300 : 280),
  };
}
