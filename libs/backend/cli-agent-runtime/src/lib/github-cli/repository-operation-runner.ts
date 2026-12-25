import { randomUUID } from 'node:crypto';
import { checkTargetAbsent, CloneDestinationStore } from './clone-destination';
import {
  cloneWorkspace,
  preparePrivateStage,
  removeEmptyStageSafely,
  type CloneWorkspaceFsHooks,
  type PreparedStage,
} from './clone-workspace';
import { pathRules } from './gh-paths';
import type {
  AccountGeneration,
  CreateAttempt,
  FolderIdentity,
  GhApiResult,
  GhCreateInput,
  GhCreateOutcome,
  GhProcessPort,
  GhRepository,
  GhResolverPort,
  GhUseLockPort,
  GithubApiPort,
  OperationRecord,
  OwnerChoiceGrant,
  OwnerNameBlock,
  OwnerWindowId,
} from './github-ports';
import {
  canonicalRepositoryTarget,
  parseRepositoryTarget,
  validateCreateTarget,
} from './repository-target';

const DEFAULT_API_TIMEOUT_MS = 60_000;

const SETTLED_ACCESS = new Set<OperationRecord['access']>([
  'verified',
  'read-only',
  'empty',
  'declined',
]);

export type OperationFailure = NonNullable<OperationRecord['failure']>;

export type RunnerResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: OperationFailure };

export type StartOperationInput = {
  readonly requestId: string;
  readonly expectedLogin: string;
  readonly accountGeneration: AccountGeneration;
  readonly destinationId: string;
  readonly expectedChildPath: string;
} & (
  | { readonly kind: 'clone'; readonly repository: string }
  | {
      readonly kind: 'create';
      readonly owner: string;
      readonly ownerChoiceId: string;
      readonly retryId?: string;
      readonly name: string;
      readonly description?: string;
      readonly visibility: 'private' | 'public';
    }
  | { readonly kind: 'clone-created'; readonly operationId: string }
);

export interface AccountSession {
  readonly accountGeneration: AccountGeneration;
  readonly login: string;
  readonly actorId: string;
}

export interface RunnerOperationView {
  readonly record: OperationRecord;
  readonly retryId?: string;
}

export interface RepositoryOperationRunnerOptions {
  readonly api: GithubApiPort;
  readonly processes: GhProcessPort;
  readonly lock: GhUseLockPort;
  readonly gitResolver: GhResolverPort;
  readonly ghResolver: GhResolverPort;
  readonly destinations: CloneDestinationStore;
  readonly getAccountSession: () => AccountSession | null;
  readonly isExternalBusy?: () => boolean;
  readonly onChange?: () => void;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly apiTimeoutMs?: number;
  readonly fsHooks?: CloneWorkspaceFsHooks;
  readonly retryCommandStop?: () => Promise<boolean>;
}

interface StopResolution {
  readonly stop: 'confirmed' | 'unconfirmed';
  readonly retainedPath?: string;
  readonly nextState?: 'cancelled' | 'unconfirmed';
  readonly failure?: OperationFailure;
}

interface InternalOperation {
  ownerWindowId: OwnerWindowId;
  readonly blockKey?: string;
  record: OperationRecord;
  readonly abortController: AbortController;
  /**
   * Aborts with `abortController`, and also when the owner window closes. It only stops a
   * create that is not sent yet; the work after that continues without a window.
   */
  readonly dispatchGate: AbortController;
  activeStop?: () => Promise<StopResolution>;
  stopRetryPromise?: Promise<StopResolution>;
  createdCheck?: Promise<RunnerResult<OperationRecord>>;
  pendingPromise?: Promise<void>;
  dismissed: boolean;
}

type DedupEntry =
  | { readonly kind: 'operation'; readonly operationId: string }
  | { readonly kind: 'failure'; readonly failure: OperationFailure };

function operationControllers(): Pick<
  InternalOperation,
  'abortController' | 'dispatchGate'
> {
  const abortController = new AbortController();
  const dispatchGate = new AbortController();
  abortController.signal.addEventListener('abort', () => dispatchGate.abort(), {
    once: true,
  });
  return { abortController, dispatchGate };
}

function blockKey(owner: string, name: string): string {
  return `${owner.toLowerCase()}/${name.toLowerCase()}`;
}

function isUnresolved(attempt: CreateAttempt): boolean {
  return (
    attempt.outcome === undefined || attempt.outcome.kind === 'unconfirmed'
  );
}

function cloneRecord(record: OperationRecord): OperationRecord {
  return {
    ...record,
    repository: { ...record.repository },
    parent: { ...record.parent },
    staging: record.staging ? { ...record.staging } : undefined,
    checkout: record.checkout ? { ...record.checkout } : undefined,
    remote: record.remote
      ? {
          createdByPtah: record.remote.createdByPtah,
          repository: { ...record.remote.repository },
        }
      : undefined,
    failure: record.failure
      ? {
          ...record.failure,
          repository: record.failure.repository
            ? { ...record.failure.repository }
            : undefined,
        }
      : undefined,
    createAttempts: record.createAttempts.map((a) => ({
      ...a,
      input: { ...a.input },
      outcome: a.outcome ? { ...a.outcome } : undefined,
    })),
  };
}

function mapApiFailure(
  result: Exclude<GhApiResult<unknown>, { kind: 'ok' }>,
  http404Code: OperationFailure['code'] = 'no-access',
): OperationFailure['code'] {
  if (result.kind === 'stop-failed') return 'stop-failed';
  if (result.kind === 'timeout') return 'timeout';
  if (result.kind === 'network') return 'network';
  if (result.kind === 'unreadable') return 'unexpected';
  if (result.kind === 'cancelled') return 'unexpected';
  if (result.kind === 'http') {
    if (result.status === 401) return 'signed-out';
    if (result.status === 429) return 'rate-limited';
    if (result.status === 404) return http404Code;
    if (result.status === 403) return 'no-access';
  }
  return 'unexpected';
}

export class RepositoryOperationRunner {
  private readonly platform: NodeJS.Platform;
  private readonly apiTimeoutMs: number;
  private readonly operations = new Map<string, InternalOperation>();
  private readonly blocks = new Map<string, OwnerNameBlock>();
  private readonly ownerChoices = new Map<string, OwnerChoiceGrant>();
  private readonly dedupByRequest = new Map<string, DedupEntry>();
  private readonly destroyedWindows = new Set<OwnerWindowId>();
  private activeOperationId: string | null = null;
  private shuttingDown = false;
  private shutdownCancel = false;

  constructor(private readonly options: RepositoryOperationRunnerOptions) {
    this.platform = options.platform ?? process.platform;
    this.apiTimeoutMs = options.apiTimeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  }

  registerOwnerChoices(
    ownerWindowId: OwnerWindowId,
    choices: readonly OwnerChoiceGrant[],
  ): void {
    if (this.destroyedWindows.has(ownerWindowId)) return;
    for (const [id, grant] of this.ownerChoices) {
      if (grant.ownerWindowId === ownerWindowId) {
        this.ownerChoices.delete(id);
      }
    }
    for (const choice of choices) {
      if (choice.ownerWindowId === ownerWindowId) {
        this.ownerChoices.set(choice.ownerChoiceId, choice);
      }
    }
  }

  handleWindowReload(ownerWindowId: OwnerWindowId): void {
    this.options.destinations.invalidateWindow(ownerWindowId);
    for (const [id, grant] of this.ownerChoices) {
      if (grant.ownerWindowId === ownerWindowId) {
        this.ownerChoices.delete(id);
      }
    }
  }

  handleWindowDestroyed(ownerWindowId: OwnerWindowId): void {
    this.destroyedWindows.add(ownerWindowId);
    this.options.destinations.invalidateWindow(ownerWindowId);
    for (const [id, grant] of this.ownerChoices) {
      if (grant.ownerWindowId === ownerWindowId) {
        this.ownerChoices.delete(id);
      }
    }
    // The change event can give the operations to the next window, so find the stops to
    // retry before it.
    const stopsToRetry: InternalOperation[] = [];
    for (const op of this.operations.values()) {
      if (op.ownerWindowId !== ownerWindowId) continue;
      op.record.questionOpen = false;
      // The aborted check never writes its result.
      if (op.record.access === 'checking') op.record.access = 'not-checked';
      op.dispatchGate.abort();
      if (op.record.state === 'stop-failed') stopsToRetry.push(op);
    }
    this.emitChange();
    if (this.shuttingDown) return;
    for (const op of stopsToRetry) void this.retryOwnerlessStop(op);
  }

  /** Gives the work of all destroyed windows to `windowId`. The caller reports the change. */
  adoptOwnerless(windowId: OwnerWindowId): boolean {
    if (this.destroyedWindows.has(windowId)) return false;
    let moved = false;
    const adopt = (owned: { ownerWindowId: OwnerWindowId }): void => {
      if (!this.destroyedWindows.has(owned.ownerWindowId)) return;
      owned.ownerWindowId = windowId;
      moved = true;
    };
    for (const op of this.operations.values()) {
      adopt(op);
      adopt(op.record);
    }
    for (const block of this.blocks.values()) {
      block.attempts.forEach(adopt);
      if (block.retryGrant) adopt(block.retryGrant);
    }
    return moved;
  }

  isBusy(): boolean {
    return (
      this.shuttingDown ||
      this.activeOperationId !== null ||
      (this.options.isExternalBusy?.() ?? false)
    );
  }

  hasStopFailed(): boolean {
    return (
      this.activeOperationId !== null &&
      this.operations.get(this.activeOperationId)?.record.state ===
        'stop-failed'
    );
  }

  async retryStopFailed(): Promise<boolean> {
    if (this.shuttingDown) return false;
    if (this.activeOperationId === null) return true;
    const activeOp = this.operations.get(this.activeOperationId);
    if (!activeOp || activeOp.record.state !== 'stop-failed') return true;
    if (!activeOp.activeStop) return false;
    await this.retryOwnerlessStop(activeOp);
    return activeOp.record.state !== 'stop-failed';
  }

  getOperations(ownerWindowId: OwnerWindowId): RunnerOperationView[] {
    if (this.destroyedWindows.has(ownerWindowId)) return [];
    const session = this.options.getAccountSession();
    const list: RunnerOperationView[] = [];
    for (const op of this.operations.values()) {
      if (op.ownerWindowId === ownerWindowId && !op.dismissed) {
        list.push({
          record: cloneRecord(op.record),
          retryId: this.matchingRetryId(op, session),
        });
      }
    }
    return list;
  }

  getOperation(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): RunnerOperationView | null {
    if (this.destroyedWindows.has(ownerWindowId)) return null;
    const op = this.operations.get(operationId);
    if (!op || op.ownerWindowId !== ownerWindowId || op.dismissed) {
      return null;
    }
    return {
      record: cloneRecord(op.record),
      retryId: this.matchingRetryId(op, this.options.getAccountSession()),
    };
  }

  markOpened(
    ownerWindowId: OwnerWindowId,
    operationId: string,
    opened = true,
  ): void {
    const op = this.operations.get(operationId);
    if (!op || op.ownerWindowId !== ownerWindowId || op.dismissed) return;
    op.record.opened = opened;
    this.emitChange();
  }

  updateAccess(
    ownerWindowId: OwnerWindowId,
    operationId: string,
    access: OperationRecord['access'],
    questionOpen: boolean,
    manualGitCommand?: string,
  ): void {
    const op = this.operations.get(operationId);
    if (!op || op.ownerWindowId !== ownerWindowId || op.dismissed) return;
    op.record.access = access;
    op.record.questionOpen =
      !this.destroyedWindows.has(ownerWindowId) && questionOpen;
    if (manualGitCommand !== undefined) {
      op.record.manualGitCommand = manualGitCommand;
    } else if (access === 'foreign-helper') {
      op.record.manualGitCommand = undefined;
    }
    this.emitChange();
  }

  async startOperation(
    ownerWindowId: OwnerWindowId,
    input: StartOperationInput,
  ): Promise<RunnerResult<OperationRecord>> {
    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    const reqKey = `${ownerWindowId}:${input.requestId}`;
    const existingDedup = this.dedupByRequest.get(reqKey);
    if (existingDedup) {
      return this.resolveDedup(existingDedup);
    }

    if (this.activeOperationId !== null) {
      const activeOp = this.operations.get(this.activeOperationId);
      if (
        activeOp &&
        activeOp.record.state === 'stop-failed' &&
        this.destroyedWindows.has(activeOp.ownerWindowId)
      ) {
        await this.retryOwnerlessStop(activeOp);
        if (this.destroyedWindows.has(ownerWindowId)) {
          return { ok: false, failure: { code: 'unexpected' } };
        }
      }
    }

    if (this.isBusy()) {
      return { ok: false, failure: { code: 'busy' } };
    }

    const session = this.options.getAccountSession();
    if (!session) {
      return { ok: false, failure: { code: 'signed-out' } };
    }
    if (
      session.accountGeneration !== input.accountGeneration ||
      session.login !== input.expectedLogin
    ) {
      return { ok: false, failure: { code: 'identity-changed' } };
    }

    if (input.kind === 'clone') {
      return this.prepareAndStartClone(ownerWindowId, reqKey, session, input);
    }
    if (input.kind === 'create') {
      return this.prepareAndStartCreate(ownerWindowId, reqKey, session, input);
    }
    return this.prepareAndStartCloneCreated(
      ownerWindowId,
      reqKey,
      session,
      input,
    );
  }

  async cancelOperation(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): Promise<RunnerResult<OperationRecord>> {
    const op = this.operations.get(operationId);
    if (!op || op.ownerWindowId !== ownerWindowId || op.dismissed) {
      return { ok: false, failure: { code: 'unexpected' } };
    }

    if (op.record.state === 'running') {
      op.record.state = 'cancelling';
      this.emitChange();
      op.abortController.abort();
      if (op.pendingPromise) await op.pendingPromise;
      return { ok: true, value: cloneRecord(op.record) };
    }

    if (op.record.state === 'cancelling') {
      if (op.pendingPromise) await op.pendingPromise;
      return { ok: true, value: cloneRecord(op.record) };
    }

    if (op.record.state === 'stop-failed' && op.activeStop) {
      if (!op.stopRetryPromise) {
        op.stopRetryPromise = op.activeStop().finally(() => {
          op.stopRetryPromise = undefined;
        });
      }
      const stopResult = await op.stopRetryPromise;
      if (
        stopResult.stop === 'confirmed' &&
        op.record.state === 'stop-failed'
      ) {
        this.applyConfirmedStop(op, stopResult);
      }
      return { ok: true, value: cloneRecord(op.record) };
    }

    return { ok: true, value: cloneRecord(op.record) };
  }

  dismissOperation(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): { readonly dismissed: boolean } {
    const op = this.operations.get(operationId);
    if (!op || op.ownerWindowId !== ownerWindowId || op.dismissed) {
      return { dismissed: false };
    }
    if (
      op.record.state === 'running' ||
      op.record.state === 'cancelling' ||
      op.record.state === 'stop-failed'
    ) {
      return { dismissed: false };
    }
    if (op.record.opened && op.record.questionOpen) {
      return { dismissed: false };
    }
    op.dismissed = true;
    this.emitChange();
    return { dismissed: true };
  }

  async checkCreated(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): Promise<RunnerResult<OperationRecord>> {
    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    const op = this.operations.get(operationId);
    if (!op || op.ownerWindowId !== ownerWindowId || op.dismissed) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    // One check at a time: the next window can ask while the check of a closed
    // window still runs, and the older result must not replace a newer one.
    op.createdCheck ??= this.readCreated(op, operationId).finally(() => {
      op.createdCheck = undefined;
    });
    return op.createdCheck;
  }

  private async readCreated(
    op: InternalOperation,
    operationId: string,
  ): Promise<RunnerResult<OperationRecord>> {
    if (
      op.record.state === 'running' ||
      op.record.state === 'cancelling' ||
      op.record.state === 'stop-failed'
    ) {
      return { ok: false, failure: { code: 'busy' } };
    }
    if (
      op.record.state !== 'unconfirmed' ||
      op.record.createCheck === 'created'
    ) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    const lastAttempt =
      op.record.createAttempts[op.record.createAttempts.length - 1];
    if (!lastAttempt) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    const session = this.options.getAccountSession();
    if (!session) {
      op.record.createCheck = 'unknown';
      this.emitChange();
      return { ok: false, failure: { code: 'signed-out' } };
    }

    const key = blockKey(lastAttempt.input.owner, lastAttempt.input.name);
    const block = this.blocks.get(key);

    const idRes = await this.callApi((signal) =>
      this.options.api.identity(signal),
    );
    if (idRes.kind !== 'ok') {
      op.record.createCheck = 'unknown';
      this.emitChange();
      if (idRes.kind === 'stop-failed') {
        return { ok: false, failure: { code: 'stop-failed', operationId } };
      }
      if (idRes.kind === 'http' && idRes.status === 401) {
        return { ok: false, failure: { code: 'signed-out' } };
      }
      return { ok: true, value: cloneRecord(op.record) };
    }

    if (
      idRes.value.nodeId !== lastAttempt.input.actorId ||
      idRes.value.login !== lastAttempt.input.login ||
      session.actorId !== lastAttempt.input.actorId
    ) {
      op.record.createCheck = 'unknown';
      this.emitChange();
      return { ok: true, value: cloneRecord(op.record) };
    }

    if (lastAttempt.input.ownerKind === 'organization') {
      const memRes = await this.callApi((signal) =>
        this.options.api.activeMembership(lastAttempt.input.owner, signal),
      );
      if (memRes.kind === 'stop-failed') {
        op.record.createCheck = 'unknown';
        this.emitChange();
        return { ok: false, failure: { code: 'stop-failed', operationId } };
      }
      if (
        memRes.kind !== 'ok' ||
        !memRes.value.active ||
        memRes.value.ownerId !== lastAttempt.input.ownerId
      ) {
        op.record.createCheck = 'unknown';
        this.emitChange();
        return { ok: true, value: cloneRecord(op.record) };
      }
    }

    const outcome = lastAttempt.outcome;
    const trustedRepoId =
      outcome?.kind === 'unconfirmed'
        ? outcome.repositoryId
        : outcome?.kind === 'created'
          ? outcome.repository.nodeId
          : undefined;

    let repoRes: GhApiResult<GhRepository>;
    if (trustedRepoId) {
      repoRes = await this.callApi((signal) =>
        this.options.api.repository({ nodeId: trustedRepoId }, signal),
      );
      if (repoRes.kind === 'http' && repoRes.status === 404) {
        // Check by owner/name to detect an ID conflict or concurrent namesake.
        const byNameRes = await this.callApi((signal) =>
          this.options.api.repository(
            { owner: lastAttempt.input.owner, name: lastAttempt.input.name },
            signal,
          ),
        );
        if (byNameRes.kind === 'ok') {
          op.record.createCheck = 'namesake';
          op.record.remote = undefined;
          op.record.failure = {
            code: 'create-unconfirmed',
            repository: {
              owner: byNameRes.value.owner,
              name: byNameRes.value.name,
            },
            operationId,
          };
          this.emitChange();
          return { ok: true, value: cloneRecord(op.record) };
        }
        if (byNameRes.kind === 'stop-failed') {
          op.record.createCheck = 'unknown';
          this.emitChange();
          return { ok: false, failure: { code: 'stop-failed', operationId } };
        }
        if (byNameRes.kind !== 'http' || byNameRes.status !== 404) {
          op.record.createCheck = 'unknown';
          this.emitChange();
          return { ok: true, value: cloneRecord(op.record) };
        }
        repoRes = byNameRes;
      }
    } else {
      repoRes = await this.callApi((signal) =>
        this.options.api.repository(
          { owner: lastAttempt.input.owner, name: lastAttempt.input.name },
          signal,
        ),
      );
    }

    if (repoRes.kind === 'stop-failed') {
      op.record.createCheck = 'unknown';
      this.emitChange();
      return { ok: false, failure: { code: 'stop-failed', operationId } };
    }

    if (repoRes.kind === 'ok') {
      const repo = repoRes.value;
      const safeTarget = canonicalRepositoryTarget(
        repo.owner,
        repo.name,
        this.platform,
      );
      const hasContradiction =
        outcome?.kind === 'unconfirmed' && outcome.contradiction;
      const hasVerifiedActor =
        (outcome?.kind === 'unconfirmed' &&
          outcome.verifiedActorId === lastAttempt.input.actorId) ||
        (outcome?.kind === 'created' &&
          outcome.verifiedActorId === lastAttempt.input.actorId);
      const matchesTrustedId =
        trustedRepoId !== undefined && trustedRepoId === repo.nodeId;
      const matchesAttemptFields =
        repo.ownerId === lastAttempt.input.ownerId &&
        repo.owner.toLowerCase() === lastAttempt.input.owner.toLowerCase() &&
        repo.name.toLowerCase() === lastAttempt.input.name.toLowerCase() &&
        repo.visibility === lastAttempt.input.visibility;
      const matchesObserved =
        outcome?.kind !== 'unconfirmed' ||
        !outcome.observed ||
        (outcome.observed.owner.toLowerCase() === repo.owner.toLowerCase() &&
          outcome.observed.name.toLowerCase() === repo.name.toLowerCase() &&
          outcome.observed.visibility === repo.visibility);

      if (
        safeTarget &&
        !hasContradiction &&
        hasVerifiedActor &&
        matchesTrustedId &&
        matchesAttemptFields &&
        matchesObserved
      ) {
        op.record.createCheck = 'created';
        op.record.failure = undefined;
        op.record.repository = {
          owner: safeTarget.owner,
          name: safeTarget.name,
        };
        op.record.remote = {
          createdByPtah: true,
          repository: {
            nodeId: repo.nodeId,
            ownerId: repo.ownerId,
            owner: safeTarget.owner,
            name: safeTarget.name,
            url: safeTarget.httpsUrl,
            visibility: repo.visibility,
          },
        };
        if (block) {
          this.releaseUncertaintyForResolvedCreate(key);
        }
        this.emitChange();
        return { ok: true, value: cloneRecord(op.record) };
      }

      op.record.createCheck = 'namesake';
      op.record.remote = undefined;
      op.record.failure = {
        code: 'create-unconfirmed',
        repository: { owner: repo.owner, name: repo.name },
        operationId,
      };
      this.emitChange();
      return { ok: true, value: cloneRecord(op.record) };
    }

    if (repoRes.kind === 'http' && repoRes.status === 404) {
      const hasConflictingPositiveEvidence =
        block?.attempts.some(
          (a) =>
            a.outcome?.kind === 'unconfirmed' &&
            (a.outcome.contradiction ||
              a.outcome.repositoryId !== undefined ||
              a.outcome.observed !== undefined),
        ) ?? false;

      if (hasConflictingPositiveEvidence || this.activeOperationId !== null) {
        op.record.createCheck = 'unknown';
        this.emitChange();
        return { ok: true, value: cloneRecord(op.record) };
      }

      op.record.createCheck = 'retry-allowed';
      if (block) {
        block.retryGrant = {
          retryId: randomUUID(),
          // The next window can adopt the operation during the requests above.
          ownerWindowId: op.ownerWindowId,
          actorId: lastAttempt.input.actorId,
          accountGeneration: session.accountGeneration,
          owner: lastAttempt.input.owner,
          name: lastAttempt.input.name,
          visibility: lastAttempt.input.visibility,
        };
      }
      this.emitChange();
      return { ok: true, value: cloneRecord(op.record) };
    }

    op.record.createCheck = 'unknown';
    this.emitChange();
    return { ok: true, value: cloneRecord(op.record) };
  }

  async terminateAll(): Promise<'confirmed' | 'unconfirmed'> {
    this.shuttingDown = true;
    this.shutdownCancel = true;
    this.options.destinations.invalidateAll();
    this.ownerChoices.clear();

    const active = this.activeOperationId
      ? this.operations.get(this.activeOperationId)
      : undefined;
    if (active) {
      if (active.record.state === 'running') {
        active.record.state = 'cancelling';
        this.emitChange();
      }
      active.abortController.abort();
    }
    const processPromise = this.options.processes.terminateAll();
    const unconfirmedProcess = processPromise.then((res) =>
      res === 'unconfirmed' ? ('unconfirmed' as const) : null,
    );
    const raceWithUnconfirmed = <T>(
      work: Promise<T>,
    ): Promise<
      | { readonly kind: 'done'; readonly value: T }
      | { readonly kind: 'unconfirmed' }
    > => {
      type Outcome =
        | { readonly kind: 'done'; readonly value: T }
        | { readonly kind: 'unconfirmed' };
      const done: Promise<Outcome> = work.then((value) => ({
        kind: 'done' as const,
        value,
      }));
      const processUnconfirmed: Promise<Outcome> = unconfirmedProcess.then(
        (res) =>
          res === 'unconfirmed' ? { kind: 'unconfirmed' as const } : done,
      );
      return Promise.race([done, processUnconfirmed]);
    };
    if (active) {
      if (active.pendingPromise) {
        const winner = await raceWithUnconfirmed(active.pendingPromise);
        if (winner.kind === 'unconfirmed') {
          if (
            active.record.createAttempts.length > 0 &&
            !active.record.remote
          ) {
            const lastAttempt =
              active.record.createAttempts[
                active.record.createAttempts.length - 1
              ];
            if (lastAttempt && !lastAttempt.outcome) {
              lastAttempt.outcome = {
                kind: 'unconfirmed',
                contradiction: false,
                stopFailed: true,
              };
            }
            active.record.state = 'unconfirmed';
            active.record.createCheck = 'unknown';
            active.record.failure = {
              code: 'create-unconfirmed',
              repository: { ...active.record.repository },
              operationId: active.record.operationId,
            };
            this.emitChange();
          }
          return 'unconfirmed';
        }
      }
      if (active.record.state === 'stop-failed' && active.activeStop) {
        if (!active.stopRetryPromise) {
          active.stopRetryPromise = active.activeStop().finally(() => {
            active.stopRetryPromise = undefined;
          });
        }
        const stopWinner = await raceWithUnconfirmed(active.stopRetryPromise);
        if (stopWinner.kind === 'unconfirmed') {
          return 'unconfirmed';
        }
        if (
          stopWinner.value.stop === 'confirmed' &&
          active.record.state === 'stop-failed'
        ) {
          this.applyConfirmedStop(active, stopWinner.value);
        }
      }
    }

    const procResult = await processPromise;
    const stillStopFailed = Array.from(this.operations.values()).some(
      (op) => op.record.state === 'stop-failed',
    );
    return procResult === 'confirmed' && !stillStopFailed
      ? 'confirmed'
      : 'unconfirmed';
  }

  private emitChange(): void {
    this.options.onChange?.();
  }

  private matchingRetryId(
    op: InternalOperation,
    session: AccountSession | null,
  ): string | undefined {
    if (op.record.createCheck !== 'retry-allowed' || !op.blockKey || !session) {
      return undefined;
    }
    const block = this.blocks.get(op.blockKey);
    const grant = block?.retryGrant;
    if (!grant) return undefined;
    const lastAttempt =
      op.record.createAttempts[op.record.createAttempts.length - 1];
    if (!lastAttempt) return undefined;
    if (
      grant.ownerWindowId !== op.ownerWindowId ||
      grant.actorId !== session.actorId ||
      grant.accountGeneration !== session.accountGeneration ||
      grant.owner.toLowerCase() !== lastAttempt.input.owner.toLowerCase() ||
      grant.name.toLowerCase() !== lastAttempt.input.name.toLowerCase()
    ) {
      return undefined;
    }
    return grant.retryId;
  }

  private resolveDedup(entry: DedupEntry): RunnerResult<OperationRecord> {
    if (entry.kind === 'failure') {
      return { ok: false, failure: entry.failure };
    }
    const op = this.operations.get(entry.operationId);
    if (!op) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    return { ok: true, value: cloneRecord(op.record) };
  }

  private pruneSettled(ownerWindowId: OwnerWindowId): void {
    for (const [id, op] of this.operations) {
      if (
        op.ownerWindowId === ownerWindowId &&
        !op.dismissed &&
        op.record.opened &&
        SETTLED_ACCESS.has(op.record.access)
      ) {
        this.operations.delete(id);
      }
    }
  }

  private async prepareAndStartClone(
    ownerWindowId: OwnerWindowId,
    reqKey: string,
    session: AccountSession,
    input: Extract<StartOperationInput, { kind: 'clone' }>,
  ): Promise<RunnerResult<OperationRecord>> {
    const parsed = parseRepositoryTarget(input.repository, {
      platform: this.platform,
    });
    if (!parsed) {
      const failure: OperationFailure = { code: 'invalid-target' };
      this.dedupByRequest.set(reqKey, { kind: 'failure', failure });
      return { ok: false, failure };
    }

    const dest = await this.options.destinations.verifyDestination({
      destinationId: input.destinationId,
      ownerWindowId,
      expectedChildPath: input.expectedChildPath,
      repository: { owner: parsed.owner, name: parsed.name },
    });
    if (!dest.ok) {
      this.dedupByRequest.set(reqKey, {
        kind: 'failure',
        failure: dest.failure,
      });
      return { ok: false, failure: dest.failure };
    }

    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (!this.sessionStillMatches(session)) {
      return { ok: false, failure: { code: 'identity-changed' } };
    }

    const recheck = this.dedupByRequest.get(reqKey);
    if (recheck) return this.resolveDedup(recheck);
    if (this.isBusy()) return { ok: false, failure: { code: 'busy' } };

    this.pruneSettled(ownerWindowId);
    const operationId = randomUUID();
    const record: OperationRecord = {
      operationId,
      requestId: input.requestId,
      ownerWindowId,
      accountGeneration: session.accountGeneration,
      actorId: session.actorId,
      login: session.login,
      kind: 'clone',
      state: 'running',
      stage: 'resolve',
      repository: { owner: parsed.owner, name: parsed.name },
      childPath: dest.childPath,
      parent: dest.parent,
      createAttempts: [],
      opened: false,
      access: 'not-checked',
      questionOpen: false,
    };
    const op: InternalOperation = {
      ownerWindowId,
      record,
      ...operationControllers(),
      dismissed: false,
    };
    this.operations.set(operationId, op);
    this.dedupByRequest.set(reqKey, { kind: 'operation', operationId });
    this.activeOperationId = operationId;
    this.emitChange();

    op.pendingPromise = this.runCloneFlow(op, session, input.expectedChildPath);
    return { ok: true, value: cloneRecord(op.record) };
  }

  private async prepareAndStartCreate(
    ownerWindowId: OwnerWindowId,
    reqKey: string,
    session: AccountSession,
    input: Extract<StartOperationInput, { kind: 'create' }>,
  ): Promise<RunnerResult<OperationRecord>> {
    const validated = validateCreateTarget(
      {
        owner: input.owner,
        name: input.name,
        description: input.description,
        visibility: input.visibility,
      },
      { platform: this.platform },
    );
    if (!validated.ok) {
      const failure: OperationFailure = { code: validated.code };
      this.dedupByRequest.set(reqKey, { kind: 'failure', failure });
      return { ok: false, failure };
    }

    const choice = this.ownerChoices.get(input.ownerChoiceId);
    if (
      !choice ||
      choice.ownerWindowId !== ownerWindowId ||
      choice.owner !== validated.target.owner
    ) {
      const failure: OperationFailure = { code: 'owner-denied' };
      this.dedupByRequest.set(reqKey, { kind: 'failure', failure });
      return { ok: false, failure };
    }
    if (
      choice.accountGeneration !== session.accountGeneration ||
      choice.actorId !== session.actorId ||
      choice.login !== session.login
    ) {
      const failure: OperationFailure = { code: 'identity-changed' };
      this.dedupByRequest.set(reqKey, { kind: 'failure', failure });
      return { ok: false, failure };
    }

    const dest = await this.options.destinations.verifyDestination({
      destinationId: input.destinationId,
      ownerWindowId,
      expectedChildPath: input.expectedChildPath,
      repository: {
        owner: validated.target.owner,
        name: validated.target.name,
      },
    });
    if (!dest.ok) {
      this.dedupByRequest.set(reqKey, {
        kind: 'failure',
        failure: dest.failure,
      });
      return { ok: false, failure: dest.failure };
    }

    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (!this.sessionStillMatches(session)) {
      return { ok: false, failure: { code: 'identity-changed' } };
    }
    const currentChoice = this.ownerChoices.get(input.ownerChoiceId);
    if (
      !currentChoice ||
      currentChoice.ownerWindowId !== ownerWindowId ||
      currentChoice.owner !== validated.target.owner
    ) {
      return { ok: false, failure: { code: 'owner-denied' } };
    }
    if (
      currentChoice.accountGeneration !== session.accountGeneration ||
      currentChoice.actorId !== session.actorId ||
      currentChoice.login !== session.login
    ) {
      return { ok: false, failure: { code: 'identity-changed' } };
    }

    const recheck = this.dedupByRequest.get(reqKey);
    if (recheck) return this.resolveDedup(recheck);
    if (this.isBusy()) return { ok: false, failure: { code: 'busy' } };

    const key = blockKey(choice.owner, validated.target.name);
    let block = this.blocks.get(key);
    if (block) {
      if (input.retryId !== undefined) {
        const grant = block.retryGrant;
        const grantMatches =
          grant !== undefined &&
          grant.retryId === input.retryId &&
          grant.ownerWindowId === ownerWindowId &&
          grant.actorId === session.actorId &&
          grant.accountGeneration === session.accountGeneration &&
          grant.owner.toLowerCase() === choice.owner.toLowerCase() &&
          grant.name.toLowerCase() === validated.target.name.toLowerCase() &&
          grant.visibility === validated.visibility;
        if (!grantMatches) {
          const failure = this.representOrRefuseBlock(block, ownerWindowId);
          this.dedupByRequest.set(reqKey, { kind: 'failure', failure });
          return { ok: false, failure };
        }
        // Single-use retry grant consumed atomically before async work.
        block.retryGrant = undefined;
      } else {
        const failure = this.representOrRefuseBlock(block, ownerWindowId);
        this.dedupByRequest.set(reqKey, { kind: 'failure', failure });
        return { ok: false, failure };
      }
    } else {
      if (input.retryId !== undefined) {
        const failure: OperationFailure = { code: 'create-rejected' };
        this.dedupByRequest.set(reqKey, { kind: 'failure', failure });
        return { ok: false, failure };
      }
      block = {
        owner: choice.owner,
        name: validated.target.name,
        attempts: [],
      };
      this.blocks.set(key, block);
    }

    this.pruneSettled(ownerWindowId);
    const operationId = randomUUID();
    const record: OperationRecord = {
      operationId,
      requestId: input.requestId,
      ownerWindowId,
      accountGeneration: session.accountGeneration,
      actorId: session.actorId,
      login: session.login,
      kind: 'create',
      state: 'running',
      stage: 'resolve',
      repository: {
        owner: choice.owner,
        name: validated.target.name,
      },
      childPath: dest.childPath,
      parent: dest.parent,
      createAttempts: [],
      opened: false,
      access: 'not-checked',
      questionOpen: false,
    };
    const op: InternalOperation = {
      ownerWindowId,
      blockKey: key,
      record,
      ...operationControllers(),
      dismissed: false,
    };
    this.operations.set(operationId, op);
    this.dedupByRequest.set(reqKey, { kind: 'operation', operationId });
    this.activeOperationId = operationId;
    this.emitChange();

    op.pendingPromise = this.runCreateFlow(
      op,
      block,
      key,
      choice,
      validated.description,
      validated.visibility,
    );
    return { ok: true, value: cloneRecord(op.record) };
  }

  private async prepareAndStartCloneCreated(
    ownerWindowId: OwnerWindowId,
    reqKey: string,
    session: AccountSession,
    input: Extract<StartOperationInput, { kind: 'clone-created' }>,
  ): Promise<RunnerResult<OperationRecord>> {
    const source = this.operations.get(input.operationId);
    if (
      !source ||
      source.ownerWindowId !== ownerWindowId ||
      source.dismissed ||
      !source.record.remote ||
      source.record.createCheck === 'namesake'
    ) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (
      source.record.state === 'running' ||
      source.record.state === 'cancelling' ||
      source.record.state === 'stop-failed'
    ) {
      return { ok: false, failure: { code: 'busy' } };
    }
    const remoteRepo = source.record.remote.repository;
    const safeTarget = canonicalRepositoryTarget(
      remoteRepo.owner,
      remoteRepo.name,
      this.platform,
    );
    if (!safeTarget) {
      return { ok: false, failure: { code: 'invalid-target' } };
    }

    const dest = await this.options.destinations.verifyDestination({
      destinationId: input.destinationId,
      ownerWindowId,
      expectedChildPath: input.expectedChildPath,
      repository: { owner: safeTarget.owner, name: safeTarget.name },
    });
    if (!dest.ok) {
      this.dedupByRequest.set(reqKey, {
        kind: 'failure',
        failure: dest.failure,
      });
      return { ok: false, failure: dest.failure };
    }

    if (this.destroyedWindows.has(ownerWindowId) || source.dismissed) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (!this.sessionStillMatches(session)) {
      return { ok: false, failure: { code: 'identity-changed' } };
    }

    const recheck = this.dedupByRequest.get(reqKey);
    if (recheck) return this.resolveDedup(recheck);
    if (this.isBusy()) return { ok: false, failure: { code: 'busy' } };

    this.pruneSettled(ownerWindowId);
    const operationId = randomUUID();
    const record: OperationRecord = {
      operationId,
      requestId: input.requestId,
      ownerWindowId,
      accountGeneration: session.accountGeneration,
      actorId: session.actorId,
      login: session.login,
      kind: 'clone-created',
      state: 'running',
      stage: 'resolve',
      repository: { owner: safeTarget.owner, name: safeTarget.name },
      childPath: dest.childPath,
      parent: dest.parent,
      remote: {
        createdByPtah: source.record.remote.createdByPtah,
        repository: { ...remoteRepo },
      },
      createAttempts: [],
      opened: false,
      access: 'not-checked',
      questionOpen: false,
    };
    const op: InternalOperation = {
      ownerWindowId,
      record,
      ...operationControllers(),
      dismissed: false,
    };
    this.operations.set(operationId, op);
    this.dedupByRequest.set(reqKey, { kind: 'operation', operationId });
    this.activeOperationId = operationId;
    this.emitChange();

    op.pendingPromise = this.runCloneCreatedFlow(
      op,
      session,
      remoteRepo,
      input.expectedChildPath,
    );
    return { ok: true, value: cloneRecord(op.record) };
  }

  private representOrRefuseBlock(
    block: OwnerNameBlock,
    ownerWindowId: OwnerWindowId,
  ): OperationFailure {
    const ownerAttempts = block.attempts.filter(
      (a) => a.ownerWindowId === ownerWindowId,
    );
    if (ownerAttempts.length === 0) {
      return { code: 'create-unconfirmed' };
    }
    // A later retry can end without a request. Name the attempt that keeps the
    // block, because Check Created accepts only that one.
    const latestAttempt =
      [...ownerAttempts].reverse().find(isUnresolved) ??
      ownerAttempts[ownerAttempts.length - 1];
    const op = this.operations.get(latestAttempt.operationId);
    if (op && op.dismissed) {
      op.dismissed = false;
      this.emitChange();
    }
    return {
      code: 'create-unconfirmed',
      repository: { owner: block.owner, name: block.name },
      operationId: op ? latestAttempt.operationId : undefined,
    };
  }

  private releaseBlockIfClear(key: string): void {
    const block = this.blocks.get(key);
    if (!block) return;
    const hasUnresolved = block.attempts.some(isUnresolved);
    if (!hasUnresolved) {
      this.blocks.delete(key);
    }
  }

  private releaseUncertaintyForResolvedCreate(key: string): void {
    const block = this.blocks.get(key);
    if (!block) return;
    const hasContradiction = block.attempts.some(
      (a) => a.outcome?.kind === 'unconfirmed' && a.outcome.contradiction,
    );
    if (!hasContradiction) {
      this.blocks.delete(key);
    }
  }

  private sessionStillMatches(expected: AccountSession): boolean {
    const current = this.options.getAccountSession();
    return (
      current !== null &&
      current.accountGeneration === expected.accountGeneration &&
      current.login === expected.login &&
      current.actorId === expected.actorId
    );
  }

  private async callApi<T>(
    fn: (signal: AbortSignal) => Promise<GhApiResult<T>>,
    cancelSignal?: AbortSignal,
  ): Promise<GhApiResult<T>> {
    if (cancelSignal?.aborted) return { kind: 'cancelled' };
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.apiTimeoutMs);
    const onCancel = () => controller.abort();
    cancelSignal?.addEventListener('abort', onCancel, { once: true });
    try {
      const res = await fn(controller.signal);
      if (res.kind === 'stop-failed') return res;
      if (cancelSignal?.aborted) return { kind: 'cancelled' };
      if (timedOut && res.kind === 'cancelled') return { kind: 'timeout' };
      return res;
    } catch {
      if (cancelSignal?.aborted) return { kind: 'cancelled' };
      if (timedOut) return { kind: 'timeout' };
      return { kind: 'network' };
    } finally {
      clearTimeout(timer);
      cancelSignal?.removeEventListener('abort', onCancel);
    }
  }

  private async runCloneFlow(
    op: InternalOperation,
    session: AccountSession,
    expectedChildPath: string,
  ): Promise<void> {
    try {
      const idRes = await this.callApi(
        (signal) => this.options.api.identity(signal),
        op.abortController.signal,
      );
      if (idRes.kind === 'stop-failed') {
        this.enterStopFailed(op, this.makeCommandRetryStop(op));
        return;
      }
      if (idRes.kind === 'cancelled' || op.abortController.signal.aborted) {
        this.finishCancelled(op);
        return;
      }
      if (idRes.kind !== 'ok') {
        this.finishFailed(op, mapApiFailure(idRes));
        return;
      }
      if (
        !this.sessionStillMatches(session) ||
        idRes.value.login !== session.login ||
        idRes.value.nodeId !== session.actorId
      ) {
        this.finishFailed(op, 'identity-changed');
        return;
      }

      const repoRes = await this.callApi(
        (signal) => this.options.api.repository(op.record.repository, signal),
        op.abortController.signal,
      );
      if (repoRes.kind === 'stop-failed') {
        this.enterStopFailed(op, this.makeCommandRetryStop(op));
        return;
      }
      if (repoRes.kind === 'cancelled' || op.abortController.signal.aborted) {
        this.finishCancelled(op);
        return;
      }
      if (repoRes.kind !== 'ok') {
        this.finishFailed(op, mapApiFailure(repoRes, 'no-access'));
        return;
      }

      const repo = repoRes.value;
      const canonical = canonicalRepositoryTarget(
        repo.owner,
        repo.name,
        this.platform,
      );
      if (!canonical) {
        this.finishFailed(op, 'invalid-target');
        return;
      }
      const canonicalChildPath = pathRules(this.platform).join(
        op.record.parent.realPath,
        canonical.name,
      );
      if (
        canonical.owner !== op.record.repository.owner ||
        canonical.name !== op.record.repository.name ||
        canonicalChildPath !== expectedChildPath
      ) {
        this.finishFailed(op, 'target-changed', {
          repository: { owner: canonical.owner, name: canonical.name },
          childPath: canonicalChildPath,
        });
        return;
      }

      const absent = await checkTargetAbsent(canonicalChildPath);
      if (absent !== 'absent') {
        this.finishFailed(
          op,
          absent === 'exists'
            ? 'target-exists'
            : absent === 'path-too-long'
              ? 'path-too-long'
              : 'destination-not-writable',
          absent === 'exists' ? { childPath: canonicalChildPath } : undefined,
        );
        return;
      }

      if (!this.sessionStillMatches(session)) {
        this.finishFailed(op, 'identity-changed');
        return;
      }

      op.record.remote = {
        createdByPtah: false,
        repository: {
          nodeId: repo.nodeId,
          ownerId: repo.ownerId,
          owner: canonical.owner,
          name: canonical.name,
          url: canonical.httpsUrl,
          visibility: repo.visibility,
        },
      };

      await this.executeCloneStage(op, canonical.owner, canonical.name);
    } catch {
      this.finishFailed(op, 'unexpected');
    }
  }

  private async runCloneCreatedFlow(
    op: InternalOperation,
    session: AccountSession,
    expectedRemote: NonNullable<OperationRecord['remote']>['repository'],
    expectedChildPath: string,
  ): Promise<void> {
    try {
      const idRes = await this.callApi(
        (signal) => this.options.api.identity(signal),
        op.abortController.signal,
      );
      if (idRes.kind === 'stop-failed') {
        this.enterStopFailed(op, this.makeCommandRetryStop(op));
        return;
      }
      if (idRes.kind === 'cancelled' || op.abortController.signal.aborted) {
        this.finishCancelled(op);
        return;
      }
      if (idRes.kind !== 'ok') {
        this.finishFailed(op, mapApiFailure(idRes));
        return;
      }
      if (
        !this.sessionStillMatches(session) ||
        idRes.value.login !== session.login ||
        idRes.value.nodeId !== session.actorId
      ) {
        this.finishFailed(op, 'identity-changed');
        return;
      }

      const repoRes = await this.callApi(
        (signal) =>
          this.options.api.repository(
            { nodeId: expectedRemote.nodeId },
            signal,
          ),
        op.abortController.signal,
      );
      if (repoRes.kind === 'stop-failed') {
        this.enterStopFailed(op, this.makeCommandRetryStop(op));
        return;
      }
      if (repoRes.kind === 'cancelled' || op.abortController.signal.aborted) {
        this.finishCancelled(op);
        return;
      }
      if (repoRes.kind !== 'ok') {
        this.finishFailed(op, mapApiFailure(repoRes, 'no-access'));
        return;
      }

      const repo = repoRes.value;
      const canonical = canonicalRepositoryTarget(
        repo.owner,
        repo.name,
        this.platform,
      );
      if (
        !canonical ||
        repo.nodeId !== expectedRemote.nodeId ||
        repo.ownerId !== expectedRemote.ownerId ||
        repo.visibility !== expectedRemote.visibility
      ) {
        this.finishFailed(op, 'identity-changed');
        return;
      }

      const canonicalChildPath = pathRules(this.platform).join(
        op.record.parent.realPath,
        canonical.name,
      );
      if (
        canonical.owner !== expectedRemote.owner ||
        canonical.name !== expectedRemote.name ||
        canonicalChildPath !== expectedChildPath
      ) {
        this.finishFailed(op, 'target-changed', {
          repository: { owner: canonical.owner, name: canonical.name },
          childPath: canonicalChildPath,
        });
        return;
      }

      await this.executeCloneStage(op, canonical.owner, canonical.name);
    } catch {
      this.finishFailed(op, 'unexpected');
    }
  }

  private async runCreateFlow(
    op: InternalOperation,
    block: OwnerNameBlock,
    key: string,
    choice: OwnerChoiceGrant,
    description: string | undefined,
    visibility: 'private' | 'public',
  ): Promise<void> {
    const session: AccountSession = {
      accountGeneration: choice.accountGeneration,
      login: choice.login,
      actorId: choice.actorId,
    };

    let preparedStage: PreparedStage | undefined;
    const cleanupStageIfCreated = async () => {
      if (!preparedStage) return;
      if (this.shutdownCancel) {
        op.record.retainedPath = preparedStage.staging.realPath;
        return;
      }
      const removed = await removeEmptyStageSafely(
        op.record.parent,
        preparedStage.staging.realPath,
        this.platform,
        this.options.fsHooks,
        {
          dev: preparedStage.staging.dev,
          ino: preparedStage.staging.ino,
        },
      );
      if (removed) {
        op.record.staging = undefined;
        op.record.retainedPath = undefined;
      } else {
        op.record.retainedPath = preparedStage.staging.realPath;
      }
    };

    const failPreflight = (
      code: OperationFailure['code'],
      extra?: Partial<OperationFailure>,
    ) => {
      this.releaseBlockIfClear(key);
      this.finishFailed(op, code, extra);
    };
    const cancelPreflight = () => {
      this.releaseBlockIfClear(key);
      this.finishCancelled(op);
    };

    let dispatched = false;
    let currentAttempt: CreateAttempt | undefined;
    try {
      const idRes = await this.callApi(
        (signal) => this.options.api.identity(signal),
        op.abortController.signal,
      );
      if (idRes.kind === 'stop-failed') {
        this.enterStopFailed(
          op,
          this.makeCommandRetryStop(op, { blockKey: key }),
        );
        return;
      }
      if (idRes.kind === 'cancelled' || op.abortController.signal.aborted) {
        cancelPreflight();
        return;
      }
      if (idRes.kind !== 'ok') {
        failPreflight(mapApiFailure(idRes));
        return;
      }
      if (
        !this.sessionStillMatches(session) ||
        idRes.value.login !== choice.login ||
        idRes.value.nodeId !== choice.actorId
      ) {
        failPreflight('identity-changed');
        return;
      }

      if (choice.ownerKind === 'organization') {
        const memRes = await this.callApi(
          (signal) => this.options.api.activeMembership(choice.owner, signal),
          op.abortController.signal,
        );
        if (memRes.kind === 'stop-failed') {
          this.enterStopFailed(
            op,
            this.makeCommandRetryStop(op, { blockKey: key }),
          );
          return;
        }
        if (memRes.kind === 'cancelled' || op.abortController.signal.aborted) {
          cancelPreflight();
          return;
        }
        if (memRes.kind !== 'ok') {
          const code =
            memRes.kind === 'http' &&
            (memRes.status === 403 || memRes.status === 404)
              ? 'owner-denied'
              : mapApiFailure(memRes);
          failPreflight(code);
          return;
        }
        if (!memRes.value.active || memRes.value.ownerId !== choice.ownerId) {
          failPreflight('owner-denied');
          return;
        }
      }

      const preflightRepo = await this.callApi(
        (signal) => this.options.api.repository(op.record.repository, signal),
        op.abortController.signal,
      );
      if (preflightRepo.kind === 'stop-failed') {
        this.enterStopFailed(
          op,
          this.makeCommandRetryStop(op, { blockKey: key }),
        );
        return;
      }
      if (
        preflightRepo.kind === 'cancelled' ||
        op.abortController.signal.aborted
      ) {
        cancelPreflight();
        return;
      }
      if (preflightRepo.kind === 'ok') {
        failPreflight('name-taken', {
          repository: {
            owner: preflightRepo.value.owner,
            name: preflightRepo.value.name,
          },
        });
        return;
      }
      if (preflightRepo.kind !== 'http' || preflightRepo.status !== 404) {
        failPreflight(mapApiFailure(preflightRepo));
        return;
      }

      const stagePrep = await preparePrivateStage({
        parent: op.record.parent,
        childPath: op.record.childPath,
        platform: this.platform,
        fsHooks: this.options.fsHooks,
      });
      if (!stagePrep.ok) {
        if (stagePrep.staging) op.record.staging = stagePrep.staging;
        if (stagePrep.retainedPath) {
          op.record.retainedPath = stagePrep.retainedPath;
        }
        failPreflight(stagePrep.code);
        return;
      }
      preparedStage = stagePrep.stage;
      op.record.staging = preparedStage.staging;
      this.emitChange();

      if (!this.sessionStillMatches(session)) {
        await cleanupStageIfCreated();
        failPreflight('identity-changed');
        return;
      }
      if (op.abortController.signal.aborted || op.dispatchGate.signal.aborted) {
        await cleanupStageIfCreated();
        cancelPreflight();
        return;
      }

      // Transition to create dispatch.
      op.record.stage = 'create';
      const createInput: GhCreateInput = {
        actorId: choice.actorId,
        login: choice.login,
        accountGeneration: choice.accountGeneration,
        ownerId: choice.ownerId,
        ownerKind: choice.ownerKind,
        owner: choice.owner,
        name: op.record.repository.name,
        requestId: op.record.requestId,
        description,
        visibility,
      };
      const attempt: CreateAttempt = {
        operationId: op.record.operationId,
        ownerWindowId: op.ownerWindowId,
        input: createInput,
      };
      currentAttempt = attempt;
      block.attempts.push(attempt);
      op.record.createAttempts.push(attempt);
      this.emitChange();

      dispatched = true;
      // Pass the dispatch gate as beforeDispatch (W6).
      const outcome: GhCreateOutcome = await this.options.api.createRepository(
        createInput,
        op.dispatchGate.signal,
      );
      attempt.outcome = outcome;

      if (outcome.kind === 'not-dispatched') {
        if (outcome.reason === 'stop-failed') {
          this.enterStopFailed(
            op,
            this.makeCommandRetryStop(op, { blockKey: key, preparedStage }),
            { retainedPath: preparedStage.staging.realPath },
          );
          return;
        }
        await cleanupStageIfCreated();
        this.releaseBlockIfClear(key);
        if (outcome.reason === 'cancelled') {
          this.finishCancelled(op);
        } else if (outcome.reason === 'stale') {
          this.finishFailed(op, 'identity-changed');
        } else if (outcome.reason === 'api-failed') {
          this.finishFailed(op, mapApiFailure(outcome.failure));
        } else {
          this.finishFailed(op, 'gh-missing');
        }
        return;
      }

      if (outcome.kind === 'refused') {
        await cleanupStageIfCreated();
        this.releaseBlockIfClear(key);
        this.finishFailed(
          op,
          outcome.code,
          outcome.code === 'name-taken'
            ? { repository: { ...op.record.repository } }
            : undefined,
        );
        return;
      }

      if (outcome.kind === 'unconfirmed') {
        const failure: OperationFailure = {
          code: 'create-unconfirmed',
          repository: outcome.observed
            ? { owner: outcome.observed.owner, name: outcome.observed.name }
            : { ...op.record.repository },
          operationId: op.record.operationId,
        };
        if (outcome.stopFailed) {
          this.enterStopFailed(
            op,
            this.makeCommandRetryStop(op, {
              preparedStage,
              nextState: 'unconfirmed',
              failure,
            }),
            {
              createCheck: 'unknown',
              retainedPath: preparedStage.staging.realPath,
            },
          );
          return;
        }
        await cleanupStageIfCreated();
        op.record.state = 'unconfirmed';
        op.record.createCheck = 'unknown';
        op.record.failure = failure;
        this.releaseSlot(op.record.operationId);
        this.emitChange();
        return;
      }

      // outcome.kind === 'created': validate owner, name, visibility, and actor proof.
      const canonical = canonicalRepositoryTarget(
        outcome.repository.owner,
        outcome.repository.name,
        this.platform,
      );
      const fieldsMatch =
        canonical !== null &&
        outcome.repository.ownerId === choice.ownerId &&
        outcome.repository.owner.toLowerCase() === choice.owner.toLowerCase() &&
        outcome.repository.name.toLowerCase() ===
          op.record.repository.name.toLowerCase() &&
        outcome.repository.visibility === visibility;

      let actorVerified = outcome.verifiedActorId === choice.actorId;
      let orgOwnerConfirmed = false;
      let postStopFailed = false;
      if (choice.ownerKind === 'organization') {
        // Read actor directly after org creation regardless of cancellation.
        const postId = await this.callApi((signal) =>
          this.options.api.identity(signal),
        );
        postStopFailed = postId.kind === 'stop-failed';
        actorVerified =
          actorVerified &&
          postId.kind === 'ok' &&
          postId.value.nodeId === choice.actorId;
        orgOwnerConfirmed =
          outcome.repository.ownerId === choice.ownerId &&
          outcome.repository.owner.toLowerCase() ===
            choice.owner.toLowerCase() &&
          outcome.repository.name.toLowerCase() ===
            op.record.repository.name.toLowerCase() &&
          outcome.repository.visibility === visibility &&
          canonical !== null;
      }

      if (!fieldsMatch || !actorVerified) {
        const contradiction = !fieldsMatch;
        attempt.outcome = {
          kind: 'unconfirmed',
          repositoryId: outcome.repository.nodeId,
          verifiedActorId: actorVerified ? outcome.verifiedActorId : undefined,
          observed: {
            owner: outcome.repository.owner,
            name: outcome.repository.name,
            url: outcome.repository.url,
            visibility: outcome.repository.visibility,
          },
          contradiction,
          ...(postStopFailed ? { stopFailed: true } : {}),
        };
        const createCheck =
          contradiction || orgOwnerConfirmed ? 'namesake' : 'unknown';
        const failure: OperationFailure = {
          code: 'create-unconfirmed',
          repository: {
            owner: outcome.repository.owner,
            name: outcome.repository.name,
          },
          operationId: op.record.operationId,
        };
        if (postStopFailed) {
          this.enterStopFailed(
            op,
            this.makeCommandRetryStop(op, {
              preparedStage,
              nextState: 'unconfirmed',
              failure,
            }),
            {
              createCheck,
              retainedPath: preparedStage.staging.realPath,
            },
          );
          return;
        }
        await cleanupStageIfCreated();
        op.record.state = 'unconfirmed';
        op.record.createCheck = createCheck;
        op.record.failure = failure;
        this.releaseSlot(op.record.operationId);
        this.emitChange();
        return;
      }

      // Confirmed remote created by Ptah.
      this.releaseUncertaintyForResolvedCreate(key);
      op.record.repository = {
        owner: canonical.owner,
        name: canonical.name,
      };
      op.record.childPath = pathRules(this.platform).join(
        op.record.parent.realPath,
        canonical.name,
      );
      op.record.remote = {
        createdByPtah: true,
        repository: {
          nodeId: outcome.repository.nodeId,
          ownerId: outcome.repository.ownerId,
          owner: canonical.owner,
          name: canonical.name,
          url: canonical.httpsUrl,
          visibility: outcome.repository.visibility,
        },
      };

      if (op.abortController.signal.aborted) {
        // Preserve confirmed remote and suppress clone on post-dispatch cancel.
        await cleanupStageIfCreated();
        this.finishCancelled(op);
        return;
      }

      await this.executeCloneStage(
        op,
        canonical.owner,
        canonical.name,
        preparedStage,
      );
    } catch {
      // degradation-audit: reported - each branch ends the operation as failed or
      // unconfirmed, and the operation panel shows that state.
      await cleanupStageIfCreated();
      if (!dispatched) {
        this.releaseBlockIfClear(key);
        this.finishFailed(op, 'unexpected');
        return;
      }
      if (!op.record.remote) {
        if (currentAttempt && !currentAttempt.outcome) {
          currentAttempt.outcome = {
            kind: 'unconfirmed',
            contradiction: false,
          };
        }
        op.record.state = 'unconfirmed';
        op.record.createCheck = 'unknown';
        op.record.failure = {
          code: 'create-unconfirmed',
          repository: { ...op.record.repository },
          operationId: op.record.operationId,
        };
        this.releaseSlot(op.record.operationId);
        this.emitChange();
        return;
      }
      this.finishFailed(op, 'clone-failed');
    }
  }

  private async executeCloneStage(
    op: InternalOperation,
    owner: string,
    name: string,
    preparedStage?: PreparedStage,
  ): Promise<void> {
    op.record.stage = 'clone';
    op.record.cloneStartedAt = Date.now();
    op.record.cloneProgress = undefined;
    this.emitChange();

    const result = await cloneWorkspace({
      owner,
      name,
      parent: op.record.parent,
      childPath: op.record.childPath,
      processes: this.options.processes,
      lock: this.options.lock,
      gitResolver: this.options.gitResolver,
      ghResolver: this.options.ghResolver,
      signal: op.abortController.signal,
      shouldDeleteIncompleteOnCancel: () => !this.shutdownCancel,
      env: this.options.env,
      platform: this.platform,
      preparedStage,
      fsHooks: this.options.fsHooks,
      onStagingCreated: (staging: FolderIdentity) => {
        op.record.staging = staging;
        this.emitChange();
      },
      onProgress: (progress) => {
        if (op.record.state !== 'running') return;
        op.record.cloneProgress = progress;
        this.emitChange();
      },
    });

    if (result.kind === 'succeeded') {
      op.record.checkout = result.checkout;
      op.record.empty = result.empty;
      op.record.staging = undefined;
      op.record.retainedPath = undefined;
      op.record.state = 'succeeded';
      op.record.failure = undefined;
      this.releaseSlot(op.record.operationId);
      this.emitChange();
      return;
    }

    if (result.kind === 'stop-failed') {
      this.enterStopFailed(
        op,
        async (): Promise<StopResolution> => {
          const stopRes = await result.retryStop();
          return {
            stop: stopRes.stop,
            retainedPath: stopRes.retainedPath,
            nextState: 'cancelled',
          };
        },
        { staging: result.staging, retainedPath: result.retainedPath },
      );
      return;
    }

    if (result.kind === 'cancelled') {
      op.record.staging = result.staging;
      op.record.retainedPath = result.retainedPath;
      this.finishCancelled(op);
      return;
    }

    op.record.staging = result.staging;
    op.record.retainedPath = result.retainedPath;
    this.finishFailed(
      op,
      result.code,
      result.childPath ? { childPath: result.childPath } : undefined,
    );
  }

  private applyConfirmedStop(
    op: InternalOperation,
    stopResult: StopResolution,
  ): void {
    op.activeStop = undefined;
    op.record.state = stopResult.nextState ?? 'cancelled';
    op.record.failure = stopResult.failure;
    op.record.retainedPath = stopResult.retainedPath;
    if (stopResult.retainedPath === undefined) {
      op.record.staging = undefined;
    }
    if (this.activeOperationId === op.record.operationId) {
      this.activeOperationId = null;
    }
    this.emitChange();
  }

  private enterStopFailed(
    op: InternalOperation,
    retryStop: () => Promise<StopResolution>,
    extra?: {
      readonly createCheck?: OperationRecord['createCheck'];
      readonly staging?: FolderIdentity;
      readonly retainedPath?: string;
    },
  ): void {
    if (extra?.createCheck !== undefined) {
      op.record.createCheck = extra.createCheck;
    }
    if (extra && 'staging' in extra) {
      op.record.staging = extra.staging;
    }
    if (extra && 'retainedPath' in extra) {
      op.record.retainedPath = extra.retainedPath;
    }
    op.record.state = 'stop-failed';
    op.record.failure = {
      code: 'stop-failed',
      operationId: op.record.operationId,
    };
    op.activeStop = retryStop;
    // Read before the change event, which can give the operation to the next window.
    const ownerless = this.destroyedWindows.has(op.ownerWindowId);
    this.emitChange();
    if (ownerless && !this.shuttingDown) {
      void this.retryOwnerlessStop(op);
    }
  }

  private async retryOwnerlessStop(op: InternalOperation): Promise<void> {
    if (op.record.state !== 'stop-failed' || !op.activeStop) return;
    if (!op.stopRetryPromise) {
      op.stopRetryPromise = op.activeStop().finally(() => {
        op.stopRetryPromise = undefined;
      });
    }
    const stopResult = await op.stopRetryPromise;
    if (stopResult.stop === 'confirmed' && op.record.state === 'stop-failed') {
      this.applyConfirmedStop(op, stopResult);
    }
  }

  private makeCommandRetryStop(
    op: InternalOperation,
    options: {
      readonly blockKey?: string;
      readonly preparedStage?: PreparedStage;
      readonly nextState?: 'cancelled' | 'unconfirmed';
      readonly failure?: OperationFailure;
    } = {},
  ): () => Promise<StopResolution> {
    return async () => {
      // degradation-audit: reported - the operation stays in stop-failed.
      const confirmed = this.options.retryCommandStop
        ? await this.options.retryCommandStop().catch(() => false)
        : false;
      if (!confirmed) {
        return {
          stop: 'unconfirmed',
          retainedPath: op.record.retainedPath,
        };
      }
      if (options.blockKey && options.nextState !== 'unconfirmed') {
        this.releaseBlockIfClear(options.blockKey);
      }
      let retainedPath = op.record.retainedPath;
      if (options.preparedStage && !this.shutdownCancel) {
        const removed = await removeEmptyStageSafely(
          op.record.parent,
          options.preparedStage.staging.realPath,
          this.platform,
          this.options.fsHooks,
          {
            dev: options.preparedStage.staging.dev,
            ino: options.preparedStage.staging.ino,
          },
        );
        if (removed) {
          retainedPath = undefined;
        }
      }
      return {
        stop: 'confirmed',
        retainedPath,
        nextState: options.nextState ?? 'cancelled',
        failure: options.failure,
      };
    };
  }

  private releaseSlot(operationId: string): void {
    if (this.activeOperationId === operationId) {
      this.activeOperationId = null;
    }
  }

  private finishCancelled(op: InternalOperation): void {
    op.record.state = 'cancelled';
    op.record.failure = undefined;
    this.releaseSlot(op.record.operationId);
    this.emitChange();
  }

  private finishFailed(
    op: InternalOperation,
    code: OperationFailure['code'],
    extra?: Partial<OperationFailure>,
  ): void {
    op.record.state = 'failed';
    op.record.failure = {
      code,
      ...extra,
      operationId: op.record.operationId,
    };
    this.releaseSlot(op.record.operationId);
    this.emitChange();
  }
}
