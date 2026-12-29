import { PortalModule } from '@angular/cdk/portal';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  ViewEncapsulation,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { SessionLivenessRegistry } from '@ptah-extension/chat-state';
import {
  AppStateManager,
  ElectronLayoutService,
  NavigationDrawerService,
  VSCodeService,
  type ViewType,
} from '@ptah-extension/core';
import { MachinesStore } from '@ptah-extension/machines-ui/services';
import {
  NativeDrawerComponent,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  LucideAngularModule,
  X,
} from 'lucide-angular';
import { WorkspaceSidebarComponent } from '../../organisms/workspace-sidebar.component';
import { NavigationDrawerSurfacesComponent } from './navigation-drawer-surfaces.component';

@Component({
  selector: 'ptah-navigation-drawer',
  standalone: true,
  imports: [
    LucideAngularModule,
    NativeDrawerComponent,
    NavigationDrawerSurfacesComponent,
    PortalModule,
    PtahIconButtonDirective,
    WorkspaceSidebarComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styles: `
    .ptah-drawer-panel.ptah-nav-drawer-safe {
      padding-top: env(safe-area-inset-top);
      padding-bottom: env(safe-area-inset-bottom);
      padding-left: env(safe-area-inset-left);
    }

    .ptah-drawer-panel.ptah-nav-drawer-safe
      [data-testid='native-drawer-close'] {
      min-width: 44px;
      min-height: 44px;
    }

    @media (min-width: 640px) and (max-width: 1023.98px) and (max-height: 499.98px) {
      .ptah-drawer-panel.ptah-nav-drawer-safe [drawer-footer] {
        overflow-x: auto;
      }
      .ptah-drawer-panel.ptah-nav-drawer-safe
        [data-testid='nav-surfaces-grid'] {
        display: flex;
        width: max-content;
      }
      .ptah-drawer-panel.ptah-nav-drawer-safe
        [data-testid='nav-surfaces-grid']
        > button {
        min-width: 44px;
        min-height: 44px;
      }
    }
  `,
  template: `
    <ptah-native-drawer
      [isOpen]="drawerService.isOpen()"
      side="left"
      widthClass="w-[min(88vw,360px)] max-w-full ptah-nav-drawer-safe"
      ariaLabel="Navigation"
      (opened)="onDrawerOpened()"
      (closed)="onDrawerClosed()"
    >
      <div drawer-header class="flex min-h-[44px] items-center">
        <h2 class="text-sm font-semibold text-base-content">Navigation</h2>
      </div>

      <div id="ptah-navigation-drawer" class="flex flex-col gap-3">
        @if (layout.workspaceFolders().length > 0 || canAddFolder()) {
          <section aria-label="Workspace">
            <button
              #workspaceSwitcherBtn
              type="button"
              data-testid="drawer-workspace-switcher"
              class="flex min-h-[48px] w-full items-center gap-2 rounded-lg border border-surface-border bg-surface-2/60 px-3 py-2 text-left transition-colors hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              [attr.aria-expanded]="workspacesExpanded()"
              (click)="toggleWorkspaces()"
            >
              <lucide-angular
                [img]="
                  workspacesExpanded() ? ChevronDownIcon : ChevronRightIcon
                "
                class="h-4 w-4 shrink-0 text-base-content-muted"
                aria-hidden="true"
              />
              <span
                class="min-w-0 flex-1 truncate text-sm font-medium text-base-content"
                >{{ activeWorkspaceName() }}</span
              >
              @if (activeWorkspaceLive()) {
                <span
                  class="h-2 w-2 shrink-0 rounded-full bg-primary animate-pulse"
                  title="Session running"
                  aria-label="Session running"
                ></span>
              }
            </button>

            @if (workspacesExpanded()) {
              <div
                class="mt-1.5 rounded-lg border border-surface-border bg-surface-1/50 p-1.5"
              >
                <ptah-workspace-sidebar
                  mode="compact"
                  (workspaceSelected)="onWorkspaceSelected()"
                />
              </div>
            }

            @if (workspaceSwitchError(); as switchError) {
              <div
                role="alert"
                data-testid="drawer-workspace-switch-error"
                class="mt-1.5 flex items-center gap-2 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-xs text-error"
              >
                <lucide-angular
                  [img]="AlertTriangleIcon"
                  class="h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1">{{ switchError }}</span>
                <button
                  type="button"
                  ptahIconButton
                  size="sm"
                  label="Dismiss workspace switch error"
                  class="min-h-[44px] min-w-[44px] shrink-0"
                  data-testid="drawer-workspace-switch-error-dismiss"
                  (click)="dismissWorkspaceSwitchError()"
                >
                  <lucide-angular
                    [img]="CloseIcon"
                    class="h-3.5 w-3.5"
                    aria-hidden="true"
                  />
                </button>
              </div>
            }
          </section>
        }

        @if (layout.hasWorkspaceFolders()) {
          <section aria-label="Sessions">
            @if (drawerService.sessionListPortal(); as portal) {
              <ng-template [cdkPortalOutlet]="portal" />
            } @else {
              <p
                class="rounded-lg border border-dashed border-surface-border px-3 py-4 text-center text-xs text-base-content-muted"
                data-testid="drawer-sessions-placeholder"
              >
                No sessions to display
              </p>
            }
          </section>
        }
      </div>

      @if (showSurfaces()) {
        <div drawer-footer class="border-t border-surface-border px-3 py-2">
          <ptah-navigation-drawer-surfaces
            [hasWorkspaceFolders]="layout.hasWorkspaceFolders()"
            [currentView]="appState.currentView()"
            [pendingApprovals]="machines.pendingApprovalCount()"
            (surfaceSelected)="onSurfaceSelected($event)"
          />
        </div>
      }
    </ptah-native-drawer>
  `,
})
export class NavigationDrawerComponent {
  protected readonly drawerService = inject(NavigationDrawerService);
  protected readonly layout = inject(ElectronLayoutService);
  protected readonly appState = inject(AppStateManager);
  protected readonly machines = inject(MachinesStore);
  private readonly liveness = inject(SessionLivenessRegistry);
  private readonly vscode = inject(VSCodeService);

  readonly showSurfaces = input(true);
  readonly surfaceSelected = output<ViewType>();

  protected readonly workspacesExpanded = signal(false);
  protected readonly AlertTriangleIcon = AlertTriangle;
  protected readonly ChevronDownIcon = ChevronDown;
  protected readonly ChevronRightIcon = ChevronRight;
  protected readonly CloseIcon = X;

  private readonly drawer = viewChild(NativeDrawerComponent);
  private readonly workspaceSwitcherBtn = viewChild<ElementRef<HTMLElement>>(
    'workspaceSwitcherBtn',
  );

  protected readonly workspaceSwitchError = computed(
    () => this.layout.workspaceSwitchError?.() ?? null,
  );

  protected readonly canAddFolder = computed(() =>
    typeof this.vscode.isAvailableRemotely === 'function'
      ? this.vscode.isAvailableRemotely('workspace:addFolder')
      : true,
  );

  protected readonly activeWorkspaceName = computed(
    () => this.layout.activeWorkspace()?.name ?? 'No workspace',
  );

  protected readonly activeWorkspaceLive = computed(() => {
    const activePath = this.layout.activeWorkspace()?.path;
    return activePath ? this.liveness.liveWorkspaces().has(activePath) : false;
  });

  protected toggleWorkspaces(): void {
    this.workspacesExpanded.update((open) => !open);
  }

  protected onWorkspaceSelected(): void {
    this.workspacesExpanded.set(false);
    this.drawerService.close();
  }

  protected onSurfaceSelected(surface: ViewType): void {
    this.surfaceSelected.emit(surface);
    this.drawerService.close();
  }

  protected dismissWorkspaceSwitchError(): void {
    this.layout.clearWorkspaceSwitchError?.();
  }

  protected onDrawerOpened(): void {
    const panel = this.drawer()?.panel()?.nativeElement;
    if (this.drawerService.sessionListPortal() && panel) {
      const activeSession = panel.querySelector<HTMLElement>(
        '[data-active-session="true"], [aria-current="true"]',
      );
      if (activeSession && !activeSession.closest('[hidden]')) {
        activeSession.focus();
        return;
      }
    }
    const switcher = this.workspaceSwitcherBtn()?.nativeElement;
    if (switcher) {
      switcher.focus();
      return;
    }
    const firstTile = panel?.querySelector<HTMLElement>(
      '[data-testid^="nav-surface-"]',
    );
    firstTile?.focus();
  }

  protected onDrawerClosed(): void {
    this.workspacesExpanded.set(false);
    this.drawerService.close();
  }
}
