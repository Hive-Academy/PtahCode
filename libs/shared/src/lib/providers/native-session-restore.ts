import type {
  ProviderSessionSeed,
  SessionCredentialKind,
  SessionRuntimeIdentity,
} from '../types/session-runtime.types';
import {
  isGeminiConnectionId,
  type GeminiConnectionId,
} from './native-connection-ids';

/**
 * Restore projection for native sessions. It is directional: a stored
 * `antigravity-cli` session with key evidence reads as `gemini-api`, and no
 * stored `gemini-api` session ever reads as `antigravity-cli`. It does not
 * replace the resume guards for workspace, home, profile or credential
 * availability. Do not merge it with the symmetric `sameStoredProvider`.
 */

export interface NativeSessionRestoreInput {
  /** The stored binding. Never mutated. */
  readonly identity: SessionRuntimeIdentity;
  /** The credential kind persisted when the session was created. */
  readonly credentialKind?: SessionCredentialKind;
  /**
   * The seed the session was created with. Never pass a seed rebuilt from
   * current settings.
   */
  readonly originalSeed?: Pick<
    ProviderSessionSeed,
    'providerId' | 'profile' | 'billingBasis' | 'credentialKind'
  >;
  /** Billing modes recorded on the session's own usage. */
  readonly recordedBillingModes?: readonly (
    'api-key' | 'subscription' | 'unknown'
  )[];
}

export type NativeSessionRepairReason =
  'contradictory-evidence' | 'runtime-mismatch';

export type NativeSessionRestoreOutcome =
  | {
      readonly ok: true;
      /** Projected identity for target resolution, resume and display. */
      readonly identity: SessionRuntimeIdentity;
      /** The stored binding that metadata updates must still match. */
      readonly writeBinding: SessionRuntimeIdentity;
      /** Absent for a provider this projection does not own. */
      readonly credentialKind?: SessionCredentialKind;
    }
  | { readonly ok: false; readonly reason: NativeSessionRepairReason };

const CREDENTIAL_KINDS: Readonly<
  Record<GeminiConnectionId, SessionCredentialKind>
> = {
  'antigravity-cli': 'cli-sign-in',
  'gemini-api': 'api-key',
};

/** The kind to persist for a new session; `undefined` when not owned here. */
export function nativeSessionCredentialKind(
  providerId: string,
): SessionCredentialKind | undefined {
  return isGeminiConnectionId(providerId)
    ? CREDENTIAL_KINDS[providerId]
    : undefined;
}

export function resolveNativeSessionProvider(
  input: NativeSessionRestoreInput,
): NativeSessionRestoreOutcome {
  const { identity, originalSeed: seed } = input;
  const storedId = identity.providerId;
  if (!isGeminiConnectionId(storedId)) {
    return { ok: true, identity, writeBinding: identity };
  }
  if (
    identity.runtime !== 'provider-session' ||
    identity.providerSession.profile !== 'antigravity'
  ) {
    return { ok: false, reason: 'runtime-mismatch' };
  }
  if (
    seed &&
    (seed.profile !== 'antigravity' ||
      !isGeminiConnectionId(seed.providerId) ||
      // An explicit API session cannot have started as the CLI connection.
      (storedId === 'gemini-api' && seed.providerId !== 'gemini-api'))
  ) {
    return { ok: false, reason: 'contradictory-evidence' };
  }

  // A seed without `billingBasis` adds no evidence.
  const kinds = new Set<SessionCredentialKind>();
  if (storedId === 'gemini-api' || seed?.providerId === 'gemini-api') {
    kinds.add('api-key');
  }
  if (seed?.billingBasis) kinds.add('api-key');
  if (seed?.credentialKind) kinds.add(seed.credentialKind);
  if (input.credentialKind) kinds.add(input.credentialKind);
  for (const mode of input.recordedBillingModes ?? []) {
    if (mode === 'api-key') kinds.add('api-key');
    if (mode === 'subscription') kinds.add('cli-sign-in');
  }

  // D-28: a stored `antigravity-cli` session with no evidence stays on the
  // CLI sign-in. That connection can never bill a key, so this is not a guess
  // about the payer. (A stored `gemini-api` session always has key evidence.)
  const [kind = 'cli-sign-in', conflicting] = kinds;
  if (conflicting) return { ok: false, reason: 'contradictory-evidence' };
  return {
    ok: true,
    identity: {
      ...identity,
      providerId: kind === 'api-key' ? 'gemini-api' : 'antigravity-cli',
    },
    writeBinding: identity,
    credentialKind: kind,
  };
}
