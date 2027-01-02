import type { Signal, WritableSignal } from '@angular/core';
import type {
  KnowledgeDecisionStateWire,
  KnowledgeReleaseBranchWire,
} from '@ptah-extension/shared';
import { messageOf } from './knowledge-error-message';
import type { KnowledgeRpcService } from './knowledge-rpc.service';

/** One area's decision. `branch: null` clears it. */
export interface KnowledgeDecisionStateInput {
  readonly area: string;
  readonly branch: KnowledgeReleaseBranchWire | null;
  readonly choice?: string | null;
  readonly className?: string | null;
}

/** What the binding needs from the `KnowledgeStateService` that owns it. */
export interface KnowledgeBindingDeps {
  readonly rpc: KnowledgeRpcService;
  readonly workspaceRoot: Signal<string | null>;
  /** The one error message of the library, shared with every other action. */
  readonly error: WritableSignal<string | null>;
  /** Makes a signal that resets when the project changes. */
  readonly perProject: <T>(initial: T) => WritableSignal<T>;
}

interface BindingResult {
  readonly enabled: boolean;
  readonly disclosureAckAt: number | null;
  readonly decisionBranch: KnowledgeReleaseBranchWire | null;
}

/**
 * Which knowledge base is on for the open project (U8), and the decision
 * states the user set for it.
 *
 * `KnowledgeStateService` builds the only instance and exposes its members, so
 * views read that service and never this class.
 */
export class KnowledgeBindingState {
  /** Numbers each binding read; only the newest one may write its result. */
  private bindingReadSeq = 0;
  /** Numbers each binding write when it starts; only the newest may apply. */
  private bindingWriteStarted = 0;
  /**
   * Counts the binding writes whose result was applied. A read that began
   * before one of them may hold the setting from before it, so it drops its
   * result when this count moved.
   */
  private bindingWriteApplied = 0;
  /** Counts the binding writes whose failure was shown. */
  private bindingWriteFailures = 0;
  /** Counts the binding writes that were sent and have not ended. */
  private bindingWritesInFlight = 0;
  /**
   * The project in which a write reached the host but lost its place to a newer
   * write. The screen may hold neither result, so it reads again when the last
   * write has ended and no applied write has cleared this mark.
   */
  private bindingResyncRoot: string | null | undefined = undefined;

  /** What a view has asked for, so a project switch reloads only that. */
  private bindingRequested = false;
  private decisionStatesRequested = false;

  // Everything below describes ONE project, so it resets with the root.
  private readonly _boundBaseId: WritableSignal<string | null>;
  private readonly _bindingEnabled: WritableSignal<boolean>;
  private readonly _disclosureAckAt: WritableSignal<number | null>;
  private readonly _decisionBranch: WritableSignal<KnowledgeReleaseBranchWire | null>;
  private readonly _decisionAreas: WritableSignal<readonly string[]>;
  private readonly _decisionStates: WritableSignal<
    readonly KnowledgeDecisionStateWire[]
  >;

  public readonly boundBaseId: Signal<string | null>;
  public readonly bindingEnabled: Signal<boolean>;
  public readonly disclosureAckAt: Signal<number | null>;
  /**
   * The decision state the user set for this project, or `null` for "not set".
   *
   * `null` is not `'open'`: it means the gate falls back to the workspace
   * decision record, which version 1 never writes, so the effective branch is
   * `open` either way — but only one of the two is a choice the user made.
   */
  public readonly decisionBranch: Signal<KnowledgeReleaseBranchWire | null>;

  /** Every area the gate knows, whether or not the user has set one. */
  public readonly decisionAreas: Signal<readonly string[]>;

  /**
   * Only the areas the user HAS set. An absent area means "not set", which is
   * not the same as `open`: cleared falls back to the workspace decision
   * record, and `open` is the user saying the question is still open.
   */
  public readonly decisionStates: Signal<readonly KnowledgeDecisionStateWire[]>;

  public constructor(private readonly deps: KnowledgeBindingDeps) {
    this._boundBaseId = deps.perProject<string | null>(null);
    this._bindingEnabled = deps.perProject<boolean>(false);
    this._disclosureAckAt = deps.perProject<number | null>(null);
    this._decisionBranch = deps.perProject<KnowledgeReleaseBranchWire | null>(
      null,
    );
    this._decisionAreas = deps.perProject<readonly string[]>([]);
    this._decisionStates = deps.perProject<
      readonly KnowledgeDecisionStateWire[]
    >([]);
    this.boundBaseId = this._boundBaseId.asReadonly();
    this.bindingEnabled = this._bindingEnabled.asReadonly();
    this.disclosureAckAt = this._disclosureAckAt.asReadonly();
    this.decisionBranch = this._decisionBranch.asReadonly();
    this.decisionAreas = this._decisionAreas.asReadonly();
    this.decisionStates = this._decisionStates.asReadonly();
  }

  /** The state for one area, or `null` when the user has not set it. */
  public decisionStateFor(area: string): KnowledgeDecisionStateWire | null {
    return this._decisionStates().find((state) => state.area === area) ?? null;
  }

  /** Reads again what a view has asked for before; nothing else. */
  public reloadRequested(): void {
    if (this.bindingRequested) void this.refreshBinding();
    if (this.decisionStatesRequested) void this.refreshDecisionStates();
  }

  public refreshBinding(): Promise<void> {
    return this.readBinding(false);
  }

  /**
   * `keepWriteError` is for the read that follows a write: a failure of that
   * read must not replace the message of a write that failed.
   */
  private async readBinding(keepWriteError: boolean): Promise<void> {
    this.bindingRequested = true;
    const root = this.deps.workspaceRoot();
    const seq = ++this.bindingReadSeq;
    const applied = this.bindingWriteApplied;
    const failures = this.bindingWriteFailures;
    // A response is old when the project changed or when a newer read began.
    const isOld = (): boolean =>
      this.deps.workspaceRoot() !== root || seq !== this.bindingReadSeq;
    // A write that was applied after this read began leaves the response
    // without its effect. A write result only describes one base, so the
    // screen needs a read that began after the write.
    const isBeforeWrite = (): boolean => applied !== this.bindingWriteApplied;
    try {
      const binding = await this.deps.rpc.getBinding({ workspaceRoot: root });
      if (isOld()) return;
      if (isBeforeWrite()) return this.readBinding(keepWriteError);
      this._boundBaseId.set(binding.baseId);
      this._bindingEnabled.set(binding.enabled);
      this._disclosureAckAt.set(binding.disclosureAckAt);
      this._decisionBranch.set(binding.decisionBranch);
    } catch (error: unknown) {
      // degradation-audit: reported - the error reaches the user through
      // `_error`; the bare `return` above only drops a response that a newer
      // read or a project switch has replaced.
      if (isOld()) return;
      if (isBeforeWrite()) return this.readBinding(keepWriteError);
      // A write failed after this read began. Its message tells the user what
      // to do, so a read failure does not replace it.
      if (failures !== this.bindingWriteFailures) return;
      // The read that follows a failed write keeps that write's message.
      if (keepWriteError && this.deps.error() !== null) return;
      this.deps.error.set(
        messageOf(error, 'The project setting could not be read.'),
      );
    }
  }

  /**
   * Turn a base on or off for this project.
   *
   * `disclosureAcknowledged` is passed only when enabling: the host refuses to
   * turn a base on until the user has seen that retrieved passages are sent to
   * the chat model (U8). Turning one off needs no acknowledgement.
   */
  public async setBinding(
    baseId: string,
    enabled: boolean,
    disclosureAcknowledged = false,
  ): Promise<void> {
    const root = this.deps.workspaceRoot();
    await this.writeBinding(
      baseId,
      root,
      () =>
        this.deps.rpc.setBinding({
          baseId,
          workspaceRoot: root,
          enabled,
          ...(enabled ? { disclosureAcknowledged } : {}),
        }),
      'The project setting was not changed.',
    );
  }

  /**
   * Records the decision state for this project.
   *
   * It rides on `setBinding` rather than a method of its own, because the state
   * belongs to the same binding row: there is one answer per project, not one
   * per base. Turning a base off never clears it.
   */
  public async setDecisionBranch(
    baseId: string,
    decisionBranch: KnowledgeReleaseBranchWire,
  ): Promise<void> {
    // The decision rides on the binding row of the base that is ON, not on the
    // one the picker happens to show: the gate reads the enabled row, so a
    // decision written anywhere else would be inert, and writing it against
    // another base would report that base as off for the project.
    const target = this._boundBaseId() ?? baseId;
    const enabled = this._bindingEnabled() && this._boundBaseId() === target;
    const root = this.deps.workspaceRoot();
    await this.writeBinding(
      target,
      root,
      () =>
        this.deps.rpc.setBinding({
          baseId: target,
          workspaceRoot: root,
          enabled,
          // Re-stating an enable needs the acknowledgement again; the host keeps
          // the earlier one, so this only matters for a base enabled before.
          ...(enabled ? { disclosureAcknowledged: true } : {}),
          decisionBranch,
        }),
      'The decision state was not saved.',
    );
  }

  /**
   * Sends one binding write and shows its result, unless the project changed
   * or a newer write began. A newer write decides what the screen shows, so an
   * older result, or an older failure, must not replace it.
   */
  private async writeBinding(
    baseId: string,
    root: string | null,
    send: () => Promise<BindingResult>,
    failure: string,
  ): Promise<void> {
    const write = ++this.bindingWriteStarted;
    this.bindingWritesInFlight += 1;
    try {
      const result = await send();
      if (this.deps.workspaceRoot() !== root) return;
      if (write !== this.bindingWriteStarted) {
        // It reached the host. If the newer write fails, the screen needs a read.
        this.bindingResyncRoot = root;
        return;
      }
      // The mark stays: another write may still be in flight, and the host may
      // have handled the writes in another order than their answers came back.
      this.bindingWriteApplied += 1;
      this.applyBinding(baseId, result);
    } catch (error: unknown) {
      // degradation-audit: reported - the error reaches the user through
      // `_error`; the bare `return` only drops a failure of a write that a
      // newer write or a project switch has replaced.
      if (
        this.deps.workspaceRoot() !== root ||
        write !== this.bindingWriteStarted
      ) {
        return;
      }
      this.deps.error.set(messageOf(error, failure));
      this.bindingWriteFailures += 1;
    } finally {
      this.bindingWritesInFlight -= 1;
      if (
        this.bindingWritesInFlight === 0 &&
        this.bindingResyncRoot !== undefined
      ) {
        const resync = this.bindingResyncRoot === this.deps.workspaceRoot();
        this.bindingResyncRoot = undefined;
        if (resync) void this.readBinding(true);
      }
    }
  }

  /** Loads every per-area decision state for the open project. */
  public async refreshDecisionStates(): Promise<void> {
    this.decisionStatesRequested = true;
    const root = this.deps.workspaceRoot();
    // U11: version 1 keys the states on the workspace root, so there is
    // nothing to read without one. Silent, not an error: no project open is an
    // ordinary state, not a failure.
    if (!root) {
      this._decisionAreas.set([]);
      this._decisionStates.set([]);
      return;
    }
    try {
      const result = await this.deps.rpc.listDecisionStates({
        workspaceRoot: root,
      });
      // A slower earlier response must not land under a newer project.
      if (this.deps.workspaceRoot() !== root) return;
      this._decisionAreas.set(result.areas);
      this._decisionStates.set(result.states);
    } catch (error: unknown) {
      // degradation-audit: reported - the error reaches the user through
      // `_error`; the bare `return` above only drops a response for a project
      // they have already navigated away from.
      if (this.deps.workspaceRoot() !== root) return;
      this.deps.error.set(
        messageOf(error, 'The decision states could not be read.'),
      );
    }
  }

  /**
   * Sets or clears one area's state.
   *
   * `branch: null` CLEARS it. The class or product travels with the branch
   * because the retrieval gate licenses vendors from those fields: a branch on
   * its own moves `product-accepted` no further than `open`.
   *
   * This never writes to `.ptah/scope-decisions.md`. That file is the user's
   * document and Ptah does not edit it.
   */
  public async setDecisionState(
    input: KnowledgeDecisionStateInput,
  ): Promise<void> {
    const root = this.deps.workspaceRoot();
    if (!root) return;
    try {
      const result = await this.deps.rpc.setDecisionState({
        workspaceRoot: root,
        area: input.area,
        branch: input.branch,
        choice: input.choice ?? null,
        className: input.className ?? null,
      });
      if (this.deps.workspaceRoot() !== root) return;
      this._decisionAreas.set(result.areas);
      this._decisionStates.set(result.states);
    } catch (error: unknown) {
      this.deps.error.set(
        messageOf(error, 'The decision state was not saved.'),
      );
    }
  }

  private applyBinding(baseId: string, result: BindingResult): void {
    this._disclosureAckAt.set(result.disclosureAckAt);
    this._decisionBranch.set(result.decisionBranch);
    if (result.enabled) {
      this._bindingEnabled.set(true);
      this._boundBaseId.set(baseId);
      return;
    }
    // A write that turned nothing on only speaks for the project when it
    // concerned the base that was on. Otherwise another base is still on and
    // saying "none" here would hide it.
    if (this._boundBaseId() === null || this._boundBaseId() === baseId) {
      this._bindingEnabled.set(false);
      this._boundBaseId.set(null);
    }
  }
}
