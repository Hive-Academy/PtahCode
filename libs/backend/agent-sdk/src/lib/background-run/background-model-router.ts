import {
  mapBackgroundAdmissionCause,
  toBackgroundMatrixProviderId,
  type BackgroundRoleCell,
} from '@ptah-extension/shared';
import { inject, injectable } from 'tsyringe';
import type { IBackgroundTargetResolver } from '../auth/background-target-resolver.port';
import { SDK_TOKENS } from '../di/tokens';
import { BackgroundEligibilityService, type BackgroundEligibilityFactsPort } from './background-eligibility.service';
import { backgroundProviderFailure, BackgroundRunError } from './background-run.errors';
import type { BackgroundRunOwner, BackgroundRunTerminalEvent } from './background-run-owner';
import {
  toBackgroundRunResultTarget,
  type BackgroundRunRequest,
  type BackgroundRunResult,
  type BackgroundRunTarget,
  type BackgroundTargetResolution,
  type IBackgroundModelRunner,
  type IBackgroundNativeRunnerRegistry,
} from './background-run.types';
import { SdkBackgroundRunner } from './sdk-background-runner';

/** Hosts bind one instance around their live, read-only facts adapter. */
export class BackgroundEligibilityFactsBinding {
  constructor(readonly facts: BackgroundEligibilityFactsPort) {}
}

function failureEvent(error: unknown): BackgroundRunTerminalEvent {
  if (error instanceof BackgroundRunError) return error;
  return backgroundProviderFailure(error) ?? { cause: 'unreachable' };
}

async function whileActive<T>(owner: BackgroundRunOwner, work: () => Promise<T>): Promise<T> {
  if (owner.signal.aborted) throw owner.classify();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(owner.classify());
    owner.signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const result = await Promise.race([Promise.resolve().then(() => {
      if (owner.signal.aborted) throw owner.classify();
      return work();
    }), aborted]);
    if (owner.signal.aborted) throw owner.classify();
    return result;
  } finally {
    owner.signal.removeEventListener('abort', onAbort);
  }
}

@injectable()
export class BackgroundModelRouter implements IBackgroundModelRunner {
  constructor(
    @inject(SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY)
    private readonly registry: IBackgroundNativeRunnerRegistry,
    @inject(SDK_TOKENS.SDK_BACKGROUND_TARGET_RESOLVER)
    private readonly targetResolver: IBackgroundTargetResolver,
    @inject(BackgroundEligibilityService)
    private readonly eligibility: Pick<BackgroundEligibilityService, 'decideCell'>,
    @inject(SdkBackgroundRunner)
    private readonly sdk: Pick<SdkBackgroundRunner, 'run'>,
  ) {}

  run(request: BackgroundRunRequest): Promise<BackgroundRunResult> {
    return this.runWithResolution(request, signal => this.targetResolver.resolveTarget(request, signal));
  }

  runResolved(request: BackgroundRunRequest, target: BackgroundRunTarget): Promise<BackgroundRunResult> {
    return this.runWithResolution(request, async () => target);
  }

  async runWithResolution(request: BackgroundRunRequest, resolve: BackgroundTargetResolution): Promise<BackgroundRunResult> {
    if (request.signal.aborted) {
      throw new BackgroundRunError('cancelled', { providerId: request.providerId });
    }

    let owner: BackgroundRunOwner;
    try {
      owner = this.registry.openJob(request);
    } catch (error) {
      if (error instanceof BackgroundRunError) throw error;
      throw new BackgroundRunError('unreachable', { providerId: request.providerId });
    }

    let result: BackgroundRunResult;
    try {
      const target = Object.freeze(await whileActive(owner, () => resolve(owner.signal)));
      owner.setTarget(target);
      const sdkEnhancement = target.runtime === 'claude-sdk' && request.role === 'enhancement';
      if (sdkEnhancement || (target.runtime === 'claude-sdk' && request.role === 'memory-curator')) {
        owner.disarmDeadline();
      }
      await whileActive(owner, () => this.targetResolver.assertTargetDispatchable(target));

      const cell: BackgroundRoleCell = request.role === 'setup'
        ? (request.toolPolicy === 'none' ? 'setup-tools-off' : 'setup-tools')
        : request.role;
      const providerId = toBackgroundMatrixProviderId(target.providerId);
      const decision = await whileActive(owner, () => this.eligibility.decideCell(cell, providerId, {
        isSavedPin: target.authSource === 'pinned',
        workspaceRoot: request.workspaceRoot,
        signal: owner.signal,
      }));
      if (!decision.dispatchable) {
        const refusal = mapBackgroundAdmissionCause(decision.cause ?? 'unsupported-on-host').router;
        throw owner.classify(refusal);
      }
      if (target.runtime !== 'claude-sdk' &&
          target.authSource === 'fallback-active' && decision.disclosures.includes('checked-on-open')) {
        throw owner.classify({ cause: 'auth' });
      }

      const runner = target.runtime === 'claude-sdk' ? this.sdk : this.registry.get(target.runtime);
      if (!runner) throw owner.classify({ cause: 'unsupported-on-host' });
      if (sdkEnhancement) owner.restartDeadline();
      const output = await whileActive(owner, () => runner.run(request, target, owner));
      result = { ...output, jobId: owner.jobId, target: toBackgroundRunResultTarget(target) };
    } catch (error) {
      const failure = failureEvent(error);
      // Inherited resolution can identify the provider before returning a target.
      if (!owner.providerId && error instanceof Error &&
          (error instanceof BackgroundRunError || failure.cause === 'auth' || failure.cause === 'quota') &&
          'providerId' in error && typeof error.providerId === 'string') {
        owner.setTarget({ providerId: error.providerId });
      }
      throw owner.classify(failure);
    } finally {
      await owner.settle();
    }
    if (owner.signal.aborted) throw owner.classify();
    return result;
  }
}
