export interface RoutingBypassEvent {
  readonly eventId: string;
  readonly kind: 'pinned' | 'routed' | 'refusal' | 'subagent';
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly laneId?: string;
  readonly policy?: 'off' | 'advise' | 'enforce';
  readonly hasPinReason?: boolean;
  readonly occurredAt: number;
}

export interface AgentRoutingBypassCounts {
  routedSpawns: number;
  pinnedWithoutRoute: number;
  enforceRefusals: number;
  unroutedSubagentRuns: number;
  pinnedByPolicy: Record<NonNullable<RoutingBypassEvent['policy']>, number>;
  pinnedByPinReason: { withPinReason: number; withoutPinReason: number };
}

export interface AgentRoutingBypassSession extends AgentRoutingBypassCounts {
  readonly sessionId: string;
  readonly latestAt: number;
}

export interface AgentRoutingBypass {
  readonly totals: AgentRoutingBypassCounts;
  readonly sessions: readonly AgentRoutingBypassSession[];
  /** Queue saturation degrades the process-lifetime audit without dropping events. */
  readonly degraded: boolean;
  /** Invalid, unattributable or failed writes in this process. Saturation alone leaves this at zero. */
  readonly droppedCount: number;
}
