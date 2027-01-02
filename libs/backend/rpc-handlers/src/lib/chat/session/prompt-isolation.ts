import { isCustomAcpProviderId } from '@ptah-extension/shared';

/**
 * True for a provider that gets only the user's own content: a user-defined
 * ACP agent is sent no Ptah instructions, notes or recalled memory. Ask it
 * before Ptah adds text to a turn.
 */
export function isPromptIsolatedProvider(
  providerId: string | null | undefined,
): boolean {
  return !!providerId && isCustomAcpProviderId(providerId);
}

export const CUSTOM_AGENT_CHILD_REFUSAL =
  'Custom agents do not support child sessions.';
export const CUSTOM_AGENT_HANDOFF_REFUSAL =
  'Custom agents do not support handoff sessions.';
