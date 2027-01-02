/**
 * A kept handoff moves the stored parent of each adopted child, so the sidebar
 * groups the child under the session that continues the work.
 */
import 'reflect-metadata';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container as rootContainer } from 'tsyringe';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import {
  SESSION_HANDOFF_RECONCILE_MS,
  SESSION_HANDOFF_START_TIMEOUT_MS,
  SessionHandoffService,
} from './session-handoff.service';
import { SessionChildRegistry } from './session-child.registry';

const PARENT_TAB = '11111111-2222-4333-8444-555555555555';
const PARENT_SDK = '22222222-3333-4444-8555-666666666666';
const NEXT_SDK = '33333333-4444-4555-8666-777777777777';
const CHILD_TAB = '44444444-5555-4666-8777-888888888888';
const CHILD_SDK = '55555555-6666-4777-8888-999999999999';

type Started = { started: boolean; uiAnnounced: boolean };

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ptah-handoff-parent-'));
  writeFileSync(join(root, 'HANDOFF.md'), '# Handoff\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => jest.useRealTimers());

function setup(start: () => Promise<Started>) {
  const children = new SessionChildRegistry();
  const addChild = (
    childSessionId: string,
    ids: { sdkSessionId?: string } = {},
  ): void => {
    const slot = children.reserveSlot(10);
    if (!slot) throw new Error('no child slot');
    children.add(
      {
        childSessionId,
        ...ids,
        parentSessionId: PARENT_TAB,
        parentSdkSessionId: PARENT_SDK,
        label: 'child',
        branch: 'fix/child',
        baseRef: 'main',
        workspaceRoot: root,
        worktreePath: root,
        deliverables: [],
        subagentPtahTools: 'available',
        startedAt: '2026-01-01T00:00:00.000Z',
        turnsSettled: 1,
        reportsDelivered: 0,
        reportsRefused: 0,
        task: 'work',
      } as Parameters<SessionChildRegistry['add']>[0],
      slot,
    );
  };
  const live = new Map<string, object>([
    [
      PARENT_TAB,
      {
        tabId: PARENT_TAB,
        realSessionId: PARENT_SDK,
        token: 'query',
        query: {},
        activityHold: { readLiveWork: () => [] },
        config: { projectPath: root, workspaceId: root },
        permissionLevel: 'yolo',
      },
    ],
  ]);
  let nextTab = '';
  let resolved: (payload: object) => void = () => undefined;
  const scope = rootContainer.createChildContainer();
  scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_CHAT_SESSION_HOST, {
    useValue: {
      startHandoffSession: async (input: { tabId: string }) => {
        nextTab = input.tabId;
        return start();
      },
    },
  });
  const recorder = { recordLineage: jest.fn() };
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
  const service = new SessionHandoffService(
    children,
    { find: (id: string) => live.get(id) } as never,
    { getWorkspaceFolders: () => [root] } as never,
    { appendLine: () => undefined } as never,
    {
      listTrackedAgents: () => [],
      adoptLanes: () => [],
      settleLaneAdoption: () => undefined,
    } as never,
    { isSessionActive: () => true } as never,
    scope,
    { getPort: () => 1 } as never,
    null,
    logger as never,
    {
      register: (listener: typeof resolved) => {
        resolved = listener;
        return () => undefined;
      },
    } as never,
    null,
    null,
    null,
    null,
    undefined,
    recorder as never,
  );
  return {
    addChild,
    children,
    logger,
    recorder,
    handoff: () =>
      service.handoff({
        callerSessionId: PARENT_TAB,
        handoffPath: join(root, 'HANDOFF.md'),
        prompt: 'continue',
      }),
    bindNext: () =>
      resolved({ tabId: nextTab, realSessionId: NEXT_SDK, timestamp: 1 }),
  };
}

const started = async (): Promise<Started> => ({
  started: true,
  uiAnnounced: true,
});

const moved = () => ({
  sessionId: CHILD_SDK,
  workspaceRootHint: root,
  parentSessionId: NEXT_SDK,
  startedBy: 'agent',
});

describe('stored parent of adopted children', () => {
  it('moves it once the successor SDK id is known, and only once', async () => {
    const h = setup(started);
    h.addChild(CHILD_TAB, { sdkSessionId: CHILD_SDK });

    await expect(h.handoff()).resolves.toMatchObject({ ok: true });
    // Only a tab id is known here, and the store takes SDK ids only.
    expect(h.recorder.recordLineage).not.toHaveBeenCalled();

    h.bindNext();
    h.bindNext();
    expect(h.recorder.recordLineage.mock.calls).toEqual([[moved()]]);
  });

  it('moves it when the SDK id resolved before the start settled', async () => {
    const ref: { bind: () => void } = { bind: () => undefined };
    const h = setup(async () => {
      ref.bind();
      expect(h.recorder.recordLineage).not.toHaveBeenCalled();
      return started();
    });
    ref.bind = h.bindNext;
    h.addChild(CHILD_TAB, { sdkSessionId: CHILD_SDK });

    await expect(h.handoff()).resolves.toMatchObject({ ok: true });
    expect(h.recorder.recordLineage.mock.calls).toEqual([[moved()]]);
  });

  it('writes nothing when the start fails, even with a resolved SDK id', async () => {
    const ref: { bind: () => void } = { bind: () => undefined };
    const h = setup(async () => {
      ref.bind();
      throw new Error('start failed');
    });
    ref.bind = h.bindNext;
    h.addChild(CHILD_TAB, { sdkSessionId: CHILD_SDK });

    await expect(h.handoff()).resolves.toMatchObject({ ok: false });
    h.bindNext();

    expect(h.recorder.recordLineage).not.toHaveBeenCalled();
    expect(h.children.get(CHILD_TAB)).toMatchObject({
      parentSessionId: PARENT_TAB,
      parentSdkSessionId: PARENT_SDK,
    });
  });

  it('writes nothing for an adoption that reconciliation reverted', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });
    let begun: () => void = () => undefined;
    const starting = new Promise<void>((resolve) => (begun = resolve));
    const h = setup(() => {
      begun();
      return new Promise<Started>(() => undefined);
    });
    h.addChild(CHILD_TAB, { sdkSessionId: CHILD_SDK });

    const pending = h.handoff();
    await starting;
    await jest.advanceTimersByTimeAsync(SESSION_HANDOFF_START_TIMEOUT_MS);
    await expect(pending).resolves.toMatchObject({ ok: false });
    await jest.advanceTimersByTimeAsync(SESSION_HANDOFF_RECONCILE_MS);

    expect(h.children.get(CHILD_TAB)?.parentSessionId).toBe(PARENT_TAB);
    expect(h.recorder.recordLineage).not.toHaveBeenCalled();
  });

  it('skips a child whose own SDK id is unknown or only inferred', async () => {
    const h = setup(started);
    h.addChild(CHILD_TAB);
    h.children.bindSdkSessionId(CHILD_TAB, CHILD_SDK, { inferred: true });
    h.addChild('66666666-7777-4888-8999-aaaaaaaaaaaa');

    await h.handoff();
    h.bindNext();

    expect(h.recorder.recordLineage).not.toHaveBeenCalled();
  });

  it('keeps the handoff when the recorder throws', async () => {
    const h = setup(started);
    h.addChild(CHILD_TAB, { sdkSessionId: CHILD_SDK });
    h.recorder.recordLineage.mockImplementation(() => {
      throw new Error('store closed');
    });

    await expect(h.handoff()).resolves.toMatchObject({
      ok: true,
      adoptedChildSessions: [CHILD_TAB],
    });
    expect(h.bindNext).not.toThrow();
    expect(h.children.get(CHILD_TAB)?.parentSdkSessionId).toBe(NEXT_SDK);
    expect(h.logger.error).toHaveBeenCalledWith(
      '[SessionHandoff] handoff child lineage not recorded',
      expect.any(Error),
    );
  });
});
