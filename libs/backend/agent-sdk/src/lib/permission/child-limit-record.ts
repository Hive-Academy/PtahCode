/**
 * The persisted limit of a child session.
 *
 * The spawner writes one record per new child when the real session id is
 * known. After an app restart, a resumed child reads it and takes the same
 * limit again. The record lives in the session metadata store, which is
 * outside the writable root of the child. The store keeps the first record
 * it holds: a later save cannot replace it. Only the level of the user is
 * added, and `level` gets narrower when the child is lowered with its parent.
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

/** A level of a session in a tab. `yolo` is the level without a limit. */
export type ChildSessionLevel = 'ask' | 'auto-edit' | 'yolo' | 'plan';

const SESSION_LEVELS: readonly string[] = ['ask', 'auto-edit', 'yolo', 'plan'];

export interface SessionChildLimit {
  readonly version: typeof CHILD_LIMIT_RECORD_VERSION;
  /** The level of the start, or a narrower one that the parent gave later. */
  readonly level: ChildLimitLevel;
  /** Directory where the child can write without a prompt (its worktree). */
  readonly writableRoot: string;
  /** Routing id of the parent tab, when known. */
  readonly parentRoutingId?: string;
  readonly childLabel: string;
  readonly bashAllowlist: readonly string[];
  readonly denyWindowMs: number;
  /**
   * The level that the user set in the tab of the child. It wins over the
   * level of the parent on every later start of the session: stop and resume,
   * restart, succession and slash relaunch. Only the user sets it.
   */
  readonly userLevel?: ChildSessionLevel;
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
      typeof record['parentRoutingId'] !== 'string') ||
    (record['userLevel'] !== undefined &&
      (typeof record['userLevel'] !== 'string' ||
        !SESSION_LEVELS.includes(record['userLevel'])))
  ) {
    return { status: 'damaged' };
  }
  return { status: 'valid', limit: record as unknown as SessionChildLimit };
}

/**
 * The policy a resumed child registers under its tab id, for the level it
 * resumes at (the level of the record when none is given). `undefined` at
 * `yolo`: a yolo child has no limit table. A damaged record gives the most
 * restricted policy: no allowlisted command, no write root outside the
 * fallback directory, no waiting prompt.
 */
export function policyFromChildLimit(
  read: ChildLimitRead,
  fallbackRoot: string,
  level?: ChildSessionLevel,
): UnattendedSessionPolicy | undefined {
  if (read.status === 'absent') return undefined;
  if ((level ?? levelOfChildLimit(read)) === 'yolo') return undefined;
  if (read.status === 'valid') {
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

/**
 * The level that a resumed child runs at: the level the user set in its tab,
 * else the current level of its parent, else the stored level. A damaged
 * record is limited at `ask` and never follows the parent. `undefined` for a
 * session with no record (an older session): its own mode stays.
 */
export function levelOfChildLimit(
  read: ChildLimitRead,
  parentLevel?: ChildSessionLevel,
): ChildSessionLevel | undefined {
  if (read.status === 'absent') return undefined;
  if (read.status === 'damaged') return 'ask';
  if (read.limit.userLevel) return read.limit.userLevel;
  if (parentLevel) return parentLevel;
  return read.limit.level === 'unlimited' ? 'yolo' : read.limit.level;
}

const LEVEL_RANK: Record<ChildSessionLevel, number> = {
  plan: 0,
  ask: 1,
  'auto-edit': 2,
  yolo: 3,
};

/** The stricter of two levels. A missing level is ignored. */
export function narrowerChildLevel(
  a: ChildSessionLevel,
  b: ChildSessionLevel,
): ChildSessionLevel;
export function narrowerChildLevel(
  a: ChildSessionLevel | undefined,
  b: ChildSessionLevel | undefined,
): ChildSessionLevel | undefined;
export function narrowerChildLevel(
  a: ChildSessionLevel | undefined,
  b: ChildSessionLevel | undefined,
): ChildSessionLevel | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return LEVEL_RANK[a] <= LEVEL_RANK[b] ? a : b;
}
