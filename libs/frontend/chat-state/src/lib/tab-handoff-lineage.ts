import {
  TAB_HANDOFF_LINEAGE_MAX,
  type TabHandoffLink,
  type TabState,
} from '@ptah-extension/chat-types';

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Record the resolved source followed by its predecessors, newest first. */
export function buildHandoffLineage(
  sourceTabId: string,
  source: Pick<TabState, 'handoffFrom'> | null,
  payloadFromTabId: string,
  payloadFromSessionId: string | null,
): readonly TabHandoffLink[] {
  return [
    {
      tabId: sourceTabId,
      aliasId:
        payloadFromTabId && payloadFromTabId !== sourceTabId
          ? payloadFromTabId
          : null,
      sessionId: nonEmpty(payloadFromSessionId) ? payloadFromSessionId : null,
    },
    ...(source?.handoffFrom ?? []),
  ].slice(0, TAB_HANDOFF_LINEAGE_MAX);
}

/** Preserve existing lineage while the same successor owns the tab. */
export function lineageOnSessionWrite(
  tab: Pick<TabState, 'claudeSessionId' | 'handoffFrom'> | undefined,
  nextSessionId: string | null,
): readonly TabHandoffLink[] | undefined {
  if (
    !tab ||
    (nonEmpty(tab.claudeSessionId) && tab.claudeSessionId !== nextSessionId)
  ) {
    return undefined;
  }
  return tab.handoffFrom;
}

function isHandoffLink(value: unknown): value is TabHandoffLink {
  if (typeof value !== 'object' || value === null) return false;
  const { tabId, aliasId, sessionId } = value as Record<string, unknown>;
  return (
    nonEmpty(tabId) &&
    (aliasId === null || nonEmpty(aliasId)) &&
    (sessionId === null || nonEmpty(sessionId))
  );
}

/** Validate every stored link and keep at most the newest eight. */
export function restoredHandoffLineage(
  raw: unknown,
): readonly TabHandoffLink[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const lineage: TabHandoffLink[] = [];
  for (const link of raw) {
    if (!isHandoffLink(link)) return undefined;
    if (lineage.length < TAB_HANDOFF_LINEAGE_MAX) lineage.push(link);
  }
  return lineage;
}
