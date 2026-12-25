import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import {
  CircleDot,
  Check,
  LucideAngularModule,
  TriangleAlert,
  Wrench,
  ArrowLeft,
  type LucideIconData,
} from 'lucide-angular';
import type {
  ProjectPart,
  ProjectPathCoverage,
  ProjectTerm,
} from '@ptah-extension/shared';
import { PtahBadgeDirective, PtahButtonDirective } from '@ptah-extension/ui';
import { LearnMoreComponent } from '../depth/learn-more.component';
import { SimpleTextComponent } from '../depth/simple-text.component';
import { ViewDepthService } from '../depth/view-depth.service';
import type { OutboxEntry } from '../state/apply-outbox';
import { COVERAGE_WORDS, type PathOption } from './section-labels';

/** What the map knows about one part; the node and the panel both read it. */
export interface MapNodeView {
  part: ProjectPart;
  removalEntry: OutboxEntry | null;
  classLabel: string;
  /** An optional part that is off. */
  optionalOff: boolean;
  talksTo: { name: string; optionalOff: boolean }[];
  hasOpenDecision: boolean;
}

export const COVERAGE_ICONS: Readonly<
  Record<ProjectPathCoverage, LucideIconData>
> = {
  covered: Check,
  partly: CircleDot,
  custom: Wrench,
  gap: TriangleAlert,
};

/**
 * The side panel of the system map: what the part is (plain words in Simple
 * view, the technical role in Technical view), "Talks to" as text, how each
 * build path covers the part, and Remove part with Undo. It only shows data and
 * reports button presses; the map owns the outbox.
 */
@Component({
  selector: 'ptah-map-part-detail',
  standalone: true,
  imports: [
    LearnMoreComponent,
    LucideAngularModule,
    PtahBadgeDirective,
    PtahButtonDirective,
    SimpleTextComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './map-part-detail.component.html',
  styleUrls: ['./section-tokens.css', './map-part-detail.component.css'],
})
export class MapPartDetailComponent {
  public readonly node = input.required<MapNodeView>();
  public readonly paths = input<readonly PathOption[]>([]);
  /** The panel sits below the map: show "Back to the map". */
  public readonly showBack = input(false);
  /** The wizard tab whose chat box gets a "Learn more" question. */
  public readonly tabId = input<string | null>(null);
  public readonly headingId = input.required<string>();
  /** The glossary (`state.terms`): a listed word in the simple text gets a term button. */
  public readonly terms = input<readonly ProjectTerm[]>([]);
  /** Why Undo did nothing (the answer already sits in the chat box), or empty. */
  public readonly undoBlock = input('');

  public readonly removeRequested = output<void>();
  public readonly undoRequested = output<void>();
  public readonly backRequested = output<void>();
  /** "Ask Ptah about this" put a question in the chat box. */
  public readonly composerFilled = output<void>();

  protected readonly depth = inject(ViewDepthService).depth;
  /** Simple view shows the part's plain words; no simple text falls back to the role. */
  protected readonly simpleText = computed(() =>
    this.depth() === 'simple' ? (this.node().part.simple ?? null) : null,
  );
  /**
   * Simple view shows plain words only: the coverage notes (they name tools and
   * jobs) move into the "Technical details" disclosure.
   */
  protected readonly notesInDetails = computed(
    () => this.simpleText() !== null,
  );
  protected readonly missingSimple = computed(
    () => this.depth() === 'simple' && !this.node().part.simple,
  );

  protected readonly backIcon = ArrowLeft;
  protected readonly icons = COVERAGE_ICONS;
  protected readonly words = COVERAGE_WORDS;

  protected talksToText(): string {
    const list = this.node().talksTo;
    return list.length > 0
      ? list
          .map((t) => (t.optionalOff ? `${t.name} (optional, off)` : t.name))
          .join(', ')
      : 'nothing else';
  }

  protected coverageNotes(): { path: PathOption; note: string }[] {
    return this.coverage().filter((row) => row.note !== '');
  }

  protected coverage(): {
    path: PathOption;
    how: ProjectPathCoverage;
    note: string;
  }[] {
    const map = this.node().part.pathMap;
    if (!map) return [];
    return this.paths().flatMap((path) => {
      const entry = map[path.id];
      return entry ? [{ path, how: entry.how, note: entry.note }] : [];
    });
  }
}
