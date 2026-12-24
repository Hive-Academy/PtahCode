import { container } from 'tsyringe';
import {
  LANE_ROUTING_TOKENS,
  UserLanePinRegistry,
  userLaneInventory,
} from '@ptah-extension/lane-routing';
import { UserLaneSubmissionRecorder } from '../lib/chat/session/user-lane-submission-recorder';

export function createPinFixture() {
  const scope = container.createChildContainer();
  const registry = new UserLanePinRegistry();
  const inventory = userLaneInventory([]);
  scope.registerInstance(LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY, registry);
  return {
    scope,
    registry,
    recorder: scope.resolve(UserLaneSubmissionRecorder),
    verify(id: string, cli: 'antigravity' | 'codex') {
      return registry.verify([id], { id: cli, cli }, inventory);
    },
  };
}

export async function expectDirectSteerToPreservePin(
  owner: string,
  steer: () => Promise<unknown>,
): Promise<void> {
  const { recorder, verify } = createPinFixture();
  recorder.note({ tabId: owner, text: 'use Gemini' });
  const note = jest.spyOn(UserLanePinRegistry.prototype, 'noteUserMessage');
  const clear = jest.spyOn(UserLanePinRegistry.prototype, 'clearSession');
  try {
    await steer();
    expect(note).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(verify(owner, 'antigravity')).toBe('named');
    expect(verify(owner, 'codex')).toBe('not-named');
  } finally {
    clear.mockRestore();
    note.mockRestore();
  }
}
