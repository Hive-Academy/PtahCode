import type { ClaudeRpcService } from '@ptah-extension/core';
import {
  VOICE_PROVIDER_CHANGED,
  type VoiceTranscribeParams,
} from '@ptah-extension/shared';

type ProviderId = NonNullable<VoiceTranscribeParams['expectedProviderId']>;

/** A provider that keeps changing must not hold a clip forever. */
const MAX_ATTEMPTS = 3;

/**
 * Sends speech only to the provider that `approve` returns. The host refuses the
 * audio if another provider is active by then, and `approve` runs again.
 * `null` from `approve` sends nothing, and the result is `null`.
 */
export async function transcribeApproved(
  rpc: Pick<ClaudeRpcService, 'call'>,
  clip: VoiceTranscribeParams,
  timeout: number,
  approve: () => Promise<ProviderId | null>,
) {
  for (let attempt = 1; ; attempt++) {
    const expectedProviderId = await approve();
    if (!expectedProviderId) return null;
    const result = await rpc.call(
      'voice:transcribe',
      { ...clip, expectedProviderId },
      { timeout },
    );
    const changed =
      result.data?.ok === false && result.data.code === VOICE_PROVIDER_CHANGED;
    if (!changed || attempt === MAX_ATTEMPTS) return result;
  }
}
