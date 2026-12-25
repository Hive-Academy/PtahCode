import type {
  LaneAvailabilitySnapshot,
  LaneAvailabilitySource,
} from '@ptah-extension/agent-sdk';
import type { CliDetectionResult } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { AgentLimitWithEvidence } from './agent-limit-evidence.types';
import {
  findAgentLimit,
  laneBlock,
  laneHealthBlock,
  targetRowKey,
} from './mcp-core/agent-limit.state';
import type { AgentNamespace } from './types';

/** A value older than this is no longer an answer. */
export const SNAPSHOT_MAX_AGE_MS = 15 * 60_000;
/** A read of a value older than this starts a refresh. */
export const SNAPSHOT_REFRESH_MS = 60_000;
/**
 * How long a periodic refresh reuses the limit readings. Longer than
 * {@link SNAPSHOT_REFRESH_MS} because some usage readers start a CLI process
 * per read (`agy -p /usage`, `kimi web`). Resets and cooldowns are still
 * evaluated at the time of each refresh.
 */
export const LIMITS_REFRESH_MS = 5 * 60_000;
/** After this time a refresh is given up, so that the next one can start. */
export const REFRESH_TIME_LIMIT_MS = 30_000;

interface LimitReadings {
  readonly laneKeys: string;
  readonly limits: readonly AgentLimitWithEvidence[];
  readonly readAt: number;
}

/**
 * Whether any lane can take work, as one stored value for the delegate-first
 * gate. The gate reads it on each edit, so a read does no I/O.
 */
export class LaneAvailabilitySnapshotStore implements LaneAvailabilitySource {
  private value: {
    status: LaneAvailabilitySnapshot['status'];
    checkedAt: number;
  } | null = null;
  private readings: LimitReadings | null = null;
  /** Set by {@link refresh}: an event made the limit readings doubtful. */
  private limitsDue = true;
  private running: Promise<void> | null = null;

  constructor(
    private readonly agent: Pick<AgentNamespace, 'list' | 'limits'>,
    private readonly logger: Pick<Logger, 'debug'>,
    private readonly now: () => number = Date.now,
  ) {}

  read(): LaneAvailabilitySnapshot {
    if (this.age() > SNAPSHOT_REFRESH_MS) void this.ensureRefresh();
    return this.current();
  }

  async whenFresh(maxWaitMs: number): Promise<LaneAvailabilitySnapshot> {
    if (this.age() <= SNAPSHOT_MAX_AGE_MS) return this.read();
    await settledWithin(this.ensureRefresh(), maxWaitMs);
    return this.current();
  }

  refresh(): void {
    this.limitsDue = true;
    void this.ensureRefresh();
  }

  private age(): number {
    return this.value ? this.now() - this.value.checkedAt : Infinity;
  }

  private current(): LaneAvailabilitySnapshot {
    if (this.value && this.age() <= SNAPSHOT_MAX_AGE_MS) return this.value;
    return { status: 'unknown', checkedAt: this.value?.checkedAt ?? null };
  }

  /** The running refresh, or a new one. It never rejects. */
  private ensureRefresh(): Promise<void> {
    this.running ??= this.runRefresh().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runRefresh(): Promise<void> {
    const controller = new AbortController();
    const work = this.load(controller.signal).catch((error: unknown) => {
      // degradation-audit: reported - the last value stays in use until it is
      // too old, then the gate reads `unknown` and allows the edit.
      this.logFailure(error instanceof Error ? error.name : typeof error);
    });
    if (!(await settledWithin(work, REFRESH_TIME_LIMIT_MS))) {
      controller.abort();
      this.logFailure('time-limit');
    }
  }

  /** Reads and stores one value; an aborted load stores nothing. */
  private async load(signal: AbortSignal): Promise<void> {
    const rows = await this.agent.list();
    if (signal.aborted) return;
    const usable = rows.filter((row) => row.installed && !row.disabled);
    let status: LaneAvailabilitySnapshot['status'] = 'none';
    if (usable.length > 0) {
      const limits = await this.limitsOf(usable, signal);
      if (signal.aborted) return;
      if (!limits) {
        this.logFailure('no-limits');
        this.value = { status: 'unknown', checkedAt: this.now() };
        return;
      }
      const now = this.now();
      const open = usable
        .map((row) => findAgentLimit(limits, row))
        .filter(
          (limit) =>
            !limit || (!laneBlock(limit, now) && !laneHealthBlock(limit, now)),
        );
      // A lookup without an answer is not room, so it cannot refuse an edit.
      if (open.some((limit) => !lookupMissed(limit))) status = 'available';
      else if (open.length > 0) status = 'unknown';
    }
    this.value = { status, checkedAt: this.now() };
  }

  private async limitsOf(
    rows: readonly CliDetectionResult[],
    signal: AbortSignal,
  ): Promise<readonly AgentLimitWithEvidence[] | undefined> {
    const laneKeys = rows.map(targetRowKey).sort().join('\n');
    const last = this.readings;
    if (
      !this.limitsDue &&
      last?.laneKeys === laneKeys &&
      this.now() - last.readAt < LIMITS_REFRESH_MS
    ) {
      return last.limits;
    }
    // Cleared before the read: an event during the read asks for another one,
    // and a read that fails leaves no old readings to reuse.
    this.limitsDue = false;
    this.readings = null;
    const limits = await this.agent.limits?.(rows, {
      includeLocalEvidence: true,
      background: true,
      signal,
    });
    if (signal.aborted) return undefined;
    // A lookup that timed out still finishes in the background, so its answer
    // is ready for the next refresh.
    if (limits && !limits.some((limit) => limit.lookup === 'timeout')) {
      this.readings = { laneKeys, limits, readAt: this.now() };
    }
    return limits;
  }

  private logFailure(reason: string): void {
    this.logger.debug('[LaneAvailability] refresh failed', 'CodeExecutionMCP', {
      reason,
    });
  }
}

function lookupMissed(limit: AgentLimitWithEvidence | undefined): boolean {
  return limit?.lookup === 'failed' || limit?.lookup === 'timeout';
}

/** True when `work` settles within `ms`. The timer never holds the process. */
async function settledWithin(
  work: Promise<void>,
  ms: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work.then(() => true), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
