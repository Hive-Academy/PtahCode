import { Injectable, signal } from '@angular/core';

export type CommandCenterVoicePresence = {
  state: 'listening' | 'speaking' | 'thinking' | 'idle';
  micOpen: boolean;
  muted: boolean;
};

type VoiceControls = { stop(): void; toggleMute(): void };

/** Root-tab voice sessions shared with completion notification policy. */
@Injectable({ providedIn: 'root' })
export class CommandCenterVoiceSessionService {
  private readonly activeRoots = signal<ReadonlySet<string>>(new Set());

  private readonly currentPresence = signal<CommandCenterVoicePresence | null>(null);
  readonly presence = this.currentPresence.asReadonly();
  private controls?: VoiceControls;

  publishPresence(p: CommandCenterVoicePresence | null): void {
    this.currentPresence.set(p);
  }

  registerControls(c: VoiceControls): () => void {
    this.controls = c;
    return () => {
      if (this.controls === c) this.controls = undefined;
    };
  }

  stop(): void {
    this.controls?.stop();
  }

  toggleMute(): void {
    this.controls?.toggleMute();
  }

  activate(rootTabId: string): void {
    if (!rootTabId) return;
    this.activeRoots.update((roots) => new Set(roots).add(rootTabId));
  }

  deactivate(rootTabId: string): void {
    this.activeRoots.update((roots) => {
      const next = new Set(roots);
      next.delete(rootTabId);
      return next;
    });
  }

  isActive(rootTabId: string): boolean {
    return this.activeRoots().has(rootTabId);
  }
}
