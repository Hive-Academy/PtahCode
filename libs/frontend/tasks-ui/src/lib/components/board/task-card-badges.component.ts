import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import {
  AlertTriangle,
  BookOpen,
  Bug,
  Copy,
  FlaskConical,
  GitMerge,
  LucideAngularModule,
  Palette,
  Rocket,
  Server,
  Sparkles,
  Wrench,
  type LucideIconData,
} from 'lucide-angular';
import {
  TASK_ESTIMATES,
  type TaskMergedEvidence,
  type TaskSpecSummary,
  type TaskType,
} from '@ptah-extension/shared';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import { TASK_ESTIMATE_LABELS, TASK_TYPE_TONES } from '../../task-presentation';

/**
 * Glyph per task type. Paired with {@link TASK_TYPE_TONES}: where two types
 * share a tone, the glyph and the word tell them apart.
 */
const TASK_TYPE_ICONS: Record<TaskType, LucideIconData> = {
  FEATURE: Sparkles,
  BUGFIX: Bug,
  REFACTORING: Wrench,
  DOCUMENTATION: BookOpen,
  RESEARCH: FlaskConical,
  DEVOPS: Server,
  SAAS_INIT: Rocket,
  CREATIVE: Palette,
};

/**
 * The card's meta row: type, estimate, executor, the duplicate marker and
 * the "merged (git)" marker. Presentational only.
 */
@Component({
  selector: 'ptah-task-card-badges',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex flex-wrap items-center gap-1',
    'data-testid': 'task-card-meta',
  },
  template: `
    <!-- Type: a soft tint of the type's tone with an edge of the same ink,
         and the type's own glyph. Types that share a tone still differ by
         glyph and word (TASK_TYPE_TONES). -->
    <span
      ptahBadge
      size="xs"
      appearance="soft"
      [tone]="typeTone()"
      class="gap-1 !border-solid font-semibold tracking-wide ![border-color:color-mix(in_oklch,currentColor_60%,transparent)]"
      data-testid="task-card-type"
      [attr.data-type]="type() ?? 'none'"
    >
      <lucide-angular
        [img]="typeIcon()"
        class="h-3 w-3 shrink-0"
        aria-hidden="true"
      />
      {{ type() ?? 'no type' }}
    </span>
    <!-- Estimate: a size pill. The letter is the value; the five ticks beside
         it are a scale drawn from TASK_ESTIMATES order and are aria-hidden
         reinforcement, never the carrier (the title names the size in words). -->
    @if (estimate(); as size) {
      <span
        ptahBadge
        size="xs"
        tone="neutral"
        [appearance]="size === 'L' || size === 'XL' ? 'soft' : 'outline'"
        class="gap-1 font-mono font-semibold"
        [title]="estimateTitle()"
        data-testid="task-card-estimate"
      >
        <span class="inline-flex items-end gap-px" aria-hidden="true">
          @for (tick of estimateTicks(); track $index) {
            <span
              class="w-[2px] rounded-[1px]"
              [class]="tick.on ? 'bg-current' : 'bg-current opacity-25'"
              [style.height.px]="tick.height"
            ></span>
          }
        </span>
        {{ size }}
      </span>
    }
    @if (executor(); as name) {
      <span
        ptahBadge
        tone="neutral"
        size="xs"
        class="gap-1 max-w-[9rem] pl-0.5"
        [title]="'Executor: ' + name"
        data-testid="task-card-executor"
      >
        @if (executorInitial(); as initial) {
          <span
            class="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-base-content text-[9px] font-bold uppercase leading-none text-base-100"
            aria-hidden="true"
            data-testid="task-card-executor-initial"
            >{{ initial }}</span
          >
        }
        <span class="ptah-badge-text">{{ name }}</span>
      </span>
    }
    <!-- Duplicate marker (FR-B4.4) — deliberately de-emphasised. -->
    @if (duplicates().length > 0) {
      <span
        ptahBadge
        tone="neutral"
        size="xs"
        class="gap-0.5 opacity-70"
        [title]="'Duplicates: ' + duplicates().join(', ')"
        data-testid="task-card-duplicate"
      >
        <lucide-angular [img]="CopyIcon" class="w-2.5 h-2.5" />
        duplicate
      </span>
    }
    <!-- Merged (git) (0d): the effective status is Done because a commit on
         main cites the task; task.md itself is unchanged. Outline, not soft:
         the ok ink fails AA on its own soft fill in anubis-light (design-spec
         §5). -->
    @if (mergedTitle(); as title) {
      <span
        ptahBadge
        tone="ok"
        appearance="outline"
        size="xs"
        class="gap-0.5"
        [title]="title"
        [attr.aria-label]="title"
        data-testid="task-card-merged"
      >
        <lucide-angular
          [img]="GitMergeIcon"
          class="w-2.5 h-2.5"
          aria-hidden="true"
        />
        merged (git)
      </span>
    }
  `,
})
export class TaskCardBadgesComponent {
  public readonly type = input<TaskSpecSummary['type']>(null);
  public readonly estimate = input<TaskSpecSummary['estimate']>(undefined);
  public readonly executor = input<TaskSpecSummary['executor']>(undefined);
  public readonly duplicates = input<readonly string[]>([]);
  /** Set only when git evidence (not the close-out store) made the task Done. */
  public readonly mergedEvidence = input<TaskMergedEvidence | null | undefined>(
    undefined,
  );

  /** Badge tone for the type; an unvalidated type is a warning. */
  protected readonly typeTone = computed(() => {
    const type = this.type();
    return type ? TASK_TYPE_TONES[type] : 'warn';
  });

  protected readonly typeIcon = computed(() => {
    const type = this.type();
    return type ? TASK_TYPE_ICONS[type] : AlertTriangle;
  });

  /**
   * The estimate pill's scale: one tick per size in `TASK_ESTIMATES` order,
   * lit up to and including this task's size. Order only — no point value.
   */
  protected readonly estimateTicks = computed(() => {
    const estimate = this.estimate();
    const at = estimate ? TASK_ESTIMATES.indexOf(estimate) : -1;
    return TASK_ESTIMATES.map((_, index) => ({
      on: index <= at,
      height: 4 + index * 1.5,
    }));
  });

  protected readonly estimateTitle = computed(() => {
    const estimate = this.estimate();
    return estimate ? `Estimate: ${TASK_ESTIMATE_LABELS[estimate]}` : '';
  });

  /**
   * First character of the executor, for its avatar disc. `Array.from` splits
   * by code point, so a name that starts outside the BMP is not cut in half.
   * A blank name gives `''`, and the template then renders no disc.
   */
  protected readonly executorInitial = computed(
    () => Array.from((this.executor() ?? '').trim())[0] ?? '',
  );

  /** Title and accessible name of the merged badge; `null` hides it. */
  protected readonly mergedTitle = computed(() => {
    const evidence = this.mergedEvidence();
    if (!evidence) return null;
    const sha = evidence.sha.slice(0, 7);
    return `Shown as Done because commit ${sha} on the default branch cites this task. task.md is unchanged.`;
  });

  protected readonly CopyIcon = Copy;
  protected readonly GitMergeIcon = GitMerge;
}
