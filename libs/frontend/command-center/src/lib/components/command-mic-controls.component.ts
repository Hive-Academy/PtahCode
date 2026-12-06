import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, ElementRef, input, output, signal, viewChild } from '@angular/core';
import { Check, ChevronDown, LucideAngularModule, Mic, Pause, X } from 'lucide-angular';
import { NativeDropdownComponent, NativeOptionComponent, PtahButtonDirective } from '@ptah-extension/ui';
import type {
  CommandMicMode,
  CommandMicState,
  CommandProviderReadiness,
  CommandVoiceError,
} from '../model/command-center.store';

interface MicModeOption {
  readonly mode: CommandMicMode;
  readonly label: string;
  readonly description: string;
}

/** Mode menu entries, in menu order (design-spec §2.8). */
export const COMMAND_MIC_MODE_OPTIONS: readonly MicModeOption[] = [
  { mode: 'tap', label: 'Tap to narrate', description: 'Talk freely. Press Done or say "that\'s all" to send.' },
  { mode: 'ptt', label: 'Push to talk', description: 'Hold Space or the mic button. Release to send.' },
  { mode: 'hands-free', label: 'Hands-free', description: 'Always listening. A pause sends.' },
];

/** Mic states in which the capture device is open; the meter is live only then. */
const MIC_OPEN_STATES: ReadonlySet<CommandMicState> = new Set(['narrating', 'narration-paused', 'ptt-held', 'hands-free-listening']);
/** Mic states in which the loop refuses a mode change (it would cut a draft in half). */
const MODE_LOCKED_STATES: ReadonlySet<CommandMicState> = new Set(['narrating', 'narration-paused', 'ptt-held', 'sending']);
/** Errors that leave no usable capture device until the user recovers. */
const CAPTURE_ERROR_KINDS: ReadonlySet<CommandVoiceError['kind']> = new Set(['mic-denied', 'mic-unavailable', 'worklet']);

const MOD_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '') ? 'Cmd' : 'Ctrl';

type PttHold = 'pointer' | 'key' | null;

let nextMicControlsId = 0;

/**
 * Microphone group of the Command Center dock: Narrate/Done (same element), Cancel, the PTT and
 * hands-free variants, the mic meter, the mode menu and capture recovery. Presentational only:
 * every control emits an intent; none of them stops work or aborts a turn.
 */
@Component({
  selector: 'ptah-command-mic-controls',
  standalone: true,
  imports: [NgTemplateOutlet, LucideAngularModule, PtahButtonDirective, NativeDropdownComponent, NativeOptionComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mic-controls flex min-w-0 flex-wrap items-center gap-2 text-base-content" role="group" aria-label="Microphone"
      [attr.data-mic-state]="state()" [attr.data-mic-mode]="mode()">
      @if (showSendNow()) {
        <button type="button" ptahButton variant="primary" tone="warning" size="md" class="mic-action"
          data-mic-send-now [busy]="state() === 'sending'" title="Send your draft (Enter)"
          (click)="onSendNow()">
          <lucide-angular [img]="Check" class="h-4 w-4" aria-hidden="true" />
          {{ state() === 'sending' ? 'Sending' : 'Send now' }}
        </button>
      }
      @if (showCancel() && mode() === 'hands-free') {
        <ng-container [ngTemplateOutlet]="cancelTpl" />
      }
      <button type="button" ptahButton size="md" tone="warning" class="mic-action mic-primary min-w-[7.5rem]"
        data-mic-primary
        [variant]="primaryVariant()" [selected]="primarySelected()" [busy]="primaryBusy()"
        [disabled]="primaryDisabled()" [title]="primaryTooltip()"
        [class.mic-held]="state() === 'ptt-held'"
        (click)="onPrimaryClick()"
        (pointerdown)="onPrimaryPointerDown($event)" (pointerup)="onPrimaryPointerUp($event)"
        (pointercancel)="onPrimaryPointerLost()" (lostpointercapture)="onPrimaryPointerLost()"
        (keydown)="onPrimaryKeydown($event)" (keyup)="onPrimaryKeyup($event)" (blur)="onPrimaryBlur()">
        <lucide-angular [img]="primaryIcon()" class="h-4 w-4" aria-hidden="true" />
        {{ primaryLabel() }}
      </button>
      @if (showCancel() && mode() !== 'hands-free') {
        <ng-container [ngTemplateOutlet]="cancelTpl" />
      }
      <ng-template #cancelTpl>
        <button type="button" ptahButton variant="ghost" size="md" class="mic-action" data-mic-cancel
          [disabled]="state() === 'sending'" title="Discard this draft (Esc)" (click)="onCancel()">
          <lucide-angular [img]="X" class="h-4 w-4" aria-hidden="true" />
          Cancel
        </button>
      </ng-template>
      <div class="mic-meter flex h-8 items-center gap-1" role="meter" aria-label="Microphone level"
        aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="levelPercent()"
        [attr.aria-valuetext]="'Microphone level ' + levelPercent() + '%'"
        [attr.aria-hidden]="micOpen() ? null : 'true'" [attr.data-mic-open]="micOpen()">
        @for (bar of meterBars; track bar) {
          <span class="mic-bar w-1 rounded-full" aria-hidden="true"
            [class.bg-state-need]="micOpen()" [class.bg-base-content-muted]="!micOpen()" [class.opacity-35]="!micOpen()"
            [class.h-2]="levelPercent() < bar" [class.h-5]="levelPercent() >= bar"></span>
        }
      </div>
      <ptah-native-dropdown class="mic-mode" [isOpen]="menuVisible()" placement="top-start" [hasBackdrop]="true"
        [closeOnBackdropClick]="true" [panelRole]="null" (backdropClicked)="closeMenu(false)">
        <button #chip trigger type="button" ptahButton variant="ghost" size="sm" class="mic-mode-chip text-state-need"
          data-mic-mode-chip
          [attr.aria-label]="'Microphone mode: ' + modeLabel()"
          aria-haspopup="listbox" [attr.aria-expanded]="menuVisible()" [attr.aria-controls]="menuId"
          [attr.aria-activedescendant]="menuVisible() ? optionId(activeMode()) : null"
          [disabled]="modeLocked()"
          [title]="modeLocked() ? 'Finish or cancel to change the mode' : 'Change how the microphone listens'"
          (click)="toggleMenu()" (keydown)="onMenuKeydown($event)">
          {{ modeLabel() }}
          <lucide-angular [img]="ChevronDown" class="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <div content [id]="menuId" role="listbox" aria-label="Microphone mode" class="mic-mode-menu flex flex-col gap-0.5"
          style="width: min(18.75rem, calc(100cqw - 16px)); min-width: 12rem"
          (keydown)="onMenuKeydown($event)">
          @for (option of modeOptions; track option.mode) {
            <ptah-native-option [optionId]="optionId(option.mode)" [value]="option.mode"
              [isActive]="option.mode === activeMode()" (selected)="chooseMode($event)"
              (hovered)="activeMode.set(option.mode)">
              <span class="flex items-start gap-2">
                <span class="mt-0.5 h-4 w-4 shrink-0">
                  @if (option.mode === mode()) {
                    <lucide-angular [img]="Check" class="h-4 w-4" aria-hidden="true" />
                  }
                </span>
                <span class="min-w-0">
                  <span class="block text-sm font-medium">{{ option.label }}
                    @if (option.mode === mode()) { <span class="sr-only">(current)</span> }
                  </span>
                  <span class="block text-xs opacity-80">{{ option.description }}</span>
                </span>
              </span>
            </ptah-native-option>
          }
        </div>
      </ptah-native-dropdown>
      @if (voiceError(); as error) {
        <div class="voice-recovery flex flex-wrap items-center gap-2 text-xs" role="status">
          <span>{{ error.message }}</span>
          @if (error.kind === 'mic-denied') {
            <button type="button" ptahButton variant="ghost" size="sm" (click)="openVoiceSettings.emit()">Open Voice settings</button>
          } @else if (error.kind === 'mic-unavailable' || error.kind === 'worklet') {
            <button type="button" ptahButton size="sm" (click)="start.emit()">Retry microphone</button>
          }
        </div>
      } @else if (!provider().transcription || !provider().synthesis) {
        <div class="voice-recovery flex flex-wrap items-center gap-2 text-xs" role="status">
          <span>A voice provider is missing.</span>
          <button type="button" ptahButton variant="ghost" size="sm" (click)="openVoiceSettings.emit()">Open Voice settings</button>
        </div>
      }
    </div>
  `,
  styles: [`
    .mic-primary.mic-held { box-shadow: 0 0 0 3px var(--state-ink-need, oklch(var(--wa))); }
    .mic-bar { transition: height 120ms linear; }
    @media (prefers-reduced-motion: reduce) { .mic-bar { transition: none; } }
  `],
})
export class CommandMicControlsComponent {
  protected readonly Check = Check;
  protected readonly ChevronDown = ChevronDown;
  protected readonly X = X;
  protected readonly modeOptions = COMMAND_MIC_MODE_OPTIONS;
  protected readonly meterBars = [15, 30, 45, 60, 75, 90] as const;
  protected readonly menuId = `ptah-mic-mode-menu-${nextMicControlsId++}`;

  public readonly mode = input.required<CommandMicMode>();
  public readonly state = input.required<CommandMicState>();
  public readonly hasDraft = input(false);
  public readonly provider = input.required<CommandProviderReadiness>();
  public readonly voiceError = input<CommandVoiceError | null>(null);
  public readonly inputLevel = input(0);

  /** Tap: Narrate. Hands-free: Start listening. Also Retry microphone. */
  public readonly start = output<void>();
  /** Done (tap) or Send now (hands-free with a draft). */
  public readonly finish = output<void>();
  /** Cancel in tap and hands-free. */
  public readonly cancelDraft = output<void>();
  public readonly pttStart = output<void>();
  public readonly pttEnd = output<void>();
  /** Cancel while PTT is held, a cancelled pointer, lost capture or blur during a hold. */
  public readonly pttCancel = output<void>();
  public readonly pauseListening = output<void>();
  public readonly modeChange = output<CommandMicMode>();
  public readonly openVoiceSettings = output<void>();

  private readonly chip = viewChild.required<ElementRef<HTMLButtonElement>>('chip');
  private readonly hold = signal<PttHold>(null);
  private readonly menuOpen = signal(false);
  protected readonly activeMode = signal<CommandMicMode>('tap');

  protected readonly levelPercent = computed(() => {
    const level = this.inputLevel();
    return Math.round(Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0)) * 100);
  });
  /** Hands-free keeps capturing during a send, so the meter stays live then. */
  public readonly micOpen = computed(() =>
    MIC_OPEN_STATES.has(this.state()) || (this.state() === 'sending' && this.mode() === 'hands-free'));
  public readonly modeLocked = computed(() =>
    MODE_LOCKED_STATES.has(this.state()) ||
    (this.hasDraft() && (this.state() === 'hands-free-listening' || this.state() === 'hands-free-paused')));
  protected readonly menuVisible = computed(() => this.menuOpen() && !this.modeLocked());
  protected readonly modeLabel = computed(() => COMMAND_MIC_MODE_OPTIONS.find(option => option.mode === this.mode())?.label ?? 'Tap to narrate');

  /** Whether a fresh capture can begin: a transcription provider and a usable device. */
  public readonly canStart = computed(() => {
    const error = this.voiceError();
    return this.provider().transcription && !(error && CAPTURE_ERROR_KINDS.has(error.kind));
  });
  private readonly tapCapturing = computed(() => this.state() === 'narrating' || this.state() === 'narration-paused');

  protected readonly primaryLabel = computed(() => {
    const state = this.state();
    if (state === 'sending' && this.mode() !== 'hands-free') return 'Sending';
    switch (this.mode()) {
      case 'ptt': return state === 'ptt-held' ? 'Release to send' : 'Hold to talk';
      case 'hands-free': return state === 'hands-free-listening' || state === 'sending' ? 'Pause listening' : 'Start listening';
      default: return this.tapCapturing() ? 'Done' : 'Narrate';
    }
  });
  protected readonly primaryIcon = computed(() => {
    if (this.mode() === 'tap' && (this.tapCapturing() || this.state() === 'sending')) return Check;
    if (this.mode() === 'hands-free' && this.primaryLabel() === 'Pause listening') return Pause;
    return Mic;
  });
  protected readonly primaryVariant = computed(() => this.primaryLabel() === 'Pause listening' ? 'outline' : 'primary');
  protected readonly primarySelected = computed<boolean | undefined>(() => {
    if (this.mode() === 'ptt') return this.state() === 'ptt-held';
    if (this.mode() === 'hands-free') return this.primaryLabel() === 'Pause listening';
    return undefined;
  });
  protected readonly primaryBusy = computed(() => this.state() === 'sending' && this.mode() !== 'hands-free');
  protected readonly primaryDisabled = computed(() => {
    const state = this.state();
    if (state === 'sending' || this.tapCapturing() || state === 'ptt-held' || state === 'hands-free-listening') return false;
    return !this.canStart();
  });
  protected readonly primaryTooltip = computed(() => {
    switch (this.primaryLabel()) {
      case 'Narrate': return `Start narrating (${MOD_KEY}+Shift+Space). Pauses won't send.`;
      case 'Done': case 'Sending': return 'Send your draft (Enter)';
      case 'Hold to talk': case 'Release to send': return 'Hold to talk. Release to send.';
      case 'Pause listening': return `Pause listening (${MOD_KEY}+Shift+Space)`;
      default: return `Start listening (${MOD_KEY}+Shift+Space)`;
    }
  });
  protected readonly showCancel = computed(() => {
    const state = this.state();
    if (this.mode() === 'hands-free') return this.hasDraft() && (state === 'hands-free-listening' || state === 'sending');
    return this.tapCapturing() || state === 'ptt-held' || state === 'sending';
  });
  protected readonly showSendNow = computed(() =>
    this.mode() === 'hands-free' && this.hasDraft() && (this.state() === 'hands-free-listening' || this.state() === 'sending'));

  protected optionId(mode: CommandMicMode): string {
    return `${this.menuId}-${mode}`;
  }

  protected onPrimaryClick(): void {
    const state = this.state();
    if (this.mode() === 'ptt') return;
    if (this.mode() === 'hands-free') {
      // Pause works during a send too: the device is released and the send still settles.
      if (state === 'hands-free-listening' || state === 'sending') this.pauseListening.emit();
      else this.start.emit();
      return;
    }
    if (state === 'sending') return;
    if (this.tapCapturing()) this.finish.emit();
    else this.start.emit();
  }

  protected onSendNow(): void {
    if (this.state() !== 'sending') this.finish.emit();
  }

  protected onCancel(): void {
    if (this.state() === 'sending') return;
    if (this.mode() === 'ptt') this.pttCancel.emit();
    else this.cancelDraft.emit();
  }

  protected onPrimaryPointerDown(event: PointerEvent): void {
    if (this.mode() !== 'ptt' || event.button !== 0 || this.hold() || !this.canBeginPtt()) return;
    try {
      (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
    } catch {
      // Capture is best effort: without it a release outside the button still arrives as lostpointercapture or blur.
    }
    this.hold.set('pointer');
    this.pttStart.emit();
  }

  protected onPrimaryPointerUp(event: PointerEvent): void {
    if (this.hold() !== 'pointer') return;
    this.hold.set(null);
    try {
      (event.currentTarget as HTMLElement | null)?.releasePointerCapture?.(event.pointerId);
    } catch {
      // Already released by the platform; the hold is over either way.
    }
    this.pttEnd.emit();
  }

  /** pointercancel or lost capture before pointerup: the gesture did not end on purpose, so do not send. */
  protected onPrimaryPointerLost(): void {
    if (this.hold() !== 'pointer') return;
    this.hold.set(null);
    this.pttCancel.emit();
  }

  protected onPrimaryKeydown(event: KeyboardEvent): void {
    if (this.mode() !== 'ptt' || !isActivationKey(event)) return;
    // Hold semantics replace the native click activation.
    event.preventDefault();
    if (event.repeat || this.hold() || !this.canBeginPtt()) return;
    this.hold.set('key');
    this.pttStart.emit();
  }

  protected onPrimaryKeyup(event: KeyboardEvent): void {
    if (this.mode() !== 'ptt' || !isActivationKey(event)) return;
    event.preventDefault();
    if (this.hold() !== 'key') return;
    this.hold.set(null);
    this.pttEnd.emit();
  }

  protected onPrimaryBlur(): void {
    if (this.hold() !== 'key') return;
    this.hold.set(null);
    this.pttCancel.emit();
  }

  protected toggleMenu(): void {
    if (this.menuVisible()) this.closeMenu(true);
    else this.openMenu();
  }

  protected onMenuKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const open = this.menuVisible();
    if (!open) {
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key) && event.target === this.chip().nativeElement) {
        event.preventDefault();
        this.openMenu();
      }
      return;
    }
    const modes = COMMAND_MIC_MODE_OPTIONS.map(option => option.mode);
    const index = modes.indexOf(this.activeMode());
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.activeMode.set(modes[(index + 1) % modes.length]);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.activeMode.set(modes[(index - 1 + modes.length) % modes.length]);
        break;
      case 'Home':
        event.preventDefault();
        this.activeMode.set(modes[0]);
        break;
      case 'End':
        event.preventDefault();
        this.activeMode.set(modes[modes.length - 1]);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        this.chooseMode(this.activeMode());
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        this.closeMenu(true);
        break;
      case 'Tab':
        this.closeMenu(false);
        break;
    }
  }

  protected chooseMode(mode: CommandMicMode): void {
    this.closeMenu(true);
    if (mode !== this.mode() && !this.modeLocked()) this.modeChange.emit(mode);
  }

  /** Close the menu; `restoreFocus` returns focus to the chip (not for backdrop clicks or Tab). */
  protected closeMenu(restoreFocus: boolean): void {
    this.menuOpen.set(false);
    if (restoreFocus) this.chip().nativeElement.focus();
  }

  private openMenu(): void {
    if (this.modeLocked()) return;
    this.activeMode.set(this.mode());
    this.menuOpen.set(true);
  }

  private canBeginPtt(): boolean {
    return this.state() !== 'sending' && this.canStart();
  }
}

function isActivationKey(event: KeyboardEvent): boolean {
  return event.key === ' ' || event.key === 'Enter';
}
