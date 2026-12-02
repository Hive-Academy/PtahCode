import { inject, injectable, type DependencyContainer } from 'tsyringe';
import { z } from 'zod';
import { TOKENS, RpcUserError } from '@ptah-extension/vscode-core';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS, type IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type CliDetectionService,
  type LaneLimitLookupService,
  type PtahCliRegistry,
} from '@ptah-extension/cli-agent-runtime';
import {
  LANE_ROUTING_TOKENS,
  type RoutingEvidenceService,
} from '@ptah-extension/lane-routing';
import {
  loggableErrorName,
  usedPercent,
  type AgentRoutingEvidencePool,
  type LanePoolState,
  type AgentGetRoutingEvidenceParams,
  type AgentGetRoutingEvidenceResult,
  type CliDetectionResult,
  type RpcMethodName,
} from '@ptah-extension/shared';

const METHOD = 'agent:getRoutingEvidence';
const paramsSchema = z.object({}).strict();

@injectable()
export class RoutingEvidenceRpcHandlers {
  static readonly METHODS = [
    METHOD,
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.DI_CONTAINER)
    private readonly runtimeContainer: DependencyContainer,
    @inject(TOKENS.CLI_DETECTION_SERVICE)
    private readonly cliDetection: Pick<CliDetectionService, 'detectAll'>,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: Pick<IWorkspaceProvider, 'getConfiguration'>,
  ) {}

  register(): void {
    this.rpcHandler.registerMethod<
      AgentGetRoutingEvidenceParams,
      AgentGetRoutingEvidenceResult
    >(METHOD, async (params: unknown) => this.getRoutingEvidence(params));
  }

  private async getRoutingEvidence(
    params: unknown,
  ): Promise<AgentGetRoutingEvidenceResult> {
    if (!paramsSchema.safeParse(params === undefined ? {} : params).success) {
      throw new RpcUserError(
        `${METHOD}: invalid params — this method takes no parameters`,
        'INVALID_PARAMS',
      );
    }

    const token = LANE_ROUTING_TOKENS.ROUTING_EVIDENCE_SERVICE;
    if (!this.runtimeContainer.isRegistered(token, true)) {
      throw this.unavailable('routing evidence service is not registered');
    }

    try {
      const service = this.runtimeContainer.resolve<Pick<RoutingEvidenceService, 'read'>>(token);
      const rows = await this.listLaneRows();
      const pools = await this.readPools(rows);
      return await (pools ? service.read(rows, pools) : service.read(rows));
    } catch (error: unknown) {
      throw this.unavailable('routing evidence request failed', error);
    }
  }

  private async readPools(
    rows: readonly CliDetectionResult[],
  ): Promise<ReadonlyMap<CliDetectionResult, readonly AgentRoutingEvidencePool[]> | undefined> {
    const token = CLI_AGENT_RUNTIME_TOKENS.LANE_LIMIT_LOOKUP;
    if (!this.runtimeContainer.isRegistered(token, true)) return undefined;

    try {
      const lookup = this.runtimeContainer.resolve<Pick<LaneLimitLookupService, 'lookup'>>(token);
      const candidates = rows.filter((row) => row.installed && !row.disabled);
      const results = await lookup.lookup(candidates);
      const pools = new Map<CliDetectionResult, readonly AgentRoutingEvidencePool[]>();
      for (const { row, state, lookup: status } of results) {
        if (status === 'ok' && state.poolAlternatives) {
          pools.set(row, state.poolAlternatives.map(poolEvidence));
        }
      }
      return pools;
    } catch (error: unknown) {
      // degradation-audit: reported - a failed quota lookup is logged and only the
      // optional per-pool field is omitted; the catalog and funnels still return.
      this.logger.warn('Routing evidence quota lookup failed', { errorName: loggableErrorName(error) });
      return undefined;
    }
  }

  private async listLaneRows(): Promise<CliDetectionResult[]> {
    const detected = await this.cliDetection.detectAll();
    const disabledClis =
      this.workspace.getConfiguration<string[]>('ptah', 'agentOrchestration.disabledClis', []) ?? [];
    const rows = detected.map((row) =>
      disabledClis.includes(row.cli) ? { ...row, disabled: true } : row,
    );

    const token = CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_REGISTRY;
    if (!this.runtimeContainer.isRegistered(token, true)) return rows;

    try {
      const registry = this.runtimeContainer.resolve<Pick<PtahCliRegistry, 'listAgents'>>(token);
      const agents = await registry.listAgents();
      const ptahCliRows: CliDetectionResult[] = agents
        .filter((agent) => agent.enabled && agent.hasApiKey)
        .map((agent) => ({
          cli: 'ptah-cli',
          installed: true,
          messagingMode: 'queue',
          ptahCliId: agent.id,
          ptahCliName: agent.name,
          providerName: agent.providerName,
          providerId: agent.providerId,
        }));
      return [...rows, ...ptahCliRows];
    } catch (error: unknown) {
      // degradation-audit: optional-capability - retain system CLI evidence.
      this.logger.warn(`RPC: ${METHOD} could not list Ptah CLI lanes`, {
        errorName: loggableErrorName(error),
      });
      return rows;
    }
  }

  private unavailable(reason: string, error?: unknown): RpcUserError {
    this.logger.error(`RPC: ${METHOD} failed`, {
      reason,
      errorName: loggableErrorName(error),
    });
    return new RpcUserError(
      'Routing evidence is unavailable.',
      'PERSISTENCE_UNAVAILABLE',
    );
  }
}

function poolEvidence(pool: LanePoolState): AgentRoutingEvidencePool {
  const blocking = pool.reasons.find((reason) => reason.kind === 'window-limit');
  let current: (typeof pool.windows)[number] | undefined;
  for (const entry of pool.windows) {
    if (entry.state !== 'ok' && entry.state !== 'near-limit' && entry.state !== 'limit-reached') continue;
    if ((usedPercent(entry.window.used) ?? -1) > (usedPercent(current?.window.used) ?? -1)) current = entry;
  }
  const window = blocking?.window ?? current?.window;
  return {
    poolKey: pool.poolKey,
    label: pool.label,
    state: pool.state,
    usedPercent: usedPercent(window?.used) ?? null,
    resetAt: window?.resetsAt ?? blocking?.evidence.resetsAt ?? null,
  };
}
