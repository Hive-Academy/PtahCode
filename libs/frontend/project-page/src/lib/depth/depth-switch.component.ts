import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
} from '@angular/core';
import { type ViewDepth, ViewDepthService } from './view-depth.service';

interface DepthChoice {
  value: ViewDepth;
  label: string;
}

const CHOICES: readonly DepthChoice[] = [
  { value: 'simple', label: 'Simple' },
  { value: 'technical', label: 'Technical' },
];

/**
 * The page-level "Simple / Technical" switch. One radio group: Tab reaches the
 * chosen option, the arrow keys move and choose, and the choice is remembered
 * by `ViewDepthService`.
 */
@Component({
  selector: 'ptah-depth-switch',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      role="radiogroup"
      aria-label="How much detail to show"
      class="inline-flex rounded-full border border-base-content/30 bg-base-100 p-0.5"
    >
      @for (choice of choices; track choice.value) {
        <button
          type="button"
          role="radio"
          [attr.data-depth]="choice.value"
          [attr.aria-checked]="isChecked(choice.value)"
          [attr.tabindex]="isChecked(choice.value) ? 0 : -1"
          class="np-body min-h-7 min-w-14 cursor-pointer rounded-full px-3 font-semibold motion-safe:transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          [class.bg-primary]="isChecked(choice.value)"
          [class.text-primary-content]="isChecked(choice.value)"
          [class.text-base-content]="!isChecked(choice.value)"
          (click)="choose(choice.value)"
          (keydown)="onKeydown($event, $index)"
        >
          {{ choice.label }}
        </button>
      }
    </div>
  `,
})
export class DepthSwitchComponent {
  private readonly depthService = inject(ViewDepthService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly choices = CHOICES;

  protected isChecked(value: ViewDepth): boolean {
    return this.depthService.depth() === value;
  }

  protected choose(value: ViewDepth): void {
    this.depthService.set(value);
  }

  protected onKeydown(event: KeyboardEvent, index: number): void {
    const step = this.stepOf(event.key);
    if (step === 0) return;
    event.preventDefault();
    const next = (index + step + CHOICES.length) % CHOICES.length;
    this.choose(CHOICES[next].value);
    const radios =
      this.host.nativeElement.querySelectorAll<HTMLElement>('[role="radio"]');
    radios[next]?.focus();
  }

  private stepOf(key: string): number {
    switch (key) {
      case 'ArrowRight':
      case 'ArrowDown':
        return 1;
      case 'ArrowLeft':
      case 'ArrowUp':
        return -1;
      default:
        return 0;
    }
  }
}
