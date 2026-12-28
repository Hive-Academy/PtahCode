/**
 * Capability matrix read (routing learning, item 7).
 *
 * `agent:getCapabilityMatrix` takes no params and returns the merged view:
 * one profile per family and model, one cell per task kind. Unknown cells
 * stay `{ kind: 'unknown' }`.
 *
 * The store supplies the merged view through its read port.
 */

import { inject, injectable, type DependencyContainer } from 'tsyringe';
import { TOKENS, RpcUserError } from '@ptah-extension/vscode-core';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { LANE_ROUTING_TOKENS, type CapabilityMatrixViewReader, type RotationStore } from '@ptah-extension/lane-routing';
import type {
  AgentCapabilityMatrixCell,
  AgentCapabilityMatrixProfile,
  AgentCapabilityMatrixValueCell,
  AgentGetCapabilityMatrixParams,
  AgentGetCapabilityMatrixResult,
  BenchmarkSourceSummary,
  RpcMethodName,
} from '@ptah-extension/shared';
import {
  BenchmarkSnapshotSchema,
  CAPABILITY_MATRIX_KINDS,
  CapabilityMatrixParamsSchema,
  CapabilityMatrixViewSchema,
  RotationPicksSchema,
  type ParsedCapabilityMatrixView,
} from './capability-matrix-rpc.schema';

const METHOD = 'agent:getCapabilityMatrix';


@injectable()
export class CapabilityMatrixRpcHandlers {
  static readonly METHODS = [
    METHOD,
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.DI_CONTAINER)
    private readonly runtimeContainer: DependencyContainer,
  ) {}

  register(): void {
    this.rpcHandler.registerMethod<
      AgentGetCapabilityMatrixParams,
      AgentGetCapabilityMatrixResult
    >(METHOD, async (params: unknown) => this.getCapabilityMatrix(params));
  }

  private async getCapabilityMatrix(
    params: unknown,
  ): Promise<AgentGetCapabilityMatrixResult> {
    const parsed = CapabilityMatrixParamsSchema.safeParse(
      params === undefined ? {} : params,
    );
    if (!parsed.success) {
      throw new RpcUserError(
        `${METHOD}: invalid params — this method takes no parameters`,
        'INVALID_PARAMS',
      );
    }

    if (
      !this.runtimeContainer.isRegistered(
        LANE_ROUTING_TOKENS.CAPABILITY_MATRIX_STORE,
        true,
      )
    ) {
      throw this.unavailable('capability matrix store is not registered');
    }

    let reader: CapabilityMatrixViewReader;
    try {
      reader = this.runtimeContainer.resolve<CapabilityMatrixViewReader>(
        LANE_ROUTING_TOKENS.CAPABILITY_MATRIX_STORE,
      );
    } catch (error: unknown) {
      throw this.unavailable('capability matrix store did not resolve', error);
    }

    let raw: unknown;
    try {
      raw = await reader.readMergedView();
    } catch {
      // A reader failure may include imported data or a local path.
      throw this.unavailable('capability matrix read failed');
    }

    const view = CapabilityMatrixViewSchema.safeParse(raw);
    if (!view.success) {
      throw this.unavailable('capability matrix view did not match the contract');
    }
    const result = toResult(view.data, sourceSummaries(raw));
    if (!this.runtimeContainer.isRegistered(LANE_ROUTING_TOKENS.ROTATION_STORE, true)) {
      return { ...result, lastPicks: [], lastPicksUnavailable: false };
    }
    try {
      const rotation = this.runtimeContainer.resolve<Pick<RotationStore, 'load'>>(
        LANE_ROUTING_TOKENS.ROTATION_STORE,
      );
      const { state, reason } = rotation.load();
      return {
        ...result,
        lastPicks: RotationPicksSchema.parse(state.entries),
        lastPicksUnavailable: reason !== null,
      };
    } catch (error: unknown) {
      this.logger.warn('RPC: rotation state could not be read', error instanceof Error ? error : new Error('rotation state read failed'));
      return { ...result, lastPicks: [], lastPicksUnavailable: true };
    }
  }

  private unavailable(message: string, error?: unknown): RpcUserError {
    const cause = error instanceof Error ? error : new Error(message);
    this.logger.error(`RPC: ${METHOD} failed`, cause);
    return new RpcUserError(
      'Capability matrix is unavailable.',
      'PERSISTENCE_UNAVAILABLE',
    );
  }
}

function sourceSummaries(raw: unknown): BenchmarkSourceSummary[] | undefined {
  const snapshot = BenchmarkSnapshotSchema.safeParse(raw);
  if (!snapshot.success) return undefined;
  const {
    benchmarkSources,
    unmatchedBySource,
    hasSeedOverride,
    packagedRows,
    staleBeforeMs,
  } = snapshot.data;
  const summaries: BenchmarkSourceSummary[] = [];
  for (const source of benchmarkSources.sources) {
    const { id, kind, enabled, weight } = source;
    const rows = kind === 'packaged' ? packagedRows : source.document.rows;
    const unmatchedCount = unmatchedBySource[id];
    if (!Object.hasOwn(unmatchedBySource, id) || unmatchedCount > rows.length) {
      return undefined;
    }

    let asOfMin: string | null = null;
    let asOfMax: string | null = null;
    const models = new Set<string>();
    const tasks = new Set<string>();
    for (const { asOf, modelId, taskKind } of rows) {
      if (!asOfMin || Date.parse(asOf) < Date.parse(asOfMin)) asOfMin = asOf;
      if (!asOfMax || Date.parse(asOf) > Date.parse(asOfMax)) asOfMax = asOf;
      models.add(modelId);
      tasks.add(taskKind);
    }
    const name = kind === 'packaged' ? 'Ptah' : source.document.name;
    summaries.push({
      id,
      kind,
      enabled,
      weight,
      // An imported display name can itself contain a path or URL.
      name: /[/\\]/.test(name) ? id : name,
      rowCount: rows.length,
      asOfMin,
      asOfMax,
      coverage: {
        modelCount: models.size,
        taskKinds: CAPABILITY_MATRIX_KINDS.filter((task) => tasks.has(task)),
      },
      stale: asOfMin !== null && Date.parse(asOfMin) < staleBeforeMs,
      unmatchedCount,
      overrideActive: hasSeedOverride,
    });
  }
  return summaries;
}

function toResult(
  view: ParsedCapabilityMatrixView,
  summaries: readonly BenchmarkSourceSummary[] | undefined,
): AgentGetCapabilityMatrixResult {
  return {
    ...(summaries && { sourceSummaries: summaries }),
    profiles: view.profiles.map((profile) => ({
      family: profile.family,
      model: profile.model,
      cells: toCells(profile.cells),
    })),
  };
}

function toCells(
  cells: ParsedCapabilityMatrixView['profiles'][number]['cells'],
): AgentCapabilityMatrixProfile['cells'] {
  return {
    plan: toCell(cells.plan),
    implement: toCell(cells.implement),
    review: toCell(cells.review),
    research: toCell(cells.research),
    tests: toCell(cells.tests),
    docs: toCell(cells.docs),
  };
}

function toCell(
  cell: ParsedCapabilityMatrixView['profiles'][number]['cells']['plan'],
): AgentCapabilityMatrixCell {
  if (cell.kind === 'unknown') return { kind: 'unknown' };
  const value: AgentCapabilityMatrixValueCell = {
    kind: 'value',
    score: cell.score,
    source: cell.source,
    sourceRef: cell.sourceRef ?? null,
    asOf: cell.asOf,
    stale: cell.stale,
    sampleCount: cell.sampleCount ?? null,
  };
  if (cell.note === undefined) return value;
  return { ...value, note: cell.note };
}
