import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import type { ProjectFeature } from '@ptah-extension/shared';
import type { ProjectView } from '../state/apply-outbox';
import { SectionFrameComponent } from './section-frame.component';
import { removedPartIds } from './section-labels';

interface FeatureView {
  feature: ProjectFeature;
  partNames: string[];
}

/**
 * Optional features. This release shows them and their state only (On or
 * Off); the outbox has no entry for a feature switch yet, so the page says to
 * ask in the chat box. Nothing here changes the file.
 */
@Component({
  selector: 'ptah-features',
  standalone: true,
  imports: [PtahBadgeDirective, SectionFrameComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './features.component.html',
  styleUrls: ['./section-tokens.css', './features.component.css'],
})
export class FeaturesComponent {
  public readonly view = input.required<ProjectView>();
  public readonly startOpen = input(true);

  protected readonly features = computed((): FeatureView[] => {
    const view = this.view();
    // A part the map treats as removed is not named under "Adds:".
    const gone = removedPartIds(view);
    const names = new Map(
      view.parts
        .filter(({ part }) => !gone.has(part.id))
        .map(({ part }) => [part.id, part.name]),
    );
    return (view.state.features ?? []).map((feature) => ({
      feature,
      partNames: feature.partIds.flatMap((id) => {
        const name = names.get(id);
        return name !== undefined ? [name] : [];
      }),
    }));
  });
}
