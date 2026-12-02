import type { RouteCalibration, RouteSpawnFacts } from '@ptah-extension/shared';
import type { ChosenEntry, GateResult } from '../contracts/route-decide-result.schema';
import { ROUTE_RECORD_CAP } from '../routing-constants';

const MAX_DECISION_MODEL_ID_LENGTH = 128;

export interface RouteRecordReader {
  spawnFacts(routeId: string, phaseId: string): RouteSpawnFacts | null;
}

export class RouteRecordRegistry implements RouteRecordReader {
  private readonly routes = new Map<string, ReadonlyMap<string, RouteSpawnFacts>>();

  private readonly sessionRoutes = new Map<string, Map<string, ReadonlyMap<string, RouteSpawnFacts>>>();

  store(
    routeId: string,
    roster: readonly (GateResult['roster'][number] | Pick<ChosenEntry,
      'status' | 'phaseId' | 'executor' | 'model' | 'effort' | 'source' | 'modelProposal'>)[],
    decisionModel: string | null,
    options?: { readonly sessionId?: string; readonly calibration: RouteCalibration | null; readonly routedEfforts?: ReadonlyMap<string, string> },
  ): void {
    const phases = new Map<string, RouteSpawnFacts>();
    const modelId = decisionModel?.slice(0, MAX_DECISION_MODEL_ID_LENGTH) ?? null;
    for (const entry of roster) {
      if (entry.status !== 'chosen') continue;
      const routedEffort = options?.routedEfforts?.get(entry.phaseId);
      phases.set(entry.phaseId, {
        routeId,
        calibration: options?.calibration ?? null,
        phaseId: entry.phaseId,
        laneId: entry.executor.id,
        model: entry.model,
        effort: entry.effort,
        ...(routedEffort === undefined ? {} : { routedEffort }),
        source: entry.source,
        decisionModel: entry.modelProposal === null ? null : modelId,
        proposalConfidence: entry.modelProposal?.confidence ?? null,
      });
    }
    if (options?.sessionId !== undefined) {
      const routes = this.sessionRoutes.get(options.sessionId) ?? new Map<string, ReadonlyMap<string, RouteSpawnFacts>>();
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
    for (const routes of this.sessionRoutes.values()) {
      const phases = routes.get(routeId);
      if (phases) return phases.get(phaseId) ?? null;
    }
    return this.routes.get(routeId)?.get(phaseId) ?? null;
  }

  clearSession(sessionId: string): void {
    this.sessionRoutes.delete(sessionId);
  }

  clearAll(): void {
    this.sessionRoutes.clear();
  }
}
