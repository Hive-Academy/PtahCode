/**
 * The ONE place that turns a permission level into the SDK permission mode.
 *
 * The bundled CLI approves an edit inside the working directory in mode
 * `acceptEdits` BEFORE it calls `canUseTool`. A limited session (a child
 * session or a lane of one, below yolo) must see every call in its own
 * permission policy, so it never runs in `acceptEdits`: level `auto-edit`
 * becomes `default`, and the policy allows the in-root edits itself.
 *
 * Every production site that sets `permissionMode` or calls
 * `setPermissionMode` takes its value from here
 * (see `sdk-permission-mode.guard.spec.ts`).
 */
import { PERMISSION_MODE_MAP } from '../helpers/session-lifecycle/permission-mode-map';
import type { UnattendedSessionPolicy } from './unattended-session-policy.registry';

export type SdkPermissionMode =
  | 'default'
  | 'acceptEdits'
  | 'plan'
  | 'bypassPermissions';

/** Lane table: yolo is a real bypass for a lane that has no UI callback. */
const LANE_MODE_MAP: Readonly<Record<string, SdkPermissionMode>> = {
  yolo: 'bypassPermissions',
  bypassPermissions: 'bypassPermissions',
  'auto-edit': 'acceptEdits',
  acceptEdits: 'acceptEdits',
  ask: 'default',
  default: 'default',
  plan: 'plan',
};

export interface SdkPermissionModeOptions {
  /** The session is a limited child or a lane of one. Default false. */
  readonly limited?: boolean;
  /**
   * `lane`: yolo maps to `bypassPermissions` (a lane with no UI).
   * `interactive` (default): yolo maps to `default` so `canUseTool` still runs.
   */
  readonly surface?: 'interactive' | 'lane';
}

/** True when a registered policy marks a child session or a lane of one. */
export function isLimitedChildPolicy(
  policy: UnattendedSessionPolicy | undefined,
): boolean {
  return (
    policy !== undefined &&
    (policy.parentRoutingId !== undefined || policy.limitedByChild === true)
  );
}

/**
 * Clamp an SDK mode for a limited session: `acceptEdits` becomes `default`.
 * Other modes are unchanged.
 */
export function limitSdkPermissionMode<T extends string | undefined>(
  mode: T,
  limited: boolean,
): T | 'default' {
  return limited && mode === 'acceptEdits' ? 'default' : mode;
}

/**
 * SDK permission mode for a permission level (frontend level or SDK mode
 * name). Unknown values fall back to `default` on the lane surface and pass
 * through unchanged on the interactive surface.
 */
export function resolveSdkPermissionMode(
  level: string | undefined,
  options: SdkPermissionModeOptions = {},
): SdkPermissionMode {
  const key = level ?? 'ask';
  const mode =
    options.surface === 'lane'
      ? (LANE_MODE_MAP[key] ?? 'default')
      : ((PERMISSION_MODE_MAP[key] || key) as SdkPermissionMode);
  return limitSdkPermissionMode(mode, options.limited === true);
}
