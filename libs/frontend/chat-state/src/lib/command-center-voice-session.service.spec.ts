import { CommandCenterVoiceSessionService } from './command-center-voice-session.service';

describe('CommandCenterVoiceSessionService', () => {
  it('tracks roots independently and clears only the requested root', () => {
    const sessions = new CommandCenterVoiceSessionService();
    sessions.activate('root-a');
    sessions.activate('root-b');
    sessions.deactivate('root-a');

    expect(sessions.isActive('root-a')).toBe(false);
    expect(sessions.isActive('root-b')).toBe(true);
    expect(new CommandCenterVoiceSessionService().isActive('root-b')).toBe(
      false,
    );
  });

  it('publishes and clears voice presence', () => {
    const sessions = new CommandCenterVoiceSessionService();
    const presence = { state: 'listening', micOpen: true, muted: false } as const;
    expect(sessions.presence()).toBeNull();
    sessions.publishPresence(presence);
    expect(sessions.presence()).toEqual(presence);
    sessions.publishPresence(null);
    expect(sessions.presence()).toBeNull();
  });

  it('delegates only while controls are registered', () => {
    const sessions = new CommandCenterVoiceSessionService();
    sessions.stop();
    sessions.toggleMute();
    const controls = { stop: jest.fn(), toggleMute: jest.fn() };
    const unregister = sessions.registerControls(controls);
    sessions.stop();
    sessions.toggleMute();
    unregister();
    sessions.stop();
    sessions.toggleMute();
    expect(controls.stop).toHaveBeenCalledTimes(1);
    expect(controls.toggleMute).toHaveBeenCalledTimes(1);
  });
});
