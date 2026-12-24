import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import type { ProjectEntity, ProjectPart } from '@ptah-extension/shared';
import type { ProjectView } from '../state/apply-outbox';
import { SectionFrameComponent } from './section-frame.component';
import { partClassLabel, removedPartIds } from './section-labels';

interface RecordView {
  entity: ProjectEntity;
  pointsTo: string[];
}

interface OwnerGroup {
  key: string;
  part: ProjectPart | null;
  classLabel: string;
  records: RecordView[];
}

/**
 * "Who owns which data": every record of the product belongs to one part. The
 * records sit in a group under their owner; a record that points to others
 * lists them as text. Names wrap and are never cut.
 */
@Component({
  selector: 'ptah-entities',
  standalone: true,
  imports: [SectionFrameComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './entities.component.html',
  styleUrls: ['./section-tokens.css', './entities.component.css'],
})
export class EntitiesComponent {
  public readonly view = input.required<ProjectView>();
  public readonly startOpen = input(true);

  protected readonly groups = computed((): OwnerGroup[] => {
    const view = this.view();
    const entities = view.state.entities ?? [];
    const names = new Map(entities.map((e) => [e.id, e.name]));
    const record = (entity: ProjectEntity): RecordView => ({
      entity,
      pointsTo: entity.relatesTo.flatMap((id) => {
        const name = names.get(id);
        return name !== undefined ? [name] : [];
      }),
    });
    // Like the map, leave out parts the page treats as removed: their records
    // are listed without a named owner instead of under a part that is gone.
    const gone = removedPartIds(view);
    const owners = new Map(
      view.parts.filter(({ part }) => !gone.has(part.id)).map(({ part }) => [part.id, part]),
    );
    const groups: OwnerGroup[] = [];
    for (const [id, part] of owners) {
      const own = entities.filter((e) => e.ownerPartId === id);
      if (own.length > 0) {
        groups.push({ key: id, part, classLabel: partClassLabel(part), records: own.map(record) });
      }
    }
    const loose = entities.filter((e) => !owners.has(e.ownerPartId));
    if (loose.length > 0) {
      groups.push({ key: 'unowned', part: null, classLabel: '', records: loose.map(record) });
    }
    return groups;
  });
}
