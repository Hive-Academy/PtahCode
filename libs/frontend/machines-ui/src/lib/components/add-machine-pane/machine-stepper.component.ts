import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { PtahBadgeDirective, PtahButtonDirective } from '@ptah-extension/ui';

const MACHINE_STEPS = [
  { id: 'alias', label: 'Machine' },
  { id: 'profile', label: 'Profile' },
  { id: 'host-key', label: 'Host key' },
  { id: 'tunnel-key', label: 'Tunnel key' },
  { id: 'workspaces', label: 'Workspaces' },
  { id: 'pairing', label: 'Pairing' },
  { id: 'summary', label: 'Summary' },
] as const;

export type MachineWizardStep = (typeof MACHINE_STEPS)[number]['id'];

@Component({
  selector: 'ptah-machine-stepper',
  standalone: true,
  imports: [NgTemplateOutlet, PtahBadgeDirective, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0 md:w-44 md:flex-none' },
  template: `
    <nav [attr.aria-label]="label()">
      <ol
        role="list"
        class="flex flex-wrap gap-x-4 gap-y-2 md:flex-col md:items-start"
      >
        @for (step of steps(); track step.id; let i = $index) {
          <li [attr.aria-current]="step.state === 'current' ? 'step' : null">
            <ng-template #stepLabel>
              <span
                ptahBadge
                size="sm"
                [appearance]="step.state === 'current' ? 'soft' : 'outline'"
                [tone]="
                  step.state === 'current'
                    ? 'accent'
                    : step.state === 'completed'
                      ? 'ok'
                      : 'neutral'
                "
                class="size-6 shrink-0 justify-center rounded-full"
                aria-hidden="true"
              >
                @switch (step.state) {
                  @case ('completed') {
                    ✓
                  }
                  @case ('skipped') {
                    –
                  }
                  @default {
                    {{ i + 1 }}
                  }
                }
              </span>
              <span>
                {{ step.label }}
                @switch (step.state) {
                  @case ('completed') {
                    <span class="sr-only"> (completed)</span>
                  }
                  @case ('skipped') {
                    <span class="sr-only"> (skipped)</span>
                  }
                }
              </span>
            </ng-template>

            @if (step.canRevisit) {
              <button
                type="button"
                ptahButton
                variant="ghost"
                size="xs"
                class="min-h-8 gap-2 px-1 text-xs motion-reduce:transition-none"
                [disabled]="busy()"
                (click)="requestStep(step.id)"
              >
                <ng-container [ngTemplateOutlet]="stepLabel" />
              </button>
            } @else {
              <span
                class="inline-flex min-h-8 items-center gap-2 px-1 text-xs"
                [class.font-semibold]="step.state === 'current'"
                [class.text-base-content-muted]="step.state !== 'current'"
              >
                <ng-container [ngTemplateOutlet]="stepLabel" />
              </span>
            }
          </li>
        }
      </ol>
    </nav>
  `,
})
export class MachineStepperComponent {
  public readonly currentStep = input.required<MachineWizardStep>();
  public readonly completedSteps = input<readonly MachineWizardStep[]>([]);
  public readonly skippedSteps = input<readonly MachineWizardStep[]>([]);
  public readonly busy = input(false);
  public readonly label = input('Add machine progress');

  /** Requests a revisit. The pane owns transitions, validation and heading focus. */
  public readonly stepRequested = output<MachineWizardStep>();

  protected readonly steps = computed(() => {
    const current = this.currentStep();
    const currentIndex = MACHINE_STEPS.findIndex((step) => step.id === current);
    const completed = this.completedSteps();
    const skipped = this.skippedSteps();

    return MACHINE_STEPS.map((step, index) => {
      const state =
        step.id === current
          ? 'current'
          : skipped.includes(step.id)
            ? 'skipped'
            : completed.includes(step.id)
              ? 'completed'
              : 'upcoming';
      return {
        ...step,
        state,
        canRevisit: state === 'completed' && index < currentIndex,
      };
    });
  });

  protected requestStep(id: MachineWizardStep): void {
    if (
      !this.busy() &&
      this.steps().some((step) => step.id === id && step.canRevisit)
    ) {
      this.stepRequested.emit(id);
    }
  }
}
