import type { SpeechScope } from './speech-send';
export interface PlaybackHandle {
  play(): Promise<void>;
  stop(): void;
  onEnded(callback: () => void, onError: (error: unknown) => void): void;
}

/**
 * A stable unit of speech: one reply, one pending prompt or one work item.
 * `epoch` advances when the caller supersedes what the group describes; a
 * `'backend'`-origin reply (TASK_2026_2553_03d0 defect 2) never advances it,
 * so several distinct replies can share one `epoch`. `attempt` is a separate,
 * always-unique id assigned once per distinct group instance, used only to
 * tell those same-epoch replies apart for local cancellation (Skip/Stop) and
 * retry pairing; it never affects cross-reply supersession.
 */
export interface SpeechGroup {
  readonly key: string;
  readonly epoch: number;
  readonly attempt: number;
  /** Set on a retry, whose own `epoch` only counts retries: the 'reply' epoch it speaks for. */
  readonly replyEpoch?: number;
  /** The turn token a reply or streamed block belongs to; unset on other speech and retries. */
  readonly turn?: number;
}

export interface SpeechSentence {
  readonly id: number;
  readonly group: SpeechGroup;
  readonly text: string;
}

export type SentencePlaybackEvent = {
  state: 'playing' | 'held' | 'paused' | 'ended' | 'discarded';
  sentence: SpeechSentence;
};

/**
 * `scope.valid()` turns false once the queue drops the sentence. A synthesizer
 * that waits for an answer, such as a consent question, checks it before it
 * sends the text anywhere.
 */
export type Synthesize = (
  text: string,
  sentence: SpeechSentence,
  scope: SpeechScope,
) => Promise<Blob>;
export type AudioElementFactory = (url: string) => PlaybackHandle;
export type PlaybackFailure = (
  text: string,
  error: unknown,
  sentence: SpeechSentence,
  stage: 'synthesis' | 'playback',
) => void;
export type SentencePlaybackListener = (event: SentencePlaybackEvent) => void;

export function browserAudioFactory(url: string): PlaybackHandle {
  const audio = new Audio(url);
  return {
    play: () => audio.play(),
    stop: () => {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    },
    onEnded: (callback, onError) => {
      audio.onended = callback;
      audio.onerror = () => onError(new Error('Audio playback failed'));
    },
  };
}

const MAX_IN_FLIGHT = 2;

interface Entry {
  readonly sentence: SpeechSentence;
  blob?: Blob;
  synthStarted: boolean;
  removed: boolean;
  /** Stopped mid-sentence by a hold; it restarts from its start on release. */
  interrupted: boolean;
}

/** One attempt to play an entry. Callbacks from a replaced attempt are ignored. */
interface Attempt {
  readonly entry: Entry;
  readonly url: string;
  handle: PlaybackHandle | null;
}

/**
 * Plays sentences in submission order, even when synthesis finishes out of
 * order. Capture hold and user pause stop the current sentence without
 * dropping it; on release it restarts from its start. Invalidation and skip
 * drop only the affected group, so unrelated groups stay eligible.
 */
export class TtsPlaybackQueue {
  private pending: Entry[] = [];
  private active: Attempt | null = null;
  private inFlight = 0;
  private captureHeld = false;
  private paused = false;
  private muted = false;
  /** Highest invalidated attempt per group key; sentences at or below it are stale. */
  private readonly staleThrough = new Map<string, number>();

  public constructor(
    private readonly synthesize: Synthesize,
    private readonly audioFactory: AudioElementFactory = browserAudioFactory,
    private readonly onFailure: PlaybackFailure = () => undefined,
    private readonly onState: SentencePlaybackListener = () => undefined,
  ) {}

  /** True while a sentence's audio is active (started and not ended, held or paused). */
  public get isPlaying(): boolean {
    return this.active !== null;
  }

  /** True while audio is active or any eligible sentence is unfinished (held, paused or synthesizing). */
  public get hasPending(): boolean {
    return this.active !== null || this.pending.length > 0;
  }

  /** True while the user's pause is in effect. It ends by itself once nothing is left to play. */
  public get isPaused(): boolean {
    return this.paused;
  }

  /** True while any entry, active or pending, still carries this attempt id. */
  public hasAttempt(attempt: number): boolean {
    if (this.active?.entry.sentence.group.attempt === attempt) return true;
    return this.pending.some(
      (entry) => entry.sentence.group.attempt === attempt,
    );
  }

  public enqueue(sentence: SpeechSentence): void {
    if (this.muted || this.isStale(sentence.group)) {
      this.onState({ state: 'discarded', sentence });
      return;
    }
    this.pending.push({
      sentence,
      synthStarted: false,
      removed: false,
      interrupted: false,
    });
    this.pump();
  }

  /** The mic is capturing: stop the current sentence and keep it for a restart. */
  public setCaptureHold(held: boolean): void {
    if (held === this.captureHeld) return;
    this.captureHeld = held;
    if (held) {
      if (this.active) this.park(this.paused ? 'paused' : 'held');
      return;
    }
    // A user pause or mute outlasts the capture hold.
    this.pump();
  }

  public setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    if (paused && !this.hasPending) return;
    this.paused = paused;
    const head = this.pending[0];
    if (paused) {
      if (this.active) this.park('paused');
      else if (head?.interrupted)
        this.onState({ state: 'paused', sentence: head.sentence });
      return;
    }
    if (this.captureHeld && head?.interrupted)
      this.onState({ state: 'held', sentence: head.sentence });
    this.pump();
  }

  /** Muting drops all queued audio and refuses new sentences until unmuted. */
  public setMuted(muted: boolean): void {
    if (muted === this.muted) return;
    this.muted = muted;
    if (muted) this.discard(() => true);
    else this.pump();
  }

  /**
   * Drops every sentence of `group.key` at or below `group.attempt`, including
   * ones still synthesizing, held or paused, and refuses them if enqueued later.
   */
  public invalidate(group: SpeechGroup): void {
    this.invalidateMany([group]);
  }

  /**
   * Raises every group's threshold before discarding once, so a group invalidated later in
   * the list cannot have one of its sentences start playing from this same discard's own pump
   * (TASK_2026_2553_03d0 round 6 finding 5).
   */
  public invalidateMany(groups: SpeechGroup[]): void {
    for (const group of groups) {
      const previous = this.staleThrough.get(group.key);
      if (previous === undefined || group.attempt > previous)
        this.staleThrough.set(group.key, group.attempt);
    }
    this.discard((entry) => this.isStale(entry.sentence.group));
  }

  /**
   * Drops only the still-queued sentences of one attempt, synthesizing or
   * not; a sentence of it already playing keeps playing to its own end, with
   * no overlap from what replaces it. Unlike `invalidate`, this never raises
   * the key's stale threshold, so a later sentence of a newer attempt under
   * the same key is never touched.
   */
  public discardQueued(attempt: number): void {
    const dropped = this.pending.filter(
      (entry) => entry.sentence.group.attempt === attempt,
    );
    if (dropped.length === 0) return;
    this.pending = this.pending.filter(
      (entry) => entry.sentence.group.attempt !== attempt,
    );
    for (const entry of dropped) {
      entry.removed = true;
      entry.blob = undefined;
    }
    for (const entry of dropped)
      this.onState({ state: 'discarded', sentence: entry.sentence });
  }

  /**
   * Drops every sentence, playing or queued, whose group matches. Like
   * `discardQueued` it raises no threshold, so it reaches only what is in the
   * queue now and never a group of the same key that is not queued yet.
   */
  public discardGroups(matches: (group: SpeechGroup) => boolean): void {
    this.discard((entry) => matches(entry.sentence.group));
  }

  /** Drops the rest of the current group. The user's pause ends with it. */
  public skipCurrent(): void {
    const group =
      this.active?.entry.sentence.group ?? this.pending[0]?.sentence.group;
    if (!group) return;
    this.paused = false;
    this.invalidate(group);
  }

  /**
   * Stop work: drops every queued and active group, keeping invalidations and mute. Like
   * Skip, the user's pause ends with it: output becomes silent, not a hidden pause.
   */
  public skipAll(): void {
    const groups = this.pending.map((entry) => entry.sentence.group);
    if (this.active) groups.push(this.active.entry.sentence.group);
    if (groups.length === 0) return;
    this.paused = false;
    // Every threshold is raised first, with no `discard()` in between: two
    // different groups of one key can carry two different attempts (every
    // 'backend'-origin reply does, TASK_2026_2553_03d0 defect 2), so
    // invalidating them one at a time could let `discard()`'s own `pump()`
    // start a not-yet-invalidated later one before its own turn in this
    // loop ever reached it.
    for (const group of groups) {
      const previous = this.staleThrough.get(group.key);
      if (previous === undefined || group.attempt > previous)
        this.staleThrough.set(group.key, group.attempt);
    }
    this.discard((entry) => this.isStale(entry.sentence.group));
  }

  /** Lifecycle reset: drops everything and forgets invalidations. */
  public clear(): void {
    this.staleThrough.clear();
    this.discard(() => true);
  }

  private isStale(group: SpeechGroup): boolean {
    const through = this.staleThrough.get(group.key);
    return through !== undefined && group.attempt <= through;
  }

  private get blocked(): boolean {
    return this.captureHeld || this.paused || this.muted;
  }

  private discard(matches: (entry: Entry) => boolean): void {
    const dropped: Entry[] = [];
    const attempt = this.active;
    if (attempt && matches(attempt.entry)) {
      this.active = null;
      this.stopAttempt(attempt);
      dropped.push(attempt.entry);
    }
    this.pending = this.pending.filter((entry) => {
      if (!matches(entry)) return true;
      dropped.push(entry);
      return false;
    });
    for (const entry of dropped) {
      entry.removed = true;
      entry.blob = undefined;
    }
    this.endPauseWhenIdle();
    for (const entry of dropped)
      this.onState({ state: 'discarded', sentence: entry.sentence });
    this.pump();
  }

  /** Stops the active sentence and puts it back at the head, blob retained. */
  private park(state: 'held' | 'paused'): void {
    const attempt = this.active;
    if (!attempt) return;
    this.active = null;
    this.stopAttempt(attempt);
    attempt.entry.interrupted = true;
    this.pending.unshift(attempt.entry);
    this.onState({ state, sentence: attempt.entry.sentence });
  }

  private stopAttempt(attempt: Attempt): void {
    try {
      attempt.handle?.stop();
    } finally {
      URL.revokeObjectURL(attempt.url);
    }
  }

  private endPauseWhenIdle(): void {
    if (!this.hasPending) this.paused = false;
  }

  private pump(): void {
    for (const entry of this.pending) {
      if (this.inFlight >= MAX_IN_FLIGHT) break;
      if (entry.synthStarted) continue;
      entry.synthStarted = true;
      this.inFlight++;
      void this.resolveEntry(entry);
    }
    this.playNext();
  }

  private async resolveEntry(entry: Entry): Promise<void> {
    try {
      const blob = await this.synthesize(entry.sentence.text, entry.sentence, {
        valid: () => !entry.removed,
      });
      if (!entry.removed) entry.blob = blob;
    } catch (error: unknown) {
      // degradation-audit: reported — synthesis failure reaches the caller while full text remains available
      if (!entry.removed) {
        entry.removed = true;
        this.pending = this.pending.filter((other) => other !== entry);
        this.endPauseWhenIdle();
        this.onFailure(entry.sentence.text, error, entry.sentence, 'synthesis');
        this.onState({ state: 'discarded', sentence: entry.sentence });
      }
    } finally {
      this.inFlight--;
      this.pump();
    }
  }

  private playNext(): void {
    if (this.active || this.blocked) return;
    const entry = this.pending[0];
    if (!entry?.blob) return;
    this.pending.shift();
    entry.interrupted = false;
    const attempt: Attempt = {
      entry,
      url: URL.createObjectURL(entry.blob),
      handle: null,
    };
    this.active = attempt;
    try {
      const handle = this.audioFactory(attempt.url);
      attempt.handle = handle;
      handle.onEnded(
        () => this.finish(attempt, 'ended'),
        (error) => this.fail(attempt, error),
      );
      void handle.play().then(
        () => {
          if (this.active === attempt)
            this.onState({ state: 'playing', sentence: entry.sentence });
        },
        (error: unknown) => this.fail(attempt, error),
      );
    } catch (error: unknown) {
      // degradation-audit: reported — audio factory failure is surfaced and the full text remains available
      this.fail(attempt, error);
    }
  }

  private fail(attempt: Attempt, error: unknown): void {
    if (this.active !== attempt) return;
    this.onFailure(
      attempt.entry.sentence.text,
      error,
      attempt.entry.sentence,
      'playback',
    );
    this.finish(attempt, 'discarded');
  }

  private finish(attempt: Attempt, state: 'ended' | 'discarded'): void {
    if (this.active !== attempt) return;
    this.active = null;
    attempt.entry.removed = true;
    attempt.entry.blob = undefined;
    URL.revokeObjectURL(attempt.url);
    this.endPauseWhenIdle();
    this.onState({ state, sentence: attempt.entry.sentence });
    this.pump();
  }
}
