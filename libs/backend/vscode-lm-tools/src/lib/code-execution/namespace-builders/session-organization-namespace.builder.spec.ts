/**
 * Specs for buildSessionOrganizationNamespace (TASK_2026_580, D12).
 *
 * Covers:
 *   - linkTask records on the resolved SDK session with source 'agent' and the
 *     default role 'primary'
 *   - an explicit 'related' role, and the workspace-root hint pass-through
 *   - Zod rejection of a bad taskId, a bad role, and a caller-supplied
 *     sessionId (the caller is never an argument)
 *   - organization-unavailable without a recorder (VS Code)
 *   - unattributed-caller when the caller does not resolve
 *   - link-failed when a faulty recorder throws or the root-hint read throws
 */

import {
  buildSessionOrganizationNamespace,
  type SessionOrganizationNamespaceDependencies,
  type SessionTaskLinkRecorderLike,
} from './session-organization-namespace.builder';

const SDK_ID = '5f0c1d2e-sdk-session';
const ROOT = 'D:\\ws';
const TASK_ID = 'TASK_2026_580_9f77';

function makeRecorder(): SessionTaskLinkRecorderLike & { linkTask: jest.Mock } {
  return { linkTask: jest.fn() };
}

function makeDeps(
  overrides: Partial<SessionOrganizationNamespaceDependencies> = {},
): SessionOrganizationNamespaceDependencies {
  return {
    resolveCallerSessionId: () => SDK_ID,
    getRecorder: () => undefined,
    getWorkspaceRootHint: () => ROOT,
    ...overrides,
  };
}

describe('buildSessionOrganizationNamespace — linkTask', () => {
  it('links the calling SDK session as primary with source agent by default', () => {
    const recorder = makeRecorder();
    const ns = buildSessionOrganizationNamespace(
      makeDeps({ getRecorder: () => recorder }),
    );

    const out = ns.linkTask({ taskId: TASK_ID });

    expect(out).toEqual({
      ok: true,
      sessionId: SDK_ID,
      taskId: TASK_ID,
      role: 'primary',
    });
    expect(recorder.linkTask).toHaveBeenCalledTimes(1);
    expect(recorder.linkTask).toHaveBeenCalledWith({
      sessionId: SDK_ID,
      workspaceRootHint: ROOT,
      taskId: TASK_ID,
      role: 'primary',
      source: 'agent',
    });
  });

  it('passes an explicit related role through', () => {
    const recorder = makeRecorder();
    const out = buildSessionOrganizationNamespace(
      makeDeps({ getRecorder: () => recorder }),
    ).linkTask({ taskId: TASK_ID, role: 'related' });

    expect(out).toEqual(expect.objectContaining({ ok: true, role: 'related' }));
    expect(recorder.linkTask).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'related', source: 'agent' }),
    );
  });

  it('omits workspaceRootHint when no workspace root resolves', () => {
    const recorder = makeRecorder();
    buildSessionOrganizationNamespace(
      makeDeps({
        getRecorder: () => recorder,
        getWorkspaceRootHint: () => undefined,
      }),
    ).linkTask({ taskId: TASK_ID });

    expect(recorder.linkTask.mock.calls[0][0]).not.toHaveProperty(
      'workspaceRootHint',
    );
  });

  it.each([
    ['a missing taskId', {}],
    ['undefined args', undefined],
    ['an empty taskId', { taskId: '' }],
    ['a traversal taskId', { taskId: '../escape' }],
    ['a nested taskId', { taskId: 'a/b' }],
    ['an unknown role', { taskId: TASK_ID, role: 'owner' }],
    ['a caller-supplied sessionId', { taskId: TASK_ID, sessionId: 'other' }],
  ])('rejects %s as invalid-args without recording', (_label, args) => {
    const recorder = makeRecorder();
    const resolve = jest.fn(() => SDK_ID);
    const out = buildSessionOrganizationNamespace(
      makeDeps({
        getRecorder: () => recorder,
        resolveCallerSessionId: resolve,
      }),
    ).linkTask(args);

    expect(out).toEqual(
      expect.objectContaining({ ok: false, error: 'invalid-args' }),
    );
    expect(recorder.linkTask).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('returns organization-unavailable when the host has no recorder', () => {
    const out = buildSessionOrganizationNamespace(makeDeps()).linkTask({
      taskId: TASK_ID,
    });

    expect(out).toEqual(
      expect.objectContaining({ ok: false, error: 'organization-unavailable' }),
    );
  });

  it.each([
    ['undefined', undefined],
    ['an empty string', ''],
  ])(
    'returns unattributed-caller when the caller resolves to %s',
    (_label, resolved) => {
      const recorder = makeRecorder();
      const out = buildSessionOrganizationNamespace(
        makeDeps({
          getRecorder: () => recorder,
          resolveCallerSessionId: () => resolved,
        }),
      ).linkTask({ taskId: TASK_ID });

      expect(out).toEqual(
        expect.objectContaining({ ok: false, error: 'unattributed-caller' }),
      );
      expect(recorder.linkTask).not.toHaveBeenCalled();
    },
  );

  it('returns link-failed when a faulty recorder throws', () => {
    const recorder = makeRecorder();
    recorder.linkTask.mockImplementation(() => {
      throw new Error('recorder boom');
    });
    const out = buildSessionOrganizationNamespace(
      makeDeps({ getRecorder: () => recorder }),
    ).linkTask({ taskId: TASK_ID });

    expect(out).toEqual({
      ok: false,
      error: 'link-failed',
      message: 'recorder boom',
    });
  });

  it('returns link-failed without recording when the root-hint read throws', () => {
    const recorder = makeRecorder();
    const out = buildSessionOrganizationNamespace(
      makeDeps({
        getRecorder: () => recorder,
        getWorkspaceRootHint: () => {
          throw new Error('root boom');
        },
      }),
    ).linkTask({ taskId: TASK_ID });

    expect(out).toEqual({
      ok: false,
      error: 'link-failed',
      message: 'root boom',
    });
    expect(recorder.linkTask).not.toHaveBeenCalled();
  });
});

describe('buildSessionOrganizationNamespace — unlinkTask (TASK_2027_066)', () => {
  const OTHER_ID = '7a1b2c3d-child-session';
  type UnlinkRecorder = SessionTaskLinkRecorderLike & {
    unlinkTaskForAgent: jest.Mock;
  };

  function makeUnlinkRecorder(
    result: unknown = { ok: true, removed: [SDK_ID], absent: [], refused: [] },
  ): UnlinkRecorder {
    return {
      linkTask: jest.fn(),
      unlinkTaskForAgent: jest.fn().mockResolvedValue(result),
    };
  }

  const nsFor = (recorder: SessionTaskLinkRecorderLike | undefined) =>
    buildSessionOrganizationNamespace(
      makeDeps({ getRecorder: () => recorder }),
    );

  it('unlinks the calling session by default, resolved from the request', async () => {
    const recorder = makeUnlinkRecorder();
    const out = await nsFor(recorder).unlinkTask({ taskId: TASK_ID });

    expect(out).toEqual({
      ok: true,
      taskId: TASK_ID,
      removed: [SDK_ID],
      absent: [],
      refused: [],
    });
    expect(recorder.unlinkTaskForAgent).toHaveBeenCalledWith({
      callerSessionId: SDK_ID,
      workspaceRootHint: ROOT,
      taskId: TASK_ID,
    });
  });

  it('passes a named session and the all flag through, never as the caller', async () => {
    const recorder = makeUnlinkRecorder();
    await nsFor(recorder).unlinkTask({ taskId: TASK_ID, sessionId: OTHER_ID });
    await nsFor(recorder).unlinkTask({ taskId: TASK_ID, all: true });

    expect(recorder.unlinkTaskForAgent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ callerSessionId: SDK_ID, sessionId: OTHER_ID }),
    );
    expect(recorder.unlinkTaskForAgent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ callerSessionId: SDK_ID, all: true }),
    );
  });

  it.each([
    ['a missing taskId', {}],
    ['a path-like taskId', { taskId: '../other' }],
    [
      'sessionId together with all',
      { taskId: TASK_ID, sessionId: OTHER_ID, all: true },
    ],
    ['a multi-line sessionId', { taskId: TASK_ID, sessionId: 'a\nb' }],
    ['an unknown key', { taskId: TASK_ID, callerSessionId: OTHER_ID }],
  ])('rejects %s without calling the recorder', async (_name, args) => {
    const recorder = makeUnlinkRecorder();
    const out = await nsFor(recorder).unlinkTask(args);

    expect(out).toMatchObject({ ok: false, error: 'invalid-args' });
    expect(recorder.unlinkTaskForAgent).not.toHaveBeenCalled();
  });

  it('returns organization-unavailable without a recorder, or one without unlink', async () => {
    for (const recorder of [undefined, { linkTask: jest.fn() }]) {
      await expect(
        nsFor(recorder).unlinkTask({ taskId: TASK_ID }),
      ).resolves.toMatchObject({
        ok: false,
        error: 'organization-unavailable',
      });
    }
  });

  it('returns unattributed-caller when the caller does not resolve', async () => {
    const recorder = makeUnlinkRecorder();
    const out = await buildSessionOrganizationNamespace(
      makeDeps({
        getRecorder: () => recorder,
        resolveCallerSessionId: () => undefined,
      }),
    ).unlinkTask({ taskId: TASK_ID });

    expect(out).toMatchObject({ ok: false, error: 'unattributed-caller' });
    expect(recorder.unlinkTaskForAgent).not.toHaveBeenCalled();
  });

  it('maps a recorder refusal to a typed error and keeps its message', async () => {
    const recorder = makeUnlinkRecorder({
      ok: false,
      reason: 'not-permitted',
      message: 'nope',
    });
    await expect(
      nsFor(recorder).unlinkTask({ taskId: TASK_ID, sessionId: OTHER_ID }),
    ).resolves.toEqual({ ok: false, error: 'not-permitted', message: 'nope' });
  });

  it('maps a recorder failure to unlink-failed, also when the recorder throws', async () => {
    const failed = makeUnlinkRecorder({
      ok: false,
      reason: 'failed',
      message: 'store',
    });
    await expect(
      nsFor(failed).unlinkTask({ taskId: TASK_ID }),
    ).resolves.toMatchObject({ ok: false, error: 'unlink-failed' });

    const throwing = makeUnlinkRecorder();
    throwing.unlinkTaskForAgent.mockRejectedValue(new Error('boom'));
    await expect(
      nsFor(throwing).unlinkTask({ taskId: TASK_ID }),
    ).resolves.toEqual({ ok: false, error: 'unlink-failed', message: 'boom' });
  });

  it('translates a named tab id to its SDK id, and passes other ids through', async () => {
    const recorder = makeUnlinkRecorder();
    const ns = buildSessionOrganizationNamespace(
      makeDeps({
        getRecorder: () => recorder,
        resolveNamedSessionId: (id) => (id === 'tab-child' ? OTHER_ID : id),
      }),
    );
    await ns.unlinkTask({ taskId: TASK_ID, sessionId: 'tab-child' });
    await ns.unlinkTask({ taskId: TASK_ID, sessionId: 'sdk-already' });

    expect(recorder.unlinkTaskForAgent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ callerSessionId: SDK_ID, sessionId: OTHER_ID }),
    );
    expect(recorder.unlinkTaskForAgent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ sessionId: 'sdk-already' }),
    );
  });
});
