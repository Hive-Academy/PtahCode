import {
  ChangeDetectionStrategy,
  Component,
  ViewEncapsulation,
  input,
  output,
  signal,
} from '@angular/core';
import { ThemeToggleComponent } from '@ptah-extension/chat-ui';
import {
  NativePopoverComponent,
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import {
  GitBranch,
  LucideAngularModule,
  MoreVertical,
} from 'lucide-angular';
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
      (closed)="closeMenu()"
    >
      <button
        trigger
        type="button"
        ptahIconButton
        size="lg"
        label="More actions"
        class="relative min-w-[44px] min-h-[44px]"
        data-testid="compact-more-menu-button"
        aria-haspopup="menu"
        [attr.aria-expanded]="menuOpen()"
        [attr.aria-controls]="menuOpen() ? menuId : null"
        (click)="toggleMenu()"
      >
        <lucide-angular
          [img]="MoreIcon"
          class="h-4 w-4"
          aria-hidden="true"
        />
        @if (setupAttentionCount() > 0) {
          <span
            class="absolute right-2 top-2 h-2 w-2 rounded-full bg-warning"
            aria-hidden="true"
          ></span>
        }
      </button>

      <div
        content
        [id]="menuId"
        role="menu"
        aria-label="More actions"
        class="ptah-more-menu-panel flex w-60 max-w-[calc(100vw-2rem)] flex-col gap-0.5 py-1"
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

        <div class="more-theme-row" role="none">
          <ptah-theme-toggle />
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

  protected toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  protected closeMenu(): void {
    this.menuOpen.set(false);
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
