/**
 * The `ProviderSessionHistoryPort` (SDK_TOKENS.PROVIDER_SESSION_HISTORY_PORT)
 * reads Pi directly from the local journal. Other providers open through
 * the pool with `load` and keep the process for the next send.
 *
 * Transcript failures reject; `SessionHistoryRouter` maps any port rejection to
 * `nativeReadFailed`, so no host error, path or payload reaches the caller.
 */
import { piWorkingDirectory } from '@ptah-extension/provider-session-contracts';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  readProviderSessionStats,
  type SessionUsageSink,
  type ProviderSessionHistoryPort,
  type SessionMetadataStore,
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
  readonly usageSink?: SessionUsageSink | null;
  readonly logger?: Pick<Logger, 'warn' | 'error'>;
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
      signal?.throwIfAborted();
      const stats =
        profile === 'antigravity' &&
        (execution.providerId === 'antigravity-cli' ||
          execution.providerId === 'gemini-api')
          ? await historyStats(deps, id, execution.providerId, signal)
          : null;
      signal?.throwIfAborted();
      return { events, stats };
    },
  };
}

/** The SDK's restore deadline is longer than a transcript read can wait. */
async function historyStats(
  deps: ProviderSessionHistoryPortDeps,
  id: string,
  providerId: string,
  signal?: AbortSignal,
) {
  const { usageSink, logger } = deps;
  if (!usageSink || !logger) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  const interrupted = new Promise<null>((resolve) => {
    stop = () => resolve(null);
    timer = setTimeout(stop, 2000);
    signal?.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([
      readProviderSessionStats(
        id,
        usageSink,
        logger,
        'antigravity',
        providerId,
        providerId === 'gemini-api' ? 'api-key' : undefined,
      ),
      interrupted,
    ]);
  } catch (error: unknown) {
    // degradation-audit: reported - logged at warn here; the transcript still
    // loads, without totals.
    logger.warn('Provider history totals unavailable.', {
      reason: error instanceof Error ? error.name : 'unknown',
    });
    return null;
  } finally {
    clearTimeout(timer);
    if (stop) signal?.removeEventListener('abort', stop);
  }
}
