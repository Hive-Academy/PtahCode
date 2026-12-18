/**
 * Host port for closing child sessions linked to a task during close-out
 * (TASK_2026_2529_f5c5, P6 of TASK_2026_2512_e30c).
 *
 * Bound by the host composition root (Electron: `task-end-hook-composition.ts`)
 * to `ISessionSpawner.closeForTask`. Kept as a type-only port so `task-end-hook`
 * never imports `cli-agent-runtime`.
 */

export interface CloseOutSessionCloseInput {
  readonly taskId: string;
  readonly branch: string;
  readonly mainRoot: string;
  readonly sessionIds: readonly string[];
}

export interface CloseOutSessionCloseResult {
  readonly closed: readonly string[];
  readonly deferred: readonly string[];
  readonly skipped: readonly {
    readonly sessionId: string;
    readonly reason: string;
  }[];
}

export interface SessionClosePort {
  matchForTask(input: CloseOutSessionCloseInput): readonly string[];
  closeForTask(
    input: CloseOutSessionCloseInput,
  ): Promise<CloseOutSessionCloseResult>;
}
