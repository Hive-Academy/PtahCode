import { freemem } from 'node:os';
import { SharedMemoryGate, type MemoryAdmissionTicket } from '../cli-agents/shared-memory-gate';
import type { SessionChildSettings } from './session-child-settings';
import type { SessionChildRegistry, SessionChildReservation } from './session-child.registry';

/** One admission owns only its queue state. The spawner owns the reservation and record. */
export class SessionMemoryTicket implements MemoryAdmissionTicket {
  pending = true;
  waiting = false;
  didTimeOut = false;
  constructor(readonly id: string) {}
  isPending(): boolean { return this.pending; }
  queued(): void { this.waiting = true; }
  dequeued(): void { this.waiting = false; }
  admitted(): void { this.pending = false; }
  timedOut(): void { this.pending = false; this.didTimeOut = true; }
  cancel(): void { this.pending = false; }
}

export class SessionSlotTicket extends SessionMemoryTicket {
  reservation?: SessionChildReservation;
}

/** Capacity waits use their own FIFO, before a ticket can enter the memory FIFO. */
export class SessionSlotAdmission {
  private readonly gate: SharedMemoryGate<SessionSlotTicket>;

  constructor(registry: SessionChildRegistry, settings: () => SessionChildSettings) {
    this.gate = new SharedMemoryGate({
      canStart: (ticket) => {
        ticket.reservation = registry.reserveSlot(settings().maxConcurrent) ?? undefined;
        return ticket.reservation !== undefined;
      },
      timeoutMs: () => settings().spawnQueueTimeoutMs,
      stoppedBeforeAdmission: () => new Error('Session cancelled before slot admission'),
      stoppedWhileWaiting: () => new Error('Session cancelled while waiting for a slot'),
      timeoutError: () => new Error('Session waited for a slot and timed out'),
    });
  }

  wait(ticket: SessionSlotTicket): Promise<void> { return this.gate.wait(ticket); }
  cancel(ticket: SessionSlotTicket): void { ticket.cancel(); this.wake(); }
  wake(): void { this.gate.wake(true); }
}

/** Session adapter for the same FIFO and timer implementation used by lanes. */
export class SessionMemoryAdmission {
  private readonly gate: SharedMemoryGate<SessionMemoryTicket>;

  constructor(private readonly settings: () => Pick<SessionChildSettings, 'minFreeMemoryGb' | 'spawnQueueTimeoutMs'>,
    private readonly freeMemory: () => number = freemem) {
    this.gate = new SharedMemoryGate({
      canStart: () => {
        const threshold = this.settings().minFreeMemoryGb;
        return threshold === 0 || this.freeMemory() >= threshold * 1024 ** 3;
      },
      timeoutMs: () => this.settings().spawnQueueTimeoutMs,
      stoppedBeforeAdmission: () => new Error('Session cancelled before memory admission'),
      stoppedWhileWaiting: () => new Error('Session cancelled while waiting for memory'),
      timeoutError: () => new Error('Session waited for memory and timed out'),
    });
  }

  wait(ticket: SessionMemoryTicket): Promise<void> { return this.gate.wait(ticket); }
  cancel(ticket: SessionMemoryTicket): void { ticket.cancel(); this.gate.wake(); }
  wake(): void { this.gate.wake(); }
}
