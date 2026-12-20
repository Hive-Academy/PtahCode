import { createHash, randomUUID } from 'node:crypto';
import { isPathWithinRoots, type McpCallerBinding } from '@ptah-extension/platform-core';
import { normalizeWorkspaceRoot, NO_WORKSPACE_KEY, type SpawnRoutingWarning } from '@ptah-extension/shared';
import type { RouteNamespace } from '../namespace-builders/route-namespace.builder';
import type { SpawnRouteAudit } from './spawn-route-resolver';

/** The authenticated lane's stable agent ID is its own attribution session. */
export function laneAttributionSession(
  agentId: string | undefined,
  binding: McpCallerBinding | undefined,
): string | undefined {
  return binding?.kind === 'agent' && binding.capability === 'privileged' &&
    binding.agentId === agentId ? agentId : undefined;
}

export function owningSpawnWorkspace(cwd: string | undefined, folders: readonly string[]): string | undefined {
  if (!cwd) return undefined;
  let best: string | undefined;
  for (const folder of folders) {
    const key = normalizeWorkspaceRoot(folder);
    if (key && key !== NO_WORKSPACE_KEY && (best === undefined || key.length > best.length) &&
        isPathWithinRoots(cwd, [folder])) best = key;
  }
  return best;
}

interface SpawnAuditContext {
  readonly sessionId: string | undefined;
  readonly workspaceRoot: () => string | undefined;
  readonly debug: (message: string) => void;
}

type AuditRoute = Pick<RouteNamespace, 'recordBypass' | 'noteBypassDropped'> | undefined;

function record(
  route: AuditRoute,
  ctx: SpawnAuditContext,
  audit: SpawnRouteAudit,
  kind: 'pinned' | 'routed' | 'refusal',
  laneId: string | undefined,
  eventId: (sessionId: string) => string,
): void {
  if (audit.policy === 'off') return;
  try {
    const recorder = route?.recordBypass;
    if (!recorder) return;
    if (!ctx.sessionId) {
      ctx.debug('[MCP] Spawn audit skipped: caller session unresolved');
      return;
    }
    const workspaceRoot = ctx.workspaceRoot();
    if (!workspaceRoot) {
      ctx.debug('[MCP] Spawn audit skipped: workspace unresolved');
      route?.noteBypassDropped?.();
      return;
    }
    recorder.call(route, {
      eventId: eventId(ctx.sessionId),
      kind,
      sessionId: ctx.sessionId,
      workspaceRoot,
      laneId,
      policy: audit.policy,
      hasPinReason: audit.hasPinReason,
      occurredAt: Date.now(),
    });
  } catch {
    try {
      route?.noteBypassDropped?.();
      ctx.debug('[MCP] Spawn audit failed');
    } catch {
      // A failing audit or logger must never affect a spawn.
    }
  }
}

export function auditSpawnStart(
  route: AuditRoute,
  ctx: SpawnAuditContext,
  audit: SpawnRouteAudit,
  agentId: string,
  laneId: string,
  warnings?: readonly SpawnRoutingWarning[],
): void {
  const replacement = warnings?.find((warning) => warning.code === 'pin-not-user-named');
  if (replacement) {
    record(route, ctx, audit, 'routed', laneId, () => agentId);
    // The router can pick the same lane on its own. Then nothing was refused.
    if (replacement.ignoredLane !== replacement.startedLane) {
      record(route, ctx, audit, 'refusal', replacement.ignoredLane, () => 'ignored-pin:' + agentId);
    }
    return;
  }
  switch (audit.intent) {
    case 'pinned':
      record(route, ctx, audit, 'pinned', laneId, () => agentId);
      break;
    case 'route':
    case 'route-plus-pin':
      record(route, ctx, audit, 'routed', laneId, () => agentId);
      break;
    case 'unpinned':
      if (audit.laneSelectedBy === 'ranking') {
        record(route, ctx, audit, 'routed', laneId, () => agentId);
      }
      break;
    case 'resume':
      break;
  }
}

export function auditSpawnRefusal(
  route: AuditRoute,
  ctx: SpawnAuditContext,
  audit: SpawnRouteAudit,
  refusal: { readonly code: string },
  args: { readonly cli?: string; readonly ptahCliId?: string; readonly force?: boolean; readonly idempotencyKey?: string },
): void {
  if (refusal.code !== 'policy-unjustified-pin') return;
  const { force, idempotencyKey } = args;
  record(route, ctx, audit, 'refusal', args.ptahCliId ?? args.cli, (sessionId) => {
    const id = !force && idempotencyKey
      ? createHash('sha256').update(sessionId + '\0' + idempotencyKey).digest('hex')
      : randomUUID();
    return 'refusal:' + id;
  });
}
