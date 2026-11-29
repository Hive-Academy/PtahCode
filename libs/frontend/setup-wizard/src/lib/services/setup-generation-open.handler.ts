import { Injectable, inject, signal } from '@angular/core';
import {
  TabManagerService,
  isActiveWorkspaceTabSet,
} from '@ptah-extension/chat-state';
import {
  SETUP_RUN_ENTRY,
  SurfaceRouterService,
  VSCodeService,
  onboardingHarnessTarget,
  type MessageHandler,
} from '@ptah-extension/core';
import {
  MESSAGE_TYPES,
  type SetupGenerationOpenPayload,
  type SetupGenerationWorkflow,
} from '@ptah-extension/shared';

const OPEN_FAILURE_NOTICE = 'Setup could not open. Try Continue again.';
const AGENT_OPEN_FAILURE_NOTICE =
  'Could not open Setup. Try the AI team builder or open a saved run from Setup.';

@Injectable({ providedIn: 'root' })
export class SetupGenerationOpenHandler implements MessageHandler {
  private readonly tabs = inject(TabManagerService);
  private readonly entry = inject(SETUP_RUN_ENTRY, { optional: true });
  private readonly router = inject(SurfaceRouterService);
  private readonly vscode = inject(VSCodeService);
  public readonly launchNotice = signal<string | null>(null);
  public readonly handledMessageTypes = [
    MESSAGE_TYPES.SETUP_GENERATION_OPEN,
  ] as const;

  public handleMessage(message: { type: string; payload?: unknown }): void {
    if (
      message.type !== MESSAGE_TYPES.SETUP_GENERATION_OPEN ||
      !this.isPayload(message.payload)
    )
      return;
    if (
      !isActiveWorkspaceTabSet(
        message.payload.workspacePath,
        this.tabs.activeWorkspacePath,
        this.vscode.config().workspaceRoot,
        this.vscode.config().isVSCode,
      )
    ) {
      console.debug(
        '[SetupGenerationOpenHandler] Ignored a generation open for another workspace',
      );
      return;
    }
    void this.open(message.payload.workflow);
  }

  private async open(workflow: SetupGenerationWorkflow): Promise<void> {
    this.launchNotice.set(null);
    const isAgentWorkflow = workflow === 'setup-agent-generation';
    const failureNotice = isAgentWorkflow
      ? AGENT_OPEN_FAILURE_NOTICE
      : OPEN_FAILURE_NOTICE;

    try {
      const result = this.entry
        ? await this.entry.openWorkflow(workflow, 'host')
        : isAgentWorkflow
          ? await this.router.navigateToSurface(
              'onboarding',
              onboardingHarnessTarget('configure-harness').subPath,
            )
          : await this.router.navigateToSurface('onboarding');
      if (result === 'failed') this.launchNotice.set(failureNotice);
    } catch {
      this.launchNotice.set(failureNotice);
    }
  }

  private isPayload(payload: unknown): payload is SetupGenerationOpenPayload {
    if (!payload || typeof payload !== 'object') return false;
    const value = payload as Record<string, unknown>;
    return (
      typeof value['workspacePath'] === 'string' &&
      value['workspacePath'].trim().length > 0 &&
      (value['workflow'] === 'setup-agent-generation' ||
        value['workflow'] === 'setup-project-prompt') &&
      (value['origin'] === 'analysis-result-continue' ||
        value['origin'] === 'independent-start')
    );
  }
}
