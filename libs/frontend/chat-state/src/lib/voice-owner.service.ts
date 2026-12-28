import { Injectable, signal } from '@angular/core';

export type VoiceSurface = 'command-center' | 'chat';

export type VoiceReleaseReason =
  'preempted' | 'user' | 'tab-closed' | 'page-hide' | 'error';

export interface VoiceOwner {
  readonly surface: VoiceSurface;
  /** Empty while the Command Center has no session yet; `rebind` sets it later. */
  readonly tabId: string;
  readonly token: string;
}

export interface VoicePresence {
  readonly ownerTabId: string;
  readonly surface: VoiceSurface;
  readonly state: 'listening' | 'speaking' | 'thinking' | 'idle';
  readonly micOpen: boolean;
  readonly muted: boolean;
}

/** What a session's own entry shows while the session owns live voice. */
export type SessionVoice = 'speaking' | 'listening';

export type VoicePresenceState = Omit<VoicePresence, 'ownerTabId' | 'surface'>;

/** What the owner gives the service, so other parts of the app can act on whichever surface owns the voice. */
export interface VoiceControls {
  toggleMute(): void;
  /**
   * Stops speech and closes the microphone. Speech must stop and the
   * microphone tracks must end synchronously; the promise covers the rest.
   */
  release(reason: VoiceReleaseReason): Promise<void>;
}

export type VoiceClaim =
  | { readonly ok: true; readonly token: string }
  /** `superseded`: a newer claim arrived while this one waited. */
  | { readonly ok: false; readonly reason: 'superseded' };

/** A release that takes longer than this no longer holds back the next owner. */
export const VOICE_RELEASE_TIMEOUT_MS = 1500;

/**
 * The one app-wide owner of live voice. A surface claims it before it opens a
 * microphone, and a claim releases the previous owner first. Nothing is
 * persisted: after a restart no session has live voice on.
 */
@Injectable({ providedIn: 'root' })
export class VoiceOwnerService {
  private readonly _owner = signal<VoiceOwner | null>(null);
  readonly owner = this._owner.asReadonly();

  private readonly _presence = signal<VoicePresence | null>(null);
  readonly presence = this._presence.asReadonly();

  private readonly _handingOver = signal(false);
  /** True while a claim waits for the previous owner's release. */
  readonly handingOver = this._handingOver.asReadonly();

  private controls: VoiceControls | null = null;
  private releasing: Promise<void> | null = null;
  private lastClaim = 0;
  private nextToken = 0;

  /** The newest claim wins. A claim by the current owner returns its own token. */
  async claim(
    surface: VoiceSurface,
    tabId: string,
    controls: VoiceControls,
  ): Promise<VoiceClaim> {
    const claim = ++this.lastClaim;
    const current = this._owner();
    if (current && current.surface === surface && current.tabId === tabId) {
      this.controls = controls;
      return { ok: true, token: current.token };
    }
    if (current) void this.release(current.token, 'preempted');
    while (this.releasing) {
      this._handingOver.set(true);
      await this.releasing;
      if (claim !== this.lastClaim) return { ok: false, reason: 'superseded' };
    }
    this._handingOver.set(false);
    const token = `voice-${++this.nextToken}`;
    this.controls = controls;
    this._owner.set({ surface, tabId, token });
    return { ok: true, token };
  }

  /**
   * Ends the ownership of `token` at once and runs its owner's release. A stale
   * token releases nothing; the promise still covers a release in progress.
   */
  release(token: string, reason: VoiceReleaseReason): Promise<void> {
    const controls = this.controls;
    if (!this.isOwner(token) || !controls)
      return this.releasing ?? Promise.resolve();
    this._owner.set(null);
    this._presence.set(null);
    this.controls = null;
    const releasing = this.settle(controls, reason).finally(() => {
      if (this.releasing === releasing) this.releasing = null;
    });
    this.releasing = releasing;
    return releasing;
  }

  isOwner(token: string): boolean {
    return this._owner()?.token === token;
  }

  /** True while live voice is on for this tab, on either surface. */
  isActive(tabId: string): boolean {
    return tabId !== '' && this._owner()?.tabId === tabId;
  }

  /** The voice mark of a tab: null unless this tab owns live voice. */
  sessionVoice(tabId: string): SessionVoice | null {
    if (!this.isActive(tabId)) return null;
    return this._presence()?.state === 'speaking' ? 'speaking' : 'listening';
  }

  /** The owner's session got its tab after the claim. */
  rebind(token: string, tabId: string): void {
    const owner = this._owner();
    if (!owner || owner.token !== token || owner.tabId === tabId) return;
    this._owner.set({ ...owner, tabId });
    this._presence.update((p) => p && { ...p, ownerTabId: tabId });
  }

  publishPresence(token: string, presence: VoicePresenceState | null): void {
    const owner = this._owner();
    if (!owner || owner.token !== token) return;
    this._presence.set(
      presence && {
        ...presence,
        ownerTabId: owner.tabId,
        surface: owner.surface,
      },
    );
  }

  /** Ends live voice on whichever surface owns it. */
  stop(): void {
    const owner = this._owner();
    if (owner) void this.release(owner.token, 'user');
  }

  toggleMute(): void {
    this.controls?.toggleMute();
  }

  /** Never rejects and never takes longer than the timeout, so the next claim cannot hang. */
  private async settle(
    controls: VoiceControls,
    reason: VoiceReleaseReason,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        controls.release(reason),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('timed out')),
            VOICE_RELEASE_TIMEOUT_MS,
          );
        }),
      ]);
    } catch (error: unknown) {
      // degradation-audit: reported — ownership already ended, so the next owner can start
      console.warn('[VoiceOwner] Voice release did not finish:', error);
    } finally {
      clearTimeout(timer);
    }
  }
}
