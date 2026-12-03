import { CurrencyPipe } from '@angular/common';
import {
  afterNextRender,
  Component,
  input,
  computed,
  effect,
  inject,
  ChangeDetectionStrategy,
  ElementRef,
  viewChild,
  DestroyRef,
} from '@angular/core';
import type {
  CliOutputSegment,
  ExecutionNode,
  FlatStreamEventUnion,
} from '@ptah-extension/shared';
import { addCliUsage, type CliUsageTotals } from '@ptah-extension/shared';
import {
  AgentCardOutputComponent,
  formatAgentDuration,
  type RenderSegment,
  type StderrSegment,
} from '@ptah-extension/chat-ui';
import { LaneTranscriptComponent } from '../../organisms/transcript/lane-transcript.component';
import { LANE_COLUMN_CLASS } from '../execution-header/lane-column';
import {
  AgentMonitorTreeBuilderService,
  LANE_HOST_NOTICE_NODE_PREFIX,
  LANE_USER_ECHO_NODE_PREFIX,
} from '../../../services/agent-monitor-tree-builder.service';
import type { CliLaneUsage } from '../../../utils/lane-stats.adapters';
import {
  isUsageSegment,
  formatTokens,
} from './stats-bar.utils';
import { findScrollingAncestor } from '../../../utils/scroll-parent.utils';

function isLaneUserEcho(node: ExecutionNode): boolean {
  return node.type === 'text' && node.id.startsWith(LANE_USER_ECHO_NODE_PREFIX);
}

/** A host notice node: a Ptah status line, not provider output. */
function isLaneHostNotice(node: ExecutionNode): boolean {
  return node.type === 'text' && node.id.startsWith(LANE_HOST_NOTICE_NODE_PREFIX);
}

/** A host-written node placed by its send time: a user echo or a host notice. */
function isTimedHostNode(node: ExecutionNode): boolean {
  return isLaneUserEcho(node) || isLaneHostNotice(node);
}

/**
 * Joins the event tree and the segment-only nodes. With text deltas the
 * assistant text carries event times, so each timed user echo goes before
 * the first event node that starts after its send time: the transcript then
 * groups the reply after the follow-up, not before it. The other segment
 * nodes (untimed) follow the event tree, as do all segment nodes on a lane
 * whose assistant text exists only as segments, so their order holds.
 */
function withUserEchoes(
  eventNodes: readonly ExecutionNode[],
  segmentNodes: readonly ExecutionNode[],
  hasTextDeltas: boolean,
): ExecutionNode[] {
  if (!hasTextDeltas) return [...eventNodes, ...segmentNodes];
  const merged = [...eventNodes];
  const rest: ExecutionNode[] = [];
  let from = 0;
  for (const node of segmentNodes) {
    const sentAt = node.startTime;
    if (!isTimedHostNode(node) || sentAt === undefined) {
      rest.push(node);
      continue;
    }
    let index = merged.findIndex(
      (other, i) => i >= from && !isTimedHostNode(other) && (other.startTime ?? -Infinity) > sentAt,
    );
    if (index < 0) index = merged.length;
    merged.splice(index, 0, node);
    from = index + 1;
  }
  return [...merged, ...rest];
}

@Component({
  selector: 'ptah-cli-agent-output',
  standalone: true,
  imports: [CurrencyPipe, LaneTranscriptComponent, AgentCardOutputComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      #outputContainer
      class="border-t border-base-content/5"
      [class.h-full]="presentation() === 'card'"
      [class.overflow-y-auto]="presentation() === 'card'"
      [class.!border-0]="presentation() === 'flat'"
    >
      <!-- Stats bar (only shown when stats are available) -->
      @if (presentation() === 'card' && headerStats(); as stats) {
        <div
          class="flex items-center gap-3 px-2 py-1 bg-base-200/50 border-b border-base-content/5"
          [attr.title]="usage()?.partial ? 'From retained output, may be partial' : null"
        >
          @if (stats.model) {
            <span class="text-[9px] font-mono text-base-content-muted">
              {{ stats.model }}
            </span>
          }
          @if (stats.inputTokens !== undefined) {
            <span class="text-[9px] font-mono text-info/70">
              &#8593; {{ usage()?.partial ? '≥ ' : '' }}{{ fmtTokens(stats.inputTokens) }}
            </span>
          }
          @if (stats.outputTokens !== undefined) {
            <span class="text-[9px] font-mono text-accent/70">
              &#8595; {{ usage()?.partial ? '≥ ' : '' }}{{ fmtTokens(stats.outputTokens) }}
            </span>
          }
          @if (headerTokens() !== null) {
            <span class="text-[9px] font-mono text-info/70">
              {{ usage() === null || usage()?.tokensExact ? 'Reported total: ' : '' }}{{ usage() && (usage()?.partial || !usage()?.tokensExact) ? '≥ ' : '' }}{{ fmtTokens(headerTokens()!) }} tokens
            </span>
          }
          @if (stats.costUsd !== undefined) {
            <span class="text-[9px] font-mono text-warning/70">
              {{ usage()?.partial ? '≥ ' : '' }}{{ stats.costUsd | currency: 'USD': 'symbol': '1.4-4' }}
            </span>
          }
          @if (
            stats.durationMs !== undefined && fmtDuration(stats.durationMs)
          ) {
            <span class="text-[9px] font-mono text-base-content-muted ml-auto">
              {{ fmtDuration(stats.durationMs) }}
            </span>
          }
        </div>
      }

      <!-- Raw stdout duplicates the structured tree, so it shows only for a
           lane that has nothing structured to show. -->
      @if (showStdoutFallback()) {
        <div [class]="rowClass()">
          <ptah-agent-card-output
            [segments]="stdoutSegments()"
            [stderrSegments]="[]"
            [embedded]="true"
          />
        </div>
      }

      <!-- ExecutionNode tree rendering -->
      <ptah-lane-transcript
        [laneId]="agentId()"
        [nodes]="executionNodes()"
        [events]="streamEvents()"
        [isStreaming]="isStreaming()"
      />
      <div [class]="rowClass()">
        @for (seg of stderrSegments(); track $index) {
          @if (seg.type === 'error') {
            <div
              class="bg-error/10 rounded px-2 py-1 border border-error/20 mt-1"
            >
              <pre
                class="text-[10px] font-mono text-error whitespace-pre-wrap break-words m-0 leading-relaxed"
                >{{ seg.content }}</pre>
            </div>
          } @else {
            <div
              class="bg-base-200/40 rounded px-2 py-1 border border-base-content/5 mt-1"
            >
              <pre
                class="text-[10px] font-mono text-base-content-muted whitespace-pre-wrap break-words m-0 leading-relaxed"
                >{{ seg.content }}</pre>
            </div>
          }
        }
      </div>
    </div>
  `,
})
export class CliAgentOutputComponent {
  /** Agent ID for per-agent cache isolation in the tree builder */
  readonly agentId = input.required<string>();
  readonly presentation = input<'card' | 'flat'>('card');
  /** A flat lane puts its rows in the main chat column, like the transcript. */
  protected readonly rowClass = computed(() =>
    this.presentation() === 'flat' ? LANE_COLUMN_CLASS : '',
  );

  readonly segments = input<CliOutputSegment[]>([]);
  readonly usage = input<CliLaneUsage | null>(null);
  /** Direct output consumers still supply segments without a lane record. */
  readonly headerStats = computed(() =>
    this.usage()
      ? this.usage()?.usage ?? null
      : this.segments().reduce<CliUsageTotals | null>(
          (total, segment) => addCliUsage(total, segment.usage),
          null,
        ),
  );
  readonly headerTokens = computed(() =>
    this.usage() ? this.usage()?.tokens ?? null : this.headerStats()?.totalTokens ?? null,
  );
  readonly stdoutSegments = input<RenderSegment[]>([]);
  readonly stderrSegments = input<StderrSegment[]>([]);
  readonly streamEvents = input<FlatStreamEventUnion[]>([]);
  readonly streamRevision = input<number>(0);

  /** Whether the agent is still running (passed through to ExecutionNodeComponent) */
  readonly isStreaming = input<boolean>(false);
  /** When the lane's run ended (epoch ms): an unfinished tool's final elapsed time ends here. */
  readonly endedAt = input<number | undefined>(undefined);

  /** Triggers auto-scroll when value changes (incremented externally) */
  readonly scrollTrigger = input<number>(0);

  private readonly treeBuilder = inject(AgentMonitorTreeBuilderService);

  /** Segments with usage info filtered out (usage is shown in stats bar, not tree) */
  private readonly treeSegments = computed(() =>
    this.segments().filter((s) => !isUsageSegment(s)),
  );

  /** Computed ExecutionNode tree from non-usage segments.
   *  When agent is done, finalize orphaned tools (interrupted before completion). */
  readonly executionNodes = computed(() => {
    // The store appends events in place; the revision invalidates this computed.
    this.streamRevision();
    const events = this.streamEvents();
    const hasTextDeltas = events.some((event) => event.eventType === 'text_delta');
    const tree = events.length > 0
      ? withUserEchoes(
          this.treeBuilder.buildTree(this.agentId(), events),
          // The CLI emits peer turns and terminal/crash errors as segments only.
          // Keep them beside the event tree without repeating ordinary stdout.
          // Without text deltas, the assistant text also exists only as segments.
          this.treeBuilder.buildTreeFromSegments(
            this.agentId(),
            this.treeSegments().filter(
              (segment) =>
                segment.type === 'error' ||
                // The user echo exists only as a segment (the SDK does not echo it).
                segment.type === 'user' ||
                // A host notice too ("Grok ran /context and returned no output.").
                (segment.type === 'info' && segment.hostNotice === true) ||
                (!hasTextDeltas && segment.type === 'text') ||
                (segment.type === 'info' &&
                  segment.content.startsWith('Message from unverified peer')),
            ),
          ),
          hasTextDeltas,
        )
      : this.treeBuilder.buildTreeFromSegments(
          this.agentId(),
          this.treeSegments(),
        );
    if (!this.isStreaming()) {
      return this.treeBuilder.finalizeOrphanedTools(tree, this.endedAt());
    }
    return tree;
  });

  /**
   * Stdout is the output only for a lane that emits no structured content.
   * A user echo is what the user sent, not provider output, so it does not
   * hide the stdout.
   */
  protected readonly showStdoutFallback = computed(
    () =>
      this.stdoutSegments().length > 0 &&
      !this.executionNodes().some((node) => !isTimedHostNode(node)),
  );

  /** Auto-scroll container reference */
  private readonly outputContainer =
    viewChild<ElementRef<HTMLDivElement>>('outputContainer');
  private readonly destroyRef = inject(DestroyRef);
  private flatScroller: HTMLElement | null = null;
  private flatPinned = true;

  constructor() {
    afterNextRender(() => {
      if (this.presentation() !== 'flat') return;
      const output = this.outputContainer()?.nativeElement;
      if (!output) return;
      const scroller = findScrollingAncestor(output);
      if (!scroller) return;
      this.flatScroller = scroller;
      const onScroll = (): void => {
        this.flatPinned = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 48;
      };
      scroller.addEventListener('scroll', onScroll, { passive: true });
      this.destroyRef.onDestroy(() => scroller.removeEventListener('scroll', onScroll));
      scroller.scrollTop = scroller.scrollHeight;
    });
    effect(() => {
      this.executionNodes();
      this.stdoutSegments();
      this.scrollTrigger();
      const flat = this.presentation() === 'flat';
      const el = this.outputContainer()?.nativeElement;
      if (el) {
        requestAnimationFrame(() => {
          if (flat) {
            if (this.flatPinned && this.flatScroller)
              this.flatScroller.scrollTop = this.flatScroller.scrollHeight;
          } else {
            el.scrollTop = el.scrollHeight;
          }
        });
      }
    });
  }

  /** Format token count for template use */
  fmtTokens(count: number): string {
    return formatTokens(count);
  }

  /** Format duration for template use */
  fmtDuration(ms: number): string {
    return formatAgentDuration(ms) ?? '';
  }
}
