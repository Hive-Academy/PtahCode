import type { SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import {
  normalizeWorkspaceRoot,
  type AgentRoutingBypassCounts,
  type AgentRoutingBypassSession,
  type RoutingBypassEvent,
} from '@ptah-extension/shared';

type Counts = Omit<AgentRoutingBypassCounts, 'pinnedByPolicy' | 'pinnedByPinReason'> & {
  off: number;
  advise: number;
  enforce: number;
  withPinReason: number;
  withoutPinReason: number;
};
const empty = (): Counts => ({
  routedSpawns: 0, pinnedWithoutRoute: 0, enforceRefusals: 0, unroutedSubagentRuns: 0,
  off: 0, advise: 0, enforce: 0, withPinReason: 0, withoutPinReason: 0,
});
function toCounts({ off, advise, enforce, withPinReason, withoutPinReason, ...counts }: Counts): AgentRoutingBypassCounts {
  return {
    ...counts,
    pinnedByPolicy: { off, advise, enforce },
    pinnedByPinReason: { withPinReason, withoutPinReason },
  };
}

export class SqliteRoutingBypassStore {
  constructor(private readonly connection: Pick<SqliteConnectionService, 'db'>) {}

  async insertIfAbsent(event: RoutingBypassEvent): Promise<void> {
    this.connection.db.prepare(`
      INSERT INTO routing_bypass_events
        (event_id, kind, session_id, workspace_root, lane_id, policy, has_pin_reason, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING
    `).run(
      event.eventId, event.kind, event.sessionId, normalizeWorkspaceRoot(event.workspaceRoot),
      event.laneId ?? null, event.policy ?? null,
      event.hasPinReason === undefined ? null : Number(event.hasPinReason), event.occurredAt,
    );
  }

  async aggregate(window: { readonly sinceMs: number; readonly workspaceRoot: string }): Promise<{
    readonly totals: AgentRoutingBypassCounts;
    readonly sessions: readonly AgentRoutingBypassSession[];
  }> {
    const rows = this.connection.db.prepare(`
      SELECT session_id AS sessionId, MAX(occurred_at) AS latestAt,
        COUNT(*) FILTER (WHERE kind = 'routed') AS routedSpawns,
        COUNT(*) FILTER (WHERE kind = 'pinned') AS pinnedWithoutRoute,
        COUNT(*) FILTER (WHERE kind = 'refusal') AS enforceRefusals,
        COUNT(*) FILTER (WHERE kind = 'subagent') AS unroutedSubagentRuns,
        COUNT(*) FILTER (WHERE kind = 'pinned' AND policy = 'off') AS off,
        COUNT(*) FILTER (WHERE kind = 'pinned' AND policy = 'advise') AS advise,
        COUNT(*) FILTER (WHERE kind = 'pinned' AND policy = 'enforce') AS enforce,
        COUNT(*) FILTER (WHERE kind = 'pinned' AND has_pin_reason = 1) AS withPinReason,
        COUNT(*) FILTER (WHERE kind = 'pinned' AND has_pin_reason = 0) AS withoutPinReason
      FROM routing_bypass_events
      WHERE occurred_at >= ? AND workspace_root = ?
      GROUP BY session_id
      ORDER BY latestAt DESC, sessionId ASC
    `).all(window.sinceMs, normalizeWorkspaceRoot(window.workspaceRoot)) as Array<
      Counts & { sessionId: string; latestAt: number }
    >;
    const totals = empty();
    const keys = Object.keys(totals) as Array<keyof Counts>;
    for (const row of rows) {
      for (const key of keys) totals[key] += row[key];
    }
    const sessions = rows.slice(0, 50).map(({ sessionId, latestAt, ...counts }) => ({
      sessionId, latestAt, ...toCounts(counts),
    }));
    return { totals: toCounts(totals), sessions };
  }
}
