import 'reflect-metadata';
import { container } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IStateStorage,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { SDK_TOKENS } from '../di/tokens';
import type { SessionIdResolvedPayload } from '../helpers/session-id-resolved-callback-registry';
import {
  DELEGATE_FIRST_STORAGE_KEY,
  DelegateFirstService,
} from './delegate-first.service';
import {
  DELEGATE_FIRST_CHILD_SETTING,
  type LaneAvailabilitySnapshot,
  type LaneAvailabilitySource,
  type LaneChangesEvent,
  type LaneEndedEvent,
} from './delegate-first.types';

function createMockLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function createMemoryStorage(
  initial: Record<string, unknown> = {},
): IStateStorage & {
  readonly store: Map<string, unknown>;
  readonly getMock: jest.Mock;
  readonly updateMock: jest.Mock;
} {
  const store = new Map<string, unknown>(Object.entries(initial));
  const getMock = jest.fn(<T>(key: string, defaultValue?: T) =>
    store.has(key) ? (store.get(key) as T) : defaultValue,
  );
  const updateMock = jest.fn(async (key: string, value: unknown) => {
    store.set(key, value);
  });
  return {
    store,
    getMock,
    updateMock,
    get: getMock,
    update: updateMock,
    keys: () => Array.from(store.keys()),
  };
}

function createWorkspace(initialChildSetting = true): IWorkspaceProvider & {
  childSetting: unknown;
} {
  const state = {
    childSetting: initialChildSetting as unknown,
    getWorkspaceFolders: jest.fn(() => []),
    getWorkspaceRoot: jest.fn(() => undefined),
    getConfiguration: jest.fn(
      <T>(section: string, key: string, defaultValue?: T): T | undefined => {
        if (section === 'ptah' && key === DELEGATE_FIRST_CHILD_SETTING) {
          return state.childSetting as T;
        }
        return defaultValue;
      },
    ),
    setConfiguration: jest.fn(async () => undefined),
    onDidChangeConfiguration: jest.fn(() => ({ dispose: jest.fn() })),
  };
  return state as unknown as IWorkspaceProvider & { childSetting: unknown };
}

function createHarness(options?: {
  storage?: IStateStorage;
  workspace?: IWorkspaceProvider;
  childSetting?: boolean;
}) {
  const callbacks = new Set<(event: SessionIdResolvedPayload) => void>();
  const resolved = {
    register: jest.fn((cb: (event: SessionIdResolvedPayload) => void) => {
      callbacks.add(cb);
      return () => {
        callbacks.delete(cb);
      };
    }),
  };
  const logger = createMockLogger();
  const storage = options?.storage ?? createMemoryStorage();
  const workspaceState = createWorkspace(options?.childSetting ?? true);
  const workspace = options?.workspace ?? workspaceState;

  const service = new DelegateFirstService(
    resolved,
    logger,
    storage,
    workspace,
  );

  const emitResolved = (
    payload: Omit<SessionIdResolvedPayload, 'timestamp'>,
  ) => {
    const event: SessionIdResolvedPayload = {
      ...payload,
      timestamp: Date.now(),
    };
    for (const cb of callbacks) {
      cb(event);
    }
  };

  return {
    service,
    resolved,
    logger,
    storage,
    workspace: workspaceState,
    emitResolved,
  };
}

function makeLaneEnded(
  overrides: Partial<LaneEndedEvent> = {},
): LaneEndedEvent {
  return {
    runKey: 'lane-1:1000',
    parentId: 'tab-1',
    verdict: 'delivered',
    textLane: false,
    startedAt: 500,
    failureClass: null,
    toolCalls: 3,
    ...overrides,
  };
}

function makeLaneChanges(
  overrides: Partial<LaneChangesEvent> = {},
): LaneChangesEvent {
  return {
    runKey: 'lane-1:1000',
    parentId: 'tab-1',
    verdict: 'unverified',
    textLane: false,
    startedAt: 500,
    filesChanged: 1,
    ...overrides,
  };
}

describe('DelegateFirstService', () => {
  it.each([
    {
      scenario: 'the session id moves',
      previousSession: { previousSessionId: 'old' },
      expectedOpenReason: { kind: 'lane-no-result' },
    },
    {
      scenario: 'a new conversation starts in the same tab',
      previousSession: {},
      expectedOpenReason: null,
    },
  ])(
    'handles a failed lane from the old id when $scenario',
    ({ previousSession, expectedOpenReason }) => {
      const { service, emitResolved } = createHarness();
      service.begin('tab', 'child');
      emitResolved({ tabId: 'tab', realSessionId: 'old', isNewSession: true });
      emitResolved({
        tabId: 'tab',
        realSessionId: 'new',
        ...previousSession,
        isNewSession: true,
      });

      service.noteLaneEnded(
        makeLaneEnded({
          parentId: 'old',
          verdict: 'failed',
          failureClass: 'infrastructure',
          toolCalls: 0,
        }),
      );
      expect(service.openReason({ sessionId: 'new' })).toEqual(
        expectedOpenReason,
      );
    },
  );

  it('resets the captured record after the old id is claimed by another tab', () => {
    const { service, emitResolved } = createHarness();
    service.begin('tab', 'child');
    emitResolved({ tabId: 'tab', realSessionId: 'old', isNewSession: true });
    const edit = (sessionId: string, file: string) =>
      service.request({ sessionId }, file, { files: [file], lines: 1 }).allow;
    expect(edit('old', 'first.ts')).toBe(true);
    const reset = service.captureUserMessage({
      tabId: 'tab',
      sessionId: 'old',
    });

    emitResolved({
      tabId: 'tab',
      realSessionId: 'new',
      previousSessionId: 'old',
      isNewSession: true,
    });
    service.begin('another-tab', 'child');
    emitResolved({
      tabId: 'another-tab',
      realSessionId: 'old',
      isNewSession: true,
    });
    expect(edit('old', 'other.ts')).toBe(true);

    reset();

    expect(edit('new', 'renewed.ts')).toBe(true);
    expect(edit('old', 'blocked.ts')).toBe(false);
  });

  describe('DI resolution', () => {
    it('registers token under SDK_DELEGATE_FIRST_SERVICE and resolves via tsyringe', () => {
      const child = container.createChildContainer();
      const resolved = { register: jest.fn(() => () => undefined) };
      const logger = createMockLogger();
      const storage = createMemoryStorage();
      const workspace = createWorkspace(true);

      child.registerInstance(
        SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY,
        resolved,
      );
      child.registerInstance(TOKENS.LOGGER, logger);
      child.registerInstance(PLATFORM_TOKENS.STATE_STORAGE, storage);
      child.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, workspace);
      child.registerSingleton(
        SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE,
        DelegateFirstService,
      );

      const instance = child.resolve<DelegateFirstService>(
        SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE,
      );
      expect(instance).toBeInstanceOf(DelegateFirstService);
      instance.begin('tab-1', 'child');
      expect(instance.isActive({ tabId: 'tab-1' })).toBe(true);
      instance.dispose();
    });
  });

  describe('identity resolution and session entry paths', () => {
    it('lets tabId and SDK sessionId reach the same record after the resolve event', () => {
      const { service, emitResolved } = createHarness();
      service.begin('tab-1', 'child');
      expect(service.isActive({ tabId: 'tab-1' })).toBe(true);
      expect(service.isActive({ sessionId: 'sdk-1' })).toBe(false);

      emitResolved({
        tabId: 'tab-1',
        realSessionId: 'sdk-1',
        isNewSession: true,
      });

      expect(service.isActive({ tabId: 'tab-1' })).toBe(true);
      expect(service.isActive({ sessionId: 'sdk-1' })).toBe(true);

      // Mutation via tabId is visible via sessionId
      const first = service.request({ tabId: 'tab-1' }, 'u1', {
        files: ['a.ts'],
        lines: 20,
      });
      expect(first).toEqual({ allow: true, via: 'small-edit' });
      service.apply(
        { sessionId: 'sdk-1' },
        {
          type: 'edit-done',
          toolUseId: 'u1',
          at: 100,
        },
      );

      const tooBig = service.request({ sessionId: 'sdk-1' }, 'u2', {
        files: ['a.ts'],
        lines: 21,
      });
      expect(tooBig).toEqual({ allow: false, refusal: 'lines' });
    });

    it('keeps the tab record and moves the alias when isNewSession is true or previousSessionId matches', () => {
      const { service, emitResolved } = createHarness();
      service.begin('tab-1', 'child');
      emitResolved({
        tabId: 'tab-1',
        realSessionId: 'sdk-1',
        isNewSession: true,
      });

      // Consume part of small-edit
      service.request({ sessionId: 'sdk-1' }, 'u1', {
        files: ['a.ts'],
        lines: 30,
      });
      service.apply(
        { sessionId: 'sdk-1' },
        {
          type: 'edit-done',
          toolUseId: 'u1',
          at: 100,
        },
      );

      // Rotate via previousSessionId
      emitResolved({
        tabId: 'tab-1',
        realSessionId: 'sdk-2',
        previousSessionId: 'sdk-1',
      });

      expect(service.isActive({ sessionId: 'sdk-1' })).toBe(true);
      expect(service.isActive({ sessionId: 'sdk-2' })).toBe(true);
      expect(
        service.request({ sessionId: 'sdk-2' }, 'u2', {
          files: ['a.ts'],
          lines: 11,
        }),
      ).toEqual({ allow: false, refusal: 'lines' });

      // Rotate via isNewSession: true
      emitResolved({
        tabId: 'tab-1',
        realSessionId: 'sdk-3',
        isNewSession: true,
      });
      expect(service.isActive({ sessionId: 'sdk-2' })).toBe(true);
      expect(service.isActive({ sessionId: 'sdk-3' })).toBe(true);
    });

    it('keeps the saved record and override of a previous session id when rebound or forked, so resuming it stays gated (finding 9)', () => {
      const storage = createMemoryStorage({
        [DELEGATE_FIRST_STORAGE_KEY]: {
          version: 1,
          sessions: {
            'saved-override': {
              kind: 'chat',
              override: 'delegate-first',
              at: Date.now(),
            },
          },
        },
      });
      const h1 = createHarness({ storage, childSetting: false });

      // Resume saved-override on tab-1, then fork/rebind to forked-id with previousSessionId
      h1.emitResolved({ tabId: 'tab-1', realSessionId: 'saved-override' });
      expect(h1.service.isActive({ tabId: 'tab-1' })).toBe(true);

      h1.emitResolved({
        tabId: 'tab-1',
        realSessionId: 'forked-id',
        previousSessionId: 'saved-override',
      });
      expect(h1.service.isActive({ sessionId: 'forked-id' })).toBe(true);
      expect(h1.service.isActive({ sessionId: 'saved-override' })).toBe(true);

      // Restart: both saved-override (with its override) and forked-id remain gated
      const h2 = createHarness({ storage, childSetting: false });
      expect(h2.service.isActive({ sessionId: 'saved-override' })).toBe(true);
      expect(h2.service.isActive({ sessionId: 'forked-id' })).toBe(true);
      h2.emitResolved({ tabId: 'tab-2', realSessionId: 'saved-override' });
      expect(h2.service.isActive({ tabId: 'tab-2' })).toBe(true);
    });

    it('does nothing when the tab record already has realSessionId (Rule 2)', () => {
      const storage = createMemoryStorage();
      const { service, emitResolved } = createHarness({ storage });
      service.begin('tab-1', 'child');
      emitResolved({
        tabId: 'tab-1',
        realSessionId: 'sdk-1',
        isNewSession: true,
      });
      expect(storage.updateMock).toHaveBeenCalledTimes(1);

      emitResolved({ tabId: 'tab-1', realSessionId: 'sdk-1' });
      expect(storage.updateMock).toHaveBeenCalledTimes(1);
      expect(service.isActive({ tabId: 'tab-1', sessionId: 'sdk-1' })).toBe(
        true,
      );
    });

    it('handles child A then chat B in one tab, and chat B then child A, keeping each mode and saved record unchanged', () => {
      const storage = createMemoryStorage();
      const h1 = createHarness({ storage });

      // Order 1: child A then chat B in tab-1 (via begin on reused tab)
      h1.service.begin('tab-1', 'child');
      h1.emitResolved({
        tabId: 'tab-1',
        realSessionId: 'child-A',
        isNewSession: true,
      });
      h1.service.begin('tab-1', 'chat');
      h1.emitResolved({
        tabId: 'tab-1',
        realSessionId: 'chat-B',
        isNewSession: true,
      });

      expect(h1.service.isActive({ sessionId: 'child-A' })).toBe(true);
      expect(h1.service.isActive({ sessionId: 'chat-B' })).toBe(false);
      expect(h1.service.isActive({ tabId: 'tab-1' })).toBe(false);

      // Order 2: chat C then child D in tab-2, then switch back to chat C via resume (Rule 3)
      h1.service.begin('tab-2', 'chat');
      h1.emitResolved({
        tabId: 'tab-2',
        realSessionId: 'chat-C',
        isNewSession: true,
      });
      h1.service.begin('tab-2', 'child');
      h1.emitResolved({
        tabId: 'tab-2',
        realSessionId: 'child-D',
        isNewSession: true,
      });
      expect(h1.service.isActive({ sessionId: 'chat-C' })).toBe(false);
      expect(h1.service.isActive({ sessionId: 'child-D' })).toBe(true);
      expect(h1.service.isActive({ tabId: 'tab-2' })).toBe(true);

      // Resume chat-C into tab-2 (Rule 3: detaches child-D, attaches saved chat-C)
      h1.emitResolved({ tabId: 'tab-2', realSessionId: 'chat-C' });
      expect(h1.service.isActive({ tabId: 'tab-2' })).toBe(false);
      expect(h1.service.isActive({ sessionId: 'child-D' })).toBe(true);

      // Switch tab-2 to an unsaved session (Rule 3: without saved record, tab is not gated)
      h1.emitResolved({ tabId: 'tab-2', realSessionId: 'child-D' });
      expect(h1.service.isActive({ tabId: 'tab-2' })).toBe(true);
      h1.emitResolved({ tabId: 'tab-2', realSessionId: 'unsaved-X' });
      expect(h1.service.isActive({ tabId: 'tab-2' })).toBe(false);
      expect(h1.service.isActive({ sessionId: 'child-D' })).toBe(true);

      // Restart preserves saved records for all four sessions
      const h2 = createHarness({ storage });
      expect(h2.service.isActive({ sessionId: 'child-A' })).toBe(true);
      expect(h2.service.isActive({ sessionId: 'chat-B' })).toBe(false);
      expect(h2.service.isActive({ sessionId: 'chat-C' })).toBe(false);
      expect(h2.service.isActive({ sessionId: 'child-D' })).toBe(true);
      expect(h2.service.isActive({ sessionId: 'unsaved-X' })).toBe(false);
    });

    it('resolves lookup with both ids using sessionId first, and uses tabId only when tab has no sessionId or matches', () => {
      const storage = createMemoryStorage({
        [DELEGATE_FIRST_STORAGE_KEY]: {
          version: 1,
          sessions: {
            'saved-chat': { kind: 'chat', at: 100 },
            'saved-child': { kind: 'child', at: 200 },
          },
        },
      });
      const { service, emitResolved } = createHarness({ storage });

      // Tab has no sessionId yet -> { tabId, sessionId } falls back to tab record
      service.begin('tab-1', 'child');
      expect(
        service.isActive({ tabId: 'tab-1', sessionId: 'pending-id' }),
      ).toBe(true);

      // Once tab-1 is bound to sdk-1, querying with unknown other-id does NOT use tab-1's record
      emitResolved({
        tabId: 'tab-1',
        realSessionId: 'sdk-1',
        isNewSession: true,
      });
      expect(service.isActive({ tabId: 'tab-1', sessionId: 'sdk-1' })).toBe(
        true,
      );
      expect(service.isActive({ tabId: 'tab-1', sessionId: 'other-id' })).toBe(
        false,
      );

      // SessionId wins over tabId when both exist
      expect(
        service.isActive({ tabId: 'tab-1', sessionId: 'saved-chat' }),
      ).toBe(false);
      service.begin('tab-2', 'chat');
      expect(
        service.isActive({ tabId: 'tab-2', sessionId: 'saved-child' }),
      ).toBe(true);
    });
  });

  describe('persistence, restarts, and storage safety', () => {
    it('finds saved record on a new service with fresh gate state', () => {
      const storage = createMemoryStorage();
      const h1 = createHarness({ storage });
      h1.service.begin('tab-1', 'child');
      h1.emitResolved({
        tabId: 'tab-1',
        realSessionId: 'sdk-1',
        isNewSession: true,
      });

      // Exhaust small edit and open gate in service 1
      h1.service.request({ sessionId: 'sdk-1' }, 'u1', {
        files: ['a.ts'],
        lines: 40,
      });
      h1.service.apply(
        { sessionId: 'sdk-1' },
        {
          type: 'edit-done',
          toolUseId: 'u1',
          at: 100,
        },
      );
      h1.service.noteSpawnStarted({ sessionId: 'sdk-1' }, 'spawn');
      h1.service.noteSpawnFailure('sdk-1', 'at-limit');
      expect(h1.service.openReason({ sessionId: 'sdk-1' })).toEqual({
        kind: 'spawn-failed',
        cause: 'at-limit',
      });
      expect(h1.service.takeNotice({ sessionId: 'sdk-1' })).toBe(true);

      // New service on the same storage
      const h2 = createHarness({ storage });
      expect(h2.service.isActive({ sessionId: 'sdk-1' })).toBe(true);
      expect(h2.service.openReason({ sessionId: 'sdk-1' })).toBeNull();
      expect(h2.service.takeNotice({ sessionId: 'sdk-1' })).toBe(true);
      expect(
        h2.service.request({ sessionId: 'sdk-1' }, 'u2', {
          files: ['a.ts'],
          lines: 40,
        }),
      ).toEqual({ allow: true, via: 'small-edit' });
    });

    it('writes to storage only when a record is new or changed, not on gate events', () => {
      const storage = createMemoryStorage();
      const { service, emitResolved } = createHarness({ storage });

      service.begin('tab-1', 'child');
      expect(storage.updateMock).toHaveBeenCalledTimes(0);

      emitResolved({
        tabId: 'tab-1',
        realSessionId: 'sdk-1',
        isNewSession: true,
      });
      expect(storage.updateMock).toHaveBeenCalledTimes(1);

      service.noteUserMessage({ sessionId: 'sdk-1' });
      service.request({ sessionId: 'sdk-1' }, 'u1', {
        files: ['a.ts'],
        lines: 5,
      });
      service.apply(
        { sessionId: 'sdk-1' },
        {
          type: 'edit-done',
          toolUseId: 'u1',
          at: 100,
        },
      );
      service.noteLaneEnded(makeLaneEnded({ parentId: 'sdk-1' }));
      service.noteLaneChanges(makeLaneChanges({ parentId: 'sdk-1' }));
      service.noteSpawnStarted({ sessionId: 'sdk-1' }, 'spawn');
      service.noteSpawnFailure('sdk-1', 'no-ranked-lane');
      service.takeNotice({ sessionId: 'sdk-1' });
      expect(storage.updateMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      null,
      'corrupt',
      42,
      { version: 2, sessions: { s1: { kind: 'child', at: 1 } } },
      { version: 1, sessions: 'not-an-object' },
      { version: 1, sessions: ['bad'] },
    ])('treats damaged storage payload %p as empty', (damaged) => {
      const storage = createMemoryStorage({
        [DELEGATE_FIRST_STORAGE_KEY]: damaged,
      });
      const { service } = createHarness({ storage });
      expect(service.isActive({ sessionId: 's1' })).toBe(false);
    });

    it('skips damaged individual entries while keeping valid entries', () => {
      const storage = createMemoryStorage({
        [DELEGATE_FIRST_STORAGE_KEY]: {
          version: 1,
          sessions: {
            badKind: { kind: 'lane', at: 1 },
            badAt: { kind: 'child', at: 'now' },
            badOverride: { kind: 'child', override: 'always', at: 2 },
            valid: { kind: 'child', at: 3 },
          },
        },
      });
      const { service } = createHarness({ storage });
      expect(service.isActive({ sessionId: 'badKind' })).toBe(false);
      expect(service.isActive({ sessionId: 'badAt' })).toBe(false);
      expect(service.isActive({ sessionId: 'badOverride' })).toBe(false);
      expect(service.isActive({ sessionId: 'valid' })).toBe(true);
    });

    it('logs and continues when storage get throws or storage update rejects', async () => {
      const failingStorage: IStateStorage = {
        get: jest.fn(() => {
          throw new Error('read failure');
        }),
        update: jest.fn(() => Promise.reject(new Error('write failure'))),
        keys: jest.fn(() => []),
      };
      const { service, logger, emitResolved } = createHarness({
        storage: failingStorage,
      });

      expect(() => service.isActive({ sessionId: 's1' })).not.toThrow();
      service.begin('tab-1', 'child');
      expect(() =>
        emitResolved({
          tabId: 'tab-1',
          realSessionId: 'sdk-1',
          isNewSession: true,
        }),
      ).not.toThrow();

      await Promise.resolve();
      await Promise.resolve();
      expect(logger.warn).toHaveBeenCalled();
    });

    describe('retry after a failed write', () => {
      const flush = async () => {
        for (let i = 0; i < 5; i++) await Promise.resolve();
      };
      const setup = () => {
        const storage = createMemoryStorage();
        const harness = createHarness({ storage });
        const resolve = (id: string) =>
          harness.emitResolved({
            tabId: `tab-${id}`,
            realSessionId: `sdk-${id}`,
            isNewSession: true,
          });
        const start = (id: string) => {
          harness.service.begin(`tab-${id}`, 'child');
          resolve(id);
        };
        return { ...harness, storage, resolve, start };
      };

      it.each([
        {
          name: 'a rejection',
          fail: () => Promise.reject(new Error('write failure')),
        },
        {
          name: 'a synchronous throw',
          fail: () => {
            throw new Error('write failure');
          },
        },
      ])('writes an unchanged session again after $name', async ({ fail }) => {
        const { storage, logger, start, resolve } = setup();
        storage.updateMock.mockImplementationOnce(fail);

        start('1');
        await flush();
        expect(storage.updateMock).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledTimes(1);

        resolve('1');
        await flush();
        expect(storage.updateMock).toHaveBeenCalledTimes(2);
        expect(storage.store.get(DELEGATE_FIRST_STORAGE_KEY)).toMatchObject({
          sessions: { 'sdk-1': { kind: 'child' } },
        });

        resolve('1');
        expect(storage.updateMock).toHaveBeenCalledTimes(2);
      });

      it('writes an unsaved session again at a user message, and only then', async () => {
        const { service, storage, start } = setup();
        const send = async () => {
          service.noteUserMessage({ sessionId: 'sdk-1' });
          await flush();
        };
        storage.updateMock.mockImplementationOnce(() =>
          Promise.reject(new Error('write failure')),
        );
        start('1');
        await flush();
        expect(storage.updateMock).toHaveBeenCalledTimes(1);

        await send();
        expect(storage.updateMock).toHaveBeenCalledTimes(2);
        expect(storage.store.get(DELEGATE_FIRST_STORAGE_KEY)).toMatchObject({
          sessions: { 'sdk-1': { kind: 'child' } },
        });

        await send();
        expect(storage.updateMock).toHaveBeenCalledTimes(2);
      });

      it.each([
        {
          name: 'ignores an older failure after a newer success',
          olderFails: true,
          expectedWrites: 2,
        },
        {
          name: 'keeps a newer failure after an older success',
          olderFails: false,
          expectedWrites: 3,
        },
      ])('$name', async ({ olderFails, expectedWrites }) => {
        const { storage, start, resolve } = setup();
        const settle: Array<(fails: boolean) => void> = [];
        const pendingWrite = () =>
          new Promise<void>((done, reject) => {
            settle.push((fails) =>
              fails ? reject(new Error('write failure')) : done(),
            );
          });
        storage.updateMock
          .mockImplementationOnce(pendingWrite)
          .mockImplementationOnce(pendingWrite);

        start('1');
        start('2');
        expect(storage.updateMock).toHaveBeenCalledTimes(2);
        settle[1](!olderFails);
        await flush();
        settle[0](olderFails);
        await flush();

        resolve('1');
        expect(storage.updateMock).toHaveBeenCalledTimes(expectedWrites);
      });
    });

    it('bounds persisted storage to the newest 300 sessions', () => {
      const storage = createMemoryStorage();
      const { service, emitResolved } = createHarness({ storage });

      for (let i = 0; i < 305; i++) {
        service.begin(`tab-${i}`, 'child');
        emitResolved({
          tabId: `tab-${i}`,
          realSessionId: `sdk-${i}`,
          isNewSession: true,
        });
      }

      const raw = storage.store.get(DELEGATE_FIRST_STORAGE_KEY) as {
        version: number;
        sessions: Record<string, unknown>;
      };
      const keys = Object.keys(raw.sessions);
      expect(keys).toHaveLength(300);
      expect(raw.sessions['sdk-0']).toBeUndefined();
      expect(raw.sessions['sdk-4']).toBeUndefined();
      expect(raw.sessions['sdk-5']).toBeDefined();
      expect(raw.sessions['sdk-304']).toBeDefined();
    });

    it('refreshes at to Date.now() when a restored session resolves and re-saves when stored at is older than one day (finding 18)', () => {
      const now = 1_800_000_000_000;
      const oneDayMs = 24 * 60 * 60 * 1000;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);

      try {
        const initialSessions: Record<string, { kind: 'child'; at: number }> = {
          'old-child': { kind: 'child', at: now - 2 * oneDayMs },
        };
        for (let i = 0; i < 299; i++) {
          initialSessions[`recent-${i}`] = {
            kind: 'child',
            at: now - 10_000 + i,
          };
        }

        const storage = createMemoryStorage({
          [DELEGATE_FIRST_STORAGE_KEY]: {
            version: 1,
            sessions: initialSessions,
          },
        });
        const h1 = createHarness({ storage });

        // Resolving the >1-day-old session refreshes its stored timestamp to `now`
        h1.emitResolved({ tabId: 'tab-resume', realSessionId: 'old-child' });
        expect(storage.updateMock).toHaveBeenCalledTimes(1);

        // A second resolve within the same day does not re-write storage
        h1.emitResolved({ tabId: 'tab-resume', realSessionId: 'old-child' });
        expect(storage.updateMock).toHaveBeenCalledTimes(1);

        // Add 299 newer sessions afterwards: old-child (now at `now`) stays in the newest 300,
        // while the older `recent-*` entries are evicted first
        nowSpy.mockReturnValue(now + 1_000);
        for (let i = 0; i < 299; i++) {
          h1.service.begin(`new-tab-${i}`, 'child');
          h1.emitResolved({
            tabId: `new-tab-${i}`,
            realSessionId: `new-sdk-${i}`,
            isNewSession: true,
          });
        }

        const h2 = createHarness({ storage });
        expect(h2.service.isActive({ sessionId: 'old-child' })).toBe(true);
        expect(h2.service.isActive({ sessionId: 'recent-0' })).toBe(false);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('persists safely with Object.fromEntries when a session id is __proto__ (finding 19)', () => {
      const storage = createMemoryStorage();
      const h1 = createHarness({ storage });

      h1.service.begin('tab-proto', 'child');
      h1.emitResolved({
        tabId: 'tab-proto',
        realSessionId: '__proto__',
        isNewSession: true,
      });

      const raw = storage.store.get(DELEGATE_FIRST_STORAGE_KEY) as {
        version: number;
        sessions: Record<string, unknown>;
      };
      expect(
        Object.prototype.hasOwnProperty.call(raw.sessions, '__proto__'),
      ).toBe(true);
      expect(Object.getPrototypeOf(raw.sessions)).toBe(Object.prototype);

      const h2 = createHarness({ storage });
      expect(h2.service.isActive({ sessionId: '__proto__' })).toBe(true);
    });
  });

  describe('settings, override, and inherit', () => {
    it('ignores unknown ids across all operations', () => {
      const { service } = createHarness();
      expect(service.isActive({ tabId: 'missing' })).toBe(false);
      expect(service.isActive({ sessionId: 'missing' })).toBe(false);
      expect(service.openReason({ sessionId: 'missing' })).toBeNull();
      expect(service.takeNotice({ sessionId: 'missing' })).toBe(false);
      expect(
        service.request({ sessionId: 'missing' }, 'u1', {
          files: ['a.ts', 'b.ts'],
          lines: 500,
        }),
      ).toEqual({ allow: true, via: 'small-edit' });
      expect(() => {
        service.noteUserMessage({ sessionId: 'missing' });
        service.apply({ sessionId: 'missing' }, { type: 'commit-failed' });
        service.noteLaneEnded(makeLaneEnded({ parentId: 'missing' }));
        service.noteLaneChanges(makeLaneChanges({ parentId: 'missing' }));
        service.noteSpawnFailure('missing', 'at-limit');
        service.inherit({ sessionId: 'missing' }, { tabId: 'tab-2' });
      }).not.toThrow();
      expect(service.isActive({ tabId: 'tab-2' })).toBe(false);
    });

    it('turns a running child off at once when setting becomes false, and defaults to false', () => {
      const { service, workspace } = createHarness({ childSetting: true });
      service.begin('tab-1', 'child');
      expect(service.isActive({ tabId: 'tab-1' })).toBe(true);

      workspace.childSetting = false;
      expect(service.isActive({ tabId: 'tab-1' })).toBe(false);

      workspace.childSetting = undefined;
      expect(service.isActive({ tabId: 'tab-1' })).toBe(false);

      workspace.childSetting = true;
      expect(service.isActive({ tabId: 'tab-1' })).toBe(true);

      // Without workspace provider at all, defaults to false
      const noWs = new DelegateFirstService(
        { register: () => () => undefined },
        createMockLogger(),
      );
      noWs.begin('tab-1', 'child');
      expect(noWs.isActive({ tabId: 'tab-1' })).toBe(false);
    });

    it('reads override first over kind setting and copies kind + override (not counters) on inherit', () => {
      const storage = createMemoryStorage({
        [DELEGATE_FIRST_STORAGE_KEY]: {
          version: 1,
          sessions: {
            'chat-forced-on': {
              kind: 'chat',
              override: 'delegate-first',
              at: 100,
            },
            'child-forced-off': {
              kind: 'child',
              override: 'hands-on',
              at: 100,
            },
          },
        },
      });
      const { service } = createHarness({ storage, childSetting: true });

      expect(service.isActive({ sessionId: 'chat-forced-on' })).toBe(true);
      expect(service.isActive({ sessionId: 'child-forced-off' })).toBe(false);

      // Mutate counters / open state on source, then inherit to fork target
      service.noteSpawnStarted({ sessionId: 'chat-forced-on' }, 'spawn');
      service.noteSpawnFailure('chat-forced-on', 'at-limit');
      service.takeNotice({ sessionId: 'chat-forced-on' });
      expect(service.openReason({ sessionId: 'chat-forced-on' })).toEqual({
        kind: 'spawn-failed',
        cause: 'at-limit',
      });

      service.inherit(
        { sessionId: 'chat-forced-on' },
        { sessionId: 'forked-chat' },
      );
      expect(service.isActive({ sessionId: 'forked-chat' })).toBe(true);
      expect(service.openReason({ sessionId: 'forked-chat' })).toBeNull();
      expect(service.takeNotice({ sessionId: 'forked-chat' })).toBe(true);

      // Fork target is persisted
      const h2 = createHarness({ storage, childSetting: false });
      expect(h2.service.isActive({ sessionId: 'forked-chat' })).toBe(true);
    });

    it('supports begin with override and setMode toggling for chat sessions with persistence', () => {
      const storage = createMemoryStorage();
      const h1 = createHarness({ storage });

      h1.service.begin('tab-chat', 'chat', 'delegate-first');
      expect(h1.service.isActive({ tabId: 'tab-chat' })).toBe(true);

      h1.emitResolved({ tabId: 'tab-chat', realSessionId: 'sdk-chat' });
      expect(h1.service.isActive({ sessionId: 'sdk-chat' })).toBe(true);

      // Toggle off mid-session and back on
      h1.service.setMode(
        { tabId: 'tab-chat', sessionId: 'sdk-chat' },
        'hands-on',
      );
      expect(h1.service.isActive({ sessionId: 'sdk-chat' })).toBe(false);

      h1.service.setMode({ sessionId: 'sdk-chat' }, 'delegate-first');
      expect(h1.service.isActive({ sessionId: 'sdk-chat' })).toBe(true);

      // Survives restart via persisted override
      const h2 = createHarness({ storage });
      expect(h2.service.isActive({ sessionId: 'sdk-chat' })).toBe(true);

      // Unknown session is ignored without kindIfMissing, created when kindIfMissing is provided
      h2.service.setMode({ sessionId: 'unknown-chat' }, 'delegate-first');
      expect(h2.service.isActive({ sessionId: 'unknown-chat' })).toBe(false);

      h2.service.setMode(
        { tabId: 'tab-2', sessionId: 'unknown-chat' },
        'delegate-first',
        'chat',
      );
      expect(h2.service.isActive({ sessionId: 'unknown-chat' })).toBe(true);
      expect(h2.service.isActive({ tabId: 'tab-2' })).toBe(true);
    });
  });

  describe('gate transitions, 2026-12-23 case, notices, and availability', () => {
    it('handles the 2026-12-23 case: snapshot available + failed/infrastructure/0 toolCalls gives OPEN, and user message keeps OPEN', () => {
      const { service } = createHarness();
      const snapshot: LaneAvailabilitySnapshot = {
        status: 'available',
        checkedAt: 1000,
      };
      const source: LaneAvailabilitySource = {
        read: jest.fn(() => snapshot),
        whenFresh: jest.fn(async () => snapshot),
        refresh: jest.fn(),
      };
      service.connectAvailability(source);
      service.begin('tab-1', 'child');

      expect(service.availability()).toEqual(snapshot);

      service.noteLaneEnded({
        runKey: 'llama:1234',
        parentId: 'tab-1',
        verdict: 'failed',
        textLane: false,
        startedAt: 1000,
        failureClass: 'infrastructure',
        toolCalls: 0,
      });

      expect(service.openReason({ tabId: 'tab-1' })).toEqual({
        kind: 'lane-no-result',
      });
      expect(
        service.request({ tabId: 'tab-1' }, 'u1', {
          files: ['a.ts', 'b.ts', 'c.ts', 'd.ts'],
          lines: 500,
        }),
      ).toEqual({ allow: true, via: 'small-edit' });

      service.noteUserMessage({ tabId: 'tab-1' });
      expect(service.openReason({ tabId: 'tab-1' })).toEqual({
        kind: 'lane-no-result',
      });
    });

    it('starts no availability refresh for a session that is not gated', () => {
      const { service } = createHarness({ childSetting: false });
      const refresh = jest.fn();
      service.connectAvailability({
        read: () => ({ status: 'available', checkedAt: 100 }),
        whenFresh: async () => ({ status: 'available', checkedAt: 100 }),
        refresh,
      });

      service.begin('tab-child', 'child');
      service.begin('tab-chat', 'chat');
      service.noteLaneEnded(makeLaneEnded({ parentId: 'tab-child' }));
      service.noteSpawnFailure('tab-chat', 'at-limit');
      service.noteSpawnFailure('unknown', 'at-limit');

      expect(refresh).not.toHaveBeenCalled();
    });

    it('keeps a pending spawn when a user message arrives during the call', () => {
      const { service } = createHarness();
      service.begin('tab-1', 'child');
      service.noteSpawnStarted({ tabId: 'tab-1' }, 'spawn');
      service.noteUserMessage({ tabId: 'tab-1' });
      service.noteSpawnFailure('tab-1', 'at-limit');
      expect(service.openReason({ tabId: 'tab-1' })).toEqual({
        kind: 'spawn-failed',
        cause: 'at-limit',
      });
    });

    it('checks the current gate mode by tab ID or session ID', () => {
      const { service, emitResolved } = createHarness();
      service.begin('tab-child', 'child');
      service.begin('tab-chat', 'chat');
      emitResolved({
        tabId: 'tab-child',
        realSessionId: 'sdk-child',
        isNewSession: true,
      });

      expect(service.isGated('tab-child')).toBe(true);
      expect(service.isGated('sdk-child')).toBe(true);
      expect(service.isGated('tab-chat')).toBe(false);
      expect(service.isGated('missing')).toBe(false);
    });

    it('ignores a repeated runKey in noteLaneEnded and allows both tabId and sessionId as parentId/callerId', () => {
      const { service, emitResolved } = createHarness();
      const refresh = jest.fn();
      service.connectAvailability({
        read: () => ({ status: 'available', checkedAt: 100 }),
        whenFresh: async () => ({ status: 'available', checkedAt: 100 }),
        refresh,
      });

      service.begin('tab-1', 'child');
      expect(refresh).toHaveBeenCalledTimes(1);

      emitResolved({
        tabId: 'tab-1',
        realSessionId: 'sdk-1',
        isNewSession: true,
      });

      const ended = makeLaneEnded({
        runKey: 'run-1',
        parentId: 'sdk-1',
        verdict: 'delivered',
      });
      service.noteLaneEnded(ended);
      service.noteLaneEnded(ended);
      expect(refresh).toHaveBeenCalledTimes(2);

      // Only 1 repair window was granted (not 2): consume it with 120 lines, second large edit fails
      expect(
        service.request({ tabId: 'tab-1' }, 'u1', {
          files: ['a.ts'],
          lines: 120,
        }),
      ).toEqual({ allow: true, via: 'repair' });
      service.apply(
        { tabId: 'tab-1' },
        {
          type: 'edit-done',
          toolUseId: 'u1',
          at: 1000,
        },
      );
      expect(
        service.request({ tabId: 'tab-1' }, 'u2', {
          files: ['a.ts'],
          lines: 41,
        }),
      ).toEqual({ allow: false, refusal: 'repair-used' });

      // Spawn failure refreshes availability and opens gate by tabId
      service.noteSpawnStarted({ sessionId: 'sdk-1' }, 'spawn');
      service.noteSpawnFailure('tab-1', 'process-start');
      expect(refresh).toHaveBeenCalledTimes(3);
      expect(service.openReason({ sessionId: 'sdk-1' })).toEqual({
        kind: 'spawn-failed',
        cause: 'process-start',
      });
    });

    it('routes noteLaneChanges with startedAt and closes OPEN only when no direct edit settled after start', () => {
      const { service } = createHarness();
      service.begin('tab-1', 'child');
      service.noteSpawnStarted({ tabId: 'tab-1' }, 'spawn');
      service.noteSpawnFailure('tab-1', 'at-limit');
      expect(service.openReason({ tabId: 'tab-1' })).not.toBeNull();

      // Text lane and null filesChanged change nothing
      service.noteLaneChanges(
        makeLaneChanges({ parentId: 'tab-1', textLane: true, filesChanged: 3 }),
      );
      service.noteLaneChanges(
        makeLaneChanges({ parentId: 'tab-1', filesChanged: null }),
      );
      expect(service.openReason({ tabId: 'tab-1' })).not.toBeNull();

      // 2 files changed after startedAt=500 with no direct edit since 500 closes OPEN
      service.noteLaneChanges(
        makeLaneChanges({ parentId: 'tab-1', startedAt: 500, filesChanged: 2 }),
      );
      expect(service.openReason({ tabId: 'tab-1' })).toBeNull();

      // Reopen via 0 files changed
      service.noteLaneChanges(
        makeLaneChanges({ parentId: 'tab-1', startedAt: 600, filesChanged: 0 }),
      );
      expect(service.openReason({ tabId: 'tab-1' })).toEqual({
        kind: 'lane-no-result',
      });

      // Settle direct edit at 700, then lane started at 650 reports 1 file -> keeps OPEN
      service.request({ tabId: 'tab-1' }, 'u1', {
        files: ['a.ts'],
        lines: 5,
      });
      service.apply(
        { tabId: 'tab-1' },
        {
          type: 'edit-done',
          toolUseId: 'u1',
          at: 700,
        },
      );
      service.noteLaneChanges(
        makeLaneChanges({ parentId: 'tab-1', startedAt: 650, filesChanged: 1 }),
      );
      expect(service.openReason({ tabId: 'tab-1' })).toEqual({
        kind: 'lane-no-result',
      });
    });

    it('returns takeNotice true once per user message', () => {
      const { service } = createHarness();
      service.begin('tab-1', 'child');

      expect(service.takeNotice({ tabId: 'tab-1' })).toBe(true);
      expect(service.takeNotice({ tabId: 'tab-1' })).toBe(false);

      service.noteUserMessage({ tabId: 'tab-1' });
      expect(service.takeNotice({ tabId: 'tab-1' })).toBe(true);
      expect(service.takeNotice({ tabId: 'tab-1' })).toBe(false);
    });

    it('returns unknown availability when disconnected or when source fails', async () => {
      const { service } = createHarness();
      expect(service.availability()).toEqual({
        status: 'unknown',
        checkedAt: null,
      });
      await expect(service.availabilityWhenFresh(2000)).resolves.toEqual({
        status: 'unknown',
        checkedAt: null,
      });

      service.connectAvailability({
        read: () => {
          throw new Error('boom');
        },
        whenFresh: async () => {
          throw new Error('boom');
        },
        refresh: () => {
          throw new Error('boom');
        },
      });
      expect(service.availability()).toEqual({
        status: 'unknown',
        checkedAt: null,
      });
      await expect(service.availabilityWhenFresh(2000)).resolves.toEqual({
        status: 'unknown',
        checkedAt: null,
      });
      expect(() => service.begin('tab-1', 'child')).not.toThrow();
    });
  });

  describe('in-memory capacity and defensive input handling', () => {
    it('bounds in-memory records to newest 300 without removing an in-use record while an older unused one exists', () => {
      const { service } = createHarness();

      service.begin('tab-in-use', 'child');
      // Leave an active reservation on tab-in-use
      expect(
        service.request({ tabId: 'tab-in-use' }, 'res-1', {
          files: ['a.ts'],
          lines: 10,
        }),
      ).toEqual({ allow: true, via: 'small-edit' });

      for (let i = 0; i < 300; i++) {
        service.begin(`tab-${i}`, 'child');
      }

      // tab-in-use was preserved; oldest unused tab-0 was evicted
      expect(service.isActive({ tabId: 'tab-in-use' })).toBe(true);
      expect(service.isActive({ tabId: 'tab-0' })).toBe(false);
      expect(service.isActive({ tabId: 'tab-299' })).toBe(true);
    });

    it('never evicts a newly restored session when 300 tab records are in memory (finding 17)', () => {
      const storage = createMemoryStorage({
        [DELEGATE_FIRST_STORAGE_KEY]: {
          version: 1,
          sessions: {
            z: { kind: 'child', at: Date.now() },
          },
        },
      });
      const { service } = createHarness({ storage });

      for (let i = 0; i < 300; i++) {
        service.begin(`tab-${i}`, 'child');
      }

      service.noteSpawnStarted({ sessionId: 'z' }, 'spawn');
      service.noteSpawnFailure('z', 'at-limit');
      expect(service.openReason({ sessionId: 'z' })).toEqual({
        kind: 'spawn-failed',
        cause: 'at-limit',
      });
      expect(service.isActive({ sessionId: 'z' })).toBe(true);
      expect(service.isActive({ tabId: 'tab-0' })).toBe(false);
    });

    it('ignores resolve events with undefined tabId (finding 19)', () => {
      const { service, emitResolved } = createHarness();
      expect(() => {
        emitResolved({
          tabId: undefined,
          realSessionId: 'sdk-x',
        });
      }).not.toThrow();
      expect(service.isActive({ sessionId: 'sdk-x' })).toBe(false);
    });

    it('reports kind and effective mode via sessionState for chat, child, and restored sessions', () => {
      const storage = createMemoryStorage({
        [DELEGATE_FIRST_STORAGE_KEY]: {
          version: 1,
          sessions: {
            'persisted-df': {
              kind: 'chat',
              override: 'delegate-first',
              at: Date.now(),
            },
            'persisted-ho': {
              kind: 'chat',
              override: 'hands-on',
              at: Date.now(),
            },
          },
        },
      });
      const { service, workspace } = createHarness({
        storage,
        childSetting: true,
      });

      expect(service.sessionState({ sessionId: 'unknown' })).toBeUndefined();
      expect(service.sessionState({ sessionId: 'persisted-df' })).toEqual({
        kind: 'chat',
        mode: 'delegate-first',
      });
      expect(service.sessionState({ sessionId: 'persisted-ho' })).toEqual({
        kind: 'chat',
        mode: 'hands-on',
      });

      service.begin('untouched-tab', 'chat');
      expect(service.sessionState({ tabId: 'untouched-tab' })).toEqual({
        kind: 'chat',
      });

      service.begin('child-tab', 'child');
      expect(service.sessionState({ tabId: 'child-tab' })).toEqual({
        kind: 'child',
        mode: 'delegate-first',
      });

      workspace.childSetting = false;
      expect(service.sessionState({ tabId: 'child-tab' })).toEqual({
        kind: 'child',
      });
    });
  });
});
