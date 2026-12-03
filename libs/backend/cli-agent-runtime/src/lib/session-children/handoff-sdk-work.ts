import type { SessionLifecycleManager } from '@ptah-extension/agent-sdk';

export function readHandoffSdkWork(
  record: ReturnType<SessionLifecycleManager['find']>,
): readonly string[] | undefined {
  const hold = record?.activityHold;
  if (!record?.query || record.ending || !hold) return undefined;
  try {
    return hold.readLiveWork?.();
  } catch {
    // A failed inventory read must have the same effect as a missing one.
    return undefined;
  }
}

export function handoffLiveWorkDetail(ids: readonly string[] | undefined): string {
  const work = ids
    ? `${ids.length} subagents/tasks are still running (${ids.join(', ')}).`
    : 'The session could not check whether subagents or tasks are still running.';
  return `${work} Wait for them to finish and collect their results, or stop them deliberately, then call ptah_session_handoff again. Nothing was closed.`;
}
