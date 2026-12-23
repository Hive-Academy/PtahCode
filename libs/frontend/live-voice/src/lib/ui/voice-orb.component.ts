import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
} from '@angular/core';
import {
  Activity,
  AudioLines,
  LucideAngularModule,
  type LucideIconData,
  MessageCircleQuestionMark,
  Mic,
  MicOff,
  TextCursorInput,
} from 'lucide-angular';
import { PtahTooltipDirective } from '@ptah-extension/ui';
import {
  type OrbGlyph,
  type OrbInk,
  type OrbView,
  orbTooltipOf,
} from '../state/orb-state';

const GLYPHS: Readonly<Record<OrbGlyph, LucideIconData>> = {
  mic: Mic,
  'mic-off': MicOff,
  question: MessageCircleQuestionMark,
  'text-cursor': TextCursorInput,
  'audio-lines': AudioLines,
  activity: Activity,
};

/** State inks; `you` is the theme's `--ptah-state-you` gold (D37). */
const INKS: Readonly<Record<OrbInk, string>> = {
  you: 'var(--ptah-state-you)',
  run: 'var(--state-ink-run, oklch(var(--in)))',
  need: 'var(--state-ink-need, oklch(var(--wa)))',
  err: 'var(--state-ink-err, oklch(var(--er)))',
  idle: 'var(--state-ink-idle, oklch(var(--bc)))',
};

/** Ink CSS value for a state ink (also used by the dock status word). */
export function orbInkVar(ink: OrbInk): string {
  return INKS[ink];
}

/** At most this many satellites orbit while agents work (dock spec §3). */
export const MAX_ORB_SATELLITES = 4;

type HoldSource = 'pointer' | 'key' | null;

/**
 * The dock orb: the one large voice control (dock spec §3). A 2D element so the dock works
 * when the stage canvas is unavailable. Every state has its own glyph, ring shape and word;
 * colour is never the only signal. In push-to-talk (action `hold`) press and release
 * replace the click. Presentational: it emits intents only.
 */
@Component({
  selector: 'ptah-voice-orb',
  standalone: true,
  imports: [LucideAngularModule, NgTemplateOutlet, PtahTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
    }
    /* --ptah-orb-size is the whole orb; the rest is the ring space around the core. */
    .orb {
      --box: 112px;
      --pad: 36px;
      --glyph: 28px;
      --sz: calc(var(--box) - var(--pad));
      position: relative;
      width: var(--box);
      height: var(--box);
      display: grid;
      place-items: center;
    }
    .orb[data-size='md'] {
      --box: var(--ptah-orb-size, 72px);
      --pad: 20px;
      --glyph: 20px;
    }
    .orb[data-size='sm'] {
      --box: var(--ptah-orb-size, 32px);
      --pad: 8px;
      --glyph: 14px;
    }
    .orb[data-size='md'] .bars {
      transform: scale(0.7);
    }
    .orb[data-size='sm'] .bars {
      transform: scale(0.42);
    }
    .core {
      width: var(--sz);
      height: var(--sz);
      border-radius: 50%;
      border: 2px solid var(--ink);
      background: color-mix(
        in srgb,
        var(--ink) var(--ptah-state-tint, 16%),
        oklch(var(--b2))
      );
      display: grid;
      place-items: center;
      padding: 0;
      position: relative;
      z-index: 2;
      cursor: pointer;
      transition: transform 150ms;
    }
    span.core {
      cursor: inherit;
    }
    button.core:hover {
      transform: scale(1.04);
    }
    button.core:active {
      transform: scale(0.97);
    }
    .core:focus-visible {
      outline: 2px solid oklch(var(--bc));
      outline-offset: 2px;
    }
    .core[aria-disabled='true'] {
      cursor: progress;
    }
    .glyph {
      width: var(--glyph);
      height: var(--glyph);
      color: var(--ink);
    }
    .ring {
      position: absolute;
      left: 50%;
      top: 50%;
      width: var(--sz);
      height: var(--sz);
      margin: calc(var(--sz) / -2) 0 0 calc(var(--sz) / -2);
      border-radius: 50%;
      border: 2px solid var(--ink);
      opacity: 0;
      pointer-events: none;
    }
    .arc,
    .sats,
    .bars {
      position: absolute;
      pointer-events: none;
      display: none;
    }
    .arc {
      inset: 0;
      width: 100%;
      height: 100%;
    }
    .arc circle {
      fill: none;
      stroke: var(--ink);
      stroke-width: 3;
      stroke-linecap: round;
      stroke-dasharray: 52 200;
    }
    .sats {
      inset: 0;
    }
    .sat {
      position: absolute;
      left: 50%;
      top: 50%;
      width: 10px;
      height: 10px;
      margin: -5px;
      border-radius: 50%;
      background: var(--ink);
      border: 2px solid oklch(var(--b2));
    }
    .bars {
      z-index: 3;
      align-items: center;
      gap: 3px;
      height: 28px;
    }
    .bar {
      width: 4px;
      height: 8px;
      border-radius: 2px;
      background: var(--ink);
    }
    .orb[data-state='idle'] .ring-a {
      opacity: 0.35;
      transform: scale(1.18);
      border-width: 1px;
      animation: orb-breathe 4s ease-in-out infinite;
    }
    .orb[data-state='listening'] .ring {
      --reach: calc(1.25 + var(--lvl) * 0.5);
      animation: orb-ripple 1.6s ease-out infinite;
    }
    .orb[data-state='listening'] .ring-b {
      animation-delay: 0.8s;
    }
    .orb[data-state='listening'] .core {
      box-shadow: 0 0 0 calc(2px + var(--lvl) * 6px)
        color-mix(in srgb, var(--ink) 30%, transparent);
    }
    .orb[data-state='transcribing'] .arc {
      display: block;
      animation: orb-spin 1.1s linear infinite;
    }
    .orb[data-state='speaking'] .bars {
      display: flex;
    }
    .orb[data-state='speaking'] .glyph {
      display: none;
    }
    .orb[data-state='speaking'] .bar {
      animation: orb-eq 1s ease-in-out infinite;
    }
    .orb[data-state='speaking'] .bar:nth-child(2) {
      animation-delay: 0.15s;
    }
    .orb[data-state='speaking'] .bar:nth-child(3) {
      animation-delay: 0.3s;
    }
    .orb[data-state='speaking'] .bar:nth-child(4) {
      animation-delay: 0.45s;
    }
    .orb[data-state='speaking'] .bar:nth-child(5) {
      animation-delay: 0.6s;
    }
    .orb[data-state='speaking'] .ring {
      --reach: 1.35;
      animation: orb-ripple 2.4s ease-out infinite;
    }
    .orb[data-state='speaking'] .ring-b {
      animation-delay: 1.2s;
    }
    .orb[data-held] .bar,
    .orb[data-held] .ring {
      animation-play-state: paused;
    }
    .orb[data-state='working'] .ring-a {
      opacity: 0.5;
      border-style: dashed;
      border-width: 1px;
      transform: scale(1.3);
    }
    .orb[data-state='working'] .sats {
      display: block;
      animation: orb-spin 6s linear infinite;
    }
    .orb[data-state='needs'] .ring-a {
      opacity: 0.9;
      transform: scale(1.22);
      border-width: 3px;
      animation: orb-nudge 2s ease-in-out infinite;
    }
    .orb[data-state='error'] .ring-a,
    .orb[data-state='setup'] .ring-a {
      opacity: 0.9;
      transform: scale(1.2);
      border-style: dashed;
    }
    @keyframes orb-ripple {
      0% {
        opacity: 0.6;
        transform: scale(1);
      }
      100% {
        opacity: 0;
        transform: scale(var(--reach, 1.4));
      }
    }
    @keyframes orb-breathe {
      50% {
        transform: scale(1.26);
        opacity: 0.15;
      }
    }
    @keyframes orb-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @keyframes orb-eq {
      0%,
      100% {
        transform: scaleY(0.75);
      }
      50% {
        transform: scaleY(3);
      }
    }
    @keyframes orb-nudge {
      50% {
        transform: scale(1.3);
        opacity: 0.5;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .orb,
      .orb * {
        animation: none !important;
        transition: none !important;
      }
      .orb[data-state='listening'] .ring-a {
        opacity: 0.6;
        transform: scale(1.3);
      }
      .orb[data-state='listening'] .core {
        box-shadow: none;
      }
      .orb[data-state='speaking'] .ring-a {
        opacity: 0.5;
        transform: scale(1.3);
      }
      .orb[data-state='speaking'] .ring-b {
        opacity: 0.3;
        transform: scale(1.5);
      }
      .orb[data-state='speaking'] .bar:nth-child(odd) {
        height: 20px;
      }
      .orb[data-state='transcribing'] .arc circle {
        stroke-dasharray: 6 8;
      }
    }
  `,
  template: `
    <div
      class="orb"
      data-testid="voice-orb"
      [attr.data-size]="size()"
      [attr.data-state]="view().state"
      [attr.data-ink]="view().ink"
      [attr.data-held]="view().held ? '' : null"
      [style.--ink]="ink()"
      [style.--lvl]="level()"
    >
      <span class="ring ring-a" aria-hidden="true"></span>
      <span class="ring ring-b" aria-hidden="true"></span>
      <svg class="arc" viewBox="0 0 112 112" aria-hidden="true">
        <circle cx="56" cy="56" r="50" />
      </svg>
      <span class="sats" aria-hidden="true">
        @for (angle of satellites(); track $index) {
          <span
            class="sat"
            data-testid="orb-satellite"
            [style.transform]="
              'rotate(' + angle + 'deg) translateY(calc(var(--box) * -0.446))'
            "
          ></span>
        }
      </span>
      @if (decorative()) {
        <span class="core">
          <ng-container [ngTemplateOutlet]="face" />
        </span>
      } @else {
        <button
          type="button"
          class="core"
          data-testid="orb-button"
          aria-keyshortcuts="Control+Shift+Space"
          [attr.aria-label]="label()"
          [attr.aria-busy]="view().busy ? 'true' : null"
          [attr.aria-disabled]="view().busy ? 'true' : null"
          [ptahTooltip]="tooltip()"
          (click)="onClick()"
          (pointerdown)="onPointerDown($event)"
          (pointerup)="onPointerUp($event)"
          (pointercancel)="onPointerLost()"
          (lostpointercapture)="onPointerLost()"
          (keydown)="onKeydown($event)"
          (keyup)="onKeyup($event)"
          (blur)="onBlur()"
        >
          <ng-container [ngTemplateOutlet]="face" />
        </button>
      }
    </div>
    <ng-template #face>
      <lucide-angular class="glyph" [img]="glyph()" aria-hidden="true" />
      <span class="bars" aria-hidden="true">
        @for (bar of bars; track bar) {
          <span class="bar"></span>
        }
      </span>
    </ng-template>
  `,
})
export class VoiceOrbComponent {
  protected readonly bars = [1, 2, 3, 4, 5] as const;

  public readonly view = input.required<OrbView>();
  /** Microphone input level, 0 to 1: the listening halo follows it. */
  public readonly inputLevel = input(0);
  /** Running agents: one orbiting satellite each while working (max 4). */
  public readonly agents = input(0);

  /** `lg` is the Command Center dock; `md` a chat composer; `sm` its folded bar. */
  public readonly size = input<'sm' | 'md' | 'lg'>('lg');

  /** Shows the state only: no button, for a place inside another control. */
  public readonly decorative = input(false);

  /** A tap (click, Enter or Space) outside push-to-talk. */
  public readonly activate = output<void>();
  public readonly holdStart = output<void>();
  public readonly holdEnd = output<void>();
  /** A hold that ended without intent (cancelled pointer, lost capture, blur). */
  public readonly holdCancel = output<void>();

  /** Push-to-talk (action `hold`): press starts and release sends; a click does nothing. */
  private readonly holding = computed(() => this.view().action === 'hold');

  /** The source of the press this orb started; null when no orb hold is active. */
  private readonly hold = signal<HoldSource>(null);

  public constructor() {
    // A hold can end elsewhere: the action stops being `hold` (error, mode change) or the
    // capture leaves listening (Escape, a failed start). Forget it there, so a later release
    // emits nothing instead of a stale `holdEnd`.
    let wasListening = false;
    effect(() => {
      const listening = this.view().state === 'listening';
      if (!this.holding() || (wasListening && !listening)) this.hold.set(null);
      wasListening = listening;
    });
  }

  protected readonly ink = computed(() => orbInkVar(this.view().ink));
  protected readonly glyph = computed(() => GLYPHS[this.view().glyph]);
  protected readonly label = computed(
    () => `${this.view().word}. ${this.view().detail}`,
  );
  protected readonly tooltip = computed(() => orbTooltipOf(this.view()));
  protected readonly level = computed(() => {
    const value = this.inputLevel();
    return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  });
  public readonly satellites = computed(() => {
    if (this.view().state !== 'working') return [];
    const count = Math.min(
      MAX_ORB_SATELLITES,
      Math.max(0, Math.floor(this.agents())),
    );
    return Array.from({ length: count }, (_, index) => (index * 360) / count);
  });

  protected onClick(): void {
    const view = this.view();
    if (view.busy || view.action === null || view.action === 'hold') return;
    this.activate.emit();
  }

  protected onPointerDown(event: PointerEvent): void {
    if (!this.holding() || event.button !== 0 || this.hold()) return;
    try {
      (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(
        event.pointerId,
      );
    } catch {
      // Capture is best effort: a release outside still arrives as lostpointercapture or blur.
    }
    this.begin('pointer');
  }

  protected onPointerUp(event: PointerEvent): void {
    if (this.hold() !== 'pointer') return;
    try {
      (event.currentTarget as HTMLElement | null)?.releasePointerCapture?.(
        event.pointerId,
      );
    } catch {
      // Already released by the platform; the hold is over either way.
    }
    this.end();
  }

  protected onPointerLost(): void {
    if (this.hold() === 'pointer') this.cancel();
  }

  protected onKeydown(event: KeyboardEvent): void {
    // A modified key is a page shortcut (Ctrl/Cmd+Shift+Space): the page host owns it.
    if (
      hasModifier(event) ||
      !isActivationKey(event) ||
      !(this.holding() || this.hold())
    )
      return;
    // Hold semantics replace the native click activation.
    event.preventDefault();
    if (!event.repeat && !this.hold()) this.begin('key');
  }

  protected onKeyup(event: KeyboardEvent): void {
    if (!isActivationKey(event) || this.hold() !== 'key') return;
    event.preventDefault();
    this.end();
  }

  /** Focus leaving the orb ends any hold it started, pointer or key, without sending. */
  protected onBlur(): void {
    if (this.hold() !== null) this.cancel();
  }

  private begin(source: Exclude<HoldSource, null>): void {
    this.hold.set(source);
    this.holdStart.emit();
  }

  private end(): void {
    this.hold.set(null);
    this.holdEnd.emit();
  }

  private cancel(): void {
    this.hold.set(null);
    this.holdCancel.emit();
  }
}

function isActivationKey(event: KeyboardEvent): boolean {
  return event.key === ' ' || event.key === 'Enter';
}

function hasModifier(event: KeyboardEvent): boolean {
  return event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
}
