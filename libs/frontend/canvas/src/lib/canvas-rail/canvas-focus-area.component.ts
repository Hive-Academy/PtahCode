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
        @if (showDetailsOpener()) {
          <div
            class="flex shrink-0 justify-end border-b border-surface-border px-2"
          >
            <button
              #detailsTrigger
              type="button"
              data-details-trigger
              class="min-h-11 min-w-11 rounded px-3 text-sm text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              (click)="toggleDetailsRequested.emit(detailsTrigger)"
            >
              Session details
            </button>
          </div>
        }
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
          class="block"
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
  readonly showDetailsOpener = input(false);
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
