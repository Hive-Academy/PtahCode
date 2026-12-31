import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  Injectable,
  type Signal,
  inject,
  signal,
} from '@angular/core';
import { PHONE_WIDTH_QUERY } from './layout-breakpoints';

/**
 * Whether the viewport is phone-wide. Backed by one `window.matchMedia`
 * listener; reads `false` when `matchMedia` is absent. A component uses it to
 * choose what it renders (for example to fold secondary controls into one
 * menu); plain sizing belongs in CSS.
 */
@Injectable({ providedIn: 'root' })
export class PhoneWidthService {
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly phone = signal(false);

  readonly isPhone: Signal<boolean> = this.phone.asReadonly();

  constructor() {
    const win = this.document.defaultView;
    if (typeof win?.matchMedia !== 'function') return;
    const mql = win.matchMedia(PHONE_WIDTH_QUERY);
    this.phone.set(mql.matches);
    const onChange = (event: MediaQueryListEvent): void =>
      this.phone.set(event.matches);
    mql.addEventListener('change', onChange);
    this.destroyRef.onDestroy(() =>
      mql.removeEventListener('change', onChange),
    );
  }
}
