import { VOICE_AGENT_PREFERENCES_HEADING } from '@ptah-extension/shared';

/** A provider may echo the submitted instructions in its rejection message. */
export function redactPersonaError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(VOICE_AGENT_PREFERENCES_HEADING)
    ? new Error('The provider rejected the session instructions.')
    : error;
}
