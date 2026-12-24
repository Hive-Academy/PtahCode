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
});
