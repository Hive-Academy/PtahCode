import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  connectionDisplayName,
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
 * The group with the active connection leads. Inside a group the order is API,
 * then Subscription (design Q-06). Pass `null` when no connection is usable as
 * active. An absent partner is not invented.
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
    .flat();
}

const PAIR_MARKS_BY_API_ID = new Map<string, string>([
  [ANTHROPIC_DIRECT_PROVIDER_ID, ANTHROPIC_DIRECT_PROVIDER_ID],
  ['gemini-api', 'antigravity-cli'],
  ['codex-api', 'openai-codex'],
]);

export function pairMarkProviderId(id: string): string | null {
  const pair = CONNECTION_PAIRS.find((candidate) => candidate.includes(id));
  return pair ? PAIR_MARKS_BY_API_ID.get(pair[0]) ?? null : null;
}

export interface PairedConnectionLabels {
  readonly vendor: string;
  readonly modality: string;
}

export function pairedConnectionLabels(id: string): PairedConnectionLabels | null {
  const displayName = connectionDisplayName(id);
  const [, vendor, modality] = displayName?.match(/^(.+) \(([^()]+)\)$/) ?? [];
  if (!vendor || !modality) return null;

  return {
    vendor,
    modality: modality.charAt(0).toUpperCase() + modality.slice(1),
  };
}

interface ConnectionGroupMember<T> {
  connection: T;
  label: string;
}

export type ConnectionGridItem<T> =
  | {
      kind: 'group';
      key: string;
      vendorLabel: string;
      markProviderId: string;
      members: readonly ConnectionGroupMember<T>[];
    }
  | { kind: 'single'; key: string; connection: T };

/** Groups connections after filtering, at the position of their first visible member. */
export function groupConnectionsByPair<T extends { readonly id: string }>(
  ordered: readonly T[],
): ConnectionGridItem<T>[] {
  const items: ConnectionGridItem<T>[] = [];
  const membersByApiId = new Map<string, ConnectionGroupMember<T>[]>();

  for (const connection of ordered) {
    const apiId = CONNECTION_PAIRS.find((pair) => pair.includes(connection.id))?.[0];
    const markProviderId = apiId ? pairMarkProviderId(apiId) : null;
    const labels = pairedConnectionLabels(connection.id);
    if (!apiId || !markProviderId || !labels) {
      items.push({ kind: 'single', key: `single:${connection.id}`, connection });
      continue;
    }

    let members = membersByApiId.get(apiId);
    if (!members) {
      members = [];
      membersByApiId.set(apiId, members);
      items.push({
        kind: 'group',
        key: `group:${apiId}`,
        vendorLabel: labels.vendor,
        markProviderId,
        members,
      });
    }
    members.push({ connection, label: labels.modality });
  }

  for (const [apiId, members] of membersByApiId) {
    members.sort((left, right) =>
      Number(right.connection.id === apiId) - Number(left.connection.id === apiId),
    );
  }

  return items;
}
