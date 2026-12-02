import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ReviewFinding, StageRecord } from '@ptah-extension/review-contracts';
import { ReviewStageCardComponent } from './review-stage-card.component';

@Component({
  selector: 'ptah-review-lane-card',
  standalone: true,
  imports: [ReviewStageCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full min-w-0' },
  template: `
    <ptah-review-stage-card [stage]="lens()" [verifierFamily]="verifierFamily()">
      @if (findingCount(); as count) {
        <p class="text-xs text-base-content-muted">{{ count }} {{ count === 1 ? 'finding' : 'findings' }}</p>
      }
    </ptah-review-stage-card>
  `,
})
export class ReviewLaneCardComponent {
  public readonly lens = input.required<StageRecord>();
  public readonly verifierFamily = input<string | null>(null);
  public readonly findings = input<readonly ReviewFinding[]>([]);
  protected readonly findingCount = computed(() => this.findings().filter(finding => finding.lens === this.lens().scope).length);
}
