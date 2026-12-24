import {
  computed,
  inject,
  Injectable,
  signal,
  type Signal,
} from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  normalizeProjectRoot,
  type ProjectState,
  type ProjectStateIssue,
  type ProjectStateOutcome,
  type ProjectStateReadResult,
} from '@ptah-extension/shared';

/**
 * What the last pull said about the file. `unknown` before the first answer.
 * `invalid` keeps the last good `state`; `missing` has none.
 */
export type ProjectStatePhase = 'unknown' | 'ok' | 'missing' | 'invalid';

export interface ProjectRejection {
  issues: ProjectStateIssue[];
  /** ISO time the host refused the patch. */
  at: string;
}

export interface ProjectStateEntry {
  /** `normalizeProjectRoot` of the workspace folder. */
  rootKey: string;
  phase: ProjectStatePhase;
  /** The last good state. Stays while the file is `invalid` or a patch was rejected. */
  state: ProjectState | null;
  /** Issues of an `invalid` file. */
  issues: ProjectStateIssue[];
  /** The file was written by a newer version of Ptah. */
  newerVersion: boolean;
  /** Set by a `rejected` push, cleared by a newer state. Drives "Page not updated". */
  rejection: ProjectRejection | null;
  /** The RPC failed. The phase and the state are kept. */
  error: string | null;
  loading: boolean;
  /** Epoch ms of the host write of `state`. */
  updatedAtMs: number | null;
}

function emptyEntry(rootKey: string): ProjectStateEntry {
  return {
    rootKey,
    phase: 'unknown',
    state: null,
    issues: [],
    newerVersion: false,
    rejection: null,
    error: null,
    loading: false,
    updatedAtMs: null,
  };
}

function writtenAt(state: ProjectState): number {
  const parsed = Date.parse(state.updatedAt);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

function sameVersion(a: ProjectState | null, b: ProjectState): boolean {
  return !!a && a.stateId === b.stateId && a.revision === b.revision;
}

/**
 * Renderer copy of `.ptah/project-state.json`, one entry per workspace root.
 *
 * Order rule: a pull and a push apply when their `stateId` differs from the
 * held state (a new project: reset) or their `revision` is not lower. A
 * push needs a higher revision. A pull that answers after a push was applied
 * meanwhile is ignored, so the page never goes back to an older state.
 */
@Injectable({ providedIn: 'root' })
export class ProjectStateStore {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly _entries = signal<ReadonlyMap<string, ProjectStateEntry>>(
    new Map(),
  );
  private readonly views = new Map<string, Signal<ProjectStateEntry>>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly pageTabs = new Map<string, number>();
  /** Count of applied pushes per root. A pull that sees it change is stale. */
  private readonly pushCount = new Map<string, number>();

  public readonly entries = this._entries.asReadonly();

  /** The key every consumer of the store and the outbox uses for a folder. */
  public rootKeyOf(workspacePath: string): string {
    return normalizeProjectRoot(workspacePath);
  }

  /** Reactive entry of one workspace; an empty entry until the first pull. */
  public entry(rootKey: string): Signal<ProjectStateEntry> {
    let view = this.views.get(rootKey);
    if (!view) {
      view = computed(
        () => this._entries().get(rootKey) ?? emptyEntry(rootKey),
      );
      this.views.set(rootKey, view);
    }
    return view;
  }

  /**
   * A page tab asks to receive pushes. The returned function releases it.
   * The message handler drops pushes that no registered page tab matches.
   */
  public registerPageTab(tabId: string): () => void {
    this.pageTabs.set(tabId, (this.pageTabs.get(tabId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.pageTabs.get(tabId) ?? 1) - 1;
      if (left <= 0) this.pageTabs.delete(tabId);
      else this.pageTabs.set(tabId, left);
    };
  }

  public pageTabIds(): readonly string[] {
    return [...this.pageTabs.keys()];
  }

  /**
   * Pulls the file with `harness:get-project-state`. Calls for one folder
   * that overlap share one request. A failed call keeps the phase and the
   * state and sets `error`.
   */
  public refresh(workspaceRoot: string): Promise<void> {
    const rootKey = this.rootKeyOf(workspaceRoot);
    const running = this.inFlight.get(rootKey);
    if (running) return running;
    this.patch(rootKey, { loading: true });
    const run = this.pull(rootKey, workspaceRoot).finally(() => {
      this.inFlight.delete(rootKey);
    });
    this.inFlight.set(rootKey, run);
    return run;
  }

  private async pull(rootKey: string, workspaceRoot: string): Promise<void> {
    const pushesBefore = this.pushCount.get(rootKey) ?? 0;
    const rejectionBefore = this.entry(rootKey)().rejection;
    try {
      const response = await this.rpc.call('harness:get-project-state', {
        workspaceRoot,
      });
      if (!response.isSuccess()) {
        this.patch(rootKey, {
          loading: false,
          error: response.error ?? 'Could not read the project file.',
        });
        return;
      }
      const data = response.data;
      if (!data.success) {
        this.patch(rootKey, { loading: false, error: data.error });
        return;
      }
      if ((this.pushCount.get(rootKey) ?? 0) !== pushesBefore) {
        // A newer state push arrived while the read was in flight. Keep it,
        // even when the reply is missing or from another project.
        this.patch(rootKey, { loading: false, error: null });
        return;
      }
      // A refused patch writes nothing, so the reply is still the file as it is.
      // Apply it and keep a rejection that arrived while the read was in flight.
      const rejectionNow = this.entry(rootKey)().rejection;
      this.applyPull(rootKey, data.result);
      // A file written after the refusal is a retry that worked: the refusal
      // is old, and the next push of that revision cannot clear it.
      // A date that cannot be read counts as "not later": the refusal stays.
      const retriedSince =
        data.result.kind === 'ok' &&
        rejectionNow !== null &&
        Date.parse(data.result.state.updatedAt) > Date.parse(rejectionNow.at);
      if (rejectionNow !== rejectionBefore && !retriedSince) {
        this.patch(rootKey, { rejection: rejectionNow });
      }
    } catch {
      // degradation-audit: reported - the page shows "Could not read the project file" with Retry.
      this.patch(rootKey, {
        loading: false,
        error: 'Could not read the project file.',
      });
    }
  }

  /**
   * A pull answer replaces what the store holds. `pull` has already dropped
   * a reply that a push overtook (`pushCount`), so what arrives here is the
   * file as it is now: also an older revision of the same project, such as a
   * file restored from git or a backup. (A push is the one path that keeps
   * the revision rule: see `applyPush`.)
   */
  public applyPull(rootKey: string, result: ProjectStateReadResult): void {
    const current = this._entries().get(rootKey) ?? emptyEntry(rootKey);
    if (result.kind === 'ok') {
      this.set({
        ...current,
        phase: 'ok',
        state: result.state,
        issues: [],
        newerVersion: false,
        // A pull of the same version the page already shows says nothing new
        // about a refused patch, so the banner stays until a newer state.
        rejection: sameVersion(current.state, result.state)
          ? current.rejection
          : null,
        error: null,
        loading: false,
        updatedAtMs: writtenAt(result.state),
      });
    } else if (result.kind === 'missing') {
      this.set({
        ...emptyEntry(rootKey),
        phase: 'missing',
      });
    } else {
      this.set({
        ...current,
        phase: 'invalid',
        issues: result.issues,
        newerVersion: result.newerVersion === true,
        error: null,
        loading: false,
      });
    }
  }

  /**
   * Applies a `project-state:changed` outcome. Returns whether the store
   * changed. An `ok` outcome with a lower or equal revision of the same
   * `stateId` is ignored.
   */
  public applyPush(rootKey: string, outcome: ProjectStateOutcome): boolean {
    const current = this._entries().get(rootKey) ?? emptyEntry(rootKey);
    if (outcome.kind === 'rejected') {
      this.set({
        ...current,
        rejection: { issues: outcome.issues, at: outcome.at },
      });
      return true;
    }
    const held = current.state;
    if (
      held &&
      held.stateId === outcome.state.stateId &&
      outcome.state.revision <= held.revision
    ) {
      return false;
    }
    this.pushCount.set(rootKey, (this.pushCount.get(rootKey) ?? 0) + 1);
    this.set({
      ...current,
      phase: 'ok',
      state: outcome.state,
      issues: [],
      newerVersion: false,
      rejection: null,
      error: null,
      updatedAtMs: writtenAt(outcome.state),
    });
    return true;
  }

  private patch(rootKey: string, change: Partial<ProjectStateEntry>): void {
    const current = this._entries().get(rootKey) ?? emptyEntry(rootKey);
    this.set({ ...current, ...change });
  }

  private set(entry: ProjectStateEntry): void {
    this._entries.update((entries) => {
      const next = new Map(entries);
      next.set(entry.rootKey, entry);
      return next;
    });
  }
}
