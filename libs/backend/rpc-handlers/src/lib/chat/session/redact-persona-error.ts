import {
  VOICE_AGENT_PREFERENCES_HEADING,
  VOICE_AGENT_PREFERENCES_LIMIT,
} from '@ptah-extension/shared';

// Match the exact suffix sent to the provider, even after a setting change.
export const PREFERENCES_SEPARATOR =
  '\n\n' + VOICE_AGENT_PREFERENCES_HEADING + '\n';

export function personaPreferences(prompt?: string): string | undefined {
  if (!prompt) return undefined;
  const start = prompt.indexOf(
    PREFERENCES_SEPARATOR,
    prompt.length -
      VOICE_AGENT_PREFERENCES_LIMIT -
      PREFERENCES_SEPARATOR.length,
  );
  return start < 0
    ? undefined
    : prompt.slice(start + PREFERENCES_SEPARATOR.length);
}

function echoesPreferences(message: string, text: string): boolean {
  if (text.length < 20) return text.length >= 8 && message.includes(text);
  for (let i = 0; i <= text.length - 20; i++) {
    if (message.includes(text.slice(i, i + 20))) return true;
  }
  return false;
}

/** A provider may echo the submitted instructions in its rejection message. */
export function redactPersonaError(
  error: unknown,
  preferences?: string,
): unknown {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(VOICE_AGENT_PREFERENCES_HEADING) ||
    (preferences && echoesPreferences(message, preferences))
    ? new Error('The provider rejected the session instructions.')
    : error;
}
