import {
  SdkAdapterEvents,
  SdkAgentAdapter,
  SessionIdResolvedCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import type { PermissionLevel } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { makeHarness } from './session-spawner.service.spec';

/**
 * The real spawner, the real policy registry and the real adapter share one
 * registry object. The first metadata write of each started child and each
 * successor must carry the limit, and a yolo child must keep a plain record.
 */
type SessionIdCallback = (
  tabId: string | undefined,
  realSessionId: string,
) => Promise<void>;

function buildAdapter(
  h: ReturnType<typeof makeHarness>,
  levelOf: (tabId: string) => PermissionLevel | undefined,
) {
  const logger = createMockLogger();
  const metadataStore = { create: jest.fn().mockResolvedValue(undefined) };
  const sessionLifecycle = {
    getLiveSessionIds: jest.fn(() => []),
    onSessionEvicted: jest.fn(() => () => undefined),
    onRecordRemoved: jest.fn(() => () => undefined),
    bindRealSessionId: jest.fn(() => 'bound'),
    find: jest.fn((tabId: string) => ({
      tabId,
      realSessionId: null,
      permissionLevel: levelOf(tabId),
    })),
  };
  const workspaceProvider = { onDidChangeWorkspaceFolders: jest.fn() };
  const events = {
    onConfigChanged: jest.fn(),
    onAuthFileChanged: jest.fn(),
  };
  const statsOwner = {
    setLiveSessionIdsProvider: jest.fn(),
    rebind: jest.fn(),
  };
  const adapter = new SdkAgentAdapter(
    logger as never,
    {} as never,
    {} as never,
    metadataStore as never,
    {} as never,
    sessionLifecycle as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    events as never as SdkAdapterEvents,
    {} as never,
    workspaceProvider as never,
    new SessionIdResolvedCallbackRegistry(logger as never),
    statsOwner as never,
    {} as never,
    { setBoundaryPublisher: jest.fn() } as never,
    {} as never,
    null,
    null,
    null,
    null,
    h.policies,
  );
  // The callback is private; the real run reaches it through startChatSession.
  const callbackFor = (tabId: string): SessionIdCallback =>
    (
      adapter as unknown as {
        createSessionIdCallback(
          workspaceId: string,
          workingDirectory: string,
          sessionName: string,
          sessionToken: string,
          statsGeneration: number,
          tabId?: string,
        ): SessionIdCallback;
      }
    ).createSessionIdCallback('/repo', '/repo', 'child', 'token', 1, tabId);
  return { metadataStore, callbackFor };
}

describe('SessionSpawnerService + SdkAgentAdapter — limit in the first write', () => {
  const LEVELS: ReadonlyArray<PermissionLevel | undefined> = [
    'plan',
    'ask',
    'auto-edit',
    undefined,
    'yolo',
  ];

  it.each(LEVELS)(
    'first create of a child and its successor, caller level %s',
    async (level) => {
      const h = makeHarness({
        metadataStore: {
          get: jest.fn().mockResolvedValue(null),
          setChildLimit: jest.fn().mockResolvedValue('written'),
        },
      });
      h.parentLevel.value = level as PermissionLevel;
      const child = await h.startChild();
      const next = await h.spawner.succeed({
        callerSessionId: child.childSessionId,
        handoffPath: `${child.worktreePath}/HANDOFF.md`,
        prompt: 'step 2',
      });
      if (!next.ok) throw new Error('expected a successor');

      for (const tabId of [
        child.childSessionId,
        next.successor.childSessionId,
      ]) {
        const { metadataStore, callbackFor } = buildAdapter(h, () => level);
        await callbackFor(tabId)(tabId, 'resolved-session-id');
        expect(metadataStore.create).toHaveBeenCalledTimes(1);
        const args = metadataStore.create.mock.calls[0];
        // A child is not a page session: the last argument stays empty.
        expect(args[9]).toBeUndefined();
        if (level === 'yolo') {
          expect(args[8]).toBeUndefined();
        } else {
          expect(args[8]).toMatchObject({
            version: 1,
            level: level ?? 'ask',
            writableRoot: h.policies.get(tabId)?.writableRoot,
          });
        }
      }
      h.spawner.dispose();
    },
  );
});
