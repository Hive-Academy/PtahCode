import { SessionAdmissionRefusedError } from '../../errors';
import type {
  BotRunPolicyLookup,
  BotRunPolicyLookupIds,
  BotRunPolicyProvider,
} from '../../permission/bot-run-policy.provider';
import type {
  SessionBotMarker,
  SessionRecord,
} from './session-registry.service';

export function readBotId(
  source: { readonly botId?: unknown } | null | undefined,
): string | undefined {
  if (typeof source?.botId !== 'string') return undefined;
  const trimmed = source.botId.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Returns the bot marker for a live session record, treating either the
 * resolved launch marker (`session.bot`) or a `botId` on `session.config` as
 * bot-marked.
 */
export function getSessionBotMarker(
  session: Pick<SessionRecord, 'bot' | 'config' | 'tabId' | 'realSessionId'>,
): SessionBotMarker | undefined {
  if (session.bot) return session.bot;
  const configBotId = readBotId(session.config);
  if (!configBotId) return undefined;
  return {
    botId: configBotId,
    getLookupIds: () => ({
      routingId: session.tabId,
      sessionId: session.realSessionId ?? session.tabId,
    }),
  };
}

/**
 * True only when `botRunId` is non-blank, `provider` is present, and
 * `provider.lookup(marker.getLookupIds())` returns an `'active'` policy whose
 * `runId` and `botId` match. Fails closed on missing provider, thrown lookup,
 * or any non-active/mismatched result.
 */
export function isBotRunAdmitted(
  marker: SessionBotMarker,
  botRunId: string | undefined,
  provider: BotRunPolicyProvider | null | undefined,
): boolean {
  if (typeof botRunId !== 'string' || botRunId.trim().length === 0) {
    return false;
  }
  if (!provider) return false;
  let lookup: BotRunPolicyLookup;
  try {
    lookup = provider.lookup(marker.getLookupIds());
  } catch {
    // degradation-audit: reported - a throwing lookup refuses the send; the caller gets SessionAdmissionRefusedError.
    return false;
  }
  if (!lookup || typeof lookup !== 'object' || lookup.kind !== 'active') {
    return false;
  }
  return (
    typeof lookup.runId === 'string' &&
    lookup.runId.length > 0 &&
    lookup.runId === botRunId &&
    lookup.botId === marker.botId
  );
}

/**
 * True only when the lookup positively reports an active run of this bot
 * whose id differs from `botRunId`. A refused turn of such an older run can be
 * dropped without ending the session; every other result (no provider, a
 * thrown or unavailable lookup, no active run) returns false.
 */
export function isOtherBotRunActive(
  marker: SessionBotMarker,
  botRunId: string | undefined,
  provider: BotRunPolicyProvider | null | undefined,
): boolean {
  if (!provider) return false;
  let lookup: BotRunPolicyLookup;
  try {
    lookup = provider.lookup(marker.getLookupIds());
  } catch {
    // degradation-audit: reported - a throwing lookup counts as no other active run, so the caller ends the session.
    return false;
  }
  return (
    !!lookup &&
    typeof lookup === 'object' &&
    lookup.kind === 'active' &&
    lookup.botId === marker.botId &&
    typeof lookup.runId === 'string' &&
    lookup.runId.length > 0 &&
    lookup.runId !== botRunId
  );
}

/**
 * Enforces bot send admission on a bot-marked session, throwing
 * {@link SessionAdmissionRefusedError} with reason `'bot-run-required'` when
 * the run id is absent, inactive, or mismatched.
 */
export function assertBotSendAdmission(
  sessionId: string,
  marker: SessionBotMarker,
  botRunId: string | undefined,
  provider: BotRunPolicyProvider | null | undefined,
): void {
  if (!isBotRunAdmitted(marker, botRunId, provider)) {
    throw new SessionAdmissionRefusedError('bot-run-required', sessionId);
  }
}

/**
 * Probes the policy provider for an unmarked session without failing ordinary
 * sessions when the provider is absent or unavailable.
 */
export function probeUnmarkedBotPolicy(
  lookupIds: BotRunPolicyLookupIds,
  provider: BotRunPolicyProvider | null | undefined,
): BotRunPolicyLookup | undefined {
  if (!provider) return undefined;
  try {
    const lookup = provider.lookup(lookupIds);
    if (
      !lookup ||
      typeof lookup !== 'object' ||
      typeof lookup.kind !== 'string'
    ) {
      return undefined;
    }
    return lookup;
  } catch {
    // degradation-audit: optional-capability - the probe is an extra check for unmarked sessions; marked sessions are checked without it.
    return undefined;
  }
}
