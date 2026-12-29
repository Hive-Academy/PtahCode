import {
  MAX_GROUPS,
  OTHER_GROUP_ID,
  type GroupAssignment,
  type GroupKey,
  type GroupNode,
  type NodeGroup,
} from './group.types';

export type FieldGroupKey = Exclude<GroupKey, 'topic'>;

interface Bucket {
  readonly id: string;
  readonly label: string;
  readonly nodeIds: string[];
}

const MISSING_LABEL: Readonly<Record<FieldGroupKey, string>> = {
  subject: 'No subject',
  kind: 'No kind',
  session: 'No session',
  time: 'No date',
  workspace: 'No workspace',
};

/** Last segment of a path, for Windows and POSIX separators. */
export function folderName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

/** `YYYY-MM` in UTC, so the buckets do not depend on the time zone of the machine. */
export function monthKey(epochMs: number): string | null {
  if (!Number.isFinite(epochMs)) return null;
  const date = new Date(epochMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function bucketOf(
  node: GroupNode,
  key: FieldGroupKey,
): { id: string; label: string } {
  let value: string | null = null;
  switch (key) {
    case 'subject':
      value = node.subject?.trim() || null;
      break;
    case 'kind':
      value = node.kind || null;
      break;
    case 'session':
      value = node.sessionId || null;
      break;
    case 'time':
      value = monthKey(node.createdAt);
      break;
    case 'workspace':
      value = node.workspaceRoot || null;
      break;
  }
  if (value === null) return { id: `none:${key}`, label: MISSING_LABEL[key] };
  switch (key) {
    case 'subject':
      return { id: `subject:${value.toLowerCase()}`, label: value };
    case 'session':
      return { id: `session:${value}`, label: `Session ${value.slice(0, 8)}` };
    case 'workspace':
      return { id: `workspace:${value}`, label: folderName(value) || value };
    default:
      return { id: `${key}:${value}`, label: value };
  }
}

/**
 * Order: larger group first, then label, then smallest member id. The same input always gives
 * the same order.
 */
export function compareGroups(a: NodeGroup, b: NodeGroup): number {
  if (b.count !== a.count) return b.count - a.count;
  if (a.label !== b.label) return a.label < b.label ? -1 : 1;
  const aFirst = a.nodeIds[0] ?? '';
  const bFirst = b.nodeIds[0] ?? '';
  return aFirst < bFirst ? -1 : aFirst > bFirst ? 1 : 0;
}

/**
 * Keeps the `MAX_GROUPS - 1` largest groups and merges the rest into one "Other" group, so that
 * every group has a theme color. With `MAX_GROUPS` groups or fewer nothing is merged.
 */
export function capGroups(
  groups: readonly NodeGroup[],
  otherLabel = 'Other',
): { groups: NodeGroup[]; byNode: Map<string, string> } {
  const sorted = [...groups].sort(compareGroups);
  const kept: NodeGroup[] = [];
  const overflow: NodeGroup[] = [];
  if (sorted.length <= MAX_GROUPS) {
    kept.push(...sorted);
  } else {
    kept.push(...sorted.slice(0, MAX_GROUPS - 1));
    overflow.push(...sorted.slice(MAX_GROUPS - 1));
  }
  // A group that was already marked "other" (for example the unlinked topic remainder) always
  // goes last and is merged with the overflow.
  const explicitOther = kept.filter((group) => group.other);
  const named = kept.filter((group) => !group.other);
  const mergedIds = [...explicitOther, ...overflow]
    .flatMap((group) => group.nodeIds)
    .sort();
  const result: NodeGroup[] = [...named];
  if (mergedIds.length > 0) {
    result.push({
      id: OTHER_GROUP_ID,
      label: otherLabel,
      count: mergedIds.length,
      nodeIds: mergedIds,
      other: true,
    });
  }
  const byNode = new Map<string, string>();
  for (const group of result)
    for (const id of group.nodeIds) byNode.set(id, group.id);
  return { groups: result, byNode };
}

/** Groups loaded memories by one stored field. Pure and deterministic. */
export function groupNodesByField(
  nodes: readonly GroupNode[],
  key: FieldGroupKey,
): GroupAssignment {
  const ordered = [...nodes].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const buckets = new Map<string, Bucket>();
  for (const node of ordered) {
    const { id, label } = bucketOf(node, key);
    const bucket = buckets.get(id);
    if (bucket) bucket.nodeIds.push(node.id);
    else buckets.set(id, { id, label, nodeIds: [node.id] });
  }
  const groups: NodeGroup[] = [...buckets.values()].map((bucket) => ({
    id: bucket.id,
    label: bucket.label,
    count: bucket.nodeIds.length,
    nodeIds: bucket.nodeIds,
    other: false,
  }));
  const capped = capGroups(groups);
  return {
    key,
    groups: capped.groups,
    byNode: capped.byNode,
    loaded: ordered.length,
  };
}
