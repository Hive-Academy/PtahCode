import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { RemoteAccessStore } from './remote-access.store';

/** How long the U5 toast stays (plan 3.3: 5 s). */
export const REMOTE_ACCESS_TOAST_MS = 5_000;

/**
 * U5: the desktop "New device paired: <label>" toast (TASK_2026_2458 P1, plan DA-33).
 *
 * Text only, no action. The shell hosts it once, outside Settings, so the toast shows also
 * while Settings is closed. The live region (`role="status"`) always exists, so the message
 * is announced once when it appears. Visual classes follow `settings-toast.component.ts`.
 * The timer is released when the toast changes or the component is destroyed.
 */
@Component({
  selector: 'ptah-remote-access-toast',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      class="pointer-events-none fixed bottom-6 right-6 z-50 max-w-sm"
      data-testid="remote-access-toast-region"
    >
      @if (store.toast(); as toast) {
        <div
          class="relative flex items-center gap-[var(--ptah-gap-heading)] rounded-lg border border-base-content/15 bg-base-300 px-[var(--ptah-space-4)] py-[calc(var(--ptah-space-2)+var(--ptah-space-1)*0.5)] text-sm text-base-content shadow-lg"
          data-glass-surface="overlay"
          data-testid="remote-access-toast"
        >
          <span class="min-w-0 flex-1 [overflow-wrap:anywhere]">{{ toast.message }}</span>
        </div>
      }
    </div>
  `,
})
export class RemoteAccessToastComponent {
  protected readonly store = inject(RemoteAccessStore);

  constructor() {
    effect((onCleanup) => {
      const toast = this.store.toast();
      if (!toast) return;
      const timer = setTimeout(() => this.store.dismissToast(toast.id), REMOTE_ACCESS_TOAST_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }
}
