import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  signal,
  computed,
  viewChild,
} from '@angular/core';
import {
  PROJECT_PAGE_HOST_AVAILABLE,
  SessionEmbedComponent,
  usesProjectPage,
} from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import { LayoutBreakpointService } from '@ptah-extension/core';
import { ProjectPageHostComponent } from '@ptah-extension/project-page';
import { CanvasStore } from '../canvas.store';
import { CanvasDetailService } from './canvas-detail.service';
import { freezeSessionOverrides } from '../canvas-session-overrides';

@Component({
  selector: 'ptah-canvas-detail-transcript',
  standalone: true,
  imports: [NgTemplateOutlet, ProjectPageHostComponent, SessionEmbedComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class:
      'block h-full min-h-0 relative compact:w-full compact:min-w-0 medium:min-w-0',
    tabindex: '-1',
  },
  template: `<ng-template #sessionEmbed>
      <ptah-session-embed
        [tabId]="tabId()"
        [contentVisible]="visible()"
        [focused]="paneFocused()"
        [minContentWidth]="minContentWidth()"
        [startGuard]="startGuard"
        [cardActions]="cardActions"
        [retainRailTranscript]="true"
      />
    </ng-template>
    @if (projectPage()) {
      <ptah-project-page-host [tabId]="tabId()">
        <ng-container [ngTemplateOutlet]="sessionEmbed" />
      </ptah-project-page-host>
    } @else {
      <ng-container [ngTemplateOutlet]="sessionEmbed" />
    }
    <div
      role="status"
      aria-live="polite"
      class="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center"
    >
      @for (seq of noticeKeys(); track seq) {
        <span
          class="rounded-md bg-base-200 px-3 py-1 text-sm text-base-content shadow"
          >{{ agentNotice() }}</span
        >
      }
    </div>`,
})
export class CanvasDetailTranscriptComponent {
  private readonly layout = inject(LayoutBreakpointService);
  private readonly canvasStore = inject(CanvasStore);
  private readonly detail = inject(CanvasDetailService, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly tabs = inject(TabManagerService);
  private readonly pageHostAvailable = inject(PROJECT_PAGE_HOST_AVAILABLE);
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly noticeSequence = signal(0);
  readonly agentNotice = signal('');
  readonly noticeKeys = computed(() =>
    this.agentNotice() ? [this.noticeSequence()] : [],
  );
  readonly tabId = input.required<string>();
  /** A New Project wizard tab shows its project page beside the chat; no other workflow does. */
  protected readonly projectPage = computed(
    () =>
      usesProjectPage(
        this.tabs.findTabByIdAcrossWorkspaces(this.tabId())?.tab,
        this.pageHostAvailable(),
      ),
  );
  readonly visible = input(true);
  readonly paneFocused = input(true);
  readonly splitDisplayed = input(false);
  readonly minContentWidth = computed(() =>
    this.splitDisplayed() && this.layout.isExpanded() ? 360 : null,
  );
  readonly startGuard = () => this.canvasStore.startBlockReason(this.tabId());
  readonly cardActions = {
    openLane: (key: string) => {
      if (this.detail?.open(this.tabId(), key) === true) {
        this.clearAgentNotice();
      } else {
        this.showUnavailableNotice();
      }
    },
    openSession: () => this.detail?.open(this.tabId(), 'orchestrator'),
  };
  private readonly embed = viewChild.required(SessionEmbedComponent);
  get childInjector() {
    return this.embed().childInjector;
  }

  private readonly frozenOverrides = freezeSessionOverrides(this.tabId);

  constructor() {
    this.destroyRef.onDestroy(() => this.clearAgentNotice());
  }

  private clearAgentNotice(): void {
    clearTimeout(this.noticeTimer);
    this.noticeTimer = undefined;
    this.agentNotice.set('');
  }

  private showUnavailableNotice(): void {
    clearTimeout(this.noticeTimer);
    this.noticeSequence.update((sequence) => sequence + 1);
    this.agentNotice.set('This agent is not available yet.');
    this.noticeTimer = setTimeout(() => this.clearAgentNotice(), 4000);
  }
}
