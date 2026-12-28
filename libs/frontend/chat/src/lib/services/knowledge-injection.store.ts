import { Injectable, computed, signal } from '@angular/core';
import {
  MESSAGE_TYPES,
  type KnowledgeInjectedEventPayload,
  type KnowledgeInjectedPassageWire,
} from '@ptah-extension/shared';
import type { MessageHandler } from '@ptah-extension/core';

/**
 * Injections kept per session. Bounded so a long session cannot grow the map
 * without limit; the oldest entry is dropped, which loses a strip the user has
 * most likely already scrolled past.
 */
const MAX_INJECTIONS_PER_SESSION = 100;

/** Sessions kept at all, for the same reason. */
const MAX_SESSIONS = 32;

/** One injection, as the turn strip shows it. */
export interface KnowledgeInjectionRecord {
  readonly sessionId: string;
  readonly baseId: string;
  readonly decisionArea: string;
  readonly toolName: string;
  readonly passages: readonly KnowledgeInjectedPassageWire[];
  readonly tokenCount: number;
  readonly injectedAt: number;
}

/**
 * The `knowledge:injected` intake behind the "Knowledge used" turn strip
 * (U9 limit 5).
 *
 * **How an injection is attributed to a turn, stated plainly.** The payload
 * carries `injectedAt` and no turn id, because the host injects from a hook
 * that knows nothing about the renderer's turn grouping. The strip therefore
 * asks for the injections that arrived inside the turn's own time window
 * (`startTs` to `settledEndTs`, or to now while the turn is live). That is an
 * attribution by arrival time, not an identity: an injection that lands in the
 * gap between two turns is shown against the turn that was open when it
 * arrived. Adding a turn id to the payload would need the hook to know the
 * renderer's grouping, which it does not and should not.
 *
 * Nothing here calls an RPC. It is a push sink, so a session with no
 * injections has no cost at all.
 */
@Injectable({ providedIn: 'root' })
export class KnowledgeInjectionStore implements MessageHandler {
  /** Injections per session, oldest first. */
  private readonly bySession = signal<
    ReadonlyMap<string, readonly KnowledgeInjectionRecord[]>
  >(new Map());

  /** Every session that has at least one injection, for a test or a debug view. */
  public readonly sessionIds = computed(() => [...this.bySession().keys()]);

  public readonly handledMessageTypes = [
    MESSAGE_TYPES.KNOWLEDGE_INJECTED,
  ] as const;

  public handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type !== MESSAGE_TYPES.KNOWLEDGE_INJECTED) return;
    const payload = message.payload as
      | KnowledgeInjectedEventPayload
      | undefined;
    if (!payload || typeof payload.sessionId !== 'string') return;
    // An injection with no passages is nothing to show: the host announces
    // only what it actually put into the turn, so this should not happen, but
    // an empty strip would be a worse answer than no strip.
    if (!Array.isArray(payload.passages) || payload.passages.length === 0) {
      return;
    }

    this.bySession.update((current) => {
      const next = new Map(current);
      const existing = next.get(payload.sessionId) ?? [];
      const appended = [...existing, toRecord(payload)].slice(
        -MAX_INJECTIONS_PER_SESSION,
      );
      next.set(payload.sessionId, appended);
      if (next.size > MAX_SESSIONS) {
        const oldest = next.keys().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      return next;
    });
  }

  /** Every injection of a session, oldest first. */
  public forSession(
    sessionId: string | null,
  ): readonly KnowledgeInjectionRecord[] {
    if (sessionId === null) return [];
    return this.bySession().get(sessionId) ?? [];
  }

  /**
   * The injections that arrived inside one turn's window.
   *
   * `from` is the turn's start; `to` is its settled end, or `null` while the
   * turn is still live, which leaves the window open-ended. A turn with no
   * known start cannot be attributed and gets nothing, rather than everything.
   */
  public forTurn(
    sessionId: string | null,
    from: number | null,
    to: number | null,
  ): readonly KnowledgeInjectionRecord[] {
    if (from === null) return [];
    return this.forSession(sessionId).filter(
      (record) =>
        record.injectedAt >= from && (to === null || record.injectedAt <= to),
    );
  }

  /** Forgets one session, for a closed tab. */
  public forgetSession(sessionId: string): void {
    this.bySession.update((current) => {
      if (!current.has(sessionId)) return current;
      const next = new Map(current);
      next.delete(sessionId);
      return next;
    });
  }
}

function toRecord(
  payload: KnowledgeInjectedEventPayload,
): KnowledgeInjectionRecord {
  return {
    sessionId: payload.sessionId,
    baseId: payload.baseId,
    decisionArea: payload.decisionArea,
    toolName: payload.toolName,
    passages: payload.passages,
    tokenCount: payload.tokenCount,
    injectedAt: payload.injectedAt,
  };
}
