import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { OnboardingReadyStep } from '@ptah-extension/core';
import { OnboardingFlagService } from '../first-run/onboarding-flag.service';
import { STEP_URL, type SetupStep } from './ready-steps';

interface StepCredit {
  readonly step: OnboardingReadyStep;
  readonly outcome: 'done' | 'skipped';
}

@Injectable({ providedIn: 'root' })
export class SetupProgressStore {
  private readonly router = inject(Router);
  private readonly flags = inject(OnboardingFlagService);
  private attempt = 0;
  public readonly failure = signal<{
    target: SetupStep;
    credit?: StepCredit;
    origin: string;
  } | null>(null);

  /** The result that the Project page shows first, from a Review on Home. */
  public readonly reviewOperationId = signal<string | null>(null);

  public async goToStep(
    target: SetupStep,
    credit?: StepCredit,
  ): Promise<boolean> {
    const attempt = ++this.attempt;
    const origin = this.router.url;
    const url = STEP_URL[target];
    this.failure.set(null);
    let landed: boolean;
    try {
      landed = await this.router.navigateByUrl(url);
    } catch {
      // A rejected navigation has the same visible retry as a cancelled guard.
      landed = false;
    }
    if (attempt !== this.attempt) return false;
    if (!landed || this.router.url !== url) {
      if (this.router.url === origin)
        this.failure.set({ target, credit, origin });
      return false;
    }
    if (credit) this.flags.markStep(credit.step, credit.outcome);
    return true;
  }

  /** The user decided to stay, so a refused navigation is not a failure. */
  public abandon(): void {
    this.attempt++;
    this.failure.set(null);
  }

  public retry(): void {
    const failed = this.failure();
    if (failed && this.router.url === failed.origin)
      void this.goToStep(failed.target, failed.credit);
  }

  public follow(event: MouseEvent, target: SetupStep): void {
    if (
      event.ctrlKey ||
      event.shiftKey ||
      event.metaKey ||
      event.altKey ||
      event.button !== 0
    )
      return;
    event.preventDefault();
    void this.goToStep(target);
  }
}
