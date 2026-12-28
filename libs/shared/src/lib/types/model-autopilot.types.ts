/**
 * Autopilot & Permission Type Definitions
 *
 * Models are fully dynamic from SDK via SdkModelInfo in rpc-config.types.ts.
 */

/**
 * Autopilot permission levels
 *
 * - `ask`: Manual approval for each action (default, safest)
 * - `auto-edit`: Auto-approve Edit and Write tools
 * - `yolo`: Skip ALL permission prompts (DANGEROUS)
 *
 * @example
 * const level: PermissionLevel = 'ask';
 * if (isPermissionLevel(userInput)) {
 *   // Safe to use userInput as PermissionLevel
 * }
 */
export type PermissionLevel = 'ask' | 'auto-edit' | 'yolo' | 'plan';

/**
 * Why the live level of a session changes. Only `user` stores the level as the
 * choice of the user for a child session.
 *
 * - `user`: the user set the level in the tab of this session (the default)
 * - `parent-follow`: a child takes the new level of its parent
 * - `rollback`: the earlier level returns after a failed settings save
 * - `live-only`: a user change that cannot be stored safely, because the target
 *   session was not named or its earlier stored level cannot be read
 */
export type PermissionChangeSource =
  | 'user'
  | 'parent-follow'
  | 'rollback'
  | 'live-only';

/**
 * Permission level display names for UI rendering
 *
 * Maps internal PermissionLevel values to user-friendly display strings.
 *
 * @example
 * const statusText = PERMISSION_LEVEL_NAMES['auto-edit']; // "Auto-edit"
 */
export const PERMISSION_LEVEL_NAMES: Record<PermissionLevel, string> = {
  ask: 'Manual',
  'auto-edit': 'Auto-edit',
  yolo: 'Full Auto (YOLO)',
  plan: 'Plan Mode',
} as const;

/**
 * Type guard: Check if value is a valid PermissionLevel
 *
 * @param value - Value to check
 * @returns True if value is 'ask', 'auto-edit', or 'yolo'
 *
 * @example
 * if (isPermissionLevel(userInput)) {
 *   // TypeScript now knows userInput is PermissionLevel
 *   const displayName = PERMISSION_LEVEL_NAMES[userInput];
 * }
 */
export function isPermissionLevel(value: unknown): value is PermissionLevel {
  return (
    typeof value === 'string' &&
    (value === 'ask' ||
      value === 'auto-edit' ||
      value === 'yolo' ||
      value === 'plan')
  );
}
