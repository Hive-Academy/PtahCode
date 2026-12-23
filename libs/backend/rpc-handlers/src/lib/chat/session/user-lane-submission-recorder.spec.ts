import 'reflect-metadata';
import { UserLanePinRegistry, userLaneInventory } from '@ptah-extension/lane-routing';
import { UserLaneSubmissionRecorder } from './user-lane-submission-recorder';

describe('UserLaneSubmissionRecorder', () => {
  it('drops the earlier permission and logs a warning when a message cannot be recorded', () => {
    const registry = new UserLanePinRegistry();
    const getConfiguration = jest.fn().mockReturnValueOnce([]).mockImplementationOnce(() => {
      throw new TypeError('secret detail');
    });
    const warn = jest.fn();
    const recorder = new UserLaneSubmissionRecorder(registry, { getConfiguration }, { warn });
    const verify = () => registry.verify(['tab'], { id: 'codex', cli: 'codex' }, userLaneInventory([]));

    recorder.note({ tabId: 'tab', text: 'use Codex' });
    expect(verify()).toBe('named');

    expect(recorder.note({ tabId: 'tab', text: 'use Codex again' })).toBeUndefined();
    expect(verify()).not.toBe('named');
    expect(warn).toHaveBeenCalledWith(expect.any(String), { errorName: 'TypeError' });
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
      recorder.noteChat(message);
      expect(noteUserMessage).toHaveBeenCalledTimes(1);
      expect(noteUserMessage).toHaveBeenCalledWith({
        tabId: 'tab',
        sessionId: 'session',
      });

      recorder.noteChat({ ...message, clientMessageId: 'm2' });
      expect(noteUserMessage).toHaveBeenCalledTimes(2);

      // The send failed, so the retry with the same id is the first delivery.
      first?.undo();
      recorder.noteChat(message);
      expect(noteUserMessage).toHaveBeenCalledTimes(3);
    });

    it('ignores a generated message', () => {
      const { recorder, noteUserMessage } = makeRecorder();
      recorder.noteChat({ tabId: 'tab', prompt: 'go', origin: 'generated' });
      expect(noteUserMessage).not.toHaveBeenCalled();
    });

    it('does not name the old session of a reused tab', () => {
      const { recorder, noteUserMessage } = makeRecorder(
        new UserLanePinRegistry(),
      );
      recorder.note({ tabId: 'tab', sessionId: 'old', text: 'one' });
      recorder.note({ tabId: 'tab', text: 'first message of a new chat' });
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

      expect(recorder.note({ tabId: 'tab', text: 'use Codex' })).toBeDefined();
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
  });
});
