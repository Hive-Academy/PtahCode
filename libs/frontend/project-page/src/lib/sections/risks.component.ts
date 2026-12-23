import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  Clock,
  CircleDollarSign,
  LucideAngularModule,
  type LucideIconData,
} from 'lucide-angular';
import type {
  ProjectRisk,
  ProjectRiskKind,
  ProjectRiskLevel,
} from '@ptah-extension/shared';
import type { ProjectView } from '../state/apply-outbox';
import { SectionFrameComponent } from './section-frame.component';
import { plainTitle } from './section-labels';

type GaugeLevel = ProjectRiskLevel | 'none';

const LEVEL_RANK: Record<ProjectRiskLevel, number> = { low: 1, medium: 2, high: 3 };
const LEVEL_WORD: Record<GaugeLevel, string> = {
  none: 'None listed',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};
const KIND_WORD: Record<ProjectRiskKind, string> = {
  time: 'Time',
  money: 'Money',
  other: 'Other',
};
const KIND_ICON: Partial<Record<ProjectRiskKind, LucideIconData>> = {
  time: Clock,
  money: CircleDollarSign,
};

/** Needle angle in degrees on the half circle: 180 is the left end, 0 the right end. */
const NEEDLE_ANGLE: Record<ProjectRiskLevel, number> = { low: 150, medium: 90, high: 30 };
const CX = 60;
const CY = 58;
const R = 44;

function pointOn(angle: number, radius = R): { x: number; y: number } {
  const rad = (angle * Math.PI) / 180;
  return { x: CX + radius * Math.cos(rad), y: CY - radius * Math.sin(rad) };
}

function arc(from: number, to: number): string {
  const a = pointOn(from);
  const b = pointOn(to);
  return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} A ${R} ${R} 0 0 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
}

/** The three bands of a gauge, left (low) to right (high). */
const BANDS: readonly { level: ProjectRiskLevel; path: string }[] = [
  { level: 'low', path: arc(180, 122) },
  { level: 'medium', path: arc(118, 62) },
  { level: 'high', path: arc(58, 0) },
];

export interface RiskGauge {
  kind: 'time' | 'money';
  title: string;
  level: GaugeLevel;
  word: string;
  count: string;
  icon: LucideIconData;
  needle: { x: number; y: number } | null;
}

interface RiskRow {
  risk: ProjectRisk;
  kindWord: string;
  levelWord: string;
  /** The decision it links to, when the file has that decision. */
  decision: { id: string; title: string } | null;
}

/**
 * Risks to time and money: two gauges (Time, Money) with the level as a word
 * and the number of risks under each, then the list with the reason and a
 * link to the decision. Every level is Ptah's estimate; the text says so.
 */
@Component({
  selector: 'ptah-risks',
  standalone: true,
  imports: [LucideAngularModule, SectionFrameComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './risks.component.html',
  styleUrls: ['./section-tokens.css', './risks.component.css'],
})
export class RisksComponent {
  public readonly view = input.required<ProjectView>();
  public readonly startOpen = input(true);
  /** The user pressed the link of a risk: the id of the decision it points to. */
  public readonly decisionRequested = output<string>();

  protected readonly bands = BANDS;
  protected readonly cx = CX;
  protected readonly cy = CY;

  private readonly risks = computed(() => this.view().state.risks ?? []);

  protected readonly gauges = computed((): RiskGauge[] =>
    (['time', 'money'] as const).map((kind) => {
      const own = this.risks().filter((r) => r.kind === kind);
      const top = own.reduce<GaugeLevel>(
        (best, r) =>
          best === 'none' || LEVEL_RANK[r.level] > LEVEL_RANK[best] ? r.level : best,
        'none',
      );
      return {
        kind,
        title: KIND_WORD[kind],
        level: top,
        word: LEVEL_WORD[top],
        count: `${own.length} ${own.length === 1 ? 'risk' : 'risks'}`,
        icon: KIND_ICON[kind] as LucideIconData,
        needle: top === 'none' ? null : pointOn(NEEDLE_ANGLE[top], R - 6),
      };
    }),
  );

  protected readonly rows = computed((): RiskRow[] => {
    const titles = new Map(
      this.view().decisions.map((d) => [d.decision.id, plainTitle(d.decision.title)]),
    );
    return [...this.risks()]
      .sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level])
      .map((risk) => ({
        risk,
        kindWord: KIND_WORD[risk.kind],
        levelWord: LEVEL_WORD[risk.level],
        decision: this.linkFor(risk, titles),
      }));
  });

  protected readonly total = computed(() => this.risks().length);

  private linkFor(
    risk: ProjectRisk,
    titles: ReadonlyMap<string, string>,
  ): RiskRow['decision'] {
    const title =
      risk.decisionId === undefined ? undefined : titles.get(risk.decisionId);
    return risk.decisionId !== undefined && title !== undefined
      ? { id: risk.decisionId, title }
      : null;
  }

  protected iconFor(kind: ProjectRiskKind): LucideIconData | null {
    return KIND_ICON[kind] ?? null;
  }
}
