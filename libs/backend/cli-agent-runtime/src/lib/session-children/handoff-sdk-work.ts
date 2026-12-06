import type { SessionLifecycleManager } from '@ptah-extension/agent-sdk';

export function readHandoffSdkWork(
  record: ReturnType<SessionLifecycleManager['find']>,
): readonly string[] | undefined {
  const hold = record?.activityHold;
  if (!record?.query || record.ending || !hold) return undefined;
  try {
    return hold.readLiveWork?.({ includeWakeups: false });
  } catch {
    // degradation-audit: optional-capability - a failed inventory read has the
    // same effect as a missing one: `undefined` means "work may be live",
    // so the caller keeps the predecessor open and reports the deferral.
    return undefined;
  }
}

export function handoffLiveWorkDetail(ids: readonly string[] | undefined): string {
  const work = ids
    ? `${ids.length} subagents/tasks are still running (${ids.join(', ')}).`
    : 'The session could not check whether subagents or tasks are still running.';
  return `${work} Wait for them to finish and collect their results, or stop them deliberately, then call ptah_session_handoff again. Nothing was closed.`;
}
