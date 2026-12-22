import type { ClaudeRpcService } from '@ptah-extension/core';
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
  /** The user asked to stop the running turn. */
  public stopped = false;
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
        state: this.store,
        onVoiceSend: (token) => (this.turnToken = token),
        onTurnsAbandoned: () => (this.turnToken = null),
        // Typed chat sends stay available while the microphone is open.
        holdSends: () => undefined,
        releaseSends: () => undefined,
      },
      rpc,
    );
    if (text) this.loop.editDraft(text);
  }

  /** A send or a transcription still runs, so the draft can still change. */
  public get isSettling(): boolean {
    return (
      this.store.micState() === 'sending' || this.store.draft().pendingClips > 0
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
