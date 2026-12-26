import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type { OnboardingReadyStep } from '@ptah-extension/core';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { ArrowLeft, ArrowRight, LucideAngularModule } from 'lucide-angular';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import { READY_STEP_ORDER } from './ready-steps';
import { StepActionsSlot } from './step-actions';
import { SetupProgressStore } from './setup-progress.store';
import {
  SetupStripComponent,
  STEP_INFO,
  type ConnectionLiveState,
} from './setup-strip.component';

@Component({
  selector: 'ptah-ready-step-frame',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    SetupStripComponent,
    LucideAngularModule,
    PtahButtonDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host {
        display: block;
        container: ready-step-frame / inline-size;
      }
      .pane {
        width: min(69rem, calc(100% - 1rem));
        padding: 16px;
      }
      footer[data-glass-surface] {
        position: sticky;
        bottom: 8px;
        z-index: 5;
      }
      @container ready-step-frame (max-width: 720px) {
        .pane {
          padding: 12px;
        }
      }
      @container ready-step-frame (max-width: 560px) {
        .reason {
          order: -1;
          flex-basis: 100%;
          text-align: left;
        }
      }
    `,
  ],
  template: ` <div data-glass-surface="bar" class="pane mx-auto mb-2 min-w-0">
    <ptah-setup-strip
      [current]="step()"
      [connectionName]="connectionName()"
      [connectionState]="connectionState()"
      [folder]="folder()"
    />
    <header class="mt-4 flex items-center gap-3">
      <span
        class="grid size-9 shrink-0 place-items-center text-primary"
        data-glass-surface="tile"
        ><lucide-angular
          [img]="info[step()].icon"
          class="size-5"
          aria-hidden="true"
      /></span>
      <div class="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <h1
          class="-mx-1 mb-1 w-fit max-w-full rounded px-1 text-xl font-semibold leading-7 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-base-content"
          tabindex="-1"
        >
          {{ heading() }}
        </h1>
        <p class="text-xs leading-4 text-base-content-muted">{{ lead() }}</p>
      </div>
      <ng-content select="[headingAction]" />
    </header>
    <div class="mt-3 grid min-w-0 gap-2"><ng-content /></div>
    <footer
      data-glass-surface="overlay"
      class="sticky bottom-2 z-10 mt-3 flex flex-wrap items-center justify-end gap-2 p-2"
    >
      @if (back(); as previous) {
        <button
          type="button"
          ptahButton
          variant="ghost"
          class="mr-auto"
          (click)="goBack(previous)"
        >
          <lucide-angular
            [img]="left"
            class="size-3.5"
            aria-hidden="true"
          />Back
        </button>
      }
      <span
        class="reason min-w-0 flex-1 text-right text-xs leading-4 text-base-content-muted"
        >{{ canContinue() ? '' : reason() }}</span
      >
      @for (action of actions?.secondary(); track action) {
        <ng-container [ngTemplateOutlet]="action" />
      }
      <button
        type="button"
        ptahButton
        variant="ghost"
        (click)="advance('skipped')"
      >
        Skip
      </button>
      <ng-content select="[stepAction]" />
      @for (action of actions?.primary(); track action) {
        <ng-container [ngTemplateOutlet]="action" />
      }
      @if (canContinue()) {
        <button
          type="button"
          ptahButton
          variant="primary"
          (click)="advance('done')"
        >
          Continue<lucide-angular
            [img]="right"
            class="size-3.5"
            aria-hidden="true"
          />
        </button>
      }
    </footer>
  </div>`,
})
export class ReadyStepFrameComponent {
  public readonly step = input.required<OnboardingReadyStep>();
  public readonly heading = input.required<string>();
  public readonly lead = input.required<string>();
  public readonly connectionName = input.required<string>();
  public readonly connectionState = input.required<ConnectionLiveState>();
  public readonly folder = input<string | null>(null);
  public readonly reason = input('');
  public readonly canContinue = input(false);
  /** Back stays on this step: the page shows its first view again. */
  public readonly backInside = input(false);
  public readonly backed = output<void>();
  protected readonly actions = inject(StepActionsSlot, { optional: true });
  protected readonly progress = inject(SetupProgressStore);
  protected readonly info = STEP_INFO;
  protected readonly left = ArrowLeft;
  protected readonly right = ArrowRight;
  protected readonly back = computed(
    () => READY_STEP_ORDER[READY_STEP_ORDER.indexOf(this.step()) - 1],
  );

  public constructor() {
    const announcer = inject(OnboardingAnnouncerService);
    effect(() => {
      const step = this.step();
      const index = READY_STEP_ORDER.indexOf(step);
      if (index >= 0)
        announcer.announce(
          `Step ${index + 1} of ${READY_STEP_ORDER.length + 1}: ${STEP_INFO[step].label}`,
        );
    });
  }

  protected goBack(previous: OnboardingReadyStep): void {
    if (this.backInside()) this.backed.emit();
    else void this.progress.goToStep(previous);
  }

  protected advance(outcome: 'done' | 'skipped'): void {
    const index = READY_STEP_ORDER.indexOf(this.step());
    if (index < 0) return;
    void this.progress.goToStep(READY_STEP_ORDER[index + 1] ?? 'home', {
      step: this.step(),
      outcome,
    });
  }
}
