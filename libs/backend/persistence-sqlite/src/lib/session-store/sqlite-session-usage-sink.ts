import { z } from 'zod';
import {
  appliedModelRateSchema,
  canonicalUsageProviderId,
  SESSION_RESIDUAL_MODEL_ID,
  SessionCostBasisSchema,
  UNATTRIBUTED_MODEL_ID,
} from '@ptah-extension/shared';
import type {
  FirstCallMetrics,
  SessionUsageContribution as LiveUsageContribution,
  SessionUsageSink,
  SessionUsageTotals,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  SessionStatsRepository,
  type SessionUsageContribution,
  usageExecutorTypeSchema,
  usagePhaseKindSchema,
} from './session-stats-repository';

const safeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const identifier = z.string().min(1);
const authority = z.enum(['provider-reported', 'model-priced', 'unpriced']);
const liveContributionSchema = z
  .object({
    sessionId: identifier,
    producer: z.enum([
      'sdk-owner',
      'codex-checkpoint',
      'cli-lane',
      'provider-session',
      'transcript-replay',
    ]),
    runId: identifier,
    nativeThreadId: identifier.nullable().optional(),
    accountRef: z.string().min(1).max(128).optional(),
    turnId: identifier.nullable(),
    eventKey: identifier,
    parentSessionId: identifier.nullable(),
    subagentId: identifier.nullable(),
    providerId: identifier.nullable(),
    occurredAtMs: safeInteger,
    revision: safeInteger,
    models: z
      .array(
        z
          .object({
            modelId: identifier.nullable(),
            inputTokens: safeInteger.nullable(),
            outputTokens: safeInteger.nullable(),
            cacheReadTokens: safeInteger.nullable(),
            cacheCreationTokens: safeInteger.nullable(),
            knownCostMicroUsd: safeInteger.nullable(),
            costAuthority: authority,
            costBasis: SessionCostBasisSchema.optional(),
            rate: appliedModelRateSchema.nullable().optional(),
          })
          .strict(),
      )
      .max(256),
    totalCostMicroUsd: safeInteger.nullable(),
    totalCostAuthority: authority,
    totalCostBasis: SessionCostBasisSchema.optional(),
    pricingVersion: identifier.nullable(),
    runCostSnapshot: z.boolean().optional(),
    workspaceKey: identifier.nullable().optional(),
    repositoryId: identifier.nullable().optional(),
    worktreePath: identifier.nullable().optional(),
    host: identifier.nullable().optional(),
    source: z.enum(['live', 'replay', 'estimated']).optional(),
    missingReason: z
      .enum([
        'no-usage-event',
        'partial-usage',
        'invalid-usage',
        'aborted-before-result',
        'failed-before-result',
        'sink-unavailable',
        'unmatched-provider-event',
        'source-unavailable',
      ])
      .nullable()
      .optional(),
    billable: z.boolean().optional(),
    coverageStartMs: safeInteger.nullable().optional(),
    coverageEndMs: safeInteger.nullable().optional(),
    phaseKind: usagePhaseKindSchema.nullable().optional(),
    executorType: usageExecutorTypeSchema.nullable().optional(),
    // Spend-ledger attribution (issue #1583); accepted here, not persisted.
    ownerKey: identifier.nullable().optional(),
    billingMode: z.enum(['subscription', 'api-key', 'unknown']).optional(),
  })
  .strict();

/** Serializes accepted contributions and reports every failed write to its caller. */
export class SqliteSessionUsageSink implements SessionUsageSink {
  private static readonly MAX_PENDING_WRITES = 256;
  private static readonly MAX_STARTUP_PAGES = 128;
  private tail: Promise<void> = Promise.resolve();
  private failedWrites = 0;
  private pendingWrites = 0;
  private finalizerTimer: ReturnType<typeof setInterval> | null = null;
  private startupPass: ReturnType<typeof setTimeout> | null = null;
  private finalizerPass: Promise<void> = Promise.resolve();
  private finalizerRunning = false;
  private liveSessionIdsProvider: (() => readonly string[]) | null = null;
  private startupScanPending = true;
  private providerChangedDuringPass = false;

  constructor(
    private readonly repository: SessionStatsRepository,
    private readonly logger: Pick<Logger, 'error'>,
  ) {}

  async recordFirstCall(sample: FirstCallMetrics): Promise<void> {
    try {
      await this.repository.insertFirstCall(sample);
    } catch {
      // Best effort only. Do not feed diagnostics or failedWrites/flush.
    }
  }

  recordUsage(raw: LiveUsageContribution): Promise<void> {
    const parsed = liveContributionSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.error(
        '[persistence-sqlite] rejected invalid session usage',
        parsed.error,
      );
      return Promise.reject(parsed.error);
    }
    if (this.pendingWrites >= SqliteSessionUsageSink.MAX_PENDING_WRITES) {
      const error = new Error('Session usage queue is full');
      this.failedWrites += 1;
      this.logger.error(
        '[persistence-sqlite] session usage queue overflow',
        error,
      );
      return Promise.reject(error);
    }
    this.pendingWrites += 1;
    const write = this.tail.then(async () => {
      await this.repository.recordEvent(this.toRows(parsed.data));
    });
    this.tail = write.then(
      () => {
        this.pendingWrites -= 1;
      },
      (error: unknown) => {
        this.pendingWrites -= 1;
        this.failedWrites += 1;
        this.logger.error(
          '[persistence-sqlite] session usage write failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      },
    );
    return write;
  }

  /** Reads after every write accepted before this call; a failed write does not block it. */
  async readSessionUsage(
    sessionId: string,
    producer: LiveUsageContribution['producer'],
  ): Promise<SessionUsageTotals | null> {
    await this.tail;
    return this.repository.getProducerUsageTotals(sessionId, producer);
  }

  requestFinalization(sessionId: string): Promise<void> {
    const write = this.tail.then(() =>
      this.repository.requestFinalization(sessionId),
    );
    this.tail = write.catch((error: unknown) => {
      this.failedWrites += 1;
      this.logger.error(
        '[persistence-sqlite] session finalization request failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    });
    return write;
  }

  resumeSession(sessionId: string): Promise<void> {
    const write = this.tail.then(() =>
      this.repository.resumeSession(sessionId),
    );
    this.tail = write.catch((error: unknown) => {
      this.failedWrites += 1;
      this.logger.error(
        '[persistence-sqlite] session resume failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    });
    return write;
  }

  setLiveSessionIdsProvider(provider: () => readonly string[]): void {
    this.liveSessionIdsProvider = provider;
    if (this.finalizerTimer !== null) {
      if (this.finalizerRunning) this.providerChangedDuringPass = true;
      else this.runFinalizerPass();
    }
  }

  /** One unref'd timer per store, with one bounded pass in flight. */
  startFinalizer(): void {
    if (this.finalizerTimer !== null) return;
    this.startupPass = setTimeout(() => {
      this.startupPass = null;
      this.runFinalizerPass();
    }, 0);
    this.startupPass.unref?.();
    this.finalizerTimer = setInterval(() => this.runFinalizerPass(), 60_000);
    this.finalizerTimer.unref?.();
  }

  private runFinalizerPass(): void {
    if (this.finalizerRunning) return;
    this.finalizerRunning = true;
    this.finalizerPass = (async () => {
      await this.tail;
      const provider = this.liveSessionIdsProvider;
      const startup = this.startupScanPending && provider !== null;
      if (startup && provider !== null) {
        let cursor: { updatedAtMs: number; sessionId: string } | null = null;
        for (
          let page = 0;
          page < SqliteSessionUsageSink.MAX_STARTUP_PAGES;
          page++
        ) {
          const result = await this.repository.reconcileStartupPage(
            cursor,
            provider(),
          );
          if (!result.full || result.nextCursor === null) {
            this.startupScanPending = false;
            break;
          }
          cursor = result.nextCursor;
          if (page === SqliteSessionUsageSink.MAX_STARTUP_PAGES - 1) {
            this.logger.error(
              '[persistence-sqlite] startup idle scan page limit reached',
              new Error('Startup idle scan stopped after 128 pages'),
            );
            this.startupScanPending = false;
            break;
          }
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      } else {
        await this.repository.reconcileFinalizations(
          Date.now(),
          30 * 60_000,
          false,
          provider?.() ?? [],
        );
      }
    })()
      .catch((error: unknown) => {
        this.logger.error(
          '[persistence-sqlite] session finalization pass failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      })
      .finally(() => {
        this.finalizerRunning = false;
        const providerChanged = this.providerChangedDuringPass;
        this.providerChangedDuringPass = false;
        if (
          providerChanged &&
          this.finalizerTimer !== null &&
          this.startupScanPending &&
          this.liveSessionIdsProvider !== null
        )
          this.runFinalizerPass();
      });
  }

  /** Waits for all writes accepted before this call, including failed writes. */
  async flush(): Promise<void> {
    if (this.startupPass !== null) {
      clearTimeout(this.startupPass);
      this.startupPass = null;
    }
    if (this.finalizerTimer !== null) {
      clearInterval(this.finalizerTimer);
      this.finalizerTimer = null;
    }
    await this.tail;
    await this.finalizerPass;
    if (this.startupScanPending && this.liveSessionIdsProvider !== null) {
      this.runFinalizerPass();
      await this.finalizerPass;
    }
    try {
      // One pending-only batch after queued quit-time finalization requests.
      await this.repository.reconcileFinalizations(
        Date.now(),
        30 * 60_000,
        false,
        this.liveSessionIdsProvider?.() ?? [],
        Date.now() + 500,
      );
    } catch (error: unknown) {
      // degradation-audit: reported - a failed finalizer pass cannot block shutdown.
      this.logger.error(
        '[persistence-sqlite] shutdown finalization pass failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    if (this.failedWrites > 0) {
      const count = this.failedWrites;
      this.failedWrites = 0;
      throw new Error(`${count} session usage writes failed`);
    }
  }

  private toRows(event: LiveUsageContribution): SessionUsageContribution[] {
    // Preserve the existing unprefixed live identity for in-flight retries.
    const eventKey = JSON.stringify([event.runId, event.eventKey]);
    const attributed = event.models.reduce((sum, model) => {
      const next = sum + (model.knownCostMicroUsd ?? 0);
      if (!Number.isSafeInteger(next)) throw new Error('Usage cost overflow');
      return next;
    }, 0);
    const rows = event.models.map((model): SessionUsageContribution => ({
      sessionId: event.sessionId,
      producer: event.producer,
      runId: event.runId,
      turnId: event.turnId ?? '',
      eventKey,
      accountRef: event.accountRef,
      modelId: model.modelId ?? UNATTRIBUTED_MODEL_ID,
      providerId: canonicalUsageProviderId(event.providerId, model.modelId),
      occurredAtMs: event.occurredAtMs,
      inputTokens: model.inputTokens,
      outputTokens: model.outputTokens,
      cacheReadTokens: model.cacheReadTokens,
      cacheWriteTokens: model.cacheCreationTokens,
      knownCostMicroUsd: model.knownCostMicroUsd,
      costAuthority: model.costAuthority,
      costBasis: model.costBasis,
      rate: model.rate ?? null,
      source: event.source ?? 'live',
      pricingVersion: event.pricingVersion,
      workspaceKey: event.workspaceKey ?? null,
      host: event.host ?? null,
      phaseKind: event.phaseKind ?? null,
      executorType: event.executorType ?? null,
      revision: event.revision,
      runCostSnapshot: event.runCostSnapshot,
      nativeThreadId: event.nativeThreadId ?? null,
      repositoryId: event.repositoryId ?? null,
      worktreePath: event.worktreePath ?? null,
      missingReason: event.missingReason ?? null,
      billable: event.billable ?? true,
      coverageStartMs: event.coverageStartMs ?? null,
      coverageEndMs: event.coverageEndMs ?? null,
    }));
    if (rows.length === 0) {
      rows.push({
        sessionId: event.sessionId,
        producer: event.producer,
        runId: event.runId,
        turnId: event.turnId ?? '',
        eventKey,
        accountRef: event.accountRef,
        modelId: UNATTRIBUTED_MODEL_ID,
        providerId: canonicalUsageProviderId(
          event.providerId,
          UNATTRIBUTED_MODEL_ID,
        ),
        occurredAtMs: event.occurredAtMs,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        knownCostMicroUsd: event.totalCostMicroUsd,
        costAuthority: event.totalCostAuthority,
        costBasis: event.totalCostBasis,
        source: event.source ?? 'live',
        pricingVersion: event.pricingVersion,
        workspaceKey: event.workspaceKey ?? null,
        host: event.host ?? null,
        phaseKind: event.phaseKind ?? null,
        executorType: event.executorType ?? null,
        revision: event.revision,
        runCostSnapshot: event.runCostSnapshot,
        nativeThreadId: event.nativeThreadId ?? null,
        repositoryId: event.repositoryId ?? null,
        worktreePath: event.worktreePath ?? null,
        missingReason: event.missingReason ?? null,
        billable: false,
        coverageStartMs: event.coverageStartMs ?? null,
        coverageEndMs: event.coverageEndMs ?? null,
      });
    }
    if (
      event.models.length > 0 &&
      event.totalCostMicroUsd !== null &&
      event.totalCostMicroUsd > attributed
    ) {
      rows.push({
        sessionId: event.sessionId,
        producer: event.producer,
        runId: event.runId,
        turnId: event.turnId ?? '',
        eventKey,
        accountRef: event.accountRef,
        modelId: SESSION_RESIDUAL_MODEL_ID,
        providerId: canonicalUsageProviderId(
          event.providerId,
          SESSION_RESIDUAL_MODEL_ID,
        ),
        occurredAtMs: event.occurredAtMs,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        knownCostMicroUsd: event.totalCostMicroUsd - attributed,
        costAuthority: event.totalCostAuthority,
        costBasis: event.totalCostBasis,
        source: event.source ?? 'live',
        pricingVersion: event.pricingVersion,
        workspaceKey: event.workspaceKey ?? null,
        host: event.host ?? null,
        phaseKind: event.phaseKind ?? null,
        executorType: event.executorType ?? null,
        revision: event.revision,
        runCostSnapshot: event.runCostSnapshot,
        nativeThreadId: event.nativeThreadId ?? null,
        repositoryId: event.repositoryId ?? null,
        worktreePath: event.worktreePath ?? null,
        missingReason: event.missingReason ?? null,
        billable: event.billable ?? true,
        coverageStartMs: event.coverageStartMs ?? null,
        coverageEndMs: event.coverageEndMs ?? null,
      });
    }
    return rows;
  }
}
