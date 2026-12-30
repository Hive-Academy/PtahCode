import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  DOCUMENT,
  OnInit,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { Info, LucideAngularModule } from 'lucide-angular';

import { MemoryDiagnosticsStateService } from '../services/memory-diagnostics-state.service';
import {
  NativePopoverComponent,
  PtahBadgeDirective,
  PtahIconButtonDirective,
  PtahToggleDirective,
} from '@ptah-extension/ui';

/**
 * The Memory master switch (`memory.enabled`) at the top of the Thoth Memory
 * tab (TASK_2026_620 B-P, plan 3.7).
 *
 * Supports two visual layouts:
 * - `'card'` (default): standalone card with inline help paragraph.
 * - `'inline'`: compact 40 px header control with its help inside a popover.
 */
@Component({
  selector: 'ptah-memory-pause-switch',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LucideAngularModule,
    NativePopoverComponent,
    PtahBadgeDirective,
    PtahIconButtonDirective,
    PtahToggleDirective,
  ],
  template: `
    @if (variant() === 'inline') {
      <div
        class="inline-flex min-h-[var(--ptah-control-h-md)] items-center gap-2 max-sm:min-h-8 max-sm:gap-1.5"
        data-testid="memory-pause-switch"
      >
        <label
          class="inline-flex min-h-6 min-w-6 items-center justify-center"
          [class.cursor-pointer]="!disabled()"
          data-testid="memory-enabled-toggle-target"
        >
          <input
            ptahToggle
            id="memory-enabled-toggle"
            type="checkbox"
            role="switch"
            [checked]="checked()"
            [attr.aria-checked]="checked()"
            [disabled]="disabled()"
            aria-labelledby="memory-pause-label"
            [attr.aria-describedby]="
              helpOpen()
                ? 'memory-pause-help memory-pause-status'
                : 'memory-pause-status'
            "
            (change)="onToggle($event)"
            data-testid="memory-enabled-toggle"
          />
        </label>
        <label
          id="memory-pause-label"
          for="memory-enabled-toggle"
          class="cursor-pointer whitespace-nowrap text-sm font-medium text-base-content"
          data-testid="memory-pause-state"
        >
          @if (inlinePrefix(); as prefix) {
            <span class="max-sm:sr-only">{{ prefix }}</span>
          }
          <span class="max-sm:capitalize">{{ inlineShortLabel() }}</span></label
        >
        <ptah-native-popover
          [isOpen]="helpOpen()"
          placement="bottom-start"
          [hasBackdrop]="true"
          backdropClass="transparent"
          [keepInViewport]="true"
          (closed)="helpOpen.set(false)"
        >
          <button
            trigger
            type="button"
            ptahIconButton
            size="xs"
            label="About Memory"
            [attr.aria-expanded]="helpOpen()"
            data-testid="memory-about-btn"
            (click)="helpOpen.set(!helpOpen())"
          >
            <lucide-angular
              [img]="InfoIcon"
              class="size-4"
              aria-hidden="true"
            />
          </button>
          <div
            content
            id="memory-pause-help"
            class="max-w-xs space-y-1.5 p-2 text-sm text-base-content"
            data-testid="memory-pause-help"
          >
            <p>Facts, events, and code Thoth has learned across sessions.</p>
            <p class="text-base-content-muted">
              Pausing stops capture, background processing and manual runs (Run
              curator now). Saved memories are still used in chats.
            </p>
          </div>
        </ptah-native-popover>

        <div
          id="memory-pause-status"
          aria-live="polite"
          [class.sr-only]="!showInlineError() || !error()"
        >
          @if (error(); as message) {
            @if (showInlineError()) {
              <p
                class="rounded border border-error/40 px-2 py-1 text-sm text-base-content"
                role="alert"
                data-testid="memory-pause-error"
              >
                {{ message }}
              </p>
            } @else {
              <span>{{ message }}</span>
            }
          }
        </div>
      </div>
    } @else {
      <section
        class="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3"
        [class.border-base-300]="!paused()"
        [class.bg-base-200/40]="!paused()"
        [class.border-warning/60]="paused()"
        [class.bg-warning/10]="paused()"
        aria-labelledby="memory-pause-label"
        data-testid="memory-pause-switch"
      >
        <div class="min-w-0 space-y-0.5">
          <!-- min-h-5 keeps the row one height whether it shows the dot
               label or the Paused badge, so nothing below moves on toggle. -->
          <div class="flex min-h-5 items-center gap-2">
            <label
              id="memory-pause-label"
              for="memory-enabled-toggle"
              class="text-sm font-semibold text-base-content"
            >
              Memory
            </label>
            @if (paused() && !saving()) {
              <span
                ptahBadge
                tone="warn"
                size="sm"
                class="text-xs font-medium"
                data-testid="memory-pause-state"
                >Paused</span
              >
            } @else {
              <span
                class="inline-flex items-center gap-1 text-xs text-base-content"
                data-testid="memory-pause-state"
              >
                <span
                  class="inline-block size-1.5 rounded-full"
                  [class.bg-success]="enabled() === true && !saving()"
                  [class.bg-info]="saving()"
                  [class.bg-base-content-muted]="
                    enabled() === null && !saving()
                  "
                  aria-hidden="true"
                ></span>
                {{ stateLabel() }}
              </span>
            }
          </div>
          <!-- The same text in both states (no layout shift on toggle); it
               names the manual actions a pause disables, which may sit below
               the fold. -->
          <p id="memory-pause-help" class="text-xs text-base-content-muted">
            Pausing stops capture, background processing and manual runs (Run
            curator now). Saved memories are still used in chats.
          </p>
        </div>

        <!-- 24×24 px hit area around the switch (WCAG 2.5.8). -->
        <label
          class="inline-flex min-h-6 min-w-6 items-center justify-center"
          [class.cursor-pointer]="!disabled()"
          data-testid="memory-enabled-toggle-target"
        >
          <input
            ptahToggle
            id="memory-enabled-toggle"
            type="checkbox"
            role="switch"
            [checked]="checked()"
            [attr.aria-checked]="checked()"
            [disabled]="disabled()"
            aria-describedby="memory-pause-help memory-pause-status"
            (change)="onToggle($event)"
            data-testid="memory-enabled-toggle"
          />
        </label>

        <div id="memory-pause-status" aria-live="polite" class="basis-full">
          @if (error(); as message) {
            <p
              class="rounded border border-error/40 px-2 py-1 text-xs text-base-content"
              role="alert"
              data-testid="memory-pause-error"
            >
              {{ message }}
            </p>
          }
        </div>
      </section>
    }
  `,
})
export class MemoryPauseSwitchComponent implements OnInit {
  private readonly state = inject(MemoryDiagnosticsStateService);
  protected readonly InfoIcon = Info;

  public readonly variant = input<'card' | 'inline'>('card');
  public readonly showInlineError = input(true);

  /** `true` when Memory became paused, `false` when it resumed. */
  public readonly pausedChange = output<boolean>();

  protected readonly helpOpen = signal(false);

  protected readonly enabled = this.state.memoryEnabled;
  protected readonly paused = this.state.memoryPaused;
  protected readonly saving = this.state.memorySwitchSaving;
  protected readonly error = this.state.memorySwitchError;

  protected readonly checked = computed(() => this.enabled() === true);
  protected readonly disabled = computed(
    () => this.saving() || this.enabled() === null,
  );
  protected readonly stateLabel = computed(() => {
    if (this.saving()) return 'Saving…';
    const enabled = this.enabled();
    if (enabled === null) return 'Checking…';
    return enabled ? 'On' : 'Paused';
  });
  protected readonly inlineLabel = computed(() => {
    if (this.saving()) return 'Saving…';
    const enabled = this.enabled();
    if (enabled === null) return 'Checking…';
    return enabled ? 'Memory is on' : 'Memory is paused';
  });
  protected readonly inlinePrefix = computed(() => {
    if (this.saving() || this.enabled() === null) return '';
    return 'Memory is ';
  });
  protected readonly inlineShortLabel = computed(() => {
    if (this.saving()) return 'Saving…';
    const enabled = this.enabled();
    if (enabled === null) return 'Checking…';
    return enabled ? 'on' : 'paused';
  });

  /** The committed value last seen; `null` until the first known value. */
  private lastCommitted: boolean | null = null;

  public constructor() {
    effect(() => {
      const committed = this.state.memoryEnabledCommitted();
      if (committed === null) return;
      const previous = this.lastCommitted;
      this.lastCommitted = committed;
      if (previous !== null && previous !== committed) {
        untracked(() => this.pausedChange.emit(!committed));
      }
    });

    const doc = inject(DOCUMENT);
    const view = doc.defaultView;
    const reread = (): void => void this.state.loadMemoryEnabled();
    const onVisibility = (): void => {
      if (doc.visibilityState === 'visible') reread();
    };
    view?.addEventListener('focus', reread);
    doc.addEventListener('visibilitychange', onVisibility);
    inject(DestroyRef).onDestroy(() => {
      view?.removeEventListener('focus', reread);
      doc.removeEventListener('visibilitychange', onVisibility);
    });
  }

  public ngOnInit(): void {
    void this.state.loadMemoryEnabled();
  }

  protected onToggle(event: Event): void {
    const inputEl = event.target as HTMLInputElement;
    const wanted = inputEl.checked;
    // The DOM checkbox flipped itself; put it back to the bound value so a
    // refused or failed write never leaves it out of step with the state.
    inputEl.checked = this.checked();
    void this.state.setMemoryEnabled(wanted);
  }
}
