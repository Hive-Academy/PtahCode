import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import type { TaskSpecSummary } from '@ptah-extension/shared';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import { Copy, GitBranch, LucideAngularModule } from 'lucide-angular';
import { taskWorktreeName } from '../../task-worktree-presentation';

@Component({
  selector: 'ptah-task-worktree-badges',
  standalone: true,
  imports: [PtahBadgeDirective, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0 max-w-full' },
  template: `
    @if (worktreeBadge() || siblingCopiesBadge()) {
      <div
        class="flex flex-wrap items-center gap-1 min-w-0 max-w-full"
        [attr.data-testid]="surface() + '-worktree-row'"
      >
        @if (worktreeBadge(); as badge) {
          <span
            ptahBadge
            tone="neutral"
            size="xs"
            appearance="outline"
            class="gap-0.5 max-w-full text-base-content"
            role="note"
            [attr.data-testid]="surface() + '-worktree'"
            [title]="badge.title"
            [attr.aria-label]="badge.title"
          >
            <lucide-angular
              [img]="GitBranchIcon"
              class="w-2.5 h-2.5 shrink-0"
              aria-hidden="true"
            />
            <span class="ptah-badge-text font-mono" aria-hidden="true">{{
              badge.text
            }}</span>
          </span>
        }
        @if (siblingCopiesBadge(); as badge) {
          <span
            ptahBadge
            tone="neutral"
            size="xs"
            appearance="outline"
            class="gap-0.5 text-base-content"
            role="note"
            [attr.data-testid]="surface() + '-sibling-copies'"
            [title]="badge.title"
            [attr.aria-label]="badge.title"
          >
            <lucide-angular
              [img]="CopyIcon"
              class="w-2.5 h-2.5 shrink-0"
              aria-hidden="true"
            />
            <span aria-hidden="true"
              >also in
              <span
                class="tabular-nums"
                [attr.data-testid]="surface() + '-sibling-copies-count'"
                >{{ badge.count }}</span
              >
              {{ badge.count === 1 ? 'worktree' : 'worktrees' }}</span
            >
          </span>
        }
      </div>
    }
  `,
})
export class TaskWorktreeBadgesComponent {
  public readonly task = input.required<TaskSpecSummary>();
  public readonly surface = input.required<'task-card' | 'task-row'>();

  protected readonly GitBranchIcon = GitBranch;
  protected readonly CopyIcon = Copy;

  protected readonly worktreeBadge = computed<{
    readonly text: string;
    readonly title: string;
  } | null>(() => {
    const worktree = this.task().worktree;
    if (worktree === undefined) return null;
    const where =
      worktree.branch === null
        ? `Lives in worktree ${worktree.path} (detached HEAD).`
        : `Lives in worktree ${worktree.path} on branch ${worktree.branch}.`;
    return {
      text: taskWorktreeName(worktree),
      title: `${where} Opening, editing and status changes act on that worktree.`,
    };
  });

  /**
   * The "also in N worktrees" badge lists the other copies in its title.
   */
  protected readonly siblingCopiesBadge = computed<{
    readonly count: number;
    readonly title: string;
  } | null>(() => {
    const copies = this.task().siblingCopies ?? [];
    if (copies.length === 0) return null;
    const places = copies
      .map((copy) =>
        copy.branch === null
          ? `${copy.path} (detached HEAD)`
          : `${copy.path} (branch ${copy.branch})`,
      )
      .join('; ');
    const lead =
      copies.length === 1
        ? `A copy also exists in ${places}.`
        : `Copies also exist in: ${places}.`;
    const worktree = this.task().worktree;
    const shown =
      worktree === undefined
        ? 'the copy in this checkout'
        : `the copy in ${worktree.path}`;
    return {
      count: copies.length,
      title: `${lead} This ${this.surface() === 'task-card' ? 'card' : 'row'} shows ${shown}.`,
    };
  });
}
