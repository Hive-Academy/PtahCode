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
import { readChildLimit, levelOfChildLimit, policyFromChildLimit } from './child-limit-record';
import type { UnattendedSessionPolicyRegistry } from './unattended-session-policy.registry';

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

export interface RestoreChildLimitInput {
  readonly store: ChildLimitMetadataReader;
  /** `undefined` when the host has no registry; a limited child then fails closed. */
  readonly registry: UnattendedSessionPolicyRegistry | undefined;
  readonly sessionId: string;
  /** The id the policy is read under: the tab id of the session. */
  readonly routingId: string;
}

/**
 * @returns A release function when a limit was registered, `undefined` when
 *   the session has no limit (an older session, an unlimited child, or a
 *   policy that the spawner registered and still owns).
 * @throws When the record cannot be read or a limited child cannot be registered.
 */
export async function restoreChildLimit(
  input: RestoreChildLimitInput,
): Promise<(() => void) | undefined> {
  const stored = await input.store.get(input.sessionId);
  const read = readChildLimit(stored?.childLimit);
  if (levelOfChildLimit(read) === undefined) return undefined;
  if (!input.registry) {
    throw new Error('the policy registry of this host is missing');
  }
  // A policy that the spawner registered in this run stays the spawner's.
  if (input.registry.get(input.routingId)?.limitedByChild === true) {
    return undefined;
  }
  // A damaged record gets the most restricted policy; its write root is the
  // child directory or none, never the parent workspace.
  const policy = policyFromChildLimit(read, stored?.workingDirectory ?? '');
  if (!policy) return undefined;
  return input.registry.register(input.routingId, policy);
}
