import {
  TtsPlaybackQueue,
  type PlaybackHandle,
  type SentencePlaybackEvent,
  type SpeechSentence,
} from './tts-playback-queue';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function sentence(
  id: number,
  key = 'reply-1',
  epoch = 0,
  text = `sentence ${id}`,
  attempt = epoch,
): SpeechSentence {
  return { id, group: { key, epoch, attempt }, text };
}

interface FakeHandle {
  url: string;
  stopped: boolean;
  end: () => void;
  error: (error: unknown) => void;
  play: ReturnType<typeof deferred<void>> | null;
}

describe('TtsPlaybackQueue', () => {
  const url = URL as typeof URL & {
    createObjectURL: jest.Mock;
    revokeObjectURL: jest.Mock;
  };
  let handles: FakeHandle[];
  let events: Array<[SentencePlaybackEvent['state'], number]>;
  let urlCount: number;
  /** When true, play() stays pending until the test settles it. */
  let deferPlay: boolean;

  beforeEach(() => {
    handles = [];
    events = [];
    urlCount = 0;
    deferPlay = false;
    url.createObjectURL = jest
      .fn()
      .mockImplementation(() => `clip-${urlCount++}`);
    url.revokeObjectURL = jest.fn();
  });

  const factory = (src: string): PlaybackHandle => {
    const fake: FakeHandle = {
      url: src,
      stopped: false,
      end: () => undefined,
      error: () => undefined,
      play: deferPlay ? deferred<void>() : null,
    };
    handles.push(fake);
    return {
      play: () => fake.play?.promise ?? Promise.resolve(),
      stop: () => {
        fake.stopped = true;
      },
      onEnded: (callback, onError) => {
        fake.end = callback;
        fake.error = onError;
      },
    };
  };

  const record = (event: SentencePlaybackEvent): void => {
    events.push([event.state, event.sentence.id]);
  };

  /** Synthesis that resolves only when the test says so, keyed by sentence id. */
  function controlledSynth() {
    const requests = new Map<number, ReturnType<typeof deferred<Blob>>>();
    const synth = jest.fn((_text: string, s: SpeechSentence) => {
      const request = deferred<Blob>();
      requests.set(s.id, request);
      return request.promise;
    });
    const resolve = async (id: number): Promise<void> => {
      requests.get(id)?.resolve(new Blob([`audio ${id}`]));
      await flush();
    };
    return { synth, requests, resolve };
  }

  const played = (): string[] => handles.map((handle) => handle.url);

  it('limits synthesis to two requests and plays in submission order', async () => {
    const { synth, resolve } = controlledSynth();
    const queue = new TtsPlaybackQueue(synth, factory);
    queue.enqueue(sentence(1));
    queue.enqueue(sentence(2));
    queue.enqueue(sentence(3));
    expect(synth).toHaveBeenCalledTimes(2);
    await resolve(2);
    expect(played()).toEqual([]);
    await resolve(1);
    expect(synth).toHaveBeenCalledTimes(3);
    expect(synth).toHaveBeenLastCalledWith(
      'sentence 3',
      sentence(3),
      expect.objectContaining({ valid: expect.any(Function) }),
    );
    expect(played()).toEqual(['clip-0']);
    handles[0].end();
    expect(played()).toEqual(['clip-0', 'clip-1']);
    expect(url.revokeObjectURL).toHaveBeenCalledWith('clip-0');
    await resolve(3);
    handles[1].end();
    expect(played()).toEqual(['clip-0', 'clip-1', 'clip-2']);
  });

  it('reports getters and sentence events across active audio and drain', async () => {
    const { synth, resolve } = controlledSynth();
    const queue = new TtsPlaybackQueue(synth, factory, undefined, record);
    expect(queue.isPlaying).toBe(false);
    expect(queue.hasPending).toBe(false);
    queue.enqueue(sentence(1));
    queue.enqueue(sentence(2));
    expect(queue.isPlaying).toBe(false);
    expect(queue.hasPending).toBe(true);
    await resolve(1);
    expect(queue.isPlaying).toBe(true);
    expect(events).toEqual([['playing', 1]]);
    handles[0].end();
    expect(queue.isPlaying).toBe(false);
    expect(queue.hasPending).toBe(true);
    await resolve(2);
    handles[1].end();
    expect(events).toEqual([
      ['playing', 1],
      ['ended', 1],
      ['playing', 2],
      ['ended', 2],
    ]);
    expect(queue.hasPending).toBe(false);
    expect(queue.isPlaying).toBe(false);
    expect(url.revokeObjectURL).toHaveBeenCalledWith('clip-1');
  });

  it('reports hasPending as false inside the final ended event', async () => {
    const seen: boolean[] = [];
    const queue: TtsPlaybackQueue = new TtsPlaybackQueue(
      async () => new Blob(['a']),
      factory,
      undefined,
      (event) => {
        if (event.state === 'ended') seen.push(queue.hasPending);
      },
    );
    queue.enqueue(sentence(1));
    await flush();
    handles[0].end();
    expect(seen).toEqual([false]);
  });

  describe('capture hold', () => {
    it('stops the current sentence, keeps it and restarts it from its start on release', async () => {
      const { synth, resolve } = controlledSynth();
      const queue = new TtsPlaybackQueue(synth, factory, undefined, record);
      queue.enqueue(sentence(1));
      queue.enqueue(sentence(2));
      await resolve(1);
      queue.setCaptureHold(true);
      expect(handles[0].stopped).toBe(true);
      expect(url.revokeObjectURL).toHaveBeenCalledWith('clip-0');
      expect(queue.isPlaying).toBe(false);
      expect(queue.hasPending).toBe(true);
      // Synthesis keeps running while held so resume is instant.
      await resolve(2);
      expect(handles).toHaveLength(1);
      queue.setCaptureHold(false);
      await flush();
      expect(synth).toHaveBeenCalledTimes(2);
      expect(played()).toEqual(['clip-0', 'clip-1']);
      expect(events).toEqual([
        ['playing', 1],
        ['held', 1],
        ['playing', 1],
      ]);
      handles[1].end();
      await flush();
      expect(events.slice(-2)).toEqual([
        ['ended', 1],
        ['playing', 2],
      ]);
    });

    it('holds newly ready audio while capturing and plays it on release', async () => {
      const { synth, resolve } = controlledSynth();
      const queue = new TtsPlaybackQueue(synth, factory, undefined, record);
      queue.setCaptureHold(true);
      queue.enqueue(sentence(1));
      expect(synth).toHaveBeenCalledTimes(1);
      await resolve(1);
      expect(handles).toHaveLength(0);
      expect(queue.hasPending).toBe(true);
      queue.setCaptureHold(false);
      await flush();
      expect(events).toEqual([['playing', 1]]);
    });

    it('ignores late play rejection and ended callbacks from the held attempt', async () => {
      deferPlay = true;
      const failure = jest.fn();
      const queue = new TtsPlaybackQueue(
        async () => new Blob(['a']),
        factory,
        failure,
        record,
      );
      queue.enqueue(sentence(1));
      queue.enqueue(sentence(2));
      await flush();
      queue.setCaptureHold(true);
      handles[0].play?.reject(new DOMException('Interrupted', 'AbortError'));
      handles[0].end();
      handles[0].error(new Error('emptied'));
      await flush();
      expect(failure).not.toHaveBeenCalled();
      expect(events).toEqual([['held', 1]]);
      expect(queue.hasPending).toBe(true);
      queue.setCaptureHold(false);
      handles[1].play?.resolve();
      await flush();
      expect(handles[1].url).toBe('clip-1');
      expect(events).toEqual([
        ['held', 1],
        ['playing', 1],
      ]);
    });
  });

  describe('user pause', () => {
    it('wins over capture release and restarts the sentence only on resume', async () => {
      const queue = new TtsPlaybackQueue(
        async () => new Blob(['a']),
        factory,
        undefined,
        record,
      );
      queue.enqueue(sentence(1));
      await flush();
      queue.setCaptureHold(true);
      queue.setPaused(true);
      expect(queue.isPaused).toBe(true);
      queue.setCaptureHold(false);
      await flush();
      expect(handles).toHaveLength(1);
      expect(queue.hasPending).toBe(true);
      queue.setPaused(false);
      await flush();
      expect(events).toEqual([
        ['playing', 1],
        ['held', 1],
        ['paused', 1],
        ['playing', 1],
      ]);
      expect(handles).toHaveLength(2);
    });

    it('resumes into held while capture is still open', async () => {
      const queue = new TtsPlaybackQueue(
        async () => new Blob(['a']),
        factory,
        undefined,
        record,
      );
      queue.enqueue(sentence(1));
      await flush();
      queue.setPaused(true);
      expect(handles[0].stopped).toBe(true);
      queue.setCaptureHold(true);
      queue.setPaused(false);
      await flush();
      expect(handles).toHaveLength(1);
      expect(events).toEqual([
        ['playing', 1],
        ['paused', 1],
        ['held', 1],
      ]);
      queue.setCaptureHold(false);
      await flush();
      expect(events.at(-1)).toEqual(['playing', 1]);
    });

    it('is a no-op with nothing to play and ends once the queue drains', async () => {
      const queue = new TtsPlaybackQueue(async () => new Blob(['a']), factory);
      queue.setPaused(true);
      expect(queue.isPaused).toBe(false);
      queue.enqueue(sentence(1));
      await flush();
      queue.setPaused(true);
      queue.invalidate({ key: 'reply-1', epoch: 0, attempt: 0 });
      expect(queue.isPaused).toBe(false);
      expect(queue.hasPending).toBe(false);
      queue.enqueue(sentence(2, 'reply-2'));
      await flush();
      expect(queue.isPlaying).toBe(true);
    });
  });

  describe('invalidation', () => {
    it('drops waiting, in-flight, ready and active sentences of the superseded work state only', async () => {
      const { synth, requests, resolve } = controlledSynth();
      const queue = new TtsPlaybackQueue(synth, factory, undefined, record);
      queue.enqueue(sentence(1, 'work:a', 1)); // active
      queue.enqueue(sentence(2, 'work:a', 1)); // ready
      queue.enqueue(sentence(3, 'reply-1', 0)); // unrelated, in flight
      queue.enqueue(sentence(4, 'work:a', 1)); // in flight
      queue.enqueue(sentence(5, 'work:a', 1)); // waiting for synthesis
      await resolve(1);
      await resolve(2);
      expect(played()).toEqual(['clip-0']);
      queue.invalidate({ key: 'work:a', epoch: 1, attempt: 1 });
      expect(handles[0].stopped).toBe(true);
      expect(url.revokeObjectURL).toHaveBeenCalledWith('clip-0');
      expect(events).toEqual([
        ['playing', 1],
        ['discarded', 1],
        ['discarded', 2],
        ['discarded', 4],
        ['discarded', 5],
      ]);
      expect(queue.hasPending).toBe(true);
      // A late result for a stale sentence is never played.
      requests.get(4)?.resolve(new Blob(['late']));
      await resolve(3);
      expect(played()).toEqual(['clip-0', 'clip-1']);
      expect(events.at(-1)).toEqual(['playing', 3]);
      expect(synth.mock.calls.map(([, s]) => s.id)).toEqual([1, 2, 3, 4]);
    });

    it('refuses a superseded epoch enqueued later and accepts a newer one', async () => {
      const queue = new TtsPlaybackQueue(
        async () => new Blob(['a']),
        factory,
        undefined,
        record,
      );
      queue.invalidate({ key: 'work:a', epoch: 2, attempt: 2 });
      queue.enqueue(sentence(1, 'work:a', 2));
      queue.enqueue(sentence(2, 'work:a', 1));
      queue.enqueue(sentence(3, 'work:a', 3));
      await flush();
      expect(events).toEqual([
        ['discarded', 1],
        ['discarded', 2],
        ['playing', 3],
      ]);
    });

    it('never plays held or paused audio that went stale before resume', async () => {
      const failure = jest.fn();
      const queue = new TtsPlaybackQueue(
        async () => new Blob(['a']),
        factory,
        failure,
        record,
      );
      queue.enqueue(sentence(1, 'work:a', 1));
      queue.enqueue(sentence(2, 'work:b', 1));
      await flush();
      queue.setCaptureHold(true);
      queue.setPaused(true);
      queue.invalidate({ key: 'work:a', epoch: 1, attempt: 1 });
      queue.invalidate({ key: 'work:b', epoch: 1, attempt: 1 });
      expect(queue.hasPending).toBe(false);
      expect(queue.isPaused).toBe(false);
      queue.setCaptureHold(false);
      await flush();
      expect(handles).toHaveLength(1);
      expect(failure).not.toHaveBeenCalled();
      expect(events).toEqual([
        ['playing', 1],
        ['held', 1],
        ['paused', 1],
        ['discarded', 1],
        ['discarded', 2],
      ]);
    });

    it('ignores a late synthesis failure for a stale sentence', async () => {
      const { synth, requests } = controlledSynth();
      const failure = jest.fn();
      const queue = new TtsPlaybackQueue(synth, factory, failure, record);
      queue.enqueue(sentence(1, 'work:a', 1));
      queue.invalidate({ key: 'work:a', epoch: 1, attempt: 1 });
      requests.get(1)?.reject(new Error('late'));
      await flush();
      expect(failure).not.toHaveBeenCalled();
      expect(events).toEqual([['discarded', 1]]);
    });
  });

  describe('skip', () => {
    it('drops the current group including unresolved sentences and plays the next group', async () => {
      const { synth, resolve } = controlledSynth();
      const queue = new TtsPlaybackQueue(synth, factory, undefined, record);
      queue.enqueue(sentence(1, 'reply-1'));
      queue.enqueue(sentence(2, 'reply-1'));
      queue.enqueue(sentence(3, 'reply-1'));
      queue.enqueue(sentence(4, 'reply-2'));
      await resolve(1);
      queue.skipCurrent();
      expect(handles[0].stopped).toBe(true);
      expect(events).toEqual([
        ['playing', 1],
        ['discarded', 1],
        ['discarded', 2],
        ['discarded', 3],
      ]);
      await resolve(2);
      await resolve(4);
      expect(played()).toEqual(['clip-0', 'clip-1']);
      expect(events.at(-1)).toEqual(['playing', 4]);
    });

    it('skips a paused group and ends the pause', async () => {
      const queue = new TtsPlaybackQueue(
        async () => new Blob(['a']),
        factory,
        undefined,
        record,
      );
      queue.enqueue(sentence(1, 'reply-1'));
      await flush();
      queue.setPaused(true);
      queue.skipCurrent();
      expect(queue.isPaused).toBe(false);
      expect(queue.hasPending).toBe(false);
      queue.enqueue(sentence(2, 'reply-2'));
      await flush();
      expect(events.at(-1)).toEqual(['playing', 2]);
    });

    it('does nothing with nothing queued', () => {
      const queue = new TtsPlaybackQueue(async () => new Blob(['a']), factory);
      expect(() => queue.skipCurrent()).not.toThrow();
      expect(queue.hasPending).toBe(false);
    });

    it('never plays a late synthesis result for a skipped in-flight entry, and never blocks a later entry sharing its key and epoch (TASK_2026_2553_03d0 round 5 #1)', async () => {
      const { synth, requests, resolve } = controlledSynth();
      const queue = new TtsPlaybackQueue(synth, factory, undefined, record);
      // X and Y share one key and epoch, as every 'backend'-origin reply
      // does before any user send (TASK_2026_2553_03d0 defect 2), but each
      // has its own unique attempt.
      queue.enqueue(sentence(1, 'reply', 0, 'X', 1));
      await flush();
      queue.skipCurrent();
      expect(handles).toHaveLength(0);
      expect(events).toEqual([['discarded', 1]]);

      // X's synthesis resolves only now, well after it was skipped.
      requests.get(1)?.resolve(new Blob(['late-x']));
      await flush();
      expect(handles).toHaveLength(0);

      // Y, a later reply sharing X's key and epoch but not its attempt, is
      // unaffected: Skip must not have poisoned the shared baseline forever.
      queue.enqueue(sentence(2, 'reply', 0, 'Y', 2));
      await resolve(2);
      expect(played()).toEqual(['clip-0']);
      expect(events.at(-1)).toEqual(['playing', 2]);
    });
  });

  describe('skipAll (PtahReview 4813966834)', () => {
    it('drops every queued group, including a paused one, and refuses their late sentences', async () => {
      const { synth, resolve } = controlledSynth();
      const queue = new TtsPlaybackQueue(synth, factory, undefined, record);
      queue.enqueue(sentence(1, 'reply-1'));
      queue.enqueue(sentence(2, 'status:a'));
      queue.enqueue(sentence(3, 'prompt'));
      await resolve(1);
      queue.setPaused(true);
      queue.skipAll();
      expect(handles[0].stopped).toBe(true);
      expect(queue.hasPending).toBe(false);
      expect(queue.isPlaying).toBe(false);
      expect(queue.isPaused).toBe(false);
      queue.enqueue(sentence(4, 'reply-1'));
      expect(queue.hasPending).toBe(false);
      queue.enqueue(sentence(5, 'reply-2'));
      // Settle the dropped groups' in-flight synthesis so the next reply can play.
      await resolve(2);
      await resolve(3);
      await resolve(5);
      expect(events.at(-1)).toEqual(['playing', 5]);
    });
  });

  describe('mute', () => {
    it('drops queued audio and new sentences without touching the capture hold', async () => {
      const { synth, resolve } = controlledSynth();
      const queue = new TtsPlaybackQueue(synth, factory, undefined, record);
      queue.enqueue(sentence(1));
      queue.enqueue(sentence(2));
      await resolve(1);
      queue.setCaptureHold(true);
      queue.setMuted(true);
      expect(queue.hasPending).toBe(false);
      await resolve(2);
      queue.enqueue(sentence(3));
      expect(synth).toHaveBeenCalledTimes(2);
      expect(events).toEqual([
        ['playing', 1],
        ['held', 1],
        ['discarded', 1],
        ['discarded', 2],
        ['discarded', 3],
      ]);
      queue.setMuted(false);
      queue.enqueue(sentence(4, 'reply-2'));
      await resolve(4);
      // Still capturing: the new sentence waits.
      expect(handles).toHaveLength(1);
      queue.setCaptureHold(false);
      await flush();
      expect(events.at(-1)).toEqual(['playing', 4]);
    });

    it('stops active audio and releases its object URL', async () => {
      const queue = new TtsPlaybackQueue(async () => new Blob(['a']), factory);
      queue.enqueue(sentence(1));
      await flush();
      queue.setMuted(true);
      expect(handles[0].stopped).toBe(true);
      expect(url.revokeObjectURL).toHaveBeenCalledWith('clip-0');
      expect(queue.isPlaying).toBe(false);
    });
  });

  it('clear drops everything, ignores late results and forgets invalidations', async () => {
    const { synth, requests } = controlledSynth();
    const queue = new TtsPlaybackQueue(synth, factory, undefined, record);
    queue.invalidate({ key: 'work:a', epoch: 5, attempt: 5 });
    queue.enqueue(sentence(1));
    queue.clear();
    requests.get(1)?.resolve(new Blob(['late']));
    await flush();
    expect(handles).toHaveLength(0);
    expect(queue.hasPending).toBe(false);
    queue.enqueue(sentence(2, 'work:a', 1));
    expect(events).toEqual([['discarded', 1]]);
    expect(synth).toHaveBeenCalledTimes(2);
  });

  it('reports a synthesis failure with its sentence and continues', async () => {
    const failure = jest.fn();
    const synth = jest
      .fn()
      .mockRejectedValueOnce(new Error('tts down'))
      .mockResolvedValue(new Blob(['ok']));
    const queue = new TtsPlaybackQueue(synth, factory, failure, record);
    queue.enqueue(sentence(1));
    queue.enqueue(sentence(2));
    await flush();
    expect(failure).toHaveBeenCalledWith(
      'sentence 1',
      expect.any(Error),
      sentence(1),
      'synthesis',
    );
    expect(events).toEqual([
      ['discarded', 1],
      ['playing', 2],
    ]);
  });

  it('reports playback failure while leaving source text with the caller', async () => {
    const failure = jest.fn();
    const queue = new TtsPlaybackQueue(
      async () => new Blob(['audio']),
      () => ({
        play: () => Promise.reject(new Error('blocked')),
        stop: jest.fn(),
        onEnded: jest.fn(),
      }),
      failure,
      record,
    );
    queue.enqueue(sentence(1, 'reply-1', 0, 'Full response remains visible'));
    await flush();
    expect(failure).toHaveBeenCalledWith(
      'Full response remains visible',
      expect.any(Error),
      expect.objectContaining({ id: 1 }),
      'playback',
    );
    expect(url.revokeObjectURL).toHaveBeenCalled();
    expect(events).toEqual([['discarded', 1]]);
    expect(queue.hasPending).toBe(false);
  });

  it('reports an audio error and play rejection only once', async () => {
    deferPlay = true;
    const failure = jest.fn();
    const queue = new TtsPlaybackQueue(
      async () => new Blob(['audio']),
      factory,
      failure,
    );
    queue.enqueue(sentence(1, 'reply-1', 0, 'one clip'));
    await flush();
    handles[0].error(new Error('audio event'));
    handles[0].play?.reject(new Error('play rejected'));
    await flush();
    expect(failure).toHaveBeenCalledTimes(1);
    expect(failure).toHaveBeenCalledWith(
      'one clip',
      expect.any(Error),
      expect.objectContaining({ id: 1 }),
      'playback',
    );
  });

  it('reports a current play rejection and advances to the next sentence', async () => {
    const firstPlay = deferred<void>();
    const failure = jest.fn();
    let calls = 0;
    const queue = new TtsPlaybackQueue(
      async (text) => new Blob([text]),
      () => ({
        play: () => {
          calls++;
          return calls === 1 ? firstPlay.promise : Promise.resolve();
        },
        stop: jest.fn(),
        onEnded: jest.fn(),
      }),
      failure,
    );
    queue.enqueue(sentence(1, 'reply-1', 0, 'first'));
    queue.enqueue(sentence(2, 'reply-1', 0, 'second'));
    await flush();
    firstPlay.reject(new Error('blocked'));
    await flush();
    expect(failure).toHaveBeenCalledTimes(1);
    expect(failure).toHaveBeenCalledWith(
      'first',
      expect.any(Error),
      expect.objectContaining({ id: 1 }),
      'playback',
    );
    expect(calls).toBe(2);
  });
});
