/**
 * Restores the stored limit of a child session that a runtime resumes after
 * an app restart.
 *
 * The spawner registers the policy of a child in memory only. After a restart
 * the registry is empty, so a resumed child would pass as a top-level session
 * and its lanes would get the top-level tool table. This function reads the
 * stored record again and registers the same policy under the routing id.
 * It fails closed: a record that cannot be read, or a limit that cannot be
 * registered, throws, so the caller refuses the resume.
 */
import {
  readChildLimit,
  levelOfChildLimit,
  narrowerChildLevel,
  policyFromChildLimit,
  type ChildSessionLevel,
} from './child-limit-record';
import type {
  UnattendedSessionPolicy,
  UnattendedSessionPolicyRegistry,
} from './unattended-session-policy.registry';

/** What this function needs from the session metadata store. */
export interface ChildLimitMetadataReader {
  get(sessionId: string): Promise<
    | {
        readonly childLimit?: unknown;
        readonly workingDirectory?: string;
      }
    | null
    | undefined
  >;
}

export interface ResolveChildResumeInput {
  readonly stored:
    | { readonly childLimit?: unknown; readonly workingDirectory?: string }
    | null
    | undefined;
  /** `undefined` when the host has no registry. */
  readonly registry: UnattendedSessionPolicyRegistry | undefined;
  /** The id the policy is read under: the tab id of the session. */
  readonly routingId: string;
  /**
   * A level that the resume caller gives. It may narrow the resolved level and
   * never widens it. The level that the user chose in the tab is stored as
   * `userLevel` and does not come this way.
   */
  readonly callerLevel?: ChildSessionLevel;
}

export interface ResolvedChildResume {
  readonly level: ChildSessionLevel;
  /**
   * The policy to register for the level. `undefined` at yolo, and when the
   * spawner registered a policy in this run and still owns it.
   */
  readonly policy: UnattendedSessionPolicy | undefined;
  readonly damaged: boolean;
}

/**
 * The one place that decides the level of a resumed child, for every runtime.
 * First match wins: the level that the user set in the child tab, the current
 * level of the parent, the stored start level, `ask` (also for a damaged
 * record). A caller level can only narrow the result. A session with no child
 * record and no spawner policy is not a child: `undefined`.
 */
export function resolveChildResume(
  input: ResolveChildResumeInput,
): ResolvedChildResume | undefined {
  const read = readChildLimit(input.stored?.childLimit);
  const live = input.registry?.get(input.routingId);
  const spawnerOwned = live?.limitedByChild === true;
  let resolved: ChildSessionLevel | undefined;
  if (read.status === 'absent') {
    // A spawner policy with no stored record (a failed write): the rules
    // still apply. The saved level of the user is never used.
    if (!spawnerOwned) return undefined;
    resolved = input.registry?.parentLevelOf(live?.parentRoutingId) ?? 'ask';
  } else {
    const parentLevel =
      read.status === 'valid'
        ? input.registry?.parentLevelOf(read.limit.parentRoutingId)
        : undefined;
    resolved = levelOfChildLimit(read, parentLevel);
  }
  const level = narrowerChildLevel(resolved, input.callerLevel) ?? 'ask';
  const policy = spawnerOwned
    ? undefined
    : policyFromChildLimit(read, input.stored?.workingDirectory ?? '', level);
  return { level, policy, damaged: read.status === 'damaged' };
}

export interface RestoreChildLimitInput {
  readonly store: ChildLimitMetadataReader;
  /** `undefined` when the host has no registry; a limited child then fails closed. */
  readonly registry: UnattendedSessionPolicyRegistry | undefined;
  readonly sessionId: string;
  /** The id the policy is read under: the tab id of the session. */
  readonly routingId: string;
  /** A level the resume caller gives; it can narrow the level, never widen it. */
  readonly callerLevel?: ChildSessionLevel;
}

/** The result for a child session that has a stored record. */
export interface RestoredChildLimit {
  /** Set when this call registered the policy; `undefined` when the spawner owns it. */
  readonly release: (() => void) | undefined;
  /**
   * The stored level. The resumed session runs at this level when the caller
   * gives none, so a saved top-level level (for example `yolo`) cannot widen it.
   */
  readonly level: ChildSessionLevel;
}

/**
 * @returns The level that the child resumes at, with the release of the
 *   registered policy when this call registered one. `undefined` for a session
 *   with no record (an older session).
 * @throws When the record cannot be read or a limited child cannot be registered.
 */
export async function restoreChildLimit(
  input: RestoreChildLimitInput,
): Promise<RestoredChildLimit | undefined> {
  const stored = await input.store.get(input.sessionId);
  const resolved = resolveChildResume({
    stored,
    registry: input.registry,
    routingId: input.routingId,
    callerLevel: input.callerLevel,
  });
  if (!resolved) return undefined;
  if (!resolved.policy) return { release: undefined, level: resolved.level };
  if (!input.registry) {
    throw new Error('the policy registry of this host is missing');
  }
  return {
    release: input.registry.register(input.routingId, resolved.policy),
    level: resolved.level,
  };
}
