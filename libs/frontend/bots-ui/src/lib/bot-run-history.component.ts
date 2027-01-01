import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import type {
  BotRun,
  BotRunState,
  BotTranscriptEntry,
} from '@ptah-extension/shared';
import {
  formatDuration,
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahDisclosureComponent,
  PtahSkeletonComponent,
  PtahStatusComponent,
  type PtahStatus,
} from '@ptah-extension/ui';
import { botErrorMessage, botRunErrorMessage } from './bot-error-messages';
import { BotsClient } from './bots-client';
import { safeRpcCall } from './bots-store-helpers';

const HISTORY_PAGE_SIZE = 25;

const RUN_STATUS_MAP: Readonly<Record<BotRunState, PtahStatus>> = {
  queued: 'queued',
  starting: 'running',
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  stopped: 'offline',
  steered: 'completed',
  interrupted: 'warning',
  cancelled: 'offline',
};

interface HistoryState {
  /** Null until the first page arrived. */
  readonly runs: readonly BotRun[] | null;
  readonly replies: ReadonlyMap<string, string>;
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly repliesIncomplete: boolean;
}

const EMPTY_HISTORY: HistoryState = {
  runs: null,
  replies: new Map(),
  nextCursor: null,
  loading: false,
  error: null,
  repliesIncomplete: false,
};

function repliesByRunId(
  entries: readonly BotTranscriptEntry[],
): Map<string, string> {
  const replies = new Map<string, string>();
  for (const { runId, role, text } of entries) {
    if (role !== 'assistant' || !text.trim()) continue;
    const previous = replies.get(runId);
    replies.set(runId, previous ? `${previous}\n\n${text}` : text);
  }
  return replies;
}

/**
 * Read-only list of the past runs of one bot, across all its sessions. A bot
 * tab shows only the current session, so older replies are read here.
 */
@Component({
  selector: 'ptah-bot-run-history',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahDisclosureComponent,
    PtahSkeletonComponent,
    PtahStatusComponent,
  ],
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
        padding: 16px 0;
      }
      .run {
        border: 1px solid var(--surface-border, var(--border));
        border-radius: var(--ptah-radius-surface, 12px);
        background: var(--surface-1);
      }
      .reply {
        border-top: 1px solid var(--surface-border, var(--border));
      }
      .muted {
        color: var(--bcm);
      }
    `,
  ],
  template: `
    <ptah-disclosure
      label="Past runs"
      [open]="open()"
      (openChange)="open.set($event)"
    >
      <div
        class="flex flex-col gap-2 pt-3"
        [attr.aria-busy]="history().loading"
        data-testid="bot-run-history"
      >
        @if (history().error; as message) {
          <ptah-alert tone="error" [compact]="true" live="assertive"
            >{{ message
            }}<button
              alertAction
              ptahButton
              variant="ghost"
              type="button"
              (click)="retry()"
            >
              Retry
            </button></ptah-alert
          >
        }
        @if (history().runs; as runs) {
          @if (history().repliesIncomplete) {
            <p role="note" class="text-xs muted">
              Some replies could not be loaded.
            </p>
          }
          @if (runs.length) {
            <ul class="flex flex-col gap-2">
              @for (run of runs; track run.id) {
                <li
                  class="run flex flex-col gap-1 p-3"
                  data-testid="bot-history-run"
                >
                  <div class="flex flex-wrap items-center gap-2 text-xs">
                    <span class="font-mono muted">#{{ run.sequence }}</span>
                    <ptah-status
                      [status]="statusOf(run.state)"
                      [label]="labelOf(run.state)"
                    />
                    <span ptahBadge tone="neutral">{{ run.kind }}</span>
                    @if (run.channel) {
                      <span ptahBadge tone="neutral">{{ run.channel }}</span>
                    }
                    @if (run.revision !== null) {
                      <span ptahBadge tone="neutral"
                        >Rev {{ run.revision }}</span
                      >
                    }
                    @if (durationOf(run); as duration) {
                      <span class="muted">{{ duration }}</span>
                    }
                  </div>
                  <p class="text-sm whitespace-pre-wrap break-words">
                    {{ run.prompt }}
                  </p>
                  @if (history().replies.get(run.id); as reply) {
                    <div class="reply mt-2 pt-2 text-sm">
                      <span class="block text-xs font-medium muted mb-1"
                        >Assistant</span
                      >
                      <p class="whitespace-pre-wrap break-words">{{ reply }}</p>
                    </div>
                  }
                  @if (errorOf(run); as text) {
                    <p class="text-xs text-error" role="note">{{ text }}</p>
                  }
                </li>
              }
            </ul>
          } @else {
            <p class="text-sm muted">No runs yet.</p>
          }
          @if (history().nextCursor) {
            <div>
              <button
                type="button"
                ptahButton
                variant="ghost"
                size="sm"
                [disabled]="history().loading"
                (click)="loadOlder()"
              >
                {{ history().loading ? 'Loading…' : 'Load older runs' }}
              </button>
            </div>
          }
        } @else if (history().loading) {
          <ptah-skeleton [lines]="3" />
        }
      </div>
    </ptah-disclosure>
  `,
})
export class BotRunHistoryComponent {
  private readonly client = inject(BotsClient);
  public readonly botId = input.required<string>();
  public readonly workspaceRoot = input.required<string>();
  protected readonly open = signal(false);
  /** A new object for each bot and workspace, so an old reply is recognised. */
  private readonly target = computed(() => ({
    botId: this.botId(),
    workspaceRoot: this.workspaceRoot(),
  }));
  protected readonly history = linkedSignal<unknown, HistoryState>({
    source: this.target,
    computation: () => EMPTY_HISTORY,
  });
  private loadSequence = 0;
  /** The page that Retry reads again. */
  private lastCursor: string | null = null;

  public constructor() {
    // Each opening reads the newest page again.
    effect(() => {
      this.target();
      if (this.open()) untracked(() => void this.load(null));
    });
  }

  protected loadOlder(): void {
    if (!this.history().loading) void this.load(this.history().nextCursor);
  }

  protected retry(): void {
    if (!this.history().loading) void this.load(this.lastCursor);
  }

  protected statusOf(state: BotRunState): PtahStatus {
    return RUN_STATUS_MAP[state];
  }

  protected labelOf(state: BotRunState): string {
    return state.charAt(0).toUpperCase() + state.slice(1);
  }

  protected errorOf(run: BotRun): string | null {
    return botRunErrorMessage(run.error);
  }

  protected durationOf(run: BotRun): string | null {
    return run.startedAt === null || run.endedAt === null
      ? null
      : formatDuration(run.endedAt - run.startedAt);
  }

  /**
   * Transcript pages can end early at the entry cap. Anchor the first read to
   * the runs already displayed so a new arrival cannot displace a reply.
   * Each exclusive cursor must cover at least one more run on this page.
   */
  private async loadReplies(runs: readonly BotRun[], sequence: number) {
    const target = this.target();
    const entries: BotTranscriptEntry[] = [];
    let incomplete = false;
    let remaining = runs;
    while (remaining.length) {
      const cursor = remaining[0].sequence + 1;
      const result = await safeRpcCall(() =>
        this.client.transcript({
          ...target,
          cursor: String(cursor),
          limit: remaining.length,
        }),
      );
      if (sequence !== this.loadSequence || target !== this.target())
        return null;
      if (!result.isSuccess()) {
        incomplete = true;
        break;
      }
      const { entries: page, nextCursor } = result.data;
      const ids = new Set(remaining.map((run) => run.id));
      entries.push(...page.filter((entry) => ids.has(entry.runId)));
      incomplete ||= result.data.incomplete === true;
      if (nextCursor === null) break;
      const next = Number(nextCursor);
      if (
        !Number.isSafeInteger(next) ||
        String(next) !== nextCursor ||
        next < 0 ||
        next >= cursor
      ) {
        incomplete = true;
        break;
      }
      remaining = remaining.filter((run) => run.sequence < next);
    }
    return { replies: repliesByRunId(entries), incomplete };
  }

  /** Null reads the newest page and replaces the list; a cursor appends. */
  private async load(cursor: string | null): Promise<void> {
    const target = this.target();
    const sequence = ++this.loadSequence;
    this.lastCursor = cursor;
    this.history.update((state) => ({ ...state, loading: true, error: null }));
    const params = {
      ...target,
      limit: HISTORY_PAGE_SIZE,
      ...(cursor === null ? {} : { cursor }),
    };
    const runs = await safeRpcCall(() => this.client.runs(params));
    if (sequence !== this.loadSequence || target !== this.target()) return;
    if (!runs.isSuccess()) {
      this.history.update((state) => ({
        ...state,
        loading: false,
        error: botErrorMessage(runs.errorCode).replace(
          ' Your changes are still here.',
          '',
        ),
      }));
      return;
    }
    const transcript = await this.loadReplies(runs.data.runs, sequence);
    if (
      !transcript ||
      sequence !== this.loadSequence ||
      target !== this.target()
    )
      return;
    const { replies, incomplete } = transcript;
    this.history.update((state) => ({
      runs:
        cursor === null
          ? runs.data.runs
          : [...(state.runs ?? []), ...runs.data.runs],
      replies:
        cursor === null ? replies : new Map([...state.replies, ...replies]),
      nextCursor: runs.data.nextCursor,
      loading: false,
      error: null,
      repliesIncomplete:
        incomplete || (cursor !== null && state.repliesIncomplete),
    }));
  }
}
