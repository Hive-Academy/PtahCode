import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import {
  AgentCardComponent,
  SessionEmbedComponent,
  SubagentLaneComponent,
  type SessionCardActions,
  type SessionStartGuard,
  type SessionStopHandler,
  type DisplayDockState,
} from '@ptah-extension/chat';
import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import { isLiveAgentStatus, type AgentStatus } from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahSectionHeaderComponent,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import { CornerUpLeft, Radio } from 'lucide-angular';

/** Root or open child session: its own tab transcript. */
export interface CommandRailBindingTab {
  readonly kind: 'tab';
  readonly nodeId: string;
  readonly tabId: string;
}
/** SDK subagent: its own lane, matched by stable keys on the work node. */
export interface CommandRailBindingSubagent {
  readonly kind: 'subagent';
  readonly nodeId: string;
  readonly record: SubagentRecord;
}
/** CLI lane: the monitored agent's own output. */
export interface CommandRailBindingLane {
  readonly kind: 'lane';
  readonly nodeId: string;
  readonly agent: MonitoredAgent;
}
/** Nothing of the selected node's own to show. Never the parent's transcript. */
export interface CommandRailBindingNone {
  readonly kind: 'none';
  readonly nodeId: string | null;
  readonly reason: 'no-session' | 'not-started' | 'ended';
  /** The node's task brief, shown in the Brief card. */
  readonly summary: string | null;
  /** The node's label for the empty sentence ("Explore has no conversation yet."). */
  readonly label?: string | null;
}
/**
 * What the rail's Live tab is bound to (rail design spec §3). Single home of
 * the union: the page and the rail display import it type-only from here.
 */
export type CommandRailBinding =
  | CommandRailBindingTab
  | CommandRailBindingSubagent
  | CommandRailBindingLane
  | CommandRailBindingNone;

/** The tab embed kept mounted, and the node that bound it. */
interface RetainedTab {
  readonly nodeId: string;
  readonly tabId: string;
}

export const LIVE_START_BLOCK_REASON =
  'Send commands from the Command Center dock or by voice.';

/** How an ended lane with no captured output finished. */
const LANE_ENDED: Partial<Record<AgentStatus, string>> = {
  completed: 'The agent finished.',
  failed: 'The agent failed.',
  timeout: 'The agent timed out.',
  stopped: 'The agent was stopped.',
};

function laneHasOutput(agent: MonitoredAgent): boolean {
  return (
    agent.stdout.trim() !== '' ||
    agent.stderr.trim() !== '' ||
    agent.segments.length > 0 ||
    agent.streamEvents.length > 0
  );
}

/** A remount key list: tracked by `id`, not by identity, so Angular reports no NG0956. */
function keyed(id: string | null): readonly { readonly id: string }[] {
  return id === null ? [] : [{ id }];
}

/** A brief longer than this, or with more lines, offers "Show more". */
const BRIEF_CLAMP_CHARS = 160;
const BRIEF_CLAMP_LINES = 3;

/**
 * Read-only Live view of the selected node (rail design spec §3, §4 Live).
 * A tab binding embeds that tab's transcript; the most recent tab embed stays
 * mounted, hidden (`contentVisible=false`), while a worker or empty state is
 * bound so the orchestrator's scroll position survives (invariant 2). Worker
 * views mount on demand, keyed by node id. The rail header owns status
 * (spec §5), so this panel renders no status line and no live region.
 */
@Component({
  selector: 'ptah-command-live-panel',
  standalone: true,
  imports: [
    SessionEmbedComponent,
    SubagentLaneComponent,
    AgentCardComponent,
    PtahButtonDirective,
    PtahSectionHeaderComponent,
    PtahStatePanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex h-full min-h-0 flex-col' },
  styles: `
    .live-embed { animation: live-swap 120ms ease-out; }
    .live-embed.reduced { animation: none; }
    .lane-scroll {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    @media (prefers-reduced-motion: reduce) {
      .live-embed { animation: none; }
    }
    @keyframes live-swap { from { opacity: 0; } to { opacity: 1; } }
  `,
  template: `
    @for (key of retainedKeys(); track key.id) {
      <div
        class="live-embed relative min-h-0 flex-1"
        [class.reduced]="reducedMotion()"
        [hidden]="!embedShown()"
        data-testid="live-embed"
      >
        <ptah-session-embed
          class="block h-full min-h-0"
          chrome="rail"
          [tabId]="key.id"
          [contentVisible]="visible() && embedShown()"
          [focused]="focused() && embedShown()"
          [readOnly]="true"
          [startGuard]="startGuard"
          [stopHandler]="stopHandler"
          [cardActions]="cardActions"
          [retainRailTranscript]="true"
          [displayDock]="displayDock()"
        />
      </div>
    }
    @switch (binding().kind) {
      @case ('subagent') {
        @if (subagentRecord(); as record) {
          @for (key of nodeKeys(); track key.id) {
            <ptah-subagent-lane
              class="flex min-h-0 flex-1 flex-col"
              presentation="flat"
              [showStats]="false"
              [readOnly]="true"
              [record]="record"
              [sessionId]="record.parentSessionId ?? null"
              data-testid="live-subagent"
            />
          }
        }
      }
      @case ('lane') {
        @if (laneAgent(); as agent) {
          @for (key of nodeKeys(); track key.id) {
            <div class="lane-scroll" data-testid="live-lane">
              @if (laneEmptyBody(); as body) {
                <ptah-state-panel
                  class="block py-[var(--ptah-space-6)]"
                  state="empty"
                  density="compact"
                  [icon]="emptyIcon"
                  [body]="body"
                  data-testid="live-lane-empty"
                />
              } @else {
                <ptah-agent-card
                  class="block"
                  presentation="flat"
                  [showStats]="false"
                  [agent]="agent"
                />
              }
            </div>
          }
        }
      }
      @case ('none') {
        <div
          class="flex flex-col gap-4 overflow-y-auto"
          data-testid="live-empty"
          [attr.data-reason]="emptyReason()"
        >
          @if (brief(); as text) {
            <section
              class="flex flex-col items-start gap-1"
              aria-labelledby="live-brief-title"
              data-testid="live-brief"
            >
              <ptah-section-header
                heading="Task"
                headingId="live-brief-title"
                [level]="3"
                size="group"
              />
              <p
                class="m-0 whitespace-pre-wrap text-ptah-body text-base-content"
                [class.line-clamp-3]="briefClampable() && !briefExpanded()"
              >
                {{ text }}
              </p>
              @if (briefClampable()) {
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="sm"
                  [attr.aria-expanded]="briefExpanded()"
                  (click)="briefExpanded.set(!briefExpanded())"
                >
                  {{ briefExpanded() ? 'Show less' : 'Show more' }}
                </button>
              }
            </section>
          }
          <ptah-state-panel
            class="block py-[var(--ptah-space-6)]"
            state="empty"
            density="compact"
            [icon]="emptyIcon"
            [body]="emptyBody()"
            [actionLabel]="canShowOrchestrator() ? 'Show orchestrator' : null"
            [actionIcon]="showOrchestratorIcon"
            data-testid="live-empty-state"
            (action)="showOrchestrator.emit()"
          />
        </div>
      }
    }
  `,
})
export class CommandLivePanelComponent {
  /** The selected node's Live binding, resolved by the page (`railBinding`). */
  public readonly binding = input.required<CommandRailBinding>();
  /** False while another rail tab covers the panel. */
  public readonly visible = input(true);
  public readonly focused = input(true);
  /** False before the Command Center has a session at all. */
  public readonly hasSession = input(false);
  public readonly reducedMotion = input(false);
  /** The page's display dock: the embed feeds it and the Display tab shows it. */
  public readonly displayDock = input<DisplayDockState | null>(null);
  /** The empty state's ghost action; the page selects the root node. */
  public readonly showOrchestrator = output<void>();
  public readonly openLane = output<string>();
  public readonly openSession = output<void>();

  /**
   * The last tab bound, kept mounted (hidden) while a worker or empty state is
   * bound. Cleared when the session itself is gone, or when the node that
   * owned the tab is still selected and its tab has closed.
   */
  private readonly retained = linkedSignal<
    CommandRailBinding,
    RetainedTab | null
  >({
    source: this.binding,
    computation: (binding, previous) => {
      if (binding.kind === 'tab')
        return { nodeId: binding.nodeId, tabId: binding.tabId };
      const kept = previous?.value ?? null;
      if (binding.kind !== 'none') return kept;
      if (binding.reason === 'no-session') return null;
      // The retained tab's own node lost its tab: release the closed embed.
      // Another node that is already ended keeps the retained embed.
      return binding.reason === 'ended' && kept?.nodeId === binding.nodeId
        ? null
        : kept;
    },
  });
  protected readonly retainedTabId = computed(
    () => this.retained()?.tabId ?? null,
  );
  protected readonly embedShown = computed(
    () => this.binding().kind === 'tab',
  );
  protected readonly subagentRecord = computed(() => {
    const binding = this.binding();
    return binding.kind === 'subagent' ? binding.record : null;
  });
  protected readonly laneAgent = computed(() => {
    const binding = this.binding();
    return binding.kind === 'lane' ? binding.agent : null;
  });
  /** The agent card renders nothing without output; the lane then shows its empty state (VR-04). */
  protected readonly laneEmptyBody = computed<string | null>(() => {
    const agent = this.laneAgent();
    if (!agent || laneHasOutput(agent)) return null;
    return isLiveAgentStatus(agent.status)
      ? 'No output yet.'
      : `No output was captured. ${LANE_ENDED[agent.status] ?? 'The agent ended.'}`;
  });
  /** One-item lists keyed by id: a new id remounts the view without identity tracking (CE-01). */
  protected readonly retainedKeys = computed(() => keyed(this.retainedTabId()));
  protected readonly nodeKeys = computed(() => keyed(this.binding().nodeId));
  private readonly none = computed(() => {
    const binding = this.binding();
    return binding.kind === 'none' ? binding : null;
  });
  protected readonly emptyReason = computed(() => this.none()?.reason ?? null);
  protected readonly brief = computed(() => {
    const text = this.none()?.summary?.trim();
    return text ? text : null;
  });
  protected readonly briefClampable = computed(() => {
    const text = this.brief();
    if (!text) return false;
    return (
      text.length > BRIEF_CLAMP_CHARS ||
      text.split('\n').length > BRIEF_CLAMP_LINES
    );
  });
  /** Per node: a new binding collapses the brief again. */
  protected readonly briefExpanded = linkedSignal({
    source: () => this.none()?.nodeId ?? null,
    computation: () => false,
  });
  protected readonly emptyIcon = Radio;
  /** The same back-arrow as the Display tab's worker state. */
  protected readonly showOrchestratorIcon = CornerUpLeft;
  protected readonly emptyBody = computed<string | null>(() => {
    const none = this.none();
    if (!none) return null;
    switch (none.reason) {
      case 'no-session':
        return 'Start a command to see live agent output.';
      case 'ended':
        return 'No transcript in this window. This session is not open here.';
      case 'not-started': {
        const label = none.label?.trim();
        return `${label || 'This agent'} has no conversation yet. It appears here when the agent sends its first message.`;
      }
    }
  });
  /** Only a worker's empty state points back; the root has nothing to return to. */
  protected readonly canShowOrchestrator = computed(() => {
    const none = this.none();
    return !!none && none.reason !== 'no-session' && this.hasSession();
  });

  /** The voice loop and the dock own input; the embed only reads. */
  protected readonly startGuard: SessionStartGuard = () =>
    LIVE_START_BLOCK_REASON;
  /** Claim every stop so a watch-only embed can never stop the agent it shows. */
  protected readonly stopHandler: SessionStopHandler = () => 'handled';
  protected readonly cardActions: SessionCardActions = {
    openLane: (key: string) => this.openLane.emit(key),
    openSession: () => this.openSession.emit(),
  };
}
