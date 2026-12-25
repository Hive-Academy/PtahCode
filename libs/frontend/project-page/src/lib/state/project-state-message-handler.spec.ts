import { TestBed } from '@angular/core/testing';
import { TabManagerService } from '@ptah-extension/chat-state';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  PROJECT_STATE_CHANGED_MESSAGE,
  type ProjectState,
} from '@ptah-extension/shared';
import { ProjectStateMessageHandler } from './project-state-message-handler';
import { ProjectStateStore } from './project-state.store';

const A = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const B = '9b2d1c0e-7f6a-4b5c-9d8e-1f2a3b4c5d6e';

function makeState(over: Partial<ProjectState> = {}): ProjectState {
  return {
    schemaVersion: 1,
    stateId: A,
    revision: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Brief' },
    status: 'waiting',
    facts: [],
    groups: [],
    parts: [],
    decisions: [],
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
    ...over,
  };
}

function push(payload: unknown) {
  return { type: PROJECT_STATE_CHANGED_MESSAGE, payload };
}

describe('ProjectStateMessageHandler', () => {
  const lookup = jest.fn();
  let handler: ProjectStateMessageHandler;
  let store: ProjectStateStore;
  let releasePage: () => void;

  beforeEach(() => {
    lookup.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: TabManagerService,
          useValue: { findTabByIdAcrossWorkspaces: lookup },
        },
      ],
    });
    handler = TestBed.inject(ProjectStateMessageHandler);
    store = TestBed.inject(ProjectStateStore);
    lookup.mockImplementation((id: string) =>
      id === 'page' ? { tab: {}, workspacePath: 'C:\\Work\\App\\' } : null,
    );
    releasePage = store.registerPageTab('page');
  });

  afterEach(() => jest.restoreAllMocks());

  it('registers for the project-state:changed message only', () => {
    expect(handler.handledMessageTypes).toEqual(['project-state:changed']);
  });

  it('applies a push whose tabId is the page tab', async () => {
    await handler.handleMessage(
      push({
        rootKey: 'c:/work/app',
        tabId: 'page',
        outcome: { kind: 'ok', state: makeState() },
      }),
    );
    expect(store.entry('c:/work/app')().state?.stateId).toBe(A);
  });

  it('applies a push with no tabId when the root key is the root of the page tab', async () => {
    await handler.handleMessage(
      push({
        rootKey: 'c:/work/app',
        outcome: { kind: 'ok', state: makeState() },
      }),
    );
    expect(store.entry('c:/work/app')().phase).toBe('ok');
  });

  it('stores a rejected outcome', async () => {
    await handler.handleMessage(
      push({
        rootKey: 'c:/work/app',
        outcome: {
          kind: 'rejected',
          issues: [{ path: 'decisions', message: 'bad' }],
          at: '2026-01-01T00:00:01.000Z',
        },
      }),
    );
    expect(store.entry('c:/work/app')().rejection?.issues).toHaveLength(1);
  });

  it('ignores a push for another root and another tab', async () => {
    await handler.handleMessage(
      push({
        rootKey: '/other',
        tabId: 'someone-else',
        outcome: { kind: 'ok', state: makeState() },
      }),
    );
    expect(store.entry('/other')().phase).toBe('unknown');
    expect(store.entry('c:/work/app')().phase).toBe('unknown');
  });

  it('does not match by root when the page tab has no workspace', async () => {
    lookup.mockReturnValue({ tab: {}, workspacePath: null });
    await handler.handleMessage(
      push({
        rootKey: 'c:/work/app',
        outcome: { kind: 'ok', state: makeState() },
      }),
    );
    expect(store.entry('c:/work/app')().phase).toBe('unknown');
  });

  it('matches by tabId when the page tab has no workspace and uses the push root', async () => {
    lookup.mockReturnValue({ tab: {}, workspacePath: null });
    await handler.handleMessage(
      push({
        rootKey: '/x',
        tabId: 'page',
        outcome: { kind: 'ok', state: makeState() },
      }),
    );
    expect(store.entry('/x')().phase).toBe('ok');
  });

  it('ignores every push once the page tab released its registration', async () => {
    releasePage();
    await handler.handleMessage(
      push({
        rootKey: 'c:/work/app',
        tabId: 'page',
        outcome: { kind: 'ok', state: makeState() },
      }),
    );
    expect(store.entry('c:/work/app')().phase).toBe('unknown');
  });

  it('orders pushes: a lower revision after a higher one is dropped', async () => {
    const send = (revision: number, stateId = A) =>
      handler.handleMessage(
        push({
          rootKey: 'c:/work/app',
          tabId: 'page',
          outcome: { kind: 'ok', state: makeState({ revision, stateId }) },
        }),
      );
    await send(3);
    await send(2);
    expect(store.entry('c:/work/app')().state?.revision).toBe(3);
    await send(1, B);
    expect(store.entry('c:/work/app')().state?.stateId).toBe(B);
  });

  it.each([
    ['a payload that is not an object', 'nope'],
    [
      'an unknown key',
      {
        rootKey: 'r',
        outcome: {
          kind: 'rejected',
          issues: [],
          at: '2026-01-01T00:00:00.000Z',
        },
        extra: 1,
      },
    ],
    [
      'a state with a bad stateId',
      {
        rootKey: 'c:/work/app',
        outcome: { kind: 'ok', state: makeState({ stateId: 'x' }) },
      },
    ],
    [
      'an unknown outcome',
      { rootKey: 'c:/work/app', outcome: { kind: 'sent' } },
    ],
  ])('drops %s and warns', async (_name, payload) => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    await handler.handleMessage(push(payload));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(store.entry('c:/work/app')().phase).toBe('unknown');
  });

  it('ignores a message of another type', async () => {
    await handler.handleMessage({ type: 'other', payload: {} });
    expect(store.entry('c:/work/app')().phase).toBe('unknown');
  });
});
