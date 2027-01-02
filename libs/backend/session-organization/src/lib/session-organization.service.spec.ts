import 'reflect-metadata';
import * as os from 'os';
import * as path from 'path';
import {
  normalizeWorkspaceRoot,
  type IOutputChannel,
} from '@ptah-extension/platform-core';
import {
  SessionOrganizationInputError,
  SessionOrganizationService,
  toSessionOrganizationSummary,
  type SessionOrganizationChange,
  type SessionOrganizationMetadataReader,
} from './session-organization.service';
import type {
  SessionOrganizationStore,
  StoredOrganization,
} from './session-organization.store';

// ── Fakes ────────────────────────────────────────────────────────────────────

const ROOT = path.join(os.tmpdir(), 'ptah-session-org-ws');
const KEY = normalizeWorkspaceRoot(ROOT);
const SESSION = '0b6c2a52-6a39-4c8e-9a51-3c1f0d7e2b11';
const PARENT = '5d8e1f40-1c2b-4a3d-8e9f-0a1b2c3d4e5f';
const TAB_ID = 'tab_1727000000000_x7k2p';

type StoreMethod =
  | 'clearRemovedWorktree'
  | 'isReady'
  | 'listWorkspace'
  | 'listTaskLinks'
  | 'upsertOrganization'
  | 'linkTask'
  | 'unlinkTask'
  | 'addPrLink'
  | 'removePrLink'
  | 'recordAgentStartedSession'
  | 'deleteSession'
  | 'countChildren'
  | 'rekeySession'
  | 'onDidOpen';

type FakeStore = { [K in StoreMethod]: jest.Mock };

/** The store's `onDidOpen` signal, kept off the store so its keys stay mocks. */
interface OpenSignal {
  listeners: Set<() => void>;
  release: jest.Mock;
  /** Fire every listener still subscribed. */
  fire: () => void;
}

function createOpenSignal(): OpenSignal {
  const listeners = new Set<() => void>();
  return {
    listeners,
    release: jest.fn(),
    fire: () => {
      for (const listener of [...listeners]) listener();
    },
  };
}

function createStore(signal: OpenSignal): FakeStore {
  return {
    onDidOpen: jest.fn((listener: () => void) => {
      signal.listeners.add(listener);
      return {
        dispose: () => {
          signal.release();
          signal.listeners.delete(listener);
        },
      };
    }),
    isReady: jest.fn(() => true),
    clearRemovedWorktree: jest.fn(() => new Map<string, string[]>()),
    listWorkspace: jest.fn(() => new Map<string, StoredOrganization>()),
    listTaskLinks: jest.fn(() => []),
    upsertOrganization: jest.fn(() => true),
    linkTask: jest.fn(),
    unlinkTask: jest.fn(() => true),
    addPrLink: jest.fn(),
    removePrLink: jest.fn(() => true),
    recordAgentStartedSession: jest.fn(),
    deleteSession: jest.fn(() => true),
    countChildren: jest.fn(() => new Map<string, number>()),
    rekeySession: jest.fn(() => [] as string[]),
  };
}

/** Write methods: none may run for a dropped capture. */
const WRITE_METHODS: StoreMethod[] = [
  'upsertOrganization',
  'linkTask',
  'unlinkTask',
  'addPrLink',
  'removePrLink',
  'recordAgentStartedSession',
  'deleteSession',
  'rekeySession',
];

interface Harness {
  service: SessionOrganizationService;
  store: FakeStore;
  openSignal: OpenSignal;
  metadata: Map<string, { workspaceId: string }>;
  getMetadata: jest.Mock;
  lines: string[];
  changes: SessionOrganizationChange[];
}

function setup(): Harness {
  const openSignal = createOpenSignal();
  const store = createStore(openSignal);
  const metadata = new Map<string, { workspaceId: string }>([
    [SESSION, { workspaceId: ROOT }],
  ]);
  const getMetadata = jest.fn(async (id: string) => metadata.get(id) ?? null);
  const reader = {
    get: getMetadata,
  } as unknown as SessionOrganizationMetadataReader;
  const lines: string[] = [];
  const output = {
    appendLine: (line: string) => lines.push(line),
  } as unknown as IOutputChannel;
  const service = new SessionOrganizationService(
    store as unknown as SessionOrganizationStore,
    reader,
    output,
  );
  const changes: SessionOrganizationChange[] = [];
  service.onDidChange((e) => changes.push(e));
  return { service, store, openSignal, metadata, getMetadata, lines, changes };
}

/** Recorder writes run detached after an awaited metadata read. */
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function storedOrganization(
  overrides: Partial<StoredOrganization> = {},
): StoredOrganization {
  return {
    sessionId: SESSION,
    priority: 'high',
    status: 'waiting',
    pinned: true,
    worktreePath: null,
    branch: null,
    parentSessionId: null,
    forkOfSessionId: null,
    startedBy: 'user',
    origin: 'chat',
    updatedAt: 1000,
    tasks: [],
    prLinks: [],
    todos: null,
    ...overrides,
  };
}

/** One call of each of the five recorder methods, for `sessionId`. */
function callEveryRecorderMethod(
  service: SessionOrganizationService,
  sessionId: string,
): void {
  service.recordWorktree({ sessionId, worktreePath: '/wt/a', branch: 'b' });
  service.recordLineage({ sessionId, parentSessionId: PARENT });
  service.linkTask({
    sessionId,
    taskId: 'TASK_2026_580_9f77',
    role: 'primary',
    source: 'agent',
  });
  service.addPrLink({
    sessionId,
    url: 'https://github.com/o/r/pull/1',
    source: 'agent',
  });
  service.recordAgentStartedSession({
    sessionId,
    workspaceRoot: ROOT,
    worktreePath: '/wt/a',
    branch: 'b',
  });
}

// ── Specs ────────────────────────────────────────────────────────────────────

describe('SessionOrganizationService', () => {
  it('publishes organization changes for every session whose removed worktree was cleared', () => {
    const h = setup();
    h.store.clearRemovedWorktree.mockReturnValue(
      new Map([[KEY, [SESSION, PARENT]]]),
    );
    expect(h.service.clearRemovedWorktree('/wt/removed')).toEqual({
      cleared: 2,
    });
    expect(h.store.clearRemovedWorktree).toHaveBeenCalledWith(
      '/wt/removed',
      expect.any(Number),
    );
    expect(h.changes).toEqual([
      { workspaceRoot: KEY, sessionIds: [SESSION, PARENT], reason: 'capture' },
    ]);
  });
  it('reports a failed cleanup for retry after Git removal', () => {
    const h = setup();
    const failure = new Error('storage failed');
    h.store.clearRemovedWorktree.mockImplementation(() => {
      throw failure;
    });
    expect(h.service.clearRemovedWorktree('/wt/removed')).toEqual({
      error: failure,
    });
  });
  describe('availability', () => {
    it('reads store readiness live on every call', () => {
      const h = setup();
      expect(h.service.isAvailable()).toBe(true);
      h.store.isReady.mockReturnValue(false);
      expect(h.service.isAvailable()).toBe(false);
    });

    it('reads a throwing readiness check as unavailable', () => {
      const h = setup();
      h.store.isReady.mockImplementation(() => {
        throw new Error('closed');
      });
      expect(h.service.isAvailable()).toBe(false);
    });
  });

  describe('tab-id guard (no metadata → dropped before any store call)', () => {
    it('drops a tab id on each of the five recorder methods', async () => {
      const h = setup();
      callEveryRecorderMethod(h.service, TAB_ID);
      await flush();

      for (const method of Object.keys(h.store) as StoreMethod[]) {
        expect(h.store[method]).not.toHaveBeenCalled();
      }
      expect(h.getMetadata).toHaveBeenCalledTimes(5);
      const drops = h.lines.filter((l) => l.includes(`dropped for ${TAB_ID}`));
      expect(drops).toHaveLength(5);
      for (const line of drops) {
        expect(line).toMatch(/^\[SessionOrganization\] /);
        expect(line).toContain('no metadata');
      }
      expect(h.changes).toEqual([]);
    });

    it('does not repair the drop from the hint alone', async () => {
      const h = setup();
      h.service.recordWorktree({
        sessionId: TAB_ID,
        workspaceRootHint: ROOT,
        worktreePath: '/wt/a',
      });
      await flush();
      expect(h.store.upsertOrganization).not.toHaveBeenCalled();
    });

    it('answers session-not-found to a mutation without metadata', async () => {
      const h = setup();
      await expect(
        h.service.setOrganization({ sessionId: TAB_ID, pinned: true }),
      ).resolves.toEqual({
        ok: false,
        reason: 'session-not-found',
        message: 'Session not found',
      });
      expect(h.store.upsertOrganization).not.toHaveBeenCalled();
    });
  });

  describe('root resolution', () => {
    it('prefers the metadata workspaceId over the hint', async () => {
      const h = setup();
      h.service.recordWorktree({
        sessionId: SESSION,
        workspaceRootHint: path.join(ROOT, 'worktrees', 'child'),
        worktreePath: '/wt/a',
      });
      await flush();
      expect(h.store.upsertOrganization).toHaveBeenCalledWith(
        KEY,
        SESSION,
        { worktreePath: '/wt/a' },
        expect.any(Number),
      );
    });

    it('falls back to the hint when the metadata has no workspace', async () => {
      const h = setup();
      const hintRoot = path.join(os.tmpdir(), 'other-ws');
      h.metadata.set(SESSION, { workspaceId: '' });
      h.service.linkTask({
        sessionId: SESSION,
        workspaceRootHint: hintRoot,
        taskId: 'TASK_1',
        role: 'related',
        source: 'agent',
      });
      await flush();
      expect(h.store.linkTask).toHaveBeenCalledWith(
        normalizeWorkspaceRoot(hintRoot),
        SESSION,
        { taskId: 'TASK_1', role: 'related', source: 'agent' },
        expect.any(Number),
      );
    });

    it('drops the write when neither metadata nor hint names a workspace', async () => {
      const h = setup();
      h.metadata.set(SESSION, { workspaceId: '  ' });
      h.service.recordWorktree({ sessionId: SESSION, worktreePath: '/wt/a' });
      await flush();
      expect(h.store.upsertOrganization).not.toHaveBeenCalled();
      expect(h.lines.join('\n')).toContain('neither the session metadata');
    });

    describe('normalization: one key for every spelling of the root', () => {
      const variants = [
        ROOT,
        ROOT + path.sep,
        ...(process.platform === 'win32'
          ? [
              ROOT.replace(/\\/g, '/'),
              (ROOT[0] === ROOT[0].toUpperCase()
                ? ROOT[0].toLowerCase()
                : ROOT[0].toUpperCase()) + ROOT.slice(1),
            ]
          : []),
      ];

      it.each(variants)('metadata workspaceId %p', async (variant) => {
        const h = setup();
        h.metadata.set(SESSION, { workspaceId: variant });
        callEveryRecorderMethod(h.service, SESSION);
        await flush();
        expect(h.store.upsertOrganization.mock.calls.map((c) => c[0])).toEqual([
          KEY,
          KEY,
        ]);
        expect(h.store.linkTask.mock.calls[0][0]).toBe(KEY);
        expect(h.store.addPrLink.mock.calls[0][0]).toBe(KEY);
        expect(
          h.store.recordAgentStartedSession.mock.calls[0][0].workspaceRoot,
        ).toBe(KEY);
      });

      it.each(variants)(
        'hint and recordAgentStartedSession.workspaceRoot %p',
        async (variant) => {
          const h = setup();
          h.metadata.set(SESSION, { workspaceId: '' });
          h.service.recordWorktree({
            sessionId: SESSION,
            workspaceRootHint: variant,
            worktreePath: '/wt/a',
          });
          h.service.recordAgentStartedSession({
            sessionId: SESSION,
            workspaceRoot: variant,
            worktreePath: '/wt/a',
            branch: 'b',
          });
          await flush();
          expect(h.store.upsertOrganization.mock.calls[0][0]).toBe(KEY);
          expect(
            h.store.recordAgentStartedSession.mock.calls[0][0].workspaceRoot,
          ).toBe(KEY);
          expect(h.changes.map((c) => c.workspaceRoot)).toEqual([KEY, KEY]);
        },
      );

      it('normalizes query roots', () => {
        const h = setup();
        h.service.queryWorkspace(ROOT + path.sep);
        h.service.countChildren(ROOT + path.sep);
        h.service.listTaskLinks(ROOT + path.sep, ['T']);
        expect(h.store.listWorkspace).toHaveBeenCalledWith(KEY);
        expect(h.store.countChildren).toHaveBeenCalledWith(KEY);
        expect(h.store.listTaskLinks).toHaveBeenCalledWith(KEY, ['T']);
      });
    });
  });

  describe('recorder writes', () => {
    it('records an agent-started child in one store call and names both sessions', async () => {
      const h = setup();
      h.service.recordAgentStartedSession({
        sessionId: SESSION,
        workspaceRoot: ROOT,
        parentSessionId: PARENT,
        worktreePath: '/wt/child',
        branch: 'feat/x',
        taskId: 'TASK_2026_584_aaaa',
      });
      await flush();
      expect(h.store.recordAgentStartedSession).toHaveBeenCalledWith(
        {
          sessionId: SESSION,
          workspaceRoot: KEY,
          parentSessionId: PARENT,
          worktreePath: '/wt/child',
          branch: 'feat/x',
          taskId: 'TASK_2026_584_aaaa',
        },
        expect.any(Number),
      );
      expect(h.changes).toEqual([
        {
          workspaceRoot: KEY,
          sessionIds: [SESSION, PARENT],
          reason: 'capture',
        },
      ]);
    });

    it('passes only the lineage fields given', async () => {
      const h = setup();
      h.service.recordLineage({ sessionId: SESSION, forkOfSessionId: PARENT });
      await flush();
      expect(h.store.upsertOrganization).toHaveBeenCalledWith(
        KEY,
        SESSION,
        { forkOfSessionId: PARENT },
        expect.any(Number),
      );
      expect(h.changes[0].sessionIds).toEqual([SESSION]);
    });

    it('canonicalizes a GitHub PR URL before the store sees it', async () => {
      const h = setup();
      h.service.addPrLink({
        sessionId: SESSION,
        url: 'https://GitHub.com/o/r/pull/42/files?x=1#y',
        source: 'agent',
      });
      await flush();
      expect(h.store.addPrLink).toHaveBeenCalledWith(
        KEY,
        SESSION,
        {
          url: 'https://github.com/o/r/pull/42',
          number: 42,
          repo: 'o/r',
          state: null,
          source: 'agent',
        },
        expect.any(Number),
      );
    });
  });

  describe('validation', () => {
    it.each<[string, (s: SessionOrganizationService) => void]>([
      [
        'unknown role',
        (s) =>
          s.linkTask({
            sessionId: SESSION,
            taskId: 'T',
            role: 'owner' as never,
            source: 'agent',
          }),
      ],
      [
        'unknown startedBy',
        (s) =>
          s.recordLineage({ sessionId: SESSION, startedBy: 'bot' as never }),
      ],
      ['empty lineage', (s) => s.recordLineage({ sessionId: SESSION })],
      [
        'self parent',
        (s) =>
          s.recordLineage({ sessionId: SESSION, parentSessionId: SESSION }),
      ],
      [
        'http PR URL',
        (s) =>
          s.addPrLink({
            sessionId: SESSION,
            url: 'http://github.com/o/r/pull/1',
            source: 'agent',
          }),
      ],
      [
        'unknown PR state',
        (s) =>
          s.addPrLink({
            sessionId: SESSION,
            url: 'https://github.com/o/r/pull/1',
            state: 'reopened' as never,
            source: 'agent',
          }),
      ],
      [
        'empty worktree path',
        (s) => s.recordWorktree({ sessionId: SESSION, worktreePath: '' }),
      ],
      [
        'multi-line session id',
        (s) => s.recordWorktree({ sessionId: 'a\nb', worktreePath: '/wt' }),
      ],
      [
        'multi-line parentSessionId',
        (s) => s.recordLineage({ sessionId: SESSION, parentSessionId: 'a\nb' }),
      ],
      [
        'oversized forkOfSessionId',
        (s) =>
          s.recordLineage({
            sessionId: SESSION,
            forkOfSessionId: 'x'.repeat(257),
          }),
      ],
      [
        'multi-line parentSessionId on an agent-started child',
        (s) =>
          s.recordAgentStartedSession({
            sessionId: SESSION,
            workspaceRoot: ROOT,
            parentSessionId: `${PARENT}\nforged`,
            worktreePath: '/wt',
            branch: 'b',
          }),
      ],
    ])('recorder drops %s without reading metadata', async (_label, call) => {
      const h = setup();
      expect(() => call(h.service)).not.toThrow();
      await flush();
      expect(h.getMetadata).not.toHaveBeenCalled();
      for (const method of WRITE_METHODS) {
        expect(h.store[method]).not.toHaveBeenCalled();
      }
      expect(h.lines).toHaveLength(1);
      expect(h.lines[0]).toMatch(/^\[SessionOrganization\] \w+ dropped: /);
    });

    it.each<[string, (s: SessionOrganizationService) => Promise<unknown>]>([
      ['no field', (s) => s.setOrganization({ sessionId: SESSION })],
      [
        'invalid origin',
        (s) =>
          s.setOrganization({ sessionId: SESSION, origin: 'other' as never }),
      ],
      [
        'unknown priority',
        (s) =>
          s.setOrganization({ sessionId: SESSION, priority: 'p0' as never }),
      ],
      [
        'unknown status',
        (s) =>
          s.setOrganization({ sessionId: SESSION, status: 'open' as never }),
      ],
      [
        'non-boolean pinned',
        (s) =>
          s.setOrganization({ sessionId: SESSION, pinned: 'yes' as never }),
      ],
      [
        'unknown link source',
        (s) =>
          s.linkSessionTask({
            sessionId: SESSION,
            taskId: 'T',
            role: 'primary',
            source: 'robot' as never,
          }),
      ],
      [
        'empty task id',
        (s) => s.unlinkSessionTask({ sessionId: SESSION, taskId: '' }),
      ],
      [
        'javascript URL',
        (s) =>
          s.addSessionPrLink({
            sessionId: SESSION,
            url: 'javascript:alert(1)',
            source: 'user',
          }),
      ],
      [
        'oversized URL on remove',
        (s) =>
          s.removeSessionPrLink({
            sessionId: SESSION,
            url: `https://x.dev/${'a'.repeat(2048)}`,
          }),
      ],
    ])(
      'mutation rejects %s with SessionOrganizationInputError',
      async (_l, call) => {
        const h = setup();
        await expect(call(h.service)).rejects.toBeInstanceOf(
          SessionOrganizationInputError,
        );
        expect(h.getMetadata).not.toHaveBeenCalled();
      },
    );
  });

  describe('malformed input never throws into a producer', () => {
    const RECORDER_METHODS = [
      'recordWorktree',
      'recordLineage',
      'linkTask',
      'addPrLink',
      'recordAgentStartedSession',
    ] as const;
    const INPUTS: Array<[string, unknown]> = [
      ['undefined', undefined],
      ['null', null],
      ['{}', {}],
    ];
    const cases = RECORDER_METHODS.flatMap((method) =>
      INPUTS.map(
        ([label, input]) => [method, label, input] as [string, string, unknown],
      ),
    );

    it.each(cases)('%s(%s)', async (method, _label, input) => {
      const h = setup();
      const call = (
        h.service as unknown as Record<string, (i: unknown) => void>
      )[method].bind(h.service);

      expect(() => call(input)).not.toThrow();
      await flush();

      for (const storeMethod of Object.keys(h.store) as StoreMethod[]) {
        expect(h.store[storeMethod]).not.toHaveBeenCalled();
      }
      expect(h.getMetadata).not.toHaveBeenCalled();
      expect(h.lines).toHaveLength(1);
      expect(h.lines[0]).toMatch(
        new RegExp(`^\\[SessionOrganization\\] ${method} dropped: `),
      );
    });

    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['null', null],
      ['a number', 7],
      ['an object', { href: 'https://github.com/o/r/pull/1' }],
    ])('PR mutations reject a %s url with the input error', async (_l, url) => {
      const h = setup();
      await expect(
        h.service.addSessionPrLink({
          sessionId: SESSION,
          url: url as string,
          source: 'user',
        }),
      ).rejects.toBeInstanceOf(SessionOrganizationInputError);
      await expect(
        h.service.removeSessionPrLink({
          sessionId: SESSION,
          url: url as string,
        }),
      ).rejects.toBeInstanceOf(SessionOrganizationInputError);
      expect(h.store.addPrLink).not.toHaveBeenCalled();
      expect(h.store.removePrLink).not.toHaveBeenCalled();
    });
  });

  describe('unavailable store (L8)', () => {
    it('drops every capture with a log line and writes nothing', async () => {
      const h = setup();
      h.store.isReady.mockReturnValue(false);
      callEveryRecorderMethod(h.service, SESSION);
      await flush();
      for (const method of WRITE_METHODS) {
        expect(h.store[method]).not.toHaveBeenCalled();
      }
      expect(h.lines.filter((l) => l.includes('store not open'))).toHaveLength(
        5,
      );
      expect(h.changes).toEqual([]);
    });

    it('answers organization-unavailable to a mutation', async () => {
      const h = setup();
      h.store.isReady.mockReturnValue(false);
      await expect(
        h.service.linkSessionTask({
          sessionId: SESSION,
          taskId: 'T',
          role: 'related',
          source: 'user',
        }),
      ).resolves.toEqual({
        ok: false,
        reason: 'organization-unavailable',
        message: 'Session organization storage is not available',
      });
      expect(h.store.linkTask).not.toHaveBeenCalled();
    });

    it('returns empty query results', () => {
      const h = setup();
      h.store.isReady.mockReturnValue(false);
      expect(h.service.queryWorkspace(ROOT).size).toBe(0);
      expect(h.service.countChildren(ROOT).size).toBe(0);
      expect(h.service.listTaskLinks(ROOT)).toEqual([]);
      expect(h.store.listWorkspace).not.toHaveBeenCalled();
    });

    it('catches a db getter throw (connection closed mid-call)', async () => {
      const h = setup();
      h.store.upsertOrganization.mockImplementation(() => {
        h.store.isReady.mockReturnValue(false);
        throw new Error('The database connection is not open');
      });
      h.service.recordWorktree({ sessionId: SESSION, worktreePath: '/wt' });
      await flush();
      expect(h.lines.join('\n')).toContain('recordWorktree failed');

      await expect(
        h.service.setOrganization({ sessionId: SESSION, pinned: true }),
      ).resolves.toMatchObject({
        ok: false,
        reason: 'organization-unavailable',
      });
      expect(h.changes).toEqual([]);
    });

    it('rethrows a storage error while the store is open', async () => {
      const h = setup();
      h.store.upsertOrganization.mockImplementation(() => {
        throw new Error('SQLITE_FULL');
      });
      await expect(
        h.service.setOrganization({ sessionId: SESSION, priority: 'low' }),
      ).rejects.toThrow('SQLITE_FULL');
      expect(h.lines.join('\n')).toContain('setOrganization failed');
    });
  });

  describe('mutations and change events', () => {
    it('setOrganization writes only the given fields, emits, and returns the summary', async () => {
      const h = setup();
      h.store.listWorkspace.mockReturnValue(
        new Map([
          [
            SESSION,
            storedOrganization({
              tasks: [
                {
                  taskId: 'T',
                  role: 'primary',
                  source: 'user',
                  createdAt: 5,
                  autoRule: null,
                  autoEvidence: null,
                },
              ],
            }),
          ],
        ]),
      );
      h.store.countChildren.mockReturnValue(new Map([[SESSION, 2]]));

      const result = await h.service.setOrganization({
        sessionId: SESSION,
        priority: 'high',
        pinned: true,
      });

      expect(h.store.upsertOrganization).toHaveBeenCalledWith(
        KEY,
        SESSION,
        { priority: 'high', pinned: true },
        expect.any(Number),
      );
      expect(h.changes).toEqual([
        { workspaceRoot: KEY, sessionIds: [SESSION], reason: 'user' },
      ]);
      expect(result).toEqual({
        ok: true,
        organization: {
          priority: 'high',
          status: 'waiting',
          pinned: true,
          worktreePath: null,
          branch: null,
          parentSessionId: null,
          forkOfSessionId: null,
          startedBy: 'user',
          origin: 'chat',
          tasks: [
            {
              taskId: 'T',
              role: 'primary',
              source: 'user',
              createdAt: 5,
              missing: false,
            },
          ],
          prLinks: [],
          childCount: 2,
          updatedAt: 1000,
          todos: null,
        },
      });
    });

    it('returns defaults when the session has no stored row', async () => {
      const h = setup();
      h.store.unlinkTask.mockReturnValue(false);
      const result = await h.service.unlinkSessionTask({
        sessionId: SESSION,
        taskId: 'T',
      });
      expect(result).toMatchObject({
        ok: true,
        organization: {
          priority: 'normal',
          status: 'active',
          pinned: false,
          startedBy: 'user',
          origin: 'chat',
          childCount: 0,
          updatedAt: null,
        },
      });
      // Nothing was removed, so nothing changed.
      expect(h.changes).toEqual([]);
    });

    it('a user unlink suppresses the pair in the same store call', async () => {
      const h = setup();
      await h.service.unlinkSessionTask({ sessionId: SESSION, taskId: 'T' });
      expect(h.store.unlinkTask).toHaveBeenCalledWith(
        KEY,
        SESSION,
        'T',
        expect.any(Number),
        { suppress: true },
      );
    });

    it.each(['orchestrate', 'worktree', 'inherited'] as const)(
      'rejects the automatic source %s on an explicit link',
      async (source) => {
        const h = setup();
        await expect(
          h.service.linkSessionTask({
            sessionId: SESSION,
            taskId: 'T',
            role: 'primary',
            source,
          }),
        ).rejects.toThrow(/source must be one of board-start, agent, user/);
        expect(h.store.linkTask).not.toHaveBeenCalled();
      },
    );

    it('commitCapture reports each outcome', async () => {
      const h = setup();
      await expect(
        h.service.commitCapture('t', SESSION, undefined, () => [SESSION]),
      ).resolves.toBe('written');
      await expect(
        h.service.commitCapture('t', SESSION, undefined, () => []),
      ).resolves.toBe('unchanged');
      await expect(
        h.service.commitCapture('t', SESSION, undefined, () => {
          throw new Error('boom');
        }),
      ).resolves.toBe('failed');
      await expect(
        h.service.commitCapture('t', 'no-such-session', undefined, () => []),
      ).resolves.toBe('no-metadata');
      h.store.isReady.mockReturnValue(false);
      await expect(
        h.service.commitCapture('t', SESSION, undefined, () => [SESSION]),
      ).resolves.toBe('unavailable');
    });

    it('add and remove use the same canonical PR URL', async () => {
      const h = setup();
      await h.service.addSessionPrLink({
        sessionId: SESSION,
        url: 'https://github.com/o/r/pull/7/',
        state: 'open',
        source: 'user',
      });
      await h.service.removeSessionPrLink({
        sessionId: SESSION,
        url: 'https://github.com/o/r/pull/7?tab=files',
      });
      expect(h.store.addPrLink.mock.calls[0][2]).toEqual({
        url: 'https://github.com/o/r/pull/7',
        number: 7,
        repo: 'o/r',
        state: 'open',
        source: 'user',
      });
      expect(h.store.removePrLink).toHaveBeenCalledWith(
        KEY,
        SESSION,
        'https://github.com/o/r/pull/7',
        expect.any(Number),
      );
      expect(h.changes.map((c) => c.reason)).toEqual(['user', 'user']);
    });

    it('a throwing listener neither fails the write nor starves other listeners', async () => {
      const h = setup();
      const later: SessionOrganizationChange[] = [];
      h.service.onDidChange(() => {
        throw new Error('listener boom');
      });
      h.service.onDidChange((e) => later.push(e));
      await expect(
        h.service.setOrganization({ sessionId: SESSION, status: 'done' }),
      ).resolves.toMatchObject({ ok: true });
      expect(later).toHaveLength(1);
      expect(h.lines.join('\n')).toContain('change listener failed');
    });

    it('a disposed subscription and a disposed service emit nothing', async () => {
      const h = setup();
      const seen: SessionOrganizationChange[] = [];
      const sub = h.service.onDidChange((e) => seen.push(e));
      sub.dispose();
      await h.service.setOrganization({ sessionId: SESSION, pinned: false });
      expect(seen).toEqual([]);
      expect(h.changes).toHaveLength(1);

      h.service.dispose();
      h.service.dispose();
      await h.service.setOrganization({ sessionId: SESSION, pinned: true });
      expect(h.changes).toHaveLength(1);
    });
  });

  describe('lifecycle captures', () => {
    it('removeSession deletes under the normalized root and emits a delete', () => {
      const h = setup();
      h.service.removeSession(ROOT + path.sep, SESSION);
      expect(h.store.deleteSession).toHaveBeenCalledWith(KEY, SESSION);
      expect(h.changes).toEqual([
        { workspaceRoot: KEY, sessionIds: [SESSION], reason: 'delete' },
      ]);
    });

    it('removeSession emits nothing when no row existed', () => {
      const h = setup();
      h.store.deleteSession.mockReturnValue(false);
      h.service.removeSession(ROOT, SESSION);
      expect(h.changes).toEqual([]);
    });

    it('rekeySession emits one capture change per affected root', () => {
      const h = setup();
      h.store.rekeySession.mockReturnValue(['/a', '/b']);
      h.service.rekeySession(PARENT, SESSION);
      expect(h.store.rekeySession).toHaveBeenCalledWith(PARENT, SESSION);
      expect(h.changes).toEqual([
        {
          workspaceRoot: '/a',
          sessionIds: [PARENT, SESSION],
          reason: 'capture',
        },
        {
          workspaceRoot: '/b',
          sessionIds: [PARENT, SESSION],
          reason: 'capture',
        },
      ]);
    });

    it('rekeySession is a no-op for the same id and never throws', () => {
      const h = setup();
      h.service.rekeySession(SESSION, SESSION);
      expect(h.store.rekeySession).not.toHaveBeenCalled();

      h.store.rekeySession.mockImplementation(() => {
        throw new Error('boom');
      });
      expect(() => h.service.rekeySession(PARENT, SESSION)).not.toThrow();
      expect(h.lines.join('\n')).toContain('rekeySession failed');
    });

    it('drops lifecycle captures while unavailable', () => {
      const h = setup();
      h.store.isReady.mockReturnValue(false);
      h.service.removeSession(ROOT, SESSION);
      h.service.rekeySession(PARENT, SESSION);
      expect(h.store.deleteSession).not.toHaveBeenCalled();
      expect(h.store.rekeySession).not.toHaveBeenCalled();
      expect(h.lines.filter((l) => l.includes('store not open'))).toHaveLength(
        2,
      );
    });
  });

  describe('deferred delete cascade (F1: delete while the store is closed)', () => {
    const OTHER = '9f1e2d3c-4b5a-4968-8776-655443322110';

    /** A store that is closed now; `open()` flips it ready and fires open. */
    function closed(): Harness & { open: () => Promise<void> } {
      const h = setup();
      h.metadata.delete(SESSION); // the metadata row is gone before the event
      h.store.isReady.mockReturnValue(false);
      return {
        ...h,
        open: async () => {
          h.store.isReady.mockReturnValue(true);
          h.openSignal.fire();
          await flush();
        },
      };
    }

    it('defers the delete while closed and removes the rows when the store opens', async () => {
      const h = closed();

      h.service.removeSession(ROOT + path.sep, SESSION);
      expect(h.store.deleteSession).not.toHaveBeenCalled();
      expect(h.lines).toEqual([
        `[SessionOrganization] removeSession deferred for ${SESSION}: store not open; applied when it opens`,
      ]);

      await h.open();

      expect(h.store.deleteSession).toHaveBeenCalledTimes(1);
      expect(h.store.deleteSession).toHaveBeenCalledWith(KEY, SESSION);
      expect(h.changes).toEqual([
        { workspaceRoot: KEY, sessionIds: [SESSION], reason: 'delete' },
      ]);
      expect(h.lines).toContain(
        '[SessionOrganization] applied 1 deferred delete(s) after the store opened',
      );
      // Nothing left to apply: the open subscription is released.
      expect(h.openSignal.release).toHaveBeenCalledTimes(1);
      expect(h.openSignal.listeners.size).toBe(0);
    });

    it('touches only the deleted (root, id) pairs and skips a session that exists again', async () => {
      const h = closed();
      h.service.removeSession(ROOT, SESSION);
      h.service.removeSession(ROOT, OTHER);
      // OTHER was re-created before the store opened: it is a live session.
      h.metadata.set(OTHER, { workspaceId: ROOT });

      await h.open();

      expect(h.store.deleteSession.mock.calls).toEqual([[KEY, SESSION]]);
      expect(h.lines).toContain(
        `[SessionOrganization] deferred removeSession skipped for ${OTHER}: the session exists again`,
      );
    });

    it('is idempotent: a repeated delete is held once and a second open applies nothing', async () => {
      const h = closed();
      h.service.removeSession(ROOT, SESSION);
      h.service.removeSession(ROOT + path.sep, SESSION);
      expect(h.store.onDidOpen).toHaveBeenCalledTimes(1);

      await h.open();
      h.openSignal.fire();
      await flush();

      expect(h.store.deleteSession).toHaveBeenCalledTimes(1);
      expect(h.changes).toHaveLength(1);
    });

    it('logs and never throws when the deferred delete fails, and does not retry it', async () => {
      const h = closed();
      h.store.deleteSession.mockImplementation(() => {
        throw new Error('SQLITE_BUSY');
      });
      h.service.removeSession(ROOT, SESSION);

      await expect(h.open()).resolves.toBeUndefined();
      expect(h.lines).toContain(
        `[SessionOrganization] deferred removeSession failed for ${SESSION}: SQLITE_BUSY`,
      );
      expect(h.changes).toEqual([]);

      h.store.deleteSession.mockClear();
      h.openSignal.fire();
      await flush();
      expect(h.store.deleteSession).not.toHaveBeenCalled();
    });

    it('logs a metadata read failure and keeps the rows (conservative)', async () => {
      const h = closed();
      h.getMetadata.mockRejectedValue(new Error('state storage unavailable'));
      h.service.removeSession(ROOT, SESSION);

      await h.open();

      expect(h.store.deleteSession).not.toHaveBeenCalled();
      expect(h.lines).toContain(
        `[SessionOrganization] deferred removeSession failed for ${SESSION}: state storage unavailable`,
      );
    });

    it('keeps the deletes for the next open when the store closes again first', async () => {
      const h = closed();
      h.service.removeSession(ROOT, SESSION);

      // Open fires, but the store is already closed again when the drain runs.
      h.openSignal.fire();
      await flush();
      expect(h.store.deleteSession).not.toHaveBeenCalled();
      expect(h.openSignal.listeners.size).toBe(1);

      await h.open();
      expect(h.store.deleteSession).toHaveBeenCalledWith(KEY, SESSION);
    });

    it('bounds the deferred set and logs each delete it cannot hold', () => {
      const h = closed();
      for (let i = 0; i < 1000; i++) h.service.removeSession(ROOT, `s-${i}`);
      h.service.removeSession(ROOT, SESSION);

      expect(h.lines[h.lines.length - 1]).toBe(
        `[SessionOrganization] removeSession dropped for ${SESSION}: store not open and 1000 deletes already deferred`,
      );
    });

    it('logs, and does not throw, when the store-open subscription fails', () => {
      const h = closed();
      h.store.onDidOpen.mockImplementation(() => {
        throw new Error('no connection');
      });

      expect(() => h.service.removeSession(ROOT, SESSION)).not.toThrow();
      expect(h.lines).toContain(
        '[SessionOrganization] deferred deletes cannot watch the store open: no connection',
      );
    });

    it('dispose drops the deferred deletes and releases the subscription', async () => {
      const h = closed();
      h.service.removeSession(ROOT, SESSION);

      h.service.dispose();
      expect(h.openSignal.release).toHaveBeenCalledTimes(1);

      await h.open();
      expect(h.store.deleteSession).not.toHaveBeenCalled();
    });

    it('deletes immediately, with no subscription, while the store is open', () => {
      const h = setup();
      h.service.removeSession(ROOT, SESSION);
      expect(h.store.deleteSession).toHaveBeenCalledWith(KEY, SESSION);
      expect(h.store.onDidOpen).not.toHaveBeenCalled();
    });
  });
});

// ── toSessionOrganizationSummary task link lookup (TASK_2026_2412 S1) ────────

describe('toSessionOrganizationSummary task links', () => {
  const stored: StoredOrganization = {
    sessionId: 's-1',
    priority: 'normal',
    status: 'active',
    pinned: false,
    worktreePath: '/repo/worktrees/a',
    branch: 'feat/a',
    parentSessionId: null,
    forkOfSessionId: null,
    startedBy: 'user',
    origin: 'chat',
    updatedAt: 1,
    tasks: [
      {
        taskId: 'TASK_WT',
        role: 'primary',
        source: 'user',
        createdAt: 1,
        autoRule: null,
        autoEvidence: null,
      },
      {
        taskId: 'TASK_GONE',
        role: 'primary',
        source: 'user',
        createdAt: 2,
        autoRule: null,
        autoEvidence: null,
      },
      {
        taskId: 'TASK_UNKNOWN',
        role: 'primary',
        source: 'user',
        createdAt: 3,
        autoRule: null,
        autoEvidence: null,
      },
    ],
    prLinks: [],
    todos: null,
  };

  it('passes a resolution through, marks missing, and leaves unknown links unresolved', () => {
    const resolution = {
      resolvedFrom: 'worktree' as const,
      root: '/repo/worktrees/a',
      branch: 'feat/a',
      searchedWorktrees: 1,
    };
    const lookup = jest.fn((taskId: string) =>
      taskId === 'TASK_WT'
        ? resolution
        : taskId === 'TASK_GONE'
          ? ('missing' as const)
          : undefined,
    );

    const summary = toSessionOrganizationSummary(stored, 0, lookup);

    expect(lookup).toHaveBeenCalledWith('TASK_WT', '/repo/worktrees/a');
    expect(summary.tasks[0]).toEqual(
      expect.objectContaining({
        taskId: 'TASK_WT',
        missing: false,
        resolution,
      }),
    );
    expect(summary.tasks[1]).toEqual(
      expect.objectContaining({ taskId: 'TASK_GONE', missing: true }),
    );
    expect(summary.tasks[1]).not.toHaveProperty('resolution');
    expect(summary.tasks[2]).toEqual(
      expect.objectContaining({ taskId: 'TASK_UNKNOWN', missing: false }),
    );
    expect(summary.tasks[2]).not.toHaveProperty('resolution');
  });

  it('without a lookup marks nothing missing and adds no resolution or searchedWorktrees', () => {
    const summary = toSessionOrganizationSummary(stored, 0);

    expect(summary.tasks.map((t) => t.missing)).toEqual([false, false, false]);
    expect(summary.tasks.some((t) => 'resolution' in t)).toBe(false);
    expect(summary.tasks.some((t) => 'searchedWorktrees' in t)).toBe(false);
  });

  it('maps SessionTaskLinkMissing, legacy missing, resolution (with extra copies), and undefined consistently', () => {
    const resolution = {
      resolvedFrom: 'worktree' as const,
      root: '/repo/worktrees/a',
      branch: 'feat/a',
      searchedWorktrees: 2,
      otherWorktreeCount: 1,
      otherWorktrees: ['feat/b'],
    };
    const storedFour: StoredOrganization = {
      ...stored,
      tasks: [
        {
          taskId: 'TASK_WT',
          role: 'primary',
          source: 'user',
          createdAt: 1,
          autoRule: null,
          autoEvidence: null,
        },
        {
          taskId: 'TASK_CONFIRMED_MISS',
          role: 'related',
          source: 'user',
          createdAt: 2,
          autoRule: null,
          autoEvidence: null,
        },
        {
          taskId: 'TASK_LEGACY_MISS',
          role: 'related',
          source: 'user',
          createdAt: 3,
          autoRule: null,
          autoEvidence: null,
        },
        {
          taskId: 'TASK_UNKNOWN',
          role: 'related',
          source: 'user',
          createdAt: 4,
          autoRule: null,
          autoEvidence: null,
        },
      ],
    };
    const lookup = jest.fn((taskId: string) => {
      if (taskId === 'TASK_WT') return resolution;
      if (taskId === 'TASK_CONFIRMED_MISS') {
        return { missing: true as const, searchedWorktrees: 2 };
      }
      if (taskId === 'TASK_LEGACY_MISS') return 'missing' as const;
      return undefined;
    });

    const summary = toSessionOrganizationSummary(storedFour, 0, lookup);

    expect(summary.tasks[0]).toEqual({
      taskId: 'TASK_WT',
      role: 'primary',
      source: 'user',
      createdAt: 1,
      missing: false,
      resolution,
    });
    expect(summary.tasks[0]).not.toHaveProperty('searchedWorktrees');

    expect(summary.tasks[1]).toEqual({
      taskId: 'TASK_CONFIRMED_MISS',
      role: 'related',
      source: 'user',
      createdAt: 2,
      missing: true,
      searchedWorktrees: 2,
    });
    expect(summary.tasks[1]).not.toHaveProperty('resolution');

    expect(summary.tasks[2]).toEqual({
      taskId: 'TASK_LEGACY_MISS',
      role: 'related',
      source: 'user',
      createdAt: 3,
      missing: true,
    });
    expect(summary.tasks[2]).not.toHaveProperty('searchedWorktrees');
    expect(summary.tasks[2]).not.toHaveProperty('resolution');

    expect(summary.tasks[3]).toEqual({
      taskId: 'TASK_UNKNOWN',
      role: 'related',
      source: 'user',
      createdAt: 4,
      missing: false,
    });
    expect(summary.tasks[3]).not.toHaveProperty('searchedWorktrees');
    expect(summary.tasks[3]).not.toHaveProperty('resolution');
  });

  it('preserves searchedWorktrees: 0 on a confirmed miss when zero eligible worktrees exist', () => {
    const summary = toSessionOrganizationSummary(stored, 0, () => ({
      missing: true,
      searchedWorktrees: 0,
    }));

    expect(summary.tasks[0]).toEqual({
      taskId: 'TASK_WT',
      role: 'primary',
      source: 'user',
      createdAt: 1,
      missing: true,
      searchedWorktrees: 0,
    });
    expect(summary.tasks[0]).not.toHaveProperty('resolution');
  });
});

describe('unlinkTaskForAgent (TASK_2027_066)', () => {
  const TASK = 'TASK_2027_066_bc8b';
  const OTHER_TASK = 'TASK_2027_067_aaaa';
  const CHILD = 'c1111111-1111-4111-8111-111111111111';
  const GRANDCHILD = 'c2222222-2222-4222-8222-222222222222';
  const STRANGER = 'c3333333-3333-4333-8333-333333333333';

  const linkOf = (sessionId: string, taskId = TASK) => ({
    sessionId,
    taskId,
    role: 'primary',
    source: 'agent',
    createdAt: 1,
  });

  /** SESSION -> CHILD -> GRANDCHILD; STRANGER has no lineage. */
  function withLineage(): Harness {
    const h = setup();
    h.store.listWorkspace.mockReturnValue(
      new Map<string, StoredOrganization>([
        [SESSION, storedOrganization({ sessionId: SESSION })],
        [
          CHILD,
          storedOrganization({ sessionId: CHILD, parentSessionId: SESSION }),
        ],
        [
          GRANDCHILD,
          storedOrganization({ sessionId: GRANDCHILD, parentSessionId: CHILD }),
        ],
        [STRANGER, storedOrganization({ sessionId: STRANGER })],
      ]),
    );
    h.store.listTaskLinks.mockReturnValue([
      linkOf(SESSION),
      linkOf(CHILD),
      linkOf(GRANDCHILD),
      linkOf(STRANGER),
    ]);
    for (const id of [CHILD, GRANDCHILD, STRANGER]) {
      h.metadata.set(id, { workspaceId: ROOT });
    }
    return h;
  }

  it('unlinks the caller when no target is named, and suppresses the pair', async () => {
    const h = withLineage();
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: CHILD,
      taskId: TASK,
    });
    expect(result).toEqual({
      ok: true,
      removed: [CHILD],
      absent: [],
      refused: [],
    });
    expect(h.store.unlinkTask).toHaveBeenCalledTimes(1);
    expect(h.store.unlinkTask).toHaveBeenCalledWith(
      KEY,
      CHILD,
      TASK,
      expect.any(Number),
      { suppress: true },
    );
    expect(h.store.listTaskLinks).toHaveBeenCalledWith(KEY, [TASK]);
    expect(h.changes).toEqual([
      { workspaceRoot: KEY, sessionIds: [CHILD], reason: 'user' },
    ]);
  });

  it('a parent unlinks its child and a grandchild (any descendant)', async () => {
    const h = withLineage();
    for (const target of [CHILD, GRANDCHILD]) {
      const result = await h.service.unlinkTaskForAgent({
        callerSessionId: SESSION,
        taskId: TASK,
        sessionId: target,
      });
      expect(result).toMatchObject({ ok: true, removed: [target] });
    }
  });

  it.each([
    ['a child unlinking its parent', CHILD, SESSION],
    ['a session unlinking an unrelated session', SESSION, STRANGER],
    ['a grandchild unlinking its grandparent', GRANDCHILD, SESSION],
  ])('refuses %s and writes nothing', async (_name, caller, target) => {
    const h = withLineage();
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: caller,
      taskId: TASK,
      sessionId: target,
    });
    expect(result).toMatchObject({ ok: false, reason: 'not-permitted' });
    expect(h.store.unlinkTask).not.toHaveBeenCalled();
    expect(h.changes).toEqual([]);
  });

  it('all: removes the links the caller may remove and reports the rest as refused', async () => {
    const h = withLineage();
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: SESSION,
      taskId: TASK,
      all: true,
    });
    expect(result).toEqual({
      ok: true,
      removed: [SESSION, CHILD, GRANDCHILD],
      absent: [],
      refused: [STRANGER],
    });
    expect(h.store.unlinkTask).toHaveBeenCalledTimes(3);
    expect(h.store.unlinkTask).not.toHaveBeenCalledWith(
      KEY,
      STRANGER,
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(h.changes).toHaveLength(1);
    expect(h.changes[0].sessionIds).toEqual([SESSION, CHILD, GRANDCHILD]);
  });

  it('only touches the named task: a link of another task is never removed', async () => {
    const h = withLineage();
    h.store.listTaskLinks.mockReturnValue([
      linkOf(CHILD, OTHER_TASK),
      linkOf(GRANDCHILD, TASK),
    ]);
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: SESSION,
      taskId: TASK,
      all: true,
    });
    expect(result).toMatchObject({ ok: true, removed: [GRANDCHILD] });
    for (const call of h.store.unlinkTask.mock.calls) {
      expect(call[2]).toBe(TASK);
    }
  });

  it('a permitted target with no link is absent: nothing is written or emitted', async () => {
    const h = withLineage();
    h.store.listTaskLinks.mockReturnValue([]);
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: SESSION,
      taskId: TASK,
      sessionId: CHILD,
    });
    expect(result).toEqual({
      ok: true,
      removed: [],
      absent: [CHILD],
      refused: [],
    });
    expect(h.store.unlinkTask).not.toHaveBeenCalled();
    expect(h.changes).toEqual([]);
  });

  it('survives a lineage cycle without looping and refuses the cycle members', async () => {
    const h = setup();
    h.store.listWorkspace.mockReturnValue(
      new Map<string, StoredOrganization>([
        [
          CHILD,
          storedOrganization({ sessionId: CHILD, parentSessionId: GRANDCHILD }),
        ],
        [
          GRANDCHILD,
          storedOrganization({ sessionId: GRANDCHILD, parentSessionId: CHILD }),
        ],
      ]),
    );
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: SESSION,
      taskId: TASK,
      sessionId: GRANDCHILD,
    });
    expect(result).toMatchObject({ ok: false, reason: 'not-permitted' });
  });

  it('refuses to let a caller in a stored parent cycle unlink its own ancestor', async () => {
    const h = setup();
    // SESSION <-> CHILD are each other's parent. SESSION's chain loops, so
    // CHILD must not count as a descendant of SESSION (nor the reverse).
    h.store.listWorkspace.mockReturnValue(
      new Map<string, StoredOrganization>([
        [
          SESSION,
          storedOrganization({ sessionId: SESSION, parentSessionId: CHILD }),
        ],
        [
          CHILD,
          storedOrganization({ sessionId: CHILD, parentSessionId: SESSION }),
        ],
      ]),
    );
    h.store.listTaskLinks.mockReturnValue([linkOf(SESSION), linkOf(CHILD)]);
    h.metadata.set(CHILD, { workspaceId: ROOT });

    for (const [caller, target] of [
      [SESSION, CHILD],
      [CHILD, SESSION],
    ]) {
      const result = await h.service.unlinkTaskForAgent({
        callerSessionId: caller,
        taskId: TASK,
        sessionId: target,
      });
      expect(result).toMatchObject({ ok: false, reason: 'not-permitted' });
    }
    expect(h.store.unlinkTask).not.toHaveBeenCalled();
  });

  it('refuses a chain that is deeper than the bound', async () => {
    const h = setup();
    const ids = Array.from({ length: 70 }, (_, i) => `d${i}`);
    h.store.listWorkspace.mockReturnValue(
      new Map<string, StoredOrganization>(
        ids.map((id, i) => [
          id,
          storedOrganization({
            sessionId: id,
            parentSessionId: i === 0 ? null : ids[i - 1],
          }),
        ]),
      ),
    );
    h.store.listTaskLinks.mockReturnValue([linkOf(ids[69])]);
    h.metadata.set(ids[0], { workspaceId: ROOT });
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: ids[0],
      taskId: TASK,
      sessionId: ids[69],
    });
    expect(result).toMatchObject({ ok: false, reason: 'not-permitted' });
  });

  it('a chain longer than the bound refuses every target in it, even a near one', async () => {
    const h = setup();
    const ids = Array.from({ length: 70 }, (_, i) => `d${i}`);
    h.store.listWorkspace.mockReturnValue(
      new Map<string, StoredOrganization>(
        ids.map((id, i) => [
          id,
          storedOrganization({
            sessionId: id,
            parentSessionId: i === 0 ? null : ids[i - 1],
          }),
        ]),
      ),
    );
    h.store.listTaskLinks.mockReturnValue([linkOf(ids[69])]);
    h.metadata.set(ids[66], { workspaceId: ROOT });
    // d66 is three hops above d69, but d69's whole chain is 69 long.
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: ids[66],
      taskId: TASK,
      sessionId: ids[69],
    });
    expect(result).toMatchObject({ ok: false, reason: 'not-permitted' });
  });

  it('rejects invalid input before any store call', async () => {
    const h = withLineage();
    for (const input of [
      { callerSessionId: '', taskId: TASK },
      { callerSessionId: SESSION, taskId: '' },
      { callerSessionId: SESSION, taskId: TASK, sessionId: 'a\nb' },
      { callerSessionId: SESSION, taskId: TASK, sessionId: CHILD, all: true },
    ]) {
      await expect(h.service.unlinkTaskForAgent(input)).resolves.toMatchObject({
        ok: false,
        reason: 'invalid-input',
      });
    }
    expect(h.store.listWorkspace).not.toHaveBeenCalled();
    expect(h.store.unlinkTask).not.toHaveBeenCalled();
  });

  it('reports caller-not-found for a caller without metadata (a tab id)', async () => {
    const h = withLineage();
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: TAB_ID,
      taskId: TASK,
    });
    expect(result).toMatchObject({ ok: false, reason: 'caller-not-found' });
    expect(h.store.unlinkTask).not.toHaveBeenCalled();
  });

  it('reports organization-unavailable while the store is not ready', async () => {
    const h = withLineage();
    h.store.isReady.mockReturnValue(false);
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: SESSION,
      taskId: TASK,
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'organization-unavailable',
    });
    expect(h.store.unlinkTask).not.toHaveBeenCalled();
  });

  it('never throws: a store failure becomes a failed result and is logged', async () => {
    const h = withLineage();
    h.store.unlinkTask.mockImplementation(() => {
      throw new Error('disk I/O error');
    });
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: SESSION,
      taskId: TASK,
    });
    expect(result).toMatchObject({ ok: false, reason: 'failed' });
    expect(h.lines.join('\n')).toContain('unlinkTaskForAgent failed');
  });

  it('reads lineage and links only from the caller partition: a session outside it is refused', async () => {
    const h = withLineage();
    const foreign = 'f9999999-9999-4999-8999-999999999999';
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: SESSION,
      taskId: TASK,
      sessionId: foreign,
    });
    expect(result).toMatchObject({ ok: false, reason: 'not-permitted' });
    expect(h.store.listWorkspace).toHaveBeenCalledWith(KEY);
    for (const call of h.store.listWorkspace.mock.calls) {
      expect(call[0]).toBe(KEY);
    }
    expect(h.store.unlinkTask).not.toHaveBeenCalled();
  });

  it('does not suppress a permitted target that has no link', async () => {
    const h = withLineage();
    h.store.listTaskLinks.mockReturnValue([]);
    await h.service.unlinkTaskForAgent({
      callerSessionId: SESSION,
      taskId: TASK,
      sessionId: CHILD,
    });
    expect(h.store.unlinkTask).not.toHaveBeenCalled();
  });

  it('a store failure midway still announces the removals already committed', async () => {
    const h = withLineage();
    h.store.unlinkTask
      .mockImplementationOnce(() => true)
      .mockImplementationOnce(() => {
        throw new Error('disk I/O error');
      });
    const result = await h.service.unlinkTaskForAgent({
      callerSessionId: SESSION,
      taskId: TASK,
      all: true,
    });
    expect(result).toMatchObject({ ok: false, reason: 'failed' });
    expect(h.changes).toEqual([
      { workspaceRoot: KEY, sessionIds: [SESSION], reason: 'user' },
    ]);
  });
});
