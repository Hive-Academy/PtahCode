import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { ProjectStateStore } from '../state/project-state.store';
import { ProjectPageComponent } from './project-page.component';
import { waitingCount } from './waiting-count';

/** At this width of the host or more, the page and the chat sit side by side. */
export const TWO_PANE_MIN_PX = 900;

type HostTab = 'page' | 'chat';

const TAB_ORDER: readonly HostTab[] = ['page', 'chat'];

let nextHostId = 0;

/**
 * Puts the project page next to the chat of a wizard tab. The chat is the
 * projected content: it stays mounted, and below `TWO_PANE_MIN_PX` the
 * inactive pane is only hidden, so a running turn and the composer text
 * survive a switch of tab. Wide, both panes show (chat 40 percent, at least
 * 360px). Narrow, a tablist switches between "Page" and "Chat"; the Chat tab
 * says in text how many things wait for the user.
 *
 * Without a tab (or a folder for it) the page pane renders nothing and the
 * chat stays as it was.
 */
@Component({
  selector: 'ptah-project-page-host',
  standalone: true,
  imports: [ProjectPageComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full min-h-0' },
  template: `
    <div #root class="host" [class.host-tabbed]="narrow() && located() !== null" data-testid="page-host">
      @if (located(); as place) {
        @if (narrow()) {
          <div
            class="host-tabs"
            role="tablist"
            aria-label="Project page and chat"
          >
            @for (name of tabNames; track name) {
              <button
                type="button"
                role="tab"
                class="host-tab"
                [id]="tabElementId(name)"
                [attr.aria-selected]="tab() === name"
                [attr.aria-controls]="panelId(name)"
                [attr.tabindex]="tab() === name ? 0 : -1"
                [attr.data-tab]="name"
                (click)="select(name)"
                (keydown)="onTabKeydown($event)"
              >
                {{ name === 'page' ? 'Page' : 'Chat' }}
                @if (name === 'chat' && waiting() > 0) {
                  <span class="host-count" data-testid="chat-waiting">
                    {{ waiting() }} waiting
                  </span>
                }
              </button>
            }
          </div>
        }
        <div
          class="pane pane-page"
          [id]="panelId('page')"
          [hidden]="narrow() && tab() !== 'page'"
          [attr.role]="narrow() ? 'tabpanel' : null"
          [attr.aria-labelledby]="narrow() ? tabElementId('page') : null"
          data-testid="pane-page"
        >
          <ptah-project-page
            [tabId]="tabId()"
            [workspaceRoot]="place.workspacePath"
            (focusComposer)="onFocusComposer()"
          />
        </div>
      }
      <div
        class="pane pane-chat"
        [id]="panelId('chat')"
        [hidden]="located() !== null && narrow() && tab() !== 'chat'"
        [attr.role]="narrow() && located() !== null ? 'tabpanel' : null"
        [attr.aria-labelledby]="narrow() && located() !== null ? tabElementId('chat') : null"
        data-testid="pane-chat"
      >
        <ng-content />
      </div>
    </div>
  `,
  styles: `
    :host {
      container-type: inline-size;
      container-name: project-page-host;
    }
    .host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
      height: 100%;
      min-height: 0;
      /* Clip anything that sticks out. Without it, a section jump also scrolls the
         box outside the page and leaves a gap at the bottom of the window. */
      position: relative;
      overflow: clip;
    }
    .host-tabbed {
      grid-template-rows: auto minmax(0, 1fr);
    }
    .pane {
      min-width: 0;
      min-height: 0;
    }
    .pane[hidden] {
      display: none;
    }
    /* The page scrolls inside its own pane; the tab bar is a separate row. */
    .pane-page {
      overflow-x: hidden;
      overflow-y: auto;
    }
    .pane-chat {
      overflow: hidden;
    }
    /* Sticky as a second guard: the bar stays in view even if an outer box scrolls. */
    .host-tabs {
      position: sticky;
      top: 0;
      z-index: 2;
      display: flex;
      gap: 0.25rem;
      padding: 0.25rem var(--np-space-group, 0.5rem) 0;
      border-bottom: 1px solid oklch(var(--bc) / 0.15);
      background: oklch(var(--b1));
    }
    .host-tab {
      min-height: 2.25rem;
      padding: 0 0.9rem;
      border: 0;
      border-bottom: 3px solid transparent;
      background: none;
      color: oklch(var(--bc));
      font: inherit;
      font-size: var(--np-text-body, 0.8125rem);
      font-weight: 600;
      cursor: pointer;
    }
    .host-tab[aria-selected='true'] {
      border-bottom-color: oklch(var(--p));
    }
    .host-tab:focus-visible {
      outline: var(--ptah-focus-ring-width, 2px) solid
        var(--ptah-focus-ring-color, currentColor);
      outline-offset: -2px;
    }
    .host-count {
      margin-left: 0.4rem;
      font-size: var(--np-text-meta, 0.75rem);
      font-weight: 500;
      color: var(--state-ink-need, oklch(var(--wa)));
    }
    /* Keep this width equal to TWO_PANE_MIN_PX. */
    @container project-page-host (min-width: 900px) {
      .host {
        grid-template-columns: minmax(0, 1fr) minmax(360px, 40%);
      }
      .pane-chat {
        border-left: 1px solid oklch(var(--bc) / 0.15);
      }
    }
  `,
})
export class ProjectPageHostComponent {
  /** The wizard tab. */
  public readonly tabId = input.required<string>();

  private readonly tabs = inject(TabManagerService);
  private readonly store = inject(ProjectStateStore);
  private readonly outbox = inject(ProjectOutboxService);
  private readonly injector = inject(Injector);
  private readonly root = viewChild<ElementRef<HTMLElement>>('root');
  private readonly hostId = `ptah-page-host-${++nextHostId}`;

  protected readonly tabNames = TAB_ORDER;
  protected readonly tab = signal<HostTab>('page');
  protected readonly narrow = signal(false);

  /** The tab and the folder it works in; `null` when either is missing. */
  protected readonly located = computed(() => {
    const found = this.tabs.findTabByIdAcrossWorkspaces(this.tabId());
    if (!found || !found.workspacePath) return null;
    return { workspacePath: found.workspacePath };
  });

  private readonly viewSignal = computed(() => {
    const place = this.located();
    if (!place) return null;
    const key = this.store.rootKeyOf(place.workspacePath);
    // Loading the stored record writes a signal, which a computed may not do.
    return untracked(() => this.outbox.viewFor(key));
  });
  protected readonly waiting = computed(() =>
    waitingCount(this.viewSignal()?.() ?? null),
  );

  public constructor() {
    // One observer on the host, released with it.
    effect((onCleanup) => {
      const element = this.root()?.nativeElement;
      if (!element || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? element.clientWidth;
        this.narrow.set(width > 0 && width < TWO_PANE_MIN_PX);
      });
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });
  }

  protected tabElementId(name: HostTab): string {
    return `${this.hostId}-tab-${name}`;
  }

  protected panelId(name: HostTab): string {
    return `${this.hostId}-panel-${name}`;
  }

  protected select(name: HostTab): void {
    this.tab.set(name);
  }

  protected onTabKeydown(event: KeyboardEvent): void {
    const index = TAB_ORDER.indexOf(this.tab());
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % TAB_ORDER.length;
        break;
      case 'ArrowLeft':
        next = (index - 1 + TAB_ORDER.length) % TAB_ORDER.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = TAB_ORDER.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const name = TAB_ORDER[next];
    this.tab.set(name);
    afterNextRender(
      () => this.element(`[data-tab="${name}"]`)?.focus(),
      { injector: this.injector },
    );
  }

  /**
   * Text was put in the chat box. Narrow, show the Chat tab first; the box is
   * hidden until the next render. Then focus it.
   */
  protected onFocusComposer(): void {
    if (!this.narrow()) {
      this.focusComposer();
      return;
    }
    this.tab.set('chat');
    afterNextRender(() => this.focusComposer(), { injector: this.injector });
  }

  private focusComposer(): void {
    this.element('ptah-session-embed ptah-chat-input textarea')?.focus();
  }

  private element(selector: string): HTMLElement | null {
    return this.root()?.nativeElement.querySelector<HTMLElement>(selector) ?? null;
  }
}
