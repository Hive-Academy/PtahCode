import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { ClaudeRpcService, WorkspaceScopeService } from '@ptah-extension/core';
import {
  MESSAGE_TYPES,
  type HarnessSkillDraftView,
  type RpcUserErrorCode,
} from '@ptah-extension/shared';

const DEFAULT_LOAD_ERROR = 'Could not load pending skill drafts.';
const DEFAULT_ACCEPT_ERROR = 'Could not accept this skill draft.';
const DEFAULT_DISCARD_ERROR = 'Could not discard this skill draft.';
const DRAFT_CHANGED_COPY = 'The draft changed. Review it again.';
const DRAFT_NOT_FOUND_COPY =
  'This draft was replaced or removed. Review the current list.';
const DRAFT_DESTINATION_UNSAFE_COPY =
  'Ptah cannot write this skill: its folder is a link or lies outside the plugins folder.';
const DRAFT_WORKSPACE_MISMATCH_COPY =
  'This draft belongs to a different workspace or no workspace is open.';
const SKILL_EXISTS_COPY =
  'A skill with this name already exists. Discard this draft.';

/** Result of accepting a pending skill draft. */
export type SkillDraftAcceptOutcome =
  | {
      readonly status: 'accepted';
      readonly skillId: string;
      readonly skillPath: string;
      readonly scope: 'workspace' | 'user';
      readonly projection?: {
        readonly ok: boolean;
        readonly message?: string;
      };
    }
  | { readonly status: 'changed'; readonly message: string }
  | { readonly status: 'not-found'; readonly message: string }
  | { readonly status: 'failed'; readonly message: string };

/** Result of discarding a pending skill draft. */
export type SkillDraftDiscardOutcome =
  | { readonly status: 'discarded' }
  | { readonly status: 'failed'; readonly message: string };

/** True when a window message event carries a `harness:skill-drafts-changed` push. */
export function isSkillDraftsChangedMessage(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;
  const candidate = data as { type?: unknown; payload?: unknown };
  if (candidate.type === MESSAGE_TYPES.HARNESS_SKILL_DRAFTS_CHANGED) {
    return true;
  }
  if (candidate.type !== MESSAGE_TYPES.BATCH) return false;
  const payload = candidate.payload as { events?: unknown } | undefined;
  if (!Array.isArray(payload?.events)) return false;
  return payload.events.some(
    (event) =>
      typeof event === 'object' &&
      event !== null &&
      (event as { type?: unknown }).type ===
        MESSAGE_TYPES.HARNESS_SKILL_DRAFTS_CHANGED,
  );
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === 'string' && error.trim().length > 0) {
    return error;
  }
  return fallback;
}

/**
 * Signal state for agent-proposed skill drafts awaiting user review.
 *
 * Loads drafts via `harness:skill-drafts-list`, dispatches
 * `harness:skill-draft-accept` / `harness:skill-draft-discard`, and refreshes
 * automatically on `harness:skill-drafts-changed` pushes while mounted.
 */
@Injectable({ providedIn: 'root' })
export class SkillDraftsStore {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly scope = inject(WorkspaceScopeService, { optional: true });

  private readonly _drafts = signal<readonly HarnessSkillDraftView[]>([]);
  private readonly _loading = signal(false);
  private readonly _loadError = signal<string | null>(null);
  private readonly _busyIds = signal<ReadonlySet<string>>(new Set());

  public readonly drafts = this._drafts.asReadonly();
  public readonly loading = this._loading.asReadonly();
  public readonly loadError = this._loadError.asReadonly();
  public readonly busyIds = this._busyIds.asReadonly();

  private loadGeneration = 0;
  private activeMounts = 0;
  private listening = false;
  private lastWorkspaceGeneration = this.scope?.generation() ?? 0;

  private readonly onWindowMessage = (event: MessageEvent): void => {
    if (!isSkillDraftsChangedMessage(event.data)) return;
    void this.load();
  };

  /**
   * Attach push listening for the lifetime of a mounted review surface and
   * fetch the current list of drafts.
   */
  public mount(destroyRef: DestroyRef): void {
    this.activeMounts += 1;
    if (!this.listening && typeof window !== 'undefined') {
      window.addEventListener('message', this.onWindowMessage);
      this.listening = true;
    }
    destroyRef.onDestroy(() => {
      this.activeMounts = Math.max(0, this.activeMounts - 1);
      if (
        this.activeMounts === 0 &&
        this.listening &&
        typeof window !== 'undefined'
      ) {
        window.removeEventListener('message', this.onWindowMessage);
        this.listening = false;
      }
    });
    void this.load();
  }

  /** Fetch pending drafts from the host. Drops stale out-of-order replies. */
  public async load(): Promise<void> {
    const generation = ++this.loadGeneration;
    const workspace = this.scope?.generation() ?? 0;
    if (workspace !== this.lastWorkspaceGeneration) {
      this.lastWorkspaceGeneration = workspace;
      this._drafts.set([]);
    }
    this._loading.set(true);
    this._loadError.set(null);
    try {
      const result = await this.rpc.call('harness:skill-drafts-list', {});
      if (
        generation !== this.loadGeneration ||
        (this.scope?.generation() ?? 0) !== workspace
      ) {
        return;
      }
      if (!result.isSuccess()) {
        this._loadError.set(errorMessageOf(result.error, DEFAULT_LOAD_ERROR));
        return;
      }
      const drafts = result.data.drafts;
      this._drafts.set(Array.isArray(drafts) ? drafts : []);
    } catch (error: unknown) {
      // degradation-audit: reported - a stale load is dropped because a newer
      // load owns the state; a current failure is shown as the load error.
      if (
        generation !== this.loadGeneration ||
        (this.scope?.generation() ?? 0) !== workspace
      ) {
        return;
      }
      this._loadError.set(errorMessageOf(error, DEFAULT_LOAD_ERROR));
    } finally {
      if (
        generation === this.loadGeneration &&
        (this.scope?.generation() ?? 0) === workspace
      ) {
        this._loading.set(false);
      }
    }
  }

  /**
   * Accept the exact draft version the user reviewed (`draftId` + `contentHash`).
   * Reloads the list on success or when `errorCode` indicates the draft list
   * or conflict state changed.
   */
  public async accept(
    draft: Pick<HarnessSkillDraftView, 'draftId' | 'contentHash'>,
  ): Promise<SkillDraftAcceptOutcome> {
    if (this._busyIds().has(draft.draftId)) {
      return {
        status: 'failed',
        message: 'A decision is already in progress.',
      };
    }
    this.setBusy(draft.draftId, true);
    try {
      const result = await this.rpc.call('harness:skill-draft-accept', {
        draftId: draft.draftId,
        contentHash: draft.contentHash,
      });
      if (!result.isSuccess()) {
        return this.mapAcceptFailure(
          result.errorCode,
          result.error ?? DEFAULT_ACCEPT_ERROR,
        );
      }
      await this.load();
      return {
        status: 'accepted',
        skillId: result.data.skillId,
        skillPath: result.data.skillPath,
        scope: result.data.scope,
        ...(result.data.projection !== undefined
          ? { projection: result.data.projection }
          : {}),
      };
    } catch (error: unknown) {
      return this.mapAcceptFailure(
        undefined,
        errorMessageOf(error, DEFAULT_ACCEPT_ERROR),
      );
    } finally {
      this.setBusy(draft.draftId, false);
    }
  }

  private async mapAcceptFailure(
    errorCode: RpcUserErrorCode | undefined,
    message: string,
  ): Promise<SkillDraftAcceptOutcome> {
    switch (errorCode) {
      case 'SKILL_DRAFT_CHANGED':
        await this.load();
        return { status: 'changed', message: DRAFT_CHANGED_COPY };
      case 'SKILL_DRAFT_NOT_FOUND':
        await this.load();
        return { status: 'not-found', message: DRAFT_NOT_FOUND_COPY };
      case 'SKILL_EXISTS':
        await this.load();
        return { status: 'failed', message: SKILL_EXISTS_COPY };
      case 'SKILL_DESTINATION_UNSAFE':
        return { status: 'failed', message: DRAFT_DESTINATION_UNSAFE_COPY };
      case 'SKILL_DRAFT_WORKSPACE_MISMATCH':
        await this.load();
        return { status: 'failed', message: DRAFT_WORKSPACE_MISMATCH_COPY };
      default:
        return { status: 'failed', message };
    }
  }

  /** Discard a pending skill draft and reload the list on success. */
  public async discard(draftId: string): Promise<SkillDraftDiscardOutcome> {
    if (this._busyIds().has(draftId)) {
      return {
        status: 'failed',
        message: 'A decision is already in progress.',
      };
    }
    this.setBusy(draftId, true);
    try {
      const result = await this.rpc.call('harness:skill-draft-discard', {
        draftId,
      });
      if (!result.isSuccess()) {
        return {
          status: 'failed',
          message: result.error ?? DEFAULT_DISCARD_ERROR,
        };
      }
      await this.load();
      return { status: 'discarded' };
    } catch (error: unknown) {
      return {
        status: 'failed',
        message: errorMessageOf(error, DEFAULT_DISCARD_ERROR),
      };
    } finally {
      this.setBusy(draftId, false);
    }
  }

  private setBusy(draftId: string, busy: boolean): void {
    this._busyIds.update((current) => {
      const next = new Set(current);
      if (busy) next.add(draftId);
      else next.delete(draftId);
      return next;
    });
  }
}
