import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';

export const AGENT_REPORT_COALESCE_WINDOW_MS = 120_000;

/** Waits between attempts of a standalone delivery that failed; then it is given up. */
export const HELD_REPORT_RETRY_DELAYS_MS: readonly number[] = [
  15_000, 60_000, 300_000,
];

/** No later attempt can deliver the report, for example because its parent was deleted. */
export class PermanentReportRefusal extends Error {}

export interface HeldReport {
  readonly message: string;
  readonly summary?: string;
  readonly envelopeBody: string;
  readonly heldAt: number;
  /** The turn of the child that the report was written in. */
  readonly turn?: number;
  /**
   * Rejects when the report was not accepted: with {@link PermanentReportRefusal}
   * when that is final, with any other error when a later attempt can help.
   */
  readonly deliverStandalone: () => Promise<void>;
  readonly markEnqueued: () => void;
}

/**
 * Reports that one completion owns, oldest first. The owner must settle the
 * claim: the later reports of the child wait for it.
 */
export interface ClaimedReports {
  readonly reports: readonly HeldReport[];
  /** The completion carries the reports. */
  accept(): void;
  /**
   * The completion does not carry the reports: they go alone now, and one that
   * is not accepted waits for its retry. Resolves to the number accepted. Does
   * nothing when the claim is already settled.
   */
  release(): Promise<number>;
}

interface QueuedReport {
  readonly report: HeldReport;
  failures: number;
  /** When the report goes alone if no completion claimed it. */
  dueAt: number;
}

interface ReportQueue {
  /** In the order the child sent them; a report leaves when its outcome is known. */
  readonly entries: QueuedReport[];
  /** Runs for the first entry only, so no report passes an older one. */
  timer?: ReturnType<typeof setTimeout>;
  /** Pending while a standalone delivery or a completion owns the first entries. */
  owner?: Promise<void>;
}

/**
 * The only owner of the final reports that no completion and no inbox has yet,
 * and of the reports that a child sent after them.
 */
@injectable()
export class AgentReportCoalescer {
  private readonly queues = new Map<string, ReportQueue>();
  private disposed = false;

  constructor(
    @inject(TOKENS.LOGGER, { isOptional: true })
    private readonly logger: Logger | null = null,
  ) {}

  /** The reports of `key` that have no outcome yet, oldest first. */
  pending(key: string): readonly HeldReport[] {
    return this.queues.get(key)?.entries.map((entry) => entry.report) ?? [];
  }

  /** Hold `report` for its completion; at the end of the window it goes alone. */
  hold(key: string, report: HeldReport): void {
    this.add(key, report, Date.now() + AGENT_REPORT_COALESCE_WINDOW_MS);
  }

  /**
   * Send `report` behind the pending reports of `key`. It does not wait for a
   * completion, so the older ones do not either: all go alone now, in order. A
   * report that waits for a retry keeps its delay.
   */
  sendBehind(key: string, report: HeldReport): void {
    const now = Date.now();
    for (const entry of this.queues.get(key)?.entries ?? [])
      if (entry.failures === 0) entry.dueAt = now;
    this.add(key, report, now);
  }

  /**
   * Claim the reports of `turn` and of earlier turns for a completion, never one
   * of a later turn. Waits while another owner has them: a report that is
   * being sent alone either arrives before the completion or joins it.
   */
  async claim(key: string, turn: number): Promise<ClaimedReports | undefined> {
    const belongs = ({ report }: QueuedReport): boolean =>
      (report.turn ?? turn) <= turn;
    for (;;) {
      const queue = this.queues.get(key);
      const first = queue?.entries[0];
      if (!queue || !first || !belongs(first)) return undefined;
      if (!queue.owner) return this.claimFrom(key, queue, belongs);
      await queue.owner;
    }
  }

  /**
   * Deliver every pending report now. Also waits for the deliveries and the
   * completions that own a report at this time.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const [key, queue] of [...this.queues]) this.advance(key, queue);
    while (this.queues.size > 0)
      await Promise.all([...this.queues.values()].map((queue) => queue.owner));
  }

  private add(key: string, report: HeldReport, dueAt: number): void {
    const queue: ReportQueue = this.queues.get(key) ?? { entries: [] };
    this.queues.set(key, queue);
    queue.entries.push({ report, failures: 0, dueAt });
    this.advance(key, queue);
  }

  private claimFrom(
    key: string,
    queue: ReportQueue,
    belongs: (entry: QueuedReport) => boolean,
  ): ClaimedReports {
    const later = queue.entries.findIndex((entry) => !belongs(entry));
    const claimed = queue.entries.slice(0, later === -1 ? undefined : later);
    const giveUp = this.own(key, queue);
    let settled = false;
    return {
      reports: claimed.map((entry) => entry.report),
      accept: () => {
        if (settled) return;
        settled = true;
        queue.entries.splice(0, claimed.length);
        giveUp();
      },
      release: async () => {
        if (settled) return 0;
        settled = true;
        let accepted = 0;
        for (const entry of claimed) {
          const outcome = await this.deliverFirst(key, queue, entry);
          if (outcome === 'waiting') break;
          if (outcome === 'accepted') accepted += 1;
        }
        giveUp();
        return accepted;
      },
    };
  }

  /** Take the first entries of a free queue; the returned call gives them up. */
  private own(key: string, queue: ReportQueue): () => void {
    clearTimeout(queue.timer);
    let resolve!: () => void;
    queue.owner = new Promise<void>((done) => (resolve = done));
    return () => {
      queue.owner = undefined;
      resolve();
      this.advance(key, queue);
    };
  }

  /** Arm the timer of the first entry, or drop an empty queue. */
  private advance(key: string, queue: ReportQueue): void {
    if (queue.owner) return;
    clearTimeout(queue.timer);
    const [first] = queue.entries;
    if (!first) {
      this.queues.delete(key);
      return;
    }
    if (this.disposed) {
      void this.deliverAlone(key, queue, first);
      return;
    }
    queue.timer = setTimeout(
      () => void this.deliverAlone(key, queue, first),
      Math.max(0, first.dueAt - Date.now()),
    );
    queue.timer.unref();
  }

  private async deliverAlone(
    key: string,
    queue: ReportQueue,
    first: QueuedReport,
  ): Promise<void> {
    const giveUp = this.own(key, queue);
    await this.deliverFirst(key, queue, first);
    giveUp();
  }

  /** One attempt for the first entry. Never rejects; only `waiting` keeps the entry. */
  private async deliverFirst(
    key: string,
    queue: ReportQueue,
    first: QueuedReport,
  ): Promise<'accepted' | 'waiting' | 'lost'> {
    try {
      await first.report.deliverStandalone();
      queue.entries.shift();
      return 'accepted';
    } catch (error: unknown) {
      const cause = error instanceof Error ? error : new Error(String(error));
      const delayMs =
        this.disposed || cause instanceof PermanentReportRefusal
          ? undefined
          : HELD_REPORT_RETRY_DELAYS_MS[first.failures];
      first.failures += 1;
      if (delayMs === undefined) {
        queue.entries.shift();
        this.logger?.error(
          `[AgentReportCoalescer] Held report of ${key} is lost: not accepted after ${first.failures} attempt(s)`,
          cause,
        );
        return 'lost';
      }
      first.dueAt = Date.now() + delayMs;
      this.logger?.warn(
        `[AgentReportCoalescer] Held report of ${key} not accepted; retry in ${delayMs} ms`,
        cause,
      );
      return 'waiting';
    }
  }
}

/**
 * The envelope body. The summary is emitted only when it ADDS information.
 * Callers that have no separate summary pass the message itself (the report
 * RPC allows `summary === message`), and a byte-identical repeat renders the
 * same text twice inside the envelope — the parent's model reads it twice and
 * the parent chat shows it twice (TASK_2026_466 defect 3). Any other
 * difference, however small, is kept: only an exact repeat is provably
 * redundant.
 */
export function reportBody(message: string, summary?: string): string {
  const trimmedSummary = summary?.trim();
  const summaryAddsInformation =
    !!trimmedSummary && trimmedSummary !== message.trim();
  return summaryAddsInformation ? `${trimmedSummary}\n\n${message}` : message;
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
