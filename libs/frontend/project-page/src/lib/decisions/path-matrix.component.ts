import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import {
  CircleAlert,
  CircleCheck,
  Info,
  LucideAngularModule,
  Wrench,
  type LucideIconData,
} from 'lucide-angular';
import type {
  ProjectBuildPath,
  ProjectDecisionOption,
  ProjectPart,
  ProjectPathCoverage,
  ProjectPathMapEntry,
} from '@ptah-extension/shared';
import { ViewDepthService } from '../depth/view-depth.service';
import { optionTitle } from './decision-text';

interface Coverage {
  word: string;
  icon: LucideIconData;
}

const COVERAGE: Record<ProjectPathCoverage, Coverage> = {
  covered: { word: 'Covered', icon: CircleCheck },
  partly: { word: 'Partly covered', icon: Info },
  custom: { word: 'You build it', icon: Wrench },
  gap: { word: 'Gap, not covered', icon: CircleAlert },
};

/** Extra plan work one option adds, for the last row. */
export interface PathWork {
  label: string;
  weeks: string;
}

interface Cell {
  optionId: string;
  optionLabel: string;
  how: ProjectPathCoverage | null;
  coverage: Coverage | null;
  note: string | null;
}

/**
 * "What each option covers": parts down the side, options across the top.
 * Each cell says Covered, Partly covered, You build it or Gap in words with
 * an icon, and keeps the note visible. Below 640 px of width the table
 * becomes one block per part with a labelled line per option
 * ("Supabase: Covered"); the column headers stay for screen readers.
 */
@Component({
  selector: 'ptah-path-matrix',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideAngularModule],
  styleUrl: './path-matrix.component.css',
  template: `
    <table class="matrix np-body w-full" role="table">
      <caption class="sr-only">
        What each option covers, for each part of the project
      </caption>
      <thead role="rowgroup">
        <tr role="row">
          <th scope="col" role="columnheader" class="np-item-title text-left">
            Part
          </th>
          @for (option of options(); track option.id) {
            <th scope="col" role="columnheader" class="np-item-title text-left">
              {{ titleOf(option) }}
            </th>
          }
        </tr>
      </thead>
      <tbody role="rowgroup">
        @for (row of rows(); track row.part.id) {
          <tr role="row">
            <th scope="row" role="rowheader" class="np-item-title text-left">
              {{ row.part.name }}
            </th>
            @for (cell of row.cells; track cell.optionId) {
              <td role="cell" [attr.data-label]="cell.optionLabel">
                @if (cell.coverage; as c) {
                  <span
                    class="inline-flex items-center gap-1.5 font-semibold"
                    [class.text-state-done]="cell.how === 'covered'"
                    [class.text-state-need]="cell.how === 'partly'"
                    [class.text-state-err]="cell.how === 'gap'"
                  >
                    <lucide-angular
                      [img]="c.icon"
                      class="size-4 shrink-0"
                      aria-hidden="true"
                    />
                    {{ c.word }}
                  </span>
                  @if (cell.note) {
                    <small
                      class="np-meta mt-0.5 block font-normal text-base-content-muted"
                      >{{ cell.note }}</small
                    >
                  }
                } @else {
                  <span class="text-base-content-muted">Not mapped</span>
                }
              </td>
            }
          </tr>
        }
        @if (hasWork()) {
          <tr role="row">
            <th scope="row" role="rowheader" class="np-item-title text-left">
              Extra work added to the plan (estimate)
            </th>
            @for (option of options(); track option.id) {
              <td role="cell" [attr.data-label]="titleOf(option)">
                @for (item of workFor(option.id); track item.label) {
                  <span class="block font-semibold">{{ item.label }}</span>
                  <small class="np-meta block text-base-content-muted">{{
                    item.weeks
                  }}</small>
                } @empty {
                  <small class="np-meta text-base-content-muted"
                    >None in the plan</small
                  >
                }
              </td>
            }
          </tr>
        }
      </tbody>
    </table>
  `,
})
export class PathMatrixComponent {
  /** Parts the decision touches; only those with a `pathMap` are shown. */
  public readonly parts = input.required<readonly ProjectPart[]>();
  /** The decision's options. Their ids are the build-path keys. */
  public readonly options = input.required<readonly ProjectDecisionOption[]>();
  /** Plan work each option adds, by option id. Empty: the row is left out. */
  public readonly work = input<Readonly<Record<string, readonly PathWork[]>>>(
    {},
  );

  private readonly depth = inject(ViewDepthService).depth;
  private readonly isSimple = computed(() => this.depth() === 'simple');

  protected readonly rows = computed(() => {
    const simple = this.isSimple();
    return this.parts()
      .filter((part) => part.pathMap !== undefined)
      .map((part) => ({
        part,
        cells: this.options().map((option): Cell => {
          const entry: ProjectPathMapEntry | undefined =
            part.pathMap?.[option.id as ProjectBuildPath];
          return {
            optionId: option.id,
            optionLabel: optionTitle(option, simple),
            how: entry?.how ?? null,
            coverage: entry ? COVERAGE[entry.how] : null,
            note: entry?.note ?? null,
          };
        }),
      }));
  });
  protected readonly hasWork = computed(() =>
    Object.values(this.work()).some((items) => items.length > 0),
  );

  protected titleOf(option: ProjectDecisionOption): string {
    return optionTitle(option, this.isSimple());
  }

  protected workFor(optionId: string): readonly PathWork[] {
    return this.work()[optionId] ?? [];
  }
}
