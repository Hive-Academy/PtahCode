import { signal, type Signal } from '@angular/core';
import type { TerminalTurnPulse } from '@ptah-extension/chat-state';
import { PcmCapture } from '@ptah-extension/live-voice';
import type { ChatVoiceSession } from '../chat-voice-session';

/** Speech provider config of a machine with both engines ready, or neither. */
export function voiceProviderConfig(
  ready = true,
  stt: 'local' | 'elevenlabs' = 'local',
  tts: 'local' | 'elevenlabs' = 'local',
) {
  return {
    success: true,
    data: {
      ok: true,
      config: {
        sttProvider: stt,
        ttsProvider: tts,
        local: { sttDownloaded: ready, ttsDownloaded: ready },
        elevenlabs: {
          apiKeyConfigured: stt === 'elevenlabs' || tts === 'elevenlabs',
        },
      },
    },
  };
}

/** Transcriptions resolve by hand; synthesis and provider checks answer at once. */
export function voiceRpc() {
  const transcriptions: ((text: string | null) => void)[] = [];
  const state = {
    ready: true,
    stt: 'local' as 'local' | 'elevenlabs',
    tts: 'local' as 'local' | 'elevenlabs',
    beforeUpload: undefined as (() => void) | undefined,
  };
  const call = jest.fn(
    async (
      method: string,
      params?: { expectedProviderId?: string },
    ): Promise<unknown> => {
      // A remote client can change the provider just before the upload.
      if (method === 'voice:transcribe') state.beforeUpload?.();
      if (
        method === 'voice:transcribe' &&
        params?.expectedProviderId !== state.stt
      )
        return {
          success: true,
          data: { ok: false, code: 'VOICE_PROVIDER_CHANGED', error: 'changed' },
        };
      if (method === 'voice:getProviderConfig')
        return voiceProviderConfig(state.ready, state.stt, state.tts);
      if (method === 'voice:transcribe')
        return new Promise((resolve) =>
          transcriptions.push((transcript) =>
            resolve(
              transcript === null
                ? { success: false }
                : { success: true, data: { ok: true, transcript } },
            ),
          ),
        );
      if (
        method === 'voice:synthesize' &&
        params?.expectedProviderId !== state.tts
      )
        return {
          success: true,
          data: { ok: false, code: 'VOICE_PROVIDER_CHANGED', error: 'changed' },
        };
      if (method === 'voice:synthesize')
        return {
          success: true,
          data: { ok: true, audioBase64: btoa('x'), mimeType: 'audio/mpeg' },
        };
      return { success: false, isSuccess: () => false, data: null };
    },
  );
  return { call, transcriptions, state };
}

/** Browser capture and playback without a device. */
export function stubVoiceDevices(): { start: jest.SpyInstance } {
  const start = jest
    .spyOn(PcmCapture.prototype, 'start')
    .mockResolvedValue(undefined);
  jest.spyOn(PcmCapture.prototype, 'stop').mockResolvedValue(undefined);
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  jest
    .spyOn(HTMLMediaElement.prototype, 'pause')
    .mockImplementation(() => undefined);
  jest
    .spyOn(HTMLMediaElement.prototype, 'load')
    .mockImplementation(() => undefined);
  URL.createObjectURL ??= () => 'blob:voice';
  URL.revokeObjectURL ??= () => undefined;
  return { start };
}

/** The microphone closes one utterance and sends it; its transcript is still open. */
export async function speakClip(session: ChatVoiceSession): Promise<void> {
  const loop = session.loop as unknown as {
    onClip(clip: { audioBase64: string; mimeType: string }): Promise<void>;
  };
  void loop.onClip({ audioBase64: 'clip', mimeType: 'audio/wav' });
  // The consent check runs before the clip leaves.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Speech, then silence, through the real voice detection. Ends when the audio
 * of the still open utterance is in transcription; the test mocks its snapshot.
 */
export async function speakThenPause(
  session: ChatVoiceSession,
  rpc: ReturnType<typeof voiceRpc>,
): Promise<void> {
  const loop = session.loop as unknown as {
    onFrame(samples: Float32Array, timeMs: number): void;
  };
  const pauseAt = performance.now();
  for (let ms = 1_000; ms > 0; ms -= 20)
    loop.onFrame(new Float32Array(128).fill(0.1), pauseAt - ms);
  loop.onFrame(new Float32Array(128), pauseAt);
  const before = rpc.transcriptions.length;
  for (let tries = 0; rpc.transcriptions.length === before; tries++) {
    if (tries === 100) throw new Error('the pause was not transcribed');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export interface VoiceTab {
  id: string;
  status: string;
  claudeSessionId?: string;
  lastTerminalReason?: string;
  delegateFirst?: boolean;
  providerId?: string;
  messages?: { id: string; role: string; streamingState?: unknown }[];
  /** The flat events of the turn that streams. */
  streamingState?: unknown;
}

export function voiceTabs(initial: VoiceTab[]) {
  const tabs = signal(initial);
  const pulses = signal<ReadonlyMap<string, TerminalTurnPulse>>(new Map());
  const closed = new Set<(event: { tabId: string }) => void>();
  const removedWorkspace = signal<{ path: string; seq: number } | null>(null);
  const backgroundRevision = signal(0);
  let seq = 0;
  return {
    tabs,
    lastTerminalPulseByTab: pulses as Signal<
      ReadonlyMap<string, TerminalTurnPulse>
    >,
    isTabStreaming: jest.fn(() => false),
    findTabByIdAcrossWorkspaces: jest.fn((id: string) => {
      const tab = tabs().find((entry) => entry.id === id);
      return tab
        ? { tab: { messages: [], ...tab }, workspacePath: '/ws' }
        : null;
    }),
    onTabClosed: jest.fn((listener: (event: { tabId: string }) => void) => {
      closed.add(listener);
      return () => closed.delete(listener);
    }),
    removedWorkspace$: removedWorkspace.asReadonly(),
    backgroundTabsRevision: backgroundRevision.asReadonly(),
    /** A background-workspace stream mutated its tab state in place. */
    bumpBackground(): void {
      backgroundRevision.update((revision) => revision + 1);
    },
    /** The workspace goes, and its tabs with it; no close event is sent. */
    removeWorkspace(tabIds: string[]): void {
      tabs.update((all) => all.filter((tab) => !tabIds.includes(tab.id)));
      removedWorkspace.set({ path: '/ws', seq: ++seq });
    },
    close(tabId: string): void {
      closed.forEach((listener) => listener({ tabId }));
    },
    finishTurn(
      tabId: string,
      reply: string,
      extra: Partial<TerminalTurnPulse> = {},
    ): void {
      const pulse = {
        seq: ++seq,
        tabId,
        classification: 'success',
        terminalReason: null,
        lastAssistantMessage: reply,
        ...extra,
      } as TerminalTurnPulse;
      pulses.update((map) => new Map(map).set(tabId, pulse));
    },
  };
}
