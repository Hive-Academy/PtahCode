import {
  TASK_END_TOKENS,
  connectTaskEndHook,
  type TaskEndHookHandle,
  type TaskPrReconcilerService,
  reconcileScanPass,
  type ReconcileScanDeps,
  type TaskCloseOutService,
  type ITaskCloseOutStore,
  type PrReconcileScanStatusHolder,
  TASK_END_HOOK_SECTION,
  TASK_END_HOOK_KEYS,
  TASK_END_HOOK_DEFAULTS,
} from '@ptah-extension/task-end-hook';
import {
  TASK_SPECS_TOKENS,
  readTaskPhaseReading,
  type TaskIndexService,
} from '@ptah-extension/task-specs';
import {
  PLATFORM_TOKENS,
  normalizeWorkspaceRoot,
  type IWorkspaceProvider,
  type IDisposable,
} from '@ptah-extension/platform-core';
import {
  SESSION_ORGANIZATION_TOKENS,
  type SessionOrganizationStore,
} from '@ptah-extension/session-organization';
import type { Logger } from '@ptah-extension/vscode-core';
import type { DependencyContainer } from 'tsyringe';

/** What shutdown holds: stop the hook, then wait (bounded) for it to settle. */
export interface TaskEndHookActivationHandle {
  dispose(): void;
  awaitStopped(): Promise<void>;
}

/**
 * Starts the task-end hook (TASK_2026_886, plan Component 10): connects the
 * detector-to-worker wake, reconciles every open repository, starts the
 * worker and subscribes the detector to index, write-settle and workspace
 * folder events, in that order.
 *
 * Returns `null` when the hook is not registered (no SQLite, Batch 17), when
 * `signal` is already aborted or aborts during startup, and when any startup
 * step throws. A failure is logged with a fixed message only, so no raw error
 * text (paths, tokens) reaches the log; the hook is a report-only background
 * feature, and the rest of the boot continues without it.
 *
 * The hook deletes, moves and archives nothing and never fetches (C1, C3);
 * this activation only starts it.
 */
export async function startTaskEndHook(
  container: DependencyContainer,
  signal: AbortSignal,
  logger: Pick<Logger, 'error'> & Partial<Pick<Logger, 'info' | 'warn'>>,
): Promise<TaskEndHookActivationHandle | null> {
  if (
    signal.aborted ||
    !container.isRegistered(TASK_END_TOKENS.DETECTOR) ||
    !container.isRegistered(TASK_END_TOKENS.WORKER)
  ) {
    return null;
  }

  let hook: TaskEndHookHandle;
  try {
    hook = connectTaskEndHook(container);
  } catch (_error: unknown) {
    logger.error(
      'Task-end hook connect failed',
      new Error('Task-end hook connect failed'),
    );
    return null;
  }

  let disposed = false;
  const continuationTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; dueAt: number }
  >();
  const clearContinuations = (): void => {
    for (const { timer } of continuationTimers.values()) clearTimeout(timer);
    continuationTimers.clear();
  };
  let reconcileSubscription: IDisposable | null = null;
  let reconciler: TaskPrReconcilerService | null = null;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearContinuations();
    signal.removeEventListener('abort', dispose);
    reconcileSubscription?.dispose();
    reconciler?.dispose();
    hook.dispose();
  };
  // An abort mid-reconcile disposes the detector, which aborts its in-flight
  // git calls, so startup does not hold the quit open.
  signal.addEventListener('abort', dispose, { once: true });

  try {
    await hook.detector.reconcileStartup();
    if (disposed) return null;
    hook.worker.start();
    hook.detector.subscribe();
    try {
      if (
        container.isRegistered(TASK_END_TOKENS.PR_RECONCILER) &&
        container.isRegistered(TASK_END_TOKENS.CLOSE_OUT_SERVICE) &&
        container.isRegistered(TASK_END_TOKENS.STORE) &&
        container.isRegistered(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE) &&
        container.isRegistered(PLATFORM_TOKENS.WORKSPACE_PROVIDER) &&
        container.isRegistered(SESSION_ORGANIZATION_TOKENS.STORE)
      ) {
        const prReconciler = container.resolve<TaskPrReconcilerService>(
          TASK_END_TOKENS.PR_RECONCILER,
        );
        reconciler = prReconciler;
        const closeOut = container.resolve<TaskCloseOutService>(
          TASK_END_TOKENS.CLOSE_OUT_SERVICE,
        );
        const store = container.resolve<ITaskCloseOutStore>(
          TASK_END_TOKENS.STORE,
        );
        const index = container.resolve<TaskIndexService>(
          TASK_SPECS_TOKENS.TASK_INDEX_SERVICE,
        );
        const workspace = container.resolve<IWorkspaceProvider>(
          PLATFORM_TOKENS.WORKSPACE_PROVIDER,
        );
        const organization = container.resolve<SessionOrganizationStore>(
          SESSION_ORGANIZATION_TOKENS.STORE,
        );
        const isActive = (): boolean =>
          !disposed && reconciler === prReconciler;
        // Optional: the drawer's skip counters (0a.7) read this holder.
        const scanStatus = container.isRegistered(
          TASK_END_TOKENS.PR_SCAN_STATUS,
        )
          ? container.resolve<PrReconcileScanStatusHolder>(
              TASK_END_TOKENS.PR_SCAN_STATUS,
            )
          : null;

        const scan = async (root: string): Promise<void> => {
          const deps: ReconcileScanDeps = {
            listTasks: (root) => index.list(root),
            listTaskLinks: (root, taskId) =>
              organization
                .listTaskLinks(root, [taskId])
                .map(({ sessionId }) => {
                  const entry = organization.getOrganization(root, sessionId);
                  return {
                    sessionId,
                    worktreePath: entry?.worktreePath ?? undefined,
                    branch: entry?.branch ?? undefined,
                  };
                }),
            resolveRepoId: async (root) => {
              const repoId = await hook.detector.resolveRepoId(root);
              return isActive() ? repoId : null;
            },
            resolveMainRoot: (root) =>
              isActive()
                ? hook.detector.resolveMainRoot(root)
                : Promise.resolve(null),
            getCloseOutForTask: (repoId, taskId, prNumber) =>
              store.getCloseOutForTask(repoId, taskId, prNumber),
            listIncompleteRuns: (repoId) => store.listIncompleteRuns(repoId),
            isOptedIn: () =>
              workspace.getConfiguration<unknown>(
                TASK_END_HOOK_SECTION,
                TASK_END_HOOK_KEYS.autoRemoveMergedWorktreeAndBranch,
                TASK_END_HOOK_DEFAULTS.autoRemoveMergedWorktreeAndBranch,
              ) === true,
            isAutoCloseSessionsEnabled: () =>
              workspace.getConfiguration<unknown>(
                TASK_END_HOOK_SECTION,
                TASK_END_HOOK_KEYS.autoClearFinishedSessions,
                TASK_END_HOOK_DEFAULTS.autoClearFinishedSessions,
              ) === true,
            scheduleContinuation: (delayMs) => schedule(root, delayMs),
            readPhaseState: (root, taskId) =>
              readTaskPhaseReading(root, taskId),
            reconcile: (input, hasCloseOut, isHeld) =>
              isActive()
                ? prReconciler.reconcile(input, hasCloseOut, isHeld)
                : Promise.resolve({ kind: 'unknown' }),
            resumeStored: (run, request) =>
              isActive() ? closeOut.run(request) : Promise.resolve(run),
            warnLearningWait: (record, request) => {
              if (isActive()) prReconciler.watchLearningWait(record, request);
            },
            logger: {
              warn: (message, summary) => {
                if (isActive())
                  (logger.warn ?? logger.info)?.call(logger, message, summary);
              },
            },
          };
          const summary = await reconcileScanPass(deps, root);
          if (isActive()) scanStatus?.record(root, summary.skipped);
          if (isActive() && Object.keys(summary.failed).length === 0) {
            logger.info?.('Task PR reconcile scan', summary);
          }
        };

        const scans = new Map<string, { queued: boolean }>();
        const schedule = (root: string, delayMs = 0): void => {
          if (!isActive()) return;
          const key = normalizeWorkspaceRoot(root);
          const pending = continuationTimers.get(key);
          if (delayMs > 0) {
            // One timer per root. A shorter delay replaces a longer pending one
            // (a 5-minute lookup retry must not wait behind the 30-minute held
            // recheck); a longer or equal delay never replaces a pending one.
            const dueAt = performance.now() + delayMs;
            if (pending !== undefined) {
              if (dueAt >= pending.dueAt) return;
              clearTimeout(pending.timer);
            }
            continuationTimers.set(key, {
              timer: setTimeout(() => {
                continuationTimers.delete(key);
                schedule(root);
              }, delayMs),
              dueAt,
            });
            return;
          }
          if (pending !== undefined) {
            clearTimeout(pending.timer);
            continuationTimers.delete(key);
          }
          const running = scans.get(key);
          if (running) {
            running.queued = true;
            return;
          }
          const state = { queued: false };
          scans.set(key, state);
          void (async () => {
            do {
              state.queued = false;
              try {
                await scan(root);
              } catch (error: unknown) {
                if (isActive()) {
                  logger.error(
                    'Task PR reconcile failed',
                    error instanceof Error ? error : new Error(String(error)),
                  );
                }
              }
            } while (state.queued && isActive());
            scans.delete(key);
          })();
        };
        // Every reason schedules a pass, `overlay` included: the scan gates on
        // the effective status from `index.list()`, and git merged evidence can
        // move a `backlog`/`blocked` carrier into the eligible set after a pass
        // has already skipped it. Concurrent requests coalesce per root.
        reconcileSubscription = index.onDidChangeIndex((event) =>
          schedule(event.workspaceRoot),
        );
        for (const root of workspace.getWorkspaceFolders()) {
          schedule(root);
          const repoId = hook.detector.cachedRepoId(root);
          if (repoId && store.mergedTaskIds(repoId).size > 0)
            index.notifyStatusOverlayChanged(root);
        }
      }
    } catch (error: unknown) {
      clearContinuations();
      reconcileSubscription?.dispose();
      reconciler?.dispose();
      reconcileSubscription = null;
      reconciler = null;
      logger.error(
        'Task PR reconciler wiring failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  } catch (_error: unknown) {
    dispose();
    logger.error(
      'Task-end hook start failed',
      new Error('Task-end hook start failed'),
    );
    return null;
  }

  return { dispose, awaitStopped: () => hook.awaitStopped() };
}
