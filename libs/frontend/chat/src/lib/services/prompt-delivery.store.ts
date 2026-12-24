import { Injectable, signal } from '@angular/core';

const STORAGE_KEY = 'ptah.undeliveredPrompts.v1';

/** Oldest ids go first; only a failed send stays here for long. */
const MAX_UNDELIVERED = 200;

/**
 * Which optimistic user bubbles the backend has not accepted.
 *
 * `MessageSenderService` writes the bubble before it calls `chat:start` or
 * `chat:continue`, and a failed send leaves the bubble in the transcript. A
 * reader that needs proof of delivery (the project page) asks here instead
 * of taking the bubble as proof. A bubble this store does not know (history,
 * a delivered queue item) counts as delivered.
 *
 * Saved, because the tab's messages are saved too: a failed bubble comes
 * back after a reload and must still count as undelivered.
 */
@Injectable({ providedIn: 'root' })
export class PromptDeliveryStore {
  private readonly undelivered = signal<ReadonlySet<string>>(this.read());

  /** Call before the bubble is written, so no reader sees it as delivered. */
  markSending(messageId: string): void {
    this.change((ids) => ids.add(messageId));
  }

  /** The backend accepted the prompt. Never called for a failed send. */
  markAccepted(messageId: string): void {
    this.change((ids) => ids.delete(messageId));
  }

  /** Reactive: false while the send is pending, and for good once it failed. */
  isDelivered(messageId: string): boolean {
    return !this.undelivered().has(messageId);
  }

  private change(apply: (ids: Set<string>) => unknown): void {
    const next = new Set(this.undelivered());
    apply(next);
    this.undelivered.set(capped(next));
    // Applied to the saved set on its own: another window has its own sends.
    const saved = new Set(this.read());
    apply(saved);
    this.save(capped(saved));
  }

  private read(): ReadonlySet<string> {
    try {
      const parsed: unknown = JSON.parse(
        localStorage.getItem(STORAGE_KEY) ?? '[]',
      );
      return new Set(
        Array.isArray(parsed)
          ? parsed.filter((id): id is string => typeof id === 'string')
          : [],
      );
    } catch (error) {
      // degradation-audit: reported - logged; delivery is then known for this session only.
      console.warn('[PromptDeliveryStore] could not read saved state', error);
      return new Set();
    }
  }

  private save(ids: ReadonlySet<string>): void {
    try {
      if (ids.size === 0) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify([...ids]));
    } catch (error) {
      // degradation-audit: reported - logged; delivery is then known for this session only.
      console.warn('[PromptDeliveryStore] could not save state', error);
    }
  }
}

function capped(ids: Set<string>): ReadonlySet<string> {
  return ids.size > MAX_UNDELIVERED
    ? new Set([...ids].slice(-MAX_UNDELIVERED))
    : ids;
}
