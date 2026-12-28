import type { EffortLevel, PermissionChangeSource, PermissionLevel, SessionId } from '@ptah-extension/shared';
import {
  LegacySessionControls,
  type LegacyControlledSession,
} from './legacy-session-controls';

const id = 'session' as SessionId;

function setup(
  effort: EffortLevel = 'high',
  isLimitedSession?: (sessionId: string, tabId: string | undefined) => boolean,
  recordUserLevel?: (sessionId: SessionId, level: PermissionLevel) => Promise<void>,
  notifyLevelChange?: (sessionId: SessionId, level: PermissionLevel, source: PermissionChangeSource) => void,
) {
  const query = {
    setPermissionMode: jest.fn().mockResolvedValue(undefined),
    setModel: jest.fn().mockResolvedValue(undefined),
    applyFlagSettings: jest.fn().mockResolvedValue(undefined),
  };
  const session: LegacyControlledSession = {
    query,
    currentModel: 'old-model',
    permissionLevel: 'ask',
    config: { model: 'old-model', effort },
  };
  const sessions = {
    find: jest.fn((): LegacyControlledSession | undefined => session),
  };
  const persistence = {
    savePermission: jest.fn().mockResolvedValue(undefined),
    saveModel: jest.fn().mockResolvedValue(undefined),
    saveEffort: jest.fn().mockResolvedValue(undefined),
  };
  const resolver = {
    resolve: jest.fn((model: string) =>
      model === 'sonnet' ? 'claude-sonnet' : model,
    ),
  };
  const lifecycle = { interruptCurrentTurn: jest.fn().mockResolvedValue(true) };
  const slash = { executeSlashCommand: jest.fn().mockResolvedValue(undefined) };
  const controls = new LegacySessionControls(
    sessions,
    persistence,
    resolver,
    lifecycle,
    slash,
    isLimitedSession,
    recordUserLevel,
    notifyLevelChange,
  );
  return {
    controls,
    query,
    session,
    sessions,
    persistence,
    resolver,
    lifecycle,
    slash,
  };
}

describe('LegacySessionControls', () => {
  it.each([
    ['ask', 'default'],
    ['plan', 'plan'],
    ['auto-edit', 'acceptEdits'],
    ['yolo', 'default'],
  ] as const)('applies live %s as %s before saving', async (level, mode) => {
    const { controls, query, session, persistence } = setup();
    persistence.savePermission.mockImplementation(async () => {
      expect(query.setPermissionMode).toHaveBeenCalledWith(mode);
      expect(session.permissionLevel).toBe(level);
    });
    await expect(controls.setPermission(id, level)).resolves.toEqual({
      timing: 'effectiveNow',
      revision: 1,
    });
    expect(persistence.savePermission).toHaveBeenCalledWith(id, level);
  });

  it('resolves models, clears the model override, and increments revisions', async () => {
    const { controls, query, resolver, persistence } = setup();
    await controls.setModel(id, 'sonnet');
    expect(query.setModel).toHaveBeenCalledWith('claude-sonnet');
    expect(persistence.saveModel).toHaveBeenCalledWith(id, 'sonnet');
    await expect(controls.setModel(id, '')).resolves.toEqual({
      timing: 'effectiveNow',
      revision: 2,
    });
    expect(query.setModel).toHaveBeenLastCalledWith(undefined);
    expect(resolver.resolve).toHaveBeenCalledTimes(1);
  });

  it('clears effort with null in the SDK and undefined in persistence', async () => {
    const { controls, query, persistence } = setup();
    await controls.setEffort(id, undefined);
    expect(query.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: null });
    expect(persistence.saveEffort).toHaveBeenCalledWith(id, undefined);
  });

  it('applies max as xhigh before persisting max with next-turn timing', async () => {
    const { controls, query, persistence } = setup();
    persistence.saveEffort.mockImplementation(async () => {
      expect(query.applyFlagSettings).toHaveBeenCalledWith({
        effortLevel: 'xhigh',
      });
    });
    await expect(controls.setEffort(id, 'max')).resolves.toEqual({
      timing: 'nextTurn',
      revision: 1,
    });
    expect(persistence.saveEffort).toHaveBeenCalledWith(id, 'max');
  });

  it('restores the previous effort when saving max fails', async () => {
    const { controls, query, persistence } = setup();
    persistence.saveEffort.mockRejectedValueOnce(new Error('save failed'));
    await expect(controls.setEffort(id, 'max')).rejects.toThrow('save failed');
    expect(query.applyFlagSettings.mock.calls).toEqual([
      [{ effortLevel: 'xhigh' }],
      [{ effortLevel: 'high' }],
    ]);
    await expect(controls.setEffort(id, 'low')).resolves.toEqual({
      timing: 'effectiveNow',
      revision: 1,
    });
  });

  it.each(['initial', 'committed'] as const)(
    'restores %s max as xhigh after a failed lower-effort save',
    async (source) => {
      const { controls, query, persistence } = setup(
        source === 'initial' ? 'max' : 'high',
      );
      if (source === 'committed') await controls.setEffort(id, 'max');
      query.applyFlagSettings.mockClear();
      persistence.saveEffort.mockRejectedValueOnce(new Error('save failed'));
      await expect(controls.setEffort(id, 'low')).rejects.toThrow('save failed');
      expect(query.applyFlagSettings.mock.calls).toEqual([
        [{ effortLevel: 'low' }],
        [{ effortLevel: 'xhigh' }],
      ]);
      await expect(controls.setEffort(id, 'low')).resolves.toEqual({
        timing: 'effectiveNow',
        revision: source === 'initial' ? 1 : 2,
      });
      expect(query.applyFlagSettings).toHaveBeenLastCalledWith({
        effortLevel: 'low',
      });
      expect(persistence.saveEffort).toHaveBeenLastCalledWith(id, 'low');
    },
  );

  it('restores YOLO callback mode and frontend level after a failed permission save', async () => {
    const { controls, query, session, persistence } = setup();
    await controls.setPermission(id, 'yolo');
    query.setPermissionMode.mockClear();
    persistence.savePermission.mockRejectedValueOnce(new Error('save failed'));
    await expect(controls.setPermission(id, 'plan')).rejects.toThrow(
      'save failed',
    );
    expect(query.setPermissionMode.mock.calls).toEqual([['plan'], ['default']]);
    expect(session.permissionLevel).toBe('yolo');
  });

  it('rolls permission back after a save failure and does not advance revision', async () => {
    const { controls, query, session, persistence } = setup();
    session.permissionLevel = 'plan';
    persistence.savePermission.mockRejectedValueOnce(new Error('save failed'));
    await expect(controls.setPermission(id, 'yolo')).rejects.toThrow(
      'save failed',
    );
    expect(query.setPermissionMode.mock.calls).toEqual([
      ['default'],
      ['plan'],
    ]);
    expect(session.permissionLevel).toBe('plan');
    await expect(controls.setPermission(id, 'plan')).resolves.toEqual({
      timing: 'effectiveNow',
      revision: 1,
    });
  });

  it('rolls the model back after a save failure', async () => {
    const { controls, query, session, persistence } = setup();
    persistence.saveModel.mockRejectedValue(new Error('save failed'));
    await expect(controls.setModel(id, 'new-model')).rejects.toThrow(
      'save failed',
    );
    expect(query.setModel.mock.calls).toEqual([['new-model'], ['old-model']]);
    expect(session.currentModel).toBe('old-model');
  });

  it('rolls effort back to the last committed live value, including a cleared override', async () => {
    const { controls, query, persistence } = setup();
    await controls.setEffort(id, undefined);
    persistence.saveEffort.mockRejectedValue(new Error('save failed'));
    await expect(controls.setEffort(id, 'low')).rejects.toThrow('save failed');
    expect(query.applyFlagSettings.mock.calls).toEqual([
      [{ effortLevel: null }],
      [{ effortLevel: 'low' }],
      [{ effortLevel: null }],
    ]);
  });

  it.each(['permission', 'model', 'effort'] as const)(
    'does not save after a live %s failure',
    async (setting) => {
      const { controls, query, persistence } = setup();
      query.setPermissionMode.mockRejectedValue(new Error('live failed'));
      query.setModel.mockRejectedValue(new Error('live failed'));
      query.applyFlagSettings.mockRejectedValue(new Error('live failed'));
      const action =
        setting === 'permission'
          ? controls.setPermission(id, 'plan')
          : setting === 'model'
            ? controls.setModel(id, 'new')
            : controls.setEffort(id, 'low');
      await expect(action).rejects.toThrow('live failed');
      for (const save of Object.values(persistence))
        expect(save).not.toHaveBeenCalled();
    },
  );

  it('surfaces both save and rollback failures', async () => {
    const { controls, query, persistence } = setup();
    const save = new Error('save');
    const rollback = new Error('rollback');
    persistence.saveModel.mockRejectedValue(save);
    query.setModel
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(rollback);
    await expect(controls.setModel(id, 'new')).rejects.toMatchObject({
      code: 'rollback-failed',
      failures: [save, rollback],
    });
  });

  it('serializes changes so a failed save cannot roll back a newer success', async () => {
    const { controls, query, persistence } = setup();
    persistence.saveModel.mockRejectedValueOnce(new Error('save'));
    const first = controls.setModel(id, 'first');
    const second = controls.setModel(id, 'second');
    await expect(first).rejects.toThrow('save');
    await expect(second).resolves.toEqual({
      timing: 'effectiveNow',
      revision: 1,
    });
    expect(query.setModel.mock.calls).toEqual([
      ['first'],
      ['old-model'],
      ['second'],
    ]);
  });

  it('rejects absent sessions and uses the existing lifecycle and slash ports', async () => {
    const { controls, sessions, lifecycle, slash } = setup();
    sessions.find.mockReturnValue(undefined);
    await expect(controls.setModel(id, 'model')).rejects.toMatchObject({
      code: 'session-unavailable',
    });
    await expect(controls.interrupt(id)).resolves.toBe(true);
    await controls.compact(id);
    expect(lifecycle.interruptCurrentTurn).toHaveBeenCalledWith(id);
    expect(slash.executeSlashCommand).toHaveBeenCalledWith(id, '/compact');
  });
  it.each([true, false])('owns scoped persistence exactly once with live=%s', async (live) => {
    const h = setup();
    if (!live) h.sessions.find.mockReturnValue(undefined);
    const options = { applyTo: 'workspace' } as const;
    await h.controls.setModel(id, 'new', options);
    await h.controls.setEffort(id, 'low', options);
    await h.controls.setPermission(id, 'plan', options);
    expect(h.persistence.saveModel).toHaveBeenCalledTimes(1);
    expect(h.persistence.saveModel).toHaveBeenCalledWith(id, 'new', options);
    expect(h.persistence.saveEffort).toHaveBeenCalledTimes(1);
    expect(h.persistence.saveEffort).toHaveBeenCalledWith(id, 'low', options);
    expect(h.persistence.savePermission).toHaveBeenCalledTimes(1);
    expect(h.persistence.savePermission).toHaveBeenCalledWith(id, 'plan', options);
    if (!live) {
      expect(h.query.setModel).not.toHaveBeenCalled();
      expect(h.query.applyFlagSettings).not.toHaveBeenCalled();
      expect(h.query.setPermissionMode).not.toHaveBeenCalled();
    }
  });

});

describe('LegacySessionControls and a limited child', () => {
  it('keeps a limited child out of acceptEdits and records auto-edit', async () => {
    const { controls, query, session } = setup('high', () => true);
    await controls.setPermission(id, 'auto-edit');
    expect(query.setPermissionMode).toHaveBeenCalledWith('default');
    expect(session.permissionLevel).toBe('auto-edit');
  });

  it('asks the predicate with the session id and tab id', async () => {
    const isLimited = jest.fn(() => true);
    const { controls, session } = setup('high', isLimited);
    (session as { tabId?: string }).tabId = 'tab-1';
    await controls.setPermission(id, 'auto-edit');
    expect(isLimited).toHaveBeenCalledWith(id, 'tab-1');
  });

  it('gives an ordinary session acceptEdits at auto-edit', async () => {
    const { controls, query } = setup('high', () => false);
    await controls.setPermission(id, 'auto-edit');
    expect(query.setPermissionMode).toHaveBeenCalledWith('acceptEdits');
  });

  it('keeps plan of a limited child as plan', async () => {
    const { controls, query } = setup('high', () => true);
    await controls.setPermission(id, 'plan');
    expect(query.setPermissionMode).toHaveBeenCalledWith('plan');
  });
});

describe('LegacySessionControls and the level the user sets', () => {
  const options = {
    applyTo: 'global',
    autopilot: { enabled: true, permissionLevel: 'yolo' },
  } as const;

  it('stores a user toggle after the settings save succeeds', async () => {
    const order: string[] = [];
    const record = jest.fn(async () => {
      order.push('record');
    });
    const h = setup('high', undefined, record);
    h.persistence.savePermission.mockImplementation(async () => {
      order.push('save');
    });
    await h.controls.setPermission(id, 'yolo', options);
    expect(record.mock.calls).toEqual([[id, 'yolo']]);
    expect(order).toEqual(['save', 'record']);
  });

  it('stores a user toggle of a session with no live query', async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const h = setup('high', undefined, record);
    h.sessions.find.mockReturnValue(undefined);
    await expect(h.controls.setPermission(id, 'plan', options)).resolves.toEqual({
      timing: 'nextTurn',
      revision: 0,
    });
    expect(record.mock.calls).toEqual([[id, 'plan']]);
  });

  it.each(['live', 'stopped'])(
    'stores nothing when the save of a %s session fails',
    async (state) => {
      const record = jest.fn().mockResolvedValue(undefined);
      const h = setup('high', undefined, record);
      if (state === 'stopped') h.sessions.find.mockReturnValue(undefined);
      h.persistence.savePermission.mockRejectedValue(new Error('disk'));
      await expect(h.controls.setPermission(id, 'yolo', options)).rejects.toThrow('disk');
      expect(record).not.toHaveBeenCalled();
      expect(h.session.permissionLevel).toBe('ask');
    },
  );

  it.each(['live', 'stopped'])(
    'stores nothing for a live-only change of a %s session',
    async (state) => {
      const record = jest.fn().mockResolvedValue(undefined);
      const h = setup('high', undefined, record);
      if (state === 'stopped') h.sessions.find.mockReturnValue(undefined);
      await h.controls.setPermission(id, 'yolo', { ...options, source: 'live-only' });
      expect(h.persistence.savePermission).toHaveBeenCalledTimes(1);
      expect(record).not.toHaveBeenCalled();
    },
  );
});

describe('LegacySessionControls and the level change notice', () => {
  const options = { applyTo: 'global' } as const;

  it('reports a change after the live level is set, as a user change by default', async () => {
    const seen: unknown[] = [];
    const h = setup('high', undefined, undefined, (...args) => {
      seen.push([...args, h.session.permissionLevel, h.query.setPermissionMode.mock.calls.length]);
    });
    await h.controls.setPermission(id, 'yolo');
    expect(seen).toEqual([[id, 'yolo', 'user', 'yolo', 1]]);
  });

  it.each(['user', 'rollback', 'live-only', 'parent-follow'] as const)(
    'reports the source %s',
    async (source) => {
      const notify = jest.fn();
      const h = setup('high', undefined, undefined, notify);
      await h.controls.setPermission(id, 'plan', { ...options, source });
      expect(notify.mock.calls).toEqual([[id, 'plan', source]]);
    },
  );

  it('reports the return to the earlier level when the settings save fails', async () => {
    const notify = jest.fn();
    const h = setup('high', undefined, undefined, notify);
    h.persistence.savePermission.mockRejectedValue(new Error('disk'));
    await expect(h.controls.setPermission(id, 'yolo', options)).rejects.toThrow('disk');
    expect(notify.mock.calls).toEqual([
      [id, 'yolo', 'user'],
      [id, 'ask', 'rollback'],
    ]);
  });

  it('reports only the level that is live when the rollback also fails', async () => {
    const notify = jest.fn();
    const h = setup('high', undefined, undefined, notify);
    h.persistence.savePermission.mockRejectedValue(new Error('disk'));
    h.query.setPermissionMode.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('gone'));
    await expect(h.controls.setPermission(id, 'plan', options)).rejects.toMatchObject({ code: 'rollback-failed' });
    expect(notify.mock.calls).toEqual([[id, 'plan', 'user']]);
    expect(h.session.permissionLevel).toBe('plan');
  });

  it('reports nothing when the live change fails', async () => {
    const notify = jest.fn();
    const h = setup('high', undefined, undefined, notify);
    h.query.setPermissionMode.mockRejectedValue(new Error('gone'));
    await expect(h.controls.setPermission(id, 'yolo', options)).rejects.toThrow('gone');
    expect(notify).not.toHaveBeenCalled();
  });

  it('reports nothing for a session with no live level', async () => {
    const notify = jest.fn();
    const h = setup('high', undefined, undefined, notify);
    h.sessions.find.mockReturnValue(undefined);
    await h.controls.setPermission(id, 'yolo', options);
    expect(notify).not.toHaveBeenCalled();
  });
});
