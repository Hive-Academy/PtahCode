/**
 * The persisted limit of a child session.
 *
 * The spawner writes one record per new child when the real session id is
 * known. After an app restart, a resumed child reads it and takes the same
 * limit again. The record lives in the session metadata store, which is
 * outside the writable root of the child. The store keeps the first record
 * it holds: a later save cannot replace it.
 *
 * Three states on read:
 * - `absent`: the session is older than this record. Nothing is limited.
 * - `valid`: the record is complete. `level: 'unlimited'` means no limit.
 * - `damaged`: the record exists but is incomplete. The session is limited
 *   at `ask` with the most restricted policy.
 */
import type { UnattendedSessionPolicy } from './unattended-session-policy.registry';

export const CHILD_LIMIT_RECORD_VERSION = 1;

export type ChildLimitLevel = 'unlimited' | 'ask' | 'auto-edit' | 'plan';

export interface SessionChildLimit {
  readonly version: typeof CHILD_LIMIT_RECORD_VERSION;
  readonly level: ChildLimitLevel;
  /** Directory where the child can write without a prompt (its worktree). */
  readonly writableRoot: string;
  /** Routing id of the parent tab, when known. */
  readonly parentRoutingId?: string;
  readonly childLabel: string;
  readonly bashAllowlist: readonly string[];
  readonly denyWindowMs: number;
}

export type ChildLimitRead =
  | { readonly status: 'absent' }
  | { readonly status: 'valid'; readonly limit: SessionChildLimit }
  | { readonly status: 'damaged' };

const LEVELS: readonly string[] = ['unlimited', 'ask', 'auto-edit', 'plan'];

/** Words the deny text carries so the user knows how to lift the limit. */
export const CHILD_LIMIT_OWNER_LABEL =
  'a parent session. This child session is limited. To lift the limit, change the permission mode in this tab';

export function readChildLimit(raw: unknown): ChildLimitRead {
  if (raw === undefined) return { status: 'absent' };
  if (typeof raw !== 'object' || raw === null) return { status: 'damaged' };
  const record = raw as Record<string, unknown>;
  if (
    record['version'] !== CHILD_LIMIT_RECORD_VERSION ||
    typeof record['level'] !== 'string' ||
    !LEVELS.includes(record['level']) ||
    typeof record['writableRoot'] !== 'string' ||
    record['writableRoot'].length === 0 ||
    typeof record['childLabel'] !== 'string' ||
    !Array.isArray(record['bashAllowlist']) ||
    !record['bashAllowlist'].every((entry) => typeof entry === 'string') ||
    typeof record['denyWindowMs'] !== 'number' ||
    !Number.isFinite(record['denyWindowMs']) ||
    record['denyWindowMs'] < 0 ||
    (record['parentRoutingId'] !== undefined &&
      typeof record['parentRoutingId'] !== 'string')
  ) {
    return { status: 'damaged' };
  }
  return { status: 'valid', limit: record as unknown as SessionChildLimit };
}

/**
 * The policy a resumed limited child registers under its tab id. A damaged
 * record gives the most restricted policy: no allowlisted command, no write
 * root outside the fallback directory, no waiting prompt.
 */
export function policyFromChildLimit(
  read: ChildLimitRead,
  fallbackRoot: string,
): UnattendedSessionPolicy | undefined {
  if (read.status === 'absent') return undefined;
  if (read.status === 'valid') {
    if (read.limit.level === 'unlimited') return undefined;
    return {
      bashAllowlist: read.limit.bashAllowlist,
      writableRoot: read.limit.writableRoot,
      denyWindowMs: read.limit.denyWindowMs,
      ownerLabel: CHILD_LIMIT_OWNER_LABEL,
      ...(read.limit.parentRoutingId
        ? { parentRoutingId: read.limit.parentRoutingId }
        : {}),
      childLabel: read.limit.childLabel,
      limitedByChild: true,
    };
  }
  return {
    bashAllowlist: [],
    writableRoot: fallbackRoot,
    denyWindowMs: 0,
    ownerLabel: CHILD_LIMIT_OWNER_LABEL,
    childLabel: 'child session',
    limitedByChild: true,
  };
}

/** The level a resumed limited child starts at when the caller gives none. */
export function levelOfChildLimit(
  read: ChildLimitRead,
): 'ask' | 'auto-edit' | 'plan' | undefined {
  if (read.status === 'damaged') return 'ask';
  if (read.status === 'valid' && read.limit.level !== 'unlimited') {
    return read.limit.level;
  }
  return undefined;
}
