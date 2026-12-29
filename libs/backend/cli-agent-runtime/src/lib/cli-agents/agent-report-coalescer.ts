import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';

export const AGENT_REPORT_COALESCE_WINDOW_MS = 120_000;

export interface HeldReport {
  readonly message: string;
  readonly summary?: string;
  readonly envelopeBody: string;
  readonly heldAt: number;
  readonly deliverStandalone: () => Promise<void>;
  readonly markEnqueued: () => void;
}

type ExpireHandler = (report: HeldReport) => void | Promise<void>;

interface Slot {
  readonly report: HeldReport;
  readonly onExpire: ExpireHandler;
  readonly timer: ReturnType<typeof setTimeout>;
}

@injectable()
export class AgentReportCoalescer {
  private readonly slots = new Map<string, Slot>();

  constructor(
    @inject(TOKENS.LOGGER, { isOptional: true })
    private readonly logger: Logger | null = null,
  ) {}

  /** Read the held report without taking ownership of it. */
  peek(agentId: string): HeldReport | undefined {
    return this.slots.get(agentId)?.report;
  }

  /** Synchronous take gives either timer or completion sole ownership; the other sees no slot. */
  take(agentId: string): HeldReport | undefined {
    const slot = this.slots.get(agentId);
    if (!slot) return undefined;
    this.slots.delete(agentId);
    clearTimeout(slot.timer);
    return slot.report;
  }

  hold(agentId: string, report: HeldReport, onExpire: ExpireHandler): void {
    const old = this.slots.get(agentId);
    if (old) {
      this.take(agentId);
      void this.invokeExpire(agentId, old.onExpire, old.report);
    }
    const timer = setTimeout(() => {
      const taken = this.take(agentId);
      if (taken) void this.invokeExpire(agentId, onExpire, taken);
    }, AGENT_REPORT_COALESCE_WINDOW_MS);
    timer.unref();
    this.slots.set(agentId, { report, onExpire, timer });
  }

  /** Flush all held reports durably and await their expiry/standalone deliveries. */
  async dispose(): Promise<void> {
    const pending: Array<{
      readonly agentId: string;
      readonly report: HeldReport;
      readonly onExpire: ExpireHandler;
    }> = [];
    for (const [agentId, slot] of [...this.slots.entries()]) {
      const taken = this.take(agentId);
      if (!taken) continue;
      pending.push({ agentId, report: taken, onExpire: slot.onExpire });
    }
    await Promise.allSettled(
      pending.map(({ agentId, report, onExpire }) =>
        this.invokeExpire(agentId, onExpire, report),
      ),
    );
  }

  private async invokeExpire(
    agentId: string,
    onExpire: ExpireHandler,
    report: HeldReport,
  ): Promise<void> {
    try {
      await onExpire(report);
    } catch (error: unknown) {
      this.logger?.error(
        `[AgentReportCoalescer] Held report flush failed for ${agentId}`,
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }
}

/** The body cap applies to the exact final completion body. */
export function attachFinalReport(completion: string, report: string): string {
  const closing = '</agent-lane-completed>';
  if (!completion.endsWith(closing))
    throw new Error('Invalid completion envelope');
  return (
    completion.slice(0, -closing.length) +
    `\nClosing report:\n${report}\n` +
    closing
  );
}
