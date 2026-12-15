import {
  CLAUDE_CLI_PROVIDER_ID,
  isCodexConnectionId,
  reconcileStoredProviderId,
  sessionRuntimeIdentityMismatch,
  type SessionId,
  type SessionRuntimeIdentity,
} from '@ptah-extension/shared';

export interface SessionRuntimeIdentityLookup {
  /** undefined means unknown session; an empty binding means missing identity. */
  lookup(sessionId: SessionId):
    | {
        readonly live?: SessionRuntimeIdentity;
        readonly persisted?: SessionRuntimeIdentity;
        /** Raw caller-spelled workspace path, never the normalized identity key. */
        readonly workspacePath?: string;
      }
    | undefined;
}

export class SessionRuntimeRoutingError extends Error {
  constructor(
    readonly code: 'unknown-session' | 'missing-identity' | 'identity-mismatch',
    readonly sessionId: SessionId,
    readonly field?: string,
  ) {
    super(`Session runtime routing failed: ${code}`);
    this.name = 'SessionRuntimeRoutingError';
  }
}

/** Identity for a stored Claude session that predates native runtime metadata. */
export function legacyClaudeSessionRuntimeIdentity(input: {
  readonly sessionId: SessionId;
  readonly workspaceId: string;
  readonly providerId?: string;
}): SessionRuntimeIdentity {
  return {
    version: 1,
    sessionId: input.sessionId,
    runtime: 'claude-sdk',
    providerId: input.providerId ?? CLAUDE_CLI_PROVIDER_ID,
    workspaceId: input.workspaceId,
  };
}

// Missing metadata is normal for tabs and newly created Claude sessions.
export function resolveSessionRuntimeIdentity(
  identities: SessionRuntimeIdentityLookup,
  sessionId: SessionId,
): SessionRuntimeIdentity | undefined {
  const binding = identities.lookup(sessionId);
  if (!binding) return undefined;
  const identity = binding.live ?? binding.persisted;
  if (!identity)
    throw new SessionRuntimeRoutingError('missing-identity', sessionId);
  for (const candidate of [binding.live, binding.persisted]) {
    // The metadata cache projects Codex with the session's own evidence.
    // Never resolve a family-only label from the other side of the lookup.
    if (candidate?.runtime === 'codex-app-server' && !isCodexConnectionId(candidate.providerId))
      throw new SessionRuntimeRoutingError('identity-mismatch', sessionId, 'providerId');
    if (candidate && candidate.sessionId !== sessionId)
      throw new SessionRuntimeRoutingError(
        'identity-mismatch',
        sessionId,
        'sessionId',
      );
  }
  if (binding.live && binding.persisted) {
    const { live, persisted } = binding;
    // A previous resume may have failed to restamp the stored Claude connection.
    const stored = live.runtime === 'claude-sdk' && persisted.runtime === 'claude-sdk'
      ? { ...persisted, providerId: reconcileStoredProviderId(persisted.providerId, live.providerId) }
      : persisted;
    const field = sessionRuntimeIdentityMismatch(live, stored);
    if (field)
      throw new SessionRuntimeRoutingError(
        'identity-mismatch',
        sessionId,
        field,
      );
  }
  return identity;
}
