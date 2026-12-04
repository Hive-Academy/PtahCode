import { normalizeWorkspaceRoot, NO_WORKSPACE_KEY, type RoutingBypassEvent } from '@ptah-extension/shared';
import { z } from 'zod';
import type { LaneOutcomeLogger } from '../lane-outcome-logger';
import type { SqliteRoutingBypassStore } from './sqlite-routing-bypass.store';

const nonBlank = z.string().refine((value) => value.trim().length > 0);
const eventSchema = z.object({
  eventId: nonBlank,
  kind: z.enum(['pinned', 'routed', 'refusal', 'subagent']),
  sessionId: nonBlank,
  workspaceRoot: nonBlank.refine((root) => normalizeWorkspaceRoot(root) !== NO_WORKSPACE_KEY),
  laneId: nonBlank.optional(),
  policy: z.enum(['off', 'advise', 'enforce']).optional(),
  hasPinReason: z.boolean().optional(),
  occurredAt: z.number().int().nonnegative(),
});

export interface RoutingBypassRecorderPort {
  record(event: RoutingBypassEvent): void;
  /** Counts an event the caller could not build (R2-8: no silent loss). */
  noteDropped?(): void;
}

export class RoutingBypassRecorder implements RoutingBypassRecorderPort {
  private readonly queue: RoutingBypassEvent[] = [];
  private scheduled?: ReturnType<typeof setImmediate>;
  private flushing?: Promise<void>;
  private degraded = false;
  private droppedCount = 0;

  constructor(
    private readonly store: Pick<SqliteRoutingBypassStore, 'insertIfAbsent'>,
    private readonly logger: LaneOutcomeLogger,
    private readonly batchSize = 1000,
  ) {}

  record(event: RoutingBypassEvent): void {
    const parsed = eventSchema.safeParse(event);
    if (!parsed.success) {
      this.logger.warn('Invalid routing bypass event', { errorName: parsed.error.name });
      this.noteDropped();
      return;
    }
    if (this.queue.length >= this.batchSize && !this.degraded) {
      this.degraded = true;
      this.logger.warn('Routing bypass write queue saturated');
    }
    this.queue.push(parsed.data);
    this.schedule();
  }

  noteDropped(): void {
    this.degraded = true;
    this.droppedCount++;
  }

  status(): { readonly degraded: boolean; readonly droppedCount: number } {
    return { degraded: this.degraded, droppedCount: this.droppedCount };
  }

  private schedule(): void {
    if (this.scheduled || this.flushing) return;
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined;
      void this.flushBatch();
    });
  }

  private flushBatch(): Promise<void> {
    if (this.flushing) return this.flushing;
    const batch = this.queue.splice(0, this.batchSize);
    this.flushing = this.write(batch).finally(() => {
      this.flushing = undefined;
      if (this.queue.length) this.schedule();
    });
    return this.flushing;
  }

  private async write(events: RoutingBypassEvent[]): Promise<void> {
    for (const event of events) {
      try {
        await this.store.insertIfAbsent(event);
      } catch (error: unknown) {
        this.noteDropped();
        // An unavailable database fails every write; log the first and every 100th.
        if (this.droppedCount === 1 || this.droppedCount % 100 === 0) {
          this.logger.warn('Routing bypass write failed', {
            errorName: error instanceof Error ? error.name : 'Unknown',
            droppedCount: this.droppedCount,
          });
        }
      }
    }
  }

  async drain(): Promise<void> {
    while (this.scheduled || this.flushing || this.queue.length) {
      if (this.scheduled) clearImmediate(this.scheduled);
      this.scheduled = undefined;
      await this.flushBatch();
    }
  }
}
