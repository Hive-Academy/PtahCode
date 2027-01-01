import { providerRuntimeFor } from '../providers/provider-registry';

export const VOICE_AGENT_PREFERENCES_KEY = 'voice.agentPreferences';
export const VOICE_AGENT_PREFERENCES_LIMIT = 2000;
export const VOICE_AGENT_PREFERENCES_HEADING =
  "The user's own preferences (the rules above take precedence in a conflict)";

/** Keep line breaks and tabs, but strip all other control characters. */
export function voiceAgentPreferences(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > VOICE_AGENT_PREFERENCES_LIMIT)
    return null;
  return value.replace(/(?![\t\r\n])\p{Cc}/gu, '');
}

/** Shared delegation and turn-ending instructions for orchestrators and delegate-first chats. */
export const DELEGATE_AND_END_TURN =
  'You may make a few small read-only code lookups (about 5 per turn) to write a good brief. Hand longer work to ptah_session_start or ptah_agent_spawn, then end your turn immediately. Never wait for a child session or lane inside your turn; report results when its completion notice arrives.';

/** Answer-first and delegation rules applied to an ordinary chat tab with Delegate first enabled. */
export const CHAT_DELEGATE_FIRST_PERSONA = `Delegate-first mode is active for this chat. Your first output must be ONE short sentence giving the answer or stating what will happen next; when a spoken block is required, it is the first sentence of that block. For a costly delegation, give the read-back once, as one short sentence just before the first delegation call, then proceed without waiting for a yes; do not repeat it before later delegations; actions that always require approval still follow the existing approval flow. ${DELEGATE_AND_END_TURN} Keep direct edits within the small-edit budget; delegate larger changes instead of doing them inline.`;

/** True when Delegate first applies to `providerId`. An unknown provider counts as supported. */
export function delegateFirstProviderSupported(
  providerId: string | null | undefined,
): boolean {
  if (!providerId) return true;
  return (
    providerId !== 'ptah-cli' &&
    providerId !== 'vscode-lm' &&
    providerRuntimeFor(providerId) === 'claude-sdk'
  );
}
