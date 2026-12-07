/**
 * Lane tool-call counter (TASK_2026_597 component 16; TASK_2026_2423).
 *
 * Counts a lane's tool calls for the completion signal (`toolCalls`). It never
 * steers, asks or pauses a lane: lane budgets are token- and duration-based and
 * advisory only. TASK_2026_2423 removed the former repeat-call guard.
 *
 * One counter per tracked lane, dropped with the lane, and {@link reset} when
 * the caller starts a new turn on it. No timers; each segment costs at most one
 * set update.
 */

import type { CliOutputSegment } from '@ptah-extension/shared';

/** Bound on remembered call ids; the oldest id is dropped past this. */
const MAX_COUNTED_IDS = 512;

/**
 * Not decorated for tsyringe: the manager builds one per lane.
 */
export class LaneToolCallCounter {
  private toolCalls = 0;
  /** Call ids already counted, so start + completion segments count once. */
  private readonly countedIds = new Set<string>();

  /** Tool calls counted so far. */
  get toolCallCount(): number {
    return this.toolCalls;
  }

  /** Count one segment. Only `tool-call` and new id-carrying `command` segments count. */
  observe(segment: CliOutputSegment): void {
    if (this.isNewCall(segment)) this.toolCalls += 1;
  }

  /** Start counting afresh for a new task the caller sent to the lane. */
  reset(): void {
    this.toolCalls = 0;
    this.countedIds.clear();
  }

  /**
   * A `tool-call` always counts and remembers its id. A `command` segment
   * counts only when it carries a `toolCallId` not seen yet: OpenCode reports
   * shell calls only as `command`, while Codex emits a `tool-call` on start
   * and a `command` on completion with the same id.
   */
  private isNewCall(segment: CliOutputSegment): boolean {
    const id = segment.toolCallId;
    if (segment.type === 'tool-call') {
      if (id) this.rememberId(id);
      return true;
    }
    if (segment.type !== 'command' || !id || this.countedIds.has(id)) {
      return false;
    }
    this.rememberId(id);
    return true;
  }

  private rememberId(id: string): void {
    if (this.countedIds.size >= MAX_COUNTED_IDS) {
      const oldest = this.countedIds.values().next();
      if (!oldest.done) this.countedIds.delete(oldest.value);
    }
    this.countedIds.add(id);
  }
}
