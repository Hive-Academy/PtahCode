/**
 * Moves live child sessions when the permission level of their parent changes.
 *
 * A child matches its parent unless the user set a level in the tab of the
 * child. A lower level is applied fail closed: the stored level first, so a
 * later resume is not wider, then the policy, then the live level. A child that
 * cannot be lowered ends. A wider level is applied first and the policy goes
 * away afterwards, so a failure keeps the old limit. It is never stored.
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
  tabLevelBefore?: PermissionLevel;
}

type FollowRule = 'follow' | 'narrow-only' | 'user-level';

const isNarrower = (a: PermissionLevel, b: PermissionLevel): boolean =>
  a !== b && narrowerChildLevel(a, b) === a;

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
    if (source !== 'user' && source !== 'rollback') return;
    const child = this.ports.registry.get(changedId);
    const runtime = child && this.ports.runtimes.get(child.childSessionId);
    if (!child || !runtime) return;
    const state = this.stateOf(runtime);
    if (source === 'user') {
      state.tabLevelBefore = state.tabLevel;
      state.tabLevel = level;
      return;
    }
    state.tabLevel = state.tabLevelBefore;
    state.tabLevelBefore = undefined;
    // The parent can have moved while the change of the user was in force.
    if (!state.tabLevel) this.reconcile(child.childSessionId, 'resumed');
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
    state.queue = state.queue
      .then(() =>
        this.apply(childId, runtime, state, level, onlyWhenDifferent, current),
      )
      .catch((error: unknown) => {
        // degradation-audit: reported - logged; apply() handles each failed step itself.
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
    const rule = await this.ruleFor(child, runtime, state);
    if (rule === 'user-level' || state.tabLevel || !current()) return;
    // A child that is not live takes the level at its next resume.
    const activeId = this.ports.activeIdOf(child);
    if (!activeId || !this.ports.adapter) return;

    const live = this.ports.liveLevelOf(childId);
    const known = runtime.permissionLevel ?? 'ask';
    const lowering =
      isNarrower(level, known) || (!!live && isNarrower(level, live));
    if (
      !lowering &&
      (rule === 'narrow-only' || this.ports.isLimitUnsaved(child))
    )
      return;

    const hasRecord = !lowering || (await this.storeLower(childId, level));
    // The user or a newer step can decide while the record is written.
    if (state.tabLevel || !current()) return;
    const policyBefore = this.ports.policies.get(childId);
    try {
      if (level !== 'yolo') this.limit(childId, runtime);
      if (!onlyWhenDifferent || live !== level)
        await answerInTime(
          this.ports.adapter.setSessionPermissionLevel(
            activeId,
            level,
            'parent-follow',
          ),
          CHILD_LEVEL_SET_TIMEOUT_MS,
          'the runtime',
        );
    } catch (error: unknown) {
      // degradation-audit: reported - logged, and a child that stays too wide ends with a notice.
      const reason = messageOf(error);
      this.ports.log(
        `${childId} could not change to "${level}" with its parent: ${reason}`,
      );
      // A newer step or the user decides the level now.
      if (!lowering || state.tabLevel || !current()) return;
      await this.ports.endChild(
        child,
        `its permission level could not be lowered to "${level}" with its parent: ${reason}`,
      );
      return;
    }
    runtime.permissionLevel = level;
    this.ports.log(`${childId} follows its parent at "${level}"`);
    // The first record can be written, at the old level, while the child moves.
    if (!hasRecord) await this.storeLower(childId, level);
    if (
      level === 'yolo' &&
      !state.tabLevel &&
      !this.ports.isLimitUnsaved(child)
    ) {
      runtime.releasePolicy?.();
      runtime.releasePolicy = undefined;
      // The runtime registers the policy of a resume itself. One that a newer
      // start registered since the raise began stays.
      if (policyBefore?.limitedByChild)
        this.ports.policies.releaseIfCurrent(childId, policyBefore);
    }
  }

  /**
   * Stores the lower level, best effort: the live child is lowered anyway.
   * `false` when the child has no record yet, so a second try is useful.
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
      return true;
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

  /** The level of the user wins. An unusable record can only get stricter. */
  private async ruleFor(
    child: SessionChildRecord,
    runtime: FollowedChildRuntime,
    state: FollowState,
  ): Promise<FollowRule> {
    if (runtime.userLevel || state.tabLevel) return 'user-level';
    if (runtime.narrowOnly) return 'narrow-only';
    if (!this.ports.store || !child.sdkSessionId) return 'follow';
    try {
      const read = readChildLimit(
        (await this.ports.store.get(child.sdkSessionId))?.childLimit,
      );
      if (read.status === 'damaged') return 'narrow-only';
      return read.status === 'valid' && read.limit.userLevel
        ? 'user-level'
        : 'follow';
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable record keeps the child from a wider level.
      this.ports.log(
        `the limit of ${child.childSessionId} could not be read: ${messageOf(error)}`,
      );
      return 'narrow-only';
    }
  }

  private limit(childId: string, runtime: FollowedChildRuntime): void {
    if (this.ports.policies.get(childId)?.limitedByChild) return;
    const policy = { ...runtime.policy, limitedByChild: true };
    runtime.releasePolicy = this.ports.policies.register(childId, policy);
    runtime.policy = policy;
  }
}
