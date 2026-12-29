import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { type ViewType } from '@ptah-extension/core';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import {
  AppWindow,
  BarChart3,
  Bot,
  ClipboardList,
  GitPullRequest,
  LayoutGrid,
  LucideAngularModule,
  type LucideIconData,
  Mic,
  Server,
} from 'lucide-angular';

interface SurfaceTile {
  readonly id: ViewType;
  readonly label: string;
  readonly icon: LucideIconData;
  readonly requiresFolder: boolean;
}

const SURFACE_TILES: readonly SurfaceTile[] = [
  { id: 'chat', label: 'Chat', icon: LayoutGrid, requiresFolder: true },
  { id: 'command-center', label: 'Voice', icon: Mic, requiresFolder: true },
  { id: 'tasks', label: 'Tasks', icon: ClipboardList, requiresFolder: true },
  {
    id: 'review-runs',
    label: 'Reviews',
    icon: GitPullRequest,
    requiresFolder: true,
  },
  { id: 'apps', label: 'Apps', icon: AppWindow, requiresFolder: true },
  { id: 'bots', label: 'Bots', icon: Bot, requiresFolder: false },
  { id: 'machines', label: 'Machines', icon: Server, requiresFolder: false },
  {
    id: 'analytics',
    label: 'Analytics',
    icon: BarChart3,
    requiresFolder: true,
  },
];

@Component({
  selector: 'ptah-navigation-drawer-surfaces',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav aria-label="Surfaces">
      <div
        class="grid grid-cols-4 gap-1.5"
        data-testid="nav-surfaces-grid"
      >
        @for (tile of visibleTiles(); track tile.id) {
          @let active = currentView() === tile.id;
          <button
            type="button"
            class="relative flex min-h-[56px] min-w-0 flex-col items-center justify-center gap-1 rounded-lg border px-1 py-2 text-[11px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            [class.border-primary/30]="active"
            [class.bg-primary/15]="active"
            [class.text-primary]="active"
            [class.border-transparent]="!active"
            [class.bg-surface-2/60]="!active"
            [class.text-base-content]="!active"
            [class.hover:bg-surface-2]="!active"
            [attr.data-testid]="'nav-surface-' + tile.id"
            [attr.aria-current]="active ? 'page' : null"
            [attr.aria-label]="tile.id === 'machines' ? machinesLabel() : tile.label"
            (click)="surfaceSelected.emit(tile.id)"
          >
            <lucide-angular
              [img]="tile.icon"
              class="h-4 w-4 shrink-0"
              aria-hidden="true"
            />
            <span class="max-w-full truncate leading-tight">{{
              tile.label
            }}</span>
            @if (tile.id === 'machines' && pendingApprovals() > 0) {
              <span
                ptahBadge
                tone="warn"
                size="xs"
                count
                class="absolute right-1 top-1"
                data-testid="drawer-machines-approvals"
                aria-hidden="true"
                >{{ pendingApprovals() }}</span
              >
            }
          </button>
        }
      </div>
    </nav>
  `,
})
export class NavigationDrawerSurfacesComponent {
  readonly hasWorkspaceFolders = input(true);
  readonly currentView = input<ViewType>('chat');
  readonly pendingApprovals = input(0);
  readonly surfaceSelected = output<ViewType>();

  protected readonly visibleTiles = computed(() => {
    const hasFolders = this.hasWorkspaceFolders();
    return SURFACE_TILES.filter((tile) => hasFolders || !tile.requiresFolder);
  });

  protected readonly machinesLabel = computed(() => {
    const pending = this.pendingApprovals();
    if (pending === 0) return 'Machines';
    return `Machines, ${pending} ${pending === 1 ? 'approval' : 'approvals'} waiting`;
  });
}
