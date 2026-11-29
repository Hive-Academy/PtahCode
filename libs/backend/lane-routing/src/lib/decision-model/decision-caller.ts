import { loggableErrorName } from '@ptah-extension/shared';

import type { LaneRoutingLogger } from '../lane-routing-logger';
import type {
  ModelDispatch,
  ModelRequestOutcome,
  SystemOneCaller,
} from '../pipeline/model-refine';
import { systemOneClientOptions } from '../pipeline/model-refine';
import type { OpenedCaller } from '../pipeline/phase-plan';
import { PrefillRateStore } from '../pipeline/prefill-rate.store';
import { DECISION_REQUEST_TIMEOUT_MS } from '../routing-constants';
import type {
  DecisionGuard,
  DecisionGuardRequest,
  DecisionGuardSettlement,
  DecisionGuardSkipCause,
} from './decision-guard';
import type { DecisionModelConfig } from './decision-model.config';
import { keyOf } from './decision-model.probe';
import type { DecisionModelKind } from './decision-model.types';
import type { StructuredDecisionCompleter } from './structured-decision.port';
import {
  SYSTEM_ONE_TIMEOUT_MS,
  SystemOneClient,
  type SystemOneCallFailure,
  type SystemOneCallResult,
  type SystemOneClientOptions,
} from './system-one.client';

export interface DecisionCallerDependencies {
  readonly config: DecisionModelConfig;
  readonly logger: LaneRoutingLogger;
  /**
   * Shared admission guard (R34, CE2-3). Optional until CE-W7b: when absent,
   * system-one requests take today's unguarded path and one line is logged.
   */
  readonly guard?: DecisionGuard;
  readonly structured?: StructuredDecisionCompleter;
  readonly readPrefillTokensPerSecond?: () => unknown;
  readonly seams?: {
    readonly monotonicNow?: () => number;
    readonly systemOne?: (options: SystemOneClientOptions) => SystemOneCaller;
  };
}

/** Opens and dispatches one decision-model request for each routing caller. */
export class DecisionCaller {
  private readonly rates = new PrefillRateStore();
  private unguardedNoted = false;

  constructor(private readonly deps: DecisionCallerDependencies) {}

  getConfiguredTimeoutMs(): number | null {
    return this.deps.config.getConfiguredTimeoutMs?.() ?? null;
  }

  async openCaller(): Promise<OpenedCaller> {
    const selection = this.deps.config.getSelection();
    if (selection.kind === 'unset') return { kind: 'unset' };
    if (selection.kind === 'structured') {
      const configuredPair = {
        provider: selection.providerId,
        model: selection.model,
      };
      if (this.deps.structured === undefined) {
        this.deps.logger.warn(
          '[lane-routing] structured decision port is not registered',
          { providerId: selection.providerId },
        );
        return { kind: 'blocked', cause: 'provider-error', configuredPair };
      }
      return {
        kind: 'structured',
        providerId: selection.providerId,
        model: selection.model,
      };
    }
    const configuredPair = {
      provider: systemOneProvider(selection.kind),
      model: selection.model,
    };
    try {
      // Resolve the target from the same selection used for a live 404 re-check.
      const target = await this.deps.config.resolveSystemOneTarget(selection);
      if (target === null) {
        return { kind: 'blocked', cause: 'unreachable', configuredPair };
      }
      if (selection.kind === 'jev' && target.apiKey === undefined) {
        return { kind: 'blocked', cause: 'auth', configuredPair };
      }
      return {
        kind: 'system-one',
        selection,
        target,
        provider: configuredPair.provider,
      };
    } catch (error: unknown) {
      this.deps.logger.warn(
        '[lane-routing] decision model target could not be resolved',
        { name: loggableErrorName(error) },
      );
      return { kind: 'blocked', cause: 'unreachable', configuredPair };
    }
  }

  dispatchFor(
    caller: OpenedCaller,
    budget?: {
      readonly signal: AbortSignal;
      readonly remainingMs: () => number;
      readonly maxTimeoutMs?: number;
    },
  ): ModelDispatch {
    if (caller.kind === 'structured') {
      const structured = this.deps.structured;
      if (structured === undefined) {
        throw new Error('structured decision port is not registered');
      }
      const ceiling =
        budget?.maxTimeoutMs !== undefined
          ? validBudgetMs(budget.maxTimeoutMs)
          : DECISION_REQUEST_TIMEOUT_MS;
      const cap =
        budget === undefined ? ceiling : validBudgetMs(budget.remainingMs());
      const timeoutMs = Math.floor(Math.min(cap, ceiling));
      const signal =
        timeoutMs <= 0 ? AbortSignal.abort() : AbortSignal.timeout(timeoutMs);
      return {
        kind: 'structured',
        completer: structured,
        providerId: caller.providerId,
        model: caller.model,
        signal:
          budget === undefined
            ? signal
            : AbortSignal.any([signal, budget.signal]),
        timeoutMs,
      };
    }
    if (caller.kind !== 'system-one') {
      throw new Error('decision model dispatch requires a caller');
    }
    const defaults = systemOneClientOptions(caller.target);
    const factory =
      this.deps.seams?.systemOne ??
      ((next: SystemOneClientOptions) =>
        new SystemOneClient(next, {
          logger:
            budget === undefined
              ? this.deps.logger
              : {
                  debug: (message, meta) =>
                    this.deps.logger.debug(message, meta),
                  info: (message, meta) => this.deps.logger.info(message, meta),
                  warn: (message, meta) => {
                    // The transport only sees its own timer when classifying fetch aborts.
                    if (
                      budget.signal.aborted &&
                      meta?.['cause'] === 'unreachable'
                    )
                      return;
                    this.deps.logger.warn(message, meta);
                  },
                  error: (message, meta) =>
                    this.deps.logger.error(message, meta),
                },
          ...(budget === undefined
            ? {}
            : {
                fetch: (url, init) =>
                  fetch(url, {
                    ...init,
                    signal:
                      init?.signal == null
                        ? budget.signal
                        : AbortSignal.any([init.signal, budget.signal]),
                  }),
              }),
        }));
    const maxTimeoutMs =
      budget?.maxTimeoutMs !== undefined
        ? validBudgetMs(budget.maxTimeoutMs)
        : caller.target.timeoutMs;
    const guard = this.deps.guard;
    if (guard === undefined) this.noteUnguarded();
    const guardRequest = {
      selection: caller.selection,
      target: caller.target,
    };
    return {
      kind: 'system-one',
      caller:
        budget === undefined
          ? guard === undefined
            ? factory(defaults)
            : {
                decide: (payload) =>
                  this.guardedDecide(
                    guard,
                    {
                      ...guardRequest,
                      warmMs: defaults.timeoutMs ?? SYSTEM_ONE_TIMEOUT_MS,
                      coldMs: defaults.coldTimeoutMs,
                    },
                    (budgetMs) =>
                      factory({
                        ...defaults,
                        timeoutMs: budgetMs,
                        // CE2-4: the guard picked the budget; no second residency probe.
                        coldTimeoutMs: undefined,
                      }).decide(payload),
                  ),
              }
          : {
              decide: (payload, timeoutCapMs) => {
                const timeoutMs = Math.min(
                  maxTimeoutMs,
                  Math.floor(
                    validBudgetMs(timeoutCapMs ?? budget.remainingMs()),
                  ),
                );
                if (guard === undefined) {
                  return factory({
                    ...defaults,
                    timeoutMs,
                    coldTimeoutMs: undefined,
                  }).decide(payload);
                }
                return this.guardedDecide(
                  guard,
                  {
                    ...guardRequest,
                    warmMs: timeoutMs,
                    coldMs: undefined,
                    signal: budget.signal,
                  },
                  (budgetMs) =>
                    factory({
                      ...defaults,
                      // Re-capped: the guard's probes spent part of the budget.
                      timeoutMs: Math.min(
                        budgetMs,
                        Math.floor(validBudgetMs(budget.remainingMs())),
                      ),
                      coldTimeoutMs: undefined,
                    }).decide(payload),
                );
              },
            },
      provider: caller.provider,
      model: caller.target.model,
      ...(defaults.keepAlive !== undefined
        ? { keepAlive: defaults.keepAlive }
        : {}),
      ...(budget === undefined
        ? {}
        : {
            admission: {
              ...budget,
              remainingMs: () => validBudgetMs(budget.remainingMs()),
              maxTimeoutMs,
              targetKey: keyOf(caller.selection, caller.target.baseUrl),
              rates: this.rates,
              configuredRate: this.configuredPrefillRate(),
              now: this.deps.seams?.monotonicNow ?? (() => performance.now()),
            },
          }),
    };
  }

  /**
   * Asks the guard, then sends at most one request. Every `send` ticket is
   * settled exactly once in the `finally` (D34), including a thrown error
   * and an aborted signal.
   */
  private async guardedDecide(
    guard: DecisionGuard,
    request: DecisionGuardRequest,
    send: (budgetMs: number) => Promise<SystemOneCallResult>,
  ): Promise<SystemOneCallResult> {
    const decision = await guard.admit(request);
    if (decision.kind === 'skip') {
      return skippedFailure(decision.cause, decision.detail);
    }
    let outcome: DecisionGuardSettlement = 'failed';
    try {
      const result = await send(decision.budgetMs);
      outcome = settlementOf(result, request.signal);
      return result;
    } catch (error: unknown) {
      outcome =
        request.signal?.aborted === true || isAbortError(error)
          ? 'aborted'
          : 'failed';
      throw error;
    } finally {
      guard.settle(decision.ticket, outcome);
    }
  }

  /** CE2-3 migration: one line per instance until the guard is required (CE-W7b). */
  private noteUnguarded(): void {
    if (this.unguardedNoted) return;
    this.unguardedNoted = true;
    // debug, not info: the route summary is the only info line for each decision.
    this.deps.logger.debug(
      '[lane-routing] decision guard is not registered; decision requests are not admission-checked',
    );
  }

  private configuredPrefillRate(): number | undefined {
    try {
      const value = this.deps.readPrefillTokensPerSecond?.();
      return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? value
        : undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable prefill setting is logged; the gate uses the measured rate.
      this.deps.logger.warn(
        '[lane-routing] decision model prefill setting could not be read',
        {
          name: loggableErrorName(error),
        },
      );
      return undefined;
    }
  }

  /** Re-check live 404/405 results; only a failed probe can mark unsupported. */
  async noteLive(
    caller: OpenedCaller,
    outcome: Pick<ModelRequestOutcome, 'sent' | 'succeeded' | 'notFoundDetail'>,
  ): Promise<void> {
    if (caller.kind !== 'system-one' || !outcome.sent) return;
    if (outcome.notFoundDetail !== null) {
      await this.deps.config.recheckAfterLiveNotFound(
        { selection: caller.selection, baseUrl: caller.target.baseUrl },
        outcome.notFoundDetail,
      );
      return;
    }
    if (outcome.succeeded) this.deps.config.recordLiveSuccess();
  }
}

function validBudgetMs(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** A guard skip as a typed failure; no request was sent (CE2-2). */
function skippedFailure(
  cause: DecisionGuardSkipCause,
  detail: string,
): SystemOneCallFailure {
  return {
    ok: false,
    cause: cause === 'unreachable' ? 'unreachable' : 'model-cold',
    detail,
    notFound: false,
    skipped: cause,
  };
}

function settlementOf(
  result: SystemOneCallResult,
  signal: AbortSignal | undefined,
): DecisionGuardSettlement {
  if (result.ok) return 'succeeded';
  return result.cause === 'timeout' || signal?.aborted === true
    ? 'aborted'
    : 'failed';
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  );
}

function systemOneProvider(
  kind: Exclude<DecisionModelKind, 'unset' | 'structured'>,
): 'ollama' | 'jev' {
  switch (kind) {
    case 'jev':
      return 'jev';
    case 'ollama':
    case 'ollama-cloud':
    case 'custom':
      return 'ollama';
  }
}
