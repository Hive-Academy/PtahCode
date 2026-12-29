import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, ClockService } from '@ptah-extension/core';
import {
  VoiceInputService,
  MEDIA_RECORDER_FACTORY,
  type MediaRecorderFactory,
} from './voice-input.service';

const noop = () => undefined;
const toLocal = async () => ({
  valid: () => true,
  providerId: 'local' as const,
});

class FakeMediaStreamTrack {
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}

class FakeMediaStream {
  tracks: FakeMediaStreamTrack[];
  constructor(count = 1) {
    this.tracks = Array.from(
      { length: count },
      () => new FakeMediaStreamTrack(),
    );
  }
  getTracks(): FakeMediaStreamTrack[] {
    return this.tracks;
  }
}

class FakeMediaRecorder {
  state: 'inactive' | 'recording' = 'inactive';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;

  start(): void {
    this.state = 'recording';
  }

  stop(): void {
    this.state = 'inactive';
    this.ondataavailable?.({
      data: new Blob(['audio-bytes'], { type: 'audio/webm' }),
    });
    this.onstop?.();
  }

  emitError(): void {
    this.onerror?.();
  }
}

describe('VoiceInputService', () => {
  let service: VoiceInputService;
  let rpcCall: jest.Mock;
  let lastRecorder: FakeMediaRecorder;
  let lastStream: FakeMediaStream;
  let getUserMedia: jest.Mock;
  const now = signal(0);
  const releaseClock = jest.fn();
  const acquireClock = jest.fn(() => releaseClock);

  function configure(
    factoryOverrides: Partial<MediaRecorderFactory> = {},
  ): void {
    lastStream = new FakeMediaStream(2);
    now.set(100_000);
    releaseClock.mockClear();
    acquireClock.mockClear();
    getUserMedia = jest.fn().mockResolvedValue(lastStream);
    rpcCall = jest.fn().mockResolvedValue({
      success: true,
      data: { ok: true, transcript: 'hello world' },
    });

    const factory: MediaRecorderFactory = {
      getUserMedia,
      createRecorder: () => {
        lastRecorder = new FakeMediaRecorder();
        return lastRecorder as unknown as MediaRecorder;
      },
      isTypeSupported: (mimeType: string) =>
        mimeType === 'audio/webm;codecs=opus',
      ...factoryOverrides,
    };

    TestBed.configureTestingModule({
      providers: [
        VoiceInputService,
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        { provide: ClockService, useValue: { now, acquire: acquireClock } },
        { provide: MEDIA_RECORDER_FACTORY, useValue: factory },
      ],
    });

    service = TestBed.inject(VoiceInputService);
  }

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('starts idle', () => {
    configure();
    expect(service.state()).toBe('idle');
    expect(service.isRecording()).toBe(false);
  });

  it('derives elapsed seconds from the shared clock and releases it on stop', async () => {
    configure();
    await service.startRecording(noop);
    expect(acquireClock).toHaveBeenCalledTimes(1);
    now.set(103_250);
    expect(service.elapsedSeconds()).toBe(3);
    await service.stopRecording(toLocal);
    expect(service.elapsedSeconds()).toBe(3);
    expect(releaseClock).toHaveBeenCalledTimes(1);
  });

  it('record -> stop -> transcribe happy path returns transcript', async () => {
    configure();
    await service.startRecording(noop);
    expect(service.state()).toBe('recording');

    const result = await service.stopRecording(toLocal);

    expect(result).toEqual({ ok: true, transcript: 'hello world' });
    expect(service.state()).toBe('idle');
    expect(rpcCall).toHaveBeenCalledWith(
      'voice:transcribe',
      expect.objectContaining({ mimeType: 'audio/webm;codecs=opus' }),
      expect.objectContaining({ timeout: 300_000 }),
    );
  });

  it('keeps the audio when a second stop arrives before the recorder ends', async () => {
    configure();
    await service.startRecording(noop);
    const stop = jest
      .spyOn(lastRecorder, 'stop')
      .mockImplementation(() => undefined);

    const first = service.stopRecording(toLocal);
    expect(service.isRecording()).toBe(false);
    expect(service.isTranscribing()).toBe(true);
    expect(await service.stopRecording(toLocal)).toBeNull();

    lastRecorder.ondataavailable?.({ data: new Blob(['last words']) });
    lastRecorder.onstop?.();
    expect(await first).toEqual({ ok: true, transcript: 'hello world' });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(rpcCall).toHaveBeenCalledTimes(1);
    expect(service.state()).toBe('idle');
  });

  it('sends the words when a disconnected microphone already ended the recorder', async () => {
    configure();
    await service.startRecording(noop);
    lastRecorder.stop();
    const stop = jest
      .spyOn(lastRecorder, 'stop')
      .mockImplementation(() => undefined);

    expect(await service.stopRecording(toLocal)).toEqual({
      ok: true,
      transcript: 'hello world',
    });
    expect(stop).not.toHaveBeenCalled();
    expect(service.state()).toBe('idle');
  });

  it('leaves the stop at the time limit to the caller that asks for it', async () => {
    jest.useFakeTimers();
    try {
      configure();
      const onLimit = jest.fn();
      await service.startRecording(onLimit);
      jest.advanceTimersByTime(120_000);
      expect(onLimit).toHaveBeenCalledTimes(1);
      expect(service.isRecording()).toBe(true);
      expect(rpcCall).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('asks again when the provider changed after the approval', async () => {
    configure();
    rpcCall.mockResolvedValueOnce({
      success: true,
      data: { ok: false, code: 'VOICE_PROVIDER_CHANGED', error: 'changed' },
    });
    const ask = jest
      .fn()
      .mockResolvedValueOnce({ valid: () => true, providerId: 'local' })
      .mockResolvedValueOnce('declined');
    await service.startRecording(noop);
    const result = await service.stopRecording(ask);
    expect(result).toEqual({
      ok: false,
      error: 'The recording was not sent for transcription.',
    });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(rpcCall).toHaveBeenCalledTimes(1);
    expect(rpcCall.mock.calls[0][1]).toMatchObject({
      expectedProviderId: 'local',
    });
  });

  it.each([
    ['declined', 'The recording was not sent for transcription.'],
    [
      'unknown',
      'Could not read the voice settings. The recording was not sent.',
    ],
    [
      'cancelled',
      'The recording was not sent, because this composer is no longer in use.',
    ],
  ] as const)(
    'uploads nothing when consent returns %s',
    async (answer, error) => {
      configure();
      await service.startRecording(noop);
      const result = await service.stopRecording(async () => answer);
      expect(result).toEqual({ ok: false, error });
      expect(service.state()).toBe('idle');
      expect(rpcCall).not.toHaveBeenCalled();
    },
  );

  it('stops all media stream tracks after stop', async () => {
    configure();
    await service.startRecording(noop);
    await service.stopRecording(toLocal);

    expect(lastStream.getTracks().every((t) => t.stopped)).toBe(true);
  });

  it('surfaces an error and releases tracks when getUserMedia rejects', async () => {
    configure({
      getUserMedia: jest.fn().mockRejectedValue(new Error('Permission denied')),
    });

    await service.startRecording(noop);

    expect(service.state()).toBe('idle');
    expect(service.error()).toBe('Permission denied');
  });

  it('returns ok:false when RPC reports failure', async () => {
    configure();
    rpcCall.mockResolvedValue({
      success: true,
      data: { ok: false, error: 'whisper unavailable' },
    });

    await service.startRecording(noop);
    const result = await service.stopRecording(toLocal);

    expect(result).toEqual({ ok: false, error: 'whisper unavailable' });
    expect(service.error()).toBe('whisper unavailable');
    expect(service.state()).toBe('idle');
  });

  it('returns ok:false when RPC transport fails', async () => {
    configure();
    rpcCall.mockResolvedValue({ success: false, error: 'timeout' });

    await service.startRecording(noop);
    const result = await service.stopRecording(toLocal);

    expect(result?.ok).toBe(false);
    expect(result?.error).toBe('timeout');
  });

  it('falls back to audio/webm when opus is unsupported', async () => {
    configure({ isTypeSupported: (mt: string) => mt === 'audio/webm' });

    await service.startRecording(noop);
    await service.stopRecording(toLocal);

    expect(rpcCall).toHaveBeenCalledWith(
      'voice:transcribe',
      expect.objectContaining({ mimeType: 'audio/webm' }),
      expect.objectContaining({ timeout: 300_000 }),
    );
  });

  it('cancelRecording stops tracks and resets state', async () => {
    configure();
    await service.startRecording(noop);

    service.cancelRecording();

    expect(service.state()).toBe('idle');
    expect(lastStream.getTracks().every((t) => t.stopped)).toBe(true);
  });
});
