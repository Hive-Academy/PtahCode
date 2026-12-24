/**
 * Moves live child sessions when the permission level of their parent changes.
 *
 * A child matches its parent unless the user set a level in the tab of the
 * child. A lower level is applied fail closed: the stored level first, so a
 * later resume is not wider, then the policy, then the live level. A child that
 * cannot be lowered ends. A wider level is applied first and the policy goes
 * away afterwards, so a failure keeps the old limit. It is never stored.
 *
 * The user can set a level while a follow step runs. The step then ends at the
 * level of the user, whatever the order in which the two changes landed.
 */
import {
  narrowerChildLevel,
  readChildLimit,
  type SessionMetadataStore,
  type UnattendedSessionPolicy,
  type UnattendedSessionPolicyRegistry,
} from '@ptah-extension/agent-sdk';
import type {
  IAgentAdapter,
  PermissionChangeSource,
  PermissionLevel,
  SessionId,
} from '@ptah-extension/shared';
import type {
  SessionChildRecord,
  SessionChildRegistry,
} from './session-child.registry';

/** A level change that did not settle in this time counts as failed. */
export const CHILD_LEVEL_SET_TIMEOUT_MS = 30_000;
/** A lower level does not wait longer than this for its stored record. */
export const CHILD_LEVEL_STORE_TIMEOUT_MS = 2_000;

/** The part of the runtime of one child that a level change touches. */
export interface FollowedChildRuntime {
  policy: UnattendedSessionPolicy;
  permissionLevel?: PermissionLevel;
  /** The level the user set in the tab of a predecessor. */
  readonly userLevel?: PermissionLevel;
  /** The record of a predecessor was unusable, so the child never gets wider. */
  readonly narrowOnly?: boolean;
  releasePolicy?: () => void;
}

export interface ChildLevelFollowPorts {
  readonly registry: Pick<SessionChildRegistry, 'get'>;
  readonly runtimes: ReadonlyMap<string, FollowedChildRuntime>;
  readonly policies: Pick<
    UnattendedSessionPolicyRegistry,
    'get' | 'register' | 'releaseIfCurrent'
  >;
  readonly store: Pick<SessionMetadataStore, 'get' | 'narrowChildLevel'> | null;
  readonly adapter: Pick<IAgentAdapter, 'setSessionPermissionLevel'> | null;
  /** Every id of a session: tab id and SDK id. */
  ownerIds(sessionOrTabId: string): readonly string[];
  /** The id that the runtime holds a live child under. */
  activeIdOf(child: SessionChildRecord): SessionId | null;
  /** A native chat reports the level of its running turn, not the latest one. */
  reportsTurnLevel(sessionOrTabId: string): boolean;
  liveLevelOf(sessionOrTabId: string): PermissionLevel | undefined;
  /** The limit of the child could not be saved, so the child is ending. */
  isLimitUnsaved(child: SessionChildRecord): boolean;
  endChild(child: SessionChildRecord, reason: string): Promise<void>;
  log(message: string): void;
}

interface FollowState {
  /** The newest step wins; an older one does not apply. */
  generation: number;
  queue: Promise<void>;
  /** A level the user set in this tab, known before it is stored. */
  tabLevel?: PermissionLevel;
  /** The latest live change, when the user made it and it can still roll back. */
  userChange?: { readonly before: PermissionLevel | undefined };
  /** A follow to yolo released the limit, so a lower user level needs it again. */
  limitReleased?: boolean;
}

/** `narrow-only`: an unusable record, so the child can only get stricter. */
type FollowRule =
  | { readonly kind: 'follow' | 'narrow-only' }
  | { readonly kind: 'user-level'; readonly level: PermissionLevel };

const isNarrower = (a: PermissionLevel, b: PermissionLevel): boolean =>
  a !== b && narrowerChildLevel(a, b) === a;

const widerOf = (a: PermissionLevel, b: PermissionLevel): PermissionLevel =>
  isNarrower(a, b) ? b : a;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

async function answerInTime<T>(
  answer: Promise<T>,
  timeoutMs: number,
  who: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${who} did not answer in time`)),
          timeoutMs,
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class ChildLevelFollower {
  private readonly states = new WeakMap<FollowedChildRuntime, FollowState>();
  /** Latest level of each native parent whose running turn still has another. */
  private readonly announced = new Map<string, PermissionLevel>();

  constructor(private readonly ports: ChildLevelFollowPorts) {}

  /** The level that a child follows: the latest one, also during a turn. */
  parentLevelOf(parentId: string): PermissionLevel | undefined {
    const live = this.ports.liveLevelOf(parentId);
    if (!live || !this.ports.reportsTurnLevel(parentId)) return live;
    for (const id of this.ports.ownerIds(parentId)) {
      const latest = this.announced.get(id);
      if (!latest) continue;
      if (latest === live) this.announced.delete(id);
      return latest;
    }
    return live;
  }

  /** The session ended or opened again: its own level is current. */
  forgetAnnounced(...ids: readonly (string | undefined)[]): void {
    for (const id of ids) if (id) this.announced.delete(id);
  }

  onLevelChange(
    changedId: string,
    level: PermissionLevel,
    source: PermissionChangeSource,
  ): void {
    this.trackTabLevel(changedId, level, source);
    if (
      this.ports.reportsTurnLevel(changedId) &&
      this.ports.liveLevelOf(changedId) !== level
    )
      this.announced.set(changedId, level);
    else this.announced.delete(changedId);
    const changedIds = new Set(this.ports.ownerIds(changedId));
    for (const [childId, runtime] of this.ports.runtimes) {
      const child = this.ports.registry.get(childId);
      if (!child) continue;
      const parentIds = [
        child.parentSessionId,
        ...(child.parentSdkSessionId
          ? [child.parentSdkSessionId]
          : this.ports.ownerIds(child.parentSessionId)),
      ];
      if (parentIds.some((id) => changedIds.has(id)))
        // A follow of a follow stops when its level does not change, so a
        // damaged parent record that forms a cycle cannot loop.
        this.schedule(childId, runtime, level, source === 'parent-follow');
    }
  }

  /**
   * Brings a child that just became live to the current level of its parent.
   * A new child runs at the level of its runtime record. A resumed child takes
   * its level from the runtime, so its live level counts.
   */
  reconcile(childId: string, started: 'new' | 'resumed'): void {
    const runtime = this.ports.runtimes.get(childId);
    const child = this.ports.registry.get(childId);
    if (!runtime || !child) return;
    const level = this.parentLevelOf(child.parentSessionId);
    if (!level) return;
    if (started === 'new' && this.matches(childId, runtime, level, level))
      return;
    this.schedule(childId, runtime, level, true);
  }

  private stateOf(runtime: FollowedChildRuntime): FollowState {
    let state = this.states.get(runtime);
    if (!state) {
      state = { generation: 0, queue: Promise.resolve() };
      this.states.set(runtime, state);
    }
    return state;
  }

  private trackTabLevel(
    changedId: string,
    level: PermissionLevel,
    source: PermissionChangeSource,
  ): void {
    if (source === 'parent-follow') return;
    const child = this.ports.registry.get(changedId);
    const runtime = child && this.ports.runtimes.get(child.childSessionId);
    if (!child || !runtime) return;
    const state = this.stateOf(runtime);
    if (source === 'user') {
      state.userChange = { before: state.tabLevel };
      state.tabLevel = level;
      this.matchLimit(child.childSessionId, runtime, state, level);
      return;
    }
    // A `live-only` change leaves the tab level alone. It ends the pairing with
    // the user change before it, so its own rollback changes no tab level. A
    // rollback restores the earlier tab level only for a paired user change.
    const undone = state.userChange;
    state.userChange = undefined;
    if (source === 'live-only') return;
    if (undone) state.tabLevel = undone.before;
    // The parent can have moved while the change of the user was in force.
    if (!state.tabLevel) this.reconcile(child.childSessionId, 'resumed');
  }

  /**
   * The user can choose a level while a follow to yolo runs, and the runtime can
   * announce it after that follow released the limit. The limit comes back at
   * once, and the level is set again because the runtime applied it without one.
   */
  private matchLimit(
    childId: string,
    runtime: FollowedChildRuntime,
    state: FollowState,
    level: PermissionLevel,
  ): void {
    if (!state.limitReleased) return;
    if (level === 'yolo') {
      this.release(childId, runtime, state);
      return;
    }
    if (this.ports.policies.get(childId)?.limitedByChild) return;
    this.limit(childId, runtime);
    this.enqueue(childId, state, async () => {
      if (state.tabLevel)
        await this.keepUserLevel(childId, runtime, state, state.tabLevel, {
          // Applied without the limit, the level can allow more than with it.
          widest: 'yolo',
        });
    });
  }

  private schedule(
    childId: string,
    runtime: FollowedChildRuntime,
    level: PermissionLevel,
    onlyWhenDifferent: boolean,
  ): void {
    const state = this.stateOf(runtime);
    const generation = ++state.generation;
    const current = () =>
      state.generation === generation &&
      this.ports.runtimes.get(childId) === runtime;
    this.enqueue(childId, state, () =>
      this.apply(childId, runtime, state, level, onlyWhenDifferent, current),
    );
  }

  private enqueue(
    childId: string,
    state: FollowState,
    step: () => Promise<void>,
  ): void {
    state.queue = state.queue.then(step).catch((error: unknown) => {
      // degradation-audit: reported - logged; the steps handle each failed level change themselves.
      this.ports.log(
        `${childId} could not follow the level of its parent: ${messageOf(error)}`,
      );
    });
  }

  private async apply(
    childId: string,
    runtime: FollowedChildRuntime,
    state: FollowState,
    level: PermissionLevel,
    onlyWhenDifferent: boolean,
    current: () => boolean,
  ): Promise<void> {
    if (!current()) return;
    if (
      onlyWhenDifferent &&
      this.matches(childId, runtime, level, this.ports.liveLevelOf(childId))
    )
      return;
    const child = this.ports.registry.get(childId);
    if (!child) return;
    const rule = await this.ruleFor(childId, runtime, state);
    if (rule.kind === 'user-level' || !current()) return;
    // A child that is not live takes the level at its next resume.
    const activeId = this.ports.activeIdOf(child);
    if (!activeId || !this.ports.adapter) return;

    const live = this.ports.liveLevelOf(childId);
    const known = runtime.permissionLevel ?? 'ask';
    const lowering =
      isNarrower(level, known) || (!!live && isNarrower(level, live));
    if (
      !lowering &&
      (rule.kind === 'narrow-only' || this.ports.isLimitUnsaved(child))
    )
      return;

    let hasRecord = true;
    if (lowering) {
      hasRecord = await this.storeLower(childId, level);
      // The user or a newer step can decide while the record is written.
      const latest = await this.ruleFor(childId, runtime, state);
      if (latest.kind === 'user-level' || !current()) return;
    }
    // No wait from the last look at the user level to the call below.
    const policyBefore = this.ports.policies.get(childId);
    const recordedBefore = runtime.permissionLevel;
    if (level !== 'yolo') this.limit(childId, runtime);
    const failure =
      !onlyWhenDifferent || live !== level
        ? await this.setLive(childId, activeId, level)
        : undefined;
    if (!failure) {
      runtime.permissionLevel = level;
      this.ports.log(`${childId} follows its parent at "${level}"`);
      // The first record can be written, at the old level, while the child moves.
      // A failed write gets this one retry.
      if (!hasRecord) await this.storeLower(childId, level);
    }
    // The user can decide while the level changes; the call can land last.
    const after = await this.ruleFor(childId, runtime, state);
    if (after.kind === 'user-level') {
      runtime.permissionLevel = recordedBefore;
      await this.keepUserLevel(childId, runtime, state, after.level, {
        // A failed change can leave the child at the level it had before.
        widest: failure ? widerOf(widerOf(level, known), live ?? level) : level,
        policyBefore,
      });
      return;
    }
    if (failure) {
      // A newer step decides the level now.
      if (!lowering || !current()) return;
      await this.ports.endChild(
        child,
        `its permission level could not be lowered to "${level}" with its parent: ${failure}`,
      );
      return;
    }
    // An unreadable user level keeps the limit, and so does a newer step.
    if (current() && level === 'yolo' && after.kind === 'follow')
      this.release(childId, runtime, state, policyBefore);
  }

  /** Sets the live level, never as a user level. Returns why it failed. */
  private async setLive(
    childId: string,
    activeId: SessionId,
    level: PermissionLevel,
  ): Promise<string | undefined> {
    if (!this.ports.adapter) return 'no runtime is available';
    try {
      await answerInTime(
        this.ports.adapter.setSessionPermissionLevel(
          activeId,
          level,
          'parent-follow',
        ),
        CHILD_LEVEL_SET_TIMEOUT_MS,
        'the runtime',
      );
      return undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - logged, and the caller ends a child that stays too wide.
      const reason = messageOf(error);
      this.ports.log(`${childId} could not change to "${level}": ${reason}`);
      return reason;
    }
  }

  /**
   * Puts the level and the limit of the user back after a follow step that ran
   * at the same time. `widest` is the widest level that can be live now: a
   * child that cannot come down from it to the level of the user ends.
   */
  private async keepUserLevel(
    childId: string,
    runtime: FollowedChildRuntime,
    state: FollowState,
    userLevel: PermissionLevel,
    since: {
      readonly widest: PermissionLevel;
      readonly policyBefore?: UnattendedSessionPolicy;
    },
  ): Promise<void> {
    const child = this.ports.registry.get(childId);
    if (!child || this.ports.runtimes.get(childId) !== runtime) return;
    // A child that is not live takes the user level at its next resume.
    const activeId = this.ports.activeIdOf(child);
    if (!activeId) return;
    if (userLevel !== 'yolo') this.limit(childId, runtime);
    const failure = await this.setLive(childId, activeId, userLevel);
    const latest = await this.ruleFor(childId, runtime, state);
    if (latest.kind === 'user-level' && latest.level !== userLevel) {
      await this.keepUserLevel(childId, runtime, state, latest.level, {
        ...since,
        widest: widerOf(since.widest, userLevel),
      });
      return;
    }
    if (failure) {
      if (isNarrower(userLevel, since.widest))
        await this.ports.endChild(
          child,
          `its permission level could not return to "${userLevel}", which the user set: ${failure}`,
        );
      return;
    }
    this.ports.log(`${childId} keeps the user level "${userLevel}"`);
    if (userLevel === 'yolo' && latest.kind === 'user-level')
      this.release(childId, runtime, state, since.policyBefore);
  }

  /** Removes the limit of a child at yolo, unless its record is not saved. */
  private release(
    childId: string,
    runtime: FollowedChildRuntime,
    state: FollowState,
    policyBefore?: UnattendedSessionPolicy,
  ): void {
    const child = this.ports.registry.get(childId);
    if (!child || this.ports.isLimitUnsaved(child)) return;
    if (this.ports.policies.get(childId)?.limitedByChild)
      state.limitReleased = true;
    runtime.releasePolicy?.();
    runtime.releasePolicy = undefined;
    // The runtime registers the policy of a resume itself. One that a newer
    // start registered since the raise began stays.
    if (policyBefore?.limitedByChild)
      this.ports.policies.releaseIfCurrent(childId, policyBefore);
  }

  /**
   * Stores the lower level, best effort: the live child is lowered anyway.
   * `false` when the child has no record yet or the write failed, so a second
   * try is useful.
   */
  private async storeLower(
    childId: string,
    level: PermissionLevel,
  ): Promise<boolean> {
    if (!this.ports.store) return true;
    const sessionId = this.ports.registry.get(childId)?.sdkSessionId;
    if (!sessionId) return false;
    try {
      const outcome = await answerInTime(
        this.ports.store.narrowChildLevel(sessionId, level),
        CHILD_LEVEL_STORE_TIMEOUT_MS,
        'the session store',
      );
      return outcome === 'written' || outcome === 'kept';
    } catch (error: unknown) {
      // degradation-audit: reported - logged; the live child still gets the lower level.
      this.ports.log(
        `the lower level "${level}" of ${childId} was not stored: ${messageOf(error)}`,
      );
      return false;
    }
  }

  private matches(
    childId: string,
    runtime: FollowedChildRuntime,
    level: PermissionLevel,
    live: PermissionLevel | undefined,
  ): boolean {
    if ((live ?? level) !== level) return false;
    if ((runtime.permissionLevel ?? 'ask') !== level) return false;
    const limited = this.ports.policies.get(childId)?.limitedByChild === true;
    return limited === (level !== 'yolo');
  }

  /**
   * The level of the user wins. The tab level is the newest one and is checked
   * after the read, so it also counts when the user sets it during the read.
   */
  private async ruleFor(
    childId: string,
    runtime: FollowedChildRuntime,
    state: FollowState,
  ): Promise<FollowRule> {
    const stored = await this.storedRule(childId, runtime);
    return state.tabLevel
      ? { kind: 'user-level', level: state.tabLevel }
      : stored;
  }

  /**
   * The widest level that a child may have now: the level of the user, else
   * the current level of the parent, else the last known level, else `ask`.
   */
  async allowedLevelOf(childId: string): Promise<PermissionLevel> {
    const child = this.ports.registry.get(childId);
    if (!child) return 'ask';
    const runtime = this.ports.runtimes.get(childId);
    const rule = runtime
      ? await this.ruleFor(childId, runtime, this.stateOf(runtime))
      : await this.storedRule(childId);
    if (rule.kind === 'user-level') return rule.level;
    const known = runtime?.permissionLevel ?? 'ask';
    const parent = this.parentLevelOf(child.parentSessionId) ?? known;
    return rule.kind === 'narrow-only' && isNarrower(known, parent)
      ? known
      : parent;
  }

  /** An unusable record can only get stricter. */
  private async storedRule(
    childId: string,
    runtime?: FollowedChildRuntime,
  ): Promise<FollowRule> {
    if (runtime?.userLevel)
      return { kind: 'user-level', level: runtime.userLevel };
    if (runtime?.narrowOnly) return { kind: 'narrow-only' };
    const sessionId = this.ports.registry.get(childId)?.sdkSessionId;
    if (!this.ports.store || !sessionId) return { kind: 'follow' };
    try {
      const stored = await answerInTime(
        this.ports.store.get(sessionId),
        CHILD_LEVEL_STORE_TIMEOUT_MS,
        'the session store',
      );
      const read = readChildLimit(stored?.childLimit);
      if (read.status === 'damaged') return { kind: 'narrow-only' };
      return read.status === 'valid' && read.limit.userLevel
        ? { kind: 'user-level', level: read.limit.userLevel }
        : { kind: 'follow' };
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable record keeps the child from a wider level.
      this.ports.log(
        `the limit of ${childId} could not be read: ${messageOf(error)}`,
      );
      return { kind: 'narrow-only' };
    }
  }

  private limit(childId: string, runtime: FollowedChildRuntime): void {
    if (this.ports.policies.get(childId)?.limitedByChild) return;
    const policy = { ...runtime.policy, limitedByChild: true };
    runtime.releasePolicy = this.ports.policies.register(childId, policy);
    runtime.policy = policy;
  }
}
