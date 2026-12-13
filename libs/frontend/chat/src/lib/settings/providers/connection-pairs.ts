import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
} from '@ptah-extension/shared';

/**
 * Connections that the Settings grid keeps together, API key first.
 * The array order is the default pair order (design §4.1).
 */
export const CONNECTION_PAIRS: readonly (readonly [string, string])[] = [
  [ANTHROPIC_DIRECT_PROVIDER_ID, CLAUDE_CLI_PROVIDER_ID],
  ['gemini-api', 'antigravity-cli'],
  ['codex-api', 'openai-codex'],
];

export function isPairedConnection(id: string): boolean {
  return CONNECTION_PAIRS.some((pair) => pair.includes(id));
}

/**
 * Orders connections pair by pair, then the others in their input order.
 * The active connection leads, directly followed by its partner. Pass `null`
 * when no connection is usable as active. An absent partner is not invented.
 */
export function orderConnectionsByPair<T extends { readonly id: string }>(
  list: readonly T[],
  activeId: string | null,
): T[] {
  const byId = new Map(list.map((entry) => [entry.id, entry]));
  const groups: T[][] = [
    ...CONNECTION_PAIRS.map((pair) => pair.flatMap((id) => byId.get(id) ?? [])),
    ...list
      .filter((entry) => !isPairedConnection(entry.id))
      .map((entry) => [entry]),
  ];
  const leadsActive = (group: T[]) =>
    Number(group.some((entry) => entry.id === activeId));
  return groups
    .sort((left, right) => leadsActive(right) - leadsActive(left))
    .flatMap((group) =>
      group.sort(
        (left, right) =>
          Number(right.id === activeId) - Number(left.id === activeId),
      ),
    );
}
