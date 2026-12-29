/**
 * Shared bot run policy snapshot validation for agent-sdk boundaries.
 *
 * Uses {@link BotRunPolicySnapshotSchema} from `@ptah-extension/shared` so
 * `SdkQueryOptionsBuilder` and `bot-run-policy-gate` enforce the exact same
 * contract as persistence and RPC layers.
 */
import {
  BotRunPolicySnapshotSchema,
  type BotRunPolicySnapshot,
} from '@ptah-extension/shared';

/**
 * Validates an untrusted bot run policy snapshot against the shared schema.
 * Returns the parsed snapshot when valid, or `undefined` when malformed.
 */
export function parseBotRunPolicySnapshot(
  policy: unknown,
): BotRunPolicySnapshot | undefined {
  const parsed = BotRunPolicySnapshotSchema.safeParse(policy);
  return parsed.success ? parsed.data : undefined;
}
