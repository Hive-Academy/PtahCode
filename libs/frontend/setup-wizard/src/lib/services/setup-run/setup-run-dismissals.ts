import { isOnboardingIdentityValue } from '@ptah-extension/core';
import type {
  SetupGenerationRunBinding,
  SetupGenerationTabBinding,
} from '@ptah-extension/shared';
import {
  MAX_SETUP_RUN_DISMISSALS,
  normalizeSetupWorkspacePath,
  type SetupRunDismissal,
  type StoredSetupRunRecord,
} from '../setup-run-persistence';
import type { SetupRunWorkflow } from '../setup-run.types';
import { workflowOfBinding } from './setup-run-binding';

function keyOf(marker: SetupRunDismissal): string {
  return JSON.stringify([
    normalizeSetupWorkspacePath(marker.workspacePath),
    marker.workflow,
    'backendRunId' in marker
      ? ['run', marker.backendRunId]
      : ['tab', marker.legacyTabId],
  ]);
}

/** Local passive-adoption exclusions, persisted with the run index. */
export class SetupRunDismissals {
  private readonly markers = new Map<string, SetupRunDismissal>();

  public restore(dismissals: readonly SetupRunDismissal[] = []): void {
    for (const marker of dismissals) {
      const key = keyOf(marker);
      this.markers.delete(key);
      this.markers.set(key, marker);
      if (this.markers.size > MAX_SETUP_RUN_DISMISSALS) {
        const oldest = this.markers.keys().next();
        if (!oldest.done) this.markers.delete(oldest.value);
      }
    }
  }

  public remember(record: StoredSetupRunRecord): void {
    const workspacePath = normalizeSetupWorkspacePath(record.workspacePath);
    const { workflow } = record;
    const backendRunId =
      record.backendRunId ??
      (workflow === 'analysis' ? record.analysisRunId : null);
    if (!workspacePath) return;
    if (isOnboardingIdentityValue(backendRunId))
      this.restore([{ workspacePath, workflow, backendRunId }]);
    if (record.legacyTab)
      this.restore([{ workspacePath, workflow, legacyTabId: record.id }]);
  }

  public has(
    workspace: string,
    workflow: SetupRunWorkflow,
    runId: string,
  ): boolean {
    return this.markers.has(
      keyOf({ workspacePath: workspace, workflow, backendRunId: runId }),
    );
  }

  public clear(
    workspace: string,
    workflow: SetupRunWorkflow,
    runId: string,
  ): boolean {
    return this.markers.delete(
      keyOf({ workspacePath: workspace, workflow, backendRunId: runId }),
    );
  }

  public hasPushedBinding(binding: SetupGenerationRunBinding): boolean {
    return this.has(
      binding.workspacePath,
      workflowOfBinding(binding.workflow),
      binding.runId,
    );
  }

  public hasLegacyTab(binding: SetupGenerationTabBinding): boolean {
    return this.markers.has(
      keyOf({
        workspacePath: binding.workspacePath,
        workflow: workflowOfBinding(binding.workflow),
        legacyTabId: binding.tabId,
      }),
    );
  }

  public snapshot(): SetupRunDismissal[] {
    return [...this.markers.values()];
  }
}
