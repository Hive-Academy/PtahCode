import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAPTURE_PRE_ROLL_MS, CaptureError, PcmCapture } from './pcm-capture';

describe('PcmCapture', () => {
  it('keeps CAPTURE_PRE_ROLL_MS equal to the worklet ring buffer size (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up)', () => {
    const worklet = readFileSync(
      join(__dirname, '../../assets/pcm-capture.worklet.js'),
      'utf8',
    );
    const match = /sampleRate \* ([0-9.]+)/.exec(worklet);
    expect(match).not.toBeNull();
    const workletPreRollSeconds = Number(match![1]);
    expect(CAPTURE_PRE_ROLL_MS).toBe(workletPreRollSeconds * 1000);
  });

  it('requests the microphone processing constraints and classifies denial', async () => {
    const getUserMedia = jest
      .fn()
      .mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    const capture = new PcmCapture(jest.fn(), jest.fn(), {
      getUserMedia,
      audioContext: jest.fn(),
    });
    await expect(capture.start()).rejects.toEqual(new CaptureError('denied'));
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  });

  it('does not request a second stream after start is already active', async () => {
    const stream = Object.assign(Object.create(null) as MediaStream, {
      getTracks: () => [],
    });
    const getUserMedia = jest.fn().mockResolvedValue(stream);
    const context = {
      audioWorklet: { addModule: jest.fn().mockResolvedValue(undefined) },
      createMediaStreamSource: () => ({
        connect: jest.fn(),
        disconnect: jest.fn(),
      }),
      destination: {},
      sampleRate: 48000,
      close: jest.fn().mockResolvedValue(undefined),
    };
    const original = globalThis.AudioWorkletNode;
    const node = {
      port: { onmessage: null, postMessage: jest.fn(), close: jest.fn() },
      connect: jest.fn(),
      disconnect: jest.fn(),
    };
    Object.defineProperty(globalThis, 'AudioWorkletNode', {
      configurable: true,
      value: jest.fn(() => node),
    });
    try {
      const capture = new PcmCapture(jest.fn(), jest.fn(), {
        getUserMedia,
        audioContext: () =>
          Object.assign(Object.create(null) as AudioContext, context),
      });
      await capture.start();
      await capture.start();
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(context.audioWorklet.addModule).toHaveBeenCalledWith(
        new URL('assets/live-voice/pcm-capture.worklet.js', document.baseURI)
          .href,
      );
      await capture.stop();
      expect(context.close).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(globalThis, 'AudioWorkletNode', {
        configurable: true,
        value: original,
      });
    }
  });

  it('classifies a packaged worklet load failure and releases the microphone', async () => {
    const stopTrack = jest.fn();
    const addModule = jest
      .fn()
      .mockRejectedValue(new DOMException('Load failed', 'AbortError'));
    const close = jest.fn().mockResolvedValue(undefined);
    const capture = new PcmCapture(jest.fn(), jest.fn(), {
      getUserMedia: async () =>
        Object.assign(Object.create(null) as MediaStream, {
          getTracks: () => [{ stop: stopTrack }],
        }),
      audioContext: () =>
        Object.assign(Object.create(null) as AudioContext, {
          audioWorklet: { addModule },
          close,
        }),
    });

    await expect(capture.start()).rejects.toEqual(new CaptureError('worklet'));
    expect(addModule).toHaveBeenCalledWith(
      new URL('assets/live-voice/pcm-capture.worklet.js', document.baseURI)
        .href,
    );
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('ignores tail samples from a discarded utterance and emits a null clip', async () => {
    const originalNode = globalThis.AudioWorkletNode;
    const port: {
      onmessage:
        | ((
            event: MessageEvent<{
              kind: string;
              id: number;
              samples?: Float32Array;
            }>,
          ) => void)
        | null;
      postMessage: jest.Mock;
      close: jest.Mock;
    } = {
      onmessage: null,
      postMessage: jest.fn(),
      close: jest.fn(),
    };
    Object.defineProperty(globalThis, 'AudioWorkletNode', {
      configurable: true,
      value: jest.fn(() => ({
        port,
        connect: jest.fn(),
        disconnect: jest.fn(),
      })),
    });
    const onClip = jest.fn();
    const capture = new PcmCapture(jest.fn(), onClip, {
      getUserMedia: async () =>
        Object.assign(Object.create(null) as MediaStream, {
          getTracks: () => [],
        }),
      audioContext: () =>
        Object.assign(Object.create(null) as AudioContext, {
          audioWorklet: { addModule: async () => undefined },
          createMediaStreamSource: () => ({
            connect: jest.fn(),
            disconnect: jest.fn(),
          }),
          destination: {},
          sampleRate: 48000,
          close: async () => undefined,
        }),
    });
    try {
      await capture.start();
      capture.beginUtterance();
      const id = port.postMessage.mock.calls[0][0].id as number;
      capture.discardUtterance();
      port.onmessage?.({
        data: { kind: 'samples', id, samples: new Float32Array(128) },
      } as MessageEvent<{ kind: string; id: number; samples?: Float32Array }>);
      port.onmessage?.({ data: { kind: 'end', id } } as MessageEvent<{
        kind: string;
        id: number;
        samples?: Float32Array;
      }>);
      expect(onClip).toHaveBeenCalledTimes(1);
      expect(onClip).toHaveBeenCalledWith(null);
      await capture.stop();
    } finally {
      Object.defineProperty(globalThis, 'AudioWorkletNode', {
        configurable: true,
        value: originalNode,
      });
    }
  });

  it('does not report the discard of an older utterance to a newer one', async () => {
    const originalNode = globalThis.AudioWorkletNode;
    type Message = { kind: string; id: number; samples?: Float32Array };
    const port: {
      onmessage: ((event: MessageEvent<Message>) => void) | null;
      postMessage: jest.Mock;
      close: jest.Mock;
    } = { onmessage: null, postMessage: jest.fn(), close: jest.fn() };
    Object.defineProperty(globalThis, 'AudioWorkletNode', {
      configurable: true,
      value: jest.fn(() => ({
        port,
        connect: jest.fn(),
        disconnect: jest.fn(),
      })),
    });
    const onClip = jest.fn();
    const capture = new PcmCapture(jest.fn(), onClip, {
      getUserMedia: async () =>
        Object.assign(Object.create(null) as MediaStream, {
          getTracks: () => [],
        }),
      audioContext: () =>
        Object.assign(Object.create(null) as AudioContext, {
          audioWorklet: { addModule: async () => undefined },
          createMediaStreamSource: () => ({
            connect: jest.fn(),
            disconnect: jest.fn(),
          }),
          destination: {},
          sampleRate: 48000,
          close: async () => undefined,
        }),
    });
    const send = (data: Message): void =>
      port.onmessage?.({ data } as MessageEvent<Message>);
    try {
      await capture.start();
      capture.beginUtterance();
      const first = port.postMessage.mock.calls[0][0].id as number;
      capture.discardUtterance();
      // A new utterance starts before the worklet answers for the old one.
      capture.beginUtterance();
      const second = port.postMessage.mock.calls[2][0].id as number;
      send({ kind: 'end', id: first });
      expect(onClip).not.toHaveBeenCalled();
      send({ kind: 'samples', id: second, samples: new Float32Array(128) });
      send({ kind: 'end', id: second });
      expect(onClip).toHaveBeenCalledTimes(1);
      expect(onClip.mock.calls[0][0]).not.toBeNull();
      await capture.stop();
    } finally {
      Object.defineProperty(globalThis, 'AudioWorkletNode', {
        configurable: true,
        value: originalNode,
      });
    }
  });

  it('reports a device that ends its own stream', async () => {
    const track = { stop: jest.fn(), onended: null as (() => void) | null };
    const onLost = jest.fn();
    const capture = new PcmCapture(
      jest.fn(),
      jest.fn(),
      {
        getUserMedia: async () =>
          Object.assign(Object.create(null) as MediaStream, {
            getTracks: () => [track],
          }),
        audioContext: () =>
          Object.assign(Object.create(null) as AudioContext, {
            audioWorklet: {
              addModule: async () => {
                track.onended?.();
                throw new Error('gone');
              },
            },
            close: async () => undefined,
          }),
      },
      onLost,
    );
    await expect(capture.start()).rejects.toBeInstanceOf(CaptureError);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(track.stop).toHaveBeenCalled();
  });

  it('snapshots the open utterance without clearing buffered chunks', async () => {
    const originalNode = globalThis.AudioWorkletNode;
    const port: {
      onmessage:
        | ((
            event: MessageEvent<{
              kind: string;
              id: number;
              samples?: Float32Array;
            }>,
          ) => void)
        | null;
      postMessage: jest.Mock;
      close: jest.Mock;
    } = {
      onmessage: null,
      postMessage: jest.fn(),
      close: jest.fn(),
    };
    Object.defineProperty(globalThis, 'AudioWorkletNode', {
      configurable: true,
      value: jest.fn(() => ({
        port,
        connect: jest.fn(),
        disconnect: jest.fn(),
      })),
    });
    const onClip = jest.fn();
    const capture = new PcmCapture(jest.fn(), onClip, {
      getUserMedia: async () =>
        Object.assign(Object.create(null) as MediaStream, {
          getTracks: () => [],
        }),
      audioContext: () =>
        Object.assign(Object.create(null) as AudioContext, {
          audioWorklet: { addModule: async () => undefined },
          createMediaStreamSource: () => ({
            connect: jest.fn(),
            disconnect: jest.fn(),
          }),
          destination: {},
          sampleRate: 48000,
          close: async () => undefined,
        }),
    });
    try {
      await capture.start();
      capture.beginUtterance();
      const id = port.postMessage.mock.calls[0][0].id as number;
      expect(capture.snapshot()).toBeNull();

      port.onmessage?.({
        data: {
          kind: 'samples',
          id,
          samples: new Float32Array(100).fill(0.25),
        },
      } as MessageEvent<{ kind: string; id: number; samples?: Float32Array }>);

      const snap = capture.snapshot();
      if (!snap) throw new Error('expected snapshot');
      expect(snap.mimeType).toBe('audio/wav');
      expect(onClip).not.toHaveBeenCalled();

      // Appending more audio and ending still encodes all chunks from the start.
      port.onmessage?.({
        data: { kind: 'samples', id, samples: new Float32Array(100).fill(0.5) },
      } as MessageEvent<{ kind: string; id: number; samples?: Float32Array }>);
      port.onmessage?.({
        data: { kind: 'end', id },
      } as MessageEvent<{ kind: string; id: number; samples?: Float32Array }>);

      expect(onClip).toHaveBeenCalledTimes(1);
      const finalClip = onClip.mock.calls[0][0] as { audioBase64: string };
      expect(atob(finalClip.audioBase64).length).toBe(44 + 200 * 2);
      expect(atob(snap.audioBase64).length).toBe(44 + 100 * 2);
      await capture.stop();
    } finally {
      Object.defineProperty(globalThis, 'AudioWorkletNode', {
        configurable: true,
        value: originalNode,
      });
    }
  });
});
