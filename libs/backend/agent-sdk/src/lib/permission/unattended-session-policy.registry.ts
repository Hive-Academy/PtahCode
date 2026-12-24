/**
 * Unattended session policies, keyed by the routing id (tab id) of a session
 * nobody is watching (TASK_2026_584).
 *
 * The session spawner registers a policy before it starts a child session and
 * calls the returned disposer when the child ends. `SdkPermissionHandler`
 * reads the registry live on every tool call: a registered id gets the
 * unattended decision table; an unregistered id takes the normal path.
 */
import { injectable } from 'tsyringe';
import { SdkError } from '../errors';

/** Ceiling for the reviewer window of an unattended prompt: ten minutes. */
export const UNATTENDED_DENY_WINDOW_MAX_MS = 600_000;

export interface UnattendedSessionPolicy {
  /** Command prefixes Bash may run without a prompt (token-boundary match). */
  readonly bashAllowlist: readonly string[];
  /** Write/Edit/NotebookEdit targets inside this directory run without a prompt. */
  readonly writableRoot: string;
  /**
   * How long a prompt for an out-of-policy call waits for a human before it is
   * denied. Clamped to 0..600000 at registration; `0` denies without prompting.
   */
  readonly denyWindowMs: number;
  /** Who started the session, named in deny messages (e.g. the parent tab). */
  readonly ownerLabel: string;
  /**
   * Routing id (tab id) of the parent session, when known. `AskUserQuestion`
   * and `ExitPlanMode` (plan approval) are routed to this tab instead of
   * being denied outright, as long as the parent is live; absent or dead,
   * they fall back to the existing bounded unattended prompt.
   */
  readonly parentRoutingId?: string;
  /**
   * Display label for the child session (its label and branch), shown on a
   * question or plan-approval card routed to the parent's tab.
   */
  readonly childLabel: string;
  /**
   * Set for a lane that a child session below yolo started. The lane follows
   * the same free and prompted tool table as that child. Absent for a
   * top-level lane, which keeps its own table.
   */
  readonly limitedByChild?: boolean;
}

interface RegistryEntry {
  readonly policy: UnattendedSessionPolicy;
}

function clampDenyWindow(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(Math.floor(value), UNATTENDED_DENY_WINDOW_MAX_MS);
}

/** Reads the live permission level of a parent session by its routing id. */
export type ParentLevelResolver = (
  parentRoutingId: string,
) => 'ask' | 'auto-edit' | 'yolo' | 'plan' | undefined;

@injectable()
export class UnattendedSessionPolicyRegistry {
  private readonly entries = new Map<string, RegistryEntry>();
  private parentLevelResolver: ParentLevelResolver | undefined;

  /**
   * The host installs one resolver. A resumed child reads the current level
   * of its parent through it, so every runtime applies the same rule.
   */
  setParentLevelResolver(resolver: ParentLevelResolver | undefined): void {
    this.parentLevelResolver = resolver;
  }

  /** The live level of the parent, or `undefined` when it is not available. */
  parentLevelOf(
    parentRoutingId: string | undefined,
  ): 'ask' | 'auto-edit' | 'yolo' | 'plan' | undefined {
    if (!parentRoutingId || !this.parentLevelResolver) return undefined;
    try {
      return this.parentLevelResolver(parentRoutingId);
    } catch {
      // degradation-audit: reported - an unreadable parent level falls back to the stored level.
      return undefined;
    }
  }

  /**
   * Register (or replace) the policy for a routing id. The returned disposer
   * removes THIS registration only: once the id has been registered again,
   * a stale disposer is a no-op. Calling the disposer twice is harmless.
   */
  register(routingId: string, policy: UnattendedSessionPolicy): () => void {
    if (typeof routingId !== 'string' || routingId.trim().length === 0) {
      throw new SdkError(
        'Cannot register an unattended session policy without a routing id.',
      );
    }

    const entry: RegistryEntry = {
      policy: Object.freeze({
        bashAllowlist: Object.freeze([...policy.bashAllowlist]),
        writableRoot: policy.writableRoot,
        denyWindowMs: clampDenyWindow(policy.denyWindowMs),
        ownerLabel: policy.ownerLabel,
        ...(policy.parentRoutingId
          ? { parentRoutingId: policy.parentRoutingId }
          : {}),
        childLabel: policy.childLabel,
        ...(policy.limitedByChild ? { limitedByChild: true } : {}),
      }),
    };
    this.entries.set(routingId, entry);

    return () => {
      if (this.entries.get(routingId) === entry) {
        this.entries.delete(routingId);
      }
    };
  }

  get(routingId: string | undefined): UnattendedSessionPolicy | undefined {
    if (routingId === undefined) {
      return undefined;
    }
    return this.entries.get(routingId)?.policy;
  }
}
