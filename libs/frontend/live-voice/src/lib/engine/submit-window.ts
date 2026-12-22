import type { PcmClip } from './pcm-capture';

/**
 * The span in which an accepted draft snapshot is being submitted. The draft is read-only
 * then: clips that close inside it are parked and released, in capture order, once the
 * submit settles, so they land in the draft that follows the send instead of the sent one.
 */
export class SubmitWindow {
  private parked: PcmClip[] = [];
  private closed: Promise<void> | null = null;
  private release: (() => void) | null = null;

  public get isOpen(): boolean {
    return this.closed !== null;
  }

  public open(): void {
    if (this.closed) return;
    this.closed = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  /** Parks a clip while the window is open; returns false when it may be used now. */
  public park(clip: PcmClip): boolean {
    if (!this.closed) return false;
    this.parked.push(clip);
    return true;
  }

  /** Resolves once the window closes (immediately when it is not open). */
  public settled(): Promise<void> {
    return this.closed ?? Promise.resolve();
  }

  /** Hands back the clips parked so far and leaves the window as it is. */
  public takeParked(): PcmClip[] {
    const clips = this.parked;
    this.parked = [];
    return clips;
  }

  /** Closes the window and hands back the clips parked inside it. */
  public close(): PcmClip[] {
    const clips = this.parked;
    this.parked = [];
    this.release?.();
    this.release = null;
    this.closed = null;
    return clips;
  }

  /** Drops parked clips and ends the span (cancel, exit), so a later clip is not parked. */
  public discard(): void {
    this.close();
  }
}
