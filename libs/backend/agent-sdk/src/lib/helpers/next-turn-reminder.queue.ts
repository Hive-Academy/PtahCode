import { inject, injectable } from 'tsyringe';
import { SDK_TOKENS } from '../di/tokens';
import {
  SessionIdResolvedCallbackRegistry,
  type SessionIdResolvedPayload,
} from './session-id-resolved-callback-registry';

const MAX_ENTRIES = 200;
const MAX_TEXT_LENGTH = 600;

/** A drained reminder and the producer that put it (`null` = untagged). */
export interface NextTurnReminder {
  readonly text: string;
  readonly owner: string | null;
  readonly generation?: number;
}

export type ReminderTicket = number;
type RemovalReason =
  | 'drained'
  | 'overwritten'
  | 'evicted'
  | 'discarded'
  | 'rekey-dropped'
  | 'disposed';
type RemovalListener = (event: {
  ticket: ReminderTicket;
  key: string;
  reason: RemovalReason;
}) => void;
interface QueueEntry extends NextTurnReminder {
  readonly ticket: ReminderTicket;
  readonly yieldTo?: readonly string[];
}

/** In-memory, single-use reminders for the next main-thread prompt. */
@injectable()
export class NextTurnReminderQueue {
  private readonly entries = new Map<string, QueueEntry>();
  private readonly removalListeners = new Map<string, Set<RemovalListener>>();
  private readonly aliases = new Map<string, string>();
  private readonly gates = new Map<string, (generation?: number) => boolean>();
  private nextOrder = 0;
  private readonly unsubscribe: () => void;

  constructor(
    @inject(SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY)
    registry: Pick<SessionIdResolvedCallbackRegistry, 'register'>,
  ) {
    this.unsubscribe = registry.register((event) => this.rekey(event));
  }

  /** `owner` tags the entry so its producer can drop all of its own entries. */
  put(
    sessionKey: string,
    text: string,
    owner: string | null = null,
    generation?: number,
    options?: { readonly yieldTo?: readonly string[] },
  ): ReminderTicket | null {
    const key = this.aliases.get(sessionKey) ?? sessionKey;
    const previous = this.entries.get(key);
    if (previous?.owner != null && options?.yieldTo?.includes(previous.owner))
      return null;
    const ticket = ++this.nextOrder;
    this.entries.delete(key);
    this.entries.set(key, {
      text: text.slice(0, MAX_TEXT_LENGTH),
      ticket,
      owner,
      generation,
      yieldTo: options?.yieldTo,
    });
    if (previous) this.notifyRemoval(key, previous, 'overwritten');
    if (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.remove(oldest, 'evicted');
    }
    return ticket;
  }

  /** Whether any producer's reminder waits for this session. */
  has(sessionKey: string): boolean {
    return this.entries.has(this.aliases.get(sessionKey) ?? sessionKey);
  }

  /** Drains the session's reminder; one whose owner's gate is closed is dropped. */
  takeEntry(sessionId: string): NextTurnReminder | null {
    const key = this.aliases.get(sessionId) ?? sessionId;
    const entry = this.remove(key, 'drained');
    if (!entry || !this.allows(entry.owner, entry.generation)) return null;
    return {
      text: entry.text,
      owner: entry.owner,
      generation: entry.generation,
    };
  }

  take(sessionId: string): string | null {
    return this.takeEntry(sessionId)?.text ?? null;
  }

  /**
   * Remove the reminder `owner` put under a tab key or its resolved SDK
   * session id. Another producer's entry at the same key stays.
   */
  discard(sessionKey: string, owner: string): void {
    const keys = [sessionKey, this.aliases.get(sessionKey) ?? sessionKey];
    for (const key of keys) {
      if (this.entries.get(key)?.owner === owner) this.remove(key, 'discarded');
    }
  }

  discardTicket(ticket: ReminderTicket): void {
    for (const [key, entry] of this.entries) {
      if (entry.ticket !== ticket) continue;
      this.remove(key, 'discarded');
      return;
    }
  }

  onRemoved(owner: string, listener: RemovalListener): () => void {
    const listeners =
      this.removalListeners.get(owner) ?? new Set<RemovalListener>();
    listeners.add(listener);
    this.removalListeners.set(owner, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.removalListeners.get(owner) === listeners) {
        this.removalListeners.delete(owner);
      }
    };
  }

  private remove(key: string, reason: RemovalReason): QueueEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.notifyRemoval(key, entry, reason);
    return entry;
  }

  private notifyRemoval(
    key: string,
    entry: QueueEntry,
    reason: RemovalReason,
  ): void {
    if (entry.owner === null) return;
    for (const listener of this.removalListeners.get(entry.owner) ?? []) {
      try {
        listener({ ticket: entry.ticket, key, reason });
      } catch {
        // Removal remains committed even if a subscriber throws.
      }
    }
  }

  /**
   * `allows` is read each time an entry of `owner` is drained or about to be
   * injected; while it reads false those entries are withheld. Returns the
   * release.
   */
  gateOwner(
    owner: string,
    allows: (generation?: number) => boolean,
  ): () => void {
    this.gates.set(owner, allows);
    return () => {
      if (this.gates.get(owner) === allows) this.gates.delete(owner);
    };
  }

  /** Whether an entry of `owner` may be injected now; untagged always may. */
  allows(owner: string | null, generation?: number): boolean {
    const gate = owner === null ? undefined : this.gates.get(owner);
    return gate === undefined || gate(generation);
  }

  /** Remove every queued reminder `owner` put, in all sessions. */
  discardOwned(owner: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.owner === owner) this.remove(key, 'discarded');
    }
  }

  dispose(): void {
    this.unsubscribe();
    for (const key of [...this.entries.keys()]) this.remove(key, 'disposed');
    this.entries.clear();
    this.removalListeners.clear();
    this.aliases.clear();
    this.gates.clear();
  }

  private rekey({
    tabId,
    realSessionId,
    previousSessionId,
  }: SessionIdResolvedPayload): void {
    const oldKeys = [tabId, previousSessionId].filter(
      (key): key is string => !!key && key !== realSessionId,
    );
    const keys = new Set(
      oldKeys.flatMap((key) => [key, this.aliases.get(key) ?? key]),
    );
    let latest: QueueEntry | undefined;
    const entries = new Map<string, QueueEntry>();
    for (const key of new Set([realSessionId, ...keys])) {
      const entry = this.entries.get(key);
      if (!entry) continue;
      entries.set(key, entry);
      if (!latest || this.beats(entry, latest)) latest = entry;
      this.entries.delete(key);
    }
    if (latest) {
      this.entries.delete(realSessionId);
      this.entries.set(realSessionId, latest);
    }
    for (const [alias, target] of this.aliases) {
      if (keys.has(target)) {
        this.aliases.set(alias, realSessionId);
      }
    }
    for (const key of oldKeys) {
      this.aliases.delete(key);
      this.aliases.set(key, realSessionId);
      if (this.aliases.size > MAX_ENTRIES) {
        const oldest = this.aliases.keys().next().value;
        if (oldest !== undefined) this.aliases.delete(oldest);
      }
    }
    for (const [key, entry] of entries) {
      if (entry !== latest) this.notifyRemoval(key, entry, 'rekey-dropped');
    }
  }

  private beats(candidate: QueueEntry, incumbent: QueueEntry): boolean {
    const candidateYields =
      incumbent.owner !== null && candidate.yieldTo?.includes(incumbent.owner);
    const incumbentYields =
      candidate.owner !== null && incumbent.yieldTo?.includes(candidate.owner);
    if (!!candidateYields !== !!incumbentYields) return !!incumbentYields;
    return candidate.ticket > incumbent.ticket;
  }
}
