import 'reflect-metadata';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { Logger } from '@ptah-extension/vscode-core';
import { SessionId } from '@ptah-extension/shared';
import {
  CodexChatSessionControls,
  type TrackedSession,
} from './codex-chat-session-controls';
import { CodexChatAdapterError } from './codex-chat-adapter-error';

describe('CodexChatSessionControls.close', () => {
  it.each(['endTurn', 'dispose'] as const)(
    'releases the lease exactly once when sink.%s re-enters endSession',
    async (hook) => {
      const id = SessionId.from('77777777-7777-4777-8777-777777777777');
      const release = jest.fn();
      const releasePageQuestions = jest.fn();
      const contextClose = jest.fn(async () => undefined);
      const scopeDispose = jest.fn(async () => undefined);
      const endTurn = jest.fn();
      const dispose = jest.fn();
      // Only lifecycle members are needed by this isolated controls fixture.
      const session = {
        id,
        turnId: 'turn',
        busy: true,
        blocked: true,
        abort: new AbortController(),
        sink: { endTurn, dispose },
        context: { close: contextClose },
        scope: { dispose: scopeDispose },
        lease: { release },
        releasePageQuestions,
      } as unknown as TrackedSession;
      const sessions = new Map([[id, session]]);
      const closed = jest.fn();
      const failure = jest.fn(() => new CodexChatAdapterError('runtime-failed', 'close'));
      const unused = (): never => { throw new Error('Unexpected controls call'); };
      const controls: CodexChatSessionControls = new CodexChatSessionControls({
        sessions,
        opening: new Map(),
        ports: {
          sessions: { opened: unused, closed },
          callbacks: unused,
          publish: unused,
          logger: Object.assign(Object.create(Logger.prototype), createMockLogger()),
        },
        session: () => session,
        unsupported: unused,
        failure,
        safe: async (_operation, action) => action(),
        close: (value) => controls.close(value),
        interruptCurrentTurn: unused,
        compactionStart: () => undefined,
      });
      const hookMock = hook === 'endTurn' ? endTurn : dispose;
      hookMock.mockImplementationOnce(() => {
        controls.endSession(id);
      });

      const closing = controls.close(session);
      expect(controls.close(session)).toBe(closing);
      await closing;
      // Also drain any teardown mistakenly started by the re-entrant call.
      await session.closing;
      expect(hookMock).toHaveBeenCalledTimes(1);
      expect(contextClose).toHaveBeenCalledTimes(1);
      expect(scopeDispose).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
      expect(releasePageQuestions).toHaveBeenCalledTimes(1);
      expect(closed).toHaveBeenCalledTimes(1);
      expect(failure).not.toHaveBeenCalled();
      expect(sessions.has(id)).toBe(false);
    },
  );
});
