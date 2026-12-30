/**
 * Bot run policy lookup port (Bots phase 2b, B3a).
 *
 * `agent-sdk` declares the port and `SDK_TOKENS.BOT_RUN_POLICY_PROVIDER`; the
 * chat host (`rpc-handlers`) implements it over SQLite. Policy is keyed by
 * session identity (`routingId` and/or SDK `sessionId`), never by caller, and
 * is read live on every tool call so mid-run state changes (e.g. a superseded
 * link or stopped run) take effect immediately without relying on
 * `UnattendedSessionPolicyRegistry`.
 */
import type { BotRunPolicySnapshot } from '@ptah-extension/shared';
import { SDK_TOKENS } from '../di/tokens';

export interface BotRunPolicyLookupIds {
  readonly routingId?: string;
  readonly sessionId?: string;
}

export type BotRunPolicyLookup =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'active';
      readonly botId: string;
      readonly runId: string;
      readonly policy: BotRunPolicySnapshot;
    }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

export interface BotRunPolicyProvider {
  lookup(ids: BotRunPolicyLookupIds): BotRunPolicyLookup;
}

export const BOT_RUN_POLICY_PROVIDER_TOKEN = SDK_TOKENS.BOT_RUN_POLICY_PROVIDER;

/**
 * Start permission level implied by a bot's policy snapshot. Mode `'deny'`
 * always starts at `'ask'` (plus rule 3 enforcement) and `'auto'` starts at
 * `'yolo'`.
 */
export function botPolicyInitialLevel(
  policy: BotRunPolicySnapshot,
): 'ask' | 'yolo' {
  if (policy.mode === 'deny') return 'ask';
  return policy.initialLevel === 'yolo' ? 'yolo' : 'ask';
}
