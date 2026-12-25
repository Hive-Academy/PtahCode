/**
 * Workspace Sidebar Component
 *
 * Electron desktop workspace navigation panel. Displays a list of open
 * workspace folders with active highlighting, add/remove actions,
 * and Ptah branding.
 *
 * Communicates with ElectronLayoutService for folder state and
 * triggers Electron dialog.showOpenDialog via RPC for adding folders.
 */

import {
  Component,
  ChangeDetectionStrategy,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  LucideAngularModule,
  FolderOpen,
  FolderPlus,
  MoreVertical,
  X,
} from 'lucide-angular';
import { ElectronLayoutService, VSCodeService } from '@ptah-extension/core';
import { SessionLivenessRegistry } from '@ptah-extension/chat-state';
import {
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import { McpServersCardComponent } from '../molecules/mcp-servers-card.component';

@Component({
  selector: 'ptah-workspace-sidebar',
  standalone: true,
  imports: [
    LucideAngularModule,
    McpServersCardComponent,
    PtahButtonDirective,
    PtahIconButtonDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:click)': 'onDocumentClick($event)',
    '(keydown.escape)': 'onEscape($event)',
    '(document:keydown.escape)': 'onEscape($event)',
  },
  styles: `
    :host {
      display: block;
      height: 100%;
    }

    .sidebar-item:hover .remove-btn,
    .sidebar-item:focus-within .remove-btn {
      opacity: 1;
    }

    @media (hover: none) {
      .remove-btn {
        opacity: 1;
      }
    }
  `,
  template: `
    <!-- surface-1 panel in sidebar mode; transparent compact list in drawer mode. -->
    <div
      class="flex flex-col"
      [class.h-full]="mode() === 'sidebar'"
      [class.bg-surface-1]="mode() === 'sidebar'"
      [class.border-r]="mode() === 'sidebar'"
      [class.border-surface-border]="mode() === 'sidebar'"
      [class.w-full]="mode() === 'compact'"
      [style.width.px]="mode() === 'sidebar' ? width() : null"
    >
      @if (mode() === 'sidebar') {
        <!-- Workspace label -->
        <div class="px-3 pt-3 pb-2">
          <span
            class="text-[10px] font-semibold uppercase tracking-wider text-base-content-muted"
          >
            Workspaces
          </span>
        </div>
      }

      <!-- Folder list -->
      <div
        class="overflow-y-auto"
        [class.px-3]="mode() === 'sidebar'"
        [class.py-3]="mode() === 'sidebar'"
        [class.py-1]="mode() === 'compact'"
        [style.flex]="mode() === 'sidebar' ? '0 1 auto' : null"
        [attr.data-glass-surface]="mode() === 'sidebar' ? 'plate' : null"
      >
        @for (
          folder of layout.workspaceFolders();
          track folder.path;
          let i = $index
        ) {
          <div
            class="sidebar-item group relative flex items-center gap-1 rounded-md transition-colors duration-150 mb-0.5 hover:bg-surface-2"
            [class.sidebar-item-active]="i === layout.activeWorkspaceIndex()"
            [class.text-primary]="i === layout.activeWorkspaceIndex()"
          >
            <button
              type="button"
              data-testid="workspace-row-button"
              class="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              [class.px-2]="mode() === 'sidebar'"
              [class.py-1.5]="mode() === 'sidebar'"
              [class.min-h-[48px]]="mode() === 'compact'"
              [class.px-3]="mode() === 'compact'"
              [class.py-2]="mode() === 'compact'"
              [attr.aria-current]="
                i === layout.activeWorkspaceIndex() ? 'true' : null
              "
              [title]="folder.path"
              (click)="onSelectWorkspace(i)"
            >
              <lucide-angular
                [img]="FolderOpenIcon"
                class="w-3.5 h-3.5 flex-shrink-0"
                [class.text-primary]="i === layout.activeWorkspaceIndex()"
                [class.opacity-50]="i !== layout.activeWorkspaceIndex()"
                aria-hidden="true"
              />
              <span class="text-[13px] font-medium truncate flex-1">{{
                folder.name
              }}</span>
              @if (liveness.liveWorkspaces().has(folder.path)) {
                <span
                  class="w-1.5 h-1.5 rounded-full bg-primary animate-pulse flex-shrink-0"
                  [attr.data-test]="'workspace-sidebar-liveness-dot'"
                  title="Session running"
                ></span>
              }
            </button>

            @if (mode() === 'compact') {
              <div class="relative shrink-0">
                <button
                  type="button"
                  ptahIconButton
                  [label]="'Workspace actions for ' + folder.name"
                  variant="ghost"
                  size="lg"
                  class="min-w-[44px] min-h-[44px]"
                  data-testid="workspace-row-menu-trigger"
                  [attr.data-workspace-path]="folder.path"
                  aria-haspopup="menu"
                  [attr.aria-expanded]="openMenuPath() === folder.path"
                  (click)="toggleRowMenu($event, i)"
                >
                  <lucide-angular
                    [img]="MoreIcon"
                    class="w-4 h-4"
                    aria-hidden="true"
                  />
                </button>
                @if (openMenuPath() === folder.path) {
                  <div
                    role="menu"
                    class="surface-3 absolute right-0 top-full z-20 mt-1 min-w-[11rem] rounded-lg border border-surface-border p-1 shadow-lg"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      ptahButton
                      variant="ghost"
                      tone="danger"
                      align="row"
                      class="w-full min-h-[44px] justify-start gap-2 px-3"
                      data-testid="workspace-row-remove-menuitem"
                      (click)="onRemoveFolder($event, i)"
                    >
                      <lucide-angular
                        [img]="XIcon"
                        class="w-4 h-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span>Remove workspace</span>
                    </button>
                  </div>
                }
              </div>
            } @else {
              <button
                ptahIconButton
                label="Remove workspace"
                variant="ghost"
                size="xs"
                density="compact"
                tone="muted-danger"
                class="remove-btn mr-1 opacity-0 transition-opacity duration-200"
                (click)="onRemoveFolder($event, i)"
              >
                <lucide-angular
                  [img]="XIcon"
                  class="w-3 h-3"
                  aria-hidden="true"
                />
              </button>
            }
          </div>
        } @empty {
          <div
            class="flex flex-col items-center justify-center py-8 text-center px-4"
          >
            <lucide-angular
              [img]="FolderOpenIcon"
              class="w-10 h-10 opacity-15 mb-2"
              aria-hidden="true"
            />
            <span class="text-xs opacity-40">No workspaces open</span>
            <span class="text-[10px] opacity-25 mt-1">
              Add a folder to get started
            </span>
          </div>
        }
      </div>

      <!-- Add folder button -->
      @if (canAddFolder()) {
        <div
          [class.mt-auto]="mode() === 'sidebar'"
          [class.px-3]="mode() === 'sidebar'"
          [class.py-3]="mode() === 'sidebar'"
          [class.border-t]="mode() === 'sidebar'"
          [class.border-surface-border]="mode() === 'sidebar'"
          [class.pt-2]="mode() === 'compact'"
        >
          <button
            ptahButton
            variant="ghost"
            [size]="mode() === 'compact' ? 'lg' : 'sm'"
            [density]="mode() === 'compact' ? 'default' : 'compact'"
            align="start"
            class="w-full gap-2 text-base-content-muted hover:text-base-content"
            [class.min-h-[44px]]="mode() === 'compact'"
            (click)="onAddFolder()"
            aria-label="Add workspace folder"
          >
            <lucide-angular
              [img]="FolderPlusIcon"
              class="w-4 h-4"
              aria-hidden="true"
            />
            <span class="text-xs">Add Folder</span>
          </button>
        </div>
      }
      @if (mode() === 'sidebar') {
        <div class="px-3 pb-3">
          <ptah-mcp-servers-card />
        </div>
        @if (isDevInstance()) {
          <!-- Dev instance only (electron:serve): link to the design-system gallery. -->
          <div class="px-3 pb-3">
            <button
              ptahButton
              variant="ghost"
              size="sm"
              density="compact"
              align="start"
              class="w-full"
              data-testid="workspace-sidebar-ui-gallery-link"
              (click)="openUiGallery()"
            >
              <span class="text-xs">UI gallery</span>
            </button>
          </div>
        }
      }
    </div>
  `,
})
export class WorkspaceSidebarComponent {
  protected readonly layout = inject(ElectronLayoutService);
  protected readonly liveness = inject(SessionLivenessRegistry);
  private readonly vscode = inject(VSCodeService);
  private readonly router = inject(Router);
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private interactionGeneration = 0;
  private destroyed = false;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.interactionGeneration += 1;
    });
  }

  /** True only in the unpackaged Electron dev instance. Hidden by default. */
  protected readonly isDevInstance = computed(
    () => this.vscode.config().isDevInstance === true,
  );
  protected readonly canAddFolder = computed(() =>
    typeof this.vscode.isAvailableRemotely === 'function'
      ? this.vscode.isAvailableRemotely('workspace:addFolder')
      : true,
  );

  /** Sidebar width in pixels (controlled by parent via resize handle) */
  readonly width = input<number>(220);
  /** 'sidebar' for desktop docked panel, 'compact' for mobile navigation drawer. */
  readonly mode = input<'sidebar' | 'compact'>('sidebar');
  readonly workspaceSelected = output<number>();

  protected readonly openMenuPath = signal<string | null>(null);
  readonly FolderOpenIcon = FolderOpen;
  readonly FolderPlusIcon = FolderPlus;
  readonly MoreIcon = MoreVertical;
  readonly XIcon = X;

  openUiGallery(): void {
    void this.router.navigateByUrl('/ui-gallery');
  }

  protected onAddFolder(): void {
    this.interactionGeneration += 1;
    this.openMenuPath.set(null);
    void this.layout.addFolder();
  }

  protected onSelectWorkspace(index: number): void {
    this.interactionGeneration += 1;
    this.openMenuPath.set(null);
    this.layout.switchWorkspace(index);
    this.workspaceSelected.emit(index);
  }

  protected toggleRowMenu(event: Event, index: number): void {
    event.stopPropagation();
    const generation = ++this.interactionGeneration;
    const folderPath = this.layout.workspaceFolders()[index]?.path ?? null;
    const opening = folderPath !== null && this.openMenuPath() !== folderPath;
    this.openMenuPath.set(opening ? folderPath : null);
    if (opening && !this.destroyed) {
      afterNextRender(
        () => {
          if (
            this.destroyed ||
            generation !== this.interactionGeneration ||
            this.openMenuPath() !== folderPath
          ) {
            return;
          }
          this.hostRef.nativeElement
            .querySelector<HTMLElement>(
              '[data-testid="workspace-row-remove-menuitem"]',
            )
            ?.focus();
        },
        { injector: this.injector },
      );
    }
  }

  protected onEscape(event: Event): void {
    const openPath = this.openMenuPath();
    if (openPath === null) return;
    event.preventDefault();
    event.stopPropagation();
    this.closeRowMenu(openPath, true);
  }

  protected closeRowMenu(folderPath: string, restoreFocus = false): void {
    this.interactionGeneration += 1;
    this.openMenuPath.set(null);
    if (!restoreFocus) return;
    this.findRowMenuTrigger(folderPath)?.focus();
  }

  protected onDocumentClick(event: Event): void {
    const openPath = this.openMenuPath();
    if (openPath === null) return;
    const target = event.target;
    if (!(target instanceof Node)) {
      this.interactionGeneration += 1;
      this.openMenuPath.set(null);
      return;
    }
    const menu = this.hostRef.nativeElement.querySelector('[role="menu"]');
    const activeTrigger = this.findRowMenuTrigger(openPath);
    if (!menu?.contains(target) && !activeTrigger?.contains(target)) {
      this.interactionGeneration += 1;
      this.openMenuPath.set(null);
    }
  }

  async onRemoveFolder(event: Event, index: number): Promise<void> {
    event.stopPropagation();
    const generation = ++this.interactionGeneration;
    const folderPath = this.layout.workspaceFolders()[index]?.path ?? null;
    const fromMenu = folderPath !== null && this.openMenuPath() === folderPath;
    this.openMenuPath.set(null);
    let removed: boolean;
    try {
      removed = Boolean(await this.layout.removeFolder(index));
    } catch {
      removed = false;
    }
    if (
      this.destroyed ||
      !fromMenu ||
      generation !== this.interactionGeneration
    ) {
      return;
    }
    if (!removed) {
      if (this.shouldRestoreRemovalFocus(folderPath)) {
        this.focusTriggerForRemovalFailure(folderPath, index);
      }
      return;
    }
    afterNextRender(
      () => {
        if (
          this.destroyed ||
          generation !== this.interactionGeneration ||
          !this.hostRef.nativeElement.isConnected ||
          !this.shouldRestoreRemovalFocus(folderPath)
        ) {
          return;
        }
        const rows =
          this.hostRef.nativeElement.querySelectorAll<HTMLButtonElement>(
            '[data-testid="workspace-row-button"]',
          );
        if (rows.length > 0) {
          rows[Math.min(index, rows.length - 1)]?.focus();
          return;
        }
        const addBtn =
          this.hostRef.nativeElement.querySelector<HTMLButtonElement>(
            '[aria-label="Add workspace folder"]',
          );
        if (addBtn) {
          addBtn.focus();
          return;
        }
        const doc = this.hostRef.nativeElement.ownerDocument;
        const active = doc.activeElement;
        if (
          !active ||
          active === doc.body ||
          active === doc.documentElement ||
          !active.isConnected
        ) {
          this.hostRef.nativeElement
            .closest<HTMLElement>(
              '[role="dialog"], [data-testid="native-drawer-panel"]',
            )
            ?.querySelector<HTMLElement>(
              '[data-testid^="nav-surface-"], [data-testid="native-drawer-close"], button:not(:disabled)',
            )
            ?.focus();
        }
      },
      { injector: this.injector },
    );
  }

  private shouldRestoreRemovalFocus(folderPath: string | null): boolean {
    const doc = this.hostRef.nativeElement.ownerDocument;
    const active = doc.activeElement;
    if (
      !active ||
      active === doc.body ||
      active === doc.documentElement ||
      !active.isConnected
    ) {
      return true;
    }
    if (
      active.closest('[role="menu"]') !== null &&
      this.hostRef.nativeElement.contains(active)
    ) {
      return true;
    }
    if (folderPath !== null) {
      const trigger = this.findRowMenuTrigger(folderPath);
      const row = trigger?.closest('.sidebar-item') ?? null;
      if (trigger === active || row?.contains(active)) {
        return true;
      }
    }
    return false;
  }

  private findRowMenuTrigger(folderPath: string): HTMLButtonElement | null {
    const triggers = Array.from(
      this.hostRef.nativeElement.querySelectorAll<HTMLButtonElement>(
        '[data-testid="workspace-row-menu-trigger"]',
      ),
    );
    return (
      triggers.find((t) => t.dataset['workspacePath'] === folderPath) ?? null
    );
  }

  private focusTriggerForRemovalFailure(
    folderPath: string | null,
    fallbackIndex: number,
  ): void {
    if (folderPath !== null) {
      this.findRowMenuTrigger(folderPath)?.focus();
      return;
    }
    const triggers =
      this.hostRef.nativeElement.querySelectorAll<HTMLButtonElement>(
        '[data-testid="workspace-row-menu-trigger"]',
      );
    triggers[fallbackIndex]?.focus();
  }
}
