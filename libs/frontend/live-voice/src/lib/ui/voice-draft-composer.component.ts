import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import { LucideAngularModule, Pencil, Send, X } from 'lucide-angular';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahTextareaDirective,
} from '@ptah-extension/ui';
import type { VoiceMicState } from '../state/voice-state.types';
import type {
  ClipSlotId,
  DraftSegment,
  NarrationDraftSnapshot,
} from '../model/narration-draft';

type FailedClip = Extract<DraftSegment, { kind: 'clip' }>;

/**
 * Mic states in which Esc belongs to the page (cancel), not the field. Hands-free listening
 * counts only with a draft, as in `resolveDockKeydown`: listening with nothing to discard,
 * Esc collapses the field.
 */
const CAPTURING: ReadonlySet<VoiceMicState> = new Set<VoiceMicState>([
  'narrating',
  'narration-paused',
  'ptt-held',
]);

let nextComposerId = 0;

/**
 * The dock's typing zone (dock spec §4): one editable draft shared by voice and typing (D3).
 * Collapsed, it shows only a draft row (Draft tag, preview, Send, Edit, Discard) when the draft
 * has text; open, a 1 to 4 row field with Send, the only filled button in the dock. It renders
 * the store's draft snapshot and reports intents; it owns no draft state.
 */
@Component({
  selector: 'ptah-voice-draft-composer',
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
    :host {
      display: block;
      min-width: 0;
    }
    :host(:empty) {
      display: none;
    }
    .draft-tag {
      color: var(--ptah-state-you);
    }
    .draft-input {
      field-sizing: content;
      resize: none;
      min-height: 2.25rem;
      max-height: calc(4lh + 1rem);
      overflow-y: auto;
    }
    /* The 2px keyboard ring of every other dock control (VR-13). The id inside :is() matches the
       specificity of the glass field focus rule in ptah-form-controls.css (a 1px band); the
       repeated class makes this rule win over it. */
    .draft-input.draft-input.draft-input[data-ptah-control]:focus-visible:is(
        .textarea,
        #ptah-control
      ) {
      outline: 2px solid oklch(var(--bc));
      outline-offset: 2px;
      box-shadow: none;
    }
  `,
  template: `
    @if (showDraftRow()) {
      <div
        class="draft-row flex min-w-0 items-center gap-2 text-xs"
        data-testid="draft-row"
      >
        <span class="draft-tag shrink-0 font-semibold">Draft</span>
        <span
          class="min-w-0 flex-1 truncate text-base-content"
          data-testid="draft-preview"
          [title]="draft().text"
          >{{ draft().text }}</span
        >
        <button
          type="button"
          ptahButton
          variant="primary"
          size="sm"
          data-testid="draft-row-send"
          [disabled]="!canSend()"
          (click)="requestSubmit()"
        >
          {{ sendText() }}
        </button>
        <button
          type="button"
          ptahIconButton
          variant="ghost"
          size="sm"
          label="Edit the draft"
          data-testid="draft-edit"
          (click)="openField.emit()"
        >
          <lucide-angular [img]="Pencil" class="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          ptahIconButton
          variant="ghost"
          size="sm"
          label="Discard the draft"
          data-testid="draft-discard"
          [disabled]="sending()"
          (click)="discard.emit()"
        >
          <lucide-angular [img]="X" class="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    }
    <!-- No static display class: one would beat the hidden attribute and keep the zone's height (VR-01). -->
    <div
      class="draft-field min-w-0 flex-col gap-1"
      data-testid="draft-composer"
      [id]="zoneId"
      [class.flex]="open()"
      [class.hidden]="!open()"
      [hidden]="!open()"
    >
      <div class="flex min-w-0 items-end gap-2">
        <label class="sr-only" [attr.for]="inputId">Message draft</label>
        <textarea
          #draftInput
          ptahTextarea
          size="sm"
          rows="1"
          class="draft-input min-w-0 flex-1 text-sm"
          [id]="inputId"
          [value]="draft().text"
          [readOnly]="sending()"
          [attr.placeholder]="placeholder()"
          [attr.aria-describedby]="describedBy()"
          (input)="onInput($event)"
          (keydown.enter)="onEnter($event)"
          (keydown.escape)="onEscape($event)"
        ></textarea>
        <button
          type="button"
          ptahButton
          variant="primary"
          size="sm"
          data-testid="draft-send"
          [disabled]="!canSend()"
          (click)="requestSubmit()"
        >
          <lucide-angular [img]="Send" class="h-4 w-4" aria-hidden="true" />{{
            sendText()
          }}
        </button>
      </div>
      @if (answersQuestion()) {
        <span ptahBadge tone="warn" class="self-start" data-testid="draft-badge"
          >Answers Ptah's question</span
        >
      } @else if (followUp()) {
        <span
          class="text-[11px] text-base-content-muted"
          data-testid="draft-hint"
          >Sent as a follow-up. Your work keeps running.</span
        >
      }
    </div>
    @if (failedClips().length > 0) {
      <div class="flex min-w-0 flex-wrap gap-2">
        @for (
          clip of failedClips();
          track clip.id.generation + ':' + clip.id.seq
        ) {
          <span
            role="alert"
            class="flex items-center gap-1 rounded-full border border-base-300 px-2 text-[11px] text-state-err"
            data-testid="draft-failed-clip"
          >
            Couldn't transcribe the last part.
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="xs"
              [disabled]="sending()"
              (click)="retryClip.emit(clip.id)"
            >
              Retry
            </button>
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="xs"
              [disabled]="sending()"
              (click)="removeClip.emit(clip.id)"
            >
              Remove
            </button>
          </span>
        }
      </div>
    }
  `,
})
export class VoiceDraftComposerComponent {
  public readonly Send = Send;
  public readonly Pencil = Pencil;
  public readonly X = X;
  public readonly inputId = `command-draft-${++nextComposerId}`;
  /** Id of the typing zone, for the dock's keyboard toggle `aria-controls`. */
  public readonly zoneId = `${this.inputId}-zone`;

  public readonly draft = input.required<NarrationDraftSnapshot>();
  public readonly micState = input.required<VoiceMicState>();
  /** The typing field is open; collapsed it takes no height. */
  public readonly open = input(false);
  /** True when an accepted send would go out as a follow-up to running work. */
  public readonly followUp = input(false);
  /** True while a supported ordinary question is pending: the draft answers it. */
  public readonly answersQuestion = input(false);
  /** Id of the dock status line that describes the draft. */
  public readonly describedBy = input<string | null>(null);

  /** Full visible draft text after a user edit. */
  public readonly draftEdit = output<string>();
  /** Send the draft (Send button or Enter). */
  public readonly submitDraft = output<void>();
  public readonly retryClip = output<ClipSlotId>();
  public readonly removeClip = output<ClipSlotId>();
  /** Edit on the draft row: open the field. */
  public readonly openField = output<void>();
  /** Esc in the field while the mic is not capturing: collapse, the draft is kept. */
  public readonly closeField = output<void>();
  /** Discard on the draft row. */
  public readonly discard = output<void>();

  private readonly draftInput =
    viewChild.required<ElementRef<HTMLTextAreaElement>>('draftInput');

  public readonly sending = computed(() => this.micState() === 'sending');
  public readonly hasText = computed(() => this.draft().text.trim().length > 0);
  public readonly showDraftRow = computed(() => !this.open() && this.hasText());
  public readonly failedClips = computed(() =>
    this.draft().segments.filter(
      (segment): segment is FailedClip =>
        segment.kind === 'clip' && segment.state === 'failed',
    ),
  );
  public readonly placeholder = computed(() =>
    this.followUp()
      ? 'Add a follow-up. It never interrupts the work.'
      : 'Type a message for Ptah',
  );
  public readonly canSend = computed(() => !this.sending() && this.hasText());
  public readonly sendText = computed(() =>
    this.followUp() ? 'Send follow-up' : 'Send',
  );

  public focusDraft(): void {
    this.draftInput().nativeElement.focus();
  }

  public onInput(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement && !this.sending())
      this.draftEdit.emit(target.value);
  }

  /** Enter sends; Shift+Enter keeps the newline; IME candidate selection is never a send. */
  public onEnter(event: Event): void {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
      return;
    event.preventDefault();
    if (this.canSend()) this.submitDraft.emit();
  }

  /** Esc collapses the field (the draft is kept); while capturing it stays the page's cancel. */
  public onEscape(event: Event): void {
    if (
      event instanceof KeyboardEvent &&
      (event.isComposing || event.keyCode === 229)
    )
      return;
    if (this.escapeCancels()) return;
    event.preventDefault();
    event.stopPropagation();
    this.closeField.emit();
  }

  private escapeCancels(): boolean {
    const state = this.micState();
    const hasDraft = this.hasText() || this.draft().pendingClips > 0;
    return (
      CAPTURING.has(state) || (state === 'hands-free-listening' && hasDraft)
    );
  }

  public requestSubmit(): void {
    if (this.canSend()) this.submitDraft.emit();
  }
}
