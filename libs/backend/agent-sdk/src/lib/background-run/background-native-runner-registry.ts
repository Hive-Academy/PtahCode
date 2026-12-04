import { setMaxListeners } from 'node:events';
import type { Logger } from '@ptah-extension/vscode-core';
import { BackgroundRunError } from './background-run.errors';
import { BackgroundRunOwner } from './background-run-owner';
import type {
  BackgroundNativeRunnerKind,
  BackgroundRunRequest,
  IBackgroundNativeRunner,
  IBackgroundNativeRunnerRegistry,
} from './background-run.types';

export class BackgroundNativeRunnerRegistry implements IBackgroundNativeRunnerRegistry {
  private readonly runners = new Map<BackgroundNativeRunnerKind, IBackgroundNativeRunner>();
  private readonly owners = new Set<BackgroundRunOwner>();
  private readonly shutdownController = new AbortController();
  private shutdownPromise?: Promise<void>;

  constructor(private readonly logger: Pick<Logger, 'warn'>) {
    // Every open job listens once. The number of jobs is governed by dispatch.
    setMaxListeners(0, this.shutdownController.signal);
  }

  register(runner: IBackgroundNativeRunner): void {
    this.assertOpen('');
    this.runners.set(runner.kind, runner);
  }

  unregister(kind: BackgroundNativeRunnerKind): void {
    this.runners.delete(kind);
  }

  get(kind: BackgroundNativeRunnerKind): IBackgroundNativeRunner | undefined {
    return this.runners.get(kind);
  }

  openJob(request: BackgroundRunRequest): BackgroundRunOwner {
    this.assertOpen(request.providerId);
    const owner = new BackgroundRunOwner(request, this.shutdownController.signal);
    this.owners.add(owner);
    const removeOwner = () => { this.owners.delete(owner); };
    void owner.settled.then(removeOwner, removeOwner);
    return owner;
  }

  shutdownAll(budgetMs: number): Promise<void> {
    if (!this.shutdownPromise) {
      const owners = [...this.owners];
      const runners = [...this.runners.values()];
      const budget = Number.isFinite(budgetMs) ? Math.max(0, Math.min(budgetMs, 2_147_483_647)) : 0;
      const deadline = performance.now() + budget;
      this.shutdownPromise = Promise.resolve().then(() => this.finishShutdown(owners, runners, deadline));
      this.shutdownController.abort();
    }
    return this.shutdownPromise;
  }

  private assertOpen(providerId: string): void {
    if (this.shutdownPromise) {
      throw new BackgroundRunError('cancelled', { providerId, stage: 'acquire', code: 'host-shutting-down' });
    }
  }

  private async finishShutdown(
    owners: readonly BackgroundRunOwner[],
    runners: readonly IBackgroundNativeRunner[],
    deadline: number,
  ): Promise<void> {
    const pendingOwners = new Set(owners);
    const failedOwners = new Set<BackgroundRunOwner>();
    const pendingRunners = new Set(runners);
    const failedRunners = new Set<IBackgroundNativeRunner>();
    const ownerWaits = owners.map(async owner => {
      try {
        await owner.settled;
      } catch {
        failedOwners.add(owner);
      } finally {
        pendingOwners.delete(owner);
      }
    });
    const runnerWaits = runners.map(async runner => {
      try {
        await runner.shutdown(Math.max(0, Math.floor(deadline - performance.now())));
      } catch {
        failedRunners.add(runner);
      } finally {
        pendingRunners.delete(runner);
      }
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const budgetExpired = new Promise<void>(resolve => {
      timer = setTimeout(resolve, Math.max(0, deadline - performance.now()));
      timer.unref?.();
    });
    try {
      await Promise.race([Promise.all([...ownerWaits, ...runnerWaits]), budgetExpired]);
    } finally {
      clearTimeout(timer);
    }

    let failure: BackgroundRunError | undefined;
    for (const owner of [...failedOwners, ...pendingOwners]) {
      const ownerFailure = owner.forceAbort();
      failure ??= ownerFailure;
      this.logger.warn('settlement-timeout', { jobId: owner.jobId, providerId: owner.providerId, pid: owner.pid });
    }
    for (const runner of [...failedRunners, ...pendingRunners]) {
      this.logger.warn('settlement-timeout', { kind: runner.kind });
      failure ??= new BackgroundRunError('unreachable', { providerId: '', code: 'settlement-timeout' });
    }
    if (failure) {
      await Promise.allSettled(runners.map(async runner => runner.forceKill?.()));
      throw failure;
    }
  }
}
