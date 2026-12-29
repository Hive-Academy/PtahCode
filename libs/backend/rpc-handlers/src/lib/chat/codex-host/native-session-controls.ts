import type {
  LegacySessionControlPorts,
  LegacySettingsPersistence,
  NativeSessionControls,
  SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import { isCodexChatAdapterError } from '@ptah-extension/agent-sdk';
import {
  WorkspaceScopeResolver,
  providerSelectedModelDef,
  providerReasoningEffortDef,
  type ISettingsStore,
} from '@ptah-extension/settings-core';
import type {
  AppliedSettings,
  EffortLevel,
  IAgentAdapter,
  PermissionChangeSource,
  PermissionLevel,
  SessionId,
  SessionRuntimeControlOptions,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { ChatStreamBroadcaster } from '../streaming/chat-stream-broadcaster.service';

export interface SessionControlSettings {
  readonly workspacePath: string;
  /** Provider settings namespace from the session's bound provider, not focused UI. */
  readonly authKey: string;
  readonly model?: string;
  readonly effort?: EffortLevel;
  readonly permissionLevel: PermissionLevel;
}

export interface SessionControlPersistenceDeps {
  store: ISettingsStore;
  appScope?: string;
  /** Initial effective settings captured at native open, or persisted inactive binding. */
  settings(sessionId: SessionId): SessionControlSettings;
}

export interface NativeSessionControlsDeps extends SessionControlPersistenceDeps {
  adapter: Pick<
    IAgentAdapter,
    | 'setSessionModel'
    | 'setSessionEffort'
    | 'setSessionPermissionLevel'
    | 'interruptCurrentTurn'
    | 'executeSlashCommand'
    | 'getSessionToken'
  > & {
    canSendFollowUp(sessionId: SessionId): boolean;
    /**
     * The latest level of a live session. A child also follows its parent past
     * these controls, so the level cached here can be older and wider.
     */
    configuredPermissionLevel?(
      sessionId: SessionId,
    ): PermissionLevel | undefined;
  };
  broadcaster: Pick<ChatStreamBroadcaster, 'streamEventsToWebview'>;
  tabId(sessionId: SessionId): string;
  /**
   * Holds the level that the user set in the tab of a child session. Without
   * it a permission change applies live and is never stored.
   */
  readonly childLevels?: {
    readonly store: Pick<
      SessionMetadataStore,
      'getChildUserLevel' | 'setChildUserLevel'
    >;
    readonly logger: Pick<Logger, 'warn'>;
  };
}

/**
 * The stored user level of a child during one permission change. The adapter
 * stores the level when a live change applies. This puts the earlier level
 * back after a failed save, and stores the level of a stopped session, which
 * no adapter call reaches.
 */
function userLevelChange(
  levels: NativeSessionControlsDeps['childLevels'],
  id: SessionId,
  level: PermissionLevel,
  requested: PermissionChangeSource,
) {
  const active = requested === 'user' ? levels : undefined;
  let restore: (() => Promise<unknown>) | undefined;
  const warn = (message: string, error: unknown) =>
    active?.logger.warn(
      message,
      error instanceof Error ? error : new Error(String(error)),
    );
  return {
    /** Run before the live change. Returns the source to apply it with. */
    async begin(): Promise<PermissionChangeSource> {
      if (!active) return requested === 'user' ? 'live-only' : requested;
      try {
        const earlier = await active.store.getChildUserLevel(id);
        restore = () => active.store.setChildUserLevel(id, earlier);
        return 'user';
      } catch (error) {
        // degradation-audit: reported - the live change still applies; it is not stored.
        warn(
          'Cannot read the stored permission level of the session; the change is not stored',
          error,
        );
        return 'live-only';
      }
    },
    async failed(): Promise<void> {
      await restore?.();
    },
    async stopped(): Promise<void> {
      try {
        await active?.store.setChildUserLevel(id, level);
      } catch (error) {
        // degradation-audit: reported - the settings are saved; only the child level is not.
        warn('Could not store the permission level of a stopped session', error);
      }
    },
  };
}

/** Serialize shared scope writes as well as per-session live transactions. */
function queue() {
  let pending: Promise<unknown> = Promise.resolve();
  return <T>(action: () => Promise<T>): Promise<T> => {
    const operation = pending.then(action, action);
    pending = operation;
    return operation;
  };
}

const persistenceQueues = new WeakMap<ISettingsStore, ReturnType<typeof queue>>();

function persistence(
  deps: SessionControlPersistenceDeps,
): LegacySettingsPersistence {
  let serialize = persistenceQueues.get(deps.store);
  if (!serialize) {
    serialize = queue();
    persistenceQueues.set(deps.store, serialize);
  }
  const enqueue = serialize;
  const save = (
    id: SessionId,
    changes: ReadonlyArray<readonly [string, unknown]>,
    options?: SessionRuntimeControlOptions,
  ) =>
    enqueue(async () => {
      const settings = deps.settings(id);
      const target = options?.applyTo ?? 'app';
      if (target === 'workspace' && !settings.workspacePath)
        throw new Error('Session workspace unavailable');
      const source = {
        getActivePath: () => settings.workspacePath,
        // This immutable source is scoped to one save; the resolver never subscribes.
        onDidChange: () => ({
          dispose() {
            return;
          },
        }),
      };
      const resolver = new WorkspaceScopeResolver(
        deps.store,
        source,
        deps.appScope,
      );
      const previous = new Map<string, unknown>();
      const previousOrder: string[] = [];
      for (const [key] of changes) {
        for (const physical of resolver.scopedKeys(key, true)) {
          if (previous.has(physical)) continue;
          previous.set(physical, deps.store.readGlobal(physical));
          previousOrder.push(physical);
        }
      }
      try {
        for (const [key, value] of changes) {
          await resolver.write(key, value, target, true);
          await resolver.clearMoreSpecific(key, target, true);
        }
      } catch (saveError) {
        // Restore physical values, including undefined (absence). Never materialize
        // inherited defaults at the failed target scope. Unwind in the
        // REVERSE of the forward write order: each forward write's safety
        // depended on the ones before it already having landed, so undoing
        // the last write first, then the one before it, never re-exposes an
        // unsafe pairing the forward order was built to avoid (e.g. a
        // caller-ordered [permissionLevel, enabled] pair restores
        // [enabled, permissionLevel]). Stop at the first failed restore:
        // continuing past it could write a later key while an earlier one
        // is still unrestored.
        const failures: unknown[] = [saveError];
        for (const key of [...previousOrder].reverse()) {
          const value = previous.get(key);
          if (Object.is(deps.store.readGlobal(key), value)) continue;
          try {
            await deps.store.writeGlobal(key, value);
          } catch (error) {
            failures.push(error);
            break;
          }
        }
        if (failures.length > 1)
          throw new AggregateError(failures, 'Settings rollback failed', {
            cause: saveError,
          });
        throw saveError;
      }
    });
  return {
    saveModel(id, model, options) {
      const def = providerSelectedModelDef(deps.settings(id).authKey);
      return save(id, [[def.key, def.schema.parse(model)]], options);
    },
    saveEffort(id, effort, options) {
      const def = providerReasoningEffortDef(deps.settings(id).authKey);
      return save(id, [[def.key, def.schema.parse(effort ?? '')]], options);
    },
    savePermission(id, level, options) {
      const autopilot = options?.autopilot ?? {
        enabled: level !== 'ask',
        permissionLevel: level,
      };
      // Order matters: a reader must never see `enabled: true` paired with a
      // stale level (e.g. a dormant 'yolo'), so the level lands before the
      // flag on enable and the flag lands before the level on disable.
      const changes: ReadonlyArray<readonly [string, unknown]> = autopilot.enabled
        ? [
            ['autopilot.permissionLevel', autopilot.permissionLevel],
            ['autopilot.enabled', autopilot.enabled],
          ]
        : [
            ['autopilot.enabled', autopilot.enabled],
            ['autopilot.permissionLevel', autopilot.permissionLevel],
          ];
      return save(id, changes, options);
    },
  };
}

export function createNativeSessionControls(
  deps: NativeSessionControlsDeps,
): NativeSessionControls {
  const saves = persistence(deps);
  const serialize = queue();
  const states = new Map<
    SessionId,
    { token: string; revision: number; settings: SessionControlSettings }
  >();
  const change = <T>(
    id: SessionId,
    value: T,
    previous: (settings: SessionControlSettings) => T | undefined,
    update: (
      settings: SessionControlSettings,
      value: T,
    ) => SessionControlSettings,
    apply: (value: T) => Promise<void>,
    save: () => Promise<void>,
    /** Extra steps of a setting that is also stored on the session record. */
    stored?: {
      rollback(value: T): Promise<void>;
      failed(): Promise<void>;
      stopped(): Promise<void>;
    },
  ): Promise<AppliedSettings> =>
    serialize(async () => {
      const token = deps.adapter.getSessionToken(id);
      if (!token) {
        states.delete(id);
        await save();
        await stored?.stopped();
        return { timing: 'nextTurn', revision: 0 };
      }
      let state = states.get(id);
      if (!state || state.token !== token) {
        state = { token, revision: 0, settings: { ...deps.settings(id) } };
        states.set(id, state);
      }
      const old = previous(state.settings);
      try {
        await apply(value);
      } catch (error) {
        if (
          !isCodexChatAdapterError(error) ||
          error.code !== 'unavailable' ||
          error.operation !== 'permission'
        )
          throw error;
        states.delete(id);
        await save();
        await stored?.stopped();
        return { timing: 'nextTurn', revision: 0 };
      }
      try {
        await save();
      } catch (saveError) {
        const failures: unknown[] = [];
        let restoreFailure: { error: unknown } | undefined;
        // First, so a listener of the live rollback reads the restored level.
        try {
          await stored?.failed();
        } catch (error) {
          // degradation-audit: reported - joined to the failures below.
          restoreFailure = { error };
        }
        try {
          if (deps.adapter.getSessionToken(id) !== token)
            throw new Error('Session changed during settings save', {
              cause: saveError,
            });
          if (old === undefined)
            throw new Error('Previous Codex setting is unavailable for rollback');
          await (stored?.rollback ?? apply)(old);
        } catch (rollbackError) {
          failures.push(rollbackError);
        }
        if (restoreFailure) failures.push(restoreFailure.error);
        if (failures.length)
          throw new AggregateError(
            [saveError, ...failures],
            'Native live settings rollback failed',
            { cause: failures[0] },
          );
        throw saveError;
      }
      state.settings = update(state.settings, value);
      return { timing: 'nextTurn', revision: ++state.revision };
    });
  return {
    setModel: (id, model, options) =>
      change(
        id,
        model,
        (s) => s.model,
        (s, value) => ({ ...s, model: value }),
        (value) => deps.adapter.setSessionModel(id, value),
        () => saves.saveModel(id, model, options),
      ),
    setEffort: (id, effort, options) =>
      change(
        id,
        effort,
        (s) => s.effort,
        (s, value) => ({ ...s, effort: value }),
        (value) => deps.adapter.setSessionEffort(id, value),
        () => saves.saveEffort(id, effort, options),
      ),
    setPermission: (id, level, options) => {
      const userLevel = userLevelChange(
        deps.childLevels,
        id,
        level,
        options?.source ?? 'user',
      );
      const apply = (value: PermissionLevel, source: PermissionChangeSource) =>
        deps.adapter.setSessionPermissionLevel(
          id,
          value,
          ...(source === 'user' ? [] : [source]),
        );
      return change(
        id,
        level,
        (s) =>
          deps.adapter.configuredPermissionLevel?.(id) ?? s.permissionLevel,
        (s, value) => ({ ...s, permissionLevel: value }),
        async (value) => apply(value, await userLevel.begin()),
        () => saves.savePermission(id, level, options),
        {
          rollback: (value) => apply(value, 'rollback'),
          failed: userLevel.failed,
          stopped: userLevel.stopped,
        },
      );
    },
    canSendFollowUp: (id) => deps.adapter.canSendFollowUp(id),
    interrupt: (id) => deps.adapter.interruptCurrentTurn(id),
    async compact(id) {
      const tabId = deps.tabId(id);
      const stream = await deps.adapter.executeSlashCommand(id, '/compact', {
        tabId,
      });
      await deps.broadcaster.streamEventsToWebview(id, stream, tabId);
    },
    releaseSession(id) {
      states.delete(id);
    },
  };
}

export interface LegacySessionControlPortsDeps
  extends
    SessionControlPersistenceDeps,
    Pick<
      LegacySessionControlPorts,
      'sessions' | 'modelResolver' | 'lifecycle'
    > {
  adapter: Pick<IAgentAdapter, 'executeSlashCommand'>;
  broadcaster: Pick<ChatStreamBroadcaster, 'streamEventsToWebview'>;
  tabId(sessionId: SessionId): string;
}

export function createLegacySessionControlPorts(
  deps: LegacySessionControlPortsDeps,
): LegacySessionControlPorts {
  return {
    sessions: deps.sessions,
    modelResolver: deps.modelResolver,
    lifecycle: deps.lifecycle,
    persistence: persistence(deps),
    slash: {
      async executeSlashCommand(id, command) {
        const tabId = deps.tabId(id);
        const stream = await deps.adapter.executeSlashCommand(id, command, {
          tabId,
        });
        await deps.broadcaster.streamEventsToWebview(
          id,
          stream,
          tabId,
        );
      },
    },
  };
}
