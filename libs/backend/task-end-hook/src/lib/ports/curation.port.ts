import type { TaskEndCurationResult } from '@ptah-extension/shared';

/**
 * Curates one ended session for the close-curate step (plan Component 6.1).
 *
 * The Electron host binds it to `MemoryTriggerService.curateSessionForTaskEnd`
 * and converts the engine's `CuratorRunReason` to `TaskEndCuratorReason`
 * through a typed identity map (plan Component 10).
 *
 * The result carries codes and counts only: no engine text, path or error
 * message crosses this port. A rejected promise (adapter fault, engine not
 * registered) is handled by each caller:
 * - the close-curate step records `failed/curator-failed` and keeps the error
 *   text in a debug log line only;
 * - the close-out `memory` step records a `threw` outcome for that session
 *   (code `port-rejected`) and stores a short exception text in the step
 *   detail and the warn log line. The text first goes through
 *   `sanitizeCloseOutError`, which bounds it and replaces paths, e-mail
 *   addresses and credential-shaped values.
 */
export interface CurationPort {
  curateEndedSession(
    sessionId: string,
    workspaceRoot: string,
    signal: AbortSignal,
  ): Promise<TaskEndCurationResult>;
}
