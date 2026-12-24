import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import {
  isCostlyDecision,
  type ProjectRiskKind,
  type ProjectRiskLevel,
} from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';
import type { ProjectView } from '../state/apply-outbox';
import { plainTitle } from '../sections/section-labels';
import { waitingCount } from './waiting-count';

export type PageSectionKey =
  | 'overview'
  | 'decisions'
  | 'map'
  | 'plan'
  | 'risks'
  | 'journeys'
  | 'data'
  | 'features'
  | 'words';

const LEVEL_RANK: Record<ProjectRiskLevel, number> = {
  low: 1,
  medium: 2,
  high: 3,
};
const LEVEL_WORD: Record<ProjectRiskLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};
const GAUGE_KINDS: readonly { kind: ProjectRiskKind; title: string }[] = [
  { kind: 'money', title: 'Money' },
  { kind: 'time', title: 'Time' },
];

interface GaugeRow {
  title: string;
  word: string;
  count: string;
  /** 0 when no risk is listed, else 1 to 3 filled segments. */
  level: number;
}

/** Most bars the stage strip draws. */
const MAX_STAGE_BARS = 12;

/** A summary up to this length shows whole; a longer one folds to two lines. */
const SUMMARY_SHORT_CHARS = 110;

let nextHeaderId = 0;

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The short summary strip on top of the page: what we are building, how far
 * we are, what needs the user now (and the one next action) and the risk gauges.
 * Every number is read from the state file; a missing deadline says so.
 * The levels are Ptah's estimate and the text says it.
 */
@Component({
  selector: 'ptah-dashboard-header',
  standalone: true,
  imports: [PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-header.component.html',
  styleUrls: [
    '../sections/section-tokens.css',
    './dashboard-header.component.css',
  ],
})
export class DashboardHeaderComponent {
  public readonly view = input.required<ProjectView>();

  /** The user asked to jump to a section of the page. */
  public readonly navigate = output<PageSectionKey>();
  /** The user asked to open one decision in full. */
  public readonly openDecision = output<string>();

  private readonly ownId = `ptah-dh-${++nextHeaderId}`;
  protected readonly buildingId = `${this.ownId}-building`;
  protected readonly farId = `${this.ownId}-far`;
  protected readonly needsId = `${this.ownId}-needs`;
  protected readonly risksId = `${this.ownId}-risks`;

  protected readonly state = computed(() => this.view().state);
  /** The summary is longer than two lines: the user can open the whole text. */
  protected readonly summaryOpen = signal(false);
  protected readonly summaryLong = computed(
    () => (this.state().summary ?? '').length > SUMMARY_SHORT_CHARS,
  );
  protected readonly waiting = computed(() => waitingCount(this.view()));

  /**
   * One bar per stage up to 12 bars. A longer plan keeps 12 bars and fills the
   * same share of them, so stage 11 of 30 is not drawn as almost done. Only the
   * last stage fills every bar; a started stage fills at least one.
   */
  protected readonly stageBars = computed(() => {
    const { index, total } = this.state().stage;
    const count = Math.max(1, Math.min(total, MAX_STAGE_BARS));
    const filled =
      total <= MAX_STAGE_BARS
        ? index
        : index >= total
          ? count
          : Math.min(
              count - 1,
              Math.max(index > 0 ? 1 : 0, Math.round((index / total) * count)),
            );
    return Array.from({ length: count }, (_, i) => i + 1 <= filled);
  });

  protected readonly decisionsWaiting = computed(
    () =>
      this.view().decisions.filter(
        (v) => v.waiting && v.standing !== 'deferred',
      ).length,
  );
  protected readonly questionsWaiting = computed(
    () =>
      this.view().questions.filter((q) => q.question.answer === null).length,
  );
  /**
   * One short sentence: "1 decision needs you.", "3 decisions need you." or,
   * with both kinds, "4 things need you: 3 decisions and 1 question." A zero
   * part is left out.
   */
  protected readonly waitingText = computed(() => {
    const decisions = this.decisionsWaiting();
    const questions = this.questionsWaiting();
    const total = decisions + questions;
    const decisionText = plural(decisions, 'decision', 'decisions');
    const questionText = plural(questions, 'question', 'questions');
    if (decisions > 0 && questions > 0) {
      return `${total} things need you: ${decisionText} and ${questionText}.`;
    }
    const only = decisions > 0 ? decisionText : questionText;
    return `${only} ${total === 1 ? 'needs' : 'need'} you.`;
  });

  /** The first decision that needs the user, costly ones first (the view is sorted that way). */
  protected readonly startHere = computed(() => {
    const first = this.view().decisions.find(
      (v) => v.waiting && v.standing !== 'deferred',
    );
    if (!first) return null;
    return {
      id: first.decision.id,
      title: plainTitle(first.decision.title),
      costly: isCostlyDecision(first.decision),
    };
  });

  protected readonly riskCount = computed(
    () => (this.state().risks ?? []).length,
  );
  protected readonly gauges = computed((): GaugeRow[] => {
    const risks = this.state().risks ?? [];
    return GAUGE_KINDS.map(({ kind, title }) => {
      const own = risks.filter((r) => r.kind === kind);
      const top = own.reduce<ProjectRiskLevel | null>(
        (best, r) =>
          best === null || LEVEL_RANK[r.level] > LEVEL_RANK[best]
            ? r.level
            : best,
        null,
      );
      return {
        title,
        word: top === null ? 'None listed' : LEVEL_WORD[top],
        count: plural(own.length, 'risk', 'risks'),
        level: top === null ? 0 : LEVEL_RANK[top],
      };
    });
  });
}
