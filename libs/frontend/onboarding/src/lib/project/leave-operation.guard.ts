import { Injectable, computed, inject, signal } from '@angular/core';
import type { CanDeactivateFn } from '@angular/router';
import { GithubSetupService } from '@ptah-extension/core';
import type { GithubOperationSnapshot } from '@ptah-extension/shared';
import { SetupProgressStore } from '../ready/setup-progress.store';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';
import { ProjectStepStore, isWorking } from './project-step.store';

export type LeaveChoice = 'stay' | 'cancel' | 'keep' | 'leave';

/** The one gate for each way out of the Project page. */
// The page lists it in its providers, so each visit gets its own instance.
@Injectable({ providedIn: 'root' })
export class LeaveOperationGate {
  private readonly step = inject(ProjectStepStore);
  private readonly workspace = inject(OnboardingWorkspaceStore);
  private readonly github = inject(GithubSetupService);
  private readonly announcer = inject(OnboardingAnnouncerService);
  private readonly progress = inject(SetupProgressStore);
  private readonly operationId = signal<string | null>(null);
  /** The user pressed Cancel here, so the dialog shows the settled result. */
  private readonly cancelled = signal(false);
  private decide: ((leave: boolean) => void) | null = null;

  /** The operation of the open dialog. */
  public readonly operation = computed<GithubOperationSnapshot | null>(() => {
    const id = this.operationId();
    return (
      this.github.state()?.operations.find((op) => op.operationId === id) ??
      null
    );
  });

  public async mayLeave(): Promise<boolean> {
    // A newer navigation replaces the one that waits in the dialog.
    this.finish(false);
    this.step.leaving.set(true);
    const work = this.step.attachedWork();
    if (work) {
      const leave = await new Promise<boolean>((resolve) => {
        this.decide = resolve;
        this.cancelled.set(false);
        this.operationId.set(work.operationId);
      });
      if (!leave) {
        if (!this.decide) {
          this.step.leaving.set(false);
          this.progress.abandon();
        }
        return false;
      }
    }
    this.step.detach();
    // A commit in flight must end first, or a folder could open after the departure.
    await this.workspace.abandonOpening();
    this.github.leaveSignIn();
    this.step.leaving.set(false);
    return true;
  }

  public choose(choice: LeaveChoice): void {
    const operation = this.operation();
    if (choice === 'cancel') {
      if (!operation) return;
      this.cancelled.set(true);
      void this.step.cancel(operation.operationId);
      return;
    }
    if (choice === 'keep' && operation)
      this.announcer.announce(
        `${operation.repository.name} keeps running. It will not open by itself.`,
      );
    this.finish(choice !== 'stay');
  }

  /** The work ended by itself: the user stays on the result. */
  public settle(): void {
    if (!this.decide) return;
    const operation = this.operation();
    if (operation && isWorking(operation)) return;
    if (!operation || !this.cancelled() || operation.state === 'succeeded')
      this.finish(false);
  }

  private finish(leave: boolean): void {
    const decide = this.decide;
    this.decide = null;
    this.operationId.set(null);
    decide?.(leave);
  }
}

export const leaveOperationGuard: CanDeactivateFn<{
  readonly leaveGate: LeaveOperationGate;
}> = (page) => page.leaveGate.mayLeave();
