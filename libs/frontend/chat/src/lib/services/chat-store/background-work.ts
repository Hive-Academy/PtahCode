import type { TabState } from '@ptah-extension/chat-types';
import type { BackgroundTaskSnapshotEntry } from '@ptah-extension/shared';

/** Refusal of a switch that would stop them: it ends the old session. */
export const BACKGROUND_WORK_TEXT =
  'Background agents or tasks still run in this chat, and a new chat would stop them. Wait until they finish or stop them, then try again.';

/**
 * Whether the tab's session still runs background work. The status alone is
 * not enough: a refused send sets the tab to `loaded` while the work goes on.
 */
export function hasBackgroundWork(
  tab: Pick<TabState, 'status' | 'pendingBackgroundTasks'>,
  tasks: readonly BackgroundTaskSnapshotEntry[],
): boolean {
  return (
    tab.status === 'awaiting-background' ||
    !!tab.pendingBackgroundTasks?.length ||
    tasks.some((task) => task.status === 'running')
  );
}
