/**
 * The `ProviderSessionHistoryPort` (SDK_TOKENS.PROVIDER_SESSION_HISTORY_PORT)
 * reads Pi directly from the local journal. Other providers open through
 * the pool with `load` and keep the process for the next send.
 *
 * Every failure rejects; `SessionHistoryRouter` maps any port rejection to
 * `nativeReadFailed`, so no host error, path or payload reaches the caller.
 */
import { piWorkingDirectory } from '@ptah-extension/provider-session-contracts';
import type {
  ProviderSessionHistoryPort,
  SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import { normalizeCodexWorkspaceKey } from '@ptah-extension/codex-runtime';
import { SessionId, type FlatStreamEventUnion } from '@ptah-extension/shared';
import type { ProviderSessionOpenRequests } from './provider-session-open-request';
import {
  ProviderSessionHistoryError,
  type ProviderSessionPool,
} from './provider-session-pool';

export class PiHistoryReadError extends ProviderSessionHistoryError {
  constructor(readonly busy = false) {
    super('history-unavailable');
  }
}

export interface ProviderSessionHistoryPortDeps {
  readonly metadata: Pick<SessionMetadataStore, 'get'>;
  readonly pool: Pick<ProviderSessionPool, 'acquireForHistory'>;
  readonly readPi?: (
    sessionId: string,
    workspacePath: string,
    nativeId: string,
  ) => Promise<
    | FlatStreamEventUnion[]
    | Awaited<ReturnType<ProviderSessionHistoryPort['read']>>
  >;
  /** The same instance the chat host ports use. */
  readonly openRequests: Pick<ProviderSessionOpenRequests, 'request'>;
}

export function createProviderSessionHistoryPort(
  deps: ProviderSessionHistoryPortDeps,
): ProviderSessionHistoryPort {
  return {
    async read(sessionId, signal) {
      if (!SessionId.validate(sessionId))
        throw new ProviderSessionHistoryError('history-unavailable');
      const id = SessionId.from(sessionId);
      const stored = await deps.metadata.get(id);
      const execution = stored?.providerSessionExecution;
      const nativeSessionId = stored?.providerSessionThread?.nativeSessionId;
      // The detail row keeps the caller's spelling of the workspace; the
      // execution holds only its normalized key.
      const workspacePath = stored?.workspaceId;
      if (
        execution?.runtime !== 'provider-session' ||
        !nativeSessionId ||
        !workspacePath
      )
        throw new ProviderSessionHistoryError('history-unavailable');
      const profile = execution.providerSession.profile;
      if (
        profile === 'pi' ||
        execution.providerId === 'ptah-pi' ||
        stored.providerId === 'ptah-pi'
      ) {
        if (
          !deps.readPi ||
          execution.sessionId !== id ||
          stored.sessionId !== id ||
          profile !== 'pi' ||
          execution.providerId !== 'ptah-pi' ||
          (stored.providerId && stored.providerId !== 'ptah-pi')
        )
          throw new PiHistoryReadError();
        signal?.throwIfAborted();
        try {
          if (
            normalizeCodexWorkspaceKey(workspacePath, process.platform) !==
            execution.workspaceId
          )
            throw new PiHistoryReadError();
          const snapshot = await deps.readPi(
            id,
            piWorkingDirectory(workspacePath, stored.providerSessionThread),
            nativeSessionId,
          );
          signal?.throwIfAborted();
          return Array.isArray(snapshot)
            ? { events: snapshot, stats: null }
            : snapshot;
        } catch (error) {
          signal?.throwIfAborted();
          throw new PiHistoryReadError(
            error instanceof Error &&
              'reason' in error &&
              error.reason === 'busy',
          );
        }
      }
      const request = deps.openRequests.request({
        sessionId: id,
        providerId: execution.providerId,
        profile: execution.providerSession.profile,
        workspacePath,
        nativeSessionId,
      });
      const { events } = await deps.pool.acquireForHistory(id, request, signal);
      // Native replay carries no Ptah usage accounting.
      return { events, stats: null };
    },
  };
}
