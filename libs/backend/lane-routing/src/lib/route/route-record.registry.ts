import { SYSTEM_CLI_TYPES, type RouteCalibration, type RouteSpawnFacts, type SystemCliType } from '@ptah-extension/shared';
import type { ChosenEntry, GateResult } from '../contracts/route-decide-result.schema';
import type { KnownPhaseExecutor, PhaseKind } from '../ranking/hard-constraints';
import { ROUTE_RECORD_CAP } from '../routing-constants';

const MAX_DECISION_MODEL_ID_LENGTH = 128;

export interface RouteRecordReader {
  spawnFacts(routeId: string, phaseId: string): RouteSpawnFacts | null;
  spawnContext?(routeId: string, phaseId: string): RoutePhaseContext | null;
}

type RouteExecutor =
  | { readonly kind: 'lane'; readonly selector: { readonly cli: SystemCliType } | { readonly ptahCliId: string } }
  | { readonly kind: 'subagent'; readonly selector: { readonly role: string } | { readonly phaseKind: PhaseKind } }
  | { readonly kind: 'child-session'; readonly selector: null };

interface PhaseContext {
  readonly phaseKind: PhaseKind;
  readonly earlierAuthors: readonly KnownPhaseExecutor[];
}

export interface RoutePhaseContext extends PhaseContext {
  readonly executor: RouteExecutor;
  readonly calibration: RouteCalibration | null;
}

interface RecordedPhase {
  readonly facts: RouteSpawnFacts;
  readonly context: RoutePhaseContext | null;
}

function routeExecutor(executor: ChosenEntry['executor']): RouteExecutor | null {
  switch (executor.kind) {
    case 'lane': {
      if (executor.ptahCliId !== undefined) return { kind: 'lane', selector: { ptahCliId: executor.ptahCliId } };
      const cli = SYSTEM_CLI_TYPES.find((candidate) => candidate === executor.cli);
      return cli === undefined ? null : { kind: 'lane', selector: { cli } };
    }
    case 'subagent':
      if (executor.role !== undefined) return { kind: 'subagent', selector: { role: executor.role } };
      return executor.phaseKind === undefined ? null : { kind: 'subagent', selector: { phaseKind: executor.phaseKind } };
    case 'child-session':
      return { kind: 'child-session', selector: null };
  }
}

export class RouteRecordRegistry implements RouteRecordReader {
  private readonly routes = new Map<string, ReadonlyMap<string, RecordedPhase>>();

  private readonly sessionRoutes = new Map<string, Map<string, ReadonlyMap<string, RecordedPhase>>>();

  store(
    routeId: string,
    roster: readonly (GateResult['roster'][number] | Pick<ChosenEntry,
      'status' | 'phaseId' | 'executor' | 'model' | 'effort' | 'source' | 'modelProposal'>)[],
    decisionModel: string | null,
    options?: {
      readonly sessionId?: string;
      readonly calibration: RouteCalibration | null;
      readonly routedEfforts?: ReadonlyMap<string, string>;
      readonly phaseContexts?: ReadonlyMap<string, PhaseContext>;
    },
  ): void {
    const phases = new Map<string, RecordedPhase>();
    const modelId = decisionModel?.slice(0, MAX_DECISION_MODEL_ID_LENGTH) ?? null;
    const calibration = options?.calibration ?? null;
    for (const entry of roster) {
      if (entry.status !== 'chosen') continue;
      const routedEffort = options?.routedEfforts?.get(entry.phaseId);
      const facts: RouteSpawnFacts = {
        routeId,
        calibration,
        phaseId: entry.phaseId,
        laneId: entry.executor.id,
        model: entry.model,
        effort: entry.effort,
        ...(routedEffort === undefined ? {} : { routedEffort }),
        source: entry.source,
        decisionModel: entry.modelProposal === null ? null : modelId,
        proposalConfidence: entry.modelProposal?.confidence ?? null,
      };
      const phase = options?.phaseContexts?.get(entry.phaseId);
      const executor = routeExecutor(entry.executor);
      const context = phase && executor ? {
        phaseKind: phase.phaseKind,
        earlierAuthors: phase.earlierAuthors.map((author) => ({ ...author })),
        executor,
        calibration,
      } : null;
      phases.set(entry.phaseId, { facts, context });
    }
    if (options?.sessionId !== undefined) {
      const routes = this.sessionRoutes.get(options.sessionId) ?? new Map<string, ReadonlyMap<string, RecordedPhase>>();
      routes.set(routeId, phases);
      this.sessionRoutes.set(options.sessionId, routes);
      return;
    }
    this.routes.set(routeId, phases);
    if (this.routes.size > ROUTE_RECORD_CAP) {
      const oldest = this.routes.keys().next();
      if (!oldest.done) this.routes.delete(oldest.value);
    }
  }

  spawnFacts(routeId: string, phaseId: string): RouteSpawnFacts | null {
    return this.lookup(routeId, phaseId)?.facts ?? null;
  }

  spawnContext(routeId: string, phaseId: string): RoutePhaseContext | null {
    return this.lookup(routeId, phaseId)?.context ?? null;
  }

  private lookup(routeId: string, phaseId: string): RecordedPhase | null {
    for (const routes of this.sessionRoutes.values()) {
      const phases = routes.get(routeId);
      if (phases) return phases.get(phaseId) ?? null;
    }
    return this.routes.get(routeId)?.get(phaseId) ?? null;
  }

  clearSession(sessionId: string): void {
    this.sessionRoutes.delete(sessionId);
  }

  clearRoute(routeId: string): void {
    this.routes.delete(routeId);
    for (const [sessionId, routes] of this.sessionRoutes) {
      routes.delete(routeId);
      if (routes.size === 0) this.sessionRoutes.delete(sessionId);
    }
  }

  clearAll(): void {
    this.sessionRoutes.clear();
  }
}
