import type { TaskWorktreeRef } from '@ptah-extension/shared';

export function taskWorktreeName(worktree: TaskWorktreeRef): string {
  const segments = worktree.path.split(/[\\/]+/).filter(Boolean);
  return worktree.branch ?? segments[segments.length - 1] ?? worktree.path;
}

export function siblingTaskStartReason(worktree?: TaskWorktreeRef): string {
  return worktree
    ? `Open worktree "${taskWorktreeName(worktree)}" to start the task.`
    : 'Open this worktree to start the task.';
}
