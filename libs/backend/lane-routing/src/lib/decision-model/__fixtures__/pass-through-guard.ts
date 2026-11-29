/**
 * Test-only decision guard: `admit` always returns `send` with the warm
 * budget and no load reservation, and probes nothing. Specs of decision
 * callers pass it where a real guard would probe a daemon (CE2-3).
 */
import type { LaneRoutingLogger } from '../../lane-routing-logger';
import {
  DecisionGuard,
  type DecisionGuardDecision,
  type DecisionGuardRequest,
  type DecisionGuardSettlement,
  type DecisionGuardTicket,
} from '../decision-guard';
import type { DecisionRoutingStatus } from '../decision-model.types';

const SILENT_LOGGER: LaneRoutingLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export class PassThroughDecisionGuard extends DecisionGuard {
  /** Every ticket `settle` received, with its outcome, in call order. */
  readonly settlements: {
    readonly ticket: DecisionGuardTicket;
    readonly outcome: DecisionGuardSettlement;
  }[] = [];

  constructor() {
    super(SILENT_LOGGER, {
      fetch: () =>
        Promise.reject(new Error('pass-through guard never fetches')),
    });
  }

  override async admit(
    request: DecisionGuardRequest,
  ): Promise<DecisionGuardDecision> {
    return {
      kind: 'send',
      ticket: {
        key: `${request.target.baseUrl}|${request.target.model}`,
        loads: false,
      },
      budgetMs: request.warmMs,
    };
  }

  override settle(
    ticket: DecisionGuardTicket,
    outcome: DecisionGuardSettlement,
  ): void {
    this.settlements.push({ ticket, outcome });
  }

  override async probeStatus(): Promise<DecisionRoutingStatus> {
    return {
      kind: 'unknown',
      target: 'unclassified',
      backoffRemainingMs: null,
    };
  }
}

export function passThroughGuard(): PassThroughDecisionGuard {
  return new PassThroughDecisionGuard();
}
