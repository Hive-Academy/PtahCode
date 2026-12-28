import { randomUUID } from 'node:crypto';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type {
  SpaceNavigateOutcome,
  SpaceNavigatePush,
  SpaceSharedSnapshot,
} from '@ptah-extension/shared';

export const SPACE_STATE_SERVICE = PLATFORM_TOKENS.SPACE_STATE_SERVICE;
export const SPACE_NAVIGATE_TIMEOUT_MS = 15_000;

interface SpaceBinding {
  readonly instanceId: string;
  snapshot?: SpaceSharedSnapshot;
}

interface PendingNavigate {
  readonly binding: SpaceBinding;
  readonly resolve: (result: { readonly path: string }) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class SpaceStateService {
  private readonly bindings = new Map<string, SpaceBinding>();
  private readonly pending = new Map<string, PendingNavigate>();

  constructor(
    private readonly pushNavigate: (
      payload: SpaceNavigatePush,
    ) => Promise<boolean>,
  ) {}

  bindSession(
    sessionId: string,
    instanceId: string,
    snapshot?: SpaceSharedSnapshot,
  ): void {
    if (this.instanceFor(sessionId) !== instanceId) {
      this.unbindSession(sessionId);
      this.bindings.set(sessionId, { instanceId });
    }
    if (snapshot) this.shareSnapshot(sessionId, instanceId, snapshot);
  }

  /** Canonical provider IDs and renderer tab IDs share one binding and snapshot. */
  bindAlias(alias: string, sessionId: string): boolean {
    const binding = this.bindings.get(sessionId);
    if (!binding) return false;
    if (this.bindings.get(alias) === binding) return true;
    this.unbindSession(alias);
    this.bindings.set(alias, binding);
    return true;
  }

  instanceFor(sessionId: string | undefined): string | undefined {
    return sessionId === undefined
      ? undefined
      : this.bindings.get(sessionId)?.instanceId;
  }

  snapshotFor(sessionId: string | undefined): SpaceSharedSnapshot | undefined {
    return sessionId === undefined
      ? undefined
      : this.bindings.get(sessionId)?.snapshot;
  }

  shareSnapshot(
    sessionId: string,
    instanceId: string,
    snapshot: SpaceSharedSnapshot,
  ): boolean {
    const binding = this.bindings.get(sessionId);
    if (!binding || binding.instanceId !== instanceId) return false;

    binding.snapshot = Object.freeze({
      space: Object.freeze({
        title: snapshot.space.title,
        origin: snapshot.space.origin,
      }),
      path: snapshot.path,
      title: snapshot.title,
      selection: Object.freeze(
        snapshot.selection.map(({ type, id, label }) =>
          Object.freeze({ type, id, label }),
        ),
      ),
    });
    return true;
  }

  unbindSession(sessionId: string): void {
    const binding = this.bindings.get(sessionId);
    if (!binding) return;
    for (const [id, candidate] of this.bindings) {
      if (candidate === binding) this.bindings.delete(id);
    }
    for (const [requestId, pending] of this.pending) {
      if (pending.binding === binding) {
        this.rejectNavigate(requestId, 'The Space was closed or unbound.');
      }
    }
  }

  unbindInstance(instanceId: string): void {
    for (const [sessionId, binding] of this.bindings) {
      if (binding.instanceId === instanceId) this.unbindSession(sessionId);
    }
  }

  navigate(
    sessionId: string,
    target: Pick<SpaceNavigatePush, 'path' | 'highlight'>,
  ): Promise<{ readonly path: string }> {
    const binding = this.bindings.get(sessionId);
    if (!binding)
      return Promise.reject(new Error('No Space is open beside this session'));

    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.rejectNavigate(requestId, 'Space navigation timed out.'),
        SPACE_NAVIGATE_TIMEOUT_MS,
      );
      this.pending.set(requestId, { binding, resolve, reject, timer });
      void this.deliverNavigate({
        ...target,
        requestId,
        spaceInstanceId: binding.instanceId,
      });
    });
  }

  resolveNavigateResult(
    requestId: string,
    outcome: SpaceNavigateOutcome,
  ): boolean {
    const pending = this.takePending(requestId);
    if (!pending) return false;
    if (outcome.result) pending.resolve({ path: outcome.result.path });
    else
      pending.reject(
        new Error(
          outcome.error.code === -32003
            ? 'Space navigation was superseded.'
            : 'The Space could not open that page.',
        ),
      );
    return true;
  }

  private async deliverNavigate(payload: SpaceNavigatePush): Promise<void> {
    try {
      if (await this.pushNavigate(payload)) return;
    } catch {
      // degradation-audit: reported — the pending tool call receives a delivery error below.
      this.rejectNavigate(
        payload.requestId,
        'The Space could not receive navigation.',
      );
      return;
    }
    this.rejectNavigate(
      payload.requestId,
      'The Space could not receive navigation.',
    );
  }

  private rejectNavigate(requestId: string, message: string): void {
    this.takePending(requestId)?.reject(new Error(message));
  }

  private takePending(requestId: string): PendingNavigate | undefined {
    const pending = this.pending.get(requestId);
    if (pending) {
      this.pending.delete(requestId);
      clearTimeout(pending.timer);
    }
    return pending;
  }
}
