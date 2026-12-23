import { CodexRuntimeCompositionError } from './codex-runtime-composition-error';
import {
  sessionQuestionCards,
  type SessionMetadataStore,
} from '../session-metadata-store';
import type { CodexChatMetadataPort } from '../codex-app-server/codex-chat-adapter';

/** Pass the initialized lookup as the writer so persistence also updates routing. */
export function createCodexChatMetadataPort(
  store: Pick<SessionMetadataStore, 'updateCodexExecution' | 'incrementCodexMessageCount'>,
  usageStore?: Pick<
    SessionMetadataStore,
    'get' | 'updateCodexUsageCheckpoint' | 'updateCodexTurnDuration'
  > & { save?: SessionMetadataStore['save'] },
): CodexChatMetadataPort {
  return {
    ...(usageStore ? {
      readQuestionCards: async (sessionId) =>
        sessionQuestionCards(await usageStore.get(sessionId)),
      readUsage: async (sessionId) => {
        const row = await usageStore.get(sessionId);
        return {
          checkpoint: row?.codexUsageCheckpoint,
          duration: row?.codexTurnDuration,
          messageCount: row?.codexMessageCount ?? 0,
        };
      },
      persistUsage: (sessionId, checkpoint, duration, attribution) =>
        usageStore.updateCodexUsageCheckpoint(
          sessionId,
          checkpoint,
          duration,
          attribution,
        ),
      persistDuration: (sessionId, duration) =>
        usageStore.updateCodexTurnDuration(sessionId, duration),
    } satisfies Pick<
      CodexChatMetadataPort,
      'readQuestionCards' | 'readUsage' | 'persistUsage' | 'persistDuration'
    > : {}),
    completedTurn: (sessionId) => store.incrementCodexMessageCount(sessionId),
    save: async (sessionId, identity, title, questionCards) => {
      if (sessionId !== identity.threadId) {
        throw new CodexRuntimeCompositionError('session-thread-mismatch');
      }
      await store.updateCodexExecution(sessionId, () => ({
        version: 1,
        runtime: 'codex-app-server',
        sessionId,
        providerId: identity.providerId,
        workspaceId: identity.workspaceId,
        codex: { normalizedHome: identity.normalizedHome },
      }), undefined, title);
      if (questionCards === 'page' && usageStore?.save) {
        const row = await usageStore.get(sessionId);
        if (row && sessionQuestionCards(row) !== 'page') {
          await usageStore.save({ ...row, questionCards: 'page' });
        }
      }
    },
  };
}
