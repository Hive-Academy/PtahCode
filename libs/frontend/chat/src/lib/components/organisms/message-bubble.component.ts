import { SURFACE_ACTIVE } from '@ptah-extension/core';
import {
  Component,
  input,
  output,
  computed,
  signal,
  ChangeDetectionStrategy,
  ElementRef,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { MarkdownModule } from 'ngx-markdown';
import { SurfaceMarkdownPipe } from '@ptah-extension/markdown';
import {
  LucideAngularModule,
  Activity,
  FileText,
  Image,
  Folder,
  Paperclip,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Undo2,
  Users,
} from 'lucide-angular';
import {
  ExecutionNodeComponent,
  samePtahUiContext,
  type PtahUiNodeContext,
} from './execution/execution-node.component';
import { MermaidMessageTextComponent } from '@ptah-extension/chat-ui/mermaid';
import { hasMermaidFenceLine } from './execution/mermaid-fence-line';
import {
  TypingCursorComponent,
  CopyButtonComponent,
  AgentAvatarComponent,
  ReportResponseButtonComponent,
  formatAgentDuration,
} from '@ptah-extension/chat-ui';
import { formatUsdCost } from '@ptah-extension/shared';
import type {
  ExecutionChatMessage,
  PermissionRequest,
  PermissionResponse,
  TurnSourceSnapshot,
} from '@ptah-extension/shared';
import { VSCodeService } from '@ptah-extension/core';
import { ChatStore } from '../../services/chat.store';
import {
  splitTurnMessage,
  type TurnMessageSplit,
} from '../../utils/turn-answer-split.utils';
import {
  formatTurnStallNotice,
  summarizeTurnMetrics,
  turnElapsedLabel,
  type TurnContext,
  type TurnElapsedLabel,
} from '../../utils/turn-facts.utils';
import { toUserMessageMarkdown } from '../../utils/user-message-markdown.utils';
import { TurnDisclosureRowComponent } from '../molecules/turn/turn-disclosure-row.component';
import { TurnActivityPanelComponent } from '../molecules/turn/turn-activity-panel.component';
import { KnowledgeUsedStripComponent } from '../molecules/turn/knowledge-used-strip.component';
import type { KnowledgeInjectionRecord } from '../../services/knowledge-injection.store';
import { SESSION_EMBED_CHROME } from '../../tokens/session-embed-chrome.token';
import { SESSION_CONTEXT } from '../../tokens/session-context.token';
import {
  PROJECT_PAGE_HOST_AVAILABLE,
  usesProjectPage,
} from '../../services/project-question-cards';
import { TabManagerService } from '@ptah-extension/chat-state';

/** Rail clamp height for assistant prose (design-spec §1: 16 lines, 20 rem). */
const RAIL_CLAMP_REM = 20;

/** 20 rem in CSS px at the document's root font size (16 px when unknown). */
function railClampPx(): number {
  const root =
    typeof document === 'undefined'
      ? NaN
      : parseFloat(getComputedStyle(document.documentElement).fontSize);
  return RAIL_CLAMP_REM * (Number.isFinite(root) && root > 0 ? root : 16);
}

import {
  PtahIconButtonDirective,
  PtahBadgeDirective,
} from '@ptah-extension/ui';
/** The disclosure toggle of a turn, emitted for the transcript's per-turn flag. */
export interface TurnLogToggle {
  readonly turnId: string;
  readonly open: boolean;
}

/**
 * True when the turn's activity panel would show at least one item, under
 * the panel's own rules (`TurnActivityPanelComponent`): the settled turn
 * duration, or any message's duration, tokens, priced cost, tool calls or
 * changed files. The `Show activity` button is hidden otherwise (§3.11).
 */
function turnHasActivityData(turn: TurnContext): boolean {
  const { startTs, settledEndTs } = turn;
  if (
    startTs !== null &&
    settledEndTs !== null &&
    formatAgentDuration(settledEndTs - startTs) !== null
  ) {
    return true;
  }
  return turn.messages.some(
    (m) =>
      m.duration !== undefined ||
      m.tokens !== undefined ||
      formatUsdCost(m.cost) !== null ||
      m.toolCount > 0 ||
      m.filesChanged > 0,
  );
}

/**
 * MessageBubbleComponent - one transcript message.
 *
 * Assistant messages render the clean turn (design-spec §3): disclosure row,
 * collapsible work log, answer, action row (copy, report, `Show
 * activity`) and activity panel. Turn-level rows sit on the turn's
 * first (disclosure) or last (actions, panel) assistant message; the
 * transcript supplies the turn facts, the per-turn log flag and the live
 * clock. Every log and
 * answer row renders through the unchanged `ptah-execution-node`.
 *
 * User messages keep today's right-aligned bubble inside
 * `<article aria-label="You">`.
 */
@Component({
  selector: 'ptah-message-bubble',
  standalone: true,
  imports: [
    PtahBadgeDirective,
    SurfaceMarkdownPipe,
    MarkdownModule,
    ExecutionNodeComponent,
    MermaidMessageTextComponent,
    TypingCursorComponent,
    CopyButtonComponent,
    AgentAvatarComponent,
    ReportResponseButtonComponent,
    TurnDisclosureRowComponent,
    KnowledgeUsedStripComponent,
    TurnActivityPanelComponent,
    LucideAngularModule,
    PtahIconButtonDirective,
  ],
  templateUrl: './message-bubble.component.html',
  // Two sheets, ONE stylesheet split in two — the combined rules exceeded the
  // 10 kB `anyComponentStyle` budget (TASK_2026_187 Unit 7). ORDER IS
  // LOAD-BEARING: `-prose` was physically the tail of the original file and
  // contains rules that intentionally override earlier ones by source order
  // (`.code-block-container pre` over `markdown pre`, the `markdown table`
  // `border-top`). Both keep `:host`/`::ng-deep` encapsulation, so the emitted
  // CSS is identical to the single-file version. Do not reorder or merge.
  styleUrls: [
    './message-bubble.component.css',
    './message-bubble-prose.component.css',
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.is-streaming]': 'isStreaming()',
    '[attr.data-finalized]': '!isStreaming()',
  },
})
export class MessageBubbleComponent {
  protected readonly surfaceActive = inject(SURFACE_ACTIVE);

  /**
   * VS Code service for webview utilities
   */
  private readonly vscode = inject(VSCodeService);
  private readonly chatStore = inject(ChatStore);
  private readonly tabManager = inject(TabManagerService);
  private readonly pageHostAvailable = inject(PROJECT_PAGE_HOST_AVAILABLE);
  /** Tab of a canvas tile; absent (or null) in the main panel. */
  private readonly sessionContext = inject(SESSION_CONTEXT, { optional: true });

  readonly message = input.required<ExecutionChatMessage>();
  protected readonly interruptedLabel = computed(() => {
    switch (this.message().stopCause) {
      case 'user-stop':
        return 'Stopped by you';
      case 'parent-steer':
        return 'Stopped by parent session';
      case 'runtime-cap':
        return 'Runtime cap reached';
      case 'host-stop':
        return 'Stopped by host';
      case 'send-now':
        return 'Interrupted to send your queued message';
      default:
        return this.message().isInterrupted ? 'Response interrupted' : null;
    }
  });
  /** Lane hosts route permissions to their owning session. Main chat keeps its store path. */
  readonly permissionLookup = input<
    ((id: string) => PermissionRequest | null) | undefined
  >();
  readonly permissionResponded = output<PermissionResponse>();
  /** Branch/rewind require main-session message IDs, which lane events do not have. */
  readonly userActions = input(true);
  /** False hides only branch/rewind; `userActions` also hides the assistant header. */
  readonly historyActions = input(true);
  /** Main transcript opts into compact agent tiles; other hosts stay inline. */
  readonly agentTileMode = input<boolean>(false);

  /** Indicates if this message is currently streaming */
  readonly isStreaming = input<boolean>(false);

  /**
   * True while the chat is in the streaming → finalized handoff window
   * (~300ms). Forwarded down to ExecutionNodeComponent so it can suppress
   * fade keyframes that would otherwise stack on top of the layout settle.
   */
  readonly isFinalizing = input<boolean>(false);

  /** Raw-message fallback has no execution node, but follows the same final-only rule. */
  protected readonly mermaidFallbackText = computed(() => {
    const text = this.message().rawContent || '';
    return !this.isStreaming() &&
      !this.isFinalizing() &&
      hasMermaidFenceLine(text)
      ? text
      : null;
  });

  /**
   * This assistant message's place in its turn (from the transcript's
   * `buildTurnContexts`). `null` for a user message and for a host that
   * renders a message on its own: it then shows as a single-message turn
   * without a disclosure row or `Show activity`.
   */
  readonly turn = input<TurnContext | null>(null);

  /**
   * What the host injected into this turn from the user's own knowledge
   * (U9 limit 5). Passed in rather than read from a store, so the bubble stays
   * presentational and a transcript without knowledge pays nothing.
   */
  readonly knowledgeInjections = input<readonly KnowledgeInjectionRecord[]>([]);

  /** The tab's density preference (design-spec §3.8). */
  readonly viewMode = input<'full' | 'compact'>('full');

  /**
   * The user's open choice for this turn's work log; `null` until the user
   * toggles it, which leaves the auto rule (open only while streaming, in
   * `full` mode; §3.1, §3.8).
   */
  readonly logOpen = input<boolean | null>(null);

  /** The turn is streaming or an agent it owns is still running. */
  readonly turnLive = input<boolean>(false);

  /** The transcript's one live clock (Unix ms); a constant for settled turns. */
  readonly now = input<number>(0);

  /**
   * Whether the parent tab's session is currently active in the SDK
   * (has a live `Query` handle). When false, the rewind button is
   * disabled because backend `rewindFiles` would throw
   * `SessionNotActiveError` — see Sentry NODE-NESTJS-2Y / 2N / 2X.
   * Defaults to true so existing call sites that don't pass it (tests,
   * unrelated views) keep current behaviour.
   */
  readonly isSessionActive = input<boolean>(true);

  /**
   * Transcript order of this message for the tab's `ptah-ui` live window
   * (higher is newer). Supplied by the transcript; the default only ranks
   * blocks by registration order.
   */
  readonly ptahUiOrderKey = input<number>(0);

  /**
   * The turn's host data (TASK_2026_610 PR C): the transcript's per-turn
   * `TurnSourceSnapshot`, threaded into the `ptah-ui` context so the block's
   * `$diff`/`$tests`/`$usage` bindings resolve. `null` — the default, and
   * always in VS Code, where the transcript computes no map — resolves every
   * binding to `unavailable`.
   */
  readonly ptahUiSnapshot = input<TurnSourceSnapshot | null>(null);
  readonly ActivityIcon = Activity;
  readonly FileTextIcon = FileText;
  readonly ImageIcon = Image;
  readonly FolderIcon = Folder;
  readonly PaperclipIcon = Paperclip;
  readonly ChevronDownIcon = ChevronDown;
  readonly ChevronRightIcon = ChevronRight;
  readonly GitBranchIcon = GitBranch;
  readonly Undo2Icon = Undo2;
  readonly UsersIcon = Users;

  /**
   * Emits the user message UUID when the user clicks "Branch from here".
   * Wired in chat-view to fork the session at this message into a new tab.
   */
  readonly branchRequested = output<string>();

  /**
   * Emits the user message UUID when the user clicks "Rewind to here".
   * Wired in chat-view to dry-run + confirm + commit a file rewind.
   */
  readonly rewindRequested = output<string>();

  /** The user opened or closed this turn's work log (disclosure row). */
  readonly logToggled = output<TurnLogToggle>();

  /** Local, per bubble: the activity panel is closed by default (§3.11). */
  protected readonly activityOpen = signal(false);

  /**
   * Command Center rail density (session chrome `'rail'`): assistant prose
   * taller than 20 rem is clamped with a fade and a Show more / Show less
   * button. Read once; the embed fixes its chrome for the view's lifetime.
   */
  protected readonly railChrome =
    (inject(SESSION_EMBED_CHROME, { optional: true }) ?? 'full') === 'rail';

  private readonly answerBody =
    viewChild<ElementRef<HTMLElement>>('answerBody');

  /** The answer's full content height exceeds the rail clamp. */
  protected readonly answerOverflows = signal(false);

  /** Rail expand choice per message id; the embed stays mounted across tab switches. */
  private readonly answerExpandedById = signal<ReadonlyMap<string, boolean>>(
    new Map(),
  );

  protected readonly answerExpanded = computed(
    () => this.answerExpandedById().get(this.message().id) ?? false,
  );

  protected readonly answerClamped = computed(
    () => this.railChrome && this.answerOverflows() && !this.answerExpanded(),
  );

  protected readonly answerDomId = computed(
    () => `turn-answer-${this.message().id}`,
  );

  constructor() {
    // Rail only: measure the answer's content height. One observer per
    // mounted rail answer (the transcript window bounds them), released
    // when the answer unmounts or the bubble is destroyed.
    if (!this.railChrome) return;
    effect((onCleanup) => {
      const el = this.answerBody()?.nativeElement;
      if (!el) {
        this.answerOverflows.set(false);
        return;
      }
      const measure = () =>
        this.answerOverflows.set(el.scrollHeight > railClampPx());
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      onCleanup(() => observer.disconnect());
    });
  }

  /** Rail Show more / Show less for this message's answer. */
  protected toggleAnswerClamp(): void {
    const id = this.message().id;
    this.answerExpandedById.update((current) => {
      const next = new Map(current);
      next.set(id, !(current.get(id) ?? false));
      return next;
    });
  }

  /** Without a turn the message stands alone, so it is its turn's last. */
  protected readonly isLastOfTurn = computed(
    () => this.turn()?.isLastAssistant ?? true,
  );

  /**
   * Work log and answer of this message's tree (`splitTurnMessage`); `null`
   * without a tree (raw, system or error text), which renders as the answer.
   */
  protected readonly split = computed((): TurnMessageSplit | null => {
    const root = this.message().streamingState;
    if (!root) return null;
    return splitTurnMessage(root, {
      isLastAssistant: this.isLastOfTurn(),
      streaming: this.isStreaming(),
    });
  });

  /**
   * Id of the root's last child. A text child with a later sibling is
   * complete (`textClosed`), the rule of the root `'message'` case of
   * `ptah-execution-node`, which the log and answer rows replicate.
   */
  protected readonly lastChildId = computed((): string | null => {
    const children = this.message().streamingState?.children ?? [];
    return children.length > 0 ? children[children.length - 1].id : null;
  });

  protected readonly hasLog = computed(
    () => (this.split()?.log.length ?? 0) > 0,
  );

  /** `aria-controls` target of the disclosure row: the first message's log. */
  protected readonly logDomId = computed((): string | null => {
    const turn = this.turn();
    if (!turn) return null;
    return turn.isFirstAssistant
      ? `turn-log-${turn.turnId}`
      : `turn-log-${turn.turnId}-${turn.index}`;
  });

  /** `aria-controls` target of the Knowledge used strip. */
  protected readonly knowledgePanelId = computed(
    () => `turn-knowledge-${this.turn()?.turnId ?? this.message().id}`,
  );

  /** `aria-controls` target of `Show activity`. */
  protected readonly panelId = computed(
    () => `turn-activity-${this.turn()?.turnId ?? this.message().id}`,
  );

  /**
   * True in a New Project wizard tab: its tool lines stay behind the
   * disclosure row, because the project page shows the progress.
   */
  protected readonly wizardTab = computed((): boolean => {
    const tabId = this.sessionContext?.() ?? this.tabManager.activeTabId();
    if (!tabId) return false;
    return usesProjectPage(
      this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab,
      this.pageHostAvailable(),
    );
  });

  /**
   * The user's per-turn choice, else open only while streaming in `full`
   * (never in a wizard tab, which starts collapsed).
   */
  protected readonly logExpanded = computed(
    () =>
      this.logOpen() ??
      (!this.wizardTab() && this.isStreaming() && this.viewMode() === 'full'),
  );

  /** Disclosure row: first message of a turn with any non-text row, or active Antigravity generating turn. */
  protected readonly disclosureLabel = computed((): TurnElapsedLabel | null => {
    const turn = this.turn();
    const generating = turn?.generatingStatus;
    if (!turn || !turn.isFirstAssistant) return null;
    if (!turn.hasActivity && !generating) return null;
    const label = generating
      ? turnElapsedLabel(turn, true, this.now(), {
          verb: generating.backgroundWorking
            ? 'Working in background'
            : 'Working',
          primaryStartTs: generating.startedAt,
        })
      : turnElapsedLabel(turn, this.turnLive(), this.now());
    if (!this.wizardTab()) return label;
    const steps = this.turnCounts().tools;
    const count = `${steps} ${steps === 1 ? 'step' : 'steps'}`;
    return {
      live: label.live,
      text: label.live
        ? `Working: updating the project page - ${count}`
        : `Done: ${count}`,
    };
  });

  /** Advisory stall warning shown on the active Antigravity generating row. */
  protected readonly disclosureExtraMeta = computed((): readonly string[] =>
    formatTurnStallNotice(this.turn()?.generatingStatus?.stallNotice),
  );

  protected readonly disclosureMetaTone = computed<'muted' | 'warning'>(() =>
    this.turn()?.generatingStatus?.stallNotice ? 'warning' : 'muted',
  );

  /** Count meta of the disclosure row, summed over the turn (B-4). */
  protected readonly turnCounts = computed(() => {
    const turn = this.turn();
    if (!turn) return { tools: 0, files: 0 };
    const totals = summarizeTurnMetrics(turn);
    return { tools: totals.toolCount.value, files: totals.filesChanged.value };
  });

  /** Compact mode, live turn: the newest log row as a one-line peek (§3.8). */
  protected readonly disclosurePeek = computed((): string | null =>
    this.viewMode() === 'compact' && this.turnLive()
      ? (this.split()?.peek ?? null)
      : null,
  );

  /** Action row: last message of a settled turn (§3.6). */
  protected readonly showActions = computed(
    () =>
      this.isLastOfTurn() &&
      !this.turnLive() &&
      !this.isStreaming() &&
      !(
        this.message().isInterrupted &&
        !this.message().streamingState &&
        !this.message().rawContent
      ),
  );

  /** `Show activity` is hidden when every panel item is unknown (§3.11). */
  protected readonly canShowActivity = computed(() => {
    const turn = this.turn();
    return turn !== null && turnHasActivityData(turn);
  });

  /**
   * `ptah-ui` fence rendering context for the execution tree: built only for
   * an assistant message on Electron (the same `isElectron` source of truth
   * as `electronOnlySurface`). `null` in VS Code and for every other role, so
   * the tree renders fences as ordinary code blocks. Carries the turn's
   * source snapshot (PR C) for the block's `$diff`/`$tests`/`$usage` sources.
   */
  protected readonly ptahUiContext = computed(
    (): PtahUiNodeContext | null => {
      if (!this.vscode.isElectron) return null;
      const msg = this.message();
      if (msg.role !== 'assistant') return null;
      return {
        messageId: msg.id,
        orderKey: this.ptahUiOrderKey(),
        snapshot: this.ptahUiSnapshot(),
      };
    },
    { equal: samePtahUiContext },
  );

  /**
   * True for the user message the Claude SDK injects after `/compact`:
   *   "This session is being continued from a previous conversation …"
   * Rendered inside a collapsible wrapper that defaults to collapsed so the
   * multi-screen continuation summary doesn't dominate the scrollback.
   */
  readonly isCompactionContinuation = computed((): boolean => {
    const msg = this.message();
    if (msg.role !== 'user') return false;
    const raw = (msg.rawContent ?? '').trimStart();
    return raw.startsWith(
      'This session is being continued from a previous conversation',
    );
  });

  /** Collapse state for the compaction continuation user bubble. Defaults to collapsed. */
  readonly isContinuationCollapsed = signal(true);

  /**
   * User message display content with <system-reminder> tags stripped.
   * The backend wraps attachment instructions in <system-reminder> XML
   * so the frontend can hide them from the user bubble while keeping
   * them visible to the LLM. Matches the stripping pattern used in
   * CodeOutputComponent and ToolInputDisplayComponent. The rest is typed
   * text, so `toUserMessageMarkdown` keeps its tags, backslashes and line
   * breaks literal before it reaches the markdown renderer.
   */
  readonly userDisplayContent = computed(() => {
    const raw = this.message().rawContent || '';
    return toUserMessageMarkdown(
      raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim(),
    );
  });

  /**
   * The sender label for a turn injected by another session, or `null` when
   * this is an ordinary turn the person watching typed.
   *
   * `null` is returned ONLY when the field is absent. An empty or
   * whitespace-only label still renders the peer bubble, under the neutral
   * wording — an unnamed sender must never suppress the message or disguise it
   * as the user's own words. The neutral text matches the backend's
   * `NEUTRAL_PEER_LABEL` (`agent-sdk/src/lib/sdk-message-transformer.ts`),
   * restated here because a frontend lib may not import a backend one and the
   * constant does not live in `libs/shared`.
   */
  readonly inboundPeerLabel = computed((): string | null => {
    const peer = this.message().inboundPeer;
    if (!peer) return null;
    const trimmed = peer.label.trim();
    return trimmed.length > 0 ? trimmed : 'peer session';
  });

  /** Pre-computed image count label to avoid triple signal reads in template */
  readonly imageCountLabel = computed(() => {
    const count = this.message().imageCount;
    if (!count) return '';
    return `${count} ${count === 1 ? 'image' : 'images'}`;
  });

  /**
   * Permission lookup function to pass to execution tree
   * Enables tool cards to check if they have pending permissions
   */
  protected getPermissionForTool = (
    toolCallId: string,
  ): PermissionRequest | null => {
    const lookup = this.permissionLookup();
    return lookup
      ? lookup(toolCallId)
      : this.chatStore.getPermissionForTool(toolCallId);
  };

  /**
   * Handle permission response from execution tree
   * Delegates to ChatStore for state management
   */
  protected onPermissionResponse(response: PermissionResponse): void {
    if (this.permissionLookup()) this.permissionResponded.emit(response);
    else this.chatStore.handlePermissionResponse(response);
  }

  /** Click handler for the "Branch from here" action on user bubbles. */
  protected onBranchClick(): void {
    this.branchRequested.emit(this.message().id);
  }

  /** Click handler for the "Rewind to here" action on user bubbles. */
  protected onRewindClick(): void {
    if (!this.isSessionActive()) return;
    this.rewindRequested.emit(this.message().id);
  }

  /** Disclosure row: report the requested open state for this turn. */
  protected onLogToggled(open: boolean): void {
    const turn = this.turn();
    if (turn) this.logToggled.emit({ turnId: turn.turnId, open });
  }

  /** `Show activity`: toggle the panel; focus stays on the button (§3.6). */
  protected toggleActivity(): void {
    this.activityOpen.update((open) => !open);
  }

  /** Toggle the collapsed state of the compaction-continuation user bubble. */
  protected toggleContinuationCollapse(): void {
    this.isContinuationCollapsed.update((v) => !v);
  }

  protected formatTime(timestamp: number): string {
    const date = new Date(timestamp);
    return date.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  }

  protected formatDateTime(timestamp: number): string {
    return new Date(timestamp).toISOString();
  }

  /**
   * Extract file name from a full path
   */
  protected getFileName(filePath: string): string {
    const parts = filePath.split(/[/\\]/);
    return parts[parts.length - 1] || filePath;
  }

  /**
   * Determine the appropriate icon for a file based on its extension
   * Returns the icon reference for lucide-angular
   */
  protected getFileIcon(
    filePath: string,
  ): typeof FileText | typeof Image | typeof Folder {
    const ext = filePath.split('.').pop()?.toLowerCase() || '';
    const imageExts = [
      'jpg',
      'jpeg',
      'png',
      'gif',
      'svg',
      'webp',
      'bmp',
      'ico',
    ];
    const isDirectory =
      !filePath.includes('.') ||
      filePath.endsWith('/') ||
      filePath.endsWith('\\');

    if (isDirectory) return Folder;
    if (imageExts.includes(ext)) return Image;
    return FileText;
  }

  /**
   * Check if the file path represents a folder
   */
  protected isFolder(filePath: string): boolean {
    return (
      !filePath.includes('.') ||
      filePath.endsWith('/') ||
      filePath.endsWith('\\')
    );
  }
}
