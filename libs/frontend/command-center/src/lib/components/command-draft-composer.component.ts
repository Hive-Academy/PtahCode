import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { LucideAngularModule, Send } from 'lucide-angular';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahTextareaDirective,
} from '@ptah-extension/ui';
import type { CommandMicState } from '../model/command-center.store';
import type {
  ClipSlotId,
  DraftSegment,
  NarrationDraftSnapshot,
} from '../model/narration-draft';

type FailedClip = Extract<DraftSegment, { kind: 'clip' }>;

/** Mic states in which the draft is being captured or sent. */
const CAPTURING: ReadonlySet<CommandMicState> = new Set<CommandMicState>([
  'narrating',
  'narration-paused',
  'ptt-held',
  'sending',
]);

const STATE_WORD: Partial<Record<CommandMicState, string>> = {
  narrating: 'Narrating',
  'narration-paused': 'Paused',
  'ptt-held': 'Talking',
  'hands-free-listening': 'Listening',
  'hands-free-paused': 'Paused',
  sending: 'Sending',
};

const HINT: Partial<Record<CommandMicState, string>> = {
  narrating: 'Press Enter or say "that\'s all" to send. Shift+Enter adds a line. Esc cancels.',
  'narration-paused':
    'Press Enter or say "that\'s all" to send. Shift+Enter adds a line. Esc cancels.',
  'ptt-held': 'Release to send. Esc cancels.',
  'hands-free-listening': 'A pause sends. Enter sends now. Esc cancels.',
  'hands-free-paused': 'A pause sends. Enter sends now. Esc cancels.',
};

let nextComposerId = 0;

/**
 * The single Command Center draft: typed and spoken text in one textarea. It renders the
 * store's draft snapshot and reports edits and send requests; it owns no draft state.
 * Esc handling lives on the page host (design §3), so this component only handles Enter.
 */
@Component({
  selector: 'ptah-command-draft-composer',
  standalone: true,
  imports: [
    LucideAngularModule,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahTextareaDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host { display: block; min-width: 0; }
    .composer {
      border-radius: var(--glass-radius-inner, 0.875rem);
    }
    .composer:focus-within { border-color: var(--color-warning); }
    .composer[data-live] {
      border-color: var(--color-warning);
      box-shadow: inset 3px 0 0 var(--color-warning);
    }
    .draft-input {
      field-sizing: content;
      resize: none;
      min-height: 2.5rem;
      max-height: 144px;
      overflow-y: auto;
    }
    .composer[data-live] .draft-input { min-height: 64px; }
    .live-dot { animation: ptah-pulse 1.4s ease-in-out infinite; }
    .live-dot[data-still] { animation: none; opacity: 0.55; }
    .pending-dots > span { animation: ptah-pulse 1.4s ease-in-out infinite; }
    .pending-dots > span:nth-child(2) { animation-delay: 0.2s; }
    .pending-dots > span:nth-child(3) { animation-delay: 0.4s; }
    @media (prefers-reduced-motion: reduce) {
      .live-dot, .pending-dots > span { animation: none; }
    }
  `,
  template: `
    <div class="composer flex flex-col gap-1 border border-base-content bg-base-100 px-2 py-1 text-base-content"
      data-testid="draft-composer" [attr.data-live]="expanded() ? '' : null">
      @if (showHead()) {
        <div class="draft-head flex min-w-0 items-center gap-2 text-xs">
          @if (stateWord(); as word) {
            <span class="live-dot inline-block h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden="true"
              [attr.data-still]="paused() ? '' : null"></span>
            <span class="font-medium">{{ word }}</span>
            <span class="tabular-nums text-base-content-muted" data-testid="draft-elapsed">{{ elapsedLabel() }}</span>
          }
          @if (answersQuestion()) {
            <span ptahBadge tone="warn" class="ml-auto" data-testid="draft-badge">Answers Ptah's question</span>
          } @else if (followUp()) {
            <span ptahBadge tone="info" class="ml-auto" data-testid="draft-badge">Sends as a follow-up</span>
          }
        </div>
      }
      <div class="flex min-w-0 items-end gap-1">
        <label class="sr-only" [attr.for]="inputId">Message draft</label>
        <textarea #draftInput ptahTextarea size="sm" rows="1"
          class="draft-input min-w-0 flex-1 border-0 bg-transparent px-1 text-xs placeholder:text-base-content-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
          [id]="inputId" [value]="draft().text" [readOnly]="sending()"
          [attr.placeholder]="placeholder()" [attr.aria-describedby]="describedBy()"
          (input)="onInput($event)" (keydown.enter)="onEnter($event)"></textarea>
        <button type="button" ptahIconButton size="sm" data-testid="draft-send"
          [label]="sendLabel()" [disabled]="!canSend()"
          (click)="requestSubmit()">
          <lucide-angular [img]="Send" class="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      @if (showFoot()) {
        <div class="draft-foot flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          @if (draft().pendingClips > 0) {
            <span class="flex items-center gap-1 text-base-content-muted" data-testid="draft-pending">
              <span class="pending-dots flex gap-0.5" aria-hidden="true">
                <span class="h-1 w-1 rounded-full bg-current"></span>
                <span class="h-1 w-1 rounded-full bg-current"></span>
                <span class="h-1 w-1 rounded-full bg-current"></span>
              </span>
              Transcribing…
            </span>
          }
          @if (hint(); as hintText) {
            <span class="ml-auto text-base-content-muted" data-testid="draft-hint">{{ hintText }}</span>
          }
        </div>
      }
      @for (clip of failedClips(); track clip.id.generation + ':' + clip.id.seq) {
        <div role="alert" class="flex flex-wrap items-center gap-2 text-[11px] text-state-err" data-testid="draft-failed-clip">
          <span>Couldn't transcribe the last part.</span>
          <button type="button" ptahButton variant="ghost" size="xs" [disabled]="sending()" (click)="retryClip.emit(clip.id)">Retry</button>
          <button type="button" ptahButton variant="ghost" size="xs" [disabled]="sending()" (click)="removeClip.emit(clip.id)">Remove</button>
        </div>
      }
    </div>
  `,
})
export class CommandDraftComposerComponent {
  public readonly Send = Send;
  public readonly inputId = `command-draft-${++nextComposerId}`;

  public readonly draft = input.required<NarrationDraftSnapshot>();
  public readonly micState = input.required<CommandMicState>();
  /** True when an accepted send would go out as a follow-up to running work. */
  public readonly followUp = input(false);
  /** True while a supported ordinary question is pending: the draft answers it. */
  public readonly answersQuestion = input(false);
  /** Id of the dock status line that describes the draft (design §4). */
  public readonly describedBy = input<string | null>(null);

  /** Full visible draft text after a user edit. */
  public readonly draftEdit = output<string>();
  /** Send the draft (Send button or Enter). The dock maps it to Done while capturing. */
  public readonly submitDraft = output<void>();
  public readonly retryClip = output<ClipSlotId>();
  public readonly removeClip = output<ClipSlotId>();

  private readonly draftInput = viewChild.required<ElementRef<HTMLTextAreaElement>>('draftInput');
  private readonly liveSince = signal<number | null>(null);
  private readonly now = signal(Date.now());

  public readonly sending = computed(() => this.micState() === 'sending');
  public readonly paused = computed(() => {
    const state = this.micState();
    return state === 'narration-paused' || state === 'hands-free-paused' || state === 'sending';
  });
  private readonly hasContent = computed(() => {
    const draft = this.draft();
    return draft.text.trim().length > 0 || draft.pendingClips > 0 || draft.failedClip;
  });
  /** Capturing, or hands-free with speech in the draft: the composer expands in place. */
  public readonly expanded = computed(() => {
    const state = this.micState();
    if (CAPTURING.has(state)) return true;
    return (state === 'hands-free-listening' || state === 'hands-free-paused') && this.hasContent();
  });
  public readonly stateWord = computed(() =>
    this.expanded() ? (STATE_WORD[this.micState()] ?? null) : null,
  );
  public readonly showHead = computed(
    () =>
      this.expanded() ||
      ((this.followUp() || this.answersQuestion()) && this.draft().text.trim().length > 0),
  );
  public readonly hint = computed(() => (this.expanded() ? (HINT[this.micState()] ?? null) : null));
  public readonly showFoot = computed(() => this.draft().pendingClips > 0 || this.hint() !== null);
  public readonly failedClips = computed(() =>
    this.draft().segments.filter(
      (segment): segment is FailedClip => segment.kind === 'clip' && segment.state === 'failed',
    ),
  );
  public readonly placeholder = computed(() =>
    this.expanded() ? 'Start talking. Your words appear here.' : 'Type or narrate a message for Ptah',
  );
  public readonly canSend = computed(() => !this.sending() && this.draft().text.trim().length > 0);
  public readonly sendLabel = computed(() =>
    this.followUp() ? 'Send as a follow-up (Enter)' : 'Send message (Enter)',
  );
  public readonly elapsedLabel = computed(() => {
    const since = this.liveSince();
    const seconds = since === null ? 0 : Math.max(0, Math.floor((this.now() - since) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  });

  public constructor() {
    // One coarse clock while the draft is live; released when it collapses or on destroy.
    effect((onCleanup) => {
      if (!this.expanded()) {
        this.liveSince.set(null);
        return;
      }
      if (untracked(this.liveSince) === null) {
        const start = Date.now();
        this.now.set(start);
        this.liveSince.set(start);
      }
      if (this.sending()) return;
      const timer = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(timer));
    });
  }

  public focusDraft(): void {
    this.draftInput().nativeElement.focus();
  }

  public onInput(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement && !this.sending()) this.draftEdit.emit(target.value);
  }

  /** Enter sends; Shift+Enter keeps the newline; IME candidate selection is never a send. */
  public onEnter(event: Event): void {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (this.sending()) return;
    if (this.expanded() || this.draft().text.trim()) this.submitDraft.emit();
  }

  public requestSubmit(): void {
    if (this.canSend()) this.submitDraft.emit();
  }
}
