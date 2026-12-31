import { computed, signal } from '@angular/core';
import {
  type ClaudeRpcService,
  type CommandHandsFreePreset,
  DEFAULT_COMMAND_ENDPOINT_MS,
  MIN_COMMAND_ENDPOINT_MS,
} from '@ptah-extension/core';
import {
  type VoiceSurfacePort,
  VoiceSessionLoop,
  VoiceSurfaceStore,
} from '@ptah-extension/live-voice';

type ChatVoicePort = Omit<
  VoiceSurfacePort,
  'state' | 'holdSends' | 'releaseSends' | 'onVoiceSend' | 'onTurnsAbandoned'
>;

/** Live voice of one chat tab: its state, its loop and the claim it holds. */
export class ChatVoiceSession {
  public readonly store = new VoiceSurfaceStore();
  public readonly loop: VoiceSessionLoop;
  /** Set from the claim until the voice is given up or lost. */
  public ownerToken: string | null = null;
  /** The last finished turn already handled, so no older reply is ever spoken. */
  public deliveredPulseSeq = 0;
  /** The last reply handled, by message; a turn that waits for background work ends twice. */
  public handledReplyId: string | null = null;
  /** The request already read aloud. */
  public announcedRequestId: string | null = null;
  /** Replies in a row whose model wrote no spoken block. */
  public readonly blocklessReplies = signal(0);
  /**
   * The text that Cancel and Escape keep: the draft when the microphone opened
   * and, in hands-free, every later edit of the user.
   */
  public readonly textBeforeCapture = signal('');
  /** The draft that Escape removed, for Undo. */
  public cancelledText = '';
  /** The user asked to stop the running turn. */
  public stopped = false;
  /** A composer has shown this session, so its microphone closes when none does. */
  public shown = false;
  /** The tracks were stopped under the loop, so its open capture hears nothing. */
  public microphoneStopped = false;
  /** Submissions of the draft that have not ended yet. */
  private readonly submissions = signal(0);
  /**
   * The draft is being sent: the loop is in its 'sending' state, or a submission
   * still runs. The mic state alone is no guard: a pause (the tab is left, or
   * the user pauses) replaces 'sending' in hands-free while the send goes on.
   * Every guard of the chat reads this, not the mic state.
   */
  public readonly submitting = computed(
    () => this.submissions() > 0 || this.store.micState() === 'sending',
  );
  private microphone: MediaStream | null = null;
  private microphoneRequest = 0;
  /** The openings that were already written when this session began are never spoken. */
  public openingsBaselined = false;
  /** The turn ended, but its background work still runs. */
  waitsForBackground = false;
  /** The loop has the waits of hands-free. */
  private handsFreeWaits = false;
  /** The turn the loop awaits; a chat turn is armed only when its reply is complete. */
  private turnToken: number | null = null;

  public constructor(
    public readonly tabId: string,
    text: string,
    port: (session: ChatVoiceSession) => ChatVoicePort,
    rpc: ClaudeRpcService,
  ) {
    this.loop = new VoiceSessionLoop(
      {
        ...port(this),
        captureFactories: {
          audioContext: () => new AudioContext(),
          getUserMedia: (constraints) => this.openMicrophone(constraints),
        },
        state: this.store,
        onVoiceSend: (token) => (this.turnToken = token),
        onTurnsAbandoned: () => (this.turnToken = null),
        // Typed chat sends stay available while the microphone is open.
        holdSends: () => undefined,
        releaseSends: () => undefined,
      },
      rpc,
    );
    // Hands-free must not send typed text on its own: it waits for new speech.
    if (text) this.loop.editDraft(text, { restored: true });
  }

  /**
   * Hands-free uses the Voice settings, as the Command Center does. The other
   * modes keep the timing of the loop. Reads the mode signal.
   */
  public syncWaits(preset: CommandHandsFreePreset | undefined): void {
    if (this.store.micMode() === 'hands-free') {
      this.handsFreeWaits = true;
      this.loop.setEndpointMs(MIN_COMMAND_ENDPOINT_MS);
      if (preset) this.loop.setHandsFreePreset(preset);
    } else if (this.handsFreeWaits) {
      this.handsFreeWaits = false;
      this.loop.setEndpointMs(DEFAULT_COMMAND_ENDPOINT_MS);
    }
  }

  /**
   * Turns the device off without the loop. In tap and push-to-talk the loop
   * keeps it open until the last words have their text, but no longer listens.
   * `stop()` fires no `ended` event, so the send goes on.
   */
  public stopMicrophone(): void {
    if (!this.microphone) return;
    for (const track of this.microphone.getTracks()) track.stop();
    this.microphone = null;
    this.microphoneStopped = true;
  }

  /** Keeps the stream of the newest start; the loop closes the stream of an older one. */
  private async openMicrophone(
    constraints: MediaStreamConstraints,
  ): Promise<MediaStream> {
    const request = ++this.microphoneRequest;
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    if (request === this.microphoneRequest) {
      this.microphone = stream;
      this.microphoneStopped = false;
    }
    return stream;
  }

  /** The cancelled words can no longer come back: the text moved on without them. */
  public dropUndo(): void {
    this.cancelledText = '';
    if (this.store.toast()?.action === 'undo') this.store.setToast(null);
  }

  /** Runs one submission of the draft and keeps `submitting` on until it ends. */
  public async trackSubmission<T>(run: () => Promise<T>): Promise<T> {
    this.submissions.update((count) => count + 1);
    try {
      return await run();
    } finally {
      this.submissions.update((count) => count - 1);
    }
  }

  /** A send or a transcription still runs, so the draft can still change. */
  public get isSettling(): boolean {
    return this.submitting() || this.store.draft().pendingClips > 0;
  }

  /** Speech that could not be transcribed; its audio goes with this session. */
  public get lostWords(): boolean {
    return this.store
      .draft()
      .segments.some(
        (segment) => segment.kind === 'clip' && segment.state === 'failed',
      );
  }

  /**
   * Arms a turn whose reply is already complete. `backend` never drops speech:
   * the send itself silences what is older, so every later reply is heard.
   */
  public armFinishedTurn(pulseSeq: number): number | null {
    this.deliveredPulseSeq = pulseSeq;
    this.loop.armTypedTurn(pulseSeq, { origin: 'backend' });
    const token = this.turnToken;
    this.turnToken = null;
    return token;
  }
}
