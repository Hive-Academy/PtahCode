import type {
  IFileSystemProvider,
  LiveChatSessionResolver,
} from '@ptah-extension/platform-core';
import {
  PROJECT_STATE_CHANGED_MESSAGE,
  normalizeProjectRoot,
} from '@ptah-extension/shared';
import type {
  ProjectStateChangedNotification,
  ProjectStateIssue,
} from '@ptah-extension/shared';
import {
  ProjectStateChangedNotificationSchema,
  buildProjectStateDigest,
  buildProjectStateWriteReply,
  formatProjectStateIssues,
  parseProjectStateUpdate,
} from '@ptah-extension/shared/schemas';
import type {
  ProjectStateReadView,
  ProjectStateUpdate,
} from '@ptah-extension/shared/schemas';
import type { Logger } from '@ptah-extension/vscode-core';

import {
  updateProjectState,
  type ProjectStateIoOptions,
} from '../../project-state/project-state-io';

export interface ProjectStateToolReply {
  readonly isError: boolean;
  readonly text: string;
}

/** The workspace and session of the calling transport; never read from tool arguments. */
export interface ProjectStateScope {
  workspaceRoot?: string;
  sessionId?: string;
  /** Routing tab of the caller session, when the host knows it. */
  tabId?: string;
}

export type ProjectStateNotification = (
  type: typeof PROJECT_STATE_CHANGED_MESSAGE,
  payload: ProjectStateChangedNotification,
) => Promise<void>;

/** The lookups that resolve the caller session, as `ProtocolHandlerDependencies` supplies them. */
export interface ProjectStateScopeSources {
  liveChatSessions?: LiveChatSessionResolver;
  getSessionWorkspace?: (idOrTabId: string) => string | undefined;
  getSessionTabId?: (idOrTabId: string) => string | undefined;
}

/**
 * Resolve the caller's own workspace and tab. Same rule as the artifact case:
 * only the registered workspace of this session, with no fallback to another
 * session or to the open folder. Kept local so the artifact case stays as it is.
 */
export function resolveProjectStateScope(
  callerSessionId: string | undefined,
  sources: ProjectStateScopeSources,
): ProjectStateScope {
  const id = callerSessionId?.trim() || undefined;
  if (id === undefined) return {};
  const live = sources.liveChatSessions?.resolve(id);
  if (live?.kind === 'resolved') {
    const session = live.session;
    return {
      workspaceRoot:
        session.runtime === 'claude-sdk' ? session.cwd : session.workspaceRoot,
      sessionId: session.tabId ?? session.sessionId,
      ...(session.tabId === undefined ? {} : { tabId: session.tabId }),
    };
  }
  if (sources.liveChatSessions) return {};
  const tabId = sources.getSessionTabId?.(id);
  const workspaceRoot = sources.getSessionWorkspace?.(id);
  return {
    ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
    sessionId: tabId ?? id,
    ...(tabId === undefined ? {} : { tabId }),
  };
}

function requestsWrite(update: ProjectStateUpdate): boolean {
  return (
    update.set !== undefined ||
    update.upsert !== undefined ||
    update.remove !== undefined
  );
}

/** The notification schema caps issue text; a longer merge message is cut, never dropped. */
function fitNotificationIssue(issue: ProjectStateIssue): ProjectStateIssue {
  return {
    path: issue.path.slice(0, 200),
    message: issue.message.slice(0, 400),
  };
}

function readViewText(view: ProjectStateReadView): string {
  switch (view.view) {
    case 'digest':
      return JSON.stringify(view.digest);
    case 'full':
      return JSON.stringify(view.state);
    case 'section':
      return JSON.stringify({ [view.key]: view.items });
  }
}

async function notifyPage(
  notify: ProjectStateNotification | undefined,
  scope: ProjectStateScope & { workspaceRoot: string },
  outcome: ProjectStateChangedNotification['outcome'],
  logger: Pick<Logger, 'warn'>,
): Promise<void> {
  if (!notify) return;
  try {
    const payload = ProjectStateChangedNotificationSchema.parse({
      rootKey: normalizeProjectRoot(scope.workspaceRoot),
      ...(scope.tabId === undefined ? {} : { tabId: scope.tabId }),
      outcome,
    });
    await notify(PROJECT_STATE_CHANGED_MESSAGE, payload);
  } catch {
    // degradation-audit: optional-capability - the file is already written (or
    // refused); the page pulls it on open, focus and turn end.
    logger.warn('Project state notification failed');
  }
}

export async function handleProjectStateUpdate(
  args: unknown,
  scope: ProjectStateScope,
  fileSystem: IFileSystemProvider | undefined,
  notify: ProjectStateNotification | undefined,
  logger: Pick<Logger, 'warn' | 'error'>,
  io: ProjectStateIoOptions = {},
): Promise<ProjectStateToolReply> {
  const workspaceRoot = scope.workspaceRoot?.trim();
  if (!workspaceRoot || !scope.sessionId?.trim()) {
    return {
      isError: true,
      text: 'Project state updates require a trusted workspace and session.',
    };
  }
  const parsed = parseProjectStateUpdate(args);
  if (!parsed.ok) {
    return {
      isError: true,
      text: `Invalid project state update:\n${formatProjectStateIssues(parsed.issues)}`,
    };
  }
  if (!fileSystem) {
    return {
      isError: true,
      text: 'Project state is available only in the Ptah desktop app; nothing was saved.',
    };
  }

  const update = parsed.update;
  const result = await updateProjectState(
    fileSystem,
    workspaceRoot,
    update,
    io,
  );
  const target = { ...scope, workspaceRoot };

  switch (result.kind) {
    case 'read':
      return { isError: false, text: readViewText(result.view) };
    case 'written':
      await notifyPage(
        notify,
        target,
        { kind: 'ok', state: result.state },
        logger,
      );
      return {
        isError: false,
        text: JSON.stringify(buildProjectStateWriteReply(result.state)),
      };
    case 'rejected': {
      if (requestsWrite(update)) {
        await notifyPage(
          notify,
          target,
          {
            kind: 'rejected',
            issues: result.issues.map(fitNotificationIssue),
            at: (io.now ?? (() => new Date().toISOString()))(),
          },
          logger,
        );
      }
      const digest =
        result.current === undefined
          ? ''
          : `\nCurrent state digest: ${JSON.stringify(buildProjectStateDigest(result.current))}`;
      return {
        isError: true,
        text: `Project state not changed:\n${formatProjectStateIssues(result.issues)}${digest}`,
      };
    }
    case 'io-error':
      logger.error('Project state update failed on the host');
      return {
        isError: true,
        text: 'Project state could not be saved on the host; nothing was confirmed saved.',
      };
  }
}
