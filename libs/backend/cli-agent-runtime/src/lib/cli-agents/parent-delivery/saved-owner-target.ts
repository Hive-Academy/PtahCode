import type { HandoffAckRecord } from '../../session-children/session-handoff-ack.store';
import type { ParentSessionOwner } from './parent-envelope.schema';

const MAX_HOPS = 64;

/**
 * The session that may receive a child report whose child has no live record:
 * the saved owner, or the last successor its committed handoffs lead to.
 * `undefined` when that session is not proved; the report must then wait.
 *
 * An SDK session id names one conversation for ever. A tab id names one only
 * inside the process that accepted the report (`tabIsProof`): after a restart
 * another conversation can use the tab. So a successor is addressed by its SDK
 * id, and a handoff that only matches by tab id is no proof after a restart.
 */
export function savedOwnerTarget(
  records: readonly HandoffAckRecord[],
  owner: ParentSessionOwner,
  tabIsProof: boolean,
): string | undefined {
  const committed = records.filter((record) => record.state !== 'starting');
  const visited = new Set<string>();
  let { tab, sdk } = owner;
  let tabProved = tabIsProof;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const edges = committed.filter((record) =>
      sdk && record.predecessorSdkId
        ? record.predecessorSdkId === sdk
        : record.predecessorTabId === tab,
    );
    if (edges.length === 0) return sdk ?? (tabProved ? tab : undefined);
    const [edge] = edges;
    // Two successors of one session: the records do not tell which one is later.
    if (edges.some((other) => other.successorTabId !== edge.successorTabId))
      return undefined;
    const bySdk = !!sdk && edge.predecessorSdkId === sdk;
    if (!bySdk && !tabProved) return undefined;
    // Not bound yet: the handoff host writes the SDK id once the session has one.
    if (!edge.successorSdkId || visited.has(edge.successorSdkId))
      return undefined;
    visited.add(edge.successorSdkId);
    tab = edge.successorTabId;
    sdk = edge.successorSdkId;
    tabProved = false;
  }
  return undefined;
}
