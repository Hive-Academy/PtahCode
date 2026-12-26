/**
 * Usage analytics RPC handlers (TASK_2026_707 PR 2).
 *
 * `analytics:spendSummary` validates `{ range, workspace? }`, confines the
 * workspace to an open folder exactly like `session:stats-batch`, asks the
 * usage-analytics service for the summary and validates the result before it
 * leaves the host. Failures are logged with a real Error and answered with a
 * fixed, coded RPC error: the transport returns a plain Error's message
 * verbatim, so no path or provider detail reaches the caller.
 */

import { inject, injectable } from 'tsyringe';
import { TOKENS, RpcUserError } from '@ptah-extension/vscode-core';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import { USAGE_ANALYTICS_TOKENS } from '@ptah-extension/usage-analytics';
import type { UsageAnalyticsService } from '@ptah-extension/usage-analytics';
import {
  UsageSummaryParamsSchema,
  UsageSummarySchema,
} from '@ptah-extension/shared';
import type {
  RpcMethodName,
  UsageSummary,
  UsageSummaryParams,
} from '@ptah-extension/shared';
import { isAuthorizedWorkspace } from '../utils/workspace-authorization';
import { InFlightCoalescer } from './in-flight-coalescer';

const METHOD = 'analytics:spendSummary';
const DAY_MS = 86_400_000;

/**
 * Abort budget for one summary; the scan is bounded, the RPC must be too.
 * Below the 30 s client RPC timeout (`DEFAULT_RPC_TIMEOUT_MS`), not equal to
 * it: at 30_000 a scan that used the whole budget raced the client's own
 * timeout instead of returning first, which read as a silent RPC timeout
 * rather than this handler's own `PERSISTENCE_UNAVAILABLE` answer
 * (TASK startup-rpc-timeouts).
 */
const USAGE_SUMMARY_BUDGET_MS = 24_000;

@injectable()
export class AnalyticsRpcHandlers {
  static readonly METHODS = [
    METHOD,
  ] as const satisfies readonly RpcMethodName[];

  /**
   * One scan per `(range, workspace, utcDay)` at a time across the full
   * request budget; unchanged-ledger caching lives in `UsageAnalyticsService`.
   */
  private readonly inFlight = new InFlightCoalescer<UsageSummary>(
    USAGE_SUMMARY_BUDGET_MS,
  );
  /** Validated summary object references already parsed by `UsageSummarySchema`. */
  private readonly validatedSummaries = new WeakSet<UsageSummary>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    @inject(USAGE_ANALYTICS_TOKENS.USAGE_ANALYTICS_SERVICE)
    private readonly usageAnalytics: UsageAnalyticsService,
  ) {}

  register(): void {
    this.rpcHandler.registerMethod<UsageSummaryParams, UsageSummary>(
      METHOD,
      async (params: unknown) => this.usageSummary(params),
    );
  }

  private async usageSummary(params: unknown): Promise<UsageSummary> {
    const parsed = UsageSummaryParamsSchema.safeParse(params);
    if (!parsed.success) {
      const fields = parsed.error.issues
        .map((issue) => issue.path.join('.') || 'params')
        .join(', ');
      throw new RpcUserError(
        `Invalid ${METHOD} params (${fields})`,
        'INVALID_PARAMS',
      );
    }
    const request = parsed.data;

    const workspace = request.workspace ?? this.workspaceProvider.getWorkspaceRoot();
    if (workspace === undefined || workspace.length === 0) {
      throw new RpcUserError('No workspace is open.', 'WORKSPACE_NOT_OPEN');
    }
    if (!isAuthorizedWorkspace(workspace, this.workspaceProvider)) {
      this.logger.warn(
        `RPC: ${METHOD} rejected — workspace outside active workspace`,
      );
      throw new RpcUserError(
        'Workspace is not authorized.',
        'UNAUTHORIZED_WORKSPACE',
      );
    }

    const utcDay = Math.floor(Date.now() / DAY_MS);
    const key = JSON.stringify([request.range, workspace, utcDay]);
    // Keying by UTC day lets callers share one in-flight scan across its full
    // budget without ever joining across a UTC day boundary.
    return this.inFlight.run(key, () => this.runSummary(request, workspace));
  }

  private async runSummary(
    request: UsageSummaryParams,
    workspace: string,
  ): Promise<UsageSummary> {
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(), USAGE_SUMMARY_BUDGET_MS);
    timer.unref?.();
    try {
      const summary = await this.usageAnalytics.summarize(
        request,
        workspace,
        budget.signal,
      );
      if (
        typeof summary === 'object' &&
        summary !== null &&
        this.validatedSummaries.has(summary)
      ) {
        return summary;
      }
      const parsed = UsageSummarySchema.parse(summary);
      if (typeof summary === 'object' && summary !== null) {
        this.validatedSummaries.add(summary);
      }
      this.validatedSummaries.add(parsed);
      return parsed;
    } catch (error: unknown) {
      if (error instanceof RpcUserError) throw error;
      const errorObj =
        error instanceof Error ? error : new Error(String(error));
      this.logger.error(`RPC: ${METHOD} failed`, errorObj);
      throw new RpcUserError(
        'Usage summary is unavailable.',
        'PERSISTENCE_UNAVAILABLE',
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
