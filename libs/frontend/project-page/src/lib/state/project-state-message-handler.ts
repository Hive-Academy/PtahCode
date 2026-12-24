import { Injectable, inject } from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import type { MessageHandler } from '@ptah-extension/core';
import {
  normalizeProjectRoot,
  PROJECT_STATE_CHANGED_MESSAGE,
  type ProjectStateChangedNotification,
} from '@ptah-extension/shared';
import { ProjectStateStore } from './project-state.store';

/**
 * Receives `project-state:changed` and hands it to the store.
 *
 * The payload is checked with the zod schema, imported lazily so the schema
 * stays out of the initial bundle. A push is kept only when a registered
 * page tab matches: the push names that tab, or its root key is the root of
 * that tab's workspace (a tab without a workspace never matches by root).
 */
@Injectable({ providedIn: 'root' })
export class ProjectStateMessageHandler implements MessageHandler {
  private readonly store = inject(ProjectStateStore);
  private readonly tabs = inject(TabManagerService);

  public readonly handledMessageTypes = [
    PROJECT_STATE_CHANGED_MESSAGE,
  ] as const;

  public async handleMessage(message: {
    type: string;
    payload?: unknown;
  }): Promise<void> {
    if (message.type !== PROJECT_STATE_CHANGED_MESSAGE) return;
    const notification = await this.parse(message.payload);
    if (!notification) return;
    for (const rootKey of this.targetRoots(notification)) {
      this.store.applyPush(rootKey, notification.outcome);
    }
  }

  private async parse(
    payload: unknown,
  ): Promise<ProjectStateChangedNotification | null> {
    try {
      const { ProjectStateChangedNotificationSchema } =
        await import('@ptah-extension/shared/schemas');
      const parsed = ProjectStateChangedNotificationSchema.safeParse(payload);
      if (parsed.success) return parsed.data;
    } catch {
      // degradation-audit: reported - a schema that fails to load drops the push; the page pulls on focus.
    }
    console.warn(
      `[ProjectStateMessageHandler] invalid ${PROJECT_STATE_CHANGED_MESSAGE} payload`,
    );
    return null;
  }

  /** Root keys of the store entries this push is for. */
  private targetRoots(
    notification: ProjectStateChangedNotification,
  ): Set<string> {
    const roots = new Set<string>();
    for (const pageTabId of this.store.pageTabIds()) {
      const workspacePath =
        this.tabs.findTabByIdAcrossWorkspaces(pageTabId)?.workspacePath ?? null;
      const tabRoot =
        workspacePath === null ? null : normalizeProjectRoot(workspacePath);
      if (notification.tabId === pageTabId) {
        roots.add(tabRoot ?? notification.rootKey);
      } else if (tabRoot !== null && tabRoot === notification.rootKey) {
        roots.add(tabRoot);
      }
    }
    return roots;
  }
}
