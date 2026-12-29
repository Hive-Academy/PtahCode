import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
} from '@angular/core';
import type { TaskSpecSummary } from '@ptah-extension/shared';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import { Copy, GitBranch, LucideAngularModule } from 'lucide-angular';
import { normalizeRootKey } from '../../services/tasks-store.service';
import { TaskSessionLinksService } from '../../services/task-session-links.service';
import { taskWorktreeName } from '../../task-worktree-presentation';

@Component({
  selector: 'ptah-task-worktree-badges',
  standalone: true,
  imports: [PtahBadgeDirective, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0 max-w-full empty:hidden' },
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

  private readonly sessionLinks = inject(TaskSessionLinksService);

  protected readonly GitBranchIcon = GitBranch;
  protected readonly CopyIcon = Copy;

  public constructor() {
    // The board fetches the task links once for every mounted consumer; this
    // badge needs them to decide which worktree copies are worth showing.
    inject(DestroyRef).onDestroy(this.sessionLinks.retain());
  }

  /** Comparison keys of the worktrees a session linked to this task runs in. */
  private readonly linkedWorktreeKeys = computed<ReadonlySet<string>>(() => {
    const keys = new Set<string>();
    for (const session of this.sessionLinks.linksFor(this.task().id)) {
      const path = session.worktreePath;
      if (typeof path === 'string' && path.length > 0) {
        keys.add(normalizeRootKey(path));
      }
    }
    return keys;
  });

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
   * The "also in N worktrees" badge lists the other copies in its title, but
   * only copies in a worktree linked to this task: every worktree made from
   * `main` holds every committed task folder, so an unfiltered count decorates
   * almost every card and marks nothing (GitHub #1771 D1). A copy is linked
   * when a session linked to the task runs in its worktree.
   */
  protected readonly siblingCopiesBadge = computed<{
    readonly count: number;
    readonly title: string;
  } | null>(() => {
    const linked = this.linkedWorktreeKeys();
    const copies = (this.task().siblingCopies ?? []).filter((copy) =>
      linked.has(normalizeRootKey(copy.path)),
    );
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
