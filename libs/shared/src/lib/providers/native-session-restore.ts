import type {
  ProviderSessionSeed,
  SessionCredentialKind,
  SessionRuntimeIdentity,
} from '../types/session-runtime.types';
import {
  isCodexConnectionId,
  type CodexConnectionId,
  isGeminiConnectionId,
  type GeminiConnectionId,
} from './native-connection-ids';

/**
 * Restore projection for native sessions. It is directional: a stored
 * legacy CLI or ChatGPT id with API evidence reads as the corresponding
 * API connection. An explicit API id never projects back. It does not
 * replace the resume guards for workspace, home, profile or credential
 * availability. Do not merge it with the symmetric `sameStoredProvider`.
 */

export interface NativeSessionRestoreInput {
  /** Original Codex lane, when restoring a CLI record. Never infer it from the payer. */
  readonly cli?: 'codex' | 'codex-api';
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
  > | {
    readonly providerId: CodexConnectionId | 'codex';
    readonly billingMode?: 'api-key' | 'subscription' | 'unknown';
    readonly credentialKind?: SessionCredentialKind;
    readonly profile?: never;
    readonly billingBasis?: never;
  };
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
      /** A legacy codex lane can have an API payer. This is not resume authorization. */
      readonly cli?: 'codex' | 'codex-api';
      readonly billingMode?: 'api-key' | 'subscription';
      /** Absent for a provider this projection does not own. */
      readonly credentialKind?: SessionCredentialKind;
    }
  | { readonly ok: false; readonly reason: NativeSessionRepairReason };

const CREDENTIAL_KINDS: Readonly<
  Record<GeminiConnectionId | CodexConnectionId, SessionCredentialKind>
> = {
  'antigravity-cli': 'cli-sign-in',
  'gemini-api': 'api-key',
  'openai-codex': 'cli-sign-in',
  'codex-api': 'api-key',
};

/** The kind to persist for a new session; `undefined` when not owned here. */
export function nativeSessionCredentialKind(
  providerId: string,
): SessionCredentialKind | undefined {
  return isGeminiConnectionId(providerId) || isCodexConnectionId(providerId)
    ? CREDENTIAL_KINDS[providerId]
    : undefined;
}

export function resolveNativeSessionProvider(
  input: NativeSessionRestoreInput,
): NativeSessionRestoreOutcome {
  const { identity, originalSeed: seed } = input;
  const storedId = identity.providerId;
  const codex = isCodexConnectionId(storedId) || storedId === 'codex';
  if (input.cli && !codex) return { ok: false, reason: 'runtime-mismatch' };
  if (!codex && !isGeminiConnectionId(storedId)) {
    return { ok: true, identity, writeBinding: identity };
  }
  if (
    codex
      ? identity.runtime !== 'codex-app-server'
      : identity.runtime !== 'provider-session' ||
        identity.providerSession.profile !== 'antigravity'
  ) {
    return { ok: false, reason: 'runtime-mismatch' };
  }
  if (
    seed &&
    (codex
      ? seed.profile !== undefined || seed.billingBasis !== undefined ||
        (!isCodexConnectionId(seed.providerId) && seed.providerId !== 'codex') ||
        (storedId === 'codex-api' && seed.providerId !== 'codex-api')
      : seed.profile !== 'antigravity' ||
        !isGeminiConnectionId(seed.providerId) ||
        (storedId === 'gemini-api' && seed.providerId !== 'gemini-api'))
  ) {
    return { ok: false, reason: 'contradictory-evidence' };
  }

  // The family label alone never identifies a payer.
  const kinds = new Set<SessionCredentialKind>();
  if (input.cli === 'codex-api' || storedId === 'gemini-api' || seed?.providerId === 'gemini-api' ||
      storedId === 'codex-api' || seed?.providerId === 'codex-api') {
    kinds.add('api-key');
  }
  if (seed?.billingBasis && !codex) kinds.add('api-key');
  if (codex && seed && 'billingMode' in seed) {
    if (seed.billingMode === 'api-key') kinds.add('api-key');
    if (seed.billingMode === 'subscription') kinds.add('cli-sign-in');
  }
  if (seed?.credentialKind) kinds.add(seed.credentialKind);
  if (input.credentialKind) kinds.add(input.credentialKind);
  for (const mode of input.recordedBillingModes ?? []) {
    if (mode === 'api-key') kinds.add('api-key');
    if (mode === 'subscription') kinds.add('cli-sign-in');
  }

  if (storedId === 'codex' && kinds.size === 0) {
    return { ok: false, reason: 'contradictory-evidence' };
  }

  // D-28 and D-73 keep legacy sign-in ids on sign-in when billing is absent.
  // Codex admission still requires a live ChatGPT account before dispatch.
  const [kind = 'cli-sign-in', conflicting] = kinds;
  if (conflicting) return { ok: false, reason: 'contradictory-evidence' };
  return {
    ok: true,
    identity: {
      ...identity,
      providerId: codex
        ? kind === 'api-key' ? 'codex-api' : 'openai-codex'
        : kind === 'api-key' ? 'gemini-api' : 'antigravity-cli',
    },
    writeBinding: identity,
    credentialKind: kind,
    ...(input.cli && {
      cli: input.cli,
      billingMode: kind === 'api-key' ? 'api-key' : 'subscription',
    }),
  };
}
