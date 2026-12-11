export const HANDOFF_SLASH = /^\/session-handoff(?:\s|$)/;

export function isHandoffWorkBlocker(
  prompt: string,
  outcome?: { success: boolean; errorCode?: string; error?: string },
): boolean {
  return outcome?.success === false && HANDOFF_SLASH.test(prompt.trim()) && (
    outcome.errorCode === 'HANDOFF_WORK_RUNNING' ||
    outcome.error?.startsWith('Work is still running') === true
  );
}
