import type { ProvidersConnection } from '@ptah-extension/core';
import { isPairedConnection } from './connection-pairs';

/**
 * The connection cards and pickers share the deduplicated Settings connection list.
 * `includePairs` keeps both cards of a pair on the grid, even without setup.
 */
export function settingsProviderConnections(
  entries: readonly ProvidersConnection[],
  showSetupCard?: (entry: ProvidersConnection) => boolean,
  { includePairs = false }: { includePairs?: boolean } = {},
): ProvidersConnection[] {
  const unique = new Map(entries.map((entry) => [entry.id, entry]));
  return [...unique.values()].filter((entry) => {
    if (showSetupCard)
      return (
        entry.configured ||
        (includePairs && isPairedConnection(entry.id)) ||
        showSetupCard(entry)
      );
    return (
      entry.configured &&
      !entry.tokenStale &&
      !entry.keyUnreadable &&
      (entry.authMode !== 'apiKey' || entry.hasKey)
    );
  });
}
