import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import type { ProjectPart } from '@ptah-extension/shared';
import type { ProjectView } from '../state/apply-outbox';
import { SectionFrameComponent } from './section-frame.component';
import { removedPartIds } from './section-labels';

interface StepView {
  number: number;
  label: string;
  /** The part on the map this step uses; null when the step names none, or the part is gone. */
  part: ProjectPart | null;
}

interface JourneyView {
  id: string;
  label: string;
  steps: StepView[];
}

/**
 * Journeys as step paths: what a person does, one step after the other. A
 * step that names a part carries that part's glyph and a button that asks the
 * page to show the part on the map.
 */
@Component({
  selector: 'ptah-journeys',
  standalone: true,
  imports: [SectionFrameComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './journeys.component.html',
  styleUrls: ['./section-tokens.css', './journeys.component.css'],
})
export class JourneysComponent {
  public readonly view = input.required<ProjectView>();
  public readonly startOpen = input(true);
  /** The user pressed a step: the id of its part. The shell shows it on the map. */
  public readonly partRequested = output<string>();

  protected readonly journeys = computed((): JourneyView[] => {
    const view = this.view();
    const gone = removedPartIds(view);
    const parts = new Map(
      view.parts.filter(({ part }) => !gone.has(part.id)).map(({ part }) => [part.id, part]),
    );
    return (view.state.journeys ?? []).map((journey) => ({
      id: journey.id,
      label: journey.label,
      steps: journey.steps.map((step, index) => ({
        number: index + 1,
        label: step.label,
        part: (step.partId !== undefined ? parts.get(step.partId) : undefined) ?? null,
      })),
    }));
  });
}
