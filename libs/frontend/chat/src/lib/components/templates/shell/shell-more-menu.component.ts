import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  ViewEncapsulation,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ThemeToggleComponent } from '@ptah-extension/chat-ui';
import {
  NativePopoverComponent,
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import { GitBranch, LucideAngularModule, MoreVertical } from 'lucide-angular';
import { GlobalConfigActionsComponent } from '../../molecules/global-config-actions.component';

@Component({
  selector: 'ptah-shell-more-menu',
  standalone: true,
  imports: [
    GlobalConfigActionsComponent,
    LucideAngularModule,
    NativePopoverComponent,
    PtahButtonDirective,
    PtahIconButtonDirective,
    ThemeToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styles: `
    /* The button recipe sets its height with an id-level selector, so a
       utility class cannot raise a row to the 48px touch target. */
    .ptah-more-menu-panel
      [role='menuitem'][data-ptah-button]:is(.btn, #ptah-button) {
      min-height: 48px;
      height: auto;
    }
    .ptah-more-menu-panel .more-theme-row,
    .ptah-more-menu-panel .more-theme-row .dropdown {
      display: block;
      width: 100%;
    }
    .ptah-more-menu-panel
      .more-theme-row
      button[data-ptah-button]:is(.btn, #ptah-button) {
      width: 100%;
      min-height: 48px;
      height: auto;
      justify-content: flex-start;
      padding-inline: 0.75rem;
      gap: 0.75rem;
      font-size: 0.875rem;
      font-weight: 400;
    }
    /* The shared class hides the label below a 700px container. A menu row
       always needs its text. */
    .ptah-more-menu-panel .more-theme-row .icon-btn-label {
      display: inline;
      font-size: 0.875rem;
    }
  `,
  template: `
    <ptah-native-popover
      [isOpen]="menuOpen()"
      placement="bottom-end"
      backdropClass="transparent"
      [trapFocus]="false"
      (opened)="onMenuOpened()"
      (closed)="closeMenu()"
    >
      <button
        #moreTrigger
        trigger
        type="button"
        ptahIconButton
        size="lg"
        label="More actions"
        class="relative min-w-[44px] min-h-[44px] max-[479.98px]:!h-10 max-[479.98px]:!min-h-10 max-[479.98px]:!w-10 max-[479.98px]:!min-w-10"
        data-testid="compact-more-menu-button"
        aria-haspopup="menu"
        [attr.aria-expanded]="menuOpen()"
        [attr.aria-controls]="menuOpen() ? menuId : null"
        (click)="toggleMenu()"
        (keydown)="onTriggerKeydown($event)"
      >
        <lucide-angular [img]="MoreIcon" class="h-4 w-4" aria-hidden="true" />
        @if (setupAttentionCount() > 0) {
          <span
            class="absolute right-2 top-2 h-2 w-2 rounded-full bg-warning"
            aria-hidden="true"
          ></span>
        }
      </button>

      <div
        content
        #menu
        [id]="menuId"
        role="menu"
        aria-label="More actions"
        class="ptah-more-menu-panel flex w-60 max-w-[calc(100vw-2rem)] flex-col gap-0.5 py-1"
        (keydown)="onMenuKeydown($event)"
      >
        <ptah-global-config-actions
          presentation="menu"
          [delegateSetup]="true"
          [setupAttentionCount]="setupAttentionCount()"
          [setupRunningCount]="setupRunningCount()"
          [setupLabel]="setupLabel()"
          (setupOpen)="onSetupOpen()"
          (itemSelected)="closeMenu()"
        />

        <div class="my-1 border-t border-surface-border"></div>

        <div
          class="more-theme-row"
          role="none"
          (keydown.escape)="onThemeEscape($event)"
        >
          <ptah-theme-toggle [menuItem]="true" />
        </div>

        @if (showGit()) {
          <button
            type="button"
            role="menuitem"
            ptahButton
            variant="ghost"
            align="row"
            class="w-full min-h-[48px] justify-start gap-3 px-3"
            data-testid="more-menu-git"
            (click)="onGitClick()"
          >
            <lucide-angular
              [img]="GitBranchIcon"
              class="h-4 w-4 shrink-0"
              aria-hidden="true"
            />
            <span class="flex-1 text-left text-sm">Git</span>
          </button>
        }
      </div>
    </ptah-native-popover>
  `,
})
export class ShellMoreMenuComponent {
  readonly showGit = input(false);
  readonly setupAttentionCount = input(0);
  readonly setupRunningCount = input(0);
  readonly setupLabel = input('Setup');

  readonly setupOpen = output<void>();
  readonly gitClicked = output<void>();

  protected readonly menuOpen = signal(false);
  protected readonly menuId = 'ptah-compact-more-menu';
  protected readonly MoreIcon = MoreVertical;
  protected readonly GitBranchIcon = GitBranch;
  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');
  private readonly triggerButton =
    viewChild<ElementRef<HTMLButtonElement>>('moreTrigger');
  private pendingFocusTarget: 'first' | 'last' = 'first';

  protected toggleMenu(): void {
    this.pendingFocusTarget = 'first';
    this.menuOpen.update((open) => !open);
  }

  protected onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.pendingFocusTarget = 'first';
      this.menuOpen.set(true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.pendingFocusTarget = 'last';
      this.menuOpen.set(true);
    }
  }

  protected onMenuOpened(): void {
    const items = this.menuItems();
    const target =
      this.pendingFocusTarget === 'last' ? items[items.length - 1] : items[0];
    this.pendingFocusTarget = 'first';
    this.setActiveMenuItem(target, items);
  }

  protected onMenuKeydown(event: KeyboardEvent): void {
    if (
      event.target instanceof Element &&
      event.target.closest('[role="dialog"]') !== null
    ) {
      return;
    }
    if (event.key === 'Tab') {
      this.triggerButton()?.nativeElement.focus({ preventScroll: true });
      this.closeMenu();
      return;
    }
    const items = this.menuItems();
    if (items.length === 0) return;

    const active =
      event.target instanceof HTMLElement
        ? items.indexOf(event.target as HTMLButtonElement)
        : -1;

    let next: number;
    if (event.key === 'ArrowDown') {
      next = active === -1 ? 0 : (active + 1) % items.length;
    } else if (event.key === 'ArrowUp') {
      next =
        active === -1
          ? items.length - 1
          : (active - 1 + items.length) % items.length;
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = items.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    this.setActiveMenuItem(items[next], items);
  }

  protected onThemeEscape(event: Event): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const row = event.currentTarget;
    const themeDialogOpen =
      target.closest('[role="dialog"]') !== null ||
      (row instanceof Element && row.querySelector('.dropdown-open') !== null);
    if (!themeDialogOpen) return;
    event.stopPropagation();
  }

  protected closeMenu(): void {
    this.pendingFocusTarget = 'first';
    this.menuOpen.set(false);
  }

  private setActiveMenuItem(
    target: HTMLButtonElement | undefined,
    items: HTMLButtonElement[],
  ): void {
    if (!target) return;
    for (const item of items) {
      item.tabIndex = item === target ? 0 : -1;
    }
    target.focus();
  }

  private menuItems(): HTMLButtonElement[] {
    const root = this.menu()?.nativeElement;
    if (!root) return [];
    return Array.from(
      root.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ),
    ).filter((btn) => btn.closest('[role="dialog"]') === null);
  }

  protected onSetupOpen(): void {
    this.setupOpen.emit();
    this.closeMenu();
  }

  protected onGitClick(): void {
    this.closeMenu();
    this.gitClicked.emit();
  }
}
