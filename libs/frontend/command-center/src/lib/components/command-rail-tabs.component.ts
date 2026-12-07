import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  input,
  output,
  viewChildren,
} from '@angular/core';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import {
  Activity,
  ChartColumn,
  LucideAngularModule,
  Sparkle,
  Users,
} from 'lucide-angular';
import type { LucideIconData } from 'lucide-angular';

export type CommandRailTab = 'live' | 'work' | 'stats' | 'display';

interface RailTabModel {
  readonly key: CommandRailTab;
  readonly label: string;
  readonly icon: LucideIconData;
}

export const COMMAND_RAIL_TABS: readonly RailTabModel[] = [
  { key: 'live', label: 'Live', icon: Activity },
  { key: 'work', label: 'Work', icon: Users },
  { key: 'stats', label: 'Stats', icon: ChartColumn },
  { key: 'display', label: 'Display', icon: Sparkle },
];

/** A tab's count badge: Live counts waiting requests (`warn`), Work its agents, Display its items. */
interface RailTabCount {
  readonly value: number;
  readonly tone: 'neutral' | 'warn';
  readonly spoken: string;
}

export function railTabId(key: CommandRailTab): string {
  return `command-rail-tab-${key}`;
}

export function railPanelId(key: CommandRailTab): string {
  return `command-rail-panel-${key}`;
}

/**
 * WAI-ARIA tablist for the Command Center rail: roving tabindex, arrow keys
 * move and activate, Home/End jump. It stays hand-written rather than
 * `ptah-native-tab-group` because that component renders one tabpanel directly
 * under the strip, while the rail keeps its tabs outside the scroll region and
 * a separate, always-mounted Live panel (DQ-03). The selected tab is a 2px
 * underline in the "you" ink with no fill or glow (dock/header spec §2.2), so
 * nothing spills past the 40px bar; the hairline under the bar is the page's
 * `.rail-tabs` border. Counts are `ptahBadge`s; Live's turns `warn` while a
 * request waits for the user.
 */
@Component({
  selector: 'ptah-command-rail-tabs',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  // Tabs share the width equally but never shrink below their content, so a short label is
  // never truncated next to its count badge (VR-02). At or below 336px of strip the icons drop
  // so all tabs still fit: the 344px rail minimum less its 12px inline padding leaves ~320px.
  styles: `
    :host { container-type: inline-size; }
    @container (max-width: 336px) {
      .tab-icon { display: none; }
    }
    [role='tab'] {
      min-height: 40px;
      border-bottom: 2px solid transparent;
    }
    [role='tab']:hover {
      color: oklch(var(--bc));
    }
    [role='tab'][aria-selected='true'] {
      border-bottom-color: var(--ptah-state-you, oklch(var(--s)));
    }
  `,
  template: `
    <div
      role="tablist"
      aria-label="Selected agent views"
      class="flex min-w-0 items-stretch gap-1"
    >
      @for (tab of tabs; track tab.key) {
        <button
          #tabButton
          type="button"
          role="tab"
          data-glass-focus
          class="inline-flex min-w-max flex-1 items-center justify-center gap-1 bg-transparent px-1 text-ptah-label font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-base-content"
          [id]="tabId(tab.key)"
          [attr.aria-selected]="active() === tab.key"
          [attr.aria-controls]="controlsPanel(tab.key) ? panelId(tab.key) : null"
          [attr.tabindex]="active() === tab.key ? 0 : -1"
          [class.text-base-content]="active() === tab.key"
          [class.text-base-content-muted]="active() !== tab.key"
          [attr.data-testid]="'rail-tab-' + tab.key"
          [attr.aria-label]="ariaLabel(tab)"
          (click)="activeChange.emit(tab.key)"
          (keydown)="onKeydown($event, tab.key)"
        >
          <lucide-angular
            [img]="tab.icon"
            class="tab-icon h-3.5 w-3.5 shrink-0"
            aria-hidden="true"
          />
          <span class="tab-label whitespace-nowrap">{{ tab.label }}</span>
          @if (count(tab.key); as badge) {
            <span
              ptahBadge
              count
              size="xs"
              class="tab-badge"
              [tone]="badge.tone"
              [attr.data-test]="'rail-tab-count-' + tab.key"
              aria-hidden="true"
              >{{ badge.value }}</span
            >
          }
        </button>
      }
    </div>
  `,
})
export class CommandRailTabsComponent {
  public readonly active = input<CommandRailTab>('live');
  public readonly displayCount = input(0);
  /** What the Display count counts, for its accessible name ("Display, 2 new"). */
  public readonly displayCountUnit = input<'new' | 'items'>('items');
  /** Requests (questions, approvals) waiting for the user; tints the Live count `warn`. */
  public readonly waitingCount = input(0);
  /** Delegated agents on the stage, counted on the Work tab. */
  public readonly workCount = input(0);
  public readonly activeChange = output<CommandRailTab>();

  protected readonly tabs = COMMAND_RAIL_TABS;
  protected readonly tabId = railTabId;
  protected readonly panelId = railPanelId;

  protected count(key: CommandRailTab): RailTabCount | null {
    switch (key) {
      case 'live': {
        const value = this.waitingCount();
        return value > 0
          ? {
              value,
              tone: 'warn',
              spoken: `${value} ${value === 1 ? 'request' : 'requests'} waiting for you`,
            }
          : null;
      }
      case 'work': {
        const value = this.workCount();
        return value > 0
          ? {
              value,
              tone: 'neutral',
              spoken: `${value} ${value === 1 ? 'agent' : 'agents'}`,
            }
          : null;
      }
      case 'display': {
        const value = this.displayCount();
        return value > 0
          ? {
              value,
              tone: 'neutral',
              spoken: `${value} ${this.displayCountUnit()}`,
            }
          : null;
      }
      default:
        return null;
    }
  }

  /** A badged tab names its count ("Display, 2 new"); the others keep their text. */
  protected ariaLabel(tab: RailTabModel): string | null {
    const badge = this.count(tab.key);
    return badge ? `${tab.label}, ${badge.spoken}` : null;
  }

  /**
   * Only reference panels that are in the DOM: the Live panel stays mounted
   * (hidden) to keep its transcript; the others render only while active.
   */
  protected controlsPanel(key: CommandRailTab): boolean {
    return key === 'live' || key === this.active();
  }
  private readonly buttons =
    viewChildren<ElementRef<HTMLButtonElement>>('tabButton');

  protected onKeydown(event: KeyboardEvent, current: CommandRailTab): void {
    const index = this.tabs.findIndex((tab) => tab.key === current);
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (index + 1) % this.tabs.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (index - 1 + this.tabs.length) % this.tabs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = this.tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.activeChange.emit(this.tabs[next].key);
    this.buttons()[next]?.nativeElement.focus();
  }
}
