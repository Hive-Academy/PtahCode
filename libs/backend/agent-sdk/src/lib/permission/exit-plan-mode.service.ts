import type { Logger } from '@ptah-extension/vscode-core';
import {
  isExitPlanModeToolInput,
  MESSAGE_TYPES,
  SessionId,
  TabId,
} from '@ptah-extension/shared';
import type { PermissionResult } from '../types/sdk-types/claude-sdk.types';
import type { WebviewManagerLike } from './ask-user-question.service';
import type { PlanApprovedCallbackRegistry } from '../helpers/plan-approved-callback-registry';

export interface ExitPlanResponse {
  approved: boolean;
}

export type RequestUserPermissionFn = (
  toolName: string,
  input: Record<string, unknown>,
  toolUseId?: string,
  sessionId?: SessionId,
  agentID?: string,
  signal?: AbortSignal,
  cliAgentResolver?: () => string | undefined,
  tabId?: TabId,
  routingHint?: string,
  unattendedDenyWindowMs?: number,
  childLabel?: string,
) => Promise<PermissionResult>;

export interface ExitPlanModeRoutingOptions {
  /** Display label of the child session that asked, when routed to its parent's tab. */
  readonly childLabel?: string;
  /**
   * Bounds how long the routed prompt waits for a human before it is denied.
   * Unset keeps the normal unbounded chat wait (the attended-session default).
   */
  readonly denyWindowMs?: number;
  /**
   * Whether to broadcast `PLAN_MODE_CHANGED` globally on approval. Default
   * `true`. `AutopilotStateService` on the frontend is one signal for the
   * whole app with no per-tab scoping, so a child-routed or Pi approval must
   * not flip the plan-mode indicator on whatever tab the user has open — pass
   * `false` for those cases.
   */
  readonly broadcastPlanModeChange?: boolean;
  /** Asks through a remote work item instead of the webview. */
  readonly remoteAsk?: () => Promise<PermissionResult>;
}

export class ExitPlanModeService {
  constructor(
    private readonly webviewManager: WebviewManagerLike,
    private readonly logger: Logger,
    private readonly requestUserPermission: RequestUserPermissionFn,
    private readonly planApprovals?: Pick<
      PlanApprovedCallbackRegistry,
      'notifyAll'
    >,
  ) {}

  async handleExitPlanMode(
    input: Record<string, unknown>,
    toolUseId: string,
    sessionId?: SessionId,
    signal?: AbortSignal,
    tabId?: TabId,
    options?: ExitPlanModeRoutingOptions,
  ): Promise<PermissionResult> {
    if (signal?.aborted) {
      return {
        behavior: 'deny' as const,
        message: 'Plan approval request was aborted',
      };
    }

    if (!isExitPlanModeToolInput(input)) {
      this.logger.warn(
        '[SdkPermissionHandler] Invalid ExitPlanMode input — missing plan field',
      );
      return {
        behavior: 'deny' as const,
        message: 'Invalid ExitPlanMode input format — plan field is required',
      };
    }

    this.logger.info(
      '[SdkPermissionHandler] Requesting user approval for ExitPlanMode (plan review)',
      {
        toolUseId,
        planLength: input.plan.length,
      },
    );

    const result = options?.remoteAsk
      ? await options.remoteAsk()
      : await this.requestUserPermission(
          'ExitPlanMode',
          input,
          toolUseId,
          sessionId,
          undefined,
          signal,
          undefined,
          tabId,
          undefined,
          options?.denyWindowMs,
          options?.childLabel,
        );

    if (result.behavior === 'allow') {
      if (sessionId) {
        try {
          this.planApprovals?.notifyAll({ sessionId, tabId, plan: input.plan });
        } catch {
          this.logger.warn(
            '[SdkPermissionHandler] Could not notify plan approval',
          );
        }
      }
      this.logger.info(
        '[SdkPermissionHandler] ExitPlanMode approved — SDK will clear context and begin execution',
      );
      if (options?.broadcastPlanModeChange !== false) {
        this.webviewManager
          .sendMessage('ptah.main', MESSAGE_TYPES.PLAN_MODE_CHANGED, {
            active: false,
          })
          .catch((error) => {
            this.logger.error(
              `[SdkPermissionHandler] Failed to send plan mode exited event`,
              { error },
            );
          });
      }
    } else {
      this.logger.info(
        '[SdkPermissionHandler] ExitPlanMode denied — agent stays in plan mode',
      );
    }

    return result;
  }
}
