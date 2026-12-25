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
                  aria-haspopup="menu"
                  [attr.aria-expanded]="openMenuIndex() === i"
                  (click)="toggleRowMenu($event, i)"
                >
                  <lucide-angular
                    [img]="MoreIcon"
                    class="w-4 h-4"
                    aria-hidden="true"
                  />
                </button>
                @if (openMenuIndex() === i) {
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
            (click)="layout.addFolder()"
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

  protected readonly openMenuIndex = signal<number | null>(null);
  readonly FolderOpenIcon = FolderOpen;
  readonly FolderPlusIcon = FolderPlus;
  readonly MoreIcon = MoreVertical;
  readonly XIcon = X;

  openUiGallery(): void {
    void this.router.navigateByUrl('/ui-gallery');
  }

  protected onSelectWorkspace(index: number): void {
    this.openMenuIndex.set(null);
    this.layout.switchWorkspace(index);
    this.workspaceSelected.emit(index);
  }

  protected toggleRowMenu(event: Event, index: number): void {
    event.stopPropagation();
    const opening = this.openMenuIndex() !== index;
    this.openMenuIndex.set(opening ? index : null);
    if (opening) {
      afterNextRender(
        () => {
          if (this.openMenuIndex() !== index) return;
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
    const openIndex = this.openMenuIndex();
    if (openIndex === null) return;
    event.preventDefault();
    event.stopPropagation();
    this.closeRowMenu(openIndex, true);
  }

  protected closeRowMenu(index: number, restoreFocus = false): void {
    this.openMenuIndex.set(null);
    if (!restoreFocus) return;
    const triggers =
      this.hostRef.nativeElement.querySelectorAll<HTMLButtonElement>(
        '[data-testid="workspace-row-menu-trigger"]',
      );
    triggers[index]?.focus();
  }

  protected onDocumentClick(event: Event): void {
    const openIndex = this.openMenuIndex();
    if (openIndex === null) return;
    const target = event.target;
    if (!(target instanceof Node)) {
      this.openMenuIndex.set(null);
      return;
    }
    const menu = this.hostRef.nativeElement.querySelector('[role="menu"]');
    const triggers = this.hostRef.nativeElement.querySelectorAll(
      '[data-testid="workspace-row-menu-trigger"]',
    );
    const activeTrigger = triggers[openIndex] ?? null;
    if (!menu?.contains(target) && !activeTrigger?.contains(target)) {
      this.openMenuIndex.set(null);
    }
  }

  onRemoveFolder(event: Event, index: number): void {
    event.stopPropagation();
    this.openMenuIndex.set(null);
    void this.layout.removeFolder(index);
  }
}
