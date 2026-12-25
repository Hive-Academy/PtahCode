import 'reflect-metadata';
import { CodexChatAdapterError } from '@ptah-extension/agent-sdk';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { SessionId, type FlatStreamEventUnion } from '@ptah-extension/shared';
import type { ISettingsStore } from '@ptah-extension/settings-core';
import {
  createNativeSessionControls,
  createLegacySessionControlPorts,
  type NativeSessionControlsDeps,
} from './native-session-controls';

describe('native session controls', () => {
  const id = SessionId.from('11111111-1111-4111-8111-111111111111');
  function harness() {
    const data = new Map<string, unknown>();
    const writeGlobal = jest.fn(async (key: string, value: unknown) => {
      if (value === undefined) data.delete(key);
      else data.set(key, value);
    });
    const store: ISettingsStore = {
      readGlobal: <T>(key: string) => data.get(key) as T | undefined,
      writeGlobal,
      readSecret: jest.fn(),
      writeSecret: jest.fn(),
      deleteSecret: jest.fn(),
      watchGlobal: jest.fn(),
      watchSecret: jest.fn(),
      flushSync: jest.fn(),
    };
    const adapter = {
      getSessionToken: jest.fn().mockReturnValue('generation-one'),
      setSessionModel: jest.fn().mockResolvedValue(undefined),
      setSessionEffort: jest.fn().mockResolvedValue(undefined),
      setSessionPermissionLevel: jest.fn().mockResolvedValue(undefined),
      canSendFollowUp: jest.fn().mockReturnValue(false),
      interruptCurrentTurn: jest.fn().mockResolvedValue(true),
      executeSlashCommand: jest.fn(),
    };
    const childLevels = {
      store: {
        getChildUserLevel: jest.fn().mockResolvedValue(undefined),
        setChildUserLevel: jest.fn().mockResolvedValue('written'),
      },
      logger: { warn: jest.fn() },
    };
    const deps: NativeSessionControlsDeps = {
      store,
      adapter,
      childLevels,
      appScope: 'app.electron',
      settings: () => ({
        workspacePath: resolve('/projects/session'),
        authKey: 'thirdParty.openai-codex',
        model: 'gpt-5',
        effort: 'low',
        permissionLevel: 'ask',
      }),
      broadcaster: { streamEventsToWebview: jest.fn() },
      tabId: () => 'tab',
    };
    return {
      deps,
      controls: createNativeSessionControls(deps),
      data,
      writeGlobal,
      adapter,
      childLevels,
    };
  }
  it('writes effort exactly once and applies the native setter once', async () => {
    const h = harness();
    await expect(
      h.controls.setEffort(id, 'high', { applyTo: 'app' }),
    ).resolves.toEqual({ timing: 'nextTurn', revision: 1 });
    expect(h.writeGlobal).toHaveBeenCalledTimes(1);
    expect(h.writeGlobal).toHaveBeenCalledWith(
      'app.electron.provider.thirdParty.openai-codex.reasoningEffort',
      'high',
    );
    expect(h.adapter.setSessionEffort.mock.calls).toEqual([[id, 'high']]);
  });
  it('rolls failed effort saves back to the latest successful live value', async () => {
    const h = harness();
    await h.controls.setEffort(id, 'medium');
    h.writeGlobal.mockRejectedValueOnce(new Error('disk'));
    await expect(h.controls.setEffort(id, 'high')).rejects.toThrow('disk');
    expect(h.adapter.setSessionEffort.mock.calls).toEqual([
      [id, 'medium'],
      [id, 'high'],
      [id, 'medium'],
    ]);
  });
  it('applies a different permission level on an open thread and saves the autopilot chip', async () => {
    const h = harness();
    await expect(h.controls.setPermission(id, 'plan')).resolves.toEqual({
      timing: 'nextTurn',
      revision: 1,
    });
    expect(h.adapter.setSessionPermissionLevel.mock.calls).toEqual([
      [id, 'plan'],
    ]);
    // savePermission writes the level before the flag on enable, so a reader
    // never sees `enabled: true` paired with a stale level.
    expect(h.writeGlobal.mock.calls).toEqual([
      ['app.electron.autopilot.permissionLevel', 'plan'],
      ['app.electron.autopilot.enabled', true],
    ]);
    expect(h.data.get('app.electron.autopilot.permissionLevel')).toBe('plan');
    expect(h.data.get('app.electron.autopilot.enabled')).toBe(true);
  });
  it('never lets a reader observe enabled paired with a stale level when the second write fails', async () => {
    const h = harness();
    const observedAtSecondWrite: Array<{ enabled: unknown; level: unknown }> = [];
    h.writeGlobal.mockImplementation(async (key: string, value: unknown) => {
      if (key === 'app.electron.autopilot.enabled') {
        observedAtSecondWrite.push({
          enabled: h.data.get('app.electron.autopilot.enabled'),
          level: h.data.get('app.electron.autopilot.permissionLevel'),
        });
        throw new Error('disk');
      }
      if (value === undefined) h.data.delete(key);
      else h.data.set(key, value);
    });
    await expect(h.controls.setPermission(id, 'plan')).rejects.toThrow('disk');
    // The level write landed before the flag write was attempted, so at the
    // moment a reader could see the new level, the flag was still absent
    // (not stale-true), never the unsafe `enabled: true` + old-level pair.
    expect(observedAtSecondWrite).toEqual([{ enabled: undefined, level: 'plan' }]);
    // The failed save rolls the already-written level back, so no partial
    // state survives the rejection either.
    expect(h.data.has('app.electron.autopilot.enabled')).toBe(false);
    expect(h.data.has('app.electron.autopilot.permissionLevel')).toBe(false);
  });
  it('unwinds a rollback where both keys already changed in the safe reverse order', async () => {
    // Forces resolver.clearMoreSpecific to actually call writeGlobal for the
    // SECOND key (autopilot.enabled) only, so by the time the save fails
    // both the level and the flag have already changed — the scenario
    // where restore ORDER, not just forward-write order, matters. A
    // forward-order restore (the pre-fix behavior) would undo the level
    // first, leaving `enabled: true` paired with the stale level for a step.
    const h = harness();
    const norm = resolve('/projects/session');
    const hash = createHash('sha256').update(norm).digest('hex').slice(0, 16);
    const moreSpecificEnabledKey = 'workspace.' + hash + '.autopilot.enabled';
    h.data.set(moreSpecificEnabledKey, true);
    h.writeGlobal.mockImplementation(async (key: string, value: unknown) => {
      if (key === moreSpecificEnabledKey) throw new Error('clear failed');
      if (value === undefined) h.data.delete(key);
      else h.data.set(key, value);
    });
    await expect(h.controls.setPermission(id, 'plan')).rejects.toThrow(
      'clear failed',
    );
    expect(h.writeGlobal.mock.calls).toEqual([
      ['app.electron.autopilot.permissionLevel', 'plan'],
      ['app.electron.autopilot.enabled', true],
      [moreSpecificEnabledKey, undefined],
      ['app.electron.autopilot.enabled', undefined],
      ['app.electron.autopilot.permissionLevel', undefined],
    ]);
    expect(h.data.has('app.electron.autopilot.enabled')).toBe(false);
    expect(h.data.has('app.electron.autopilot.permissionLevel')).toBe(false);
  });
  it('unwinds a disable-direction rollback in the safe reverse order too', async () => {
    // A caller can disable while explicitly remembering a non-'ask' level
    // for next time (autopilot.enabled: false, permissionLevel: 'yolo'), so
    // the disable branch's forward order is [enabled, level]. Force the
    // LAST clear step (for the level) to fail once both have already
    // landed, and confirm the flag is restored before the dangerous level.
    const h = harness();
    await h.controls.setPermission(id, 'auto-edit');
    h.writeGlobal.mockClear();
    const norm = resolve('/projects/session');
    const hash = createHash('sha256').update(norm).digest('hex').slice(0, 16);
    const moreSpecificLevelKey = 'workspace.' + hash + '.autopilot.permissionLevel';
    h.data.set(moreSpecificLevelKey, true);
    h.writeGlobal.mockImplementation(async (key: string, value: unknown) => {
      if (key === moreSpecificLevelKey) throw new Error('clear failed');
      if (value === undefined) h.data.delete(key);
      else h.data.set(key, value);
    });
    await expect(
      h.controls.setPermission(id, 'ask', {
        autopilot: { enabled: false, permissionLevel: 'yolo' },
      }),
    ).rejects.toThrow('clear failed');
    expect(h.writeGlobal.mock.calls).toEqual([
      ['app.electron.autopilot.enabled', false],
      ['app.electron.autopilot.permissionLevel', 'yolo'],
      [moreSpecificLevelKey, undefined],
      ['app.electron.autopilot.permissionLevel', 'auto-edit'],
      ['app.electron.autopilot.enabled', true],
    ]);
    expect(h.data.get('app.electron.autopilot.permissionLevel')).toBe('auto-edit');
    expect(h.data.get('app.electron.autopilot.enabled')).toBe(true);
  });
  it('rolls a failed permission save back to the previous open-thread level', async () => {
    const h = harness();
    await h.controls.setPermission(id, 'plan');
    h.writeGlobal.mockRejectedValueOnce(new Error('disk'));
    await expect(h.controls.setPermission(id, 'auto-edit')).rejects.toThrow(
      'disk',
    );
    expect(h.adapter.setSessionPermissionLevel.mock.calls).toEqual([
      [id, 'plan'],
      [id, 'auto-edit'],
      [id, 'plan', 'rollback'],
    ]);
    expect(h.data.get('app.electron.autopilot.permissionLevel')).toBe('plan');
    expect(h.data.get('app.electron.autopilot.enabled')).toBe(true);
  });
  it('restores absent permission keys instead of writing inherited values explicitly', async () => {
    const h = harness();
    h.data.set('autopilot.enabled', false);
    h.data.set('autopilot.permissionLevel', 'plan');
    const original = new Map(h.data);
    h.writeGlobal.mockImplementationOnce(async (key, value) => {
      h.data.set(key, value);
    });
    h.writeGlobal.mockRejectedValueOnce(new Error('second key failed'));
    await expect(
      h.controls.setPermission(id, 'yolo', { applyTo: 'app' }),
    ).rejects.toThrow('second key failed');
    expect(h.data).toEqual(original);
    expect(h.adapter.setSessionPermissionLevel.mock.calls).toEqual([
      [id, 'yolo'],
      [id, 'ask', 'rollback'],
    ]);
  });
  it('rolls back to the level that a parent change set, not to the cached one', async () => {
    const h = harness();
    let live: 'ask' | 'auto-edit' | 'yolo' | 'plan' = 'yolo';
    h.adapter.setSessionPermissionLevel.mockImplementation(
      async (_id: string, level: typeof live) => {
        live = level;
      },
    );
    const controls = createNativeSessionControls({
      ...h.deps,
      adapter: { ...h.adapter, configuredPermissionLevel: () => live },
    });
    await controls.setPermission(id, 'yolo');
    // The parent went to plan and the child followed, past these controls.
    live = 'plan';
    h.writeGlobal.mockRejectedValueOnce(new Error('disk'));
    await expect(controls.setPermission(id, 'auto-edit')).rejects.toThrow('disk');
    expect(h.adapter.setSessionPermissionLevel).toHaveBeenLastCalledWith(id, 'plan', 'rollback');
    expect(live).toBe('plan');
  });
  describe('the stored level of the user', () => {
    it('restores the stored level before the live rollback is announced', async () => {
      const h = harness();
      h.writeGlobal.mockRejectedValueOnce(new Error('disk'));
      await expect(h.controls.setPermission(id, 'yolo')).rejects.toThrow('disk');
      expect(
        h.childLevels.store.setChildUserLevel.mock.invocationCallOrder[0],
      ).toBeLessThan(h.adapter.setSessionPermissionLevel.mock.invocationCallOrder[1]);
    });
    it.each(['plan', undefined] as const)(
      'restores the earlier stored level %s after a failed save',
      async (earlier) => {
        const h = harness();
        h.childLevels.store.getChildUserLevel.mockResolvedValue(earlier);
        h.writeGlobal.mockRejectedValueOnce(new Error('disk'));
        await expect(h.controls.setPermission(id, 'yolo')).rejects.toThrow('disk');
        expect(
          h.childLevels.store.getChildUserLevel.mock.invocationCallOrder[0],
        ).toBeLessThan(h.adapter.setSessionPermissionLevel.mock.invocationCallOrder[0]);
        expect(h.childLevels.store.setChildUserLevel.mock.calls).toEqual([[id, earlier]]);
      },
    );
    it('restores the stored level when the session changed during the save', async () => {
      const h = harness();
      h.childLevels.store.getChildUserLevel.mockResolvedValue('plan');
      h.writeGlobal.mockImplementationOnce(async () => {
        h.adapter.getSessionToken.mockReturnValue('generation-two');
        throw new Error('disk');
      });
      await expect(h.controls.setPermission(id, 'yolo')).rejects.toThrow(
        'Native live settings rollback failed',
      );
      expect(h.childLevels.store.setChildUserLevel.mock.calls).toEqual([[id, 'plan']]);
    });
    it('reports a failed restore and still rolls the live level back', async () => {
      const h = harness();
      const storeError = new Error('store offline');
      h.childLevels.store.setChildUserLevel.mockRejectedValue(storeError);
      h.writeGlobal.mockRejectedValueOnce(new Error('disk'));
      await expect(h.controls.setPermission(id, 'yolo')).rejects.toMatchObject({
        errors: [expect.objectContaining({ message: 'disk' }), storeError],
      });
      expect(h.adapter.setSessionPermissionLevel).toHaveBeenLastCalledWith(id, 'ask', 'rollback');
    });
    it('stores nothing itself after a successful live change', async () => {
      const h = harness();
      await h.controls.setPermission(id, 'yolo');
      expect(h.childLevels.store.setChildUserLevel).not.toHaveBeenCalled();
    });
    it('applies without storing when the earlier level cannot be read', async () => {
      const h = harness();
      h.childLevels.store.getChildUserLevel.mockRejectedValue(new Error('store offline'));
      h.writeGlobal.mockRejectedValueOnce(new Error('disk'));
      await expect(h.controls.setPermission(id, 'plan')).rejects.toThrow('disk');
      expect(h.adapter.setSessionPermissionLevel.mock.calls).toEqual([
        [id, 'plan', 'live-only'],
        [id, 'ask', 'rollback'],
      ]);
      expect(h.childLevels.store.setChildUserLevel).not.toHaveBeenCalled();
      expect(h.childLevels.logger.warn).toHaveBeenCalledTimes(1);
    });
    it('applies without storing when no metadata store is bound', async () => {
      const h = harness();
      const controls = createNativeSessionControls({ ...h.deps, childLevels: undefined });
      await controls.setPermission(id, 'plan');
      expect(h.adapter.setSessionPermissionLevel.mock.calls).toEqual([[id, 'plan', 'live-only']]);
    });
    it.each(['live', 'stopped'])(
      'stores nothing for a live-only change of a %s session',
      async (state) => {
        const h = harness();
        if (state === 'stopped') h.adapter.getSessionToken.mockReturnValue(null);
        await h.controls.setPermission(id, 'yolo', { source: 'live-only' });
        expect(h.adapter.setSessionPermissionLevel.mock.calls).toEqual(
          state === 'live' ? [[id, 'yolo', 'live-only']] : [],
        );
        expect(h.childLevels.store.setChildUserLevel).not.toHaveBeenCalled();
      },
    );
    it.each(['no token', 'unavailable context'])(
      'stores the user level of a stopped session (%s) after the save',
      async (state) => {
        const h = harness();
        if (state === 'no token') h.adapter.getSessionToken.mockReturnValue(null);
        else
          h.adapter.setSessionPermissionLevel.mockRejectedValueOnce(
            new CodexChatAdapterError('unavailable', 'permission'),
          );
        await h.controls.setPermission(id, 'plan');
        expect(h.childLevels.store.setChildUserLevel.mock.calls).toEqual([[id, 'plan']]);
      },
    );
    it('stores nothing for a stopped session when the save fails', async () => {
      const h = harness();
      h.adapter.getSessionToken.mockReturnValue(null);
      h.writeGlobal.mockRejectedValueOnce(new Error('disk'));
      await expect(h.controls.setPermission(id, 'yolo')).rejects.toThrow('disk');
      expect(h.childLevels.store.setChildUserLevel).not.toHaveBeenCalled();
    });
    it('logs a failed store write of a stopped session and keeps the change', async () => {
      const h = harness();
      h.adapter.getSessionToken.mockReturnValue(null);
      h.childLevels.store.setChildUserLevel.mockRejectedValue(new Error('store offline'));
      await expect(h.controls.setPermission(id, 'plan')).resolves.toEqual({
        timing: 'nextTurn',
        revision: 0,
      });
      expect(h.childLevels.logger.warn).toHaveBeenCalledTimes(1);
    });
  });
  it('delegates follow-up gating and interrupt to the native adapter', async () => {
    const h = harness();
    expect(h.controls.canSendFollowUp(id)).toBe(false);
    expect(h.adapter.canSendFollowUp).toHaveBeenCalledWith(id);
    expect(await h.controls.interrupt(id)).toBe(true);
  });
  it('saves inactive sessions without attempting a live change', async () => {
    const h = harness();
    h.adapter.getSessionToken.mockReturnValue(null);
    await expect(h.controls.setModel(id, 'gpt-5.1')).resolves.toEqual({
      timing: 'nextTurn',
      revision: 0,
    });
    expect(h.writeGlobal).toHaveBeenCalledTimes(1);
    expect(h.adapter.setSessionModel).not.toHaveBeenCalled();
  });
  it('saves the next-open permission when a stale token points at an unavailable context', async () => {
    const h = harness();
    h.adapter.setSessionPermissionLevel.mockRejectedValueOnce(
      new CodexChatAdapterError('unavailable', 'permission'),
    );
    await expect(h.controls.setPermission(id, 'auto-edit')).resolves.toEqual({
      timing: 'nextTurn', revision: 0,
    });
    expect(h.data.get('app.electron.autopilot.permissionLevel')).toBe('auto-edit');
    expect(h.adapter.setSessionPermissionLevel).toHaveBeenCalledTimes(1);
  });
  it('surfaces a genuine permission update error without saving the level', async () => {
    const h = harness();
    const failure = new CodexChatAdapterError('runtime-failed', 'permission');
    h.adapter.setSessionPermissionLevel.mockRejectedValueOnce(failure);
    await expect(h.controls.setPermission(id, 'auto-edit')).rejects.toBe(failure);
    expect(h.data.has('app.electron.autopilot.permissionLevel')).toBe(false);
  });
  it.each(['native', 'legacy'] as const)(
    'passes the tab config and publishes the compact stream on the %s route',
    async (route) => {
      const h = harness();
      const event: FlatStreamEventUnion = {
        id: 'event',
        messageId: 'message',
        sessionId: id,
        timestamp: 1,
        eventType: 'message_complete',
      };
      const stream = (async function* () {
        yield event;
      })();
      h.adapter.executeSlashCommand.mockResolvedValue(stream);
      if (route === 'native') {
        await h.controls.compact(id);
      } else {
        const ports = createLegacySessionControlPorts({
          ...h.deps,
          sessions: { find: () => undefined },
          modelResolver: { resolve: (model) => model },
          lifecycle: { interruptCurrentTurn: h.adapter.interruptCurrentTurn },
        });
        await ports.slash.executeSlashCommand(id, '/compact');
      }
      expect(h.adapter.executeSlashCommand).toHaveBeenCalledWith(
        id,
        '/compact',
        { tabId: 'tab' },
      );
      expect(h.deps.broadcaster.streamEventsToWebview).toHaveBeenCalledWith(
        id,
        stream,
        'tab',
      );
    },
  );
  it('constructs legacy persistence with one effort write', async () => {
    const h = harness();
    const ports = createLegacySessionControlPorts({
      ...h.deps,
      sessions: { find: () => undefined },
      modelResolver: { resolve: (model) => model },
      lifecycle: { interruptCurrentTurn: h.adapter.interruptCurrentTurn },
    });
    await ports.persistence.saveEffort(id, 'max', { applyTo: 'global' });
    expect(h.writeGlobal.mock.calls).toEqual([
      ['provider.thirdParty.openai-codex.reasoningEffort', 'max'],
    ]);
  });
});
