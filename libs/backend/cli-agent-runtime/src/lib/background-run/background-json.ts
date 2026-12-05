import type {
  BackgroundRunOwner,
  BackgroundRunRequest,
} from '@ptah-extension/agent-sdk';

type OutputCheck = Pick<BackgroundRunRequest, 'outputSchema' | 'decode' | 'validateText'>;
type OutputRequest = OutputCheck & Pick<BackgroundRunRequest, 'prompt' | 'maxCorrections'>;
type OutputOwner = Pick<BackgroundRunOwner, 'signal' | 'classify'>;

export interface BackgroundPromptOutput {
  readonly text: string;
  readonly json?: unknown;
}

const JSON_INSTRUCTION = 'Return exactly one JSON object with no Markdown or commentary.';
const JSON_CORRECTION = 'The previous response was invalid. Return a corrected answer to the original request.';
const TEXT_CORRECTION = 'The previous response did not meet the output requirements. Return a corrected plain-text answer to the original request.';

function validateOutput(request: OutputCheck, text: string, json: boolean): BackgroundPromptOutput | null {
  try {
    if (!json) {
      return request.validateText && !request.validateText(text).ok ? null : { text };
    }

    const trimmed = text.trim();
    const fence = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
    const parsed: unknown = JSON.parse(fence?.[1] ?? trimmed);
    if (!request.decode) return { text, json: parsed };

    const decoded = request.decode(parsed);
    return decoded.ok ? { text, json: decoded.value } : null;
  } catch {
    // degradation-audit: reported - null is an invalid answer; the caller sends one
    // correction and then fails the job with the bad-output cause.
    return null;
  }
}

/**
 * Submit in the same open session for both attempts. The submit callback applies
 * runtime-specific gates, races its turn with signal, and records safe terminal
 * metadata on the owner before rejecting when more detail is available.
 */
export async function runBackgroundOutputCorrection(
  request: OutputRequest,
  owner: OutputOwner,
  submit: (prompt: string, signal: AbortSignal) => Promise<string>,
): Promise<BackgroundPromptOutput> {
  if (owner.signal.aborted) throw owner.classify({ cause: 'cancelled', stage: 'turn' });

  const json = request.outputSchema !== undefined || request.decode !== undefined;
  let prompt = request.prompt;
  if (json) {
    try {
      prompt += `\n\n${JSON_INSTRUCTION}`;
      if (request.outputSchema !== undefined) {
        prompt += ` Match this JSON schema:\n${JSON.stringify(request.outputSchema)}`;
      }
    } catch {
      throw owner.classify({ cause: 'bad-output', stage: 'turn' });
    }
  }

  const attempt = async (input: string): Promise<BackgroundPromptOutput | null> => {
    if (owner.signal.aborted) throw owner.classify({ cause: 'cancelled', stage: 'turn' });

    let text: string;
    try {
      text = await submit(input, owner.signal);
    } catch {
      throw owner.classify({ cause: 'unreachable', stage: 'turn' });
    }
    if (owner.signal.aborted) throw owner.classify({ cause: 'cancelled', stage: 'turn' });

    const output = validateOutput(request, text, json);
    if (owner.signal.aborted) throw owner.classify({ cause: 'cancelled', stage: 'turn' });
    return output;
  };

  const initial = await attempt(prompt);
  if (initial) return initial;

  if (request.maxCorrections === 1) {
    // Let the owner's deadline timer run before dispatching a corrective turn.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const correction = json ? JSON_CORRECTION : TEXT_CORRECTION;
    const corrected = await attempt(`${correction}\n\n${prompt}`);
    if (corrected) return corrected;
  }

  throw owner.classify({ cause: 'bad-output', stage: 'turn' });
}
