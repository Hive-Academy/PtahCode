import { DOCUMENT } from '@angular/common';
import { type TemplatePortal } from '@angular/cdk/portal';
import {
  Injectable,
  type Signal,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { LayoutBreakpointService } from './layout-breakpoint.service';

export interface NavigationDrawerCloseOptions {
  readonly restoreFocus?: boolean;
}

/**
 * In-memory navigation drawer state, opener focus-return target, and the
 * CDK TemplatePortal slot used by the canvas to project its session list.
 * Never persisted to desktop layout storage.
 */
@Injectable({ providedIn: 'root' })
export class NavigationDrawerService {
  private readonly document = inject(DOCUMENT);
  private readonly breakpoints = inject(LayoutBreakpointService);

  private readonly _isOpen = signal(false);
  private readonly _opener = signal<HTMLElement | null>(null);
  private readonly _sessionListPortal = signal<TemplatePortal<unknown> | null>(
    null,
  );

  readonly isOpen: Signal<boolean> = this._isOpen.asReadonly();
  readonly opener: Signal<HTMLElement | null> = this._opener.asReadonly();
  readonly sessionListPortal: Signal<TemplatePortal<unknown> | null> =
    this._sessionListPortal.asReadonly();

  constructor() {
    let prevBreakpoint = this.breakpoints.breakpoint();
    effect(() => {
      const next = this.breakpoints.breakpoint();
      if (
        (prevBreakpoint === 'compact' && next !== 'compact') ||
        (prevBreakpoint !== 'expanded' && next === 'expanded')
      ) {
        untracked(() => this.close({ restoreFocus: false }));
      }
      prevBreakpoint = next;
    });
  }

  open(opener?: HTMLElement | null): void {
    const active = this.document.activeElement;
    const target = opener ?? (active instanceof HTMLElement ? active : null);
    this._opener.set(target);
    this._isOpen.set(true);
  }

  close(options?: NavigationDrawerCloseOptions): void {
    const wasOpen = this._isOpen();
    const opener = this._opener();
    this._isOpen.set(false);
    this._opener.set(null);
    if (wasOpen && options?.restoreFocus !== false && opener?.isConnected) {
      opener.focus();
    }
  }

  registerSessionListPortal(portal: TemplatePortal<unknown> | null): void {
    this._sessionListPortal.set(portal);
  }

  clearSessionListPortal(portal?: TemplatePortal<unknown>): void {
    if (!portal || this._sessionListPortal() === portal) {
      this._sessionListPortal.set(null);
    }
  }
}
