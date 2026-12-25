import type { CommandCenterStore } from '../model/command-center.store';
import type { CommandCenterSessionCoordinator } from '../model/session-coordinator';
import type {
  VoiceLoopOptions,
  VoiceSurfacePort,
} from '@ptah-extension/live-voice';

/** The Command Center as a voice surface: its store holds the state, its coordinator the send lock. */
export function commandCenterVoiceSurface(
  store: CommandCenterStore,
  coordinator: CommandCenterSessionCoordinator,
  options: VoiceLoopOptions &
    Pick<
      VoiceSurfacePort,
      | 'beforeOpenCapture'
      | 'beforeSendClip'
      | 'beforeSynthesis'
      | 'isStillOwner'
      | 'onStartAbandoned'
    >,
): VoiceSurfacePort {
  return {
    ...options,
    state: store,
    holdSends: () => coordinator.startVoice(),
    releaseSends: () => coordinator.stopVoiceLocally(),
  };
}
