import { PtahButtonDirective, PtahIconButtonDirective } from '@ptah-extension/ui';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  type OutputEmitterRef,
  afterNextRender,
  inject,
  output,
  signal,
} from '@angular/core';
import { Ellipsis, LucideAngularModule } from 'lucide-angular';
import { focusMenuItem, handleMenuKeydown } from './canvas-rail-keyboard';

/**
 * A split pane's floating `⋯` control: the pane actions only (Swap panes,
 * Close pane, Close split). Session actions live in the session card menu.
 */
@Component({
  selector: 'ptah-canvas-focus-header',
  standalone: true,
  imports: [PtahButtonDirective, PtahIconButtonDirective, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:pointerdown)': 'onDocumentPointerDown($event)' },
  template: `
    <div role="group" aria-label="Pane controls"
      class="relative flex items-center"
      (keydown.escape)="escape($event)">
      <!-- Keep size-7: the pane actions control is 28 px; owner xs square is 24 px. -->
      <button ptahIconButton variant="ghost" size="xs" class="size-7 compact:!size-11"
        type="button"
        data-header-menu
        label="Pane actions"
        aria-haspopup="menu"
        [attr.aria-expanded]="menuOpen()"
        (click)="toggleMenu()"
      >
        <lucide-angular [img]="EllipsisIcon" class="size-4" aria-hidden="true" />
      </button>
      @if (menuOpen()) {
        <div
          role="menu"
          aria-label="Pane actions"
          (keydown)="onMenuKeydown($event)"
          class="absolute right-0 top-9 compact:top-11 z-20 flex w-max min-w-36 flex-col gap-0.5 whitespace-nowrap rounded-lg border border-base-content/10 bg-base-200 p-2 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            data-action="swap-panes"
            ptahButton variant="ghost" size="sm" density="compact" align="start"
            class="flex-nowrap whitespace-nowrap font-normal"
            (click)="choose(swapPanesRequested)"
          >
            Swap panes
          </button>
          <button
            type="button"
            role="menuitem"
            data-action="close-pane"
            ptahButton variant="ghost" size="sm" density="compact" align="start"
            class="flex-nowrap whitespace-nowrap font-normal"
            (click)="choose(closePaneRequested)"
          >
            Close pane
          </button>
          <button
            type="button"
            role="menuitem"
            data-action="close-split"
            ptahButton variant="ghost" size="sm" density="compact" align="start"
            class="flex-nowrap whitespace-nowrap font-normal"
            (click)="choose(closeSplitRequested)"
          >
            Close split
          </button>
        </div>
      }
    </div>
  `,
})
export class CanvasFocusHeaderComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly EllipsisIcon = Ellipsis;
  readonly closeSplitRequested = output<void>();
  readonly closePaneRequested = output<void>();
  readonly swapPanesRequested = output<void>();
  readonly menuOpen = signal(false);

  /**
   * Escape anywhere in the group (the still-focused trigger or a menu item)
   * closes an open menu first and is consumed there, so no pane or board
   * handler sees it. With the menu closed it passes through.
   */
  escape(event: Event): void {
    if (!this.menuOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    this.menuOpen.set(false);
    this.focusTrigger();
  }

  /** An opened menu moves focus to its first item, as the session card menu does. */
  toggleMenu(): void {
    this.menuOpen.update((open) => !open);
    if (!this.menuOpen()) return;
    afterNextRender(
      () => {
        if (this.menuOpen()) focusMenuItem(this.menuItems(), 0);
      },
      { injector: this.injector },
    );
  }

  /** ArrowUp/Down (wrapping), Home and End rove over the menu items. */
  onMenuKeydown(event: KeyboardEvent): void {
    handleMenuKeydown(event, this.menuItems());
  }

  /** A pointer press outside the controls closes the menu; focus stays where the press put it. */
  onDocumentPointerDown(event: Event): void {
    if (!this.menuOpen()) return;
    const target = event.target;
    if (target instanceof Node && this.host.nativeElement.contains(target)) return;
    this.menuOpen.set(false);
  }

  /**
   * Closes the menu and returns focus to its trigger before emitting, so a
   * board that then removes this pane finds focus to repair.
   */
  choose(action: OutputEmitterRef<void>): void {
    this.menuOpen.set(false);
    this.focusTrigger();
    action.emit();
  }

  private menuItems(): HTMLElement[] {
    return [
      ...this.host.nativeElement.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];
  }

  private focusTrigger(): void {
    this.host.nativeElement
      .querySelector<HTMLButtonElement>('[data-header-menu]')
      ?.focus();
  }
}
