import type { ClaudeRpcService, RpcResult } from '@ptah-extension/core';
import {
  VOICE_PROVIDER_CHANGED,
  type VoiceTranscribeParams,
  type VoiceTranscribeResult,
  type VoiceSynthesizeParams,
  type VoiceSynthesizeResult,
} from '@ptah-extension/shared';

export interface SpeechScope {
  valid(): boolean;
}

export function scopeAnd(
  scope: SpeechScope,
  extra: () => boolean,
): SpeechScope {
  return { valid: () => scope.valid() && extra() };
}

export interface SpeechGrant extends SpeechScope {
  readonly providerId: NonNullable<VoiceTranscribeParams['expectedProviderId']>;
}

type Refusal = 'declined' | 'unknown' | 'cancelled';
export type SpeechConsent = SpeechGrant | Refusal;

type SpeechRpc = Pick<ClaudeRpcService, 'call'>;
export type SpeechRequest =
  | { method: 'voice:transcribe'; params: VoiceTranscribeParams }
  | { method: 'voice:synthesize'; params: VoiceSynthesizeParams };
export function transcriptionRequest(params: VoiceTranscribeParams): {
  method: 'voice:transcribe';
  params: VoiceTranscribeParams;
} {
  return { method: 'voice:transcribe', params };
}

export function synthesisRequest(params: VoiceSynthesizeParams): {
  method: 'voice:synthesize';
  params: VoiceSynthesizeParams;
} {
  return { method: 'voice:synthesize', params };
}

type SpeechResult<R extends SpeechRequest> = RpcResult<
  R extends { method: 'voice:transcribe' }
    ? VoiceTranscribeResult
    : VoiceSynthesizeResult
>;

export function sendWithGrant<R extends SpeechRequest>(
  rpc: SpeechRpc,
  request: R,
  grant: SpeechGrant,
  timeout: number,
): Promise<SpeechResult<R> | null>;
export async function sendWithGrant(
  rpc: SpeechRpc,
  request: SpeechRequest,
  grant: SpeechGrant,
  timeout: number,
) {
  const expectedProviderId = grant.providerId;
  if (request.method === 'voice:transcribe') {
    const params = { ...request.params, expectedProviderId };
    if (!grant.valid()) return null;
    return rpc.call('voice:transcribe', params, { timeout });
  }
  const params = { ...request.params, expectedProviderId };
  if (!grant.valid()) return null;
  return rpc.call('voice:synthesize', params, { timeout });
}

type SendOutcome<R extends SpeechRequest> =
  | { kind: 'sent'; result: SpeechResult<R> }
  | { kind: 'not-sent'; reason: Refusal };

/** Ask again only when the host refused dispatch because its provider changed. */
export async function sendSpeech<R extends SpeechRequest>(
  rpc: SpeechRpc,
  request: R,
  ask: () => Promise<SpeechConsent>,
  timeout: number,
): Promise<SendOutcome<R>> {
  for (let attempt = 1; ; attempt++) {
    const consent = await ask();
    if (typeof consent === 'string')
      return { kind: 'not-sent', reason: consent };
    const result = await sendWithGrant(rpc, request, consent, timeout);
    if (!result) return { kind: 'not-sent', reason: 'cancelled' };
    if (
      attempt === 3 ||
      result.data?.ok !== false ||
      result.data.code !== VOICE_PROVIDER_CHANGED
    )
      return { kind: 'sent', result };
    if (!consent.valid()) return { kind: 'not-sent', reason: 'cancelled' };
  }
}
