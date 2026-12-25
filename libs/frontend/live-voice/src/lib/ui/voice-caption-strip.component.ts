import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import type {
  VoiceCaption,
  VoiceCaptionExit,
} from '../state/voice-state.types';

/** Longest caption text shown; longer sentences show their latest words. */
export const CAPTION_MAX_CHARS = 140;
/** Above this length the sentence likely wraps, so the strip adds a speaker eyebrow. */
const CAPTION_ONE_LINE_CHARS = 72;
const FADE_OUT_MS = 400;
const CUT_OUT_MS = 120;
/** Screen readers hear a finished sentence once it has been on screen this long. */
export const CAPTION_ANNOUNCE_DEBOUNCE_MS = 400;
/** Oldest queued announcements are dropped beyond this, so a long reply cannot back up. */
const CAPTION_ANNOUNCE_QUEUE_MAX = 6;
const ZERO_WIDTH_SPACE = '\u200B';

/** Keeps the tail of a long sentence, cut at a word boundary, behind an ellipsis. */
export function captionTail(text: string, max = CAPTION_MAX_CHARS): string {
  if (text.length <= max) return text;
  const tail = text.slice(text.length - max);
  const space = tail.indexOf(' ');
  const words =
    space >= 0 && space < tail.length - 1 ? tail.slice(space + 1) : tail;
  return `…${words}`;
}

/**
 * Dock caption: the sentence Ptah is speaking, or what the user said, in the
 * dock's left column beside the orb (dock spec §2.1). It flows in the column,
 * takes its alignment from it and clamps to two lines. The strip itself is visual (`aria-hidden`); a separate polite status region
 * announces only finished agent sentences and the user's final transcript.
 */
@Component({
  selector: 'ptah-voice-caption-strip',
  standalone: true,
  imports: [PtahBadgeDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'caption-host' },
  styles: `
    :host {
      display: block;
      min-width: 0;
      text-align: inherit;
      pointer-events: none;
    }
    .caption-strip {
      max-width: 100%;
      opacity: 1;
      animation: caption-in 120ms ease-out;
      transition: opacity 400ms ease-out;
    }
    .caption-strip.leaving {
      opacity: 0;
    }
    .caption-strip.cut {
      transition-duration: 120ms;
    }
    .caption-line {
      animation: caption-in 160ms ease-out;
    }
    .caption-text {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
      overflow-wrap: anywhere;
      font-size: 14px;
      line-height: 20px;
    }
    .caption-text.agent {
      font-weight: 500;
    }
    .caption-text.status {
      -webkit-line-clamp: 1;
    }
    .eyebrow {
      font-size: 10px;
      line-height: 14px;
    }
    .held-badge {
      margin-bottom: 4px;
    }
    .caption-strip.reduced,
    .caption-strip.reduced .caption-line {
      animation: none;
      transition: none;
    }
    @media (prefers-reduced-motion: reduce) {
      .caption-strip,
      .caption-line {
        animation: none;
        transition: none;
      }
    }
    @keyframes caption-in {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }
  `,
  template: `
    @if (shown(); as line) {
      <div
        class="caption-strip text-base-content"
        data-testid="caption-strip"
        aria-hidden="true"
        [class.leaving]="leaving()"
        [class.cut]="exit() === 'cut'"
        [class.reduced]="reducedMotion()"
      >
        @for (item of [line]; track lineKey(item)) {
          <div class="caption-line">
            @if (multiline() && item.role !== 'status') {
              <p
                class="eyebrow font-semibold uppercase tracking-widest"
                [class.text-state-need]="item.role === 'agent'"
                [class.text-base-content-muted]="item.role !== 'agent'"
              >
                {{ item.role === 'user' ? 'You' : 'Ptah' }}
              </p>
            }
            @if (item.role === 'held') {
              <span
                ptahBadge
                appearance="outline"
                class="held-badge"
                data-testid="caption-held-badge"
                >Held</span
              >
            }
            <p
              class="caption-text"
              [class.agent]="item.role === 'agent' || item.role === 'held'"
              [class.held]="item.role === 'held'"
              [class.user]="item.role === 'user'"
              [class.status]="item.role === 'status'"
              [class.text-base-content-muted]="item.role !== 'agent'"
            >
              {{ text() }}
            </p>
          </div>
        }
      </div>
    }
    <p
      class="sr-only"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="caption-announcer"
    >
      {{ announcement() }}
    </p>
  `,
})
export class VoiceCaptionStripComponent {
  public readonly caption = input<VoiceCaption | null>(null);
  public readonly exit = input<VoiceCaptionExit>('fade');
  public readonly reducedMotion = input(false);
  /**
   * True while the microphone captures. A screen reader speaking through the
   * speakers would be transcribed into the draft, so announcements wait in the
   * queue and play once the mic closes.
   */
  public readonly micOpen = input(false);

  protected readonly shown = signal<VoiceCaption | null>(null);
  protected readonly leaving = signal(false);
  protected readonly announcement = signal('');
  protected readonly text = computed(() =>
    captionTail(this.shown()?.text ?? ''),
  );
  protected readonly multiline = computed(
    () => this.text().length > CAPTION_ONE_LINE_CHARS,
  );

  private leaveTimer: ReturnType<typeof setTimeout> | null = null;
  private announceTimer: ReturnType<typeof setTimeout> | null = null;
  /** What the strip shows once the current exit finishes (a hint, or nothing). */
  private afterLeave: VoiceCaption | null = null;
  private lastQueuedSeq: number | null = null;
  private readonly pendingAnnouncements: string[] = [];

  public constructor() {
    effect(() => {
      const caption = this.caption();
      untracked(() => this.present(caption));
    });
    effect(() => {
      const caption = this.caption();
      untracked(() => this.scheduleAnnouncement(caption));
    });
    effect(() => {
      const open = this.micOpen();
      untracked(() => {
        if (
          !open &&
          this.announceTimer === null &&
          this.pendingAnnouncements.length > 0
        )
          this.scheduleFlush();
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.clearLeaveTimer();
      if (this.announceTimer !== null) clearTimeout(this.announceTimer);
    });
  }

  protected lineKey(line: VoiceCaption): string {
    return `${line.role}:${line.seq}:${line.text}`;
  }

  /**
   * The page swaps a muted selection hint in as soon as a spoken line clears,
   * so a hint replacing a spoken or heard line is held back until that line's
   * fade or cut has played; only then does the hint appear.
   */
  private present(caption: VoiceCaption | null): void {
    const current = this.shown();
    const spokenShowing = !!current && current.role !== 'status';
    if (
      caption &&
      (caption.role !== 'status' || !spokenShowing || this.reducedMotion())
    ) {
      this.clearLeaveTimer();
      this.afterLeave = null;
      this.leaving.set(false);
      this.shown.set(caption);
      return;
    }
    this.afterLeave = caption;
    if (this.leaveTimer !== null || !current) return;
    if (this.reducedMotion()) {
      this.shown.set(null);
      this.leaving.set(false);
      return;
    }
    this.leaving.set(true);
    this.leaveTimer = setTimeout(
      () => {
        this.leaveTimer = null;
        this.shown.set(this.afterLeave);
        this.afterLeave = null;
        this.leaving.set(false);
      },
      this.exit() === 'cut' ? CUT_OUT_MS : FADE_OUT_MS,
    );
  }

  /**
   * Status hints, held sentences and repeats are never announced; partial words
   * never reach the store. A held sentence is announced when it plays as an
   * agent line. Each finished line waits in order, so short consecutive
   * sentences are all announced instead of the later one cancelling the earlier.
   */
  private scheduleAnnouncement(caption: VoiceCaption | null): void {
    if (!caption || caption.role === 'status' || caption.role === 'held')
      return;
    if (caption.seq === this.lastQueuedSeq) return;
    this.lastQueuedSeq = caption.seq;
    this.pendingAnnouncements.push(
      caption.role === 'user'
        ? `You said: ${caption.text}`
        : `Ptah: ${caption.text}`,
    );
    if (this.pendingAnnouncements.length > CAPTION_ANNOUNCE_QUEUE_MAX)
      this.pendingAnnouncements.shift();
    if (this.announceTimer === null) this.scheduleFlush();
  }

  /** While the mic is open the queue is kept; the micOpen effect restarts it. */
  private scheduleFlush(): void {
    this.announceTimer = setTimeout(() => {
      this.announceTimer = null;
      if (this.micOpen()) return;
      const next = this.pendingAnnouncements.shift();
      if (next !== undefined) this.announce(next);
      if (this.pendingAnnouncements.length > 0) this.scheduleFlush();
    }, CAPTION_ANNOUNCE_DEBOUNCE_MS);
  }

  /**
   * An identical sentence would leave the region's text unchanged, so screen
   * readers would stay silent. A zero-width space toggles on repeats to force
   * a text change without anything audible.
   */
  private announce(text: string): void {
    this.announcement.set(
      this.announcement() === text ? `${text}${ZERO_WIDTH_SPACE}` : text,
    );
  }

  private clearLeaveTimer(): void {
    if (this.leaveTimer === null) return;
    clearTimeout(this.leaveTimer);
    this.leaveTimer = null;
  }
}
