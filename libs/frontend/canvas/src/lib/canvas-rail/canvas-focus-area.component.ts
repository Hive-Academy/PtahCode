import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
} from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat';
import { VoiceOwnerService } from '@ptah-extension/chat-state';
import { SessionVoiceMarkComponent } from '@ptah-extension/chat-ui';
import { CanvasRenderMetricsService } from '../canvas-render-metrics.service';
import { CanvasDetailService } from '../canvas-detail/canvas-detail.service';
import { CanvasLaneTabsComponent } from '../canvas-detail/canvas-lane-tabs.component';
import { CanvasLaneViewComponent } from '../canvas-detail/canvas-lane-view.component';
import { CanvasFocusHeaderComponent } from './canvas-focus-header.component';

@Component({
  selector: 'ptah-canvas-focus-area',
  standalone: true,
  imports: [
    CanvasFocusHeaderComponent,
    CanvasLaneTabsComponent,
    CanvasLaneViewComponent,
    SessionVoiceMarkComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full min-h-0 min-w-0' },
  styles: [
    `
      /* Glass on (any theme): the pane's own glass shows through the whole column, from
         the title row to the composer (styles.css "Ptah chat column"). */
      :host {
        --chat-content-max-width: 1100px;
      }
      :host-context([data-theme][data-glass='on']) > section {
        background-color: transparent;
      }
    `,
  ],
  template: `
    <section
      class="group/pane relative flex h-full min-h-0 flex-col bg-base-100"
    >
      @if (focusedTabId(); as id) {
        <!-- Below 480 px the floating button looks 36 px, and a pseudo-element
             (classes on its wrapper, so the split row has none) gives it a 40 px
             hit area that reaches up and right, not left over the tabs.
             Compact only. Alone it is a 44 px row; with one pane it floats over the
             end of the lane tabs row so the header stays one row. In a split the
             pane controls own that corner, so the row stays. -->
        <div
          [class]="
            splitDisplayed()
              ? 'hidden shrink-0 justify-end border-b border-surface-border px-2 compact:flex'
              : 'absolute right-1 top-1 z-20 hidden compact:flex max-[479.98px]:[&_button]:relative max-[479.98px]:[&_button]:before:absolute max-[479.98px]:[&_button]:before:-top-1 max-[479.98px]:[&_button]:before:-right-1 max-[479.98px]:[&_button]:before:bottom-0 max-[479.98px]:[&_button]:before:left-0'
          "
        >
          <button
            #detailsTrigger
            type="button"
            data-details-trigger
            class="inline-flex min-h-11 min-w-11 items-center justify-center rounded text-sm text-base-content max-[479.98px]:min-h-9 max-[479.98px]:min-w-9 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            [class.px-3]="splitDisplayed()"
            [attr.title]="splitDisplayed() ? null : 'Session details'"
            (click)="toggleDetailsRequested.emit(detailsTrigger)"
          >
            @if (splitDisplayed()) {
              Session details
            } @else {
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="M15 3v18" />
              </svg>
              <span class="sr-only">Session details</span>
            }
          </button>
        </div>
        @if (splitDisplayed()) {
          <ptah-canvas-focus-header
            class="absolute right-2 top-2 z-20 rounded bg-base-100 opacity-0 hover:opacity-100 group-hover/pane:opacity-100 focus-within:opacity-100"
            (closeSplitRequested)="closeSplitRequested.emit(paneId())"
            (closePaneRequested)="closePaneRequested.emit(paneId())"
            (swapPanesRequested)="swapPanesRequested.emit(paneId())"
          />
          @if (voice(); as mark) {
            <!-- Always visible, left of the pane controls that show on hover. -->
            <ptah-session-voice-mark
              class="absolute right-10 compact:right-[3.75rem] top-2 z-20 h-7 items-center rounded bg-base-100 px-1.5"
              [voice]="mark"
            />
          }
        }
        <!-- In split, pr-10 keeps the chips clear of the floating pane controls (right-2, 28px). -->
        <ptah-canvas-lane-tabs
          [class]="
            splitDisplayed()
              ? 'block'
              : 'block compact:[&>[role=tablist]]:pr-12 max-[479.98px]:[&>[role=tablist]]:pr-10'
          "
          [class.pr-10]="splitDisplayed() && !voice()"
          [class.pr-20]="splitDisplayed() && voice()"
          [class.compact:pr-14]="splitDisplayed() && !voice()"
          [class.compact:pr-32]="splitDisplayed() && voice()"
          [panelId]="panelId()"
          [tabId]="id"
          [laneKey]="detail.laneKeyFor(id)"
          (laneSelected)="detail.selectLaneFor(id, $event)"
        />
        <div class="min-h-0 flex-1">
          <ptah-canvas-lane-view
            [panelId]="panelId()"
            [paneFocused]="paneFocused()"
            [splitDisplayed]="splitDisplayed()"
            [tabId]="id"
            [sessionId]="tab()?.claudeSessionId ?? null"
            [laneKey]="detail.laneKeyFor(id)"
          />
        </div>
      } @else {
        <div
          class="flex h-full items-center justify-center text-sm text-base-content-muted"
        >
          No session in focus
        </div>
      }
    </section>
  `,
})
export class CanvasFocusAreaComponent {
  readonly focusedTabId = input<string | null>(null);
  readonly paneId = input<'left' | 'right'>('left');
  readonly paneFocused = input(true);
  readonly splitDisplayed = input(false);
  readonly panelId = computed(() => `rail-${this.paneId()}-lane-panel`);
  /** Pane actions, forwarded with this pane's stable id. */
  readonly closeSplitRequested = output<'left' | 'right'>();
  readonly closePaneRequested = output<'left' | 'right'>();
  readonly swapPanesRequested = output<'left' | 'right'>();
  readonly toggleDetailsRequested = output<HTMLElement>();
  readonly tabs = inject(TabManagerService);
  readonly detail = inject(CanvasDetailService);
  private readonly metrics = inject(CanvasRenderMetricsService);
  private readonly voiceOwner = inject(VoiceOwnerService);
  protected readonly voice = computed(() =>
    this.voiceOwner.sessionVoice(this.focusedTabId() ?? ''),
  );
  readonly tab = computed(
    () =>
      this.tabs.findTabByIdAcrossWorkspaces(this.focusedTabId() ?? '')?.tab ??
      null,
  );
  private previousId: string | null = null;

  constructor() {
    effect(() => {
      const id = this.focusedTabId();
      if (id === this.previousId) return;
      if (id) {
        this.metrics.increment('liveViewMounts');
        if (this.previousId) this.metrics.increment('focusSwaps');
      }
      this.previousId = id;
    });
  }
}
