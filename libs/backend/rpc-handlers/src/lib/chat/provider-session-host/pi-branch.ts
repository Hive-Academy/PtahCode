import { piWorkingDirectory } from '@ptah-extension/provider-session-contracts';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { randomUUID } from 'node:crypto';
import type {
  SessionMetadata,
  SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import { normalizeCodexWorkspaceKey } from '@ptah-extension/codex-runtime';
import type { PiChatRuntimePort } from '@ptah-extension/provider-session-contracts';
import {
  SessionId,
  type SessionForkParams,
  type SessionRewindParams,
} from '@ptah-extension/shared';

export type PiBranches = NonNullable<PiChatRuntimePort['branches']>;

function piAction<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (
      !(error instanceof Error) ||
      error.name !== 'PiHistoryError' ||
      !('reason' in error)
    )
      throw error;
    switch (error.reason) {
      case 'busy':
        throw new RpcUserError(
          'Wait for the current Pi turn to finish and try again.',
          'PROVIDER_SESSION_BUSY',
        );
      case 'message-not-found':
        throw new RpcUserError(
          'The selected message is no longer in this Pi chat.',
          'MESSAGE_ID_NOT_FOUND',
        );
      case 'corrupt':
      case 'invalid-entry':
      case 'invalid-turn':
        throw new RpcUserError(
          'The saved Pi chat history is damaged.',
          'HISTORY_MALFORMED',
        );
      case 'mismatch':
      case 'model-revision-changed':
        throw new RpcUserError(
          'Check the saved Pi connection and model before trying again.',
          'PROVIDER_SESSION_RESUME_FAILED',
        );
      default:
        throw new RpcUserError(
          'Pi could not open the saved chat in this workspace.',
          'HISTORY_UNAVAILABLE',
        );
    }
  }
}

const isPiChat = ({ providerId, providerSessionExecution }: SessionMetadata) =>
  providerId === 'ptah-pi' ||
  providerSessionExecution?.providerId === 'ptah-pi' ||
  providerSessionExecution?.providerSession?.profile === 'pi';

/**
 * Removes the journal of a chat. The journal proves its owner by itself, so a
 * damaged record or a missing folder does not keep a chat from deletion.
 */
export function piJournalRemoval(
  metadata: SessionMetadata,
  id: string,
  port: PiBranches | undefined,
): ((checkOnly?: boolean) => void) | undefined {
  const nativeId = metadata.providerSessionThread?.nativeSessionId;
  // A chat without a native ID never got a journal.
  if (!isPiChat(metadata) || !nativeId) return undefined;
  if (!port || metadata.sessionId !== id)
    throw new Error('Pi session binding unavailable.');
  const workspacePath = metadata.workspaceId;
  return (checkOnly) =>
    port.remove({ session: id, nativeId, workspacePath }, checkOnly);
}

export function piBranchActions(
  metadata: SessionMetadata,
  id: string,
  port: PiBranches | undefined,
) {
  const execution = metadata.providerSessionExecution;
  if (!isPiChat(metadata)) return undefined;
  const workspacePath = metadata.workspaceId;
  const nativeId = metadata.providerSessionThread?.nativeSessionId;
  if (
    !port ||
    !nativeId ||
    !workspacePath ||
    metadata.sessionId !== id ||
    execution?.sessionId !== id ||
    execution.runtime !== 'provider-session' ||
    execution.providerSession.profile !== 'pi' ||
    execution.providerId !== 'ptah-pi' ||
    (metadata.providerId && metadata.providerId !== 'ptah-pi') ||
    normalizeCodexWorkspaceKey(workspacePath, process.platform) !==
      execution.workspaceId
  )
    throw new Error('Pi session binding unavailable.');
  const cwd = piWorkingDirectory(workspacePath, metadata.providerSessionThread);
  const source = { session: id, nativeId, workspacePath: cwd };
  return {
    async fork(
      store: Pick<SessionMetadataStore, 'updateProviderSessionExecution'>,
      params: SessionForkParams,
    ) {
      const newSessionId = SessionId.from(randomUUID());
      const branch = piAction(() =>
        port.fork(
          source,
          newSessionId,
          params.upToMessageId === undefined
            ? undefined
            : { messageId: params.upToMessageId, hint: params.anchorHint },
        ),
      );
      try {
        await store.updateProviderSessionExecution(
          newSessionId,
          (current) => {
            if (current) throw new Error('Pi session already exists.');
            return {
              ...execution,
              sessionId: newSessionId,
              workspaceId: workspacePath,
            };
          },
          () => ({
            nativeSessionId: branch.nativeId,
            processGeneration: 1,
            ...(cwd !== workspacePath ? { piCwd: cwd } : {}),
          }),
          params.title ??
            metadata.name +
              (params.kind === 'rewind' ? ' (rewind)' : ' (fork)'),
          metadata.questionCards,
        );
        return { newSessionId };
      } catch (error) {
        branch.discard();
        throw error;
      }
    },
    rewind(params: SessionRewindParams, approvedTargets?: readonly string[]) {
      if (params.dryRun !== undefined && typeof params.dryRun !== 'boolean')
        throw new Error('Invalid dryRun flag.');
      const result = piAction(() =>
        port.rewind(
          source,
          { messageId: params.userMessageId, hint: params.anchorHint },
          params.dryRun === true,
          ...(approvedTargets ? [approvedTargets] : []),
        ),
      );
      if ('conflict' in result && result.conflict)
        throw new RpcUserError(
          result.error ?? 'Files changed since Pi edited them.',
          'PROVIDER_SESSION_RUNTIME_FAILED',
        );
      return result;
    },
  };
}
