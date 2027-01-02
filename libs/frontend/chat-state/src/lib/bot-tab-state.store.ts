import { Injectable, computed, signal, type Signal } from '@angular/core';
import type { TabState } from '@ptah-extension/chat-types';
import type { BotConversation } from '@ptah-extension/shared';

/** Why a bot takes no messages. */
export type BotUnavailableReason = 'disabled' | 'archived' | 'deleted';

/** What a composer submitted. Each list entry is compared by reference. */
export interface SubmittedBotDraft {
  readonly text: string;
  readonly files: readonly unknown[];
  readonly images: readonly unknown[];
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

interface BotTabRecord {
  readonly conversation: BotConversation | null;
  /**
   * Set when the host refuses the bot instead of sending a snapshot. The
   * conversation contract has no state for a deleted bot.
   */
  readonly unavailable: BotUnavailableReason | null;
  /** Position of the last accepted write, on the scale of `beginRequest`. */
  readonly order: number;
  /** The snapshot came as a push, not as the reply to a request. */
  readonly pushed: boolean;
  /** A tab moved to a new session that has not run yet. */
  readonly rebound: boolean;
  /** A local New session request, before the first rollover snapshot. */
  readonly rolloverRequest: number | null;
}

const EMPTY_RECORD: BotTabRecord = {
  conversation: null,
  unavailable: null,
  order: 0,
  pushed: false,
  rebound: false,
  rolloverRequest: null,
};

/**
 * Live conversation state of each bot tab, keyed by conversation id.
 *
 * Kept apart from `TabState` because it describes the running host and must
 * not be persisted with the tab. The host always sends whole snapshots, so an
 * accepted write replaces the previous one. A push always wins; the reply to a
 * request is dropped when anything newer was written since the request started.
 */
@Injectable({ providedIn: 'root' })
export class BotTabStateStore {
  private readonly records = signal<ReadonlyMap<string, BotTabRecord>>(
    new Map(),
  );
  private readonly submitting = new Set<{
    readonly tabId: string;
    readonly draft: SubmittedBotDraft;
  }>();
  private order = 0;

  /** Store a snapshot the host pushed. */
  set(conversation: BotConversation): void {
    this.write(conversation.id, (current) => ({
      conversation,
      // A late push can still describe a bot that was just deleted.
      unavailable: current.unavailable === 'deleted' ? 'deleted' : null,
      order: ++this.order,
      pushed: true,
      rebound: current.rebound && conversation.phase === 'idle',
      rolloverRequest:
        conversation.phase === 'rolling-over' ? null : current.rolloverRequest,
    }));
  }

  /** Call before a request whose reply goes to {@link setFromReply}. */
  beginRequest(): number {
    return ++this.order;
  }

  /** Store the snapshot of a reply. False when it is older than the store. */
  setFromReply(conversation: BotConversation, request: number): boolean {
    if (this.isStale(conversation.id, request)) return false;
    this.write(conversation.id, (current) => ({
      conversation,
      unavailable: null,
      order: request,
      pushed: false,
      rebound: current.rebound && conversation.phase === 'idle',
      rolloverRequest:
        conversation.phase === 'rolling-over' ? null : current.rolloverRequest,
    }));
    return true;
  }

  /** `request` is absent when the host pushed the change. */
  markUnavailable(
    conversationId: string,
    reason: BotUnavailableReason,
    request?: number,
  ): void {
    if (request !== undefined && this.isStale(conversationId, request)) return;
    const order = request ?? ++this.order;
    this.write(conversationId, (current) => ({
      ...current,
      unavailable: reason,
      order,
    }));
  }

  /** Reactive. Null while the bot can take messages, or nothing is known. */
  unavailability(
    tab: Pick<TabState, 'bot'> | null | undefined,
  ): BotUnavailableReason | null {
    if (!tab?.bot) return null;
    const record = this.records().get(tab.bot.conversationId);
    if (record?.unavailable) return record.unavailable;
    const state = record?.conversation?.botState;
    return state === 'disabled' || state === 'archived' ? state : null;
  }

  /**
   * Reactive. Only a push proves that a run left the queue: a reply can be a
   * snapshot from before the run was queued.
   */
  isPushed(conversationId: string): boolean {
    return this.records().get(conversationId)?.pushed ?? false;
  }

  /** The open tab of this conversation moved to a new session. */
  markRebound(conversationId: string): void {
    this.write(conversationId, (current) => ({ ...current, rebound: true }));
  }

  /** Reactive. True from a move to a new session until that session runs. */
  isRebound(conversationId: string): boolean {
    return this.records().get(conversationId)?.rebound ?? false;
  }

  /** Keep Stop available until the host reports rollover or the request ends. */
  beginRollover(conversationId: string): () => void {
    const request = this.beginRequest();
    this.write(conversationId, (current) => ({
      ...current,
      rolloverRequest: request,
    }));
    return () => {
      if (this.records().get(conversationId)?.rolloverRequest !== request)
        return;
      this.write(conversationId, (current) => ({
        ...current,
        rolloverRequest: null,
      }));
    };
  }

  isRolloverPending(conversationId: string): boolean {
    return this.records().get(conversationId)?.rolloverRequest != null;
  }

  /** Mark a composer draft as being sent. Returns the release. */
  beginSubmit(tabId: string, draft: SubmittedBotDraft): () => void {
    const entry = { tabId, draft };
    this.submitting.add(entry);
    return () => this.submitting.delete(entry);
  }

  /** The draft is on its way to the host, so it is not unsent text. */
  isSubmitting(tabId: string, draft: SubmittedBotDraft): boolean {
    return [...this.submitting].some(
      (entry) =>
        entry.tabId === tabId &&
        entry.draft.text === draft.text &&
        sameItems(entry.draft.files, draft.files) &&
        sameItems(entry.draft.images, draft.images),
    );
  }

  /** Reactive accessor for one conversation; null until a snapshot arrives. */
  get(conversationId: string): Signal<BotConversation | null> {
    return computed(
      () => this.records().get(conversationId)?.conversation ?? null,
    );
  }

  /** Direct read for callers already inside a computed of their own. */
  snapshotForTab(
    tab: Pick<TabState, 'bot'> | null | undefined,
  ): BotConversation | null {
    if (!tab?.bot) return null;
    return this.records().get(tab.bot.conversationId)?.conversation ?? null;
  }

  conversationIds(): readonly string[] {
    return [...this.records().keys()];
  }

  clear(conversationId: string): void {
    if (!this.records().has(conversationId)) return;
    this.records.update((current) => {
      const next = new Map(current);
      next.delete(conversationId);
      return next;
    });
  }

  private isStale(conversationId: string, request: number): boolean {
    return (this.records().get(conversationId)?.order ?? 0) > request;
  }

  private write(
    conversationId: string,
    next: (current: BotTabRecord) => BotTabRecord,
  ): void {
    this.records.update((records) =>
      new Map(records).set(
        conversationId,
        next(records.get(conversationId) ?? EMPTY_RECORD),
      ),
    );
  }
}
