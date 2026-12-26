import 'reflect-metadata';
import {
  DelegateFirstService,
  type SessionIdResolvedCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import {
  UserLanePinRegistry,
  userLaneInventory,
} from '@ptah-extension/lane-routing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { UserLaneSubmissionRecorder } from './user-lane-submission-recorder';

function makeGatedRecorder() {
  type Listener = Parameters<SessionIdResolvedCallbackRegistry['register']>[0];
  let onResolved: Listener | undefined;
  const workspace = createMockWorkspaceProvider();
  workspace.getConfiguration.mockReturnValue(true);
  const service = new DelegateFirstService(
    {
      register: (listener) => {
        onResolved = listener;
        return () => undefined;
      },
    },
    { warn: jest.fn() } as unknown as Logger,
    undefined,
    workspace,
  );
  const recorder = new UserLaneSubmissionRecorder(
    undefined,
    undefined,
    undefined,
    service,
  );
  const resolve = (sessionId: string, previousSessionId?: string) =>
    onResolved?.({
      tabId: 'tab',
      realSessionId: sessionId,
      ...(previousSessionId === undefined ? {} : { previousSessionId }),
      isNewSession: true,
      timestamp: 0,
    });
  service.begin('tab', 'child');
  resolve('old');
  const edit = (sessionId: string, file: string) =>
    service.request({ sessionId }, file, { files: [file], lines: 1 }).allow;
  expect(edit('old', 'first.ts')).toBe(true);
  expect(edit('old', 'blocked.ts')).toBe(false);
  return { recorder, resolve, edit };
}

describe('UserLaneSubmissionRecorder', () => {
  it('drops the earlier permission and logs a warning when a message cannot be recorded', () => {
    const registry = new UserLanePinRegistry();
    const getConfiguration = jest
      .fn()
      .mockReturnValueOnce([])
      .mockImplementationOnce(() => {
        throw new TypeError('secret detail');
      });
    const warn = jest.fn();
    const recorder = new UserLaneSubmissionRecorder(
      registry,
      { getConfiguration },
      { warn },
    );
    const verify = () =>
      registry.verify(
        ['tab'],
        { id: 'codex', cli: 'codex' },
        userLaneInventory([]),
      );

    recorder.note({ tabId: 'tab', text: 'use Codex' });
    expect(verify()).toBe('named');

    expect(
      recorder.note({ tabId: 'tab', text: 'use Codex again' }),
    ).toBeUndefined();
    expect(verify()).not.toBe('named');
    expect(warn).toHaveBeenCalledWith(expect.any(String), {
      errorName: 'TypeError',
    });
  });

  describe('delegate-first user messages', () => {
    const makeRecorder = (registry?: UserLanePinRegistry) => {
      const noteUserMessage = jest.fn();
      const warn = jest.fn();
      const recorder = new UserLaneSubmissionRecorder(
        registry,
        { getConfiguration: jest.fn().mockReturnValue([]) },
        { warn },
        { noteUserMessage },
      );
      return { recorder, noteUserMessage, warn };
    };

    it.each([
      ['with a lane registry', () => new UserLanePinRegistry()],
      ['without a lane registry', () => undefined],
    ])('notes each client message once %s', (_label, registry) => {
      const { recorder, noteUserMessage } = makeRecorder(registry());
      const message = {
        tabId: 'tab',
        sessionId: 'session',
        prompt: 'continue',
        clientMessageId: 'm1',
      };

      const first = recorder.noteChat(message);
      recorder.noteChat(message)?.accept?.();
      expect(noteUserMessage).not.toHaveBeenCalled();
      first?.accept?.();
      first?.accept?.();
      expect(noteUserMessage).toHaveBeenCalledTimes(1);
      expect(noteUserMessage).toHaveBeenCalledWith({
        tabId: 'tab',
        sessionId: 'session',
      });

      const second = { ...message, clientMessageId: 'm2' };
      const refused = recorder.noteChat(second);
      refused?.undo();
      refused?.accept?.();
      expect(noteUserMessage).toHaveBeenCalledTimes(1);
      recorder.noteChat(second)?.accept?.();
      expect(noteUserMessage).toHaveBeenCalledTimes(2);
      recorder.noteChat(message)?.accept?.();
      expect(noteUserMessage).toHaveBeenCalledTimes(2);
    });

    it('ignores a generated message', () => {
      const { recorder, noteUserMessage } = makeRecorder();
      recorder
        .noteChat({ tabId: 'tab', prompt: 'go', origin: 'generated' })
        ?.accept?.();
      expect(noteUserMessage).not.toHaveBeenCalled();
    });

    it('does not name the old session of a reused tab', () => {
      const { recorder, noteUserMessage } = makeRecorder(
        new UserLanePinRegistry(),
      );
      recorder
        .note({ tabId: 'tab', sessionId: 'old', text: 'one' })
        ?.accept?.();
      recorder
        .note({ tabId: 'tab', text: 'first message of a new chat' })
        ?.accept?.();
      expect(noteUserMessage).toHaveBeenLastCalledWith({
        tabId: 'tab',
        sessionId: undefined,
      });
    });

    it('still records the lanes when the service throws', () => {
      const registry = new UserLanePinRegistry();
      const { recorder, noteUserMessage, warn } = makeRecorder(registry);
      noteUserMessage.mockImplementation(() => {
        throw new TypeError('secret detail');
      });

      const submission = recorder.note({ tabId: 'tab', text: 'use Codex' });
      expect(submission).toBeDefined();
      submission?.accept?.();
      expect(
        registry.verify(
          ['tab'],
          { id: 'codex', cli: 'codex' },
          userLaneInventory([]),
        ),
      ).toBe('named');
      expect(warn).toHaveBeenCalledWith(expect.any(String), {
        errorName: 'TypeError',
      });
    });

    it('resets on acceptance even when recording a pin fails', () => {
      const registry = new UserLanePinRegistry();
      const { recorder, noteUserMessage } = makeRecorder(registry);
      jest.spyOn(registry, 'noteUserMessage').mockImplementationOnce(() => {
        throw new TypeError('pin unavailable');
      });
      recorder.noteChat({ tabId: 'tab', clientMessageId: 'm1' })?.accept?.();
      expect(noteUserMessage).toHaveBeenCalledTimes(1);
    });

    it('discards pending follow-ups on undo', () => {
      const { recorder, noteUserMessage } = makeRecorder();
      const params = {
        tabId: 'tab',
        sessionId: 'session',
        clientMessageId: 'm1',
      };
      recorder.noteChat(params, '', true)?.undo();
      recorder.settleFollowUp('session', 'm1', true);
      expect(noteUserMessage).not.toHaveBeenCalled();
    });

    it('discards a shared pending follow-up when its last call is undone', () => {
      const { recorder, edit } = makeGatedRecorder();
      const note = () =>
        recorder.note(
          {
            tabId: 'tab',
            sessionId: 'old',
            text: 'go',
            clientMessageId: 'm1',
          },
          true,
        );
      const first = note();
      const second = note();
      second?.undo();
      second?.undo();
      first?.undo();
      recorder.settleFollowUp('old', 'm1', true);
      expect(edit('old', 'second.ts')).toBe(false);
    });

    it('evicts the oldest pending follow-up when the recorder reaches its limit', () => {
      const { recorder, noteUserMessage } = makeRecorder();
      for (let id = 0; id <= 256; id++) {
        recorder.noteChat(
          { tabId: 'tab', sessionId: 'session', clientMessageId: String(id) },
          '',
          true,
        );
      }
      recorder.settleFollowUp('session', '0', true);
      expect(noteUserMessage).not.toHaveBeenCalled();
      recorder.settleFollowUp('session', '1', true);
      recorder.settleFollowUp('session', '256', true);
      expect(noteUserMessage).toHaveBeenCalledTimes(2);
    });

    it('renews the live budget when a follow-up delivers under the previous session id', () => {
      const { recorder, resolve, edit } = makeGatedRecorder();
      recorder.noteChat(
        { tabId: 'tab', sessionId: 'old', clientMessageId: 'm1' },
        '',
        true,
      );
      resolve('new', 'old');
      recorder.settleFollowUp('old', 'm1', true);
      expect(edit('new', 'second.ts')).toBe(true);
    });

    it('renews the budget once when a queued message delivers after its tab closes', () => {
      const { recorder, edit } = makeGatedRecorder();
      recorder.noteChat(
        { tabId: 'tab', sessionId: 'old', clientMessageId: 'm1' },
        '',
        true,
      );
      recorder.clear('tab');
      recorder.settleFollowUp('old', 'm1', true);
      expect(edit('old', 'second.ts')).toBe(true);
      recorder.settleFollowUp('old', 'm1', true);
      expect(edit('old', 'third.ts')).toBe(false);
    });

    it('renews the budget once when a direct message is accepted after its tab closes', () => {
      const { recorder, edit } = makeGatedRecorder();
      const submission = recorder.noteChat({
        tabId: 'tab',
        sessionId: 'old',
        clientMessageId: 'm1',
      });
      recorder.clear('tab');
      submission?.accept?.();
      expect(edit('old', 'second.ts')).toBe(true);
      submission?.accept?.();
      expect(edit('old', 'third.ts')).toBe(false);
    });
  });
});
