import type { SessionChildSnapshot } from '@ptah-extension/cli-agent-runtime';

export function formatQueuedChild(child: SessionChildSnapshot): string {
  const queued = child.startup?.kind === 'queued' ? child.startup : undefined;
  return [
    `- ${child.label} (${child.childSessionId}): queued for ${queued?.reason ?? 'memory'}; branch ${child.branch}`,
    queued?.detail ?? 'no worktree or tab yet',
    'Check ptah_session_status for progress or cancel with ptah_session_stop.',
  ].filter(Boolean).join(' ');
}

export function queuedStartText(child: SessionChildSnapshot): string {
  return [
    `Queued child session "${child.label}" (sessionId ${child.childSessionId}).`,
    formatQueuedChild(child),
  ].join('\n\n');
}

/** A child being provisioned may already have its planned worktree path. */
export function formatStartingChild(child: SessionChildSnapshot): string {
  const stage = child.startup?.kind === 'provisioning' ? child.startup.stage : undefined;
  const lines = [
    `- ${child.label} (${child.childSessionId}): ${stage ? `provisioning (${stage})` : 'starting'}`,
    `  branch ${child.branch}; started ${child.startedAt}`,
  ];
  if (child.worktreePath) lines.push(`  worktree ${child.worktreePath}`);
  if (child.taskId) lines.push(`  task ${child.taskId}`);
  lines.push('  Check ptah_session_status for progress.');
  return lines.join('\n');
}
