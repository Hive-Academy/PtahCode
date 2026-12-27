import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  type Type,
  ViewEncapsulation,
  input,
  output,
  viewChild,
} from '@angular/core';
import { NativeDrawerComponent, PtahButtonDirective } from '@ptah-extension/ui';

/**
 * Right-side modal overlay drawer for the Git dock in the `medium` layout
 * (640-1023 px, height >= 500). At most 512 px wide, so the review shell keeps
 * its stacked file tree and never writes the desktop rail width. Mounts the dock
 * only while open. Uses `ptah-native-drawer` for modal dialog
 * semantics, focus trap, Escape, and backdrop dismissal without touching
 * desktop `ElectronLayoutService` state.
 */
@Component({
  selector: 'ptah-medium-git-drawer',
  standalone: true,
  imports: [NativeDrawerComponent, NgComponentOutlet, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styles: `
    .ptah-drawer-panel.ptah-medium-git-drawer
      [data-testid='native-drawer-close'] {
      min-width: 44px;
      min-height: 44px;
    }

    .ptah-drawer-panel.ptah-medium-git-drawer
      [data-testid='native-drawer-body'] {
      display: flex;
      flex-direction: column;
      padding: 0;
      overflow: hidden;
    }
  `,
  template: `
    <ptah-native-drawer
      [isOpen]="isOpen()"
      side="right"
      widthClass="w-[min(90vw,512px)] max-w-full ptah-medium-git-drawer"
      ariaLabel="Git"
      (opened)="onDrawerOpened()"
      (closed)="closed.emit()"
    >
      <div drawer-header class="flex min-h-[44px] items-center">
        <h2 class="text-sm font-semibold text-base-content">Git</h2>
      </div>

      <div
        class="flex min-h-0 flex-1 flex-col overflow-hidden"
        data-testid="medium-git-body"
      >
        @if (gitError(); as error) {
          <div class="shrink-0 p-2 text-xs text-error" role="status">
            {{ error }}
          </div>
        }
        @if (isOpen() && dockComponent(); as dock) {
          <div class="min-h-0 flex-1" data-testid="medium-git-dock-slot">
            <ng-container *ngComponentOutlet="dock; injector: dockInjector()" />
          </div>
        } @else if (dockLoadFailed()) {
          <div
            class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center"
          >
            <span class="text-xs text-error"
              >Failed to load the git panel.</span
            >
            <button
              type="button"
              ptahButton
              size="lg"
              (click)="retryLoad.emit()"
            >
              Retry
            </button>
          </div>
        } @else {
          <div class="flex min-h-0 flex-1 items-center justify-center">
            <span class="loading loading-spinner loading-md"></span>
          </div>
        }
      </div>
    </ptah-native-drawer>
  `,
})
export class MediumGitDrawerComponent {
  readonly isOpen = input.required<boolean>();
  readonly dockComponent = input<Type<unknown> | null>(null);
  readonly dockInjector = input<Injector | undefined>(undefined);
  readonly dockLoadFailed = input(false);
  readonly gitError = input<string | null>(null);

  readonly closed = output<void>();
  readonly retryLoad = output<void>();

  private readonly drawer = viewChild(NativeDrawerComponent);

  protected onDrawerOpened(): void {
    const panel = this.drawer()?.panel()?.nativeElement;
    if (!panel) return;
    const active = panel.ownerDocument.activeElement;
    if (active instanceof HTMLElement && panel.contains(active)) {
      return;
    }
    panel
      .querySelector<HTMLElement>('[data-testid="native-drawer-close"]')
      ?.focus();
  }
}
